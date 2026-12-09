/**
 * Exporta el escenario real (los 133 pedidos) tal como lo ve el motor de rutas, para entrenar
 * y evaluar la IA y OR-Tools en Python con exactamente los mismos datos.
 *   node ia/exportar_escenario.js  →  ia/datos/escenario_<modo>.json
 */
const fs = require('fs');
const path = require('path');
const M = require('../web/motor-rutas.js');

const WEB = path.join(__dirname, '..', 'web', 'data');
const leer = f => JSON.parse(fs.readFileSync(path.join(WEB, f), 'utf8'));

function cargarDatos() {
  const d = leer('pedidos.json');
  d.distancias = leer('distancias.json');
  d.meteo = leer('meteo.json');
  d.precios = leer('precios.json');
  return d;
}

function paramsModo(modo, data) {
  const P = Object.assign({}, M.PARAMS_DEFECTO, M.MODOS[modo]);
  P.precioGasoleo = Math.round(data.precios.nacional / 1.21 * 1000) / 1000;
  return P;
}

function exportar(modo) {
  const data = cargarDatos();
  const P = paramsModo(modo, data);
  const esc = M.construirEscenario(data, P);
  const n = esc.n;
  const fila = (m, a) => Array.from(m.slice(a * n, a * n + n), x => Math.round(x * 1000) / 1000);
  const plan = {};
  for (const alg of Object.keys(M.ALGORITMOS)) {
    const r = M.planificar(data, Object.assign({}, P, { algoritmo: alg }));
    plan[alg] = { flota: r.kpi.flota, viajes: r.kpi.viajes, km: r.kpi.km, kmPlan: r.kpi.kmPlan, coste: r.kpi.coste,
      costePlan: r.kpi.costePlan, aTiempo: r.kpi.aTiempo, aTiempoPlan: r.kpi.aTiempoPlan, ms: r.kpi.ms,
      rutas: r.viajes.map(v => v.ruta.map(i => esc.nodos[i].id)) };
  }
  const out = {
    modo, P: { flota: P.flota, capacidad: P.capacidad, velocidad: P.velocidad, tiempos: P.tiempos, normativa: P.normativa,
      maxSeguida: P.maxSeguida, pausa: P.pausa, maxDia: P.maxDia, descansoDiario: P.descansoDiario,
      descarga: P.descarga, descargaFija: P.descargaFija, minPale: P.minPale, costeKm: P.costeKm },
    origen: esc.origen,
    vehiculos: P.flota === 'tipos' ? M.VEHICULOS.map(v => ({ id: v.id, pales: v.pales, kg: v.kg, m3: v.m3 })) : [{ id: 'homogeneo', u: P.capacidad }],
    nodos: esc.nodos.map(nd => ({ i: nd.i, id: nd.id, dest: nd.dest, ciudad: nd.ciudad, lat: nd.lat, lon: nd.lon,
      u: nd.u, pales: nd.pales, kg: nd.kg, m3: nd.m3, readyH: nd.readyH, limiteH: nd.limiteH })),
    km: Array.from({ length: n }, (_, a) => fila(esc.dist, a)),
    horas: Array.from({ length: n }, (_, a) => fila(esc.horas, a)),
    plan
  };
  fs.mkdirSync(path.join(__dirname, 'datos'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'datos', `escenario_${modo}.json`), JSON.stringify(out));
  return out;
}

if (require.main === module) {
  for (const modo of ['realista', 'enunciado']) {
    const o = exportar(modo);
    console.log(modo, o.nodos.length, 'pedidos');
    for (const [alg, r] of Object.entries(o.plan))
      console.log(`  ${alg.padEnd(8)} flota ${r.flota}  viajes ${r.viajes}  km ${Math.round(r.km)}  coste ${Math.round(r.coste)}  a tiempo ${r.aTiempo}  ${Math.round(r.ms)} ms`);
  }
}
module.exports = { cargarDatos, paramsModo };
