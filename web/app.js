/* ==========================================================================
   Mapa de rutas · IA DELIVERY SL  (versión 3: Mapbox + deck.gl)
   --------------------------------------------------------------------------
   Piezas:
     - Mapbox GL JS ........ mapa de fondo real (estilo Standard, luz según la hora)
     - Capas de Mapbox ..... provincias (color por unidades, se pueden pinchar)
     - deck.gl ............. rutas, estelas de los camiones (TripsLayer),
                             columnas de los destinos y los camiones
     - motor-rutas.js ...... calcula los viajes con las distancias reales
     - carreteras.js ....... trae de Mapbox el trazado por carretera de cada viaje
   ========================================================================== */
{
const M = window.MotorRutas, CR = window.Carreteras, CFG = window.CONFIG || {};
const $ = s => document.querySelector(s);
const nf0 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const nf3 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 3, minimumFractionDigits: 3 });
const eur = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const fDia = new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
const fHora = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' });
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const ESTADO = { ok: 'En plazo', justo: 'Justo', tarde: 'Fuera de plazo' };
const plural = (n, a, b) => `${nf0.format(n)} ${n === 1 ? a : b}`;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/* ---------- Estado ---------- */
let DATA = null, GEO = null, PLAN = null, CMP = null;
let P = Object.assign({}, M.PARAMS_DEFECTO);
try {
  const g = JSON.parse(localStorage.getItem('iadelivery.params') || '{}');
  // Parámetros de versiones anteriores: solo se recuperan si ya existían los de esta versión
  if (g.normativa) Object.assign(P, g);
} catch (e) {}
// Un algoritmo guardado que ya no se ofrece (versiones anteriores tenían cinco) vuelve al de por defecto
if (!M.ALGORITMOS[P.algoritmo] || M.ALGORITMOS[P.algoritmo].referencia) P.algoritmo = M.PARAMS_DEFECTO.algoritmo;
P.vehiculos = M.VEHICULOS.map(b => Object.assign({}, b, (Array.isArray(P.vehiculos) ? P.vehiculos : []).find(v => v.id === b.id) || {}));
let DATOS_VIVOS = { precios: null, meteo: null };   // precio del gasóleo de hoy y previsión actualizada
let cortes = [];                                     // carreteras cortadas a mano en el mapa
let simT = 5, playing = !reduced, speed = 3, follow = false;
let sel = null;            // { tipo: 'camion' | 'prov' | 'dest', id }
let hover = null;
let tab = 'resumen';
const capas = { satelite: true, rutas: true, demanda: true, nombres: true, clientes: false, luz: true, trafico: true, meteo: true, incid: true };
const VEH = Object.fromEntries(M.VEHICULOS.map(v => [v.id, v]));
const nombreVeh = (v, n) => n === 1 ? v.corto.toLowerCase() : ({ trailer: 'tráileres', rigido: 'rígidos', furgoneta: 'furgonetas', homogeneo: 'camiones' }[v.id] || v.corto.toLowerCase() + 's');
const stage = $('#stage'), tip = $('#tip');
new ResizeObserver(() => document.documentElement.style.setProperty('--hdr', $('.top').offsetHeight + 'px')).observe($('.top'));

const fechaDe = h => new Date(PLAN.esc.t0.getTime() + h * 3600e3);
const cuando = h => { const d = fechaDe(h); return `${fDia.format(d)}, ${fHora.format(d)}`; };
const horas = h => {
  const a = Math.abs(h), s = h < 0 ? '−' : '';
  if (a >= 48) return `${s}${nf1.format(a / 24)} días`;
  const m = Math.round(a * 60), hh = Math.floor(m / 60), mm = m % 60;
  return s + (hh ? `${hh} h` : '') + (hh && mm ? ' ' : '') + (mm || !hh ? `${mm} min` : '');
};
const cod = id => 'C' + String(id).padStart(2, '0');

/* ---------- Colores ---------- */
const probe = document.createElement('i'); probe.style.display = 'none'; document.body.appendChild(probe);
function cssColor(v) { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; }
// Colores de las capas de datos (RGB). Los de estado son los mismos que en la leyenda.
const RGB = { ok: [10, 172, 35], justo: [251, 179, 21], tarde: [220, 60, 61], pend: [43, 108, 214], estela: [110, 215, 255], sign: [31, 78, 150] };
const colorEstado = e => RGB[e] || RGB.ok;

/* ==========================================================================
   MAPA DE FONDO (Mapbox)
   ========================================================================== */
const contMapa = $('#mapa');
let map = null, overlay = null, estiloListo = false, mapaFallido = false;
function errorMapa(html) {
  mapaFallido = true;
  $('#mapErrTxt').innerHTML = html; $('#mapErr').hidden = false;
  intentarArrancar();
}
if (!CFG.MAPBOX_TOKEN || !String(CFG.MAPBOX_TOKEN).startsWith('pk.')) {
  errorMapa('Falta tu token de Mapbox. Ábrelo en <code>config.js</code> y pega tu token público (empieza por <code>pk.</code>). El plan, la planificación y las tablas de abajo funcionan igualmente.');
} else if (!window.mapboxgl || !window.deck) {
  errorMapa('No se han cargado las librerías del mapa (carpeta <code>vendor</code>). El plan y las tablas de abajo funcionan igualmente.');
} else {
  mapboxgl.accessToken = CFG.MAPBOX_TOKEN;
  map = new mapboxgl.Map({
    container: contMapa,
    style: 'mapbox://styles/mapbox/standard',
    projection: 'mercator',
    center: [-3.4, 40.2], zoom: 5, pitch: 50, bearing: -10, maxPitch: 75,
    attributionControl: false, antialias: true, language: 'es'
  });
  map.addControl(new mapboxgl.AttributionControl({ compact: true }), 'bottom-right');
  // interleaved: deck.gl dibuja dentro del mismo fotograma que Mapbox, así los camiones no se desfasan al seguirlos
  overlay = new deck.MapboxOverlay({ interleaved: true, layers: [] });
  map.addControl(overlay);
  map.on('style.load', () => {
    // Mapa base más limpio para que destaquen los datos
    for (const [k, v] of [['showPointOfInterestLabels', false], ['showTransitLabels', false], ['theme', 'faded']]) {
      try { map.setConfigProperty('basemap', k, v); } catch (e) { /* propiedad no disponible */ }
    }
    // Sin relieve 3D: las capas de datos van a nivel del suelo y así no quedan tapadas por las montañas
    try { map.setTerrain(null); } catch (e) { /* sin relieve */ }
    estiloListo = true;
    intentarArrancar();
  });
  map.on('error', e => {
    const st = e?.error?.status;
    if ((st === 401 || st === 403) && !estiloListo) errorMapa('Mapbox ha rechazado el token. Si le pusiste restricción de URL, abre la página exactamente en <code>http://localhost:8000</code> o añade esta dirección en console.mapbox.com.');
  });
}

/* Luz del mapa según la hora simulada: amanecer, día, atardecer o noche */
let luzActual = '';
function horaDelDia(t) { const t0 = PLAN.esc.t0; return ((t0.getHours() + t0.getMinutes() / 60 + t) % 24 + 24) % 24; }
function presetLuz() {
  if (!capas.luz || !PLAN) return 'day';
  const h = horaDelDia(simT);
  return h >= 6.5 && h < 8 ? 'dawn' : h >= 8 && h < 18 ? 'day' : h >= 18 && h < 19.5 ? 'dusk' : 'night';
}
function aplicarLuz() {
  if (!map || !estiloListo) return;
  const p = presetLuz();
  if (p === luzActual) return;
  luzActual = p;
  try { map.setConfigProperty('basemap', 'lightPreset', p); } catch (e) { /* sin presets de luz */ }
}

