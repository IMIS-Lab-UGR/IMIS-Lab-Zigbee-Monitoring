# IMIS-Lab-Zigbee-Monitoring

**Ver la web: <https://imis-lab-ugr.github.io/IMIS-Lab-Zigbee-Monitoring/>**

Environmental monitoring system and digital twin of IMIS-Lab, including automated sensor data acquisition, historical archives and interactive visualisation.

## Web

`site/build.py` genera en `_site/` una web estática con la interfaz de `site/`, el visor de `web/` y los datos de `data/`. El workflow `.github/workflows/pages.yml` la publica en GitHub Pages con cada cambio en `main`.

```
python site/build.py
python -m http.server 8765 --directory _site
```

- Presencia, apertura y router no se publican, salvo con `--include-private`.
- Las lecturas dudosas (picos aislados de PM2.5 y CO₂ por debajo de 300 ppm) se marcan, no se borran.
- El mapa de color del plano interpola entre sensores (inverso del cuadrado de la distancia por el aire, rodeando paredes; puertas consideradas abiertas). Es una estimación visual, sin variación vertical.
- La animación usa `api/timeline/`: la media de cada sensor cada 10 minutos, sin lecturas dudosas. Si no hay registro nuevo se mantiene el último valor, siempre que el dispositivo haya enviado algo en las últimas 24 h.
- El estilo «Contornos» divide el rango en bandas de intervalo redondo y dibuja las isolíneas (marching squares). En 3D, las isolíneas se sitúan a 1,15 m.
- El histórico carga de una vez el resumen de 10 minutos de todos los sensores. Al ver menos de 3 días, pide las lecturas originales de los sensores seleccionados.
