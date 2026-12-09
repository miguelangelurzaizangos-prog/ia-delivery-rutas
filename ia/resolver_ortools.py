"""
Referencia profesional: Google OR-Tools (solver de rutas de Google, gratuito y de código abierto).

Resuelve el mismo reparto real (ia/datos/escenario_<modo>.json) con las mismas reglas:
  · capacidad del vehículo (palés, kg y m³ en el modo realista; unidades en el del enunciado)
  · cada pedido llega antes de su límite de caducidad, con la normativa básica del conductor
    (45 min de pausa cada 4,5 h, 9 h de conducción al día, 11 h de descanso)
  · objetivo: los mínimos km totales
Cada "vehículo" de OR-Tools es un viaje; luego el simulador encadena viajes en el mismo camión
igual que con los otros métodos, así la comparación es justa.

  python ia/resolver_ortools.py --segundos 120
Escribe web/data/ortools.json con las rutas (ids de pedido) por modo y tipo de vehículo.
"""
import argparse
import json
import math
import os
import subprocess
import time

from ortools.constraint_solver import pywrapcp, routing_enums_pb2

AQUI = os.path.dirname(os.path.abspath(__file__))
SALIDA = os.path.join(AQUI, '..', 'web', 'data', 'ortools.json')

VEHICULOS = {
    'trailer': {'pales': 33, 'kg': 25000, 'm3': 85},
    'rigido': {'pales': 18, 'kg': 9350, 'm3': 40},
    'homogeneo': {'u': 30000},
}
ESCALA_T = 100        # el tiempo va en centésimas de hora (OR-Tools trabaja con enteros)


def conduccion_maxima(limite_h):
    """
    Al revés que el tiempo de la normativa: con 'limite_h' horas desde la salida, cuántas horas
    de trabajo (conducir + descargar) caben como máximo. Un día completo son 9 h de conducción
    + 45 min de pausa + 11 h de descanso = 20,75 h.
    """
    dias = math.floor(limite_h / 20.75)
    r = limite_h - 20.75 * dias
    hoy = r if r <= 4.5 else (r - 0.75 if r <= 9.75 else 9.0)
    return 9.0 * dias + hoy


def resolver(modo, vehiculo, segundos, holgura=0.97, holguras=None):
    e = json.load(open(os.path.join(AQUI, 'datos', f'escenario_{modo}.json'), encoding='utf-8'))
    nodos = e['nodos']
    N = len(nodos)
    v = VEHICULOS[vehiculo]
    P = e['P']
    # Pedidos que caben en este vehículo (los que no, van solos en otro vehículo)
    if 'u' in v:
        dims = [('u', v['u'], [0] + [n['u'] for n in nodos])]
        servicio = [0] + [P['descarga'] for _ in nodos]
    else:
        dims = [(k, v[k], [0] + [n[k] for n in nodos]) for k in ('pales', 'kg', 'm3')]
        servicio = [0] + [P['descargaFija'] + P['minPale'] * n['pales'] / 60 for n in nodos]
    cabe = [all(d[2][i + 1] <= d[1] for d in dims) for i in range(N)]
    usar = [i for i in range(N) if cabe[i]]
    fuera = [[nodos[i]['id']] for i in range(N) if not cabe[i]]
    loc = [0] + [i + 1 for i in usar]          # índice en la matriz del escenario
    n = len(loc)
    K = n                                       # como mucho un viaje por pedido

    man = pywrapcp.RoutingIndexManager(n, K, 0)
    rt = pywrapcp.RoutingModel(man)

    km = e['km']
    horas = e['horas']

    def coste(a, b):
        return int(round(km[loc[man.IndexToNode(a)]][loc[man.IndexToNode(b)]] * 1000))   # metros
    cb = rt.RegisterTransitCallback(coste)
    rt.SetArcCostEvaluatorOfAllVehicles(cb)

    for nombre, cap, dem in dims:
        escala = 1000 if nombre in ('m3',) else 1
        def demanda(a, dem=dem, escala=escala):
            nd = man.IndexToNode(a)
            return int(math.ceil(dem[loc[nd]] * escala)) if nd else 0
        dc = rt.RegisterUnaryTransitCallback(demanda)
        rt.AddDimensionWithVehicleCapacity(dc, 0, [int(cap * escala)] * K, True, f'carga_{nombre}')

    # Tiempo de trabajo acumulado (conducción + descargas) desde la salida
    def tiempo(a, b):
        na, nb = man.IndexToNode(a), man.IndexToNode(b)
        return int(math.ceil((horas[loc[na]][loc[nb]] + servicio[loc[na]]) * ESCALA_T))
    tc = rt.RegisterTransitCallback(tiempo)
    rt.AddDimension(tc, 0, 10_000 * ESCALA_T, True, 'tiempo')
    dim_t = rt.GetDimensionOrDie('tiempo')
    for j in range(1, n):
        h = (holguras or {}).get(nodos[loc[j] - 1]['id'], holgura)
        lim = conduccion_maxima(nodos[loc[j] - 1]['limiteH']) * h
        dim_t.CumulVar(man.NodeToIndex(j)).SetMax(int(lim * ESCALA_T))

    par = pywrapcp.DefaultRoutingSearchParameters()
    par.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.SAVINGS
    par.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    par.time_limit.FromSeconds(int(segundos))
    t0 = time.time()
    sol = rt.SolveWithParameters(par)
    seg = time.time() - t0
    if sol is None:
        raise RuntimeError(f'OR-Tools no encontró solución para {modo}/{vehiculo}')
    rutas = []
    for k in range(K):
        i = rt.Start(k)
        r = []
        i = sol.Value(rt.NextVar(i))
        while not rt.IsEnd(i):
            r.append(nodos[loc[man.IndexToNode(i)] - 1]['id'])
            i = sol.Value(rt.NextVar(i))
        if r:
            rutas.append(r)
    total_km = sol.ObjectiveValue() / 1000
    return {'rutas': rutas + fuera, 'km': round(total_km, 1), 'segundos': round(seg, 1), 'viajes': len(rutas) + len(fuera)}


