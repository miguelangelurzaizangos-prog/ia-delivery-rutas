// Compara el plan con distancias reales por carretera frente a la línea recta.
const M = require('../web/motor-rutas.js');
const data = require('../web/data/pedidos.json');
data.distancias = require('../web/data/distancias.json');
const assert = require('assert');
const fila = (nombre, p) => { const k = p.kpi; console.log(nombre.padEnd(34), String(k.flota).padStart(3), 'camiones', String(k.viajes).padStart(4), 'viajes', Math.round(k.km).toLocaleString('es-ES').padStart(8), 'km', Math.round(k.coste).toLocaleString('es-ES').padStart(8), '€', `${k.aTiempo}/${k.pedidos}`, 'en plazo', 'fuente=' + k.fuente, Math.round(k.ms) + 'ms'); };
for (const alg of ['ahorros', 'directo']) {
  // Sin la tabla de OpenRouteService, el motor usa línea recta × 1,25 (lo que haría con un destino nuevo)
  const r = M.planificar(Object.assign({}, data, { distancias: null }), { algoritmo: alg });
  const c = M.planificar(data, { algoritmo: alg });
  fila(alg + ' (línea recta × 1,25)', r);
  fila(alg + ' (carretera real)', c);
  // invariantes
  const vistos = c.viajes.flatMap(v => v.ruta).sort((a, b) => a - b);
  assert.deepStrictEqual(vistos, c.esc.nodos.map(n => n.i));
  for (const v of c.viajes) {
    const q = v.sim.carga;
    assert(q.pales <= v.veh.pales && q.kg <= v.veh.kg + 1e-6 && q.m3 <= v.veh.m3 + 1e-6, 'capacidad del vehículo');
  }
  assert.strictEqual(c.esc.estimadas, 0, 'todas las distancias deben ser reales');
}
// Verificar que la km de un viaje coincide con la suma de la tabla
const p = M.planificar(data, {});
const v = p.viajes[0], T = data.distancias, ix = new Map(T.ids.map((id, k) => [id, k]));
let km = 0, prev = 'origen';
for (const i of v.ruta) { const d = String(p.esc.nodos[i].dest); km += T.km[ix.get(prev)][ix.get(d)]; prev = d; }
km += T.km[ix.get(prev)][ix.get('origen')];
console.log('viaje 1: motor', v.sim.km.toFixed(1), 'km, tabla', km.toFixed(1), 'km');
assert(Math.abs(km - v.sim.km) < 0.01);
console.log('estado viajes', p.viajes.map(v => v.estado).join(' '));
