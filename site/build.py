#!/usr/bin/env python3
"""Genera la web estática para GitHub Pages a partir de web/ y data/.

Uso:  python site/build.py [--out _site] [--include-private]

No modifica web/ ni data/. Solo necesita la biblioteca estándar de Python.
Por defecto NO publica presencia, apertura ni router: revelan cuándo hay gente
en el laboratorio y detalles de su conexión.
"""
import argparse, csv, gzip, hashlib, io, json, os, re, shutil, statistics
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from labgrid import build_grid

ROOT = Path(__file__).resolve().parent.parent
PRIVATE = {"occupancy", "opening", "router"}
BIN_MS = 600_000          # resumen temporal del mapa: 10 minutos
BINS = 86_400_000 // BIN_MS
HOLD_BINS = BINS          # un valor se mantiene si el dispositivo dio señales en las últimas 24 h


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def to_ms(text):
    # Enteros, para no perder milisegundos por redondeo.
    d = datetime.fromisoformat(text.replace("Z", "+00:00")) - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return (d.days * 86400 + d.seconds) * 1000 + d.microseconds // 1000


def number(text):
    try:
        return float(text)
    except ValueError:
        return None


def suspects(entity, rows):
    """Índices de lecturas dudosas. Se marcan; nunca se eliminan.

    PM2.5: pico > 50 µg/m³ y más de 5 veces la mediana de sus 4 vecinas.
    CO₂:   por debajo de 300 ppm, imposible en aire ambiente.
    """
    found = []
    if entity.endswith("_dioxido_de_carbono"):
        return [i for i, r in enumerate(rows) if (v := number(r["state"])) is not None and v < 300]
    if entity.endswith("_pm2_5"):
        values = [(i, v) for i, r in enumerate(rows) if (v := number(r["state"])) is not None]
        for k, (i, v) in enumerate(values):
            near = [x for _, x in values[max(0, k - 2):k] + values[k + 1:k + 3]]
            if v > 50 and near and v > 5 * statistics.median(near):
                found.append(i)
    return found


