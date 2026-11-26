"""
calcular_distancias.py
======================
Calcula los km y las horas POR CARRETERA (perfil camión) entre Mataró y todos
los destinos de los pedidos, usando la API Matrix de OpenRouteService.

Se ejecuta UNA sola vez. El resultado (distancias.json) lo usa el motor de rutas
en lugar de la estimación "línea recta × 1,25".

Uso (desde la carpeta del proyecto):
    python herramientas/calcular_distancias.py

Te pedirá tu clave de OpenRouteService. La clave no se guarda en ningún sitio.
Solo usa la librería estándar de Python: no hay que instalar nada.
"""
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

# ---------------------------------------------------------------------------
# 1) CONFIGURACIÓN
# ---------------------------------------------------------------------------
CARPETA = Path(__file__).resolve().parent.parent          # carpeta del proyecto
ENTRADA = CARPETA / "web" / "data" / "pedidos.json"         # pedidos y destinos
SALIDA = CARPETA / "web" / "data" / "distancias.json"       # lo que vamos a crear

# Desde el 24-11-2026 la dirección antigua (api.openrouteservice.org) ya no funciona: ahora es api.heigit.org
URL_BASE = os.environ.get("ORS_URL", "https://api.heigit.org/openrouteservice")
URL_MATRIX = URL_BASE + "/v2/matrix/"   # + perfil
URL_SNAP = URL_BASE + "/v2/snap/"       # + perfil
RADIOS_SNAP = [5000, 25000]   # metros: primero busca carretera a 5 km; si no hay, a 25 km
VEL_ACCESO = 40               # km/h para el tramo entre la carretera y el almacén del cliente
MAX_COMBINACIONES = 3500   # límite de la API por consulta: orígenes × destinos
PAUSA_SEGUNDOS = 2         # pausa entre consultas para no pasar del límite por minuto


# ---------------------------------------------------------------------------
# 2) LEER LOS PUNTOS: Mataró + cada destino con pedido
# ---------------------------------------------------------------------------
def leer_puntos(ruta):
    datos = json.loads(Path(ruta).read_text(encoding="utf-8"))
    origen = datos["origen"]
    puntos = [{"id": "origen", "nombre": "Mataró", "lon": origen["lon"], "lat": origen["lat"]}]
    for id_destino, d in sorted(datos["destinos"].items(), key=lambda x: int(x[0])):
        puntos.append({"id": id_destino, "nombre": f'{d["ciudad"]} ({d["prov"]})', "lon": d["lon"], "lat": d["lat"]})
    return puntos


