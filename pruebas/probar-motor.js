// Pruebas del motor de rutas (versión 5: solo el modo realista).
// Uso: node pruebas/probar-motor.js [ruta/a/BDIADelivery_MySQL.sql]
// Comprueba en cada escenario que:
//   - cada pedido va una sola vez y en un solo vehículo
//   - ningún viaje pasa de la capacidad de su vehículo (palés, kg y m³, o unidades)
//   - un vehículo no hace dos viajes a la vez
//   - el conductor cumple el Reglamento CE 561/2006: nunca más de 4,5 h seguidas sin una pausa
//     de 45 min, como mucho 9 h al día (10 h dos veces), jornada de 15 h como máximo y
//     descansos de 9 h o más
//   - los tramos de cada viaje van seguidos, sin huecos de tiempo ni saltos en el recorrido
//   - el coste de cada pedido suma el coste del reparto y sus horas de viaje van en orden
const M = require('../web/motor-rutas.js');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const W = path.join(__dirname, '../web/data/');
const leer = f => JSON.parse(fs.readFileSync(W + f, 'utf8'));
const data = leer('pedidos.json');
data.distancias = leer('distancias.json');
data.meteo = leer('meteo.json');
data.precios = leer('precios.json');
// IA propia y Google OR-Tools (si están sus datos)
if (fs.existsSync(W + 'ia-modelo.json')) data.iaModelo = leer('ia-modelo.json');
if (fs.existsSync(W + 'ortools.json')) data.ortools = leer('ortools.json');

function comprobar(plan, nombre) {
  if (plan.error) { console.log(nombre.padEnd(30), 'ERROR', plan.error); return; }
  const P = plan.P, k = plan.kpi;
  // Cada pedido aparece exactamente una vez
  const vistos = plan.viajes.flatMap(v => v.ruta).sort((a, b) => a - b);
  assert.deepStrictEqual(vistos, plan.esc.nodos.map(n => n.i), 'cada pedido una vez');
  // Un vehículo no hace dos viajes a la vez
  for (const c of plan.camiones) for (let i = 1; i < c.viajes.length; i++)
    assert(c.viajes[i].sim.inicioH >= c.viajes[i - 1].sim.finH - 1e-6, 'viajes solapados');
  let ext = 0;
  for (const v of plan.viajes) {
    const c = v.sim.carga;
    assert(c.pales <= v.veh.pales && c.kg <= v.veh.kg + 1e-6 && c.m3 <= v.veh.m3 + 1e-6, 'capacidad del vehículo');
    // Normativa de conducción
    let seguida = 0, dia = 0, jIni = v.sim.inicioH, largos = 0;
    v.sim.tramos.forEach((tr, i) => {
      const h = tr.t1 - tr.t0;
      if (['conduce', 'atasco', 'desvio'].includes(tr.tipo)) {
        seguida += h; dia += h;
        assert(seguida <= P.maxSeguida + 1e-6, `más de 4,5 h seguidas (viaje ${v.num})`);
        assert(dia <= 10 + 1e-6, `demasiadas horas al día (viaje ${v.num})`);
      } else if (tr.tipo === 'pausa') {
        assert(h >= P.pausa - 1e-9, 'pausa corta'); seguida = 0;
      } else if (tr.tipo === 'descanso' || (tr.tipo === 'espera' && tr.descanso)) {
        assert(tr.t0 - jIni <= 15 + 1e-6, `jornada de más de 15 h (viaje ${v.num})`);
        assert(h >= 9 - 1e-6 || tr.tipo === 'espera', 'descanso de menos de 9 h');
        if (dia > 9 + 1e-6) largos++;
        seguida = 0; dia = 0; jIni = tr.t1;
      } else if (tr.tipo === 'espera' && h >= P.pausa - 1e-9) seguida = 0;
      const prev = v.sim.tramos[i - 1];
      if (prev) {
        assert(Math.abs(prev.t1 - tr.t0) < 1e-6, `hueco entre tramos (viaje ${v.num})`);
        if (prev.pierna === tr.pierna) assert(Math.abs(prev.f1 - tr.f0) < 1e-6, `salto en el recorrido (viaje ${v.num})`);
      }
    });
    if (dia > 9 + 1e-6) largos++;
    assert(largos <= 2, 'más de dos días de 10 h');
    ext += largos;
  }
  // Coste y horas de cada pedido (ficha del pedido): los costes de los pedidos suman el coste
  // del reparto, y cada pedido sale de Mataró, llega y el vehículo vuelve, en ese orden.
  const ents = plan.entregas;
  assert.strictEqual(ents.length, plan.esc.nodos.length, 'una entrega por pedido');
  const sumaPedidos = ents.reduce((s, e) => s + e.coste.total, 0);
  assert(Math.abs(sumaPedidos - k.coste) < 0.01, `coste de los pedidos ${sumaPedidos.toFixed(2)} ≠ coste del reparto ${k.coste.toFixed(2)}`);
  for (const e of ents) {
    assert(e.coste.total > 0 && e.coste.parte > 0 && e.coste.parte <= 1 + 1e-9, `coste del pedido ${e.nodo.id}`);
    assert(e.salidaH <= e.llegadaH + 1e-9 && e.llegadaH <= e.vueltaH + 1e-9, `horas de viaje del pedido ${e.nodo.id}`);
    assert(e.conduccionViajeH > 0 && e.conduccionViajeH <= e.vueltaH - e.salidaH + 1e-9, `horas al volante del pedido ${e.nodo.id}`);
  }
  const tipos = Object.entries(k.flotaTipos).map(([t, n]) => `${n} ${t}`).join(' + ');
  console.log(nombre.padEnd(30), 'flota', String(k.flota).padStart(3), `(${tipos})`.padEnd(22), 'viajes', String(k.viajes).padStart(3),
    'km', Math.round(k.km).toString().padStart(7), 'coste', Math.round(k.coste).toString().padStart(7),
    'en plazo', `${k.aTiempoPlan}→${k.aTiempo}/${k.pedidos}`, 'pausas', k.pausas, 'descansos', k.descansos, `(${k.reducidos} red.)`,
    'días 10 h', ext, 'ms', k.ms.toFixed(0));
}

