// Pruebas del motor de rutas: ejecuta los tres algoritmos y comprueba invariantes.
const M = require('../web/motor-rutas.js');
const data = require('../web/data/pedidos.json');
const fs = require('fs');
const assert = require('assert');
function check(plan, nombre) {
  if (plan.error) { console.log(nombre, 'ERROR', plan.error); return; }
  const k = plan.kpi;
  // Cada pedido aparece exactamente una vez
  const vistos = plan.viajes.flatMap(v => v.ruta).sort((a, b) => a - b);
  assert.deepStrictEqual(vistos, plan.esc.nodos.map(n => n.i), 'cada pedido una vez');
  // Capacidad respetada
  for (const v of plan.viajes) assert(v.sim.u <= plan.P.capacidad, 'capacidad');
  // Un camión no hace dos viajes solapados
  for (const c of plan.camiones) for (let i = 1; i < c.viajes.length; i++)
    assert(c.viajes[i].sim.inicioH >= c.viajes[i - 1].sim.finH + plan.P.carga - 1e-6, 'solape');
  console.log(nombre.padEnd(28), 'flota', String(k.flota).padStart(3), 'viajes', String(k.viajes).padStart(3), 'km', Math.round(k.km).toString().padStart(7),
    'coste', Math.round(k.coste).toString().padStart(7), 'a tiempo', `${k.aTiempo}/${k.pedidos}`, 'ocup', (k.ocupacion * 100).toFixed(0) + '%',
    'fin', k.finH.toFixed(1) + 'h', 'ms', k.ms.toFixed(0), 'imposibles', plan.imposibles);
}
for (const alg of ['directo', 'vecino', 'ahorros']) check(M.planificar(data, { algoritmo: alg }), alg);
console.log('-- literal');
check(M.planificar(data, { algoritmo: 'ahorros', modeloCaducidad: 'literal' }), 'ahorros literal');
console.log('-- capacidad 20000 / vida residual 0.8');
check(M.planificar(data, { algoritmo: 'ahorros', capacidad: 20000 }), 'ahorros cap20k');
check(M.planificar(data, { algoritmo: 'ahorros', vidaResidual: 0.8 }), 'ahorros vr0.8');
check(M.planificar(data, { algoritmo: 'ahorros', vidaResidual: 0.5 }), 'ahorros vr0.5');
console.log(M.planificar(data, { capacidad: 5000 }).error);
// Lector SQL produce lo mismo que el parser de Python
const sql = fs.readFileSync(process.argv[2] || 'BDIADelivery_MySQL.sql', 'utf8');
const d2 = M.leerSQL(sql);
assert.strictEqual(d2.pedidos.length, data.pedidos.length);
for (let i = 0; i < d2.pedidos.length; i++) for (const f of ['u', 'cad', 'fab', 'minc', 'dest']) assert.strictEqual(d2.pedidos[i][f], data.pedidos[i][f], f);
console.log('leerSQL OK', d2.stats);
const p = M.planificar(data, {});
console.log('t0', p.esc.t0.toString(), 'limite ejemplo', p.esc.nodos[0].limiteH, 'caduca', p.esc.nodos[0].caducaH);
console.log('margenes', p.viajes.map(v => v.margenMin.toFixed(0)).join(' '));
console.log('estados', p.viajes.map(v => v.estado).join(' '));

// Tiempos reales por carretera + hora punta: tacógrafo y continuidad de los tramos
data.distancias = require('../web/data/distancias.json');
for (const trafico of ['no', 'normal', 'intenso']) {
  const plan = M.planificar(data, { trafico });
  check(plan, 'carretera, tráfico ' + trafico);
  for (const v of plan.viajes) {
    let seg = 0, dia = 0;
    v.sim.tramos.forEach((tr, i) => {
      const h = tr.t1 - tr.t0;
      if (tr.tipo === 'conduce') { seg += h; dia += h; assert(seg <= plan.P.maxSeguida + 1e-6 && dia <= plan.P.maxDia + 1e-6, 'tacógrafo'); }
      if (tr.tipo === 'pausa') { assert(h >= plan.P.pausa - 1e-9); seg = 0; }
      if (tr.tipo === 'descanso') { seg = 0; dia = 0; }
      const prev = v.sim.tramos[i - 1];
      if (prev) { assert(Math.abs(prev.t1 - tr.t0) < 1e-6, 'tramos seguidos'); if (prev.pierna === tr.pierna) assert(Math.abs(prev.f1 - tr.f0) < 1e-6, 'avance continuo'); }
    });
  }
  console.log('   atascos', plan.kpi.horasTrafico.toFixed(1) + ' h', 'velocidad media', plan.kpi.velMedia.toFixed(1) + ' km/h', 'tacógrafo OK');
}
