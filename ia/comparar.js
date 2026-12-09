/**
 * Comparación justa de todos los métodos con el MISMO simulador y los mismos 133 pedidos:
 * un vehículo por pedido, vecino más cercano, Clarke-Wright + mejora local, IA propia y
 * Google OR-Tools, en los dos modos (realista y como el enunciado).
 *
 *   node ia/comparar.js            → tabla en pantalla + ia/resultados/comparacion.json
 *   node ia/comparar.js --rapido   → la IA con menos salidas (para probar)
 */
const fs = require('fs');
const path = require('path');
const M = require('../web/motor-rutas.js');
const { cargarDatos, paramsModo } = require('./exportar_escenario.js');

const WEB = path.join(__dirname, '..', 'web', 'data');
const leerSi = f => (fs.existsSync(path.join(WEB, f)) ? JSON.parse(fs.readFileSync(path.join(WEB, f), 'utf8')) : null);

function comparar(opc) {
  const data = cargarDatos();
  data.iaModelo = leerSi('ia-modelo.json');
  data.ortools = leerSi('ortools.json');
  const res = {};
  for (const modo of ['realista', 'enunciado']) {
    res[modo] = {};
    for (const clave of [...Object.keys(M.ALGORITMOS), 'ia+mejora']) {
      const alg = clave === 'ia+mejora' ? 'ia' : clave;
      const iaOpc = clave === 'ia+mejora' ? Object.assign({}, opc.ia, { mejora: true }) : opc.ia;
      const P = Object.assign(paramsModo(modo, data), { algoritmo: alg, iaOpciones: iaOpc });
      const r = M.planificar(data, P);
      if (r.error) { res[modo][clave] = { error: r.error }; continue; }
      const k = r.kpi;
      res[modo][clave] = {
        nombre: clave === 'ia+mejora' ? 'IA + mejora local (híbrido)' : M.ALGORITMOS[alg].nombre, flota: k.flota, flotaTipos: k.flotaTipos, viajes: k.viajes,
        kmPlan: Math.round(k.kmPlan), km: Math.round(k.km), costePlan: Math.round(k.costePlan), coste: Math.round(k.coste),
        aTiempoPlan: k.aTiempoPlan, aTiempo: k.aTiempo, pedidos: k.pedidos, ocupacion: Math.round(k.ocupacion * 1000) / 10,
        co2: Math.round(k.co2), dias: k.dias, reparados: k.reparados || 0,
        msAlgoritmo: Math.round(k.msAlgoritmo), ms: Math.round(k.ms),
        segundosOffline: alg === 'ortools' && data.ortools ? (data.ortools.soluciones[`${modo}:${r.esc.vehRuta.id}`] || {}).segundos : null,
        vehiculoReferencia: r.esc.vehRuta.id
      };
    }
  }
  return res;
}

/**
 * Incertidumbre: el plan se hace sin conocer las incidencias. Se ejecuta cada plan con 10 tiradas
 * distintas de incidencias ("muchas") y se cuenta cuántos pedidos llegan tarde de media.
 * Generalización: escenarios que la IA no vio al entrenar (otra capacidad, sin tráileres,
 * solo la mitad de los pedidos, fórmula literal de caducidad).
 */
function robustez(opc, semillas) {
  const data = cargarDatos();
  data.iaModelo = leerSi('ia-modelo.json');
  data.ortools = leerSi('ortools.json');
  const out = {};
  for (const alg of ['ahorros', 'ia', 'ortools', 'vecino']) {
    if (!M.ALGORITMOS[alg] || (M.ALGORITMOS[alg].necesita && !data[M.ALGORITMOS[alg].necesita])) continue;
    const tarde = [];
    for (let s = 1; s <= semillas; s++) {
      const r = M.planificar(data, Object.assign(paramsModo('realista', data), { algoritmo: alg, incidencias: 'muchas', semilla: s, iaOpciones: opc.ia }));
      if (r.error) break;
      tarde.push(r.kpi.pedidos - r.kpi.aTiempo);
    }
    if (tarde.length) out[alg] = { media: tarde.reduce((x, y) => x + y, 0) / tarde.length, max: Math.max(...tarde), tiradas: tarde };
  }
  return out;
}

