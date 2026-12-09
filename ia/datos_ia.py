"""
Datos para la IA: repartos inventados para entrenar y el reparto real (los 133 pedidos).

Los repartos de entrenamiento se generan con destinos REALES de la base de datos del grupo
(1.500 centros logísticos de clientes) y pedidos parecidos a los reales (palés, kg, unidades),
con caducidades, velocidades y tiempos de descarga variados. Así la red aprende a repartir en
la península en general, no a memorizar un único reparto.
"""
import json
import math
import os
import random

import torch

from modelo import Instancia, normalizar_xy, tiempo_transcurrido

AQUI = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(AQUI, '..', 'web', 'data')

VEHICULOS = {
    'trailer': {'pales': 33, 'kg': 25000, 'm3': 85},
    'rigido': {'pales': 18, 'kg': 9350, 'm3': 40},
    'homogeneo': {'u': 30000},
}


def _haversine(lat1, lon1, lat2, lon2):
    """Distancias en línea recta (km) entre todos los pares: tensores (..., N) y (..., M) → (..., N, M)."""
    la1, lo1 = torch.deg2rad(lat1)[..., :, None], torch.deg2rad(lon1)[..., :, None]
    la2, lo2 = torch.deg2rad(lat2)[..., None, :], torch.deg2rad(lon2)[..., None, :]
    a = torch.sin((la2 - la1) / 2) ** 2 + torch.cos(la1) * torch.cos(la2) * torch.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0 * torch.asin(torch.sqrt(a.clamp(0, 1)))


class Generador:
    def __init__(self, semilla=0):
        p = json.load(open(os.path.join(WEB, 'pedidos.json'), encoding='utf-8'))
        self.origen = (p['origen']['lat'], p['origen']['lon'])
        pool = [(d[1], d[2]) for d in p['todosDestinos']]
        self.lat = torch.tensor([x[0] for x in pool])
        self.lon = torch.tensor([x[1] for x in pool])
        ped = p['pedidos']
        self.ped = torch.tensor([[q['u'], math.ceil(q['m3'] / 1.4 - 1e-9), q['kg'], q['m3']] for q in ped], dtype=torch.float)
        self.g = torch.Generator().manual_seed(semilla)
        random.seed(semilla)

    def _u(self, *forma, lo=0.0, hi=1.0):
        return lo + (hi - lo) * torch.rand(*forma, generator=self.g)

    def lote(self, B, N):
        """B repartos de N pedidos cada uno."""
        idx = torch.randint(len(self.lat), (B, N), generator=self.g)
        lat = torch.cat([torch.full((B, 1), self.origen[0]), self.lat[idx]], 1)
        lon = torch.cat([torch.full((B, 1), self.origen[1]), self.lon[idx]], 1)
        x, y = normalizar_xy(lat, lon)
        xy = torch.stack([x, y], -1)

        recta = _haversine(lat, lon, lat, lon)
        factor = self._u(B, 1, 1, lo=1.28, hi=1.42) * self._u(B, N + 1, N + 1, lo=0.95, hi=1.05)
        km = recta * factor
        km = km * (1 - torch.eye(N + 1))[None]
        vel = self._u(B, 1, 1, lo=72, hi=82) * self._u(B, N + 1, N + 1, lo=0.93, hi=1.07)
        horas = km / vel

        # Pedidos parecidos a los reales, en un vehículo de tamaño variable
        q = self.ped[torch.randint(len(self.ped), (B, N), generator=self.g)] * self._u(B, N, 1, lo=0.7, hi=1.3)
        tipo = torch.randint(3, (B,), generator=self.g)
        escala = self._u(B, lo=0.8, hi=1.25)
        dem = torch.zeros(B, N)
        for b in range(B):
            if tipo[b] == 2:
                dem[b] = q[b, :, 0] / (30000 * escala[b])
            else:
                v = VEHICULOS['trailer' if tipo[b] == 0 else 'rigido']
                dem[b] = torch.maximum(torch.ceil(q[b, :, 1]) / (v['pales'] * escala[b]), q[b, :, 2] / (v['kg'] * escala[b]))
        dem = dem.clamp(max=1.0)
        demanda = torch.cat([torch.zeros(B, 1), dem], 1)

        base = self._u(B, 1, lo=36, hi=66)
        variar = (self._u(B, 1) < 0.2).float()
        limite = base * (1 - variar * self._u(B, N, lo=0, hi=0.25))
        servicio = self._u(B, lo=0.4, hi=0.9)
        # Cada pedido tiene que poder servirse yendo directo
        directo = tiempo_transcurrido(horas[:, 0, 1:]) + servicio[:, None]
        limite = torch.maximum(limite, directo + 0.5)
        limite = torch.cat([torch.full((B, 1), 1e4), limite], 1)
        return Instancia(xy, demanda, limite, km, horas, servicio)


def instancia_real(modo, vehiculo):
    """El reparto real exportado por ia/exportar_escenario.js, para un tipo de vehículo."""
    e = json.load(open(os.path.join(AQUI, 'datos', f'escenario_{modo}.json'), encoding='utf-8'))
    nodos = e['nodos']
    lat = torch.tensor([e['origen']['lat']] + [n['lat'] for n in nodos])
    lon = torch.tensor([e['origen']['lon']] + [n['lon'] for n in nodos])
    x, y = normalizar_xy(lat, lon)
    v = VEHICULOS[vehiculo]
    if 'u' in v:
        dem = [n['u'] / v['u'] for n in nodos]
        servicio = e['P']['descarga']
    else:
        dem = [max(n['pales'] / v['pales'], n['kg'] / v['kg'], n['m3'] / v['m3']) for n in nodos]
        servicio = e['P']['descargaFija'] + e['P']['minPale'] * sum(n['pales'] for n in nodos) / len(nodos) / 60
    inst = Instancia(
        torch.stack([x, y], -1)[None],
        torch.tensor([[0.0] + dem]),
        torch.tensor([[1e4] + [n['limiteH'] for n in nodos]]),
        torch.tensor(e['km'], dtype=torch.float)[None],
        torch.tensor(e['horas'], dtype=torch.float)[None],
        torch.tensor([servicio]),
    )
    return inst, e


class GeneradorReal:
    """
    Especialización (fine-tuning): variaciones del reparto real (los mismos destinos con pedidos
    un poco distintos) para que la red se especialice en el problema de IA Delivery sin
    aprenderse de memoria una única solución.
    """

    def __init__(self, semilla=0):
        self.base = [instancia_real('realista', 'trailer')[0], instancia_real('realista', 'rigido')[0],
                     instancia_real('enunciado', 'homogeneo')[0]]
        self.g = torch.Generator().manual_seed(semilla)

    def lote(self, B, N=None):
        k = int(torch.randint(len(self.base), (1,), generator=self.g))
        b = self.base[k]
        n1 = b.N1
        dem = b.demanda.expand(B, n1) * (0.85 + 0.3 * torch.rand(B, n1, generator=self.g))
        dem = dem.clamp(max=1.0)
        dem[:, 0] = 0
        lim = b.limite.expand(B, n1) * (0.92 + 0.16 * torch.rand(B, 1, generator=self.g))
        lim[:, 0] = 1e4
        return Instancia(b.xy.expand(B, n1, 2).clone(), dem, lim, b.km.expand(B, n1, n1).clone(),
                         b.horas.expand(B, n1, n1).clone(), b.servicio.expand(B).clone())