def summarize(rows, times, bad, start):
    """{intervalo: (media, último valor)}; None si el sensor dejó de estar disponible."""
    skip, groups = set(bad), defaultdict(list)
    for i, (r, t) in enumerate(zip(rows, times)):
        if i not in skip:
            groups[(t - start) // BIN_MS].append(number(r["state"]))
    result = {}
    for b, values in groups.items():
        valid = [v for v in values if v is not None]
        result[b] = (statistics.fmean(valid) if valid else None, values[-1])
    return result


def write_timeline(out, summaries, entities):
    """Un archivo por día con un valor cada 10 minutos.

    Home Assistant solo registra cambios: sin registro nuevo se mantiene el
    último valor mientras el dispositivo siga enviando algo.
    """
    held, seen = {}, {}
    for day, summary in summaries:
        first = to_ms(day + "T00:00:00+00:00") // BIN_MS
        active = defaultdict(set)
        for device, bins in summary["active"].items():
            active[device].update(bins)
        series = {}
        for entity, e in entities.items():
            if e["role"] != "measurement":
                continue
            values, last_seen = [], seen.get(e["device"], -HOLD_BINS * 2)
            for b in range(BINS):
                if b in active[e["device"]]:
                    last_seen = first + b
                if b in summary["bins"].get(entity, {}):
                    mean, held[entity] = summary["bins"][entity][b]
                    value = mean
                else:
                    value = held.get(entity) if first + b - last_seen < HOLD_BINS else None
                values.append(None if value is None else round(value, 3))
            if any(v is not None for v in values):
                series[entity] = values
        for device, bins in active.items():
            if bins:
                seen[device] = first + max(bins)
        write_gzip(out / "api" / "timeline" / f"{day}.json.gz", {"step_ms": BIN_MS, "entities": series})


def write_gzip(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    path.write_bytes(gzip.compress(text.encode("utf-8"), 9, mtime=0))


def build_day(job):
    """Escribe los archivos de un día (uno por dispositivo) y devuelve su resumen."""
    data, out, day, info, entities = job
    flagged = 0
    raw = (data / info["path"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != info["sha256"]:
        raise SystemExit(f"SHA-256 incorrecto: {info['path']}")
    series = defaultdict(list)
    for r in csv.DictReader(io.StringIO(gzip.decompress(raw).decode("utf-8-sig"))):
        if r["entity_id"] in entities:
            series[r["entity_id"]].append(r)
    files = defaultdict(dict)
    start, bins, active = to_ms(day + "T00:00:00+00:00"), {}, defaultdict(set)
    for entity, rows in series.items():
        rows.sort(key=lambda r: r["timestamp_utc"])
        times = [to_ms(r["timestamp_utc"]) for r in rows]
        bad = suspects(entity, rows)
        flagged += len(bad)
        if entities[entity]["role"] == "measurement":
            bins[entity] = summarize(rows, times, bad, start)
        active[entities[entity]["device"]].update(
            (t - start) // BIN_MS for r, t in zip(rows, times) if r["quality"] == "recorded")
        files[entities[entity]["device"]][entity] = {
            "unit": next((r["unit"] for r in rows if r["unit"]), ""),
            "t": [b - a for a, b in zip([0] + times, times)],  # incrementos en ms
            "s": [r["state"] for r in rows],
            "q": {i: r["quality"] for i, r in enumerate(rows) if r["quality"] != "recorded"},
            "c": {i: r["last_changed_utc"] for i, r in enumerate(rows)
                  if r["last_changed_utc"] != r["timestamp_utc"]},
            "x": bad,
        }
    for device, content in files.items():
        write_gzip(out / "api" / "history" / day / f"{device}.json.gz", content)
    return day, {"flagged": flagged, "bins": bins, "active": dict(active)}


def copy_viewer(web, out):
    """Copia app.js y viewer.js con los colores de esta página."""
    app = (web / "app.js").read_text(encoding="utf-8")
    html = (out / "index.html").read_text(encoding="utf-8")
    missing = sorted(set(re.findall(r'\$\("(\w+)"\)', app)) - set(re.findall(r'\bid="(\w+)"', html)))
    if missing:
        raise SystemExit("web/app.js usa elementos que faltan en site/index.html: " + ", ".join(missing))
    for old, new in {"#007d83": "#1b1b19", "#467582": "#1b1b19", "#496e7a": "#62625d", "#617880": "#62625d",
                     "#7e9ca5": "#8b8b84", "#8a9ba2": "#62625d", "#e0e8eb": "#e4e4df"}.items():
        app = app.replace(old, new)
    (out / "app.js").write_text(app, encoding="utf-8", newline="\n")
    viewer = (web / "viewer.js").read_text(encoding="utf-8")
    viewer = viewer.replace("gl.clearColor(.944,.961,.965,1)", "gl.clearColor(1,1,1,1)")
    (out / "viewer.js").write_text(viewer, encoding="utf-8", newline="\n")


def build(out, include_private):
    data, web = ROOT / "data", ROOT / "web"
    manifest = read_json(data / "manifest.json")
    inventory = read_json(data / "entities.json")["entities"]
    hidden = set() if include_private else PRIVATE
    entities = {e["entity_id"]: e for e in inventory if e["category"] not in hidden}

    # Solo se borra una carpeta creada por este mismo script.
    marker = out / ".imis-site"
    if out.exists():
        if any(out.iterdir()) and not marker.exists():
            raise SystemExit(f"{out} existe y no la ha creado este script; elige otra carpeta.")
        shutil.rmtree(out)
    out.mkdir(parents=True)
    marker.touch()
    (out / ".nojekyll").touch()

    for name in ("index.html", "style.css", "datasource.js", "heatmap.js", "ui.js", "history.js"):
        shutil.copyfile(ROOT / "site" / name, out / name)
    copy_viewer(web, out)
    assets = out / "assets"
    assets.mkdir()
    for name in ("lab.glb", "fallback-plan.png"):
        shutil.copyfile(data / "model" / name, assets / name)

    devices, router = {}, []
    for e in entities.values():
        if e["category"] == "router":
            router.append(e)
        else:
            d = devices.setdefault(e["device"], {"device": e["device"], "category": e["category"], "entities": []})
            d["entities"].append(e)
    write_json(assets / "inventory.json", {"devices": list(devices.values()), "router_entities": router})
    positions = read_json(data / "model" / "positions.json")
    positions["positions"] = {k: v for k, v in positions["positions"].items() if k in devices}
    write_json(assets / "positions.json", positions)

    write_json(assets / "grid.json", build_grid(data / "model" / "lab.glb"))

    latest = read_json(data / "latest.json")
    write_json(out / "api" / "latest.json",
               {"states": [s for s in latest["states"] if s["entity_id"] in entities]})

    jobs = [(data, out, day, info, entities) for day, info in sorted(manifest["days"].items())]
    with ProcessPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
        summaries = list(pool.map(build_day, jobs))
    flagged = sum(s["flagged"] for _, s in summaries)
    write_timeline(out, summaries, entities)

    days = sorted(manifest["days"])
    write_json(out / "api" / "status.json", {
        "version": read_json(web / "version.json")["version"],
        "commit": os.environ.get("GITHUB_SHA", "local"),
        "generated_at_utc": latest["generated_at_utc"],
        "first_day": days[0] if days else None, "last_day": days[-1] if days else None,
        "days": len(days), "day_list": days, "private_included": include_private,
    })
    size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"{out}: {len(devices)} dispositivos, {len(entities)} entidades, {len(days)} días, "
          f"{flagged} lecturas dudosas, {size / 1e6:.1f} MB")
    if size > 900e6:
        print("::warning::La web se acerca al límite de 1 GB de GitHub Pages.")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", type=Path, default=ROOT / "_site")
    p.add_argument("--include-private", action="store_true", help="incluye presencia, apertura y router")
    a = p.parse_args()
    build(a.out.resolve(), a.include_private)
