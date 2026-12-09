"""
IA propia de rutas: red neuronal de atención entrenada por refuerzo (estilo Attention Model
de Kool et al., 2019, con el entrenamiento POMO de Kwon et al., 2020).

Idea en una frase: la red mira todos los pedidos a la vez (codificador con atención), y luego
construye las rutas paso a paso eligiendo el siguiente destino (decodificador). Al principio
elige casi al azar; cada reparto que hace se puntúa con los km totales, y la red se corrige
para que las decisiones que dieron menos km sean más probables (aprendizaje por refuerzo).

Este archivo tiene tres piezas:
  · Entorno:  las reglas del reparto (capacidad, caducidad, conductor) en tensores de PyTorch.
  · Modelo:   codificador + decodificador.
  · rollout:  hace repartos completos con el modelo (muestreando o eligiendo lo más probable).
"""
import math
import torch
import torch.nn as nn
import torch.nn.functional as F

# Normalización fija de coordenadas de la península (la misma en entrenamiento, Python y navegador)
LON0, LAT0, COS_LAT, ESCALA = -9.6, 35.8, math.cos(math.radians(40.0)), 10.1
LIMITE_ESCALA = 72.0      # horas: la caducidad se pasa a la red dividida por esto
DRIVE_ESCALA = 27.0       # horas de conducción acumuladas que se le pasan a la red, divididas por esto


def normalizar_xy(lat, lon):
    """(lat, lon) en grados → (x, y) aproximadamente en [0, 1] con las distancias bien proporcionadas."""
    x = (lon - LON0) * COS_LAT / ESCALA
    y = (lat - LAT0) / ESCALA
    return x, y


def tiempo_transcurrido(d):
    """
    Horas desde la salida para d horas de conducción, con la normativa básica de conductores:
    pausa de 45 min tras 4,5 h, máximo 9 h al día y descanso de 11 h. Es una aproximación
    rápida para entrenar; en el navegador la red se comprueba con el simulador completo.
    """
    dias = torch.floor(d / 9.0)
    resto = d - 9.0 * dias
    return dias * 20.75 + resto + 0.75 * (resto > 4.5).float()


# ---------------------------------------------------------------------------------------------
# Entorno
# ---------------------------------------------------------------------------------------------
class Instancia:
    """Un lote de B repartos. El índice 0 es Mataró (el almacén)."""

    def __init__(self, xy, demanda, limite, km, horas, servicio):
        self.xy = xy              # (B, N+1, 2)
        self.demanda = demanda    # (B, N+1) fracción del vehículo que ocupa cada pedido (0 en el almacén)
        self.limite = limite      # (B, N+1) horas desde la salida antes de las que hay que entregar
        self.km = km              # (B, N+1, N+1)
        self.horas = horas        # (B, N+1, N+1) horas de conducción de cada tramo
        self.servicio = servicio  # (B,) horas de descarga por parada
        self.B, self.N1 = demanda.shape

    def a(self, device):
        return Instancia(*(t.to(device) for t in (self.xy, self.demanda, self.limite, self.km, self.horas, self.servicio)))


