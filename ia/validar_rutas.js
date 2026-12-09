/**
 * Comprueba con el simulador completo qué viajes de una solución externa (OR-Tools) no cumplen
 * capacidad o plazos. Lee JSON por la entrada estándar: {modo, vehiculo, rutas: [[ids]]}
 * y escribe {malos: [índices de ruta], detalle: [...]}.
 */
const M = require('../web/motor-rutas.js');
const { cargarDatos, paramsModo } = require('./exportar_escenario.js');
let txt = '';
process.stdin.on('data', d => { txt += d; });
process.stdin.on('end', () => {
  const q = JSON.parse(txt);
  const data = cargarDatos();
  const P = paramsModo(q.modo, data);
  P.vehiculos = M.VEHICULOS;
  const esc = M.construirEscenario(data, P);
  const veh = q.vehiculo === 'homogeneo'
    ? Object.assign({}, M.VEHICULOS[2], { id: 'homogeneo' })
    : M.VEHICULOS.find(v => v.id === q.vehiculo);
  esc.vehRuta = veh; esc.vehs = [veh];
  const porId = new Map(esc.nodos.map(nd => [nd.id, nd.i]));
  const malos = [], detalle = [];
  q.rutas.forEach((ids, k) => {
    const r = ids.map(id => porId.get(id));
    let inicio = 0;
    const sim = M.simularViaje(esc, r, inicio, false, { veh });
    const tarde = r.filter((i, x) => sim.llegadas[x] > esc.nodos[i].limiteH + 1e-9).map(i => esc.nodos[i].id);
    if (tarde.length) { malos.push(k); detalle.push({ k, tarde, margen: Math.min(...r.map((i, x) => esc.nodos[i].limiteH - sim.llegadas[x])) }); }
  });
  process.stdout.write(JSON.stringify({ malos, detalle }));
});
