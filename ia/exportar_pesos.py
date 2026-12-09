"""
Pasa los pesos de la red entrenada (ia/modelo/modelo.pt) a web/data/ia-modelo.json para que la
IA funcione en el navegador (web/ia-rutas.js). Cada matriz va en float32 codificada en base64.

  python ia/exportar_pesos.py
"""
import base64
import csv
import json
import os

import torch

from modelo import ModeloRutas

AQUI = os.path.dirname(os.path.abspath(__file__))


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('--carpeta', default='modelo', help='carpeta de ia/ con modelo.pt y registro.csv')
    ap.add_argument('--destino', default=os.path.join(AQUI, '..', 'web', 'data', 'ia-modelo.json'))
    a = ap.parse_args()
    m = ModeloRutas()
    sd = torch.load(os.path.join(AQUI, a.carpeta, 'modelo.pt'))
    m.load_state_dict(sd)
    pesos = {k: base64.b64encode(v.detach().float().contiguous().numpy().tobytes()).decode() for k, v in m.state_dict().items()}
    reg = os.path.join(AQUI, a.carpeta, 'registro.csv')
    entrenamiento = list(csv.DictReader(open(reg))) if os.path.exists(reg) else []
    out = {
        'nombre': 'IA propia de rutas (Attention Model + POMO, aprendizaje por refuerzo)',
        'd': m.d, 'cabezas': m.cabezas, 'capas': len(m.capas), 'ff': m.capas[0].ff[0].out_features,
        'parametros': sum(p.numel() for p in m.parameters()),
        'entrenamiento': {
            'pasos': int(entrenamiento[-1]['paso']) if entrenamiento else None,
            'minutos': float(entrenamiento[-1]['minutos']) if entrenamiento else None,
            'repartos_vistos': int(entrenamiento[-1]['repartos_vistos']) if entrenamiento else None,
        },
        'pesos': pesos,
    }
    del entrenamiento
    dst = a.destino
    json.dump(out, open(dst, 'w'))
    print(f'{dst}: {os.path.getsize(dst) / 1e6:.1f} MB, {out["parametros"]:,} parámetros')


if __name__ == '__main__':
    main()