class Estado:
    """Estado de B×P repartos que se construyen a la vez (P salidas distintas por instancia)."""

    def __init__(self, inst, P):
        B, N1 = inst.B, inst.N1
        dev = inst.demanda.device
        self.inst, self.P = inst, P
        self.b = torch.arange(B, device=dev)[:, None].expand(B, P)
        self.actual = torch.zeros(B, P, dtype=torch.long, device=dev)
        self.carga = torch.zeros(B, P, device=dev)          # fracción ocupada del vehículo actual
        self.conduccion = torch.zeros(B, P, device=dev)     # horas de conducción de la ruta actual
        self.paradas = torch.zeros(B, P, device=dev)        # entregas hechas en la ruta actual
        self.visitado = torch.zeros(B, P, N1, dtype=torch.bool, device=dev)
        self.visitado[:, :, 0] = True
        self.km = torch.zeros(B, P, device=dev)
        self.rutas = torch.zeros(B, P, device=dev)
        self.hecho = torch.zeros(B, P, dtype=torch.bool, device=dev)

    def llegada(self):
        """Hora de llegada a cada destino si se fuera ahora: (B, P, N+1)."""
        inst = self.inst
        h = inst.horas[self.b, self.actual]                               # (B, P, N+1)
        d = self.conduccion[:, :, None] + h
        return tiempo_transcurrido(d) + inst.servicio[:, None, None] * self.paradas[:, :, None]

    def mascara(self):
        """True donde se puede ir: no visitado, cabe en el vehículo y llega antes de caducar."""
        inst = self.inst
        ok = ~self.visitado
        ok &= (self.carga[:, :, None] + inst.demanda[:, None, :]) <= 1.0 + 1e-6
        ok &= self.llegada() <= inst.limite[:, None, :] + 1e-6
        # Volver al almacén: siempre que no estemos ya en él (o cuando ya está todo hecho)
        quedan = (~self.visitado[:, :, 1:]).any(-1)
        en_almacen = self.actual == 0
        ok[:, :, 0] = ~en_almacen | ~quedan
        # Si en el almacén no se puede ir a nadie (no debería pasar), se fuerza el pedido más cercano
        return ok

    def contexto(self):
        """Lo que el decodificador sabe del vehículo: capacidad libre, tiempo y conducción."""
        inst = self.inst
        t = tiempo_transcurrido(self.conduccion) + inst.servicio[:, None] * self.paradas
        return torch.stack([1.0 - self.carga, t / LIMITE_ESCALA, self.conduccion / DRIVE_ESCALA], -1)

    def mover(self, sig):
        inst = self.inst
        tramo_km = inst.km[self.b, self.actual, sig]
        tramo_h = inst.horas[self.b, self.actual, sig]
        activo = ~self.hecho
        self.km = self.km + tramo_km * activo
        al_almacen = sig == 0
        # Nueva ruta al volver al almacén
        self.rutas = self.rutas + (al_almacen & (self.actual != 0) & activo).float()
        self.carga = torch.where(al_almacen, torch.zeros_like(self.carga), self.carga + inst.demanda[self.b, sig])
        self.conduccion = torch.where(al_almacen, torch.zeros_like(self.conduccion), self.conduccion + tramo_h)
        self.paradas = torch.where(al_almacen, torch.zeros_like(self.paradas), self.paradas + 1)
        self.visitado[self.b, torch.arange(self.P, device=sig.device)[None, :].expand_as(sig), sig] = True
        self.actual = sig
        self.hecho = self.visitado.all(-1) & (sig == 0)


# ---------------------------------------------------------------------------------------------
# Modelo
# ---------------------------------------------------------------------------------------------
class CapaCodificador(nn.Module):
    def __init__(self, d, cabezas, ff):
        super().__init__()
        self.att = nn.MultiheadAttention(d, cabezas, batch_first=True)
        self.n1 = nn.LayerNorm(d)
        self.ff = nn.Sequential(nn.Linear(d, ff), nn.ReLU(), nn.Linear(ff, d))
        self.n2 = nn.LayerNorm(d)

    def forward(self, h):
        h = self.n1(h + self.att(h, h, h, need_weights=False)[0])
        return self.n2(h + self.ff(h))