/* ---------- Provincias (capa de Mapbox) ---------- */
const PROV = new Map();   // nombre → { n, id, polys, centro, stats }
let maxUProv = 1;
function centroide(polys) {
  let best = null, bestA = 0;
  for (const rings of polys) {
    const r = rings[0]; let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < r.length - 1; i++) { const f = r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; a += f; cx += (r[i][0] + r[i + 1][0]) * f; cy += (r[i][1] + r[i + 1][1]) * f; }
    if (Math.abs(a) > bestA) { bestA = Math.abs(a); best = [cx / (3 * a), cy / (3 * a)]; }
  }
  return best;
}
function prepararProvincias() {
  PROV.clear();
  GEO.provincias.forEach((f, i) => PROV.set(f.n, { n: f.n, id: i + 1, polys: f.p, centro: centroide(f.p), stats: null }));
}
function geojsonProvincias() {
  return {
    type: 'FeatureCollection',
    features: [...PROV.values()].map(o => ({
      type: 'Feature', id: o.id,
      properties: { n: o.n, r: o.stats?.u ? Math.sqrt(o.stats.u / maxUProv) : 0 },
      geometry: { type: 'MultiPolygon', coordinates: o.polys }
    }))
  };
}
function colorRelleno() {
  const st = k => ['boolean', ['feature-state', k], false];
  const demanda = capas.demanda ? ['interpolate', ['linear'], ['get', 'r'], 0, 'rgba(0,0,0,0)', 0.001, '#cfe1f6', 1, '#2b67b3'] : 'rgba(0,0,0,0)';
  return ['case', st('sel'), '#1f4e96', st('hover'), '#6f9fd8', demanda];
}
function capasMapbox() {
  // Imagen de satélite de Mapbox debajo de carreteras y nombres del mapa (vista híbrida).
  // Se pide por la API de teselas estáticas (estilo satellite-v9): con algunos tokens gratuitos
  // la ruta mapbox://mapbox.satellite (API v4) responde 429 a todas las teselas y no se ve nada.
  // Teselas de 512 px, y al doble de resolución en pantallas con escalado, para que se vea nítido.
  const hd = (window.devicePixelRatio || 1) > 1 ? '@2x' : '';
  map.addSource('sat', {
    type: 'raster', tileSize: 512, maxzoom: 19, attribution: '© Mapbox © Maxar',
    tiles: [`https://api.mapbox.com/styles/v1/mapbox/satellite-v9/tiles/512/{z}/{x}/{y}${hd}?access_token=${mapboxgl.accessToken}`]
  });
  map.addLayer({ id: 'sat', type: 'raster', source: 'sat', slot: 'bottom', layout: { visibility: capas.satelite ? 'visible' : 'none' },
    paint: { 'raster-emissive-strength': 0.55, 'raster-saturation': -0.1, 'raster-contrast': 0.05 } });
  map.addSource('prov', { type: 'geojson', data: geojsonProvincias() });
  const st = k => ['boolean', ['feature-state', k], false];
  map.addLayer({
    id: 'prov-fill', type: 'fill', source: 'prov', slot: 'bottom',
    paint: { 'fill-color': colorRelleno(), 'fill-opacity': ['case', st('sel'), 0.22, st('dim'), 0.06, st('hover'), 0.4, 0.45], 'fill-emissive-strength': 0.9 }
  });
  map.addLayer({
    id: 'prov-line', type: 'line', source: 'prov', slot: 'bottom',
    paint: {
      'line-color': ['case', st('sel'), '#1f4e96', st('hover'), '#1f4e96', 'rgba(31,78,150,0.35)'],
      'line-width': ['case', st('sel'), 3.5, st('hover'), 2.2, 0.8],
      'line-emissive-strength': 1
    }
  });
  map.addSource('prov-c', { type: 'geojson', data: { type: 'FeatureCollection', features: [...PROV.values()].map(o => ({ type: 'Feature', properties: { n: o.n }, geometry: { type: 'Point', coordinates: o.centro } })) } });
  map.addLayer({
    id: 'prov-lbl', type: 'symbol', source: 'prov-c', slot: 'top', minzoom: 5.4, maxzoom: 9,
    layout: { 'text-field': ['get', 'n'], 'text-size': 13, 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'], 'text-allow-overlap': false },
    paint: { 'text-color': '#24436f', 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.4, 'text-emissive-strength': 1 }
  });
  map.addSource('dest', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'dest-lbl', type: 'symbol', source: 'dest', slot: 'top', minzoom: 8,
    layout: { 'text-field': ['get', 'n'], 'text-size': 12, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-font': ['DIN Pro Medium', 'Arial Unicode MS Regular'] },
    paint: { 'text-color': '#13202a', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.4, 'text-emissive-strength': 1 }
  });
}
function estiloSatelite() {
  if (!map || !map.getLayer('sat')) return;
  const sat = capas.satelite, st = k => ['boolean', ['feature-state', k], false];
  map.setLayoutProperty('sat', 'visibility', sat ? 'visible' : 'none');
  map.setPaintProperty('prov-fill', 'fill-opacity', ['case', st('sel'), sat ? 0.16 : 0.22, st('dim'), sat ? 0.02 : 0.06, st('hover'), sat ? 0.3 : 0.4, sat ? 0.22 : 0.45]);
  map.setPaintProperty('prov-line', 'line-color', ['case', st('sel'), sat ? '#ffffff' : '#1f4e96', st('hover'), sat ? '#ffffff' : '#1f4e96', sat ? 'rgba(255,255,255,0.45)' : 'rgba(31,78,150,0.35)']);
  map.setPaintProperty('prov-lbl', 'text-color', sat ? '#ffffff' : '#24436f');
  map.setPaintProperty('prov-lbl', 'text-halo-color', sat ? 'rgba(10,25,40,0.85)' : 'rgba(255,255,255,0.9)');
  map.setPaintProperty('dest-lbl', 'text-color', sat ? '#ffffff' : '#13202a');
  map.setPaintProperty('dest-lbl', 'text-halo-color', sat ? 'rgba(10,25,40,0.9)' : 'rgba(255,255,255,0.95)');
  for (const [k, v] of [['showRoadLabels', true], ['theme', sat ? 'default' : 'faded']]) { try { map.setConfigProperty('basemap', k, v); } catch (e) { /* sin esa opción */ } }
}
function actualizarProvincias() {
  if (!map || !estiloListo || !map.getSource('prov')) return;
  map.getSource('prov').setData(geojsonProvincias());
  map.setPaintProperty('prov-fill', 'fill-color', colorRelleno());
  for (const id of ['prov-lbl', 'dest-lbl']) map.setLayoutProperty(id, 'visibility', capas.nombres ? 'visible' : 'none');
  estadosProvincias();
}
function estadosProvincias() {
  if (!map || !estiloListo || !map.getSource('prov')) return;
  const elegida = sel?.tipo === 'prov' ? sel.id : null;
  for (const o of PROV.values()) {
    map.setFeatureState({ source: 'prov', id: o.id }, {
      sel: elegida === o.n, dim: !!elegida && elegida !== o.n, hover: hover?.tipo === 'prov' && hover.id === o.n
    });
  }
}

/* ---------- Mataró y etiqueta del camión seleccionado (marcadores HTML) ---------- */
let mkMataro = null, mkCamion = null;
function marcador(html) { const el = document.createElement('div'); el.className = 'mk'; el.innerHTML = html; return el; }

/* ==========================================================================
   DATOS DEL PLAN EN EL MAPA
   ========================================================================== */
let destList = [], destIdx = new Map();   // puntos de entrega
let viajesGeo = [];                        // un objeto por viaje con su trazado y tiempos
let camVis = [];                           // un objeto por camión con su posición actual
let versionEstados = 0, versionSel = 0;
let cacheEstela = { v: -1, datos: [] }, cacheTrafico = { paso: null, plan: null, datos: [] }, cacheMeteo = { paso: null, plan: null, datos: [] };
/** Cómo está cada área metropolitana en la hora t: nivel 0 (fluido) a 1 (pico). */
function estadoAreas(t) {
  return M.AREAS.map((a, z) => { const m = M.multiplicador(PLAN.esc, z, t); return Object.assign({ z, m, nivel: clamp((m - 1) / (a.pico - 1), 0, 1) }, a); });
}

function construirDatosMapa() {
  if (mkMataro) mkMataro.remove();
  if (map) mkMataro = new mapboxgl.Marker({ element: marcador('<span class="sign">Mataró</span>'), anchor: 'bottom', offset: [0, -14] }).setLngLat([DATA.origen.lon, DATA.origen.lat]).addTo(map);
}

function statsProvincia(n) {
  const ds = destList.filter(d => d.nodo.prov === n);
  const ents = ds.flatMap(d => d.entregas);
  return { ds, ents, u: ents.reduce((s, e) => s + e.nodo.u, 0), imp: ents.reduce((s, e) => s + (e.nodo.imp || 0), 0), camiones: [...new Set(ents.map(e => e.camion))].sort((a, b) => a - b) };
}

function construirPlanEnMapa() {
  // Puntos de entrega
  const porDest = new Map();
  for (const e of PLAN.entregas) {
    const k = e.nodo.dest;
    if (!porDest.has(k)) porDest.set(k, { dest: k, nodo: e.nodo, info: DATA.destinos[k] || {}, entregas: [], u: 0, imp: 0, ll: [e.nodo.lon, e.nodo.lat], estado: 'pend' });
    const d = porDest.get(k); d.entregas.push(e); d.u += e.nodo.u; d.imp += e.nodo.imp || 0;
  }
  destList = [...porDest.values()];
  destIdx = new Map(destList.map((d, i) => [d.dest, i]));
  const maxU = Math.max(...destList.map(d => d.u));
  destList.forEach(d => { d.rel = d.u / maxU; });
  for (const o of PROV.values()) o.stats = statsProvincia(o.n);
  maxUProv = Math.max(1, ...[...PROV.values()].map(o => o.stats.u));
  if (map && estiloListo) map.getSource('dest')?.setData({ type: 'FeatureCollection', features: destList.map(d => ({ type: 'Feature', properties: { n: d.nodo.ciudad }, geometry: { type: 'Point', coordinates: d.ll } })) });
  actualizarProvincias();

  // Viajes: de momento en línea recta; el trazado real llega de Mapbox y se cambia al vuelo
  viajesGeo = PLAN.viajes.map(v => {
    const puntos = [[DATA.origen.lon, DATA.origen.lat], ...v.ruta.map(i => [PLAN.esc.nodos[i].lon, PLAN.esc.nodos[i].lat]), [DATA.origen.lon, DATA.origen.lat]];
    const g = { v, puntos, real: false };
    montarGeometria(g, CR.enCache(puntos) || puntos.slice(1).map((p, k) => [puntos[k], p]), !!CR.enCache(puntos));
    return g;
  });
  camVis = PLAN.camiones.map(c => ({ c, st: null, pos: null, ang: 0, estado: 'ok' }));
  pedirTrazados();
  versionEstados++; versionSel++;
}

/**
 * Prepara la geometría de un viaje: piernas con longitudes acumuladas, el camino
 * completo y la hora a la que el camión pasa por cada punto (para la estela).
 */
function montarGeometria(g, piernas, real) {
  g.piernas = piernas.map(pts => ({ pts, cum: CR.acumulado(pts) }));
  g.real = real;
  // Tramos de conducción de cada pierna, para saber cuándo pasa el camión por cada punto
  const porPierna = g.piernas.map(() => []);
  for (const tr of g.v.sim.tramos) if (tr.tipo === 'conduce' && porPierna[tr.pierna]) porPierna[tr.pierna].push(tr);
  const tEn = (k, f) => {
    const trs = porPierna[k];
    if (!trs.length) return null;
    for (const tr of trs) if (f <= tr.f1 + 1e-9) return tr.t0 + (tr.f1 > tr.f0 ? (f - tr.f0) / (tr.f1 - tr.f0) : 0) * (tr.t1 - tr.t0);
    return trs[trs.length - 1].t1;
  };
  const path = [], ts = [];
  let ultimo = g.v.sim.inicioH;
  g.piernas.forEach((pi, k) => {
    const L = pi.cum[pi.cum.length - 1] || 0;
    pi.pts.forEach((p, i) => {
      if (k > 0 && i === 0) return;              // el primer punto de una pierna es el último de la anterior
      let t = L ? tEn(k, pi.cum[i] / L) : null;
      if (t == null) t = ultimo;
      t = Math.max(t, ultimo); ultimo = t;
      path.push(p); ts.push(t);
    });
  });
  g.path = path; g.ts = ts;
}

/* Trae de Mapbox los trazados que faltan (4 a la vez) */
let colaTrazados = 0, errorTrazado = false;
async function pedirTrazados() {
  if (!map || mapaFallido) return;
  const faltan = viajesGeo.filter(g => !g.real);
  const plan = PLAN;
  if (!faltan.length) { $('#cargando').hidden = true; return; }
  let hechos = 0;
  const aviso = () => { $('#cargando').hidden = hechos >= faltan.length; $('#cargando').textContent = `Trazando carreteras con Mapbox: ${hechos} de ${faltan.length} viajes`; };
  aviso();
  const trabajar = async () => {
    while (faltan.length && plan === PLAN) {
      const g = faltan.shift();
      try {
        const piernas = await CR.trazado(CFG.MAPBOX_TOKEN, g.puntos);
        if (plan === PLAN) { montarGeometria(g, piernas, true); versionSel++; }
      } catch (e) {
        if (!errorTrazado) { errorTrazado = true; mostrarError(`No se ha podido traer el trazado de las carreteras (${e.message}). Los viajes se dibujan en línea recta.`); }
      }
      hechos++; aviso();
    }
  };
  const total = faltan.length;
  await Promise.all([trabajar(), trabajar(), trabajar(), trabajar()]);
  if (plan === PLAN) { $('#cargando').hidden = true; }
}

/* ---------- Estado en el tiempo ---------- */
function geoDeViaje(v) { return viajesGeo.find(g => g.v === v); }
function textoTramo(tr, destino) {
  const pct = m => nf0.format((m - 1) * 100);
  const inc = tr.inc ? PLAN.incidencias.find(x => x.id === tr.inc) : null;
  switch (tr.tipo) {
    case 'conduce': {
      let t = `Conduciendo hacia ${destino}`;
      if (tr.causa === 'trafico' && M.AREAS[tr.z]) t += tr.m >= 1.45 ? `. Retenciones en ${M.AREAS[tr.z].nombre}, hora punta` : `. Tráfico denso en ${M.AREAS[tr.z].nombre}`;
      else if (tr.causa === 'retencion' || tr.causa === 'obras') t += `. ${inc ? inc.texto : 'Incidencia'}: va un ${pct(tr.m)} % más lento`;
      else if (tr.causa && tr.m > 1.02) t += `. ${tr.causa[0].toUpperCase() + tr.causa.slice(1)} en la zona: va un ${pct(tr.m)} % más lento`;
      return t;
    }
    case 'atasco': return `Parado en la cola de un accidente${inc ? ` (${inc.texto.toLowerCase()})` : ''}`;
    case 'desvio': return `Desvío por una carretera cortada${tr.km ? `: ${nf0.format(tr.km)} km más` : ''}`;
    case 'pausa': return 'Pausa obligatoria de 45 min: lleva 4,5 h conduciendo';
    case 'descanso': return tr.semanal ? 'Descanso semanal de 45 h' : tr.reducido ? 'Descanso diario reducido de 9 h' : 'Descanso diario de 11 h';
    case 'espera': return tr.cliente ? `Esperando a que abra el cliente (${cuando(tr.abre)})${tr.descanso ? '; el conductor descansa mientras' : ''}` : 'Esperando';
    case 'descarga': return `Descargando${tr.pales ? ` ${plural(tr.pales, 'palé', 'palés')}` : ''} en ${destino}`;
    case 'repostaje': return `Repostando gasóleo${tr.precio ? ` a ${nf3.format(tr.precio)} €/L en ${tr.provincia}` : ''}`;
    default: return tr.tipo;
  }
}
function estadoCamion(c, t) {
  const v = c.viajes.find(v => t >= v.sim.inicioH && t <= v.sim.finH);
  if (!v) {
    const sig = c.viajes.find(v => v.sim.inicioH > t);
    const cm = sig?.cargaMuelle;
    if (cm && cm.muelle && t >= cm.ini && t <= cm.fin) return { enBase: true, texto: `Cargando ${plural(sig.sim.carga.pales, 'palé', 'palés')} en el muelle ${cm.muelle} de Mataró, sale ${cuando(sig.sim.inicioH)}`, v: null, sig, cargando: true };
    return { enBase: true, texto: sig ? `En Mataró, sale ${cuando(sig.sim.inicioH)}` : 'En Mataró, ruta terminada', v: null, sig };
  }
  const tr = v.sim.tramos.find(s => t >= s.t0 && t <= s.t1) || v.sim.tramos[v.sim.tramos.length - 1];
  const f = tr.t1 > tr.t0 ? tr.f0 + (tr.f1 - tr.f0) * (t - tr.t0) / (tr.t1 - tr.t0) : tr.f0;
  const g = geoDeViaje(v), pi = g?.piernas[tr.pierna];
  const { p, ang } = pi ? CR.puntoEn(pi.pts, pi.cum, f) : { p: [tr.a.lon + (tr.b.lon - tr.a.lon) * f, tr.a.lat + (tr.b.lat - tr.a.lat) * f], ang: 0 };
  const destino = tr.b.ciudad ? `${tr.b.ciudad} (${tr.b.prov || ''})` : 'Mataró';
  const texto = textoTramo(tr, destino);
  const hechas = v.sim.llegadas.filter(x => x <= t).length;
  return { enBase: false, pos: p, ang, texto, v, tipo: tr.tipo, hechas, prog: (t - v.sim.inicioH) / (v.sim.finH - v.sim.inicioH) };
}
function estadoDestino(d, t) {
  const tarde = d.entregas.some(x => (x.llegadaH <= t && !x.aTiempo) || (x.llegadaH > t && t > x.nodo.limiteH));
  if (tarde) return 'tarde';
  return d.entregas.every(x => x.llegadaH <= t) ? 'ok' : 'pend';
}
function moverCamiones() {
  let enBase = 0;
  for (const o of camVis) {
    const st = estadoCamion(o.c, simT); o.st = st;
    if (st.enBase) {
      // Aparcados en Mataró, en fila
      o.pos = [DATA.origen.lon - 0.012 - (enBase % 6) * 0.006, DATA.origen.lat + 0.006 + Math.floor(enBase / 6) * 0.005];
      o.ang = 0; o.estado = 'base'; enBase++;
    } else { o.pos = st.pos; o.ang = st.ang; o.estado = st.v.estado; }
  }
}
function colorearPuntos() {
  let cambio = false;
  for (const d of destList) { const e = estadoDestino(d, simT); if (d.estado !== e) { d.estado = e; cambio = true; } }
  if (cambio) versionEstados++;
}

/* Qué rutas, camiones y puntos se destacan según la selección */
function seleccionRelacionada() {
  if (!sel || !PLAN) return null;
  if (sel.tipo === 'camion') return { cam: new Set([sel.id]) };
  if (sel.tipo === 'prov') { const o = PROV.get(sel.id); return { cam: new Set(o?.stats?.camiones || []), prov: sel.id }; }
  if (sel.tipo === 'dest') { const d = destList[destIdx.get(sel.id)]; return { cam: new Set(d ? d.entregas.map(e => e.camion) : []), dest: sel.id }; }
  if (sel.tipo === 'inc') { const inc = PLAN.incidencias.find(x => x.id === sel.id); return { cam: new Set(inc ? inc.afectados.map(a => a.camion) : []) }; }
  return null;
}
function viajeRelacionado(v, rel) {
  if (!rel) return true;
  if (!rel.cam.has(v.camion)) return false;
  if (rel.prov) return v.paradas.some(p => p.nodo.prov === rel.prov);
  if (rel.dest) return v.paradas.some(p => p.nodo.dest === rel.dest);
  return true;
}

/* ==========================================================================
   CAPAS DE DATOS (deck.gl)
   ========================================================================== */
// Icono del camión visto desde arriba, mirando hacia la derecha (este)
const ICONO = {
  url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="40" viewBox="0 0 96 40">
    <rect x="2" y="4" width="66" height="32" rx="3" fill="#ffffff" stroke="#1b2a36" stroke-width="2"/>
    <rect x="2" y="16" width="66" height="8" fill="#49b6e8"/>
    <rect x="70" y="6" width="22" height="28" rx="5" fill="#1f4e96" stroke="#0f2747" stroke-width="2"/>
    <rect x="84" y="9" width="5" height="22" rx="2" fill="#bfe3ff"/></svg>`),
  width: 96, height: 40, anchorX: 48, anchorY: 20, id: 'camion'
};
// Iconos de las incidencias (SVG en línea)
const svgIcono = (id, cuerpo) => ({ url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">${cuerpo}</svg>`), width: 48, height: 48, anchorX: 24, anchorY: 24, id });
const ICONOS_INC = {
  accidente: svgIcono('accidente', '<path d="M24 4 45 42H3z" fill="#dc3c3d" stroke="#fff" stroke-width="3" stroke-linejoin="round"/><rect x="21.5" y="16" width="5" height="14" rx="2" fill="#fff"/><circle cx="24" cy="35.5" r="2.8" fill="#fff"/>'),
  retencion: svgIcono('retencion', '<circle cx="24" cy="24" r="20" fill="#fbb315" stroke="#fff" stroke-width="3"/><rect x="11" y="20" width="10" height="8" rx="2" fill="#13202a"/><rect x="27" y="20" width="10" height="8" rx="2" fill="#13202a"/>'),
  obras: svgIcono('obras', '<path d="M24 3 45 24 24 45 3 24z" fill="#f07c1a" stroke="#fff" stroke-width="3" stroke-linejoin="round"/><path d="M15 31h18M18 31l6-14 6 14" stroke="#13202a" stroke-width="3" fill="none" stroke-linecap="round"/>'),
  corte: svgIcono('corte', '<circle cx="24" cy="24" r="20" fill="#dc3c3d" stroke="#fff" stroke-width="3"/><rect x="11" y="20.5" width="26" height="7" rx="2" fill="#fff"/>')
};
const TIPO_INC = { accidente: 'Accidente', retencion: 'Retención', obras: 'Obras', corte: 'Carretera cortada' };
/** Dónde se dibuja una incidencia: sobre la carretera real del viaje donde se generó, si ya está trazada. */
function posIncidencia(inc) {
  if (inc.viaje && inc.pierna != null) {
    const g = viajesGeo.find(g => g.v.num === inc.viaje), pi = g?.real ? g.piernas[inc.pierna] : null;
    if (pi && pi.pts.length > 1) return CR.puntoEn(pi.pts, pi.cum, inc.via.f).p;
  }
  return [inc.lon, inc.lat];
}
/** Estado de una incidencia en la hora t: activa, futura o pasada. */
const faseInc = (inc, t) => (t < inc.t0 ? 'futura' : t > inc.t1 ? 'pasada' : 'activa');
/** Tiempo en cada punto meteorológico a la hora t (solo los que frenan a los camiones). */
function estadoMeteo(t) {
  const met = PLAN?.esc?.met; if (!met) return [];
  const out = [];
  met.pts.forEach((p, k) => { const w = M.meteoEn(PLAN.esc, p.lat, p.lon, t); if (w && w.f > 1.02) out.push(Object.assign({ k, lat: p.lat, lon: p.lon, n: p.n }, w)); });
  return out;
}
const COLOR_MET = { lluvia: [61, 143, 224], nieve: [232, 240, 255], niebla: [176, 184, 190], viento: [92, 200, 190] };
function capasDeck() {
  const z = map ? map.getZoom() : 5;
  const rel = seleccionRelacionada();
  const L = [];
  if (capas.clientes) L.push(new deck.ScatterplotLayer({
    id: 'clientes', data: DATA.todosDestinos, getPosition: d => [d[2], d[1]], radiusUnits: 'pixels', getRadius: 2.2,
    getFillColor: [70, 80, 90, 150]
  }));
  // Tráfico: cada área metropolitana se enciende en ámbar o rojo cuando está en hora punta
  if (capas.trafico && P.trafico !== 'no' && PLAN) {
    const paso = Math.round(simT * 12);           // se recalcula cada 5 minutos de simulación
    if (cacheTrafico.paso !== paso || cacheTrafico.plan !== PLAN) cacheTrafico = { paso, plan: PLAN, datos: estadoAreas(simT) };
    L.push(new deck.ScatterplotLayer({
      id: 'trafico', data: cacheTrafico.datos, getPosition: a => [a.lon, a.lat], radiusUnits: 'meters', getRadius: a => a.r * 1000,
      stroked: true, filled: true, lineWidthUnits: 'pixels', getLineWidth: 1.5, pickable: true,
      getFillColor: a => [...(a.nivel > 0.55 ? RGB.tarde : RGB.justo), Math.round(85 * a.nivel * (z > 8 ? 0.45 : 1))],
      getLineColor: a => [...(a.nivel > 0.55 ? RGB.tarde : a.nivel > 0.12 ? RGB.justo : [120, 130, 140]), a.nivel > 0.12 ? 220 : 90],
      updateTriggers: { getFillColor: [paso, z > 8], getLineColor: [paso] }
    }));
  }
  // Tiempo: zonas con lluvia, nieve, niebla o viento fuerte a la hora de la simulación
  if (capas.meteo && PLAN?.esc?.met) {
    const paso = Math.floor(simT * 2);
    if (cacheMeteo.paso !== paso || cacheMeteo.plan !== PLAN) cacheMeteo = { paso, plan: PLAN, datos: estadoMeteo(simT) };
    L.push(new deck.ScatterplotLayer({
      id: 'meteo', data: cacheMeteo.datos, getPosition: w => [w.lon, w.lat], radiusUnits: 'meters', getRadius: w => 28000 + 14000 * Math.min(1, w.f - 1),
      stroked: true, filled: true, lineWidthUnits: 'pixels', getLineWidth: 1, pickable: true,
      getFillColor: w => [...(COLOR_MET[w.causa] || COLOR_MET.lluvia), Math.round(60 + 110 * Math.min(1, (w.f - 1) * 1.5))],
      getLineColor: w => [...(COLOR_MET[w.causa] || COLOR_MET.lluvia), 220],
      updateTriggers: { getFillColor: [paso], getRadius: [paso] }
    }));
  }
  if (capas.rutas) {
    L.push(new deck.PathLayer({
      id: 'rutas', data: viajesGeo, getPath: g => g.path, widthUnits: 'pixels', capRounded: true, jointRounded: true,
      getColor: g => { const on = viajeRelacionado(g.v, rel); return [...colorEstado(g.v.estado), on ? (rel ? 235 : 120) : 22]; },
      getWidth: g => (rel && viajeRelacionado(g.v, rel) ? 4.5 : 2.2),
      updateTriggers: { getColor: [versionSel], getWidth: [versionSel], getPath: [versionSel] }
    }));
    L.push(new deck.TripsLayer({
      id: 'recorrido', data: viajesGeo, getPath: g => g.path, getTimestamps: g => g.ts, widthUnits: 'pixels', capRounded: true, jointRounded: true,
      getColor: g => [...colorEstado(g.v.estado), viajeRelacionado(g.v, rel) ? 255 : 40],
      getWidth: g => (rel && viajeRelacionado(g.v, rel) ? 5 : 3.5),
      currentTime: simT, trailLength: 1e5, fadeTrail: false,
      updateTriggers: { getColor: [versionSel], getWidth: [versionSel], getPath: [versionSel], getTimestamps: [versionSel] }
    }));
    if (cacheEstela.v !== versionSel) cacheEstela = { v: versionSel, datos: viajesGeo.filter(g => viajeRelacionado(g.v, rel)) };
    L.push(new deck.TripsLayer({
      id: 'estela', data: cacheEstela.datos, getPath: g => g.path, getTimestamps: g => g.ts,
      widthUnits: 'pixels', getWidth: 8, capRounded: true, jointRounded: true, getColor: RGB.estela,
      currentTime: simT, trailLength: 3.5, fadeTrail: true,
      updateTriggers: { getPath: [versionSel], getTimestamps: [versionSel] }
    }));
  }
  // Destinos: columna (altura = unidades) + punto en la base para verlos de lejos y poder pincharlos
  const radio = clamp(2000 * 2 ** (6 - z), 90, 7000);
  const alto = clamp(42000 * 2 ** (5.5 - z), 500, 60000);
  const colorDest = d => {
    const c = d.estado === 'pend' ? RGB.pend : RGB[d.estado];
    const on = !rel || (rel.dest ? rel.dest === d.dest : d.entregas.some(e => rel.cam.has(e.camion)));
    return [...c, on ? 255 : 70];
  };
  L.push(new deck.ColumnLayer({
    id: 'destinos', data: destList, getPosition: d => d.ll, diskResolution: 18, radius: radio, extruded: true, pickable: true,
    getElevation: d => (0.12 + d.rel) * alto, getFillColor: colorDest,
    material: { ambient: 0.55, diffuse: 0.6, shininess: 40, specularColor: [255, 255, 255] },
    updateTriggers: { getFillColor: [versionEstados, versionSel], getElevation: [Math.round(z * 8)] }
  }));
  L.push(new deck.ScatterplotLayer({
    id: 'dest-base', data: destList, getPosition: d => d.ll, radiusUnits: 'pixels', pickable: true, stroked: true,
    getRadius: d => (sel?.tipo === 'dest' && sel.id === d.dest) || (hover?.tipo === 'dest' && hover.id === d.dest) ? 9 : 5,
    getFillColor: colorDest, getLineColor: [255, 255, 255, 230], lineWidthUnits: 'pixels', getLineWidth: 1.5,
    updateTriggers: { getFillColor: [versionEstados, versionSel], getRadius: [versionSel, hover?.id] }
  }));
  // Incidencias en carretera: activas con un anillo que late; futuras y pasadas, más apagadas
  if (capas.incid && PLAN?.incidencias?.length) {
    const datos = PLAN.incidencias.map(inc => ({ inc, pos: posIncidencia(inc), fase: faseInc(inc, simT) }));
    const kk = reduced ? 0.5 : (performance.now() / 1300) % 1;
    L.push(new deck.ScatterplotLayer({
      id: 'incid-pulso', data: datos.filter(d => d.fase === 'activa'), getPosition: d => d.pos, radiusUnits: 'pixels', stroked: true, filled: false,
      getRadius: 12 + 16 * kk, getLineColor: [220, 60, 61, Math.round(220 * (1 - kk))], lineWidthUnits: 'pixels', getLineWidth: 2.5,
      updateTriggers: { getRadius: [kk], getLineColor: [kk] }
    }));
    L.push(new deck.IconLayer({
      id: 'incid', data: datos, getPosition: d => d.pos, getIcon: d => ICONOS_INC[d.inc.tipo], sizeUnits: 'pixels', pickable: true,
      getSize: d => ((sel?.tipo === 'inc' && sel.id === d.inc.id) ? 34 : d.fase === 'activa' ? 26 : 20),
      getColor: d => [255, 255, 255, d.fase === 'activa' ? 255 : d.fase === 'futura' ? 150 : 90],
      updateTriggers: { getSize: [versionSel, Math.round(simT * 4)], getColor: [Math.round(simT * 4)], getPosition: [versionSel] }
    }));
  }
  // Camiones con un halo del color del estado de su viaje
  const enRuta = camVis.filter(o => o.pos);
  const esSel = o => sel?.tipo === 'camion' && sel.id === o.c.id;
  const visible = o => !rel || rel.cam.has(o.c.id);
  L.push(new deck.ScatterplotLayer({
    id: 'halos', data: enRuta.filter(o => o.estado !== 'base' && visible(o)), getPosition: o => o.pos, radiusUnits: 'pixels',
    getRadius: o => (esSel(o) ? 22 : 14), getFillColor: o => [...colorEstado(o.estado), esSel(o) ? 120 : 80]
  }));
  L.push(new deck.IconLayer({
    id: 'camiones', data: enRuta, getPosition: o => o.pos, getIcon: () => ICONO, sizeUnits: 'pixels', billboard: false, pickable: true,
    getSize: o => (esSel(o) ? 22 : o.estado === 'base' ? 10 : visible(o) ? 14 : 10) * ({ trailer: 1.15, rigido: 0.9, furgoneta: 0.7 }[o.c.veh?.id] || 1), getAngle: o => o.ang,
    getColor: o => [255, 255, 255, visible(o) ? 255 : 110],
    updateTriggers: { getSize: [versionSel], getColor: [versionSel] }
  }));
  // Pulso en Mataró
  const k = reduced ? 0.5 : (performance.now() / 1800) % 1;
  L.push(new deck.ScatterplotLayer({
    id: 'mataro', data: [DATA.origen], getPosition: d => [d.lon, d.lat], radiusUnits: 'pixels', stroked: true, filled: false,
    getRadius: 10 + 26 * k, getLineColor: [...RGB.sign, Math.round(230 * (1 - k))], lineWidthUnits: 'pixels', getLineWidth: 2.5,
    updateTriggers: { getRadius: [k], getLineColor: [k] }
  }));
  return L;
}

