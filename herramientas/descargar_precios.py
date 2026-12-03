"""Descarga el precio del gasóleo A de todas las gasolineras de España y guarda la mediana por
provincia en web/data/precios.json.

Fuente: Ministerio para la Transición Ecológica, servicio REST de precios de carburantes
(los datos de geoportalgasolineras.es). Se actualiza varias veces al día.
La página también lo pide sola al abrirse; este fichero es la copia por si no hay conexión.

Uso (desde la carpeta del proyecto):
    python herramientas/descargar_precios.py
"""
from __future__ import annotations

import json
import statistics
import urllib.request
from collections import defaultdict
from pathlib import Path

URL = ("https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/"
       "EstacionesTerrestres/FiltroProducto/4")   # 4 = Gasóleo A
RAIZ = Path(__file__).resolve().parent.parent


def num(s: str) -> float | None:
    try:
        return float(s.replace(",", "."))
    except (AttributeError, ValueError):
        return None


def main() -> None:
    req = urllib.request.Request(URL, headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=180) as r:
        datos = json.loads(r.read())
    por_prov = defaultdict(list)
    for e in datos["ListaEESSPrecio"]:
        precio, lat, lon = num(e.get("PrecioProducto")), num(e.get("Latitud")), num(e.get("Longitud (WGS84)"))
        if precio and lat and lon:
            por_prov[(e["IDProvincia"], e["Provincia"])].append((precio, lat, lon))
    provincias = []
    for (pid, nombre), est in sorted(por_prov.items()):
        provincias.append({
            "id": pid, "nombre": nombre.title(), "n": len(est),
            "precio": round(statistics.median(p for p, _, _ in est), 3),
            "lat": round(sum(la for _, la, _ in est) / len(est), 3),
            "lon": round(sum(lo for _, _, lo in est) / len(est), 3),
        })
    todos = [p for est in por_prov.values() for p, _, _ in est]
    out = {
        "fuente": "Ministerio para la Transición Ecológica (geoportalgasolineras.es)",
        "fecha": datos["Fecha"], "producto": "Gasóleo A", "nacional": round(statistics.median(todos), 3),
        "gasolineras": len(todos), "provincias": provincias,
    }
    (RAIZ / "web/data/precios.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{out['fecha']}: mediana nacional {out['nacional']} €/L con IVA, {len(todos)} gasolineras, {len(provincias)} provincias")


if __name__ == "__main__":
    main()