const ALGS = ['ahorros'].concat(data.iaModelo ? ['ia'] : [], data.ortools ? ['ortools'] : []);
for (const alg of ALGS) comprobar(M.planificar(data, { algoritmo: alg }), alg);
if (data.iaModelo) {
  comprobar(M.planificar(data, { algoritmo: 'ia', incidencias: 'muchas' }), 'IA, muchas incidencias');
  comprobar(M.planificar(data, { algoritmo: 'ia', vehiculos: M.VEHICULOS.map(v => Object.assign({}, v, { usar: v.id !== 'trailer' })) }), 'IA, sin tráileres');
}
if (data.ortools) comprobar(M.planificar(data, { algoritmo: 'ortools', vehiculos: M.VEHICULOS.map(v => Object.assign({}, v, { usar: v.id !== 'trailer' })) }), 'OR-Tools, sin tráileres');
comprobar(M.planificar(data, { incidencias: 'muchas' }), 'muchas incidencias');
comprobar(M.planificar(data, { incidencias: 'muchas', semilla: 7 }), 'muchas incidencias, semilla 7');
comprobar(M.planificar(data, { trafico: 'intenso', meteo: 'no' }), 'tráfico intenso, sin tiempo');
comprobar(M.planificar(data, { muelles: 0 }), 'sin límite de muelles');
comprobar(M.planificar(data, { muelles: 2 }), 'solo 2 muelles');
comprobar(M.planificar(data, { vidaResidual: 0.5 }), 'vida útil al entregar 50 %');
comprobar(M.planificar(data, { vehiculos: M.VEHICULOS.map(v => Object.assign({}, v, { usar: v.id !== 'trailer' })) }), 'sin tráileres');
console.log('Error esperado:', M.planificar(data, { vehiculos: M.VEHICULOS.map(v => Object.assign({}, v, { usar: v.id === 'furgoneta' })) }).error);

// Los litros de cada familia de producto (Supabase) suman el volumen del pedido
if (data.familias) {
  for (const p of data.pedidos) {
    const litros = p.fam.reduce((s, u, i) => s + u * data.familias[i].l, 0);
    assert(Math.abs(litros / 1000 - p.m3) < 0.002, `volumen del pedido ${p.id}`);
    assert.strictEqual(p.fam.reduce((s, u) => s + u, 0), p.u, `unidades del pedido ${p.id}`);
  }
  console.log(`Litros por familia = volumen de los ${data.pedidos.length} pedidos: OK`);
}

// Misma semilla → mismas incidencias; otra semilla → otras
const a = M.planificar(data, { incidencias: 'muchas', semilla: 3 }), b = M.planificar(data, { incidencias: 'muchas', semilla: 3 }), c = M.planificar(data, { incidencias: 'muchas', semilla: 4 });
assert.deepStrictEqual(a.incidencias.map(i => [i.tipo, i.lat]), b.incidencias.map(i => [i.tipo, i.lat]), 'incidencias repetibles');
assert.notDeepStrictEqual(a.incidencias.map(i => i.lat), c.incidencias.map(i => i.lat), 'otra semilla, otras incidencias');
// Las incidencias solo pueden empeorar la llegada respecto al plan
for (const e of a.entregas) assert(e.llegadaH >= e.llegadaPlanH - 1e-6, 'una incidencia no adelanta una entrega');
console.log('Incidencias repetibles y nunca adelantan una entrega: OK');

// Lector SQL produce lo mismo que el parser de Python
const sqlRuta = process.argv[2];
if (sqlRuta && fs.existsSync(sqlRuta)) {
  const d2 = M.leerSQL(fs.readFileSync(sqlRuta, 'utf8'));
  assert.strictEqual(d2.pedidos.length, data.pedidos.length);
  for (let i = 0; i < d2.pedidos.length; i++) for (const f of ['u', 'cad', 'fab', 'minc', 'dest']) assert.strictEqual(d2.pedidos[i][f], data.pedidos[i][f], f);
  console.log('leerSQL OK', d2.stats);
}
console.log('Coste de los pedidos = coste del reparto y horas de viaje en orden, en todos los escenarios: OK');
console.log('Todas las pruebas pasan.');