/* ==========================================================================
   CÁMARA
   ========================================================================== */
function huecos() {
  if (innerWidth <= 860) return { l: 0, r: 0, b: 0 };
  const dock = $('#dock'), det = $('#detail');
  return { l: dock.classList.contains('cerrado') ? 0 : dock.offsetWidth + 14, r: det.hidden ? 62 : det.offsetWidth + 76, b: 96 };
}
function relleno() { const h = huecos(); return { left: h.l + 24, right: h.r + 24, top: 40, bottom: h.b + 30 }; }
function ajustarPadding() { if (map) map.easeTo({ padding: relleno(), duration: reduced ? 0 : 400 }); }
const dur = ms => (reduced ? 0 : ms);
function volarA(ll, zoom, pitch) { if (!map) return; map.flyTo({ center: ll, zoom, pitch: pitch ?? map.getPitch(), padding: relleno(), duration: dur(1400), essential: true }); }
function encuadrar(lls, maxZoom = 10) {
  if (!map || !lls.length) return;
  const b = new mapboxgl.LngLatBounds(lls[0], lls[0]); lls.forEach(p => b.extend(p));
  map.fitBounds(b, { padding: relleno(), maxZoom, pitch: map.getPitch(), bearing: map.getBearing(), duration: dur(1300) });
}
function vistaPeninsula(inmediato) {
  if (!map) return;
  setFollow(false);
  const b = [[-9.4, 36.0], [3.35, 43.8]];
  const movil = innerWidth <= 860;
  const o = { padding: movil ? 12 : relleno(), pitch: movil ? 20 : 45, bearing: movil ? 0 : -8, duration: inmediato ? 0 : dur(1400) };
  map.fitBounds(b, o);
}
function centrarEn(s) {
  if (s.tipo === 'camion') {
    const c = PLAN.camiones.find(c => c.id === s.id);
    encuadrar([[DATA.origen.lon, DATA.origen.lat], ...c.viajes.flatMap(v => (geoDeViaje(v)?.path || []))], 9);
  } else if (s.tipo === 'prov') {
    const o = PROV.get(s.id); const pts = [];
    o.polys.forEach(r => r[0].forEach(p => pts.push(p)));
    encuadrar(pts, 9.5);
  } else if (s.tipo === 'dest') {
    const d = destList[destIdx.get(s.id)]; volarA(d.ll, 11, 55);
  } else if (s.tipo === 'inc') {
    const inc = PLAN.incidencias.find(x => x.id === s.id); if (inc) volarA(posIncidencia(inc), 10, 55);
  }
}
function setFollow(on) {
  follow = on && sel?.tipo === 'camion';
  $('#vSeg').setAttribute('aria-pressed', String(follow));
}
$('#zIn').onclick = () => map?.zoomIn({ duration: dur(400) });
$('#zOut').onclick = () => map?.zoomOut({ duration: dur(400) });
$('#vPen').onclick = () => vistaPeninsula(false);
$('#vCat').onclick = () => { setFollow(false); map?.flyTo({ center: [2.4445, 41.5381], zoom: 10.5, pitch: 62, bearing: -35, padding: relleno(), duration: dur(1800), essential: true }); };
$('#v3d').onclick = e => {
  if (!map) return;
  const tresD = map.getPitch() < 10;
  map.easeTo({ pitch: tresD ? 50 : 0, bearing: tresD ? map.getBearing() : 0, duration: dur(700) });
  e.currentTarget.setAttribute('aria-pressed', String(tresD)); e.currentTarget.textContent = tresD ? '3D' : '2D';
};
$('#vSeg').onclick = () => {
  if (sel?.tipo !== 'camion') { const o = camVis.find(o => o.st && !o.st.enBase) || camVis[0]; seleccionar({ tipo: 'camion', id: o.c.id }, false); }
  setFollow(!follow);
  if (follow) { const o = camVis.find(o => o.c.id === sel.id); if (o?.pos) volarA(o.pos, 9.5, 60); }
};
$('#vCapas').onclick = e => { const p = $('#capas'); p.hidden = !p.hidden; e.currentTarget.setAttribute('aria-expanded', String(!p.hidden)); };
[['cSatelite', 'satelite'], ['cRutas', 'rutas'], ['cDemanda', 'demanda'], ['cNombres', 'nombres'], ['cClientes', 'clientes'], ['cLuz', 'luz'], ['cTrafico', 'trafico'], ['cMeteo', 'meteo'], ['cIncid', 'incid']].forEach(([id, k]) => {
  const el = $('#' + id); if (!el) return;
  el.checked = capas[k];
  el.addEventListener('change', e => { capas[k] = e.target.checked; actualizarProvincias(); estiloSatelite(); aplicarLuz(); efectosTiempo(true); });
});

/* ==========================================================================
   RATÓN: qué hay debajo del puntero
   ========================================================================== */
function pick(point, paraClic) {
  const info = overlay?.pickObject({ x: point.x, y: point.y, radius: 6, layerIds: ['camiones', 'incid', 'dest-base', 'destinos'] });
  if (info?.object) {
    if (info.layer.id === 'camiones') return { tipo: 'camion', id: info.object.c.id };
    if (info.layer.id === 'incid') return { tipo: 'inc', id: info.object.inc.id };
    return { tipo: 'dest', id: info.object.dest };
  }
  // El tráfico y el tiempo solo dan información al pasar el ratón; al pulsar se elige la provincia de debajo
  if (!paraClic) {
    const a = overlay?.pickObject({ x: point.x, y: point.y, radius: 0, layerIds: ['trafico'] });
    if (a?.object && a.object.nivel > 0.12) return { tipo: 'area', id: a.object.z };
    const w = overlay?.pickObject({ x: point.x, y: point.y, radius: 0, layerIds: ['meteo'] });
    if (w?.object) return { tipo: 'met', id: w.object.k };
  }
  const f = map?.getLayer('prov-fill') ? map.queryRenderedFeatures(point, { layers: ['prov-fill'] })[0] : null;
  if (f) return { tipo: 'prov', id: f.properties.n };
  return null;
}
function mostrarTip(html, pt) {
  const r = stage.getBoundingClientRect(), m = contMapa.getBoundingClientRect();
  tip.innerHTML = html; tip.style.display = 'block';
  const x = pt.x + (m.left - r.left), y = pt.y + (m.top - r.top);
  tip.style.left = clamp(x + 14, 8, r.width - tip.offsetWidth - 8) + 'px';
  tip.style.top = clamp(y + 14, 8, r.height - tip.offsetHeight - 8) + 'px';
}
function textoTiempo(w) {
  const q = { lluvia: `Lluvia de ${nf1.format(w.p)} mm/h`, nieve: `Nieve, ${nf1.format(w.s)} cm/h`, niebla: `Niebla, visibilidad de ${nf0.format(w.v)} m`, viento: `Rachas de ${nf0.format(w.g)} km/h` }[w.causa] || 'Mal tiempo';
  return q + (w.temp != null ? `, ${nf0.format(w.temp)} °C` : '');
}
function tipDe(h) {
  if (h.tipo === 'met') {
    const w = cacheMeteo.datos.find(x => x.k === h.id); if (!w) return '';
    return `<b>${esc(w.n)}: ${esc(w.causa)}</b><div>${esc(textoTiempo(w))}.</div><div>Los camiones van un ${nf0.format((w.f - 1) * 100)} % más lentos por aquí.</div><div class="muted">Previsión ${esc(PLAN.kpi.meteo || '')}</div>`;
  }
  if (h.tipo === 'inc') {
    const inc = PLAN.incidencias.find(x => x.id === h.id); if (!inc) return '';
    const f = faseInc(inc, simT);
    return `<b>${esc(TIPO_INC[inc.tipo])}</b><div>${esc(inc.texto)}, ${esc(inc.lugar)}.</div><div class="muted">${f === 'activa' ? 'Activa ahora' : f === 'futura' ? 'Empieza ' + esc(cuando(inc.t0)) : 'Ya terminó'}. ${inc.afectados.length ? `Afecta a ${plural(inc.afectados.length, 'viaje', 'viajes')}.` : 'No afecta a ningún camión.'} Pulsa para ver más.</div>`;
  }
  if (h.tipo === 'area') {
    const a = estadoAreas(simT)[h.id], extra = Math.round((a.m - 1) * 100);
    return `<b>${esc(a.nombre)}: ${a.nivel > 0.55 ? 'hora punta' : 'tráfico denso'}</b><div>Cruzar el área cuesta un ${extra} % más de tiempo ahora mismo.</div><div class="muted">Según la hora y el día de la semana</div>`;
  }
  if (h.tipo === 'camion') { const o = camVis.find(o => o.c.id === h.id); return `<b>${esc(o?.c.veh.corto || 'Vehículo')} ${esc(h.id)}</b><div>${esc(o?.st?.texto || '')}</div><div class="muted">Pulsa para ver su ruta</div>`; }
  if (h.tipo === 'dest') {
    const d = destList[destIdx.get(h.id)];
    const est = { pend: 'Pendiente', ok: 'Entregado', tarde: 'Fuera de plazo' }[d.estado];
    return `<b>${esc(d.nodo.ciudad)}, ${esc(d.nodo.prov || '')}</b><div>${plural(d.entregas.length, 'pedido', 'pedidos')}, ${nf0.format(d.u)} uds</div><div class="st"><span class="ic ${d.estado}"></span>${est}${d.estado === 'pend' ? `, llega ${esc(cuando(Math.max(...d.entregas.map(e => e.llegadaH))))}` : ''}</div>`;
  }
  const o = PROV.get(h.id), s = o?.stats;
  return `<b>${esc(h.id)}</b><div>${s?.ents.length ? `${plural(s.ents.length, 'pedido', 'pedidos')}, ${nf0.format(s.u)} uds` : 'Sin pedidos en este escenario'}</div><div class="muted">Pulsa para ver la provincia</div>`;
}
const igual = (a, b) => a && b && a.tipo === b.tipo && a.id === b.id;
let tClic = null;
function engancharRaton() {
  map.on('mousemove', e => {
    if (e.originalEvent.buttons) { tip.style.display = 'none'; return; }
    const h = pick(e.point);
    if (!igual(h, hover) && (h || hover)) { hover = h; estadosProvincias(); versionSel++; }
    map.getCanvas().style.cursor = h ? 'pointer' : '';
    if (h) mostrarTip(tipDe(h), e.point); else tip.style.display = 'none';
  });
  map.on('mouseout', () => { tip.style.display = 'none'; if (hover) { hover = null; estadosProvincias(); versionSel++; } });
  map.on('click', e => {
    if (cortando) { cortarEn([e.lngLat.lng, e.lngLat.lat]); return; }
    const h = pick(e.point, true), pt = e.point;
    clearTimeout(tClic);
    tClic = setTimeout(() => {
      tip.style.display = 'none';
      if (h) seleccionar(h, true); else seleccionar(null);
      if (h && innerWidth <= 860) mostrarTip(tipDe(h).replace(/<div class="muted">Pulsa[^<]*<\/div>/, '') + '<div class="muted">Ficha completa debajo del mapa</div>', pt);
    }, 250);
  });
  map.on('dblclick', () => clearTimeout(tClic));
  map.on('dragstart', () => { if (follow) setFollow(false); tip.style.display = 'none'; $('#hint').style.opacity = 0; });
  map.on('zoomstart', () => { $('#hint').style.opacity = 0; });
}
setTimeout(() => { $('#hint').style.opacity = 0; }, 9000);

