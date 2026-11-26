"""Parsea el dump MySQL de BDIADelivery y genera un JSON compacto para el frontend.

Uso: python3 -I parse_sql.py <dump.sql> <salida.json>
"""
import json
import re
import sys
from collections import defaultdict
from datetime import datetime, timedelta

src, out = sys.argv[1], sys.argv[2]
sql = open(src, encoding="utf-8").read()

# Cada bloque INSERT INTO <Tabla> (...) VALUES ... ;
block_re = re.compile(r"INSERT INTO (\w+) \(([^)]*)\) VALUES\s*(.*?);\s*$", re.S | re.M)
# Una fila: (...) — respetando comillas simples y paréntesis anidados (ST_GeomFromText)
def split_rows(body):
    rows, depth, cur, inq = [], 0, [], False
    i = 0
    while i < len(body):
        c = body[i]
        if inq:
            cur.append(c)
            if c == "'":
                if i + 1 < len(body) and body[i + 1] == "'":
                    cur.append("'"); i += 1
                else:
                    inq = False
        else:
            if c == "'":
                inq = True; cur.append(c)
            elif c == "(":
                depth += 1
                if depth > 1: cur.append(c)
            elif c == ")":
                depth -= 1
                if depth == 0:
                    rows.append("".join(cur)); cur = []
                else:
                    cur.append(c)
            elif depth > 0:
                cur.append(c)
        i += 1
    return rows

def split_fields(row):
    out, depth, cur, inq = [], 0, [], False
    for c in row:
        if inq:
            cur.append(c)
            if c == "'": inq = False
            continue
        if c == "'": inq = True; cur.append(c); continue
        if c == "(": depth += 1
        if c == ")": depth -= 1
        if c == "," and depth == 0:
            out.append("".join(cur).strip()); cur = []
        else:
            cur.append(c)
    out.append("".join(cur).strip())
    return [v[1:-1].replace("''", "'") if v.startswith("'") and v.endswith("'") else v for v in out]

tables = defaultdict(list)
for m in block_re.finditer(sql):
    t, cols = m.group(1), [c.strip() for c in m.group(2).split(",")]
    for r in split_rows(m.group(3)):
        tables[t].append(dict(zip(cols, split_fields(r))))

for t, rows in tables.items():
    print(f"{t}: {len(rows)} filas", file=sys.stderr)

provincias = {int(r["IdProvincia"]): r["Nombre"] for r in tables["Provincias"]}
productos = {int(r["IdProducto"]): {
    "n": r["Nombre"], "p": float(r["PrecioVenta"]),
    "f": int(r["TiempoFabricacionMedioDias"]), "c": int(r["CaducidadDias"])} for r in tables["Productos"]}
destinos = {int(r["IdDestino"]): {
    "ciudad": r["Ciudad"], "dir": r["Direccion"], "prov": provincias.get(int(r["IdProvincia"])) if r["IdProvincia"] not in ("NULL", "") else None,
    "pais": r["Pais"], "cp": r["CodigoPostal"], "lat": float(r["Latitud"]), "lon": float(r["Longitud"])} for r in tables["Destinos"]}
clientes = {int(r["IdCliente"]): r["Nombre"] for r in tables["Clientes"]}

lineas = defaultdict(list)
for r in tables["LineasPedido"]:
    lineas[int(r["IdPedido"])].append((int(r["IdProducto"]), int(r["Cantidad"])))

pedidos = []
for r in tables["Pedidos"]:
    pid = int(r["IdPedido"])
    fecha = datetime.strptime(r["FechaPedido"], "%Y-%m-%d %H:%M:%S")
    ls = lineas.get(pid, [])
    if not ls:
        continue
    unidades = sum(q for _, q in ls)
    importe = sum(productos[p]["p"] * q for p, q in ls)
    # Fecha caducidad = FechaPedido + 1 (empieza a fabricar al día siguiente) + TiempoFabricación + DíasCaducidad
    # El enunciado da la fórmula sin el +1; lo dejamos como parámetro en el frontend (diasInicio).
    cad_min = min(productos[p]["f"] + productos[p]["c"] for p, _ in ls)
    fab_max = max(productos[p]["f"] for p, _ in ls)
    crit = min(ls, key=lambda x: productos[x[0]]["f"] + productos[x[0]]["c"])[0]
    minc = min(productos[p]["c"] for p, _ in ls)  # vida útil mínima desde fabricación
    pedidos.append({
        "id": pid, "fecha": r["FechaPedido"], "cli": int(r["IdCliente"]), "dest": int(r["IdDestino"]),
        "lin": len(ls), "u": unidades, "imp": round(importe, 2),
        "cad": cad_min,          # días desde el pedido hasta caducar (sin el +1)
        "fab": fab_max,          # días hasta que el pedido completo está fabricado
        "crit": crit,            # producto que marca la caducidad (fórmula literal)
        "minc": minc,            # días de vida útil del producto más perecedero
    })

used_dest = sorted({p["dest"] for p in pedidos})
used_cli = sorted({p["cli"] for p in pedidos})
used_prod = sorted({p["crit"] for p in pedidos})

data = {
    "origen": {"nombre": "IA DELIVERY SL · Mataró", "lat": 41.5381, "lon": 2.4445},
    "pedidos": pedidos,
    "destinos": {d: destinos[d] for d in used_dest},
    "todosDestinos": [[d, v["lat"], v["lon"]] for d, v in destinos.items()],
    "clientes": {c: clientes.get(c, f"Cliente {c}") for c in used_cli},
    "productosCriticos": {p: productos[p] for p in used_prod},
    "stats": {
        "nProductos": len(productos), "nDestinos": len(destinos), "nClientes": len(clientes),
        "nPedidos": len(pedidos), "nLineas": sum(p["lin"] for p in pedidos),
        "paises": sorted({v["pais"] for v in destinos.values()}),
    },
}
json.dump(data, open(out, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(json.dumps(data["stats"], ensure_ascii=False), file=sys.stderr)