function generalizacion(opc) {
  const base = cargarDatos();
  base.iaModelo = leerSi('ia-modelo.json');
  const mitad = Object.assign({}, base, { pedidos: base.pedidos.filter((_, i) => i % 2 === 0) });
  const casos = [
    ['Enunciado, camión de 20.000 u', base, Object.assign(paramsModo('enunciado', base), { capacidad: 20000 })],
    ['Enunciado, camión de 45.000 u', base, Object.assign(paramsModo('enunciado', base), { capacidad: 45000 })],
    ['Realista, sin tráileres (solo rígidos)', base, Object.assign(paramsModo('realista', base), { vehiculos: M.VEHICULOS.map(v => Object.assign({}, v, { usar: v.id !== 'trailer' })) })],
    ['Realista, la mitad de los pedidos', mitad, paramsModo('realista', base)],
    ['Enunciado, velocidad media 60 km/h', base, Object.assign(paramsModo('enunciado', base), { velocidad: 60 })],
    ['Realista, vida residual exigida 80 %', base, Object.assign(paramsModo('realista', base), { vidaResidual: 0.8 })]
  ];
  return casos.map(([nombre, data, P]) => {
    const fila = { nombre };
    for (const alg of ['ahorros', 'ia']) {
      const r = M.planificar(data, Object.assign({}, P, { algoritmo: alg, iaOpciones: opc.ia }));
      fila[alg] = r.error ? { error: r.error } : { flota: r.kpi.flota, viajes: r.kpi.viajes, kmPlan: Math.round(r.kpi.kmPlan), aTiempoPlan: r.kpi.aTiempoPlan, pedidos: r.kpi.pedidos, ms: Math.round(r.kpi.msAlgoritmo) };
    }
    return fila;
  });
}

if (require.main === module) {
  const rapido = process.argv.includes('--rapido');
  const res = comparar({ ia: rapido ? { salidas: 2, simetrias: 2 } : undefined });
  for (const [modo, filas] of Object.entries(res)) {
    console.log(`\n${modo.toUpperCase()}`);
    console.log('método                      vehíc  viajes   km plan    coste plan  a tiempo  ocup.%  reparados  ms cálculo');
    for (const r of Object.values(filas)) {
      if (r.error) { console.log('  ' + r.error); continue; }
      console.log(`${r.nombre.padEnd(27)} ${String(r.flota).padStart(5)} ${String(r.viajes).padStart(7)} ${String(r.kmPlan).padStart(9)} ${String(r.costePlan).padStart(12)}  ${String(r.aTiempoPlan).padStart(4)}/${r.pedidos} ${String(r.ocupacion).padStart(7)} ${String(r.reparados).padStart(9)} ${String(r.msAlgoritmo).padStart(10)}`);
    }
  }
  const opcIA = rapido ? { salidas: 2, simetrias: 2 } : undefined;
  if (!process.argv.includes('--solo-tabla')) {
    const semillas = rapido ? 2 : 10;
    res.robustez = robustez({ ia: opcIA }, semillas);
    console.log(`\nINCERTIDUMBRE: pedidos que llegan tarde con incidencias imprevistas ("muchas"), ${semillas} tiradas`);
    for (const [alg, r] of Object.entries(res.robustez)) console.log(`  ${M.ALGORITMOS[alg].nombre.padEnd(27)} media ${r.media.toFixed(1)}  peor ${r.max}`);
    res.generalizacion = generalizacion({ ia: opcIA });
    console.log('\nGENERALIZACIÓN (escenarios que la IA no vio al entrenar): km del plan y pedidos a tiempo');
    for (const f of res.generalizacion) {
      const t = x => (x.error ? 'error' : `${x.flota} veh, ${x.viajes} viajes, ${x.kmPlan} km, ${x.aTiempoPlan}/${x.pedidos}`);
      console.log(`  ${f.nombre.padEnd(40)} C-W: ${t(f.ahorros).padEnd(40)} IA: ${t(f.ia)}`);
    }
  }
  fs.mkdirSync(path.join(__dirname, 'resultados'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'resultados', 'comparacion.json'), JSON.stringify(res, null, 1));
}
module.exports = { comparar, robustez, generalizacion };
