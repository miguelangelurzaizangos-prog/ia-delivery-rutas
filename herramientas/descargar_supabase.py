"""Descarga la base de datos del grupo desde Supabase y genera web/data/pedidos.json.

Hace lo mismo que parse_sql.py, pero lee de Supabase (proyecto P1-Logistica). Así entra
el volumen de cada producto (productos.volumen_litros), que el volcado .sql no tiene.

Uso (desde la carpeta del proyecto):
    pip install "psycopg[binary]"
    python herramientas/descargar_supabase.py web/data/pedidos.json

Conexión: la misma que usa el grupo, la cadena SUPABASE_DB_URL del archivo .env (Supabase →
Connect → Session pooler, con la contraseña puesta). Si no está, se intenta la API REST con
SUPABASE_URL y SUPABASE_KEY (clave publicable), que solo funciona si el rol anon puede leer
las tablas. El .env no se sube a GitHub (está en .gitignore).

Peso: la base de datos no trae el peso de cada producto. Se estima por familia a partir
del envase que describe 001_volumen_productos.sql (por ejemplo, brik de 1 L ≈ 1,04 kg),
más un 5 % de cartón y film. Se puede ajustar en PESO_KG.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

# Peso por unidad (kg) según la familia del producto. ESTIMADO: la BD no trae pesos.
PESO_KG = {
    "Croquetas Congeladas": 0.50,  # bolsa de 500 g
    "Ensalada Preparada": 0.27,    # bol de 250 g
    "Fuet Extra": 0.18,            # pieza de 170 g
    "Gazpacho Fresco": 1.05,       # brik de 1 L
    "Jamón Cocido": 0.27,          # bandeja de loncheado de 250 g
    "Leche Entera": 1.04,          # brik de 1 L
    "Pizza Refrigerada": 0.45,     # pizza con caja
    "Queso Semicurado": 1.00,      # cuña o pieza de 1 kg
    "Tomate Triturado": 1.03,      # brik de 1 kg
    "Yogur Natural": 0.52,         # pack de 4 x 125 g
}
EMBALAJE = 1.05  # cajas de cartón y film del palé


def cargar_env() -> None:
    """Lee SUPABASE_URL y SUPABASE_KEY de un .env en la carpeta del proyecto, si existe."""
    env = Path(__file__).resolve().parent.parent / ".env"
    if env.exists():
        for linea in env.read_text(encoding="utf-8").splitlines():
            if "=" in linea and not linea.lstrip().startswith("#"):
                k, v = linea.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"'))


def tabla(url: str, clave: str, nombre: str, columnas: str) -> list[dict]:
    """Descarga una tabla entera por la API REST de Supabase, de 1.000 en 1.000 filas."""
    filas: list[dict] = []
    paso = 1000
    while True:
        q = urllib.parse.urlencode({"select": columnas})
        req = urllib.request.Request(
            f"{url}/rest/v1/{nombre}?{q}",
            headers={"apikey": clave, "Range-Unit": "items", "Range": f"{len(filas)}-{len(filas) + paso - 1}",
                     # Las claves nuevas (sb_publishable_...) van solo en "apikey"; las antiguas (JWT) también como Bearer
                     **({} if clave.startswith("sb_") else {"Authorization": f"Bearer {clave}"})},
        )
        with urllib.request.urlopen(req, timeout=60) as r:
            lote = json.loads(r.read())
        filas += lote
        if len(lote) < paso:
            break
    print(f"{nombre}: {len(filas)} filas", file=sys.stderr)
    return filas


def tablas_postgres(dsn: str) -> dict[str, list[dict]]:
    """Lee las tablas con una conexión directa a la base de datos (como hace el resto del grupo)."""
    import psycopg  # pip install "psycopg[binary]"
    consultas = {
        "provincias": "select id_provincia, nombre from provincias",
        "productos": "select id_producto, nombre, precio_venta, tiempo_fabricacion_medio_dias, caducidad_dias, volumen_litros from productos",
        "destinos": "select id_destino, direccion, ciudad, id_provincia, pais, codigo_postal, latitud, longitud from destinos",
        "clientes": "select id_cliente, nombre from clientes",
        "lineas_pedido": "select id_pedido, id_producto, cantidad from lineas_pedido",
        "pedidos": "select id_pedido, to_char(fecha_pedido, 'YYYY-MM-DD HH24:MI:SS') as fecha_pedido, id_cliente, id_destino from pedidos",
    }
    out = {}
    with psycopg.connect(dsn) as con, con.cursor() as cur:
        for nombre, sql in consultas.items():
            cur.execute(sql)
            cols = [c.name for c in cur.description]
            out[nombre] = [dict(zip(cols, fila)) for fila in cur.fetchall()]
            print(f"{nombre}: {len(out[nombre])} filas", file=sys.stderr)
    return out


def familia(nombre: str) -> str | None:
    for f in PESO_KG:
        if nombre.startswith(f + " ") or nombre.startswith(f.replace("ó", "o") + " "):
            return f
    return None


def por_familia(pr: list[tuple[dict, int]], idx: dict[str, int]) -> list[int]:
    """Unidades del pedido de cada familia de producto, en el orden de "familias"."""
    u = [0] * len(idx)
    for p, q in pr:
        u[idx[familia(p["n"]) or p["n"].rsplit(" ", 1)[0]]] += q
    return u


def main() -> None:
    cargar_env()
    salida = sys.argv[1] if len(sys.argv) > 1 else "web/data/pedidos.json"
    dsn = os.environ.get("SUPABASE_DB_URL")
    if dsn:
        T = tablas_postgres(dsn)
    else:
        url = os.environ.get("SUPABASE_URL", "https://fqubnqrfiorneduhbsdt.supabase.co").rstrip("/")
        clave = os.environ.get("SUPABASE_KEY")
        if not clave:
            sys.exit("Falta la conexión: pon SUPABASE_DB_URL (o SUPABASE_URL y SUPABASE_KEY) en el archivo .env.")
        T = {
            "provincias": tabla(url, clave, "provincias", "id_provincia,nombre"),
            "productos": tabla(url, clave, "productos", "id_producto,nombre,precio_venta,tiempo_fabricacion_medio_dias,caducidad_dias,volumen_litros"),
            "destinos": tabla(url, clave, "destinos", "id_destino,direccion,ciudad,id_provincia,pais,codigo_postal,latitud,longitud"),
            "clientes": tabla(url, clave, "clientes", "id_cliente,nombre"),
            "lineas_pedido": tabla(url, clave, "lineas_pedido", "id_pedido,id_producto,cantidad"),
            "pedidos": tabla(url, clave, "pedidos", "id_pedido,fecha_pedido,id_cliente,id_destino"),
        }

    provincias = {r["id_provincia"]: r["nombre"] for r in T["provincias"]}
    productos = {}
    sin_peso = 0
    for r in T["productos"]:
        fam = familia(r["nombre"])
        if fam is None:
            sin_peso += 1
        productos[r["id_producto"]] = {
            "n": r["nombre"], "p": float(r["precio_venta"]), "f": int(r["tiempo_fabricacion_medio_dias"]),
            "c": int(r["caducidad_dias"]), "l": float(r["volumen_litros"] or 0),
            "kg": PESO_KG.get(fam, 0.6) * EMBALAJE,
        }
    if sin_peso:
        print(f"Aviso: {sin_peso} productos sin familia conocida; se les pone 0,6 kg.", file=sys.stderr)
    destinos = {r["id_destino"]: {
        "ciudad": r["ciudad"], "dir": r["direccion"], "prov": provincias.get(r["id_provincia"]),
        "pais": r["pais"], "cp": r["codigo_postal"], "lat": float(r["latitud"]), "lon": float(r["longitud"]),
    } for r in T["destinos"]}
    clientes = {r["id_cliente"]: r["nombre"] for r in T["clientes"]}
    lineas = defaultdict(list)
    for r in T["lineas_pedido"]:
        lineas[r["id_pedido"]].append((r["id_producto"], int(r["cantidad"])))

    # Familias de producto (Leche Entera, Yogur Natural…): litros y kg por unidad, para enseñar
    # en cada pedido qué lleva y cuánto ocupa. En la BD todos los productos de una familia
    # tienen el mismo volumen.
    nombres_fam = sorted({familia(p["n"]) or p["n"].rsplit(" ", 1)[0] for p in productos.values()})
    idx_fam = {f: i for i, f in enumerate(nombres_fam)}
    vol_fam: dict[str, float] = {}
    for p in productos.values():
        vol_fam.setdefault(familia(p["n"]) or p["n"].rsplit(" ", 1)[0], p["l"])

    pedidos = []
    for r in sorted(T["pedidos"], key=lambda r: r["id_pedido"]):
        ls = lineas.get(r["id_pedido"], [])
        if not ls:
            continue
        pr = [(productos[p], q) for p, q in ls]
        crit = min(ls, key=lambda x: productos[x[0]]["f"] + productos[x[0]]["c"])[0]
        pedidos.append({
            "id": r["id_pedido"], "fecha": str(r["fecha_pedido"]).replace("T", " ")[:19],
            "cli": r["id_cliente"], "dest": r["id_destino"], "lin": len(ls),
            "u": sum(q for _, q in ls),
            "imp": round(sum(p["p"] * q for p, q in pr), 2),
            "cad": min(p["f"] + p["c"] for p, _ in pr),   # días desde el pedido hasta caducar (fórmula del enunciado)
            "fab": max(p["f"] for p, _ in pr),            # días hasta que el pedido completo está fabricado
            "crit": crit,                                 # producto que marca la caducidad
            "minc": min(p["c"] for p, _ in pr),           # vida útil del producto más perecedero
            "m3": round(sum(p["l"] * q for p, q in pr) / 1000, 3),   # volumen del pedido (m³)
            "kg": round(sum(p["kg"] * q for p, q in pr), 1),        # peso estimado del pedido (kg)
            "fam": por_familia(pr, idx_fam),                         # unidades de cada familia
        })

    usados = sorted({p["dest"] for p in pedidos})
    data = {
        "origen": {"nombre": "IA DELIVERY SL · Mataró", "lat": 41.5381, "lon": 2.4445},
        "fuente": "Supabase (P1-Logistica)",
        "pedidos": pedidos,
        "destinos": {d: destinos[d] for d in usados},
        "todosDestinos": [[d, v["lat"], v["lon"]] for d, v in destinos.items()],
        "clientes": {c: clientes.get(c, f"Cliente {c}") for c in sorted({p["cli"] for p in pedidos})},
        "familias": [{"n": f, "l": vol_fam[f], "kg": round(PESO_KG.get(f, 0.6) * EMBALAJE, 3)} for f in nombres_fam],
        "productosCriticos": {p: {k: productos[p][k] for k in ("n", "p", "f", "c")} for p in sorted({p["crit"] for p in pedidos})},
        "stats": {
            "nProductos": len(productos), "nDestinos": len(destinos), "nClientes": len(clientes),
            "nPedidos": len(pedidos), "nLineas": sum(p["lin"] for p in pedidos),
            "paises": sorted({v["pais"] for v in destinos.values()}),
            "m3": round(sum(p["m3"] for p in pedidos), 1), "kg": round(sum(p["kg"] for p in pedidos)),
        },
    }
    with open(salida, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps(data["stats"], ensure_ascii=False), file=sys.stderr)


if __name__ == "__main__":
    main()