def validar(modo, vehiculo, rutas):
    """Pregunta al simulador completo (JS) qué viajes llegan tarde."""
    q = json.dumps({'modo': modo, 'vehiculo': vehiculo, 'rutas': rutas})
    r = subprocess.run(['node', os.path.join(AQUI, 'validar_rutas.js')], input=q, capture_output=True, text=True, check=True)
    return json.loads(r.stdout)


def resolver_validado(modo, vehiculo, segundos, iteraciones=4):
    """
    OR-Tools trabaja con una versión simplificada del tiempo (no conoce la hora punta, la meteo ni
    los horarios de cada cliente). Por eso se comprueba cada solución con el simulador completo
    y, si algún pedido llega tarde, se le exige a OR-Tools más margen para ese pedido y se vuelve
    a resolver (como un planificador que corrige el plan).
    """
    holguras, total, hist, mejor = {}, 0.0, [], None
    for it in range(iteraciones):
        r = resolver(modo, vehiculo, segundos, holguras=holguras)
        total += r['segundos']
        v = validar(modo, vehiculo, r['rutas'])
        tarde = sum(len(d['tarde']) for d in v['detalle'])
        hist.append({'km': r['km'], 'viajes': r['viajes'], 'tarde': tarde})
        print(f'  iteración {it + 1}: {r["viajes"]} viajes, {r["km"]:.0f} km, {tarde} pedidos tarde', flush=True)
        if mejor is None or (tarde, r['km']) < (mejor[0], mejor[1]['km']):
            mejor = (tarde, r)
        if not v['malos']:
            break
        # Margen acumulado: los pedidos que llegan tarde lo conservan en las siguientes vueltas
        for d in v['detalle']:
            for pid in d['tarde']:
                holguras[pid] = holguras.get(pid, 0.97) * 0.85
    r = mejor[1]
    r['segundos'] = round(total, 1)
    r['iteraciones'] = hist
    r['tardeSegunSimulador'] = mejor[0]
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--segundos', type=float, default=60)
    ap.add_argument('--iteraciones', type=int, default=6)
    ap.add_argument('--casos', default='enunciado:homogeneo,realista:trailer,realista:rigido',
                    help='qué resolver; los demás se conservan del ortools.json anterior')
    a = ap.parse_args()
    casos = a.casos.split(',')
    out = {'fuente': 'Google OR-Tools 9.15 (Routing, GUIDED_LOCAL_SEARCH, solución inicial por ahorros)',
           'segundosPorIteracion': a.segundos, 'soluciones': {}}
    if os.path.exists(SALIDA):
        out['soluciones'] = json.load(open(SALIDA, encoding='utf-8')).get('soluciones', {})
    total = 0.0
    for caso in casos:
        modo, veh = caso.split(':')
        if True:
            print(f'{modo} / {veh}', flush=True)
            r = resolver_validado(modo, veh, a.segundos, a.iteraciones)
            out['soluciones'][f'{modo}:{veh}'] = r
            total += r['segundos']
            print(f'{modo:9s} {veh:9s} {r["viajes"]:3d} viajes  {r["km"]:9.1f} km  ({r["segundos"]} s)', flush=True)
    out['segundos'] = round(max(s['segundos'] for s in out['soluciones'].values()), 1)
    json.dump(out, open(SALIDA, 'w', encoding='utf-8'), ensure_ascii=False)


if __name__ == '__main__':
    main()
