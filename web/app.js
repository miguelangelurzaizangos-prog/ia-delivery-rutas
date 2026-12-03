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
try { Object.assign(P, JSON.parse(localStorage.getItem('iadelivery.params') || '{}')); } catch (e) {}
let simT = 5, playing = !reduced, speed = 3, follow = false;
let sel = null;            // { tipo: 'camion' | 'prov' | 'dest', id }
let hover = null;
let tab = 'resumen';
const capas = { rutas: true, demanda: true, nombres: true, clientes: false, luz: true, trafico: true };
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
let cacheEstela = { v: -1, datos: [] }, cacheTrafico = { paso: null, plan: null, datos: [] };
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
function estadoCamion(c, t) {
  const v = c.viajes.find(v => t >= v.sim.inicioH && t <= v.sim.finH);
  if (!v) {
    const sig = c.viajes.find(v => v.sim.inicioH > t);
    return { enBase: true, texto: sig ? `En Mataró, sale ${cuando(sig.sim.inicioH)}` : 'En Mataró, ruta terminada', v: null, sig };
  }
  const tr = v.sim.tramos.find(s => t >= s.t0 && t <= s.t1) || v.sim.tramos[v.sim.tramos.length - 1];
  const f = tr.t1 > tr.t0 ? tr.f0 + (tr.f1 - tr.f0) * (t - tr.t0) / (tr.t1 - tr.t0) : tr.f0;
  const g = geoDeViaje(v), pi = g?.piernas[tr.pierna];
  const { p, ang } = pi ? CR.puntoEn(pi.pts, pi.cum, f) : { p: [tr.a.lon + (tr.b.lon - tr.a.lon) * f, tr.a.lat + (tr.b.lat - tr.a.lat) * f], ang: 0 };
  const destino = tr.b.ciudad ? `${tr.b.ciudad} (${tr.b.prov || ''})` : 'Mataró';
  let texto = { conduce: `Conduciendo hacia ${destino}`, pausa: 'Pausa de 45 min del conductor', descanso: 'Descanso diario del conductor', descarga: `Descargando en ${destino}` }[tr.tipo];
  if (tr.tipo === 'conduce' && tr.m >= 1.12 && M.AREAS[tr.z]) texto += tr.m >= 1.45 ? `. Retenciones en ${M.AREAS[tr.z].nombre}, hora punta` : `. Tráfico denso en ${M.AREAS[tr.z].nombre}`;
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
      getFillColor: a => [...(a.nivel > 0.55 ? RGB.tarde : RGB.justo), Math.round(85 * a.nivel)],
      getLineColor: a => [...(a.nivel > 0.55 ? RGB.tarde : a.nivel > 0.12 ? RGB.justo : [120, 130, 140]), a.nivel > 0.12 ? 220 : 90],
      updateTriggers: { getFillColor: [paso], getLineColor: [paso] }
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
    getSize: o => (esSel(o) ? 22 : o.estado === 'base' ? 10 : visible(o) ? 14 : 10), getAngle: o => o.ang,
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
[['cRutas', 'rutas'], ['cDemanda', 'demanda'], ['cNombres', 'nombres'], ['cClientes', 'clientes'], ['cLuz', 'luz'], ['cTrafico', 'trafico']].forEach(([id, k]) => {
  const el = $('#' + id); if (!el) return;
  el.checked = capas[k];
  el.addEventListener('change', e => { capas[k] = e.target.checked; actualizarProvincias(); aplicarLuz(); });
});

/* ==========================================================================
   RATÓN: qué hay debajo del puntero
   ========================================================================== */
function pick(point, paraClic) {
  const info = overlay?.pickObject({ x: point.x, y: point.y, radius: 6, layerIds: ['camiones', 'dest-base', 'destinos'] });
  if (info?.object) {
    if (info.layer.id === 'camiones') return { tipo: 'camion', id: info.object.c.id };
    return { tipo: 'dest', id: info.object.dest };
  }
  // Las áreas de tráfico solo dan información al pasar el ratón; al pulsar se elige la provincia de debajo
  if (!paraClic) {
    const a = overlay?.pickObject({ x: point.x, y: point.y, radius: 0, layerIds: ['trafico'] });
    if (a?.object && a.object.nivel > 0.12) return { tipo: 'area', id: a.object.z };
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
function tipDe(h) {
  if (h.tipo === 'area') {
    const a = estadoAreas(simT)[h.id], extra = Math.round((a.m - 1) * 100);
    return `<b>${esc(a.nombre)}: ${a.nivel > 0.55 ? 'hora punta' : 'tráfico denso'}</b><div>Cruzar el área cuesta un ${extra} % más de tiempo ahora mismo.</div><div class="muted">Según la hora y el día de la semana</div>`;
  }
  if (h.tipo === 'camion') { const o = camVis.find(o => o.c.id === h.id); return `<b>Camión ${esc(h.id)}</b><div>${esc(o?.st?.texto || '')}</div><div class="muted">Pulsa para ver su ruta</div>`; }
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
  else b.innerHTML = fichaDestino(sel.id);
  b.querySelectorAll('[data-go]').forEach(x => x.onclick = () => { const [t, id] = x.dataset.go.split(':'); seleccionar({ tipo: t, id: t === 'prov' ? id : +id }, true); });
  b.querySelectorAll('[data-act]').forEach(x => x.onclick = () => {
    const a = x.dataset.act;
    if (a === 'centrar') centrarEn(sel);
    if (a === 'seguir') { setFollow(true); const o = camVis.find(o => o.c.id === sel.id); if (o?.pos) volarA(o.pos, 9.5, 60); }
    if (a === 'ir') { const h = +x.dataset.h; simT = clamp(h, 0, PLAN.kpi.finH); playing = false; botonPlay(); }
  });
  actualizarFicha();
}
function lineaParada(p, conCamion) {
  const cls = p.aTiempo ? (p.margenH < 6 ? 'justo' : 'ok') : 'tarde';
  return `<div class="stop"><span class="ic ${cls}"></span>
    <div><button class="lk" type="button" data-go="dest:${p.nodo.dest}">${esc(p.nodo.ciudad)}</button>, ${esc(p.nodo.prov || '')}<div class="muted">Pedido ${esc(p.nodo.id)}, ${nf0.format(p.nodo.u)} uds${conCamion ? `, <button class="lk" type="button" data-go="camion:${p.camion}">camión ${p.camion}</button>` : ''}</div></div>
    <div class="t">${esc(cuando(p.llegadaH))}<div class="muted">${p.aTiempo ? 'margen ' + esc(horas(p.margenH)) : 'tarde ' + esc(horas(-p.margenH))}</div></div></div>`;
}
function fichaCamion(id) {
  const c = PLAN.camiones.find(c => c.id === id);
  const km = c.viajes.reduce((s, v) => s + v.sim.km, 0), u = c.viajes.reduce((s, v) => s + v.sim.u, 0);
  return `<span class="sign" style="font-size:20px">Camión ${esc(id)}</span>
  <div class="kick" id="fEstado" style="margin-top:8px;color:var(--ink);font-weight:600"></div>
  <div class="prog"><i id="fProg" style="width:0"></i></div>
  <div class="stats"><div><b>${c.viajes.length}</b><span>${c.viajes.length === 1 ? 'viaje' : 'viajes'}</span></div><div><b>${nf0.format(km)}</b><span>km</span></div><div><b>${eur.format(km * PLAN.P.costeKm)}</b><span>coste</span></div></div>
  <div class="acts"><button class="btn prim" type="button" data-act="seguir">Seguir camión</button><button class="btn" type="button" data-act="centrar">Ver ruta completa</button></div>` +
  c.viajes.map(v => `<div class="trip"><h3><span>Viaje ${v.num}</span><span class="st small"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</span></h3>
    <div class="meta">Sale ${esc(cuando(v.sim.inicioH))}, vuelve ${esc(cuando(v.sim.finH))}. ${nf0.format(v.sim.u)} uds (${nf0.format(v.sim.u / PLAN.P.capacidad * 100)} % de carga), ${nf0.format(v.sim.km)} km${v.sim.horasTrafico >= 1 / 60 ? `, ${esc(horas(v.sim.horasTrafico))} en atascos` : ''}.</div>
    ${v.paradas.map(p => lineaParada(p, false)).join('')}</div>`).join('');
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
  ${d.entregas.map(e => `<div class="trip"><h3><span>Pedido ${esc(e.nodo.id)}</span><span class="st small"><span class="ic ${e.aTiempo ? (e.margenH < 6 ? 'justo' : 'ok') : 'tarde'}"></span>${e.aTiempo ? 'En plazo' : 'Fuera de plazo'}</span></h3>
    <div class="meta">${esc(DATA.clientes?.[e.nodo.cli] || `Cliente ${e.nodo.cli}`)}, ${nf0.format(e.nodo.u)} uds, ${eur.format(e.nodo.imp || 0)}</div>
    <div class="stop" style="border-top:0"><span></span><div>Llega en el <button class="lk" type="button" data-go="camion:${e.camion}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">camión ${e.camion}</button>, viaje ${e.viaje}</div><div class="t">${esc(cuando(e.llegadaH))}</div></div>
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
  ul.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => { const [t, id] = b.dataset.k.split(':'); seleccionar({ tipo: t, id: t === 'prov' ? id : +id }, true); });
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
  $('#camSub').textContent = `${ruta} de ${camVis.length} camiones en ruta ahora mismo.`;
  $('#lCam').innerHTML = camVis.map(o => {
    const st = o.st || estadoCamion(o.c, simT);
    const v = st.v || st.sig || o.c.viajes[o.c.viajes.length - 1];
    const ciud = [...new Set(v.paradas.map(p => p.nodo.prov))].slice(0, 3).join(', ');
    return `<li><button type="button" data-k="camion:${o.c.id}"><span class="ic ${v.estado}"></span><span class="n">Camión ${o.c.id}</span><span class="r">${plural(o.c.viajes.length, 'viaje', 'viajes')}</span>
      <span class="sub">${esc(st.texto)}. Ruta: ${esc(ciud)}</span><span class="bar"><i style="width:${(st.enBase ? (st.sig ? 0 : 100) : st.prog * 100).toFixed(1)}%"></i></span></button></li>`;
  }).join('');
  enlazarLista($('#lCam'));
}
function refrescarListas() {
  if (tab === 'camiones') {
    $('#camSub').textContent = `${camVis.filter(o => o.st && !o.st.enBase).length} de ${camVis.length} camiones en ruta ahora mismo.`;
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
function pintarResumen() {
  const k = PLAN.kpi, d = CMP.directo.kpi, mejor = CMP.ahorros.kpi;
  const ahorroKm = 1 - k.km / d.km, tarde = k.pedidos - k.aTiempo;
  const f0 = new Date(Math.min(...DATA.pedidos.map(p => +new Date(p.fecha.replace(' ', 'T')))));
  $('#meta').innerHTML = `Pedidos recibidos el <b>${esc(new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }).format(f0))}</b><br>Primeros camiones listos el <b>${esc(cuando(0))}</b>`;
  $('#titulo').textContent = tarde === 0
    ? (P.algoritmo === 'directo' ? `Con un camión por pedido harían falta ${k.flota} camiones` : `${k.flota} camiones propios bastan para servir los ${k.pedidos} pedidos a tiempo`)
    : tarde === k.pedidos ? `Ninguno de los ${k.pedidos} pedidos llega antes de su fecha límite`
    : `${k.flota} camiones, pero ${tarde} de ${k.pedidos} pedidos llegan fuera de plazo`;
  $('#subtitulo').textContent = `${k.viajes} viajes de ida y vuelta desde Mataró, ${nf0.format(k.km)} km y ${eur.format(k.coste)}. ` + (P.algoritmo === 'directo'
    ? `Agrupando pedidos en el mismo camión bastan ${mejor.flota} camiones y ${nf0.format(mejor.km)} km.`
    : `Si cada pedido fuera en su propio camión harían falta ${d.flota} camiones y ${nf0.format(d.km)} km.`);
  $('#kpis').innerHTML = `
    <div class="kpi big"><div class="v">${k.flota}</div><div><div class="k">camiones en la flota</div><div class="d">${d.flota - k.flota > 0 ? `${d.flota - k.flota} menos que uno por pedido` : 'uno por pedido'}</div></div></div>
    <div class="kpi"><div class="v">${nf0.format(k.km)}</div><div class="k">km recorridos</div>${ahorroKm > 0.005 ? `<div class="d">${nf0.format(ahorroKm * 100)} % menos km</div>` : ''}</div>
    <div class="kpi"><div class="v">${eur.format(k.coste)}</div><div class="k">coste de transporte</div></div>
    <div class="kpi"><div class="v" style="color:${tarde ? 'var(--crit-ink)' : 'var(--good-ink)'}">${k.aTiempo}/${k.pedidos}</div><div class="k">pedidos en plazo</div></div>
    <div class="kpi"><div class="v">${nf0.format(k.ocupacion * 100)} %</div><div class="k">carga media por viaje</div></div>
    <div class="kpi"><div class="v">${esc(horas(k.horasTrafico))}</div><div class="k">perdidas en atascos</div></div>
    <div class="kpi"><div class="v">${nf0.format(k.velMedia)} km/h</div><div class="k">velocidad media real</div></div>`;
  const algs = ['ahorros', 'vecino', 'directo'];
  const maxF = Math.max(...algs.map(a => CMP[a].kpi.flota)), maxK = Math.max(...algs.map(a => CMP[a].kpi.km));
  $('#mini').innerHTML = `<div class="small muted" style="margin-bottom:4px">Camiones necesarios según el algoritmo</div>` + algs.map(a => `<div class="r ${a === P.algoritmo ? 'on' : ''}"><span>${M.ALGORITMOS[a].nombre}</span><span class="b" style="width:${(CMP[a].kpi.flota / maxF * 100).toFixed(0)}%"></span><span class="num">${CMP[a].kpi.flota}</span></div>`).join('');
  const best = algs.reduce((a, b) => CMP[a].kpi.km <= CMP[b].kpi.km ? a : b);
  $('#cmpTit').textContent = `${M.ALGORITMOS[best].nombre} recorre menos kilómetros`;
  $('#cmp').innerHTML = `<div class="r h"><div>Algoritmo</div><div>Camiones</div><div>Km recorridos</div><div class="num">Coste</div><div class="num">En plazo</div><div class="num">Cálculo</div><div></div></div>` +
    algs.map(a => { const q = CMP[a].kpi; return `<div class="r ${a === P.algoritmo ? 'on' : ''}">
      <div class="nm" data-l="">${M.ALGORITMOS[a].nombre}</div>
      <div class="bar" data-l="Camiones"><i style="width:${(q.flota / maxF * 70).toFixed(1)}%"></i>${q.flota}</div>
      <div class="bar" data-l="Km"><i style="width:${(q.km / maxK * 60).toFixed(1)}%"></i>${nf0.format(q.km)}</div>
      <div class="num" data-l="Coste">${eur.format(q.coste)}</div>
      <div class="num" data-l="En plazo">${q.aTiempo}/${q.pedidos}</div>
      <div class="num" data-l="Cálculo">${nf0.format(Math.max(1, q.ms))} ms</div>
      <div data-l=""><button class="btn" type="button" data-alg="${a}" ${a === P.algoritmo ? 'disabled' : ''}>${a === P.algoritmo ? 'En el mapa' : 'Ver en el mapa'}</button></div></div>`; }).join('');
  $('#cmp').querySelectorAll('button[data-alg]').forEach(b => b.onclick = () => { P.algoritmo = b.dataset.alg; sincronizarForm(); recalcular(); stage.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' }); });
  $('#ganttTit').textContent = `El último camión vuelve a Mataró el ${cuando(k.finH)}`;
  $('#tViajes tbody').innerHTML = PLAN.viajes.map(v => {
    const ciudades = [...new Set(v.paradas.map(p => p.nodo.ciudad + (p.nodo.prov ? ` (${p.nodo.prov})` : '')))];
    return `<tr data-c="${v.camion}" tabindex="0"><td>${v.num}</td><td>${v.camion}</td><td>${esc(ciudades.slice(0, 4).join(', '))}${ciudades.length > 4 ? ` y ${ciudades.length - 4} más` : ''}</td>
    <td class="n">${v.ruta.length}</td><td class="n">${nf0.format(v.sim.u)}</td><td class="n">${nf0.format(v.sim.u / PLAN.P.capacidad * 100)} %</td>
    <td class="n">${nf0.format(v.sim.km)}</td><td class="n">${eur.format(v.sim.km * PLAN.P.costeKm)}</td>
    <td style="white-space:nowrap">${esc(cuando(v.sim.inicioH))}</td><td style="white-space:nowrap">${esc(cuando(v.sim.finH))}</td>
    <td class="n">${PLAN.esc.nodos[v.ruta[0]].imposible ? '—' : esc(horas(v.margenMin))}</td><td><span class="st"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</span></td></tr>`;
  }).join('');
  $('#tViajes tbody').querySelectorAll('tr').forEach(tr => {
    const go = () => { seleccionar({ tipo: 'camion', id: +tr.dataset.c }, true); stage.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); };
    tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); };
  });
  pintarTicks(); pintarNotas();
}
function pintarTicks() {
  const t0 = PLAN.esc.t0, h0 = t0.getHours() + t0.getMinutes() / 60, fin = PLAN.kpi.finH;
  let s = '';
  for (let t = (24 - h0) % 24; t < fin; t += 24) s += `<span style="left:${(t / fin * 100).toFixed(2)}%">${esc(fDia.format(fechaDe(t)))}</span>`;
  $('#ticks').innerHTML = s;
}
function pintarNotas() {
  const s = DATA.stats, n = DATA.pedidos.length;
  const minc = Math.min(...DATA.pedidos.map(p => p.minc)), fab = Math.max(...DATA.pedidos.map(p => p.fab));
  const cadMin = Math.min(...DATA.pedidos.map(p => p.cad)), cadMax = Math.max(...DATA.pedidos.map(p => p.cad));
  $('#notasBody').innerHTML = `
  <div><h3>Los datos de entrada</h3>
  <p>La base de datos trae ${nf0.format(n)} pedidos con unas ${nf0.format(Math.round(s.nLineas / n))} líneas cada uno (${nf0.format(s.nLineas)} líneas en total), ${nf0.format(s.nProductos)} productos y ${nf0.format(s.nDestinos)} centros logísticos de ${nf0.format(s.nClientes)} clientes. El enunciado habla de unos 500 pedidos de 100 líneas; el simulador funciona igual con más datos: carga otro .sql desde la pestaña Escenario.</p>
  <p>Todos los destinos de la base de datos están en la España peninsular. Portugal y Andorra aparecen en el mapa porque entran en el ámbito de reparto, pero este escenario no tiene pedidos allí.</p></div>
  <div><h3>El problema de la caducidad</h3>
  <p>Con la fórmula del enunciado (fecha del pedido + fabricación + caducidad, el mínimo de todos los productos) los pedidos caducan entre ${cadMin} y ${cadMax} días después de pedirse. Pero cada pedido incluye algún producto que tarda ${fab} días en fabricarse, así que no está completo hasta el día ${fab + 1}: con la fórmula literal todos llegan caducados.</p>
  <p>Por eso el modelo por defecto supone fabricación sincronizada: la planta programa cada producto para que todo el pedido termine el mismo día, y la vida útil empieza a contar ahí. El producto más perecedero de cada pedido dura ${minc} días; exigimos que llegue con al menos un ${nf0.format(P.vidaResidual * 100)} % de esa vida por delante (ajustable).</p></div>
  <div><h3>Cómo se calculan las rutas</h3>
  <p>Cada pedido va entero en un solo camión. El algoritmo de ahorros (Clarke-Wright) parte de un viaje por pedido y va uniendo los que más kilómetros ahorran al compartir camión, siempre que quepan y lleguen antes de su fecha límite. Después, 2-opt reordena las paradas de cada viaje y se prueban cambios de pedidos entre viajes.</p>
  <p>Por último se reparten los viajes entre camiones: un camión que vuelve a Mataró puede cargar (${esc(horas(PLAN.P.carga))}) y hacer otro viaje si los pedidos siguen llegando a tiempo. Ese reparto es lo que da la flota mínima.</p></div>
  <div><h3>Supuestos del simulador</h3>
  <p>${PLAN.kpi.fuente === 'carretera' ? 'Distancias reales por carretera con perfil de camión, calculadas con OpenRouteService (los km de acceso desde la carretera hasta cada almacén incluidos).' : `Distancia por carretera estimada como línea recta × ${PLAN.P.factorCarretera.toFixed(2).replace('.', ',')}.`} ${PLAN.kpi.tiempos !== 'media'
    ? `El tiempo de cada tramo es el que tarda un camión por esas carreteras según OpenRouteService (autovía, nacional, travesías), sin pasar nunca de ${nf0.format(PLAN.P.velMax)} km/h de media: la DGT limita los camiones a 90 km/h en autovía y 80 en carretera convencional. Sale una media real de ${nf0.format(PLAN.kpi.velMedia)} km/h.`
    : `El tiempo sale de dividir los km entre una velocidad media de ${nf0.format(PLAN.P.velocidad)} km/h, como pide el enunciado.`} Coste constante de ${nf1.format(PLAN.P.costeKm)} €/km. Flota homogénea de ${nf0.format(PLAN.P.capacidad)} unidades por camión.</p>
  <p>${PLAN.P.trafico === 'no' ? 'El tráfico está desactivado: todos los tramos van a su ritmo normal a cualquier hora.' : `Hora punta: al cruzar ${M.AREAS.length} áreas metropolitanas (Madrid, Barcelona, Valencia, Sevilla…) el camión va más lento según la hora y el día. En pleno pico, cruzar Madrid, Barcelona o Valencia cuesta un 85 % más de tiempo${PLAN.P.trafico === 'intenso' ? ', y con tráfico intenso aún más' : ''}. Los picos son de 7:30 a 9:30 y de 17:30 a 19:30 en laborables; el viernes por la tarde empieza a las 14:00, y los domingos y festivos hay retenciones de vuelta a las ciudades por la tarde. Valores calibrados con el TomTom Traffic Index 2025, que da a Valencia y Barcelona un 41 % de congestión media. En este plan los atascos suman ${esc(horas(PLAN.kpi.horasTrafico))} de conducción.`}</p>
  <p>Un conductor por viaje con descansos de la normativa europea: pausa de 45 min cada 4,5 h, como máximo ${nf1.format(PLAN.P.maxDia)} h de conducción al día y 11 h de descanso. ${esc(horas(PLAN.P.descarga))} de descarga por parada. Los camiones salen a las ${PLAN.P.horaSalida}:00 del día en que el pedido está listo.</p></div>`;
}

/* ---------- Planificación (Gantt) ---------- */
const gsvg = $('#gsvg');
let gx = null;
function dibujarGantt() {
  if (!PLAN) return;
  const W = gsvg.clientWidth || 800, rowH = 18, top = 26, padL = 46, padR = 14;
  const cams = PLAN.camiones, Hh = top + cams.length * rowH + 8;
  gsvg.setAttribute('height', Hh); gsvg.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
  const tMax = Math.max(6, Math.ceil(PLAN.kpi.finH / 6) * 6);
  gx = t => padL + t / tMax * (W - padL - padR);
  const t0 = PLAN.esc.t0, h0 = t0.getHours() + t0.getMinutes() / 60;
  let s = '';
  for (let t = 0; t <= tMax; t += 6) { const hora = (h0 + t) % 24, x = gx(t).toFixed(1); s += `<line x1="${x}" x2="${x}" y1="${top - 6}" y2="${Hh}" stroke="currentColor" stroke-opacity="${hora === 0 ? .35 : .1}"/>`; }
  for (let t = (24 - h0) % 24; t <= tMax; t += 24) s += `<text x="${gx(t) + 4}" y="14">${esc(W < 520 ? fDia.format(fechaDe(t)).split(' ').slice(0, 2).join(' ') : fDia.format(fechaDe(t)))}</text>`;
  if ((24 - h0) % 24 > 3) s += `<text x="${gx(0) + 4}" y="14">${esc(fHora.format(t0))}</text>`;
  const col = { ok: cssColor('--good'), justo: cssColor('--warn'), tarde: cssColor('--crit') }, ink = cssColor('--ink');
  const rel = seleccionRelacionada();
  cams.forEach((c, r) => {
    const y = top + r * rowH;
    if (rel?.cam.has(c.id)) s += `<rect class="sel" x="0" y="${y}" width="${W}" height="${rowH}"/>`;
    s += `<text class="rowlbl" x="6" y="${y + 13}">${cod(c.id)}</text>`;
    for (const v of c.viajes) {
      for (const tr of v.sim.tramos) {
        const x1 = gx(tr.t0), w = Math.max(0.6, gx(tr.t1) - x1);
        const fill = tr.tipo === 'descarga' ? ink : col[v.estado], op = tr.tipo === 'pausa' || tr.tipo === 'descanso' ? .32 : 1;
        s += `<rect x="${x1.toFixed(1)}" y="${y + 4}" width="${w.toFixed(1)}" height="${rowH - 8}" fill="${fill}" fill-opacity="${op}" rx="1"/>`;
        // Rato en atasco: raya roja debajo de la barra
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
  gtip.innerHTML = `<b class="cond">Viaje ${v.num}, camión ${v.camion}</b><div>${esc([...new Set(v.paradas.map(p => p.nodo.prov))].join(', '))}</div><div class="muted">${v.ruta.length} pedidos, ${nf0.format(v.sim.km)} km. Sale ${esc(cuando(v.sim.inicioH))}, vuelve ${esc(cuando(v.sim.finH))}.</div><div class="st"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</div>`;
  gtip.style.display = 'block';
  gtip.style.left = Math.min(e.clientX + 14, innerWidth - gtip.offsetWidth - 8) + 'px'; gtip.style.top = (e.clientY + 14) + 'px';
});
gsvg.addEventListener('pointerleave', () => { gtip.style.display = 'none'; });

/* ---------- Escenario ---------- */
const CAMPOS = [
  ['capacidad', 'Capacidad del camión', 10000, 60000, 1000, v => `${nf0.format(v)} uds`, 'Un pedido nunca se parte: tiene que caber entero.'],
  ['velocidad', 'Velocidad media', 50, 90, 1, v => `${v} km/h`, 'Todos los tramos a la misma velocidad, como dice el enunciado.'],
  ['velMax', 'Velocidad máxima del camión', 60, 90, 1, v => `${v} km/h`, 'La DGT limita los camiones a 90 km/h en autovía y a 80 en carretera convencional.'],
  ['costeKm', 'Coste por kilómetro', 0.5, 3, 0.05, v => `${nf1.format(v)} €/km`],
  ['vidaResidual', 'Vida útil que debe quedar al entregar', 0, 0.9, 0.05, v => `${nf0.format(v * 100)} %`, 'Más alto = plazos más cortos y más camiones.'],
  ['factorCarretera', 'Factor de carretera', 1, 1.6, 0.01, v => `× ${v.toFixed(2).replace('.', ',')}`, 'Km por carretera frente a km en línea recta.'],
  ['maxDia', 'Conducción máxima al día', 6, 10, 0.5, v => `${nf1.format(v)} h`],
  ['descarga', 'Descarga en cada parada', 0.25, 3, 0.25, v => horas(v)],
  ['carga', 'Carga entre viajes en Mataró', 0.5, 4, 0.5, v => horas(v)]
];
$('#campos').innerHTML = CAMPOS.map(([k, l, mi, ma, st, , help]) => `<div class="field"><label for="p_${k}">${l}</label><output id="o_${k}" for="p_${k}"></output>
  <input type="range" id="p_${k}" min="${mi}" max="${ma}" step="${st}">${help ? `<span class="help">${help}</span>` : ''}</div>`).join('');
function sincronizarForm() {
  for (const [k, , , , , fmt] of CAMPOS) { $('#p_' + k).value = P[k]; $('#o_' + k).textContent = fmt(+P[k]); }
  document.querySelectorAll('input[name=algoritmo]').forEach(r => { r.checked = r.value === P.algoritmo; });
  $('#modeloCaducidad').value = P.modeloCaducidad;
  $('#distancias').value = P.distancias || 'carretera';
  $('#distancias').disabled = !DATA?.distancias;
  $('#p_factorCarretera').closest('.field').style.display = DATA?.distancias && P.distancias !== 'recta' ? 'none' : '';
  // El tiempo real por tramo solo existe si las distancias también son las reales
  const hayTiempoReal = !!DATA?.distancias?.horas && P.distancias !== 'recta';
  $('#tiempos').value = hayTiempoReal ? P.tiempos : 'media';
  $('#tiempos').disabled = !hayTiempoReal;
  const real = hayTiempoReal && P.tiempos === 'carretera';
  $('#p_velocidad').closest('.field').style.display = real ? 'none' : '';
  $('#p_velMax').closest('.field').style.display = real ? '' : 'none';
  $('#trafico').value = P.trafico;
}
let tRecalc = null;
for (const [k, , , , , fmt] of CAMPOS) $('#p_' + k).addEventListener('input', e => { P[k] = +e.target.value; $('#o_' + k).textContent = fmt(P[k]); clearTimeout(tRecalc); tRecalc = setTimeout(recalcular, 220); });
document.querySelectorAll('input[name=algoritmo]').forEach(r => r.addEventListener('change', () => { P.algoritmo = r.value; recalcular(); }));
$('#modeloCaducidad').addEventListener('change', e => { P.modeloCaducidad = e.target.value; recalcular(); });
$('#distancias').addEventListener('change', e => { P.distancias = e.target.value; sincronizarForm(); recalcular(); });
$('#tiempos').addEventListener('change', e => { P.tiempos = e.target.value; sincronizarForm(); recalcular(); });
$('#trafico').addEventListener('change', e => { P.trafico = e.target.value; recalcular(); });
$('#bReset').onclick = () => { P = Object.assign({}, M.PARAMS_DEFECTO); sincronizarForm(); recalcular(); };
$('#fSQL').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const txt = await f.text();
    const d = f.name.endsWith('.json') ? JSON.parse(txt) : M.leerSQL(txt);
    if (!d.pedidos?.length) throw new Error('No hay pedidos con líneas en el fichero.');
    DATA = d; construirDatosMapa(); sel = null; simT = 0; sincronizarForm(); recalcular(); mostrarError('');
  } catch (err) { mostrarError(`No se ha podido leer ${f.name}: ${err.message}`); }
});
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

/* ---------- Recalcular ---------- */
function recalcular() {
  try { localStorage.setItem('iadelivery.params', JSON.stringify(P)); } catch (e) {}
  const plan = M.planificar(DATA, P);
  if (plan.error) { mostrarError(plan.error); return; }
  mostrarError('');
  CMP = {};
  for (const a of Object.keys(M.ALGORITMOS)) CMP[a] = a === P.algoritmo ? plan : M.planificar(DATA, Object.assign({}, P, { algoritmo: a }));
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

/* ---------- Reproducción ---------- */
function botonPlay() {
  $('#bPlay').setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
  $('#icPlay').innerHTML = playing ? '<rect x="4" y="3" width="4" height="14"/><rect x="12" y="3" width="4" height="14"/>' : '<path d="M6 3l11 7-11 7z"/>';
}
$('#bPlay').onclick = () => { tip.style.display = 'none'; if (simT >= PLAN.kpi.finH - 0.01) simT = 0; playing = !playing; botonPlay(); };
$('#rT').addEventListener('input', e => { simT = +e.target.value; playing = false; botonPlay(); });
$('#sVel').addEventListener('change', e => { speed = +e.target.value; });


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
      $('#relojSub').textContent = `${enRuta} de ${camVis.length} camiones en ruta, ${hechas} de ${PLAN.entregas.length} pedidos entregados`;
      actualizarFicha(); refrescarListas();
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
  if (map && estiloListo) { capasMapbox(); engancharRaton(); }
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
    const [d, g, dist, traz] = await Promise.all([fetch('data/pedidos.json').then(r => r.json()), fetch('data/geo.json').then(r => r.json()), opc('data/distancias.json'), opc('data/trazados.json')]);
    if (dist) d.distancias = dist;
    CR.precargar(traz, true); CR.cargarLocal();
    DATA = d; GEO = g;
  } catch (e) {
    mostrarError('No se han podido cargar los datos. Abre la página con un servidor local (python -m http.server 8000) y entra en http://localhost:8000.');
    return;
  }
  intentarArrancar();
}
new MutationObserver(() => dibujarGantt()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => dibujarGantt());
addEventListener('resize', () => { if (map) map.easeTo({ padding: relleno(), duration: 0 }); });
window.IAD = { exportarTrazados: () => CR.exportar(), proyectar: ll => (map ? map.project(ll) : null), irA: h => { simT = clamp(h, 0, PLAN.kpi.finH); playing = false; botonPlay(); }, estado: () => ({ simT, viajes: viajesGeo.length, reales: viajesGeo.filter(g => g.real).length, luz: luzActual }),
  depurar: () => { const o = camVis.find(o => sel && o.c.id === sel.id) || camVis[0]; const vp = overlay?._deck?.getViewports?.()[0]; return { pos: o.pos, mapbox: map.project(o.pos), deck: vp ? vp.project(o.pos) : null, padding: map.getPadding(), deckVS: overlay?._deck?.props?.viewState || null }; } };
iniciar();
}
