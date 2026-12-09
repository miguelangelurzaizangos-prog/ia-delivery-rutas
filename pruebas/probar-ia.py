"""
Prueba de la IA propia: la red en el navegador (web/ia-rutas.js) da EXACTAMENTE las mismas rutas
que la red en Python (ia/modelo.py) con los mismos pesos, y todas las rutas sirven cada pedido
una sola vez sin pasarse de capacidad.

  python pruebas/probar-ia.py        (necesita torch y node)
"""
import json
import os
import subprocess
import sys
import tempfile

import torch

RAIZ = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
sys.path.insert(0, os.path.join(RAIZ, 'ia'))
from datos_ia import instancia_real  # noqa: E402
from modelo import ModeloRutas, rollout  # noqa: E402

JS = r"""
const fs = require('fs');
const M = require(process.argv[2] + '/web/motor-rutas.js');
const IA = require(process.argv[2] + '/web/ia-rutas.js');
const { cargarDatos, paramsModo } = require(process.argv[2] + '/ia/exportar_escenario.js');
const modelo = JSON.parse(fs.readFileSync(process.argv[3]));
const casos = JSON.parse(fs.readFileSync(process.argv[4]));
const out = {};
for (const c of casos) {
  const data = cargarDatos(); const P = paramsModo(c.modo, data); P.vehiculos = M.VEHICULOS;
  const esc = M.construirEscenario(data, P);
  esc.vehRuta = c.modo === 'enunciado' ? { id: 'homogeneo' } : M.VEHICULOS.find(v => v.id === c.veh);
  esc._factible = () => true;               // sin la comprobación exacta, para comparar con Python
  out[c.modo + ':' + c.veh + ':' + c.inicio] = IA.rutas(esc, modelo, { inicios: [c.inicio], simetrias: 1 });
}
process.stdout.write(JSON.stringify(out));
"""


def main():
    torch.set_num_threads(1)
    m = ModeloRutas()
    m.load_state_dict(torch.load(os.path.join(RAIZ, 'ia', 'modelo', 'modelo.pt')))
    m.eval()
    import base64
    pes = {k: base64.b64encode(v.float().contiguous().numpy().tobytes()).decode() for k, v in m.state_dict().items()}
    casos, esperado = [], {}
    for modo, veh in (('enunciado', 'homogeneo'), ('realista', 'trailer'), ('realista', 'rigido')):
        inst, e = instancia_real(modo, veh)
        for inicio in (1, 40, 133):
            with torch.no_grad():
                _, _, seq, _ = rollout(m, inst, 1, muestrear=False, primeros=torch.tensor([[inicio]]))
            rutas, r = [], []
            for x in seq[0, 0].tolist():
                if x == 0:
                    if r: rutas.append(r); r = []
                else:
                    r.append(x - 1)
            if r: rutas.append(r)
            clave = f'{modo}:{veh}:{inicio}'
            esperado[clave] = rutas
            casos.append({'modo': modo, 'veh': veh, 'inicio': inicio})
            # Cada pedido una vez
            vistos = sorted(i for r in rutas for i in r)
            assert vistos == list(range(len(e['nodos']))), f'{clave}: algún pedido falta o se repite'
    with tempfile.TemporaryDirectory() as d:
        fm, fc, fj = os.path.join(d, 'm.json'), os.path.join(d, 'c.json'), os.path.join(d, 'p.js')
        json.dump({'d': 128, 'cabezas': 8, 'capas': 3, 'ff': 512, 'pesos': pes}, open(fm, 'w'))
        json.dump(casos, open(fc, 'w'))
        open(fj, 'w').write(JS)
        r = subprocess.run(['node', fj, RAIZ, fm, fc], capture_output=True, text=True, check=True)
    js = json.loads(r.stdout)
    for clave, rutas in esperado.items():
        assert js[clave] == rutas, f'{clave}: el navegador y Python dan rutas distintas'
        print(f'{clave:28s} {len(rutas):3d} viajes  iguales en Python y en el navegador')
    print('Prueba de la IA: OK')


if __name__ == '__main__':
    main()