/* ---------- Selección ---------- */
function seleccionar(s, centrar) {
  sel = s;
  if (!s || s.tipo !== 'camion') setFollow(false);
  versionSel++;
  estadosProvincias(); ficha(); dibujarGantt(); resaltarListas();
  document.querySelectorAll('#tViajes tbody tr').forEach(tr => tr.classList.toggle('on', s?.tipo === 'camion' && +tr.dataset.c === s.id));
  $('#detail').hidden = !s;
  if (!s) tip.style.display = 'none';
  if (map) map.easeTo({ padding: relleno(), duration: 0 });
  if (s && centrar) centrarEn(s);
}
$('#bClose').onclick = () => seleccionar(null);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && cortando) { modoCortar(false); return; }
  if (e.key === 'Escape' && sel) seleccionar(null);
  if (e.code === 'Space' && !e.target.closest('input,select,button,textarea,canvas')) { e.preventDefault(); $('#bPlay').click(); }
});

/* ==========================================================================
   FICHAS, PESTAÑAS, RESUMEN, PLANIFICACIÓN Y AJUSTES (igual que en la versión 2)
   ========================================================================== */
function ficha() {
  const b = $('#detBody');
  if (!sel || !PLAN) { b.innerHTML = ''; return; }
  if (sel.tipo === 'camion') b.innerHTML = fichaCamion(sel.id);
  else if (sel.tipo === 'prov') b.innerHTML = fichaProvincia(sel.id);
  else if (sel.tipo === 'inc') b.innerHTML = fichaIncidencia(sel.id);
  else b.innerHTML = fichaDestino(sel.id);
  b.querySelectorAll('[data-go]').forEach(x => x.onclick = () => { const [t, id] = x.dataset.go.split(':'); seleccionar({ tipo: t, id: t === 'prov' || t === 'inc' ? id : +id }, true); });
  b.querySelectorAll('[data-act]').forEach(x => x.onclick = () => {
    const a = x.dataset.act;
    if (a === 'centrar') centrarEn(sel);
    if (a === 'seguir') { setFollow(true); const o = camVis.find(o => o.c.id === sel.id); if (o?.pos) volarA(o.pos, 9.5, 60); }
    if (a === 'ir') { const h = +x.dataset.h; simT = clamp(h, 0, PLAN.kpi.finH); playing = false; botonPlay(); }
    if (a === 'quitar') { cortes = cortes.filter(c => c.id !== sel.id); seleccionar(null); recalcular(); }
  });
  actualizarFicha();
}
function lineaParada(p, conCamion) {
  const cls = p.aTiempo ? (p.margenH < 6 ? 'justo' : 'ok') : 'tarde';
  const ret = p.retrasoH > 1 / 60 ? `<div class="muted">${esc(horas(p.retrasoH))} tarde sobre el plan</div>` : '';
  return `<div class="stop"><span class="ic ${cls}"></span>
    <div><button class="lk" type="button" data-go="dest:${p.nodo.dest}">${esc(p.nodo.ciudad)}</button>, ${esc(p.nodo.prov || '')}<div class="muted">Pedido ${esc(p.nodo.id)}, ${plural(p.nodo.pales, 'palé', 'palés')}, ${nf0.format(p.nodo.kg)} kg${conCamion ? `, <button class="lk" type="button" data-go="camion:${p.camion}">vehículo ${p.camion}</button>` : ''}</div></div>
    <div class="t">${esc(cuando(p.llegadaH))}<div class="muted">${p.aTiempo ? 'margen ' + esc(horas(p.margenH)) : 'tarde ' + esc(horas(-p.margenH))}</div>${ret}</div></div>`;
}
/** Resumen de las paradas obligatorias y esperas de un viaje. */
function paradasConductor(sim) {
  const out = [];
  if (sim.pausas) out.push(`<span><i class="sw" style="background:var(--good);opacity:.4"></i>${plural(sim.pausas, 'pausa', 'pausas')} de 45 min</span>`);
  if (sim.descansos) out.push(`<span><i class="sw" style="background:var(--good);opacity:.25"></i>${plural(sim.descansos, 'descanso', 'descansos')} diario${sim.descansos === 1 ? '' : 's'}${sim.reducidos ? ` (${sim.reducidos} reducido${sim.reducidos === 1 ? '' : 's'} de 9 h)` : ''}</span>`);
  if (sim.extendidos) out.push(`<span>${plural(sim.extendidos, 'día', 'días')} de 10 h</span>`);
  if (sim.repostajes.length) out.push(`<span><i class="sw" style="background:var(--ink)"></i>${plural(sim.repostajes.length, 'repostaje', 'repostajes')}</span>`);
  if (sim.esperasCliente) out.push(`<span><i class="ic esp"></i>${plural(sim.esperasCliente, 'espera', 'esperas')} al cliente</span>`);
  return out.length ? `<div class="paradas">${out.join('')}</div>` : '';
}
function perdidas(sim) {
  const t = [];
  if (sim.horasTrafico >= 1 / 60) t.push(`${horas(sim.horasTrafico)} en atascos`);
  if (sim.horasMeteo >= 1 / 60) t.push(`${horas(sim.horasMeteo)} por el tiempo`);
  if (sim.horasIncid >= 1 / 60) t.push(`${horas(sim.horasIncid)} por incidencias`);
  return t.length ? 'Pierde ' + t.join(', ') + '.' : '';
}
function fichaCamion(id) {
  const c = PLAN.camiones.find(c => c.id === id);
  const km = c.viajes.reduce((s, v) => s + v.sim.km, 0), coste = c.viajes.reduce((s, v) => s + v.coste.total, 0);
  const veh = c.veh, real = PLAN.P.costes !== 'km';
  return `<span class="sign" style="font-size:20px">Vehículo ${esc(id)}</span>
  <div class="kick" style="margin-top:8px"><b style="color:var(--ink)">${esc(veh.nombre)}</b>. ${esc(veh.modelo)}.${PLAN.P.flota === 'tipos' ? ` Lleva ${veh.pales} palés o ${nf0.format(veh.kg)} kg.` : ''}</div>
  <div class="kick" id="fEstado" style="margin-top:4px;color:var(--ink);font-weight:600"></div>
  <div class="prog"><i id="fProg" style="width:0"></i></div>
  <div class="stats"><div><b>${c.viajes.length}</b><span>${c.viajes.length === 1 ? 'viaje' : 'viajes'}</span></div><div><b>${nf0.format(km)}</b><span>km</span></div><div><b>${eur.format(coste)}</b><span>coste${real ? ' sin el vehículo' : ''}</span></div></div>
  <div class="acts"><button class="btn prim" type="button" data-act="seguir">Seguir vehículo</button><button class="btn" type="button" data-act="centrar">Ver ruta completa</button></div>` +
  c.viajes.map(v => {
    const cg = v.sim.carga, dif = v.sim.finH - v.plan.finH;
    const carga = PLAN.P.flota === 'tipos' ? `${plural(cg.pales, 'palé', 'palés')} y ${nf0.format(cg.kg)} kg (${nf0.format(v.ocupacion * 100)} % de carga)` : `${nf0.format(cg.u)} uds (${nf0.format(v.ocupacion * 100)} % de carga)`;
    const cm = v.cargaMuelle?.muelle ? ` Carga en el muelle ${v.cargaMuelle.muelle} desde ${esc(cuando(v.cargaMuelle.ini))}${v.esperaMuelle ? `; la cola del muelle le retrasa ${esc(horas(v.esperaMuelle))}` : ''}.` : '';
    const incs = v.sim.incidencias.map(x => { const inc = PLAN.incidencias.find(i => i.id === x.id); return inc ? `<div class="stop" style="border-top:0;padding:2px 0"><span class="ic inc"></span><div><button class="lk" type="button" data-go="inc:${inc.id}">${esc(TIPO_INC[inc.tipo])}</button> ${esc(inc.lugar)}</div><div class="t">+${esc(horas(x.h))}</div></div>` : ''; }).join('');
    const co = v.coste;
    const costeTxt = real ? `Gasóleo ${eur.format(co.gasoleo + co.frio)} (${nf0.format(co.litros)} L), conductor ${eur.format(co.conductor)}, dietas ${eur.format(co.dietas)}, mantenimiento ${eur.format(co.mantenimiento)}${co.peajes ? `, peajes ${eur.format(co.peajes)}` : ''}. ${nf0.format(co.co2)} kg de CO₂.` : `${eur.format(co.total)} a ${nf1.format(PLAN.P.costeKm)} €/km.`;
    return `<div class="trip"><h3><span>Viaje ${v.num}</span><span class="st small"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</span></h3>
    <div class="meta">Sale ${esc(cuando(v.sim.inicioH))}, vuelve ${esc(cuando(v.sim.finH))}${Math.abs(dif) > 1 / 60 ? ` (${dif > 0 ? esc(horas(dif)) + ' más tarde' : esc(horas(-dif)) + ' antes'} que en el plan)` : ''}. ${carga}, ${nf0.format(v.sim.km)} km${v.sim.kmDesvio ? ` (${nf0.format(v.sim.kmDesvio)} de desvío)` : ''}.${cm} ${esc(perdidas(v.sim))}</div>
    ${paradasConductor(v.sim)}${incs}
    <div class="meta">${costeTxt}</div>
    ${v.paradas.map(p => lineaParada(p, false)).join('')}</div>`;
  }).join('');
}
function fichaIncidencia(id) {
  const inc = PLAN.incidencias.find(x => x.id === id);
  if (!inc) return '';
  const f = faseInc(inc, simT);
  const efecto = { accidente: `Retención parada de hasta ${horas(inc.retraso)} mientras dura`, retencion: `El tráfico va ${nf1.format(inc.factor)} veces más lento en unos ${nf0.format(inc.radio * 2)} km`, obras: `El paso es un ${nf0.format((inc.factor - 1) * 100)} % más lento`, corte: `Desvío de ${nf0.format(inc.desvioKm)} km por otras carreteras` }[inc.tipo];
  const cuandoTxt = inc.tipo === 'obras' ? 'Durante todo el reparto' : `De ${cuando(inc.t0)} a ${cuando(inc.t1)}`;
  return `<span class="sign" style="font-size:20px;background:var(--crit)">${esc(TIPO_INC[inc.tipo])}</span>
  <div class="kick" style="margin-top:8px"><b style="color:var(--ink)">${esc(inc.texto)}</b>, ${esc(inc.lugar)}.</div>
  <div class="small">${esc(cuandoTxt)}. ${esc(efecto)}.</div>
  <div class="small st" style="margin-top:4px"><span class="ic ${f === 'activa' ? 'tarde' : 'pend'}"></span>${f === 'activa' ? 'Activa ahora' : f === 'futura' ? 'Todavía no ha empezado' : 'Ya terminó'}</div>
  <h3 style="margin-top:14px">Vehículos afectados</h3>
  ${inc.afectados.length ? inc.afectados.map(a => `<div class="stop"><span class="ic inc"></span><div><button class="lk" type="button" data-go="camion:${a.camion}">Vehículo ${a.camion}</button>, viaje ${a.viaje}</div><div class="t">+${esc(horas(a.h))}</div></div>`).join('') : '<p class="small muted">Ningún camión pasa por aquí mientras dura.</p>'}
  <p class="small muted" style="margin-top:8px">${inc.manual ? 'La has puesto tú en el mapa.' : 'Imprevista: el plan no la conocía, por eso los camiones salen a su hora y se la encuentran en ruta.'}</p>
  <div class="acts">${inc.tipo !== 'obras' ? `<button class="btn" type="button" data-act="ir" data-h="${Math.max(0, inc.t0).toFixed(2)}">Ir al momento</button>` : ''}<button class="btn" type="button" data-act="centrar">Ver en el mapa</button>${inc.manual ? '<button class="btn" type="button" data-act="quitar">Quitar el corte</button>' : ''}</div>`;
}
function fichaProvincia(n) {
  const o = PROV.get(n), s = o.stats;
  if (!s.ents.length) return `<span class="sign" style="font-size:20px">${esc(n)}</span><p class="kick" style="margin-top:10px">Esta provincia no tiene pedidos en el escenario actual. Activa la capa de centros de clientes (botón de capas) para ver dónde tienen almacén los clientes.</p><div class="acts"><button class="btn" type="button" data-act="centrar">Acercar</button></div>`;
  const prim = Math.min(...s.ents.map(e => e.llegadaH)), ult = Math.max(...s.ents.map(e => e.llegadaH));
  const tarde = s.ents.filter(e => !e.aTiempo).length, mm = Math.min(...s.ents.map(e => e.margenH));
  const ents = s.ents.slice().sort((a, b) => a.llegadaH - b.llegadaH);
  return `<span class="sign" style="font-size:20px">${esc(n)}</span>
  <div class="kick" style="margin-top:8px">${plural(s.ds.length, 'punto de entrega', 'puntos de entrega')}, ${plural(s.camiones.length, 'camión', 'camiones')} la atienden</div>
  <div class="stats"><div><b>${s.ents.length}</b><span>pedidos</span></div><div><b>${nf0.format(s.u)}</b><span>unidades</span></div><div><b>${eur.format(s.imp)}</b><span>importe</span></div></div>
  <div class="small">Primera entrega ${esc(cuando(prim))}, última ${esc(cuando(ult))}.</div>
  <div class="small st" style="margin-top:4px"><span class="ic ${tarde ? 'tarde' : mm < 6 ? 'justo' : 'ok'}"></span>${tarde ? `${tarde} fuera de plazo` : `Todo en plazo, margen mínimo ${esc(horas(mm))}`}</div>
  <div class="acts">${s.camiones.map(c => `<button class="chip" type="button" data-go="camion:${c}">${cod(c)}</button>`).join('')}</div>
  <h3 style="margin-top:14px">Entregas</h3>${ents.map(e => lineaParada(e, true)).join('')}
  <div class="acts"><button class="btn" type="button" data-act="centrar">Encuadrar provincia</button></div>`;
}
function fichaDestino(id) {
  const d = destList[destIdx.get(id)];
  const i = d.info || {};
  return `<span class="sign" style="font-size:20px">${esc(d.nodo.ciudad)}</span>
  <div class="kick" style="margin-top:8px">${esc(i.dir || '')}${i.cp ? `, ${esc(i.cp)}` : ''}, <button class="lk" type="button" data-go="prov:${esc(d.nodo.prov || '')}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">${esc(d.nodo.prov || '')}</button></div>
  <div class="stats"><div><b>${d.entregas.length}</b><span>${d.entregas.length === 1 ? 'pedido' : 'pedidos'}</span></div><div><b>${nf0.format(d.u)}</b><span>unidades</span></div><div><b>${eur.format(d.imp)}</b><span>importe</span></div></div>
  <div class="small st" id="fDestEst"></div>
  <div class="small" style="margin-top:4px">${PLAN.P.horarios === 'reales' ? 'Recibe mercancía: ' + esc(M.horarioDe(d.dest).nombre.toLowerCase()) + '.' : 'Recibe a cualquier hora.'}</div>
  ${d.entregas.map(e => `<div class="trip"><h3><span>Pedido ${esc(e.nodo.id)}</span><span class="st small"><span class="ic ${e.aTiempo ? (e.margenH < 6 ? 'justo' : 'ok') : 'tarde'}"></span>${e.aTiempo ? 'En plazo' : 'Fuera de plazo'}</span></h3>
    <div class="meta">${esc(DATA.clientes?.[e.nodo.cli] || `Cliente ${e.nodo.cli}`)}, ${nf0.format(e.nodo.u)} uds en ${plural(e.nodo.pales, 'palé', 'palés')} (${nf1.format(e.nodo.m3)} m³, ${nf0.format(e.nodo.kg)} kg), ${eur.format(e.nodo.imp || 0)}</div>
    <div class="stop" style="border-top:0"><span></span><div>Llega en el <button class="lk" type="button" data-go="camion:${e.camion}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">vehículo ${e.camion}</button>, viaje ${e.viaje}${e.retrasoH > 1 / 60 ? `<div class="muted">El plan decía ${esc(cuando(e.llegadaPlanH))}: ${esc(horas(e.retrasoH))} de retraso por incidencias</div>` : ''}</div><div class="t">${esc(cuando(e.llegadaH))}</div></div>
    <div class="stop"><span></span><div>Fecha límite de entrega<div class="muted">caduca ${esc(cuando(e.nodo.caducaH))}</div></div><div class="t">${esc(cuando(e.nodo.limiteH))}<div class="muted">${e.aTiempo ? 'margen ' + esc(horas(e.margenH)) : 'tarde ' + esc(horas(-e.margenH))}</div></div></div>
    <div class="acts"><button class="btn" type="button" data-act="ir" data-h="${(e.llegadaH - 0.3).toFixed(2)}">Ver la llegada</button></div></div>`).join('')}`;
}
function actualizarFicha() {
  if (!sel || !PLAN) return;
  if (sel.tipo === 'camion') {
    const o = camVis.find(o => o.c.id === sel.id); if (!o?.st) return;
    const e = $('#fEstado'), p = $('#fProg');
    if (e) e.textContent = o.st.texto;
    if (p) p.style.width = (o.st.enBase ? (o.st.sig ? 0 : 100) : o.st.prog * 100).toFixed(1) + '%';
  } else if (sel.tipo === 'dest') {
    const d = destList[destIdx.get(sel.id)], e = $('#fDestEst'); if (!d || !e) return;
    const txt = { pend: 'Pendiente de entrega', ok: 'Entregado', tarde: 'Fuera de plazo' }[d.estado];
    e.innerHTML = `<span class="ic ${d.estado}"></span>${txt}`;
  }
}