# ---------------------------------------------------------------------------
# 3) UNA CONSULTA A LA API: unos cuantos orígenes contra todos los destinos
# ---------------------------------------------------------------------------
def pedir(clave, url, cuerpo):
    peticion = urllib.request.Request(
        url,
        data=json.dumps(cuerpo).encode("utf-8"),
        headers={"Authorization": clave, "Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(peticion, timeout=120) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detalle = e.read().decode("utf-8", errors="replace")[:400]
        if e.code in (401, 403):
            sys.exit(f"\nLa API ha rechazado la clave (error {e.code}). Revisa que la copiaste entera.\n{detalle}")
        if e.code == 429:
            sys.exit("\nHas pasado el límite de consultas de hoy o por minuto. Espera un poco y vuelve a lanzarlo.")
        sys.exit(f"\nLa API ha devuelto un error {e.code}:\n{detalle}")
    except urllib.error.URLError as e:
        sys.exit(f"\nNo se ha podido conectar con OpenRouteService: {e.reason}. ¿Tienes internet?")


# ---------------------------------------------------------------------------
# 3a) AJUSTAR CADA PUNTO A LA CARRETERA MÁS CERCANA
#     Algunos almacenes están a varios km de una carretera apta para camiones.
#     Sin este paso, la API no encuentra ruta para ellos.
# ---------------------------------------------------------------------------
def ajustar_a_carretera(clave, puntos):
    pendientes = list(range(len(puntos)))
    # Primero carreteras aptas para camión; si no hay cerca, cualquier carretera (accesos locales
    # que en OpenStreetMap están marcados "solo carga y descarga" y el perfil camión no usa)
    for perfil, radio in [("driving-hgv", r) for r in RADIOS_SNAP] + [("driving-car", r) for r in RADIOS_SNAP]:
        if not pendientes:
            break
        resp = pedir(clave, URL_SNAP + perfil, {"locations": [[puntos[i]["lon"], puntos[i]["lat"]] for i in pendientes], "radius": radio})
        siguen = []
        for i, r in zip(pendientes, resp["locations"]):
            if r is None:
                siguen.append(i)
            else:
                puntos[i]["ruta_lon"], puntos[i]["ruta_lat"] = r["location"]
                puntos[i]["acceso_km"] = round(r.get("snapped_distance", 0) / 1000, 2)
                puntos[i]["carretera"] = r.get("name", "")
                puntos[i]["ajuste"] = perfil
        pendientes = siguen
        time.sleep(PAUSA_SEGUNDOS)
    return [puntos[i]["nombre"] for i in pendientes]


# ---------------------------------------------------------------------------
# 3b) UNA CONSULTA DE MATRIZ: unos cuantos orígenes contra todos los destinos
# ---------------------------------------------------------------------------
def consultar(clave, puntos, origenes, destinos=None, perfil="driving-hgv"):
    cuerpo = {
        "locations": [[p.get("ruta_lon", p["lon"]), p.get("ruta_lat", p["lat"])] for p in puntos],   # [longitud, latitud]
        "sources": origenes,                                     # índices de los orígenes de esta tanda
        "destinations": destinos if destinos is not None else list(range(len(puntos))),
        "metrics": ["distance", "duration"],
        "units": "km",
    }
    return pedir(clave, URL_MATRIX + perfil, cuerpo)


# ---------------------------------------------------------------------------
# 4) PROGRAMA PRINCIPAL
# ---------------------------------------------------------------------------
def main():
    if not ENTRADA.exists():
        sys.exit(f"No encuentro {ENTRADA}. Ejecuta el script desde la carpeta del proyecto.")
    puntos = leer_puntos(ENTRADA)
    n = len(puntos)
    por_tanda = max(1, MAX_COMBINACIONES // n)            # cuántos orígenes caben en cada consulta
    tandas = [list(range(i, min(i + por_tanda, n))) for i in range(0, n, por_tanda)]
    print(f"{n} puntos (Mataró + {n - 1} destinos). Se harán {len(tandas)} consultas de hasta {por_tanda} orígenes.\n")

    clave = os.environ.get("ORS_API_KEY") or getpass.getpass("Pega tu clave de OpenRouteService y pulsa Enter (no se verá al escribir): ").strip()
    if not clave:
        sys.exit("No has escrito ninguna clave.")

    print("  Ajustando cada punto a la carretera más cercana…", end=" ", flush=True)
    sin_carretera = ajustar_a_carretera(clave, puntos)
    lejos_carretera = sorted((p["acceso_km"], p["nombre"]) for p in puntos if p.get("acceso_km", 0) >= 1)
    print(f"hecho ({len(lejos_carretera)} puntos a más de 1 km de una carretera para camiones)")
    for s in sin_carretera:
        print(f"   AVISO: {s} no tiene carretera para camiones a menos de {RADIOS_SNAP[-1] // 1000} km")
    time.sleep(PAUSA_SEGUNDOS)

    km = [[None] * n for _ in range(n)]
    horas = [[None] * n for _ in range(n)]
    for k, origenes in enumerate(tandas, 1):
        print(f"  Consulta {k}/{len(tandas)}: orígenes {origenes[0] + 1}–{origenes[-1] + 1}…", end=" ", flush=True)
        resp = consultar(clave, puntos, origenes)
        for fila, i in enumerate(origenes):
            for j in range(n):
                d = resp["distances"][fila][j]
                t = resp["durations"][fila][j]
                # Se suma el tramo de acceso (de la carretera al almacén) en origen y destino
                acceso = 0 if i == j else puntos[i].get("acceso_km", 0) + puntos[j].get("acceso_km", 0)
                km[i][j] = None if d is None else round(d + acceso, 1)
                horas[i][j] = None if t is None else round(t / 3600 + acceso / VEL_ACCESO, 3)   # segundos → horas
        print("hecho")
        if k < len(tandas):
            time.sleep(PAUSA_SEGUNDOS)

    # Huecos: pares sin ruta para camión (accesos locales restringidos). Se rellenan con el perfil coche.
    # Un punto "problemático" es el que no tiene ruta de camión con la mayoría de los demás
    nulos = [sum(km[i][j] is None for j in range(n)) + sum(km[j][i] is None for j in range(n)) for i in range(n)]
    huecos = [i for i in range(n) if nulos[i] > n]
    if huecos:
        print(f"  {len(huecos)} puntos con accesos que el perfil camión no usa: se completan con el perfil coche…", end=" ", flush=True)
        tanda = max(1, MAX_COMBINACIONES // n)
        for a in range(0, len(huecos), tanda):
            grupo = huecos[a:a + tanda]
            for origenes, destinos in [(grupo, None), (list(range(n)), grupo)]:
                time.sleep(PAUSA_SEGUNDOS)
                resp = consultar(clave, puntos, origenes, destinos, "driving-car")
                cols = destinos if destinos is not None else list(range(n))
                for fila, i in enumerate(origenes):
                    for col, j in enumerate(cols):
                        d, t = resp["distances"][fila][col], resp["durations"][fila][col]
                        if km[i][j] is None and d is not None:
                            acceso = 0 if i == j else puntos[i].get("acceso_km", 0) + puntos[j].get("acceso_km", 0)
                            km[i][j] = round(d + acceso, 1)
                            horas[i][j] = round(t / 3600 + acceso / VEL_ACCESO, 3)
        print("hecho")
        for i in huecos:
            if i:
                puntos[i]["perfil_coche"] = True

    # Comprobaciones: puntos a los que no se puede llegar por carretera
    sin_ruta = [puntos[j]["nombre"] for j in range(1, n) if km[0][j] is None]
    if sin_ruta:
        print(f"\nAVISO: {len(sin_ruta)} destinos sin ruta por carretera desde Mataró (el motor usará la estimación en línea recta):")
        for s in sin_ruta:
            print("   -", s)

    SALIDA.write_text(json.dumps({
        "perfil": "driving-hgv",
        "fuente": "OpenRouteService Matrix API",
        "generado": datetime.now().isoformat(timespec="seconds"),
        "ids": [p["id"] for p in puntos],   # 'origen' y los IdDestino, en el mismo orden que las filas
        "acceso_km": [p.get("acceso_km") for p in puntos],                 # distancia de la carretera al almacén
        "carretera": [[p.get("ruta_lon"), p.get("ruta_lat")] for p in puntos],  # punto de la carretera usado
        "perfil_coche": [p["id"] for p in puntos if p.get("perfil_coche")],     # últimos km por vía local
        "km": km,
        "horas": horas,
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # Resumen para comprobar que los números tienen sentido
    validos = [(km[0][j], horas[0][j], puntos[j]["nombre"]) for j in range(1, n) if km[0][j] is not None]
    lejos = max(validos)
    cerca = min(validos)
    print(f"\nGuardado en {SALIDA}")
    if huecos:
        print(f"Puntos con tramo final por vía local: {', '.join(puntos[i]['nombre'] for i in huecos if i)}")
    print(f"Destino más cercano a Mataró: {cerca[2]}, {cerca[0]:.0f} km, {cerca[1]:.1f} h")
    print(f"Destino más lejano a Mataró: {lejos[2]}, {lejos[0]:.0f} km, {lejos[1]:.1f} h")


if __name__ == "__main__":
    main()
