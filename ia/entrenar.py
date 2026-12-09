"""
Entrenamiento por refuerzo (POMO): para cada reparto inventado, la red construye P soluciones
que empiezan en destinos distintos. Las que gastan menos km que la media de las P se refuerzan
(se vuelven más probables) y las que gastan más se castigan. No hace falta ninguna solución
"correcta" de ejemplo: la red aprende sola a partir de los km.

  python ia/entrenar.py --minutos 120
Guarda ia/modelo/modelo.pt (el mejor según el reparto real) y ia/modelo/registro.csv (curva).
"""
import argparse
import csv
import os
import random
import time

import torch

from datos_ia import Generador, GeneradorReal, instancia_real
from modelo import ModeloRutas, rollout

AQUI = os.path.dirname(os.path.abspath(__file__))
SALIDA = os.path.join(AQUI, 'modelo')   # se puede cambiar con --salida


@torch.no_grad()
def km_real(modelo, modo, vehiculo, P=64):
    """Km del reparto real con decisión voraz (lo más probable) y P salidas distintas."""
    modelo.eval()
    inst, _ = instancia_real(modo, vehiculo)
    N = inst.N1 - 1
    P = min(P, N)
    primeros = torch.randperm(N, generator=torch.Generator().manual_seed(0))[:P][None] + 1
    km, _, _, est = rollout(modelo, inst, P, muestrear=False, primeros=primeros)
    k = km.argmin()
    modelo.train()
    return km.min().item(), est.rutas.view(-1)[k].item()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--minutos', type=float, default=120)
    ap.add_argument('--B', type=int, default=16)
    ap.add_argument('--P', type=int, default=32)
    ap.add_argument('--lr', type=float, default=2e-4)
    ap.add_argument('--hilos', type=int, default=2)
    ap.add_argument('--continuar', action='store_true')
    ap.add_argument('--cada', type=int, default=25, help='lotes entre evaluaciones con el reparto real')
    ap.add_argument('--especializar', action='store_true', help='fine-tuning con variaciones del reparto real')
    ap.add_argument('--salida', default='modelo', help='carpeta (dentro de ia/) donde se guarda el modelo')
    a = ap.parse_args()
    global SALIDA
    SALIDA = os.path.join(AQUI, a.salida)
    torch.set_num_threads(a.hilos)
    torch.manual_seed(1)
    random.seed(1)
    os.makedirs(SALIDA, exist_ok=True)

    modelo = ModeloRutas()
    opt = torch.optim.Adam(modelo.parameters(), lr=a.lr)
    gen = GeneradorReal(semilla=int(time.time()) % 100000) if a.especializar else Generador(semilla=int(time.time()) % 100000)
    reg_path = os.path.join(SALIDA, 'registro.csv')
    paso, mejor, t_prev = 0, float('inf'), 0.0
    if a.continuar and os.path.exists(os.path.join(SALIDA, 'ultimo.pt')):
        ck = torch.load(os.path.join(SALIDA, 'ultimo.pt'))
        modelo.load_state_dict(ck['modelo']); opt.load_state_dict(ck['opt'])
        for g in opt.param_groups:
            g['lr'] = a.lr                      # el ritmo de aprendizaje es el de esta ejecución
        paso, mejor, t_prev = ck['paso'], ck['mejor'], ck.get('segundos', 0.0)
        print(f'continúo desde el paso {paso} (mejor {mejor:.0f} km)')
    nuevo = not os.path.exists(reg_path) or not a.continuar
    reg = open(reg_path, 'w' if nuevo else 'a', newline='')
    w = csv.writer(reg)
    if nuevo:
        w.writerow(['paso', 'minutos', 'repartos_vistos', 'km_medio_lote', 'km_real_trailer', 'rutas_trailer', 'km_real_enunciado', 'rutas_enunciado', 'fase'])

    t0 = time.time()
    km_hist = []
    while time.time() - t0 < a.minutos * 60:
        N = random.choice([100, 115, 133])
        inst = gen.lote(a.B, N)
        km, logp, _, _ = rollout(modelo, inst, a.P, muestrear=True)
        R = -km / 1000.0
        ventaja = R - R.mean(1, keepdim=True)
        perdida = -(ventaja * logp).mean()
        opt.zero_grad()
        perdida.backward()
        torch.nn.utils.clip_grad_norm_(modelo.parameters(), 1.0)
        opt.step()
        paso += 1
        km_hist.append(km.mean().item() / N)
        if paso % a.cada == 0:
            kt, rt = km_real(modelo, 'realista', 'trailer')
            ke, re = km_real(modelo, 'enunciado', 'homogeneo')
            minutos = (t_prev + time.time() - t0) / 60
            w.writerow([paso, round(minutos, 1), paso * a.B * a.P, round(sum(km_hist) / len(km_hist) * 133), round(kt), int(rt), round(ke), int(re), 'especializacion' if a.especializar else 'general'])
            reg.flush()
            km_hist = []
            print(f'paso {paso:5d}  {minutos:6.1f} min  real tráiler {kt:7.0f} km ({rt:.0f} rutas)  enunciado {ke:7.0f} km ({re:.0f} rutas)', flush=True)
            if kt + ke < mejor:
                mejor = kt + ke
                torch.save(modelo.state_dict(), os.path.join(SALIDA, 'modelo.pt'))
            torch.save({'modelo': modelo.state_dict(), 'opt': opt.state_dict(), 'paso': paso, 'mejor': mejor,
                        'segundos': t_prev + time.time() - t0}, os.path.join(SALIDA, 'ultimo.pt'))
    reg.close()


if __name__ == '__main__':
    main()