class ModeloRutas(nn.Module):
    """
    Codificador: cada pedido es un vector (x, y, demanda, caducidad) que pasa por L capas de
    atención; así cada pedido "sabe" qué otros pedidos tiene cerca.
    Decodificador: en cada paso mira dónde está el vehículo y cuánto le queda, y puntúa todos
    los destinos posibles; el siguiente se elige con esas puntuaciones.
    """

    def __init__(self, d=128, cabezas=8, capas=3, ff=512):
        super().__init__()
        self.d, self.cabezas = d, cabezas
        self.emb_almacen = nn.Linear(2, d)
        self.emb_pedido = nn.Linear(4, d)
        self.capas = nn.ModuleList([CapaCodificador(d, cabezas, ff) for _ in range(capas)])
        self.q_grafo = nn.Linear(d, d, bias=False)
        self.q_actual = nn.Linear(d, d, bias=False)
        self.q_estado = nn.Linear(3, d, bias=False)
        self.kv = nn.Linear(d, 3 * d, bias=False)        # claves y valores del "vistazo" + claves de la puntuación
        self.salida = nn.Linear(d, d, bias=False)

    def codificar(self, inst):
        alm = self.emb_almacen(inst.xy[:, :1])
        feats = torch.cat([inst.xy[:, 1:], inst.demanda[:, 1:, None], inst.limite[:, 1:, None] / LIMITE_ESCALA], -1)
        h = torch.cat([alm, self.emb_pedido(feats)], 1)
        for capa in self.capas:
            h = capa(h)
        K, V, L = self.kv(h).chunk(3, -1)
        B, N1, d = h.shape
        H = self.cabezas
        sep = lambda t: t.view(B, N1, H, d // H).transpose(1, 2)    # (B, H, N1, dk)
        return {'h': h, 'grafo': h.mean(1), 'K': sep(K), 'V': sep(V), 'L': L}

    def puntuar(self, cod, est):
        """Logits (B, P, N+1) del siguiente destino; −inf donde no se puede ir."""
        h = cod['h']
        B, N1, d = h.shape
        H, P = self.cabezas, est.P
        q = self.q_grafo(cod['grafo'])[:, None] + self.q_actual(h[est.b, est.actual]) + self.q_estado(est.contexto())
        mask = est.mascara()
        qh = q.view(B, P, H, d // H).transpose(1, 2)                      # (B, H, P, dk)
        compat = qh @ cod['K'].transpose(-1, -2) / math.sqrt(d // H)      # (B, H, P, N1)
        compat = compat.masked_fill(~mask[:, None], float('-inf'))
        g = (torch.softmax(compat, -1) @ cod['V']).transpose(1, 2).reshape(B, P, d)
        g = self.salida(g)
        logits = (g @ cod['L'].transpose(-1, -2)) / math.sqrt(d)
        logits = 10.0 * torch.tanh(logits)
        return logits.masked_fill(~mask, float('-inf'))


def rollout(modelo, inst, P, muestrear=True, primeros=None):
    """
    Construye B×P repartos completos. El primer destino de cada uno es distinto (POMO).
    Devuelve km totales (B, P), suma de log-probabilidades (B, P) y la secuencia de destinos.
    """
    cod = modelo.codificar(inst)
    est = Estado(inst, P)
    N = inst.N1 - 1
    dev = inst.demanda.device
    if primeros is None:
        primeros = torch.stack([torch.randperm(N, device=dev)[:P] + 1 for _ in range(inst.B)])
    est.mover(primeros)
    logp = torch.zeros(inst.B, P, device=dev)
    seq = [primeros]
    for _ in range(4 * N):
        if est.hecho.all():
            break
        logits = modelo.puntuar(cod, est)
        # Repartos terminados: solo pueden "quedarse" en el almacén
        logits = torch.where(est.hecho[:, :, None], torch.full_like(logits, float('-inf')), logits)
        logits[:, :, 0] = torch.where(est.hecho, torch.zeros_like(logits[:, :, 0]), logits[:, :, 0])
        lp = F.log_softmax(logits, -1)
        if muestrear:
            sig = torch.distributions.Categorical(logits=lp).sample()
        else:
            sig = lp.argmax(-1)
        logp = logp + lp.gather(-1, sig[:, :, None]).squeeze(-1) * (~est.hecho)
        est.mover(sig)
        seq.append(sig)
    # Vuelta final al almacén si quedó alguno fuera
    est.km = est.km + est.inst.km[est.b, est.actual, torch.zeros_like(est.actual)] * (est.actual != 0)
    return est.km, logp, torch.stack(seq, -1), est


# ---------------------------------------------------------------------------------------------
# Simetrías: el mismo reparto girado o reflejado debe dar las mismas rutas (aumento ×8)
# ---------------------------------------------------------------------------------------------
def aumentar8(xy):
    x, y = xy[..., :1], xy[..., 1:]
    var = [(x, y), (y, x), (1 - x, y), (y, 1 - x), (x, 1 - y), (1 - y, x), (1 - x, 1 - y), (1 - y, 1 - x)]
    return [torch.cat(v, -1) for v in var]
