"""Descarga la previsión meteorológica de los días del reparto y la guarda en web/data/meteo.json.

Fuente: Open-Meteo (gratis, sin clave). Un punto por provincia peninsular (su centro), con datos
hora a hora de lluvia, nieve, visibilidad, rachas de viento, temperatura y código de tiempo.

Uso (desde la carpeta del proyecto):
    python herramientas/descargar_meteo.py                 # fechas del reparto de pedidos.json
    python herramientas/descargar_meteo.py 2026-12-11 7    # desde una fecha, n días

La previsión llega hasta 16 días vista y el pasado reciente hasta unos 90 días. Para fechas más
antiguas se usa el archivo histórico de Open-Meteo (sin visibilidad).
Si Open-Meteo no responde (límite diario de peticiones), se usa la previsión de MET Norway
(api.met.no), que llega a unos 9 días vista: las horas sin previsión quedan vacías.
La página también puede actualizarla sola con el botón "Actualizar previsión".
"""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
VARIABLES = "temperature_2m,precipitation,snowfall,visibility,wind_gusts_10m,weather_code"


def centros_provincias() -> list[dict]:
    geo = json.loads((RAIZ / "web/data/geo.json").read_text(encoding="utf-8"))
    puntos = []
    for p in geo["provincias"]:
        anillo = max((poly[0] for poly in p["p"]), key=len)       # contorno del trozo más grande
        lon = sum(x for x, _ in anillo) / len(anillo)
        lat = sum(y for _, y in anillo) / len(anillo)
        if lon > -10 and 35.8 < lat < 44 and lon < 4:             # solo la península (sin islas, Ceuta y Melilla)
            puntos.append({"n": p["n"], "lat": round(lat, 3), "lon": round(lon, 3)})
    return puntos


def fechas_reparto() -> tuple[date, int]:
    """Primer día en que hay pedidos listos (pedido + 1 día + fabricación) y una semana de margen."""
    d = json.loads((RAIZ / "web/data/pedidos.json").read_text(encoding="utf-8"))
    listos = [datetime.strptime(p["fecha"][:10], "%Y-%m-%d").date() + timedelta(days=1 + p["fab"]) for p in d["pedidos"]]
    return min(listos), (max(listos) - min(listos)).days + 7


def met_norway(puntos: list[dict], inicio: date, horas: int) -> dict:
    """Previsión de MET Norway convertida al mismo formato que Open-Meteo (hora local de Madrid)."""
    from zoneinfo import ZoneInfo
    madrid = ZoneInfo("Europe/Madrid")
    t0 = datetime(inicio.year, inicio.month, inicio.day, tzinfo=madrid)
    out = {k: [] for k in "psvgtc"}
    for pt in puntos:
        req = urllib.request.Request(
            f"https://api.met.no/weatherapi/locationforecast/2.0/complete?lat={pt['lat']}&lon={pt['lon']}",
            headers={"User-Agent": "ia-delivery-simulador/1.0"})
        with urllib.request.urlopen(req, timeout=60) as r:
            serie = json.loads(r.read())["properties"]["timeseries"]
        fila = {k: [None] * horas for k in "psvgtc"}
        for e in serie:
            t = datetime.fromisoformat(e["time"].replace("Z", "+00:00")).astimezone(madrid)
            h = int((t - t0).total_seconds() // 3600)
            d = e["data"]
            bloque = d.get("next_1_hours") and (d["next_1_hours"], 1) or d.get("next_6_hours") and (d["next_6_hours"], 6)
            if not bloque:
                continue
            datos, n = bloque
            precip = (datos["details"].get("precipitation_amount") or 0) / n
            simbolo = datos["summary"]["symbol_code"]
            nieve = "snow" in simbolo or "sleet" in simbolo
            inst = d["instant"]["details"]
            niebla = inst.get("fog_area_fraction") or 0
            for k in range(h, h + n):
                if 0 <= k < horas:
                    fila["p"][k] = round(precip, 1)
                    fila["s"][k] = round(precip * (0.5 if "sleet" in simbolo else 1.0), 2) if nieve else 0.0
                    fila["v"][k] = 200 if niebla > 80 else 600 if niebla > 50 else 20000
                    fila["g"][k] = round((inst.get("wind_speed") or 0) * 3.6 * 1.5)
                    fila["t"][k] = round(inst.get("air_temperature") or 0)
                    fila["c"][k] = 73 if nieve else 45 if niebla > 50 else 63 if precip >= 2 else 61 if precip >= 0.2 else 3
        for k in out:
            out[k].append(fila[k])
    return out


def main() -> None:
    if len(sys.argv) > 1:
        inicio, dias = date.fromisoformat(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 7
    else:
        inicio, dias = fechas_reparto()
    fin = inicio + timedelta(days=dias - 1)
    puntos = centros_provincias()
    antiguo = (date.today() - fin).days > 85
    base = "https://archive-api.open-meteo.com/v1/archive" if antiguo else "https://api.open-meteo.com/v1/forecast"
    q = urllib.parse.urlencode({
        "latitude": ",".join(str(p["lat"]) for p in puntos),
        "longitude": ",".join(str(p["lon"]) for p in puntos),
        "hourly": VARIABLES, "timezone": "Europe/Madrid",
        "start_date": inicio.isoformat(), "end_date": fin.isoformat(),
    })
    try:
        with urllib.request.urlopen(f"{base}?{q}", timeout=120) as r:
            res = json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code != 429:
            raise
        print("Open-Meteo ha llegado a su límite diario: uso la previsión de MET Norway.")
        horas = dias * 24
        datos = met_norway(puntos, inicio, horas)
        out = {"fuente": "MET Norway (previsión)", "generado": datetime.now().isoformat(timespec="minutes"),
               "inicio": inicio.isoformat() + "T00:00", "horas": horas, "puntos": puntos, **datos}
        guardar(out)
        return
    if isinstance(res, dict):
        res = [res]

    def serie(i: int, var: str, dec: int) -> list:
        vals = res[i]["hourly"].get(var) or []
        return [None if v is None else round(v, dec) for v in vals]

    out = {
        "fuente": "Open-Meteo (" + ("histórico" if antiguo else "previsión") + ")",
        "generado": datetime.now().isoformat(timespec="minutes"),
        "inicio": res[0]["hourly"]["time"][0],
        "horas": len(res[0]["hourly"]["time"]),
        "puntos": puntos,
        "p": [serie(i, "precipitation", 1) for i in range(len(puntos))],    # lluvia + nieve, mm/h
        "s": [serie(i, "snowfall", 2) for i in range(len(puntos))],         # nieve, cm/h
        "v": [serie(i, "visibility", -1) for i in range(len(puntos))],      # visibilidad, m
        "g": [serie(i, "wind_gusts_10m", 0) for i in range(len(puntos))],   # rachas, km/h
        "t": [serie(i, "temperature_2m", 0) for i in range(len(puntos))],   # temperatura, ºC
        "c": [serie(i, "weather_code", 0) for i in range(len(puntos))],     # código WMO
    }
    guardar(out)


def guardar(out: dict) -> None:
    destino = RAIZ / "web/data/meteo.json"
    destino.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    con_dato = sum(1 for s in out["p"] for v in s if v is not None)
    lluvia = sum(1 for s in out["p"] for v in s if v and v >= 0.5)
    nieve = sum(1 for s in out["s"] for v in s if v and v > 0.05)
    print(f"{out['fuente']}: {len(out['puntos'])} puntos, {out['horas']} horas desde {out['inicio']} "
          f"({con_dato} horas-punto con dato): {lluvia} con lluvia, {nieve} con nieve")


if __name__ == "__main__":
    main()