/* ---------- Pestañas del panel ---------- */
document.querySelectorAll('.tabs [role=tab]').forEach(b => b.addEventListener('click', () => irPestana(b.id.slice(2))));
$('.tabs').addEventListener('keydown', e => {
  const tabs = [...document.querySelectorAll('.tabs [role=tab]')], i = tabs.findIndex(t => t.id === 't-' + tab);
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; irPestana(n.id.slice(2)); n.focus(); }
});
function irPestana(t) {
  tab = t;
  document.querySelectorAll('.tabs [role=tab]').forEach(b => { const on = b.id === 't-' + t; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  document.querySelectorAll('.tabp').forEach(p => { p.hidden = p.id !== 'p-' + t; });
  pintarPestana();
}
function pintarPestana() {
  if (!PLAN) return;
  if (tab === 'provincias') listaProvincias();
  else if (tab === 'entregas') listaEntregas();
  else if (tab === 'camiones') listaCamiones();
}
function enlazarLista(ul) {
  ul.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => { const [t, id] = b.dataset.k.split(':'); seleccionar({ tipo: t, id: t === 'prov' || t === 'inc' ? id : +id }, true); });
  resaltarListas();
}
function resaltarListas() { document.querySelectorAll('.list button[data-k]').forEach(b => b.classList.toggle('on', !!sel && b.dataset.k === `${sel.tipo}:${sel.id}`)); }
function listaProvincias() {
  const ps = [...PROV.values()].filter(o => o.stats.ents.length).sort((a, b) => b.stats.u - a.stats.u);
  const sin = PROV.size - ps.length;
  $('#provSub').textContent = `${ps.length} provincias con pedidos, ordenadas por unidades. ${sin} sin pedidos; también puedes pulsarlas en el mapa.`;
  $('#lProv').innerHTML = ps.map(o => {
    const s = o.stats, est = s.ents.some(e => !e.aTiempo) ? 'tarde' : Math.min(...s.ents.map(e => e.margenH)) < 6 ? 'justo' : 'ok';
    const hechas = s.ents.filter(e => e.llegadaH <= simT).length;
    return `<li><button type="button" data-k="prov:${esc(o.n)}"><span class="ic ${est}"></span><span class="n">${esc(o.n)}</span><span class="r">${nf0.format(s.u)} uds</span>
      <span class="sub">${plural(s.ents.length, 'pedido', 'pedidos')}, ${hechas} ${hechas === 1 ? 'entregado' : 'entregados'}, ${plural(s.camiones.length, 'camión', 'camiones')}</span>
      <span class="bar"><i style="width:${(s.u / maxUProv * 100).toFixed(1)}%"></i></span></button></li>`;
  }).join('');
  enlazarLista($('#lProv'));
}
function listaEntregas() {
  const q = $('#qDest').value.trim().toLowerCase(), f = document.querySelector('input[name=fe]:checked').value;
  const ds = destList.filter(d => (f === 'todas' || d.estado === f) && (!q || `${d.nodo.ciudad} ${d.nodo.prov} ${d.entregas.map(e => e.nodo.id).join(' ')}`.toLowerCase().includes(q)))
    .sort((a, b) => Math.min(...a.entregas.map(e => e.llegadaH)) - Math.min(...b.entregas.map(e => e.llegadaH)));
  $('#destSub').textContent = `${plural(ds.length, 'punto de entrega', 'puntos de entrega')} de ${destList.length}, por hora de llegada.`;
  $('#lDest').innerHTML = ds.length ? ds.map(d => `<li><button type="button" data-k="dest:${d.dest}"><span class="ic ${d.estado}"></span><span class="n">${esc(d.nodo.ciudad)}</span><span class="r">${esc(cuando(Math.max(...d.entregas.map(e => e.llegadaH))))}</span>
    <span class="sub">${esc(d.nodo.prov || '')}, pedido ${d.entregas.map(e => esc(e.nodo.id)).join(' y ')}, ${nf0.format(d.u)} uds, camión ${[...new Set(d.entregas.map(e => e.camion))].join(', ')}</span></button></li>`).join('')
    : `<li class="muted small" style="padding:12px 4px">No hay puntos de entrega con ese filtro en este momento. Prueba con "Todas" o mueve la línea de tiempo.</li>`;
  enlazarLista($('#lDest'));
}
function listaCamiones() {
  const ruta = camVis.filter(o => o.st && !o.st.enBase).length;
  $('#camSub').textContent = `${ruta} de ${camVis.length} vehículos en ruta ahora mismo.`;
  $('#lCam').innerHTML = camVis.map(o => {
    const st = o.st || estadoCamion(o.c, simT);
    const v = st.v || st.sig || o.c.viajes[o.c.viajes.length - 1];
    const ciud = [...new Set(v.paradas.map(p => p.nodo.prov))].slice(0, 3).join(', ');
    return `<li><button type="button" data-k="camion:${o.c.id}"><span class="ic ${v.estado}"></span><span class="n">${esc(o.c.veh.corto)} ${o.c.id}</span><span class="r">${plural(o.c.viajes.length, 'viaje', 'viajes')}</span>
      <span class="sub">${esc(st.texto)}. Ruta: ${esc(ciud)}</span><span class="bar"><i style="width:${(st.enBase ? (st.sig ? 0 : 100) : st.prog * 100).toFixed(1)}%"></i></span></button></li>`;
  }).join('');
  enlazarLista($('#lCam'));
}
function refrescarListas() {
  if (tab === 'camiones') {
    $('#camSub').textContent = `${camVis.filter(o => o.st && !o.st.enBase).length} de ${camVis.length} vehículos en ruta ahora mismo.`;
    for (const o of camVis) {
      const b = document.querySelector(`#lCam button[data-k="camion:${o.c.id}"]`); if (!b || !o.st) continue;
      const v = o.st.v || o.st.sig || o.c.viajes[o.c.viajes.length - 1];
      b.querySelector('.sub').textContent = `${o.st.texto}. Ruta: ${[...new Set(v.paradas.map(p => p.nodo.prov))].slice(0, 3).join(', ')}`;
      b.querySelector('.bar i').style.width = (o.st.enBase ? (o.st.sig ? 0 : 100) : o.st.prog * 100).toFixed(1) + '%';
    }
  } else if (tab === 'entregas') {
    for (const d of destList) { const b = document.querySelector(`#lDest button[data-k="dest:${d.dest}"] .ic`); if (b) b.className = 'ic ' + d.estado; }
  }
}
$('#qDest').addEventListener('input', listaEntregas);
document.querySelectorAll('input[name=fe]').forEach(r => r.addEventListener('change', listaEntregas));
$('#bHideDock').onclick = e => { const d = $('#dock'), cerrar = !d.classList.contains('cerrado'); d.classList.toggle('cerrado', cerrar); e.currentTarget.setAttribute('aria-pressed', String(!cerrar)); ajustarPadding(); };

/* ---------- Resumen, comparativa, tabla y notas ---------- */
/** "22 tráileres y 1 rígido" a partir del recuento por tipo. */
function textoFlota(k) {
  const partes = Object.entries(k.flotaTipos).sort((a, b) => b[1] - a[1]).map(([id, n]) => `${n} ${nombreVeh(VEH[id] || { id, corto: 'Camión' }, n)}`);
  return partes.length > 1 ? partes.slice(0, -1).join(', ') + ' y ' + partes[partes.length - 1] : partes[0];
}
function pintarResumen() {
  const k = PLAN.kpi, d = CMP.directo?.kpi;   // un vehículo por pedido: el punto de partida
  const tarde = k.pedidos - k.aTiempo, tardePlan = k.pedidos - k.aTiempoPlan, porIncid = k.aTiempoPlan - k.aTiempo;
  const realista = P.flota === 'tipos', flotaTxt = textoFlota(k);
  const f0 = new Date(Math.min(...DATA.pedidos.map(p => +new Date(p.fecha.replace(' ', 'T')))));
  $('#meta').innerHTML = `Pedidos recibidos el <b>${esc(new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }).format(f0))}</b><br>Primeros vehículos listos el <b>${esc(cuando(0))}</b>`;
  const quien = realista ? flotaTxt + (k.flota === 1 ? ' basta' : ' bastan') : `${k.flota} camiones propios bastan`;
  $('#titulo').textContent = tardePlan === 0
    ? (porIncid > 0 ? `${quien} sobre el papel; con las incidencias, ${porIncid} ${porIncid === 1 ? 'pedido llega' : 'pedidos llegan'} tarde` : `${quien} para servir los ${k.pedidos} pedidos a tiempo`)
    : tardePlan === k.pedidos ? `Ninguno de los ${k.pedidos} pedidos llega antes de su fecha límite`
    : `${k.flota} vehículos, pero ${tarde} de ${k.pedidos} pedidos llegan fuera de plazo`;
  $('#subtitulo').textContent = `${k.viajes} viajes de ida y vuelta desde Mataró, ${nf0.format(k.km)} km y ${eur.format(k.coste)}. ` + (!d ? '' : `Si cada pedido fuera en su propio vehículo, como hoy, harían falta ${d.flota} y ${nf0.format(d.km)} km.`);
  const perd = k.horasTrafico + k.horasMeteo + k.horasIncid;
  $('#kpis').innerHTML = `
    <div class="kpi big"><div class="v">${k.flota}</div><div><div class="k">${realista ? 'vehículos frigoríficos' : 'camiones en la flota'}</div><div class="d" style="color:var(--ink)">${realista ? esc(flotaTxt) : ''}</div>${d && d.flota - k.flota > 0 ? `<div class="d">${d.flota - k.flota} menos que uno por pedido</div>` : ''}</div></div>
    <div class="kpi"><div class="v">${nf0.format(k.km)}</div><div class="k">km recorridos</div>${k.kmDesvio >= 1 ? `<div class="d" style="color:var(--crit-ink)">${nf0.format(k.kmDesvio)} km de desvíos</div>` : d && 1 - k.km / d.km > 0.005 ? `<div class="d">${nf0.format((1 - k.km / d.km) * 100)} % menos km</div>` : ''}</div>
    <div class="kpi"><div class="v">${eur.format(k.coste)}</div><div class="k">coste del reparto</div><div class="d" style="color:var(--muted)">${eur.format(k.costePedido)} por pedido</div></div>
    <div class="kpi"><div class="v" style="color:${tarde ? 'var(--crit-ink)' : 'var(--good-ink)'}">${k.aTiempo}/${k.pedidos}</div><div class="k">pedidos en plazo</div>${porIncid > 0 ? `<div class="d" style="color:var(--crit-ink)">${porIncid} tarde por incidencias</div>` : ''}</div>
    <div class="kpi"><div class="v">${nf0.format(k.ocupacion * 100)} %</div><div class="k">carga media por viaje</div></div>
    <div class="kpi"><div class="v">${esc(horas(perd))}</div><div class="k">perdidas en atascos, mal tiempo e incidencias</div></div>
    <div class="kpi"><div class="v">${nf1.format(k.co2 / 1000)} t</div><div class="k">de CO₂</div><div class="d" style="color:var(--muted)">${nf0.format(k.litros)} L de gasóleo</div></div>`;
  const algs = ['ahorros', 'ia', 'ortools'].filter(a => CMP[a] !== null && (!M.ALGORITMOS[a].necesita || DATA[M.ALGORITMOS[a].necesita]));
  const listo = algs.every(a => CMP[a]);
  if (listo) algs.splice(0, algs.length, ...algs.filter(a => CMP[a].kpi));
  if (listo && algs.length) {
    const maxF = Math.max(...algs.map(a => CMP[a].kpi.flota)), maxK = Math.max(...algs.map(a => CMP[a].kpi.km));
    $('#mini').innerHTML = `<div class="small muted" style="margin-bottom:4px">Vehículos necesarios según el algoritmo</div>` + algs.map(a => `<div class="r ${a === P.algoritmo ? 'on' : ''}"><span>${M.ALGORITMOS[a].nombre}</span><span class="b" style="width:${(CMP[a].kpi.flota / maxF * 100).toFixed(0)}%"></span><span class="num">${CMP[a].kpi.flota}</span></div>`).join('');
    const best = algs.reduce((a, b) => CMP[a].kpi.coste <= CMP[b].kpi.coste ? a : b);
    $('#cmpTit').textContent = `${M.ALGORITMOS[best].nombre} es el más barato`;
    $('#cmp').innerHTML = `<div class="r h"><div>Algoritmo</div><div>Vehículos</div><div>Km recorridos</div><div class="num">Coste</div><div class="num">En plazo</div><div class="num">Cálculo</div><div></div></div>` +
      algs.map(a => { const q = CMP[a].kpi; return `<div class="r ${a === P.algoritmo ? 'on' : ''}">
        <div class="nm" data-l="">${M.ALGORITMOS[a].nombre}</div>
        <div class="bar" data-l="Vehículos"><i style="width:${(q.flota / maxF * 70).toFixed(1)}%"></i>${q.flota}</div>
        <div class="bar" data-l="Km"><i style="width:${(q.km / maxK * 60).toFixed(1)}%"></i>${nf0.format(q.km)}</div>
        <div class="num" data-l="Coste">${eur.format(q.coste)}</div>
        <div class="num" data-l="En plazo">${q.aTiempo}/${q.pedidos}</div>
        <div class="num" data-l="Cálculo" title="${a === 'ortools' ? 'OR-Tools se resuelve antes en Python (ia/resolver_ortools.py); aquí solo se comprueban sus rutas' : 'Tiempo de cálculo en este navegador'}">${a === 'ortools' && segORT(CMP[a]) != null ? `${nf0.format(segORT(CMP[a]))} s*` : `${nf0.format(Math.max(1, q.ms))} ms`}</div>
        <div data-l=""><button class="btn" type="button" data-alg="${a}" ${a === P.algoritmo ? 'disabled' : ''}>${a === P.algoritmo ? 'En el mapa' : 'Ver en el mapa'}</button></div></div>`; }).join('');
    $('#cmp').querySelectorAll('button[data-alg]').forEach(b => b.onclick = () => { cambiarAlgoritmo(b.dataset.alg); sincronizarForm(); stage.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' }); });
  } else {
    $('#mini').innerHTML = '<div class="small muted">Comparando con los otros algoritmos…</div>';
  }
  pintarDesglose(); pintarIncidencias();
  $('#ganttTit').textContent = `El último vehículo vuelve a Mataró el ${cuando(k.finH)}`;
  $('#tViajes tbody').innerHTML = PLAN.viajes.map(v => {
    const ciudades = [...new Set(v.paradas.map(p => p.nodo.ciudad + (p.nodo.prov ? ` (${p.nodo.prov})` : '')))];
    const cg = v.sim.carga;
    return `<tr data-c="${v.camion}" tabindex="0"><td>${v.num}</td><td style="white-space:nowrap">${cod(v.camion)} ${esc(v.veh.corto)}</td><td>${esc(ciudades.slice(0, 4).join(', '))}${ciudades.length > 4 ? ` y ${ciudades.length - 4} más` : ''}</td>
    <td class="n">${v.ruta.length}</td><td class="n">${nf0.format(cg.pales)}</td><td class="n">${nf0.format(cg.kg)} kg</td><td class="n">${nf0.format(v.ocupacion * 100)} %</td>
    <td class="n">${nf0.format(v.sim.km)}</td><td class="n">${eur.format(v.coste.total)}</td>
    <td style="white-space:nowrap">${esc(cuando(v.sim.inicioH))}</td><td style="white-space:nowrap">${esc(cuando(v.sim.finH))}</td>
    <td class="n">${PLAN.esc.nodos[v.ruta[0]].imposible ? '—' : esc(horas(v.margenMin))}</td><td><span class="st"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</span></td></tr>`;
  }).join('');
  $('#tViajes tbody').querySelectorAll('tr').forEach(tr => {
    const go = () => { seleccionar({ tipo: 'camion', id: +tr.dataset.c }, true); stage.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); };
    tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); };
  });
  pintarTicks(); pintarNotas();
}
/** Desglose del coste del reparto. */
function pintarDesglose() {
  const k = PLAN.kpi, D = k.desglose, el = $('#desglose');
  if (P.costes === 'km') {
    el.innerHTML = `<h3>Coste: ${eur.format(k.coste)}</h3><div class="small muted">${nf0.format(k.km)} km a ${nf1.format(P.costeKm)} €/km constantes, como dice el enunciado. Cambia a costes reales en Ajustes para ver el desglose.</div>`;
    return;
  }
  const filas = [['Gasóleo', D.gasoleo], ['Equipo de frío', D.frio], ['Conductores', D.conductor], ['Dietas', D.dietas], ['Mantenimiento y neumáticos', D.mantenimiento], ['Peajes', D.peajes], [`Vehículos (${plural(k.dias, 'día', 'días')})`, D.vehiculos]].filter(f => f[1] > 0.5);
  const max = Math.max(...filas.map(f => f[1]));
  const pr = DATOS_VIVOS.precios || DATA.precios;
  el.innerHTML = `<h3>Coste del reparto: ${eur.format(k.coste)}</h3>` + filas.map(([n, x]) => `<div class="r"><span>${esc(n)}</span><span class="b" style="width:${(x / max * 100).toFixed(0)}%"></span><span class="num">${eur.format(x)}</span></div>`).join('') +
    `<div class="small muted" style="margin-top:6px">Gasóleo a ${nf3.format(P.precioGasoleo)} €/L sin IVA${pr && !P.precioManual ? `: la mediana de ${nf0.format(pr.gasolineras || 0)} gasolineras el ${esc(pr.fecha || '')} (${nf3.format(pr.nacional)} €/L con IVA)` : ''}. Conductor a ${nf0.format(P.sueldoHora)} €/h y ${nf0.format(P.dietaNoche)} € por noche fuera.</div>`;
}
/** Lista de incidencias en carretera, con los botones para cortar una carretera u otra tirada. */
function pintarIncidencias() {
  const el = $('#incidencias'), lista = PLAN.incidencias.slice().sort((a, b) => a.t0 - b.t0);
  const total = lista.reduce((s, inc) => s + inc.afectados.reduce((t, a) => t + a.h, 0), 0);
  el.innerHTML = `<div class="cab"><h3>Incidencias en carretera</h3></div>
    <div class="small muted">${lista.length ? `${plural(lista.length, 'incidencia', 'incidencias')} que el plan no conocía; cuestan ${esc(horas(total))} de retraso en total.` : 'Ninguna. Elige pocas o muchas en Ajustes, o corta tú una carretera.'}</div>
    <div class="acts"><button class="btn" type="button" id="bCortar">Cortar una carretera</button>${P.incidencias !== 'no' ? '<button class="btn" type="button" id="bTirada">Otras incidencias</button>' : ''}</div>
    <ul>${lista.map(inc => {
      const f = faseInc(inc, simT), ret = inc.afectados.reduce((t, a) => t + a.h, 0);
      return `<li class="${f === 'pasada' ? 'pasada' : ''}"><img src="${ICONOS_INC[inc.tipo].url}" width="16" height="16" alt="" style="margin-top:2px">
        <div><button class="lk" type="button" data-inc="${esc(inc.id)}">${esc(TIPO_INC[inc.tipo])}</button> ${esc(inc.lugar)}<div class="muted">${inc.tipo === 'obras' ? 'Todo el reparto' : esc(cuando(inc.t0))}. ${inc.afectados.length ? `${plural(inc.afectados.length, 'viaje afectado', 'viajes afectados')}, +${esc(horas(ret))}` : 'No afecta a nadie'}</div></div>
        <div>${inc.manual ? `<button class="x2" type="button" data-quitar="${esc(inc.id)}" aria-label="Quitar el corte">×</button>` : ''}</div></li>`;
    }).join('')}</ul>`;
  el.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => seleccionar({ tipo: 'inc', id: b.dataset.inc }, true));
  el.querySelectorAll('[data-quitar]').forEach(b => b.onclick = () => { cortes = cortes.filter(c => c.id !== b.dataset.quitar); if (sel?.id === b.dataset.quitar) seleccionar(null); recalcular(); });
  $('#bCortar').onclick = () => modoCortar(true);
  if ($('#bTirada')) $('#bTirada').onclick = () => { P.semilla = (P.semilla || 1) + 1; recalcular(); };
}
function pintarTicks() {
  const t0 = PLAN.esc.t0, h0 = t0.getHours() + t0.getMinutes() / 60, fin = PLAN.kpi.finH;
  let s = '';
  for (let t = (24 - h0) % 24; t < fin; t += 24) s += `<span style="left:${(t / fin * 100).toFixed(2)}%">${esc(fDia.format(fechaDe(t)))}</span>`;
  $('#ticks').innerHTML = s;
}
function pintarNotas() {
  const s = DATA.stats, n = DATA.pedidos.length, K = PLAN.kpi, Q = PLAN.P;
  const minc = Math.min(...DATA.pedidos.map(p => p.minc)), fab = Math.max(...DATA.pedidos.map(p => p.fab));
  const cadMin = Math.min(...DATA.pedidos.map(p => p.cad)), cadMax = Math.max(...DATA.pedidos.map(p => p.cad));
  const vehs = Q.vehiculos.filter(v => v.usar);
  const notaFlota = Q.flota === 'tipos'
    ? `<p>Hay ${vehs.length === 1 ? 'un tipo de vehículo activo' : vehs.length + ' tipos de vehículo activos'}: ${vehs.map(v => `${v.nombre.toLowerCase()} (${v.pales} palés o ${nf0.format(v.kg)} kg, ${nf1.format(v.consumo)} L/100 km en vacío)`).join('; ')}. El volumen de cada producto viene de Supabase (columna volumen_litros); el peso se estima por familia de producto. Cada pedido ocupa entre ${Math.min(...PLAN.esc.nodos.map(x => x.pales))} y ${Math.max(...PLAN.esc.nodos.map(x => x.pales))} palés (${nf1.format(Q.m3Pale)} m³ por palé) y pesa de ${nf1.format(Math.min(...PLAN.esc.nodos.map(x => x.kg)) / 1000)} a ${nf1.format(Math.max(...PLAN.esc.nodos.map(x => x.kg)) / 1000)} t, así que una furgoneta no puede llevar ninguno entero.</p>
       <p>Las rutas se construyen pensando en cada tamaño de vehículo; a cada ruta se le pone el más barato que la lleva a tiempo, y se queda la alternativa más barata en total (esta vez, la pensada para el ${esc(K.pensadaPara.toLowerCase())}).</p>`
    : `<p>Flota homogénea de ${nf0.format(Q.capacidad)} unidades por camión, como dice el enunciado.</p>`;
  $('#notasBody').innerHTML = `
  <div><h3>Los datos de entrada</h3>
  <p>La base de datos del grupo (Supabase) trae ${nf0.format(n)} pedidos con unas ${nf0.format(Math.round(s.nLineas / n))} líneas cada uno (${nf0.format(s.nLineas)} líneas en total), ${nf0.format(s.nProductos)} productos y ${nf0.format(s.nDestinos)} centros logísticos de ${nf0.format(s.nClientes)} clientes${s.m3 ? `. En total son ${nf0.format(s.m3)} m³ y ${nf0.format(s.kg / 1000)} t de mercancía` : ''}.</p>
  <p>Todos los destinos están en la España peninsular. Portugal y Andorra aparecen en el mapa porque entran en el ámbito de reparto, pero este escenario no tiene pedidos allí.</p></div>
  <div><h3>El problema de la caducidad</h3>
  <p>Con la fórmula del enunciado (fecha del pedido + fabricación + caducidad, el mínimo de todos los productos) los pedidos caducan entre ${cadMin} y ${cadMax} días después de pedirse. Pero cada pedido incluye algún producto que tarda ${fab} días en fabricarse, así que no está completo hasta el día ${fab + 1}: con la fórmula literal todos llegan caducados.</p>
  <p>Por eso el modelo por defecto supone fabricación sincronizada: la planta programa cada producto para que todo el pedido termine el mismo día, y la vida útil empieza a contar ahí. El producto más perecedero de cada pedido dura ${minc} días; exigimos que llegue con al menos un ${nf0.format(Q.vidaResidual * 100)} % de esa vida por delante (ajustable).</p></div>
  <div><h3>Cómo se calculan las rutas</h3>
  <p>Cada pedido va entero en un solo vehículo. El algoritmo de ahorros (Clarke-Wright) parte de un viaje por pedido y va uniendo los que más kilómetros ahorran al compartir vehículo, siempre que quepan y lleguen antes de su fecha límite. Después, 2-opt reordena las paradas de cada viaje y se prueban cambios de pedidos entre viajes.</p>
  <p>La IA propia es una red neuronal de atención (como la de los Transformers) entrenada por refuerzo con miles de repartos inventados sobre destinos reales: nadie le enseña rutas buenas, aprende sola porque cada reparto que hace se puntúa con sus km. Aquí construye las rutas destino a destino y cada paso se comprueba con este mismo simulador. Google OR-Tools es el programa profesional de Google para rutas; se resuelve antes en Python con las mismas reglas y aquí se comprueban sus viajes${K.reparados ? ` (con estos ajustes ${K.reparados} ${K.reparados === 1 ? 'viaje se ha tenido que partir' : 'viajes se han tenido que partir'})` : ''}.</p>
  ${notaFlota}
  <p>Por último se reparten los viajes entre vehículos del mismo tipo: uno que vuelve a Mataró puede cargar y hacer otro viaje si los pedidos siguen llegando a tiempo. ${Q.muelles ? `Hay ${Q.muelles} muelles de carga: si se juntan muchas salidas, los vehículos hacen cola${K.esperaMuelles > 0.01 ? ` (esta vez, ${esc(horas(K.esperaMuelles))} de espera en total)` : ''}.` : ''}</p></div>
  <div><h3>Carretera, tráfico y tiempo</h3>
  <p>${K.fuente === 'carretera' ? 'Distancias reales por carretera con perfil de camión, calculadas con OpenRouteService (los km de acceso desde la carretera hasta cada almacén incluidos).' : `Distancia por carretera estimada como línea recta × ${Q.factorCarretera.toFixed(2).replace('.', ',')}.`} ${K.tiempos !== 'media'
    ? `El tiempo de cada tramo es el que tarda un camión por esas carreteras según OpenRouteService, sin pasar nunca de ${nf0.format(Q.velMax)} km/h de media: la DGT limita los camiones a 90 km/h en autovía y 80 en carretera convencional. Sale una media real de ${nf0.format(K.velMedia)} km/h.`
    : `El tiempo sale de dividir los km entre una velocidad media de ${nf0.format(Q.velocidad)} km/h, como pide el enunciado.`}</p>
  <p>${Q.trafico === 'no' ? 'El tráfico está desactivado.' : `Hora punta en ${M.AREAS.length} áreas metropolitanas: en pleno pico, cruzar Madrid, Barcelona o Valencia cuesta un 85 % más de tiempo. Picos de 7:30 a 9:30 y de 17:30 a 19:30 en laborables; el viernes, desde las 14:00; domingos y festivos, retenciones de vuelta por la tarde. Calibrado con el TomTom Traffic Index 2025 (Valencia y Barcelona, 41 % de congestión media). Atascos: ${esc(horas(K.horasTrafico))}.`}</p>
  <p>${K.meteo ? `Tiempo: ${esc(K.meteo)}, hora a hora en cada provincia. La lluvia frena entre un 6 y un 25 %, la nieve entre un 35 y un 150 % (cadenas y restricciones a camiones), la niebla densa hasta un 50 % y las rachas fuertes hasta un 40 %. En este plan el tiempo cuesta ${esc(horas(K.horasMeteo))}.` : 'El tiempo meteorológico no se tiene en cuenta.'}</p></div>
  <div><h3>Conductores, clientes y costes</h3>
  <p>${Q.normativa === 'completa' ? `Reglamento CE 561/2006 completo: pausa de 45 min cada 4,5 h; 9 h de conducción al día, 10 h dos veces por semana; descanso diario de 11 h, reducido a 9 h hasta tres veces; jornada de 13 h (15 h si reduce el descanso) y 56 h a la semana. En este plan: ${K.pausas} pausas, ${K.descansos} descansos (${K.reducidos} reducidos), ${K.extendidos} días de 10 h y ${K.repostajes} repostajes.` : `Pausa de 45 min cada 4,5 h, como máximo ${nf1.format(Q.maxDia)} h de conducción al día y 11 h de descanso.`} El tiempo en atasco cuenta como conducción. Los vehículos salen a las ${Q.horaSalida}:00 del día en que el pedido está listo.</p>
  <p>${Q.horarios === 'reales' ? `Horarios de recepción: la base de datos no los trae, así que se asigna uno a cada centro (45 % abiertos 24 h; el resto de lunes a sábado, todo el día o solo por la mañana). Si el vehículo llega con el cliente cerrado, espera; una espera larga le sirve al conductor de descanso. Esta vez hay ${K.esperasCliente} esperas.` : 'Todos los clientes reciben a cualquier hora.'}</p>
  <p>${Q.costes === 'km' ? `Coste constante de ${nf1.format(Q.costeKm)} €/km, como pide el enunciado.` : `Costes reales: gasóleo según la carga (${nf3.format(Q.precioGasoleo)} €/L sin IVA, precio del Ministerio), equipo de frío mientras hay mercancía, conductor a ${nf1.format(Q.sueldoHora)} €/h, ${nf0.format(Q.dietaNoche)} € por noche fuera, mantenimiento por km y el coste fijo de cada vehículo por día (amortización, seguro e impuestos). CO₂: 2,68 kg por litro de gasóleo.`}</p>
  <p>${PLAN.incidencias.length ? `Incidencias: ${PLAN.incidencias.length} que el plan no conocía. Los vehículos salen a su hora y se las encuentran: ${K.aTiempoPlan - K.aTiempo > 0 ? `${K.aTiempoPlan - K.aTiempo} pedidos pasan a llegar tarde` : 'todos los pedidos siguen llegando a tiempo'}.` : 'Sin incidencias imprevistas.'}</p></div>`;
}

