"""Tabla en Markdown con los resultados de ia/resultados/comparacion.json (para README y notas)."""
import json
import os

AQUI = os.path.dirname(os.path.abspath(__file__))
R = json.load(open(os.path.join(AQUI, 'resultados', 'comparacion.json'), encoding='utf-8'))
num = lambda x: f'{x:,.0f}'.replace(',', '.')
ORDEN = ['ahorros', 'ortools', 'ia', 'ia+mejora', 'vecino', 'directo']


def tabla(modo):
    filas = R[modo]
    cw = filas['ahorros']['kmPlan']
    out = ['| Método | Vehículos | Viajes | Km (plan) | vs Clarke-Wright | Coste (plan) | A tiempo | Cálculo |', '|---|---:|---:|---:|---:|---:|---:|---:|']
    for k in ORDEN:
        f = filas.get(k)
        if not f or 'error' in f:
            continue
        dif = (f['kmPlan'] / cw - 1) * 100
        calc = f"{f['segundosOffline']:.0f} s (Python)" if k == 'ortools' and f.get('segundosOffline') else f"{f['msAlgoritmo'] / 1000:.1f} s"
        out.append(f"| {f['nombre']} | {f['flota']} | {f['viajes']} | {num(f['kmPlan'])} | {dif:+.1f} % | {num(f['costePlan'])} € | {f['aTiempoPlan']}/{f['pedidos']} | {calc} |")
    return '\n'.join(out)


if __name__ == '__main__':
    for modo in ('realista', 'enunciado'):
        print(f'\n**Modo {modo}**\n')
        print(tabla(modo))
    if 'robustez' in R:
        print('\n**Incertidumbre** (10 tiradas de incidencias "muchas"): pedidos tarde de media\n')
        for k, v in R['robustez'].items():
            print(f"- {R['realista'][k]['nombre']}: {v['media']:.1f} de media, {v['max']} en el peor caso")
    if 'generalizacion' in R:
        print('\n**Generalización** (escenarios que la IA no vio al entrenar)\n')
        print('| Escenario | Clarke-Wright | IA propia | Diferencia |\n|---|---:|---:|---:|')
        for g in R['generalizacion']:
            a, b = g['ahorros'], g['ia']
            if 'error' in a or 'error' in b:
                continue
            print(f"| {g['nombre']} | {a['flota']} veh · {num(a['kmPlan'])} km | {b['flota']} veh · {num(b['kmPlan'])} km | {(b['kmPlan'] / a['kmPlan'] - 1) * 100:+.1f} % |")
