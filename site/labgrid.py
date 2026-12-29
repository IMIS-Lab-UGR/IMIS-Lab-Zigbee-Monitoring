"""Rejilla de celdas de aire del laboratorio, a partir de data/model/lab.glb.

Una celda es aire si hay suelo debajo y no la ocupa una pared a CUT metros de
altura. A esa altura los huecos de las puertas quedan abiertos. Se usan las
mismas coordenadas que web/viewer.js (giro de 35° y centrado).
"""
import array
import json
import math
import struct

CELL, CUT = 0.1, 1.0


def build_grid(path):
    blob = path.read_bytes()
    size = struct.unpack_from("<I", blob, 12)[0]
    gltf, start = json.loads(blob[20:20 + size]), 28 + size
    c, s = math.cos(math.radians(35)), math.sin(math.radians(35))

    def vectors(index):
        a = gltf["accessors"][index]
        o = start + gltf["bufferViews"][a["bufferView"]].get("byteOffset", 0) + a.get("byteOffset", 0)
        v = array.array("f")
        v.frombytes(blob[o:o + a["count"] * 12])
        return [(c * v[i] - s * v[i + 2], v[i + 1], s * v[i] + c * v[i + 2]) for i in range(0, len(v), 3)]

    floor, walls = [], []
    lo, hi = [math.inf] * 3, [-math.inf] * 3
    for node in gltf["nodes"]:
        if node.get("mesh") is None:
            continue
        kind, triangles = node.get("extras", {}).get("ifc_type"), []
        for p in gltf["meshes"][node["mesh"]]["primitives"]:
            pos = vectors(p["attributes"]["POSITION"])
            for k in range(3):
                lo[k] = min(lo[k], min(q[k] for q in pos))
                hi[k] = max(hi[k], max(q[k] for q in pos))
            if kind in ("IFCSLAB", "IFCWALL"):
                nor = vectors(p["attributes"]["NORMAL"])
                triangles += [(pos[i:i + 3], nor[i]) for i in range(0, len(pos), 3)]
        if kind == "IFCSLAB":
            floor += [t for t, n in triangles if n[1] > 0.5]
        elif kind == "IFCWALL":
            walls.append(triangles)

    cx, cz = (lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2
    nx, nz = math.ceil((hi[0] - lo[0]) / CELL), math.ceil((hi[2] - lo[2]) / CELL)
    x0, z0 = -nx * CELL / 2, -nz * CELL / 2
    free = [[False] * nx for _ in range(nz)]
    # Desplazamiento mínimo para que ningún vértice caiga justo en una línea de barrido.
    row_z = [cz + z0 + (j + 0.5) * CELL + 1.3e-5 for j in range(nz)]

    def columns(a, b):
        first = math.ceil((a - cx - x0) / CELL - 0.5)
        last = math.floor((b - cx - x0) / CELL - 0.5)
        return range(max(0, first), min(nx - 1, last) + 1)

    for t in floor:
        for j, z in enumerate(row_z):
            xs = [p[0] + (z - p[2]) / (q[2] - p[2]) * (q[0] - p[0])
                  for p, q in zip(t, t[1:] + t[:1]) if (p[2] > z) != (q[2] > z)]
            if len(xs) == 2:
                for i in columns(min(xs), max(xs)):
                    free[j][i] = True

    for triangles in walls:
        rows = [[] for _ in row_z]
        for t, normal in triangles:
            cut = [[p[k] + (CUT - p[1]) / (q[1] - p[1]) * (q[k] - p[k]) for k in (0, 2)]
                   for p, q in zip(t, t[1:] + t[:1]) if (p[1] > CUT) != (q[1] > CUT)]
            if len(cut) != 2:
                continue
            (ax, az), (bx, bz) = cut
            for j, z in enumerate(row_z):
                if (az > z) != (bz > z):
                    # La normal indica si se entra (+1) o se sale (-1) de la pared.
                    rows[j].append((ax + (z - az) / (bz - az) * (bx - ax), 1 if normal[0] < 0 else -1))
        for j, crossings in enumerate(rows):
            depth = 0
            for (x, step), nxt in zip(sorted(crossings), sorted(crossings)[1:] + [None]):
                depth += step
                if depth > 0 and nxt:
                    for i in columns(x, nxt[0]):
                        free[j][i] = False
    return {"cell": CELL, "x0": x0, "z0": z0, "nx": nx, "nz": nz, "height": round(hi[1], 2),
            "rows": ["".join("1" if v else "0" for v in r) for r in free]}