/* ---------- Planificación (Gantt) ---------- */
const gsvg = $('#gsvg');
let gx = null;
function dibujarGantt() {
  if (!PLAN) return;
  const W = gsvg.clientWidth || 800, rowH = 18, top = 26, padL = 46, padR = 14;
  const cams = PLAN.camiones, Hh = top + cams.length * rowH + 8;
  gsvg.setAttribute('height', Hh); gsvg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
  const tMin = Math.min(0, ...PLAN.viajes.map(v => v.cargaMuelle ? v.cargaMuelle.ini : 0));
  const tMax = Math.max(6, Math.ceil(PLAN.kpi.finH / 6) * 6);
  gx = t => padL + (t - tMin) / (tMax - tMin) * (W - padL - padR);
  const t0 = PLAN.esc.t0, h0 = t0.getHours() + t0.getMinutes() / 60;
  const col = { ok: cssColor('--good'), justo: cssColor('--warn'), tarde: cssColor('--crit') }, ink = cssColor('--ink'), muted = cssColor('--muted');
  let s = `<defs><pattern id="rayas" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="4" fill="${muted}"/></pattern></defs>`;
  for (let t = Math.ceil(tMin / 6) * 6; t <= tMax; t += 6) { const hora = ((h0 + t) % 24 + 24) % 24, x = gx(t).toFixed(1); s += `<line x1="${x}" x2="${x}" y1="${top - 6}" y2="${Hh}" stroke="currentColor" stroke-opacity="${hora === 0 ? .35 : .1}"/>`; }
  for (let t = (24 - h0) % 24; t <= tMax; t += 24) s += `<text x="${gx(t) + 4}" y="14">${esc(W < 520 ? fDia.format(fechaDe(t)).split(' ').slice(0, 2).join(' ') : fDia.format(fechaDe(t)))}</text>`;
  if ((24 - h0) % 24 > 3) s += `<text x="${gx(0) + 4}" y="14">${esc(fHora.format(t0))}</text>`;
  const rel = seleccionRelacionada();
  cams.forEach((c, r) => {
    const y = top + r * rowH;
    if (rel?.cam.has(c.id)) s += `<rect class="sel" x="0" y="${y}" width="${W}" height="${rowH}"/>`;
    s += `<text class="rowlbl" x="6" y="${y + 13}">${cod(c.id)}</text>`;
    for (const v of c.viajes) {
      const cm = v.cargaMuelle;
      if (cm && cm.fin > cm.ini) s += `<rect x="${gx(cm.ini).toFixed(1)}" y="${y + 6}" width="${Math.max(0.6, gx(cm.fin) - gx(cm.ini)).toFixed(1)}" height="${rowH - 12}" fill="${ink}" fill-opacity=".45" rx="1"/>`;
      for (const tr of v.sim.tramos) {
        const x1 = gx(tr.t0), w = Math.max(0.6, gx(tr.t1) - x1);
        let fill = col[v.estado], op = 1;
        if (tr.tipo === 'descarga' || tr.tipo === 'repostaje') fill = ink;
        else if (tr.tipo === 'pausa' || tr.tipo === 'descanso') op = .32;
        else if (tr.tipo === 'espera') fill = 'url(#rayas)';
        else if (tr.tipo === 'atasco' || tr.tipo === 'desvio') fill = col.tarde;
        s += `<rect x="${x1.toFixed(1)}" y="${y + 4}" width="${w.toFixed(1)}" height="${rowH - 8}" fill="${fill}" fill-opacity="${op}" rx="1"/>`;
        // Rato en atasco, con mal tiempo o con una incidencia: raya roja debajo de la barra
        if (tr.tipo === 'conduce' && tr.m >= 1.2) s += `<rect x="${x1.toFixed(1)}" y="${y + rowH - 4}" width="${Math.max(1.5, w).toFixed(1)}" height="2.5" fill="${col.tarde}"/>`;
      }
      s += `<rect class="hit" data-v="${v.num}" data-c="${c.id}" x="${gx(v.sim.inicioH).toFixed(1)}" y="${y}" width="${(gx(v.sim.finH) - gx(v.sim.inicioH)).toFixed(1)}" height="${rowH}"/>`;
    }
  });
  s += `<line id="gcur" x1="0" x2="0" y1="${top - 8}" y2="${Hh}" stroke="${cssColor('--sign')}" stroke-width="2"/>`;
  gsvg.innerHTML = s; moverCursor();
}
function moverCursor() { const l = $('#gcur'); if (l && gx) { const x = gx(simT).toFixed(1); l.setAttribute('x1', x); l.setAttribute('x2', x); } }
const roGantt = new ResizeObserver(() => dibujarGantt()); roGantt.observe($('#gantt'));
gsvg.addEventListener('click', e => { const h = e.target.closest('.hit'); if (h) { seleccionar({ tipo: 'camion', id: +h.dataset.c }, true); stage.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' }); } });
const gtip = document.createElement('div'); gtip.style.cssText = 'position:fixed;z-index:9;pointer-events:none;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:7px 10px;font-size:14px;box-shadow:var(--shadow);max-width:280px;display:none'; document.body.appendChild(gtip);
gsvg.addEventListener('pointermove', e => {
  const h = e.target.closest('.hit');
  if (!h) { gtip.style.display = 'none'; return; }
  const v = PLAN.viajes.find(v => v.num === +h.dataset.v);
  gtip.innerHTML = `<b class="cond">Viaje ${v.num}, ${esc(v.veh.corto.toLowerCase())} ${v.camion}</b><div>${esc([...new Set(v.paradas.map(p => p.nodo.prov))].join(', '))}</div><div class="muted">${v.ruta.length} pedidos, ${nf0.format(v.sim.km)} km. Sale ${esc(cuando(v.sim.inicioH))}, vuelve ${esc(cuando(v.sim.finH))}. ${esc(perdidas(v.sim))}</div>${paradasConductor(v.sim)}<div class="st"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</div>`;
  gtip.style.display = 'block';
  gtip.style.left = Math.min(e.clientX + 14, innerWidth - gtip.offsetWidth - 8) + 'px'; gtip.style.top = (e.clientY + 14) + 'px';
});
gsvg.addEventListener('pointerleave', () => { gtip.style.display = 'none'; });

/* ---------- Ajustes ---------- */
const hayTiempoReal = () => !!DATA?.distancias?.horas && P.distancias !== 'recta';
const tipos = () => P.flota === 'tipos', reales = () => P.costes !== 'km';
const AJUSTES = [
  { g: 'Flota', help: 'Un pedido va entero en un solo vehículo, como dice el enunciado.' },
  { k: 'flota', tipo: 'select', l: 'Tipo de flota', op: [['tipos', 'Por tipos de vehículo: palés, peso y volumen'], ['homogenea', 'Todos iguales, capacidad en unidades (enunciado)']] },
  { k: 'vehiculos', tipo: 'vehiculos', ver: tipos },
  { k: 'capacidad', l: 'Capacidad del camión', mi: 10000, ma: 60000, st: 1000, fmt: v => `${nf0.format(v)} uds`, help: 'Un pedido nunca se parte: tiene que caber entero.', ver: () => !tipos() },
  { k: 'm3Pale', l: 'Mercancía por palé', mi: 1, ma: 2, st: 0.05, fmt: v => `${nf1.format(v)} m³`, help: 'Palé europeo de 1,2 × 0,8 m cargado hasta 1,8 m de alto. El volumen de cada producto viene de Supabase.', ver: tipos },
  { g: 'Carretera y tiempo' },
  { k: 'tiempos', tipo: 'select', l: 'Tiempo de viaje', op: [['carretera', 'Real del camión en cada carretera'], ['media', 'Velocidad media fija (enunciado)']], help: 'El real tiene en cuenta si es autovía, nacional o travesía.', off: () => !hayTiempoReal() },
  { k: 'velMax', l: 'Velocidad máxima del camión', mi: 60, ma: 90, st: 1, fmt: v => `${v} km/h`, help: 'La DGT limita los camiones a 90 km/h en autovía y a 80 en carretera convencional.', ver: () => hayTiempoReal() && P.tiempos === 'carretera' },
  { k: 'velocidad', l: 'Velocidad media', mi: 50, ma: 90, st: 1, fmt: v => `${v} km/h`, help: 'Todos los tramos a la misma velocidad, como dice el enunciado.', ver: () => !(hayTiempoReal() && P.tiempos === 'carretera') },
  { k: 'trafico', tipo: 'select', l: 'Tráfico en hora punta', op: [['normal', 'Normal'], ['intenso', 'Intenso'], ['no', 'Sin tráfico']], help: 'Cruzar Madrid, Barcelona, Valencia y otras 19 ciudades cuesta más en hora punta.' },
  { k: 'meteo', tipo: 'select', l: 'Tiempo meteorológico', op: [['prevision', 'Previsión real para esos días'], ['no', 'Sin tener en cuenta el tiempo']], help: () => textoMeteo(), botones: [['Actualizar previsión', () => actualizarMeteo()]] },
  { k: 'incidencias', tipo: 'select', l: 'Incidencias imprevistas', op: [['pocas', 'Pocas (6)'], ['muchas', 'Muchas (16)'], ['no', 'Ninguna']], help: 'Accidentes, retenciones, obras y cortes de carretera que el plan no conocía.', botones: [['Otras incidencias', () => { P.semilla = (P.semilla || 1) + 1; recalcular(); }], ['Cortar una carretera', () => modoCortar(true)]] },
  { g: 'Conductores' },
  { k: 'normativa', tipo: 'select', l: 'Normativa de conducción', op: [['completa', 'Reglamento europeo completo (CE 561/2006)'], ['basica', 'Básica: 4,5 h + 45 min y 9 h al día']],
    help: () => P.normativa === 'completa' ? 'Pausa de 45 min cada 4,5 h; 9 h de conducción al día (10 h dos veces por semana); descanso de 11 h (9 h tres veces); jornada de 13 o 15 h; 56 h a la semana. El tiempo en atasco cuenta como conducción y una espera larga en el cliente sirve de descanso.' : 'Pausa de 45 min cada 4,5 h, como mucho las horas de abajo al día y 11 h de descanso.' },
  { k: 'maxDia', l: 'Conducción máxima al día', mi: 6, ma: 10, st: 0.5, fmt: v => `${nf1.format(v)} h`, ver: () => P.normativa === 'basica' },
  { g: 'Almacén y clientes' },
  { k: 'muelles', l: 'Muelles de carga en Mataró', mi: 0, ma: 12, st: 1, fmt: v => (v ? String(v) : 'sin límite'), help: 'Con pocos, los vehículos hacen cola para cargar y salen más tarde. Se puede cargar desde 6 h antes de la salida.' },
  { k: 'horarios', tipo: 'select', l: 'Horario de los clientes', op: [['reales', 'Cada cliente recibe en su horario'], ['abiertos', 'Todos reciben a cualquier hora']], help: 'La base de datos no trae horarios: el 45 % de los centros abre 24 h y el resto de lunes a sábado, todo el día o solo por la mañana. Si llega con el cliente cerrado, el conductor espera.' },
  { k: 'minPale', l: 'Descarga', mi: 1, ma: 8, st: 0.5, fmt: v => `${nf1.format(v)} min por palé`, help: 'Más 20 min por parada: atraque, papeles y control de temperatura. Cargar en Mataró cuesta 2 min por palé.', ver: tipos },
  { k: 'descarga', l: 'Descarga en cada parada', mi: 0.25, ma: 3, st: 0.25, fmt: v => horas(v), ver: () => !tipos() },
  { k: 'carga', l: 'Carga entre viajes en Mataró', mi: 0.5, ma: 4, st: 0.5, fmt: v => horas(v), ver: () => !tipos() },
  { g: 'Costes' },
  { k: 'costes', tipo: 'select', l: 'Cálculo del coste', op: [['reales', 'Real: gasóleo, frío, conductor, dietas, mantenimiento…'], ['km', 'Coste por km constante (enunciado)']] },
  { k: 'costeKm', l: 'Coste por kilómetro', mi: 0.5, ma: 3, st: 0.05, fmt: v => `${nf1.format(v)} €/km`, ver: () => !reales() },
  { k: 'precioGasoleo', l: 'Gasóleo, sin IVA', mi: 1, ma: 2.2, st: 0.005, fmt: v => `${nf3.format(v)} €/L`, help: () => textoPrecio(), botones: [['Usar el precio de hoy', () => usarPrecioHoy()]], ver: reales },
  { k: 'sueldoHora', l: 'Coste del conductor', mi: 12, ma: 40, st: 0.5, fmt: v => `${nf1.format(v)} €/h`, help: 'Salario y Seguridad Social por hora de trabajo (conducción, carga, descarga y esperas).', ver: reales },
  { k: 'dietaNoche', l: 'Dieta por noche fuera', mi: 0, ma: 120, st: 5, fmt: v => `${nf0.format(v)} €`, ver: reales },
  { k: 'peajeKm', l: 'Peajes', mi: 0, ma: 0.3, st: 0.01, fmt: v => `${nf1.format(v * 100)} cts/km`, help: 'Desde 2021 casi todas las autopistas de Cataluña y del Mediterráneo son gratis: por defecto se va por autovías libres.', ver: reales },
  { g: 'Caducidad y distancias' },
  { k: 'vidaResidual', l: 'Vida útil que debe quedar al entregar', mi: 0, ma: 0.9, st: 0.05, fmt: v => `${nf0.format(v * 100)} %`, help: 'Más alto = plazos más cortos y más vehículos.' },
  { k: 'modeloCaducidad', tipo: 'select', l: 'Cómo se calcula la caducidad', op: [['sincronizada', 'Fabricación sincronizada'], ['literal', 'Fórmula literal del enunciado']], help: 'Con la fórmula literal ningún pedido llega a tiempo con estos datos (ver notas al final).' },
  { k: 'distancias', tipo: 'select', l: 'Distancias', op: [['carretera', 'Por carretera real (camión, OpenRouteService)'], ['recta', 'Línea recta × factor de carretera']], off: () => !DATA?.distancias },
  { k: 'factorCarretera', l: 'Factor de carretera', mi: 1, ma: 1.6, st: 0.01, fmt: v => `× ${v.toFixed(2).replace('.', ',')}`, help: 'Km por carretera frente a km en línea recta.', ver: () => !(DATA?.distancias && P.distancias !== 'recta') }
];
function htmlAjuste(a) {
  if (a.g) return `<div class="grp"><h3>${esc(a.g)}</h3>${a.help ? `<div class="help">${esc(a.help)}</div>` : ''}</div>`;
  const help = `<span class="help" id="h_${a.k}"></span>`;
  const bot = a.botones ? `<div class="row">${a.botones.map((b, i) => `<button class="btn" type="button" data-bot="${a.k}:${i}">${esc(b[0])}</button>`).join('')}</div>` : '';
  if (a.tipo === 'select') return `<div class="field" id="f_${a.k}"><label for="p_${a.k}">${esc(a.l)}</label><span></span><select id="p_${a.k}">${a.op.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select>${help}${bot}</div>`;
  if (a.tipo === 'vehiculos') return `<div class="field" id="f_vehiculos"><label>Vehículos disponibles</label><span></span><div class="vtab" id="vtab"></div>
    <span class="help">Consumo en vacío (con carga gasta más). €/día: amortización, financiación, seguro e impuestos. Cada viaje usa el vehículo más barato que lo lleva a tiempo.</span></div>`;
  return `<div class="field" id="f_${a.k}"><label for="p_${a.k}">${esc(a.l)}</label><output id="o_${a.k}" for="p_${a.k}"></output>
    <input type="range" id="p_${a.k}" min="${a.mi}" max="${a.ma}" step="${a.st}">${help}${bot}</div>`;
}
$('#ajustes').innerHTML = AJUSTES.map(htmlAjuste).join('');
function pintarVehiculos() {
  const f = [['pales', 1, 40, 1], ['kg', 300, 30000, 50], ['consumo', 5, 50, 0.5], ['fijoDia', 0, 400, 5]];
  $('#vtab').innerHTML = `<span class="h">Usar</span><span class="h">Vehículo</span><span class="h">Palés</span><span class="h">Carga kg</span><span class="h">L/100</span><span class="h">€/día</span>` +
    P.vehiculos.map(v => `<input type="checkbox" data-v="${v.id}" data-f="usar" ${v.usar ? 'checked' : ''} aria-label="Usar ${esc(v.nombre)}">
      <span class="vn" title="${esc(v.modelo)}">${esc(v.nombre)}</span>` +
      f.map(([k, mi, ma, st]) => `<input type="number" data-v="${v.id}" data-f="${k}" value="${v[k]}" min="${mi}" max="${ma}" step="${st}" aria-label="${esc(v.corto)}: ${k}">`).join('')).join('');
}
function modoActual() {
  for (const [m, o] of Object.entries(M.MODOS)) if (Object.entries(o).every(([k, v]) => P[k] === v)) return m;
  return null;
}
function sincronizarForm() {
  for (const a of AJUSTES) {
    if (a.g) continue;
    const f = $('#f_' + a.k); if (!f) continue;
    f.style.display = a.ver && !a.ver() ? 'none' : '';
    if (a.tipo === 'vehiculos') { pintarVehiculos(); continue; }
    const el = $('#p_' + a.k);
    el.value = a.k === 'tiempos' && !hayTiempoReal() ? 'media' : P[a.k];
    el.disabled = !!(a.off && a.off());
    if (!a.tipo) $('#o_' + a.k).textContent = a.fmt(+P[a.k]);
    const h = typeof a.help === 'function' ? a.help() : a.help;
    $('#h_' + a.k).textContent = h || '';
  }
  document.querySelectorAll('input[name=algoritmo]').forEach(r => { r.checked = r.value === P.algoritmo; });
  const m = modoActual();
  document.querySelectorAll('input[name=modo]').forEach(r => { r.checked = r.value === m; });
  $('#modoTxt').textContent = m === 'realista' ? 'Vehículos reales, normativa europea completa, tráfico, tiempo, incidencias y costes reales.'
    : m === 'enunciado' ? 'Camiones iguales, velocidad media fija, sin tráfico ni incidencias y coste por km constante, como dice el enunciado.'
    : 'Personalizado: mezcla de los dos modos.';
}
let tRecalc = null;
$('#ajustes').addEventListener('input', e => {
  const t = e.target;
  if (t.type === 'range') {
    const k = t.id.slice(2), a = AJUSTES.find(x => x.k === k);
    P[k] = +t.value; $('#o_' + k).textContent = a.fmt(P[k]);
    if (k === 'precioGasoleo') P.precioManual = true;
    clearTimeout(tRecalc); tRecalc = setTimeout(recalcular, 260);
  }
});
$('#ajustes').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.v) {          // tabla de vehículos
    const v = P.vehiculos.find(x => x.id === t.dataset.v);
    if (t.dataset.f === 'usar') v.usar = t.checked;
    else if (t.value !== '' && +t.value > 0 || (t.dataset.f === 'fijoDia' && +t.value >= 0)) v[t.dataset.f] = +t.value;
    clearTimeout(tRecalc); tRecalc = setTimeout(recalcular, 200);
    return;
  }
  if (t.tagName === 'SELECT') { P[t.id.slice(2)] = t.value; sincronizarForm(); recalcular(); }
});
$('#ajustes').addEventListener('click', e => {
  const b = e.target.closest('[data-bot]'); if (!b) return;
  const [k, i] = b.dataset.bot.split(':');
  AJUSTES.find(x => x.k === k).botones[+i][1]();
});
document.querySelectorAll('input[name=algoritmo]').forEach(r => r.addEventListener('change', () => cambiarAlgoritmo(r.value)));
document.querySelectorAll('input[name=modo]').forEach(r => r.addEventListener('change', () => { Object.assign(P, M.MODOS[r.value]); sincronizarForm(); recalcular(); }));
$('#bReset').onclick = () => {
  P = Object.assign({}, M.PARAMS_DEFECTO, { vehiculos: M.VEHICULOS.map(v => Object.assign({}, v)) });
  usarPrecioHoy(true); cortes = []; sincronizarForm(); recalcular();
};
$('#fSQL').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const txt = await f.text();
    const d = f.name.endsWith('.json') ? JSON.parse(txt) : M.leerSQL(txt);
    if (!d.pedidos?.length) throw new Error('No hay pedidos con líneas en el fichero.');
    d.meteo = DATA.meteo; d.precios = DATA.precios; cortes = [];
    DATA = d; construirDatosMapa(); sel = null; simT = 0; sincronizarForm(); recalcular(); mostrarError('');
  } catch (err) { mostrarError(`No se ha podido leer ${f.name}: ${err.message}`); }
});

