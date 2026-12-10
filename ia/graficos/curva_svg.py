"""
Curva de aprendizaje de la IA como SVG (para la presentación y la documentación).
  Las de ia/graficos se hicieron con --columna km_real_trailer --cw 37394 --ort 37749 --ancho 860 --alto 580
Eje x: minutos de entrenamiento. Eje y: km del reparto real (modo realista, tráiler), decisión
voraz con 64 salidas. Líneas de referencia: Clarke-Wright y Google OR-Tools (km del plan).
  python ia/graficos/curva_svg.py <registro.csv> [registro_especializacion.csv] --cw 37394 --ort 37749 > curva.svg
"""
import argparse
import csv


def leer(path, col='km_real_trailer'):
    filas = []
    with open(path) as f:
        r = csv.reader(f)
        cab = next(r)
        for x in r:
            d = dict(zip(cab, x))
            fase = x[8] if len(x) > 8 else 'general'
            filas.append((float(d['minutos']), float(d[col]), fase))
    return filas


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('registro')
    ap.add_argument('--columna', default='km_real_trailer')
    ap.add_argument('--cw', type=float, required=True)
    ap.add_argument('--ort', type=float, required=True)
    ap.add_argument('--ancho', type=int, default=900)
    ap.add_argument('--alto', type=int, default=560)
    ap.add_argument('--tinta', default='#132238')
    ap.add_argument('--suave', default='#4A5A6E')
    ap.add_argument('--linea', default='#D6DDE4')
    ap.add_argument('--serie', default='#2F6FB3')
    ap.add_argument('--serie2', default='#F0A33A')
    ap.add_argument('--fuente', default='Inter, Arial, sans-serif')
    a = ap.parse_args()
    filas = leer(a.registro, a.columna)
    W, H = a.ancho, a.alto
    ml, mr, mt, mb = 96, 200, 24, 84
    pw, ph = W - ml - mr, H - mt - mb
    xmax = max(f[0] for f in filas)
    ys = [f[1] for f in filas] + [a.cw, a.ort]
    ymin = (min(ys) // 2000) * 2000
    ymax = min(max(ys), ymin + 16000)
    ymax = -(-ymax // 2000) * 2000
    X = lambda m: ml + m / xmax * pw
    Y = lambda k: mt + (ymax - min(k, ymax)) / (ymax - ymin) * ph
    o = [f'<svg viewBox="0 0 {W} {H}" width="{W}" height="{H}" xmlns="http://www.w3.org/2000/svg" role="img" '
         f'aria-label="Learning curve: kilometres of the AI plan by minutes of training" font-family="{a.fuente}">']
    # rejilla y eje y
    k = ymin
    while k <= ymax:
        o.append(f'<line x1="{ml}" x2="{ml + pw}" y1="{Y(k):.1f}" y2="{Y(k):.1f}" stroke="{a.linea}" stroke-width="1.5"/>')
        o.append(f'<text x="{ml - 14}" y="{Y(k) + 8:.1f}" font-size="26" text-anchor="end" fill="{a.suave}">{int(k / 1000)}k</text>')
        k += 4000 if (ymax - ymin) > 12000 else 2000
    # eje x
    paso = 15 if xmax > 60 else 10
    m = 0
    while m <= xmax + 1e-9:
        o.append(f'<text x="{X(m):.1f}" y="{mt + ph + 34}" font-size="26" text-anchor="middle" fill="{a.suave}">{int(m)}</text>')
        m += paso
    o.append(f'<text x="{ml + pw / 2:.1f}" y="{H - 6}" font-size="26" text-anchor="middle" fill="{a.suave}">minutes of training</text>')
    o.append(f'<text x="{ml - 14}" y="{mt - 4 if mt > 20 else 18}" font-size="0" fill="none"></text>')
    # referencias
    for val, nombre in ((a.cw, 'Clarke-Wright'), (a.ort, 'OR-Tools')):
        o.append(f'<line x1="{ml}" x2="{ml + pw}" y1="{Y(val):.1f}" y2="{Y(val):.1f}" stroke="{a.tinta}" stroke-width="2" stroke-dasharray="8 8"/>')
    yc, yo = Y(a.cw), Y(a.ort)
    if abs(yc - yo) < 26:
        if yc < yo: yc -= 13; yo += 13
        else: yo -= 13; yc += 13
    o.append(f'<text x="{ml + pw + 12}" y="{yc + 8:.1f}" font-size="26" fill="{a.tinta}">Clarke-Wright</text>')
    o.append(f'<text x="{ml + pw + 12}" y="{yo + 8:.1f}" font-size="26" fill="{a.tinta}">OR-Tools</text>')
    # serie(s)
    etiquetas = []
    for fase, color, nombre in (('general', a.serie, 'General'), ('especializacion', a.serie2, 'Fine-tuning')):
        pts = [(X(f[0]), Y(f[1])) for f in filas if f[2] == fase]
        if not pts:
            continue
        if fase == 'especializacion':
            prev = [f for f in filas if f[2] == 'general']
            if prev:
                pts.insert(0, (X(prev[-1][0]), Y(prev[-1][1])))
        d = ' '.join(f'{"M" if i == 0 else "L"}{x:.1f},{y:.1f}' for i, (x, y) in enumerate(pts))
        o.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>')
        x, y = pts[-1]
        o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="6" fill="{color}" stroke="#ffffff" stroke-width="2"/>')
        etiquetas.append((x, y, nombre, pts))
    # Nombre de cada fase sobre su tramo de curva
    for x, y, nombre, pts in etiquetas:
        xm = (pts[0][0] + pts[-1][0]) / 2
        ym = min(p[1] for p in pts) - 40
        o.append(f'<text x="{xm:.1f}" y="{max(mt + 22, ym):.1f}" font-size="26" font-weight="600" text-anchor="middle" fill="{a.tinta}">{nombre}</text>')
    o.append(f'<line x1="{ml}" x2="{ml}" y1="{mt}" y2="{mt + ph}" stroke="{a.suave}" stroke-width="1.5"/>')
    o.append('</svg>')
    print('\n'.join(o))


if __name__ == '__main__':
    main()