/* ---------- Datos en vivo: precio del gasóleo y previsión del tiempo ---------- */
const URL_PRECIOS = 'https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/FiltroProducto/4';
function textoPrecio() {
  const pr = DATOS_VIVOS.precios || DATA?.precios;
  if (!pr) return 'Precio sin IVA: la empresa recupera el IVA del gasóleo.';
  const hoy = DATOS_VIVOS.precios ? 'de hoy' : 'guardado';
  return `Precio ${hoy}: ${nf3.format(pr.nacional)} €/L con IVA, mediana de ${nf0.format(pr.gasolineras || 0)} gasolineras (Ministerio, ${pr.fecha}). Sin IVA: ${nf3.format(pr.nacional / 1.21)} €/L.${P.precioManual ? ' Ahora usas un precio puesto a mano.' : ''}`;
}
function usarPrecioHoy(silencio) {
  const pr = DATOS_VIVOS.precios || DATA?.precios;
  P.precioManual = false;
  if (pr) P.precioGasoleo = Math.round(pr.nacional / 1.21 * 1000) / 1000;
  if (!silencio) { sincronizarForm(); recalcular(); }
}
/** Pide al Ministerio el precio del gasóleo A de todas las gasolineras y saca la mediana por provincia. */
async function cargarPrecioHoy() {
  try {
    const r = await fetch(URL_PRECIOS, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const datos = await r.json();
    const num = x => { const v = parseFloat(String(x || '').replace(',', '.')); return isFinite(v) ? v : null; };
    const por = new Map(), todos = [];
    for (const e of datos.ListaEESSPrecio || []) {
      const p = num(e.PrecioProducto), la = num(e.Latitud), lo = num(e['Longitud (WGS84)']);
      if (!p || !la || !lo) continue;
      todos.push(p);
      const k = e.IDProvincia; if (!por.has(k)) por.set(k, { id: k, nombre: e.Provincia, ps: [], la: 0, lo: 0 });
      const o = por.get(k); o.ps.push(p); o.la += la; o.lo += lo;
    }
    if (todos.length < 1000) throw new Error('respuesta incompleta');
    const mediana = a => { const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
    const nombreBonito = t => t.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    DATOS_VIVOS.precios = { fuente: 'Ministerio para la Transición Ecológica', fecha: datos.Fecha, nacional: Math.round(mediana(todos) * 1000) / 1000, gasolineras: todos.length,
      provincias: [...por.values()].map(o => ({ id: o.id, nombre: nombreBonito(o.nombre), precio: Math.round(mediana(o.ps) * 1000) / 1000, lat: o.la / o.ps.length, lon: o.lo / o.ps.length, n: o.ps.length })) };
    DATA.precios = DATOS_VIVOS.precios;
    if (!P.precioManual) usarPrecioHoy(true);
    sincronizarForm(); recalcular();
  } catch (e) { console.warn('Precio del gasóleo de hoy no disponible; uso el guardado.', e.message); }
}
function textoMeteo() {
  const m = DATA?.meteo;
  if (!m) return 'No hay previsión cargada.';
  return `${m.fuente || 'Previsión'} del ${String(m.generado || '').replace('T', ' a las ')}, cada hora en ${m.puntos.length} puntos (uno por provincia). Lluvia, nieve, niebla y viento fuerte frenan a los camiones.`;
}
/** Vuelve a pedir la previsión a Open-Meteo para los días del reparto (los mismos puntos). */
async function actualizarMeteo() {
  if (!PLAN || !DATA.meteo) return;
  const t0 = PLAN.esc.t0, ini = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate()), fin = new Date(ini.getTime() + 6 * 864e5);
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const pts = DATA.meteo.puntos;
  const q = new URLSearchParams({ latitude: pts.map(p => p.lat).join(','), longitude: pts.map(p => p.lon).join(','), hourly: 'temperature_2m,precipitation,snowfall,visibility,wind_gusts_10m,weather_code', timezone: 'Europe/Madrid', start_date: iso(ini), end_date: iso(fin) });
  const h = $('#h_meteo'); if (h) h.textContent = 'Pidiendo la previsión a Open-Meteo…';
  try {
    const r = await fetch('https://api.open-meteo.com/v1/forecast?' + q);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).reason || 'HTTP ' + r.status);
    let res = await r.json(); if (!Array.isArray(res)) res = [res];
    const serie = (i, v, d) => (res[i].hourly[v] || []).map(x => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d));
    DATA.meteo = { fuente: 'Open-Meteo (previsión)', generado: new Date().toISOString().slice(0, 16), inicio: res[0].hourly.time[0], horas: res[0].hourly.time.length, puntos: pts,
      p: pts.map((_, i) => serie(i, 'precipitation', 1)), s: pts.map((_, i) => serie(i, 'snowfall', 2)), v: pts.map((_, i) => serie(i, 'visibility', -1)),
      g: pts.map((_, i) => serie(i, 'wind_gusts_10m', 0)), t: pts.map((_, i) => serie(i, 'temperature_2m', 0)), c: pts.map((_, i) => serie(i, 'weather_code', 0)) };
    DATOS_VIVOS.meteo = DATA.meteo;
    sincronizarForm(); recalcular();
  } catch (e) { if (h) h.textContent = `No se ha podido actualizar la previsión (${e.message}). Se usa la guardada.`; }
}

/* ---------- Cortar una carretera pinchando en el mapa ---------- */
let cortando = false;
function modoCortar(on) {
  cortando = on && !!map;
  contMapa.classList.toggle('cortando', cortando);
  $('#avisoCorte').hidden = !cortando;
  if (cortando) { playing = false; botonPlay(); }
}
/** Distancia (km) de un punto a una polilínea y fracción del recorrido en el punto más cercano. */
function cercaDe(pts, cum, ll) {
  const cosL = Math.cos(ll[1] * Math.PI / 180);
  let mejor = { d: Infinity, f: 0 };
  const L = cum[cum.length - 1] || 1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const ax = (pts[i][0] - ll[0]) * 111.32 * cosL, ay = (pts[i][1] - ll[1]) * 111.32;
    const bx = (pts[i + 1][0] - ll[0]) * 111.32 * cosL, by = (pts[i + 1][1] - ll[1]) * 111.32;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2));
    const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(px, py);
    if (d < mejor.d) mejor = { d, f: (cum[i] + t * (cum[i + 1] - cum[i])) / L };
  }
  return mejor;
}
function cortarEn(ll) {
  modoCortar(false);
  // Tramos de los viajes que pasan a menos de 1,5 km del punto, con el trazado real de la carretera
  const anclas = [];
  for (const g of viajesGeo) {
    const pts = [0, ...g.v.ruta.map(i => i + 1), 0];
    g.piernas.forEach((pi, k) => {
      if (pi.pts.length < 2 || k + 1 >= pts.length) return;
      const c = cercaDe(pi.pts, pi.cum, ll);
      if (c.d <= 1.5) anclas.push({ ia: pts[k], ib: pts[k + 1], f0: Math.max(0, c.f - 0.002), f1: Math.min(1, c.f + 0.002) });
    });
  }
  const id = 'm' + Date.now().toString(36);
  const inc = { id, tipo: 'corte', manual: true, lat: ll[1], lon: ll[0], t0: simT, t1: simT + 8, radio: 1.5, desvioKm: 35,
    texto: 'Carretera cortada (puesta a mano)', lugar: M.lugarCercano(PLAN.esc, { lat: ll[1], lon: ll[0] }), anclas };
  cortes.push(inc);
  recalcular();
  seleccionar({ tipo: 'inc', id }, false);
}

function mostrarError(t) { const e = $('#err'); e.textContent = t; e.style.display = t ? 'block' : 'none'; }

/* ---------- Búsqueda de pedido ---------- */
$('#fBuscar').addEventListener('submit', e => {
  e.preventDefault();
  const id = +$('#qPedido').value.replace(/\D/g, '');
  const ent = PLAN.entregas.find(x => x.nodo.id === id);
  if (!ent) { mostrarError(`No hay ningún pedido con el número ${$('#qPedido').value} en este escenario.`); return; }
  mostrarError('');
  simT = clamp(ent.llegadaH - 0.3, 0, PLAN.kpi.finH); playing = false; botonPlay();
  seleccionar({ tipo: 'dest', id: ent.nodo.dest }, true);
});

/** Segundos que tardó OR-Tools (en Python, antes) en la solución que usa este plan. */
function segORT(plan) {
  const so = DATA.ortools?.soluciones?.[`${plan.P.flota === 'homogenea' ? 'enunciado' : 'realista'}:${plan.esc.vehRuta.id}`];
  return so ? so.segundos : null;
}

/* ---------- Recalcular ---------- */
let tCmp = null, genPlan = 0;
function recalcular() {
  try { localStorage.setItem('iadelivery.params', JSON.stringify(P)); } catch (e) {}
  const datos = Object.assign({}, DATA, { cortes });
  const plan = M.planificar(datos, P);
  if (plan.error) { mostrarError(plan.error); return; }
  mostrarError('');
  // Los otros algoritmos (y el punto de partida, un vehículo por pedido) se calculan justo después,
  // para que el mapa responda enseguida
  CMP = { [P.algoritmo]: plan };
  const gen = ++genPlan;
  clearTimeout(tCmp);
  // Uno por uno, con una pausa entre medias, para que el mapa siga respondiendo mientras tanto
  // (la IA tarda uno o dos segundos porque comprueba cada parada con el simulador completo)
  const pendientes = Object.keys(M.ALGORITMOS).filter(a => !(a in CMP));
  const siguiente = () => {
    if (gen !== genPlan || !pendientes.length) return;
    const a = pendientes.shift();
    const r = M.planificar(datos, Object.assign({}, P, { algoritmo: a }));
    CMP[a] = r.error ? null : r;
    if (PLAN) pintarResumen();
    tCmp = setTimeout(siguiente, 30);
  };
  tCmp = setTimeout(siguiente, 60);
  mostrarPlan(plan);
}

/** Pone un plan ya calculado en el mapa, el Gantt y las tablas. */
function mostrarPlan(plan) {
  const prop = PLAN ? simT / Math.max(1, PLAN.kpi.finH) : null;
  tip.style.display = 'none';
  PLAN = plan;
  if (prop != null) simT = Math.min(PLAN.kpi.finH, prop * PLAN.kpi.finH);
  $('#rT').max = PLAN.kpi.finH.toFixed(2);
  construirPlanEnMapa();
  if (sel?.tipo === 'camion' && !PLAN.camiones.some(c => c.id === sel.id)) sel = null;
  if (sel?.tipo === 'dest' && !destIdx.has(sel.id)) sel = null;
  moverCamiones(); colorearPuntos(true);
  pintarResumen(); seleccionar(sel, false); dibujarGantt(); pintarPestana();
}

/**
 * Cambiar de algoritmo: si la comparativa ya lo calculó con estos ajustes, se usa ese plan
 * (es inmediato); si no, se calcula. La IA avisa antes, porque tarda un par de segundos.
 */
function cambiarAlgoritmo(a) {
  P.algoritmo = a;
  try { localStorage.setItem('iadelivery.params', JSON.stringify(P)); } catch (e) {}
  if (CMP && CMP[a]) { mostrarPlan(CMP[a]); return; }
  if (a === 'ia') {
    $('#titulo').textContent = 'La IA está calculando las rutas…';
    setTimeout(recalcular, 40);
    return;
  }
  recalcular();
}

/* ---------- Reproducción ---------- */
function botonPlay() {
  $('#bPlay').setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
  $('#icPlay').innerHTML = playing ? '<rect x="4" y="3" width="4" height="14"/><rect x="12" y="3" width="4" height="14"/>' : '<path d="M6 3l11 7-11 7z"/>';
}
$('#bPlay').onclick = () => { tip.style.display = 'none'; if (simT >= PLAN.kpi.finH - 0.01) simT = 0; playing = !playing; botonPlay(); };
$('#rT').addEventListener('input', e => { simT = +e.target.value; playing = false; botonPlay(); });
$('#sVel').addEventListener('change', e => { speed = +e.target.value; });


/* Lluvia o nieve dibujadas en el mapa cuando se mira de cerca una zona donde llueve o nieva */
let efectoActual = '';
function efectosTiempo(forzar) {
  if (!map || !estiloListo || !PLAN || typeof map.setRain !== 'function') return;
  let ef = '';
  if (capas.meteo && PLAN.esc.met && map.getZoom() >= 6.5) {
    const c = map.getCenter(), w = M.meteoEn(PLAN.esc, c.lat, c.lng, simT);
    if (w) ef = w.s > 0.05 ? 'nieve' : w.p >= 0.5 ? 'lluvia' : '';
  }
  if (ef === efectoActual && !forzar) return;
  efectoActual = ef;
  const revela = v => ['interpolate', ['linear'], ['zoom'], 6.5, 0, 9, v];
  try {
    map.setSnow(ef === 'nieve' ? { density: revela(0.8), intensity: 1, 'center-thinning': 0.1, direction: [0, 50], opacity: 1, color: '#ffffff', 'flake-size': 0.71, vignette: revela(0.3), 'vignette-color': '#ffffff' } : null);
    map.setRain(ef === 'lluvia' ? { density: revela(0.5), intensity: 1, color: '#a8adbc', opacity: 0.7, vignette: revela(0.6), 'vignette-color': '#464646', direction: [0, 80], 'droplet-size': [2.6, 18.2], 'distortion-strength': 0.7, 'center-thinning': 0 } : null);
  } catch (e) { /* esta versión de Mapbox no dibuja lluvia ni nieve */ }
}

/* ==========================================================================
   BUCLE DE ANIMACIÓN
   ========================================================================== */
let last = performance.now(), acum = 0, arrancado = false;
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now; acum += dt;
  if (PLAN) {
    if (playing) { simT += dt * speed; if (simT >= PLAN.kpi.finH) { simT = PLAN.kpi.finH; playing = false; botonPlay(); } }
    $('#rT').value = simT;
    $('#reloj').textContent = cuando(simT);
    moverCamiones(); colorearPuntos(); moverCursor();
    if (acum > 0.4) {
      acum = 0;
      const enRuta = camVis.filter(o => o.st && !o.st.enBase).length, hechas = PLAN.entregas.filter(e => e.llegadaH <= simT).length;
      const activas = PLAN.incidencias.filter(i => i.tipo !== 'obras' && faseInc(i, simT) === 'activa').length;
      $('#relojSub').textContent = `${enRuta} de ${camVis.length} vehículos en ruta, ${hechas} de ${PLAN.entregas.length} pedidos entregados${activas ? `, ${plural(activas, 'incidencia activa', 'incidencias activas')}` : ''}`;
      actualizarFicha(); refrescarListas(); efectosTiempo();
    }
    // Etiqueta del camión seleccionado y modo "seguir"
    const o = sel?.tipo === 'camion' ? camVis.find(o => o.c.id === sel.id) : null;
    if (o?.pos && map) {
      if (!mkCamion) mkCamion = new mapboxgl.Marker({ element: marcador(''), anchor: 'bottom', offset: [0, -16] }).setLngLat(o.pos).addTo(map);
      mkCamion.getElement().innerHTML = `<span class="sign">${cod(o.c.id)}</span>`;
      mkCamion.setLngLat(o.pos);
      if (follow && !map.isMoving()) map.jumpTo({ center: o.pos });
    } else if (mkCamion) { mkCamion.remove(); mkCamion = null; }
    aplicarLuz();
    if (overlay) overlay.setProps({ layers: capasDeck() });
  }
  requestAnimationFrame(loop);
}

/* ==========================================================================
   ARRANQUE
   ========================================================================== */
function intentarArrancar() {
  if (arrancado || !DATA || !GEO || !(estiloListo || mapaFallido)) return;
  arrancado = true;
  prepararProvincias();
  if (map && estiloListo) { capasMapbox(); estiloSatelite(); engancharRaton(); }
  construirDatosMapa();
  sincronizarForm();
  recalcular();
  botonPlay();
  if (map && estiloListo) vistaPeninsula(true);
  requestAnimationFrame(loop);
}
async function iniciar() {
  try {
    const opc = url => fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const [d, g, dist, traz, meteo, precios, iaModelo, ortools] = await Promise.all([fetch('data/pedidos.json').then(r => r.json()), fetch('data/geo.json').then(r => r.json()), opc('data/distancias.json'), opc('data/trazados.json'), opc('data/meteo.json'), opc('data/precios.json'), opc('data/ia-modelo.json'), opc('data/ortools.json')]);
    if (dist) d.distancias = dist;
    if (meteo) d.meteo = meteo;
    if (iaModelo) d.iaModelo = iaModelo;
    if (ortools) d.ortools = ortools;
    if (precios) { d.precios = precios; if (!P.precioManual) P.precioGasoleo = Math.round(precios.nacional / 1.21 * 1000) / 1000; }
    CR.precargar(traz, true); CR.cargarLocal();
    DATA = d; GEO = g;
  } catch (e) {
    mostrarError('No se han podido cargar los datos. Abre la página con un servidor local (python -m http.server 8000) y entra en http://localhost:8000.');
    return;
  }
  intentarArrancar();
  cargarPrecioHoy();
}
new MutationObserver(() => dibujarGantt()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => dibujarGantt());
addEventListener('resize', () => { if (map) map.easeTo({ padding: relleno(), duration: 0 }); });
window.IAD = { mapa: () => map, exportarTrazados: () => CR.exportar(), proyectar: ll => (map ? map.project(ll) : null), puntoViaje: (num, k, f) => { const g = viajesGeo.find(g => g.v.num === num), pi = g?.piernas[k]; return pi ? CR.puntoEn(pi.pts, pi.cum, f).p : null; }, irA: h => { simT = clamp(h, 0, PLAN.kpi.finH); playing = false; botonPlay(); }, estado: () => ({ simT, viajes: viajesGeo.length, reales: viajesGeo.filter(g => g.real).length, luz: luzActual }),
  depurar: () => { const o = camVis.find(o => sel && o.c.id === sel.id) || camVis[0]; const vp = overlay?._deck?.getViewports?.()[0]; return { pos: o.pos, mapbox: map.project(o.pos), deck: vp ? vp.project(o.pos) : null, padding: map.getPadding(), deckVS: overlay?._deck?.props?.viewState || null }; } };
iniciar();
}
