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
/* ---------- Idioma: castellano o inglés (botón ES/EN de la cabecera, o ?lang=en en la dirección) ---------- */
const LANG = (() => {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (q) { const l = q === 'en' ? 'en' : 'es'; localStorage.setItem('iadelivery.lang', l); return l; }
    return localStorage.getItem('iadelivery.lang') === 'en' ? 'en' : 'es';
  } catch (e) { return 'es'; }
})();
const EN = LANG === 'en';
/** L('texto en castellano', 'text in English'): devuelve el del idioma activo. */
const L = (es, en) => (EN ? en : es);
const LOC = EN ? 'en-GB' : 'es-ES';
document.documentElement.lang = LANG;
/** Textos fijos que vienen del motor de rutas o de los datos (nombres de vehículos, incidencias, errores…). */
const TX = {
  'Furgoneta frigorífica': 'Refrigerated van', 'Camión rígido frigorífico': 'Refrigerated rigid truck', 'Tráiler frigorífico': 'Refrigerated trailer', 'Camión frigorífico': 'Refrigerated truck',
  'Furgoneta': 'Van', 'Rígido': 'Rigid truck', 'Tráiler': 'Trailer', 'Camión': 'Truck', 'Vehículo': 'Vehicle',
  '3,5 t con caja isoterma (tipo Mercedes-Benz Sprinter)': '3.5 t with an insulated box (like a Mercedes-Benz Sprinter)',
  '19 t, 18 palés (tipo Iveco Eurocargo o Renault D)': '19 t, 18 pallets (like an Iveco Eurocargo or Renault D)',
  '40 t: tractora + semirremolque frigorífico de 13,6 m (tipo Volvo FH + Schmitz S.KO Cool)': '40 t: tractor + 13.6 m refrigerated semi-trailer (like a Volvo FH + Schmitz S.KO Cool)',
  'Flota homogénea: todos iguales, capacidad en unidades': 'Equal fleet: all the same, capacity in units',
  'Un vehículo por pedido': 'One vehicle per order', 'Ahorros + mejora local': 'Savings + local search (Clarke-Wright)', 'IA propia (red neuronal)': 'Our own AI (neural network)', 'Google OR-Tools': 'Google OR-Tools',
  'Accidente entre dos turismos': 'Accident between two cars', 'Choque por alcance en el carril derecho': 'Rear-end crash in the right lane', 'Camión averiado ocupando un carril': 'Broken-down truck blocking a lane', 'Salida de vía de un turismo': 'A car went off the road',
  'Retención por exceso de vehículos': 'Queue because of heavy traffic', 'Tráfico lento por un vehículo averiado': 'Slow traffic because of a broken-down vehicle', 'Retención por un control de la Guardia Civil': 'Queue at a Guardia Civil checkpoint', 'Retención por un accidente en el sentido contrario': 'Queue because of an accident in the other direction',
  'Obras: un carril cortado': 'Road works: one lane closed', 'Obras de asfaltado con paso alternativo': 'Resurfacing works with alternating traffic', 'Obras en un puente: velocidad limitada a 60 km/h': 'Works on a bridge: speed limited to 60 km/h',
  'Carretera cortada por un accidente grave': 'Road closed by a serious accident', 'Corte por un desprendimiento de rocas': 'Closed by a rockfall', 'Corte por un incendio forestal': 'Closed by a forest fire', 'Corte por una prueba deportiva': 'Closed for a sports event',
  'Carretera cortada (puesta a mano)': 'Closed road (placed by hand)',
  'Abierto 24 h todos los días': 'Open 24 h every day', 'De lunes a sábado, de 5:00 a 22:00': 'Monday to Saturday, 5:00 to 22:00', 'De lunes a sábado, de 6:00 a 14:00': 'Monday to Saturday, 6:00 to 14:00',
  'en ruta': 'on the road', 'Previsión': 'Forecast', 'Open-Meteo (previsión)': 'Open-Meteo (forecast)',
  'Activa al menos un tipo de vehículo en Ajustes.': 'Turn on at least one vehicle type in Settings.'
};
const TX_RE = [
  [/^cerca de (.+)$/, 'near $1'], [/^en la provincia de (.+)$/, 'in the province of $1'],
  [/^El pedido (\S+) ocupa (\d+) palés y pesa ([\d.,]+) kg: no cabe en ningún vehículo activo\..*$/, 'Order $1 takes $2 pallets and weighs $3 kg: it does not fit in any active vehicle. Turn on a bigger one; an order cannot be split between two vehicles.'],
  [/^Hay pedidos de ([\d.,]+) unidades y el camión solo admite ([\d.,]+)\..*$/, 'Some orders have $1 units and the truck only takes $2. Raise the capacity: an order cannot be split between two trucks.'],
  [/^«(.+)» no tiene rutas para estos ajustes\.$/, (m, a) => `“${tx(a)}” has no routes for these settings.`],
  [/^Faltan los datos de «(.+)» \((.+)\)\.$/, (m, a, b) => `The data of “${tx(a)}” is missing (${b}).`]
];
function tx(s) {
  if (!EN || s == null) return s;
  if (TX[s]) return TX[s];
  for (const [re, en] of TX_RE) if (re.test(s)) return s.replace(re, en);
  return s;
}
/** Etiquetas del panel de Ajustes. */
const AJ = {
  'Flota': 'Fleet', 'Un pedido va entero en un solo vehículo, como dice el enunciado.': 'An order travels whole in one vehicle, as the brief says.',
  'Tipo de flota': 'Fleet type', 'Por tipos de vehículo: palés, peso y volumen': 'By vehicle type: pallets, weight and volume', 'Todos iguales, capacidad en unidades (enunciado)': 'All equal, capacity in units (brief)',
  'Capacidad del camión': 'Truck capacity', 'Un pedido nunca se parte: tiene que caber entero.': 'An order is never split: it must fit whole.',
  'Mercancía por palé': 'Goods per pallet', 'Palé europeo de 1,2 × 0,8 m cargado hasta 1,8 m de alto. El volumen de cada producto viene de Supabase.': 'Euro pallet of 1.2 × 0.8 m loaded up to 1.8 m high. The volume of each product comes from Supabase.',
  'Carretera y tiempo': 'Roads and weather', 'Tiempo de viaje': 'Travel time', 'Real del camión en cada carretera': 'Real truck time on each road', 'Velocidad media fija (enunciado)': 'Fixed average speed (brief)',
  'El real tiene en cuenta si es autovía, nacional o travesía.': 'The real one knows if it is a motorway, a main road or a town crossing.',
  'Velocidad máxima del camión': 'Truck top speed', 'La DGT limita los camiones a 90 km/h en autovía y a 80 en carretera convencional.': 'The DGT limits trucks to 90 km/h on motorways and 80 on ordinary roads.',
  'Velocidad media': 'Average speed', 'Todos los tramos a la misma velocidad, como dice el enunciado.': 'Every leg at the same speed, as the brief says.',
  'Tráfico en hora punta': 'Rush-hour traffic', 'Normal': 'Normal', 'Intenso': 'Heavy', 'Sin tráfico': 'No traffic', 'Cruzar Madrid, Barcelona, Valencia y otras 19 ciudades cuesta más en hora punta.': 'Crossing Madrid, Barcelona, Valencia and 19 other cities takes longer at rush hour.',
  'Tiempo meteorológico': 'Weather', 'Previsión real para esos días': 'Real forecast for those days', 'Sin tener en cuenta el tiempo': 'Ignore the weather', 'Actualizar previsión': 'Update forecast',
  'Incidencias imprevistas': 'Unexpected incidents', 'Pocas (6)': 'Few (6)', 'Muchas (16)': 'Many (16)', 'Ninguna': 'None', 'Accidentes, retenciones, obras y cortes de carretera que el plan no conocía.': 'Accidents, traffic jams, road works and closed roads that the plan did not know.',
  'Otras incidencias': 'Other incidents', 'Cortar una carretera': 'Close a road',
  'Conductores': 'Drivers', 'Normativa de conducción': 'Driving rules', 'Reglamento europeo completo (CE 561/2006)': 'Full EU regulation (EC 561/2006)', 'Básica: 4,5 h + 45 min y 9 h al día': 'Basic: 4.5 h + 45 min and 9 h per day',
  'Pausa de 45 min cada 4,5 h; 9 h de conducción al día (10 h dos veces por semana); descanso de 11 h (9 h tres veces); jornada de 13 o 15 h; 56 h a la semana. El tiempo en atasco cuenta como conducción y una espera larga en el cliente sirve de descanso.': 'A 45-min break every 4.5 h; 9 h of driving per day (10 h twice a week); 11 h of rest (9 h three times); a working day of 13 or 15 h; 56 h per week. Time in traffic jams counts as driving, and a long wait at the customer counts as rest.',
  'Pausa de 45 min cada 4,5 h, como mucho las horas de abajo al día y 11 h de descanso.': 'A 45-min break every 4.5 h, at most the hours below per day and 11 h of rest.',
  'Conducción máxima al día': 'Maximum driving per day', 'Almacén y clientes': 'Warehouse and customers', 'Muelles de carga en Mataró': 'Loading docks in Mataró',
  'Con pocos, los vehículos hacen cola para cargar y salen más tarde. Se puede cargar desde 6 h antes de la salida.': 'With few docks, vehicles queue to load and leave later. Loading can start 6 h before departure.',
  'Horario de los clientes': 'Customer opening hours', 'Cada cliente recibe en su horario': 'Each customer receives in its opening hours', 'Todos reciben a cualquier hora': 'All receive at any time',
  'La base de datos no trae horarios: el 45 % de los centros abre 24 h y el resto de lunes a sábado, todo el día o solo por la mañana. Si llega con el cliente cerrado, el conductor espera.': 'The database has no opening hours: 45% of the sites are open 24 h and the rest Monday to Saturday, all day or only in the morning. If the truck arrives when the customer is closed, the driver waits.',
  'Descarga': 'Unloading', 'Más 20 min por parada: atraque, papeles y control de temperatura. Cargar en Mataró cuesta 2 min por palé.': 'Plus 20 min per stop: docking, paperwork and temperature check. Loading in Mataró takes 2 min per pallet.',
  'Descarga en cada parada': 'Unloading at each stop', 'Carga entre viajes en Mataró': 'Loading between trips in Mataró',
  'Costes': 'Costs', 'Cálculo del coste': 'Cost model', 'Real: gasóleo, frío, conductor, dietas, mantenimiento…': 'Real: diesel, cooling, driver, allowances, maintenance…', 'Coste por km constante (enunciado)': 'Constant cost per km (brief)',
  'Coste por kilómetro': 'Cost per kilometre', 'Gasóleo, sin IVA': 'Diesel, without VAT', 'Usar el precio de hoy': 'Use today\'s price', 'Coste del conductor': 'Driver cost',
  'Salario y Seguridad Social por hora de trabajo (conducción, carga, descarga y esperas).': 'Salary and social security per working hour (driving, loading, unloading and waiting).',
  'Dieta por noche fuera': 'Allowance per night away', 'Peajes': 'Tolls', 'Desde 2021 casi todas las autopistas de Cataluña y del Mediterráneo son gratis: por defecto se va por autovías libres.': 'Since 2021 almost all motorways in Catalonia and on the Mediterranean are free: by default trucks use toll-free roads.',
  'Caducidad y distancias': 'Expiry and distances', 'Vida útil que debe quedar al entregar': 'Shelf life left at delivery', 'Más alto = plazos más cortos y más vehículos.': 'Higher = shorter deadlines and more vehicles.',
  'Cómo se calcula la caducidad': 'How expiry is calculated', 'Fabricación sincronizada': 'Synchronised production', 'Fórmula literal del enunciado': 'Literal formula of the brief',
  'Con la fórmula literal ningún pedido llega a tiempo con estos datos (ver notas al final).': 'With the literal formula no order arrives on time with this data (see the notes at the end).',
  'Distancias': 'Distances', 'Por carretera real (camión, OpenRouteService)': 'Real road (truck, OpenRouteService)', 'Línea recta × factor de carretera': 'Straight line × road factor',
  'Factor de carretera': 'Road factor', 'Km por carretera frente a km en línea recta.': 'Road km compared with straight-line km.'
};
const aj = s => (EN && typeof s === 'string' && AJ[s]) || s;
function trAjustes(lista) {
  if (!EN) return lista;
  return lista.map(a => {
    const b = Object.assign({}, a);
    if (b.g) b.g = aj(b.g);
    if (b.l) b.l = aj(b.l);
    if (typeof b.help === 'string') b.help = aj(b.help);
    else if (typeof b.help === 'function') { const h = b.help; b.help = () => aj(h()); }
    if (b.op) b.op = b.op.map(([k, t]) => [k, aj(t)]);
    if (b.botones) b.botones = b.botones.map(([t, f]) => [aj(t), f]);
    if (b.fmt) { const f = b.fmt; b.fmt = v => String(f(v)).replace(' uds', ' units').replace(' min por palé', ' min per pallet').replace('sin límite', 'no limit').replace(/^× (\d),(\d\d)$/, '× $1.$2'); }
    return b;
  });
}
/** Textos fijos de index.html (cabecera, pestañas, leyenda, capas, títulos de las bandas…). */
const HTML_EN = {
  'Rutas IA Delivery · Mapa': 'FreshRoute · IA Delivery routes', 'FreshRoute · Rutas IA Delivery': 'FreshRoute · IA Delivery routes',
  'simulador de rutas de reparto de IA Delivery SL': 'route simulator for IA Delivery SL',
  'Calculando la flota mínima…': 'Calculating the smallest fleet…', 'Leyendo pedidos y destinos de la base de datos.': 'Reading orders and destinations from the database.',
  'Arrastra para moverte, rueda o doble clic para acercar, clic derecho y arrastrar para girar e inclinar': 'Drag to move, scroll or double-click to zoom, right-click and drag to rotate and tilt',
  'Pulsa en una carretera del mapa para cortarla. Esc para cancelar.': 'Click a road on the map to close it. Esc to cancel.',
  'Resumen': 'Summary', 'Provincias': 'Provinces', 'Entregas': 'Deliveries', 'Vehículos': 'Vehicles', 'Ajustes': 'Settings',
  'Buscar pedido por número': 'Find an order by number', 'Buscar': 'Search', 'Filtrar puntos de entrega': 'Filter delivery points',
  'Todas': 'All', 'Pendientes': 'Pending', 'Entregadas': 'Delivered', 'Tarde': 'Late',
  'Cambia un valor y el plan se recalcula al momento.': 'Change a value and the plan is recalculated at once.',
  'Realista': 'Realistic', 'Como el enunciado': 'Like the brief', 'Ahorros + mejora': 'Clarke-Wright', 'IA propia (red neuronal)': 'Our own AI', 'Google OR-Tools': 'Google OR-Tools',
  'Restablecer valores': 'Reset values', 'Cargar otra base de datos exportada (.sql de BDIADelivery)': 'Load another exported database (BDIADelivery .sql)',
  'Vista satélite': 'Satellite view', 'Rutas': 'Routes', 'Provincias según unidades pedidas': 'Provinces by units ordered', 'Nombres de provincias y destinos': 'Names of provinces and destinations',
  'Luz según la hora de la simulación': 'Light by simulation time', 'Tráfico en las grandes ciudades': 'Traffic in the big cities', 'Lluvia, nieve, niebla y viento': 'Rain, snow, fog and wind',
  'Incidencias en carretera': 'Road incidents', 'Los 1.500 centros de clientes': 'The 1,500 customer sites',
  'Punto de entrega pendiente': 'Delivery point pending', 'Entregado en plazo': 'Delivered on time', 'Ruta justa, menos de 6 h de margen': 'Tight route, under 6 h of margin', 'Fuera de plazo': 'Late',
  'Ciudad en hora punta': 'City at rush hour', 'Accidente, retención, obras o corte': 'Accident, jam, road works or closure', 'Lluvia, nieve o niebla': 'Rain, snow or fog', 'Más azul, más unidades pedidas': 'Bluer, more units ordered',
  'Planificación de la flota': 'Fleet schedule', 'Una fila por vehículo y una barra por viaje, con las paradas del conductor. Pulsa una barra para ver ese vehículo en el mapa.': 'One row per vehicle and one bar per trip, with the driver\'s stops. Click a bar to see that vehicle on the map.',
  'Conduciendo, viaje en plazo': 'Driving, trip on time', 'Viaje justo': 'Tight trip', 'Pausa o descanso del conductor': 'Driver break or rest', 'Esperando a que abra el cliente': 'Waiting for the customer to open',
  'Carga, descarga o repostaje': 'Loading, unloading or refuelling', 'Atasco, mal tiempo o incidencia': 'Traffic jam, bad weather or incident',
  'Comparativa de algoritmos': 'Algorithm comparison', 'Los tres algoritmos con el mismo escenario.': 'The three algorithms with the same scenario.',
  'Viajes del plan': 'Trips of the plan', 'Cada fila es un viaje de ida y vuelta desde Mataró. Pulsa una para verla en el mapa.': 'Each row is a round trip from Mataró. Click one to see it on the map.',
  'Viaje': 'Trip', 'Vehículo': 'Vehicle', 'Ruta': 'Route', 'Pedidos': 'Orders', 'Palés': 'Pallets', 'Peso': 'Weight', 'Carga': 'Load', 'Km': 'Km', 'Coste': 'Cost', 'Sale': 'Leaves', 'Vuelve': 'Returns', 'Margen mín.': 'Min. margin', 'Estado': 'Status',
  'Qué hay detrás del cálculo': 'What is behind the calculation',
  'Datos: base de datos del grupo en Supabase (pedidos, líneas, productos con su volumen y destinos). Distancias y tiempos por carretera: OpenRouteService (perfil camión), con datos de OpenStreetMap. Previsión del tiempo: Open-Meteo. Precio del gasóleo: Ministerio para la Transición Ecológica (geoportalgasolineras.es). Hora punta calibrada con el TomTom Traffic Index 2025. Mapa, imagen de satélite y trazado de las carreteras: Mapbox. Capas de datos: deck.gl. Provincias: IGN (es-atlas).': 'Data: the group database in Supabase (orders, lines, products with their volume, and destinations). Road distances and times: OpenRouteService (truck profile), with OpenStreetMap data. Weather forecast: Open-Meteo. Diesel price: Ministry for the Ecological Transition (geoportalgasolineras.es). Rush hour calibrated with the TomTom Traffic Index 2025. Map, satellite imagery and road shapes: Mapbox. Data layers: deck.gl. Provinces: IGN (es-atlas).',
  '@Mapa 3D de las rutas de reparto': '3D map of the delivery routes', '@Panel de navegación': 'Navigation panel', '@Secciones': 'Sections', '@Buscar pedido, p. ej. 42': 'Find an order, e.g. 42',
  '@Ciudad, provincia o nº de pedido': 'City, province or order number', '@Estado de la entrega': 'Delivery status', '@Modo': 'Mode', '@Algoritmo': 'Algorithm', '@Cerrar ficha': 'Close card',
  '@Controles del mapa': 'Map controls', '@Mostrar u ocultar el panel': 'Show or hide the panel', '@Panel': 'Panel', '@Acercar': 'Zoom in', '@Alejar': 'Zoom out', '@Ver toda la península': 'See the whole peninsula',
  '@Acercar a Cataluña (Mataró)': 'Zoom to Catalonia (Mataró)', '@Acercar a Mataró': 'Zoom to Mataró', '@Vista inclinada en 3D o vista desde arriba': 'Tilted 3D view or top view', '@Seguir al camión seleccionado': 'Follow the selected truck',
  '@Seguir camión': 'Follow truck', '@Capas del mapa': 'Map layers', '@Capas': 'Layers', '@Leyenda': 'Legend', '@Línea de tiempo': 'Timeline', '@Pausar': 'Pause', '@Reproducir': 'Play', '@Momento de la simulación': 'Simulation time',
  '@Velocidad de reproducción': 'Playback speed', '@Planificación de la flota': 'Fleet schedule', '@Idioma': 'Language'
};
function traducirHTML() {
  if (!EN) return;
  document.title = HTML_EN[document.title] || document.title;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.parentElement && /^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) continue;
    const t = n.nodeValue.replace(/\s+/g, ' ').trim();
    if (t && HTML_EN[t]) n.nodeValue = n.nodeValue.replace(n.nodeValue.trim(), HTML_EN[t]);
  }
  for (const el of document.querySelectorAll('[placeholder],[aria-label],[title],[alt]')) {
    for (const at of ['placeholder', 'aria-label', 'title', 'alt']) {
      const v = el.getAttribute(at);
      if (v && HTML_EN['@' + v]) el.setAttribute(at, HTML_EN['@' + v]);
    }
  }
}
traducirHTML();
for (const b of document.querySelectorAll('#idioma button')) {
  b.setAttribute('aria-pressed', String(b.dataset.lang === LANG));
  b.onclick = () => { if (b.dataset.lang === LANG) return; try { localStorage.setItem('iadelivery.lang', b.dataset.lang); } catch (e) {} const u = new URL(location.href); u.searchParams.delete('lang'); location.href = u.toString(); };
}

const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const nf3 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 3, minimumFractionDigits: 3 });
const eur = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const fDia = new Intl.DateTimeFormat(LOC, { weekday: 'short', day: 'numeric', month: 'short' });
const fHora = new Intl.DateTimeFormat(LOC, { hour: '2-digit', minute: '2-digit' });
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const ESTADO = { ok: L('En plazo', 'On time'), justo: L('Justo', 'Tight'), tarde: L('Fuera de plazo', 'Late') };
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
const nombreVeh = (v, n) => EN ? (n === 1 ? ({ trailer: 'trailer', rigido: 'rigid truck', furgoneta: 'van', homogeneo: 'truck' }[v.id] || tx(v.corto).toLowerCase()) : ({ trailer: 'trailers', rigido: 'rigid trucks', furgoneta: 'vans', homogeneo: 'trucks' }[v.id] || tx(v.corto).toLowerCase() + 's'))
  : n === 1 ? v.corto.toLowerCase() : ({ trailer: 'tráileres', rigido: 'rígidos', furgoneta: 'furgonetas', homogeneo: 'camiones' }[v.id] || v.corto.toLowerCase() + 's');
const stage = $('#stage'), tip = $('#tip');
new ResizeObserver(() => document.documentElement.style.setProperty('--hdr', $('.top').offsetHeight + 'px')).observe($('.top'));

const fechaDe = h => new Date(PLAN.esc.t0.getTime() + h * 3600e3);
const cuando = h => { const d = fechaDe(h); return `${fDia.format(d)}, ${fHora.format(d)}`; };
const horas = h => {
  const a = Math.abs(h), s = h < 0 ? '−' : '';
  if (a >= 48) return L(`${s}${nf1.format(a / 24)} días`, `${s}${nf1.format(a / 24)} days`);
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
  errorMapa(L('Falta tu token de Mapbox. Ábrelo en <code>config.js</code> y pega tu token público (empieza por <code>pk.</code>). El plan, la planificación y las tablas de abajo funcionan igualmente.', 'Your Mapbox token is missing. Open <code>config.js</code> and paste your public token (it starts with <code>pk.</code>). The plan, the schedule and the tables below still work.'));
} else if (!window.mapboxgl || !window.deck) {
  errorMapa(L('No se han cargado las librerías del mapa (carpeta <code>vendor</code>). El plan y las tablas de abajo funcionan igualmente.', 'The map libraries did not load (folder <code>vendor</code>). The plan and the tables below still work.'));
} else {
  mapboxgl.accessToken = CFG.MAPBOX_TOKEN;
  map = new mapboxgl.Map({
    container: contMapa,
    style: 'mapbox://styles/mapbox/standard',
    projection: 'mercator',
    center: [-3.4, 40.2], zoom: 5, pitch: 50, bearing: -10, maxPitch: 75,
    attributionControl: false, antialias: true, language: LANG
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
    if ((st === 401 || st === 403) && !estiloListo) errorMapa(L('Mapbox ha rechazado el token. Si le pusiste restricción de URL, abre la página exactamente en <code>http://localhost:8000</code> o añade esta dirección en console.mapbox.com.', 'Mapbox rejected the token. If it has a URL restriction, open the page exactly at <code>http://localhost:8000</code> or add this address at console.mapbox.com.'));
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
  const aviso = () => { $('#cargando').hidden = hechos >= faltan.length; $('#cargando').textContent = L(`Trazando carreteras con Mapbox: ${hechos} de ${faltan.length} viajes`, `Drawing roads with Mapbox: ${hechos} of ${faltan.length} trips`); };
  aviso();
  const trabajar = async () => {
    while (faltan.length && plan === PLAN) {
      const g = faltan.shift();
      try {
        const piernas = await CR.trazado(CFG.MAPBOX_TOKEN, g.puntos);
        if (plan === PLAN) { montarGeometria(g, piernas, true); versionSel++; }
      } catch (e) {
        if (!errorTrazado) { errorTrazado = true; mostrarError(L(`No se ha podido traer el trazado de las carreteras (${e.message}). Los viajes se dibujan en línea recta.`, `The road shapes could not be loaded (${e.message}). Trips are drawn as straight lines.`)); }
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
      let t = L(`Conduciendo hacia ${destino}`, `Driving to ${destino}`);
      if (tr.causa === 'trafico' && M.AREAS[tr.z]) t += tr.m >= 1.45 ? L(`. Retenciones en ${M.AREAS[tr.z].nombre}, hora punta`, `. Queues around ${M.AREAS[tr.z].nombre}, rush hour`) : L(`. Tráfico denso en ${M.AREAS[tr.z].nombre}`, `. Heavy traffic in ${M.AREAS[tr.z].nombre}`);
      else if (tr.causa === 'retencion' || tr.causa === 'obras') t += L(`. ${inc ? inc.texto : 'Incidencia'}: va un ${pct(tr.m)} % más lento`, `. ${inc ? tx(inc.texto) : 'Incident'}: ${pct(tr.m)}% slower`);
      else if (tr.causa && tr.m > 1.02) t += L(`. ${tr.causa[0].toUpperCase() + tr.causa.slice(1)} en la zona: va un ${pct(tr.m)} % más lento`, `. ${({ lluvia: 'Rain', nieve: 'Snow', niebla: 'Fog', viento: 'Strong wind' })[tr.causa] || tr.causa} in the area: ${pct(tr.m)}% slower`);
      return t;
    }
    case 'atasco': return L(`Parado en la cola de un accidente${inc ? ` (${inc.texto.toLowerCase()})` : ''}`, `Stopped in the queue of an accident${inc ? ` (${tx(inc.texto).toLowerCase()})` : ''}`);
    case 'desvio': return L(`Desvío por una carretera cortada${tr.km ? `: ${nf0.format(tr.km)} km más` : ''}`, `Detour around a closed road${tr.km ? `: ${nf0.format(tr.km)} km more` : ''}`);
    case 'pausa': return L('Pausa obligatoria de 45 min: lleva 4,5 h conduciendo', 'Compulsory 45-min break after 4.5 h of driving');
    case 'descanso': return tr.semanal ? L('Descanso semanal de 45 h', 'Weekly rest of 45 h') : tr.reducido ? L('Descanso diario reducido de 9 h', 'Reduced daily rest of 9 h') : L('Descanso diario de 11 h', 'Daily rest of 11 h');
    case 'espera': return tr.cliente ? L(`Esperando a que abra el cliente (${cuando(tr.abre)})${tr.descanso ? '; el conductor descansa mientras' : ''}`, `Waiting for the customer to open (${cuando(tr.abre)})${tr.descanso ? '; the driver rests meanwhile' : ''}`) : L('Esperando', 'Waiting');
    case 'descarga': return L(`Descargando${tr.pales ? ` ${plural(tr.pales, 'palé', 'palés')}` : ''} en ${destino}`, `Unloading${tr.pales ? ` ${plural(tr.pales, 'pallet', 'pallets')}` : ''} in ${destino}`);
    case 'repostaje': return L(`Repostando gasóleo${tr.precio ? ` a ${nf3.format(tr.precio)} €/L en ${tr.provincia}` : ''}`, `Refuelling diesel${tr.precio ? ` at ${nf3.format(tr.precio)} €/L in ${tr.provincia}` : ''}`);
    default: return tr.tipo;
  }
}
function estadoCamion(c, t) {
  const v = c.viajes.find(v => t >= v.sim.inicioH && t <= v.sim.finH);
  if (!v) {
    const sig = c.viajes.find(v => v.sim.inicioH > t);
    const cm = sig?.cargaMuelle;
    if (cm && cm.muelle && t >= cm.ini && t <= cm.fin) return { enBase: true, texto: L(`Cargando ${plural(sig.sim.carga.pales, 'palé', 'palés')} en el muelle ${cm.muelle} de Mataró, sale ${cuando(sig.sim.inicioH)}`, `Loading ${plural(sig.sim.carga.pales, 'pallet', 'pallets')} at dock ${cm.muelle} in Mataró, leaves ${cuando(sig.sim.inicioH)}`), v: null, sig, cargando: true };
    return { enBase: true, texto: sig ? L(`En Mataró, sale ${cuando(sig.sim.inicioH)}`, `In Mataró, leaves ${cuando(sig.sim.inicioH)}`) : L('En Mataró, ruta terminada', 'In Mataró, route finished'), v: null, sig };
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
const TIPO_INC = { accidente: L('Accidente', 'Accident'), retencion: L('Retención', 'Traffic jam'), obras: L('Obras', 'Road works'), corte: L('Carretera cortada', 'Closed road') };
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
  const q = { lluvia: L(`Lluvia de ${nf1.format(w.p)} mm/h`, `Rain of ${nf1.format(w.p)} mm/h`), nieve: L(`Nieve, ${nf1.format(w.s)} cm/h`, `Snow, ${nf1.format(w.s)} cm/h`), niebla: L(`Niebla, visibilidad de ${nf0.format(w.v)} m`, `Fog, visibility ${nf0.format(w.v)} m`), viento: L(`Rachas de ${nf0.format(w.g)} km/h`, `Gusts of ${nf0.format(w.g)} km/h`) }[w.causa] || L('Mal tiempo', 'Bad weather');
  return q + (w.temp != null ? `, ${nf0.format(w.temp)} °C` : '');
}
function tipDe(h) {
  if (h.tipo === 'met') {
    const w = cacheMeteo.datos.find(x => x.k === h.id); if (!w) return '';
    return L(`<b>${esc(w.n)}: ${esc(w.causa)}</b><div>${esc(textoTiempo(w))}.</div><div>Los camiones van un ${nf0.format((w.f - 1) * 100)} % más lentos por aquí.</div><div class="muted">Previsión ${esc(PLAN.kpi.meteo || '')}</div>`, `<b>${esc(w.n)}: ${esc(({ lluvia: 'rain', nieve: 'snow', niebla: 'fog', viento: 'wind' })[w.causa] || w.causa)}</b><div>${esc(textoTiempo(w))}.</div><div>Trucks are ${nf0.format((w.f - 1) * 100)}% slower here.</div><div class="muted">Forecast ${esc(tx(PLAN.kpi.meteo || ''))}</div>`);
  }
  if (h.tipo === 'inc') {
    const inc = PLAN.incidencias.find(x => x.id === h.id); if (!inc) return '';
    const f = faseInc(inc, simT);
    return L(`<b>${esc(TIPO_INC[inc.tipo])}</b><div>${esc(inc.texto)}, ${esc(inc.lugar)}.</div><div class="muted">${f === 'activa' ? 'Activa ahora' : f === 'futura' ? 'Empieza ' + esc(cuando(inc.t0)) : 'Ya terminó'}. ${inc.afectados.length ? `Afecta a ${plural(inc.afectados.length, 'viaje', 'viajes')}.` : 'No afecta a ningún camión.'} Pulsa para ver más.</div>`, `<b>${esc(TIPO_INC[inc.tipo])}</b><div>${esc(tx(inc.texto))}, ${esc(tx(inc.lugar))}.</div><div class="muted">${f === 'activa' ? 'Active now' : f === 'futura' ? 'Starts ' + esc(cuando(inc.t0)) : 'Already over'}. ${inc.afectados.length ? `Affects ${plural(inc.afectados.length, 'trip', 'trips')}.` : 'It does not affect any truck.'} Click to see more.</div>`);
  }
  if (h.tipo === 'area') {
    const a = estadoAreas(simT)[h.id], extra = Math.round((a.m - 1) * 100);
    return L(`<b>${esc(a.nombre)}: ${a.nivel > 0.55 ? 'hora punta' : 'tráfico denso'}</b><div>Cruzar el área cuesta un ${extra} % más de tiempo ahora mismo.</div><div class="muted">Según la hora y el día de la semana</div>`, `<b>${esc(a.nombre)}: ${a.nivel > 0.55 ? 'rush hour' : 'heavy traffic'}</b><div>Crossing the area takes ${extra}% more time right now.</div><div class="muted">Based on the time and the day of the week</div>`);
  }
  if (h.tipo === 'camion') { const o = camVis.find(o => o.c.id === h.id); return L(`<b>${esc(o?.c.veh.corto || 'Vehículo')} ${esc(h.id)}</b><div>${esc(o?.st?.texto || '')}</div><div class="muted">Pulsa para ver su ruta</div>`, `<b>${esc(tx(o?.c.veh.corto || 'Vehículo'))} ${esc(h.id)}</b><div>${esc(o?.st?.texto || '')}</div><div class="muted">Click to see its route</div>`); }
  if (h.tipo === 'dest') {
    const d = destList[destIdx.get(h.id)];
    const est = { pend: L('Pendiente', 'Pending'), ok: L('Entregado', 'Delivered'), tarde: L('Fuera de plazo', 'Late') }[d.estado];
    return L(`<b>${esc(d.nodo.ciudad)}, ${esc(d.nodo.prov || '')}</b><div>${plural(d.entregas.length, 'pedido', 'pedidos')}, ${nf0.format(d.u)} uds</div><div class="st"><span class="ic ${d.estado}"></span>${est}${d.estado === 'pend' ? `, llega ${esc(cuando(Math.max(...d.entregas.map(e => e.llegadaH))))}` : ''}</div>`, `<b>${esc(d.nodo.ciudad)}, ${esc(d.nodo.prov || '')}</b><div>${plural(d.entregas.length, 'order', 'orders')}, ${nf0.format(d.u)} units</div><div class="st"><span class="ic ${d.estado}"></span>${est}${d.estado === 'pend' ? `, arrives ${esc(cuando(Math.max(...d.entregas.map(e => e.llegadaH))))}` : ''}</div>`);
  }
  const o = PROV.get(h.id), s = o?.stats;
  return L(`<b>${esc(h.id)}</b><div>${s?.ents.length ? `${plural(s.ents.length, 'pedido', 'pedidos')}, ${nf0.format(s.u)} uds` : 'Sin pedidos en este escenario'}</div><div class="muted">Pulsa para ver la provincia</div>`, `<b>${esc(h.id)}</b><div>${s?.ents.length ? `${plural(s.ents.length, 'order', 'orders')}, ${nf0.format(s.u)} units` : 'No orders in this scenario'}</div><div class="muted">Click to see the province</div>`);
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
      if (h && innerWidth <= 860) mostrarTip(tipDe(h).replace(/<div class="muted">Pulsa[^<]*<\/div>/, '') + L('<div class="muted">Ficha completa debajo del mapa</div>', '<div class="muted">Full card below the map</div>'), pt);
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
  const ret = p.retrasoH > 1 / 60 ? L(`<div class="muted">${esc(horas(p.retrasoH))} tarde sobre el plan</div>`, `<div class="muted">${esc(horas(p.retrasoH))} later than planned</div>`) : '';
  return L(`<div class="stop"><span class="ic ${cls}"></span>
    <div><button class="lk" type="button" data-go="dest:${p.nodo.dest}">${esc(p.nodo.ciudad)}</button>, ${esc(p.nodo.prov || '')}<div class="muted">Pedido ${esc(p.nodo.id)}, ${plural(p.nodo.pales, 'palé', 'palés')}, ${nf0.format(p.nodo.kg)} kg${conCamion ? `, <button class="lk" type="button" data-go="camion:${p.camion}">vehículo ${p.camion}</button>` : ''}</div></div>
    <div class="t">${esc(cuando(p.llegadaH))}<div class="muted">${p.aTiempo ? 'margen ' + esc(horas(p.margenH)) : 'tarde ' + esc(horas(-p.margenH))}</div>${ret}</div></div>`, `<div class="stop"><span class="ic ${cls}"></span>
    <div><button class="lk" type="button" data-go="dest:${p.nodo.dest}">${esc(p.nodo.ciudad)}</button>, ${esc(p.nodo.prov || '')}<div class="muted">Order ${esc(p.nodo.id)}, ${plural(p.nodo.pales, 'pallet', 'pallets')}, ${nf0.format(p.nodo.kg)} kg${conCamion ? `, <button class="lk" type="button" data-go="camion:${p.camion}">vehicle ${p.camion}</button>` : ''}</div></div>
    <div class="t">${esc(cuando(p.llegadaH))}<div class="muted">${p.aTiempo ? 'margin ' + esc(horas(p.margenH)) : 'late ' + esc(horas(-p.margenH))}</div>${ret}</div></div>`);
}
/** Resumen de las paradas obligatorias y esperas de un viaje. */
function paradasConductor(sim) {
  const out = [];
  if (sim.pausas) out.push(L(`<span><i class="sw" style="background:var(--good);opacity:.4"></i>${plural(sim.pausas, 'pausa', 'pausas')} de 45 min</span>`, `<span><i class="sw" style="background:var(--good);opacity:.4"></i>${plural(sim.pausas, 'break', 'breaks')} of 45 min</span>`));
  if (sim.descansos) out.push(`<span><i class="sw" style="background:var(--good);opacity:.25"></i>${L(`${plural(sim.descansos, 'descanso', 'descansos')} diario${sim.descansos === 1 ? '' : 's'}`, plural(sim.descansos, 'daily rest', 'daily rests'))}${sim.reducidos ? L(` (${sim.reducidos} reducido${sim.reducidos === 1 ? '' : 's'} de 9 h)`, ` (${sim.reducidos} reduced to 9 h)`) : ''}</span>`);
  if (sim.extendidos) out.push(L(`<span>${plural(sim.extendidos, 'día', 'días')} de 10 h</span>`, `<span>${plural(sim.extendidos, 'day', 'days')} of 10 h</span>`));
  if (sim.repostajes.length) out.push(`<span><i class="sw" style="background:var(--ink)"></i>${L(plural(sim.repostajes.length, 'repostaje', 'repostajes'), plural(sim.repostajes.length, 'refuelling stop', 'refuelling stops'))}</span>`);
  if (sim.esperasCliente) out.push(L(`<span><i class="ic esp"></i>${plural(sim.esperasCliente, 'espera', 'esperas')} al cliente</span>`, `<span><i class="ic esp"></i>${plural(sim.esperasCliente, 'wait', 'waits')} at the customer</span>`));
  return out.length ? `<div class="paradas">${out.join('')}</div>` : '';
}
function perdidas(sim) {
  const t = [];
  if (sim.horasTrafico >= 1 / 60) t.push(L(`${horas(sim.horasTrafico)} en atascos`, `${horas(sim.horasTrafico)} in traffic jams`));
  if (sim.horasMeteo >= 1 / 60) t.push(L(`${horas(sim.horasMeteo)} por el tiempo`, `${horas(sim.horasMeteo)} because of the weather`));
  if (sim.horasIncid >= 1 / 60) t.push(L(`${horas(sim.horasIncid)} por incidencias`, `${horas(sim.horasIncid)} because of incidents`));
  return t.length ? L('Pierde ', 'Loses ') + t.join(', ') + '.' : '';
}
function fichaCamion(id) {
  const c = PLAN.camiones.find(c => c.id === id);
  const km = c.viajes.reduce((s, v) => s + v.sim.km, 0), coste = c.viajes.reduce((s, v) => s + v.coste.total, 0);
  const veh = c.veh, real = PLAN.P.costes !== 'km';
  return L(`<span class="sign" style="font-size:20px">Vehículo ${esc(id)}</span>
  <div class="kick" style="margin-top:8px"><b style="color:var(--ink)">${esc(veh.nombre)}</b>. ${esc(veh.modelo)}.${PLAN.P.flota === 'tipos' ? ` Lleva ${veh.pales} palés o ${nf0.format(veh.kg)} kg.` : ''}</div>
  <div class="kick" id="fEstado" style="margin-top:4px;color:var(--ink);font-weight:600"></div>
  <div class="prog"><i id="fProg" style="width:0"></i></div>
  <div class="stats"><div><b>${c.viajes.length}</b><span>${c.viajes.length === 1 ? 'viaje' : 'viajes'}</span></div><div><b>${nf0.format(km)}</b><span>km</span></div><div><b>${eur.format(coste)}</b><span>coste${real ? ' sin el vehículo' : ''}</span></div></div>
  <div class="acts"><button class="btn prim" type="button" data-act="seguir">Seguir vehículo</button><button class="btn" type="button" data-act="centrar">Ver ruta completa</button></div>`, `<span class="sign" style="font-size:20px">Vehicle ${esc(id)}</span>
  <div class="kick" style="margin-top:8px"><b style="color:var(--ink)">${esc(tx(veh.nombre))}</b>. ${esc(tx(veh.modelo))}.${PLAN.P.flota === 'tipos' ? ` Carries ${veh.pales} pallets or ${nf0.format(veh.kg)} kg.` : ''}</div>
  <div class="kick" id="fEstado" style="margin-top:4px;color:var(--ink);font-weight:600"></div>
  <div class="prog"><i id="fProg" style="width:0"></i></div>
  <div class="stats"><div><b>${c.viajes.length}</b><span>${c.viajes.length === 1 ? 'trip' : 'trips'}</span></div><div><b>${nf0.format(km)}</b><span>km</span></div><div><b>${eur.format(coste)}</b><span>cost${real ? ' without the vehicle' : ''}</span></div></div>
  <div class="acts"><button class="btn prim" type="button" data-act="seguir">Follow vehicle</button><button class="btn" type="button" data-act="centrar">Show full route</button></div>`) +
  c.viajes.map(v => {
    const cg = v.sim.carga, dif = v.sim.finH - v.plan.finH;
    const carga = PLAN.P.flota === 'tipos' ? L(`${plural(cg.pales, 'palé', 'palés')} y ${nf0.format(cg.kg)} kg (${nf0.format(v.ocupacion * 100)} % de carga)`, `${plural(cg.pales, 'pallet', 'pallets')} and ${nf0.format(cg.kg)} kg (${nf0.format(v.ocupacion * 100)}% loaded)`) : L(`${nf0.format(cg.u)} uds (${nf0.format(v.ocupacion * 100)} % de carga)`, `${nf0.format(cg.u)} units (${nf0.format(v.ocupacion * 100)}% loaded)`);
    const cm = v.cargaMuelle?.muelle ? L(` Carga en el muelle ${v.cargaMuelle.muelle} desde ${esc(cuando(v.cargaMuelle.ini))}${v.esperaMuelle ? `; la cola del muelle le retrasa ${esc(horas(v.esperaMuelle))}` : ''}.`, ` Loads at dock ${v.cargaMuelle.muelle} from ${esc(cuando(v.cargaMuelle.ini))}${v.esperaMuelle ? `; the dock queue delays it ${esc(horas(v.esperaMuelle))}` : ''}.`) : '';
    const incs = v.sim.incidencias.map(x => { const inc = PLAN.incidencias.find(i => i.id === x.id); return inc ? `<div class="stop" style="border-top:0;padding:2px 0"><span class="ic inc"></span><div><button class="lk" type="button" data-go="inc:${inc.id}">${esc(TIPO_INC[inc.tipo])}</button> ${esc(tx(inc.lugar))}</div><div class="t">+${esc(horas(x.h))}</div></div>` : ''; }).join('');
    const co = v.coste;
    const costeTxt = real ? L(`Gasóleo ${eur.format(co.gasoleo + co.frio)} (${nf0.format(co.litros)} L), conductor ${eur.format(co.conductor)}, dietas ${eur.format(co.dietas)}, mantenimiento ${eur.format(co.mantenimiento)}${co.peajes ? `, peajes ${eur.format(co.peajes)}` : ''}. ${nf0.format(co.co2)} kg de CO₂.`, `Diesel ${eur.format(co.gasoleo + co.frio)} (${nf0.format(co.litros)} L), driver ${eur.format(co.conductor)}, allowances ${eur.format(co.dietas)}, maintenance ${eur.format(co.mantenimiento)}${co.peajes ? `, tolls ${eur.format(co.peajes)}` : ''}. ${nf0.format(co.co2)} kg of CO₂.`) : L(`${eur.format(co.total)} a ${nf1.format(PLAN.P.costeKm)} €/km.`, `${eur.format(co.total)} at €${nf1.format(PLAN.P.costeKm)}/km.`);
    return L(`<div class="trip"><h3><span>Viaje ${v.num}</span><span class="st small"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</span></h3>
    <div class="meta">Sale ${esc(cuando(v.sim.inicioH))}, vuelve ${esc(cuando(v.sim.finH))}${Math.abs(dif) > 1 / 60 ? ` (${dif > 0 ? esc(horas(dif)) + ' más tarde' : esc(horas(-dif)) + ' antes'} que en el plan)` : ''}. ${carga}, ${nf0.format(v.sim.km)} km${v.sim.kmDesvio ? ` (${nf0.format(v.sim.kmDesvio)} de desvío)` : ''}.${cm} ${esc(perdidas(v.sim))}</div>
    ${paradasConductor(v.sim)}${incs}
    <div class="meta">${costeTxt}</div>
    ${v.paradas.map(p => lineaParada(p, false)).join('')}</div>`, `<div class="trip"><h3><span>Trip ${v.num}</span><span class="st small"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</span></h3>
    <div class="meta">Leaves ${esc(cuando(v.sim.inicioH))}, returns ${esc(cuando(v.sim.finH))}${Math.abs(dif) > 1 / 60 ? ` (${dif > 0 ? esc(horas(dif)) + ' later' : esc(horas(-dif)) + ' earlier'} than planned)` : ''}. ${carga}, ${nf0.format(v.sim.km)} km${v.sim.kmDesvio ? ` (${nf0.format(v.sim.kmDesvio)} of detour)` : ''}.${cm} ${esc(perdidas(v.sim))}</div>
    ${paradasConductor(v.sim)}${incs}
    <div class="meta">${costeTxt}</div>
    ${v.paradas.map(p => lineaParada(p, false)).join('')}</div>`);
  }).join('');
}
function fichaIncidencia(id) {
  const inc = PLAN.incidencias.find(x => x.id === id);
  if (!inc) return '';
  const f = faseInc(inc, simT);
  const efecto = { accidente: L(`Retención parada de hasta ${horas(inc.retraso)} mientras dura`, `Stopped queue of up to ${horas(inc.retraso)} while it lasts`), retencion: L(`El tráfico va ${nf1.format(inc.factor)} veces más lento en unos ${nf0.format(inc.radio * 2)} km`, `Traffic is ${nf1.format(inc.factor)} times slower over about ${nf0.format(inc.radio * 2)} km`), obras: L(`El paso es un ${nf0.format((inc.factor - 1) * 100)} % más lento`, `Traffic is ${nf0.format((inc.factor - 1) * 100)}% slower`), corte: L(`Desvío de ${nf0.format(inc.desvioKm)} km por otras carreteras`, `Detour of ${nf0.format(inc.desvioKm)} km on other roads`) }[inc.tipo];
  const cuandoTxt = inc.tipo === 'obras' ? L('Durante todo el reparto', 'During the whole delivery') : L(`De ${cuando(inc.t0)} a ${cuando(inc.t1)}`, `From ${cuando(inc.t0)} to ${cuando(inc.t1)}`);
  return L(`<span class="sign" style="font-size:20px;background:var(--crit)">${esc(TIPO_INC[inc.tipo])}</span>
  <div class="kick" style="margin-top:8px"><b style="color:var(--ink)">${esc(inc.texto)}</b>, ${esc(inc.lugar)}.</div>
  <div class="small">${esc(cuandoTxt)}. ${esc(efecto)}.</div>
  <div class="small st" style="margin-top:4px"><span class="ic ${f === 'activa' ? 'tarde' : 'pend'}"></span>${f === 'activa' ? 'Activa ahora' : f === 'futura' ? 'Todavía no ha empezado' : 'Ya terminó'}</div>
  <h3 style="margin-top:14px">Vehículos afectados</h3>
  ${inc.afectados.length ? inc.afectados.map(a => `<div class="stop"><span class="ic inc"></span><div><button class="lk" type="button" data-go="camion:${a.camion}">Vehículo ${a.camion}</button>, viaje ${a.viaje}</div><div class="t">+${esc(horas(a.h))}</div></div>`).join('') : '<p class="small muted">Ningún camión pasa por aquí mientras dura.</p>'}
  <p class="small muted" style="margin-top:8px">${inc.manual ? 'La has puesto tú en el mapa.' : 'Imprevista: el plan no la conocía, por eso los camiones salen a su hora y se la encuentran en ruta.'}</p>
  <div class="acts">${inc.tipo !== 'obras' ? `<button class="btn" type="button" data-act="ir" data-h="${Math.max(0, inc.t0).toFixed(2)}">Ir al momento</button>` : ''}<button class="btn" type="button" data-act="centrar">Ver en el mapa</button>${inc.manual ? '<button class="btn" type="button" data-act="quitar">Quitar el corte</button>' : ''}</div>`, `<span class="sign" style="font-size:20px;background:var(--crit)">${esc(TIPO_INC[inc.tipo])}</span>
  <div class="kick" style="margin-top:8px"><b style="color:var(--ink)">${esc(tx(inc.texto))}</b>, ${esc(tx(inc.lugar))}.</div>
  <div class="small">${esc(cuandoTxt)}. ${esc(efecto)}.</div>
  <div class="small st" style="margin-top:4px"><span class="ic ${f === 'activa' ? 'tarde' : 'pend'}"></span>${f === 'activa' ? 'Active now' : f === 'futura' ? 'Not started yet' : 'Already over'}</div>
  <h3 style="margin-top:14px">Affected vehicles</h3>
  ${inc.afectados.length ? inc.afectados.map(a => `<div class="stop"><span class="ic inc"></span><div><button class="lk" type="button" data-go="camion:${a.camion}">Vehicle ${a.camion}</button>, trip ${a.viaje}</div><div class="t">+${esc(horas(a.h))}</div></div>`).join('') : '<p class="small muted">No truck passes here while it lasts.</p>'}
  <p class="small muted" style="margin-top:8px">${inc.manual ? 'You placed it on the map.' : 'Unexpected: the plan did not know it, so the trucks leave on time and find it on the road.'}</p>
  <div class="acts">${inc.tipo !== 'obras' ? `<button class="btn" type="button" data-act="ir" data-h="${Math.max(0, inc.t0).toFixed(2)}">Go to that moment</button>` : ''}<button class="btn" type="button" data-act="centrar">Show on the map</button>${inc.manual ? '<button class="btn" type="button" data-act="quitar">Remove the closure</button>' : ''}</div>`);
}
function fichaProvincia(n) {
  const o = PROV.get(n), s = o.stats;
  if (!s.ents.length) return L(`<span class="sign" style="font-size:20px">${esc(n)}</span><p class="kick" style="margin-top:10px">Esta provincia no tiene pedidos en el escenario actual. Activa la capa de centros de clientes (botón de capas) para ver dónde tienen almacén los clientes.</p><div class="acts"><button class="btn" type="button" data-act="centrar">Acercar</button></div>`, `<span class="sign" style="font-size:20px">${esc(n)}</span><p class="kick" style="margin-top:10px">This province has no orders in the current scenario. Turn on the customer sites layer (layers button) to see where customers have warehouses.</p><div class="acts"><button class="btn" type="button" data-act="centrar">Zoom in</button></div>`);
  const prim = Math.min(...s.ents.map(e => e.llegadaH)), ult = Math.max(...s.ents.map(e => e.llegadaH));
  const tarde = s.ents.filter(e => !e.aTiempo).length, mm = Math.min(...s.ents.map(e => e.margenH));
  const ents = s.ents.slice().sort((a, b) => a.llegadaH - b.llegadaH);
  return L(`<span class="sign" style="font-size:20px">${esc(n)}</span>
  <div class="kick" style="margin-top:8px">${plural(s.ds.length, 'punto de entrega', 'puntos de entrega')}, ${plural(s.camiones.length, 'camión', 'camiones')} la atienden</div>
  <div class="stats"><div><b>${s.ents.length}</b><span>pedidos</span></div><div><b>${nf0.format(s.u)}</b><span>unidades</span></div><div><b>${eur.format(s.imp)}</b><span>importe</span></div></div>
  <div class="small">Primera entrega ${esc(cuando(prim))}, última ${esc(cuando(ult))}.</div>
  <div class="small st" style="margin-top:4px"><span class="ic ${tarde ? 'tarde' : mm < 6 ? 'justo' : 'ok'}"></span>${tarde ? `${tarde} fuera de plazo` : `Todo en plazo, margen mínimo ${esc(horas(mm))}`}</div>
  <div class="acts">${s.camiones.map(c => `<button class="chip" type="button" data-go="camion:${c}">${cod(c)}</button>`).join('')}</div>
  <h3 style="margin-top:14px">Entregas</h3>${ents.map(e => lineaParada(e, true)).join('')}
  <div class="acts"><button class="btn" type="button" data-act="centrar">Encuadrar provincia</button></div>`, `<span class="sign" style="font-size:20px">${esc(n)}</span>
  <div class="kick" style="margin-top:8px">${plural(s.ds.length, 'delivery point', 'delivery points')}, served by ${plural(s.camiones.length, 'truck', 'trucks')}</div>
  <div class="stats"><div><b>${s.ents.length}</b><span>orders</span></div><div><b>${nf0.format(s.u)}</b><span>units</span></div><div><b>${eur.format(s.imp)}</b><span>value</span></div></div>
  <div class="small">First delivery ${esc(cuando(prim))}, last ${esc(cuando(ult))}.</div>
  <div class="small st" style="margin-top:4px"><span class="ic ${tarde ? 'tarde' : mm < 6 ? 'justo' : 'ok'}"></span>${tarde ? `${tarde} late` : `All on time, smallest margin ${esc(horas(mm))}`}</div>
  <div class="acts">${s.camiones.map(c => `<button class="chip" type="button" data-go="camion:${c}">${cod(c)}</button>`).join('')}</div>
  <h3 style="margin-top:14px">Deliveries</h3>${ents.map(e => lineaParada(e, true)).join('')}
  <div class="acts"><button class="btn" type="button" data-act="centrar">Frame the province</button></div>`);
}
function fichaDestino(id) {
  const d = destList[destIdx.get(id)];
  const i = d.info || {};
  return L(`<span class="sign" style="font-size:20px">${esc(d.nodo.ciudad)}</span>
  <div class="kick" style="margin-top:8px">${esc(i.dir || '')}${i.cp ? `, ${esc(i.cp)}` : ''}, <button class="lk" type="button" data-go="prov:${esc(d.nodo.prov || '')}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">${esc(d.nodo.prov || '')}</button></div>
  <div class="stats"><div><b>${d.entregas.length}</b><span>${d.entregas.length === 1 ? 'pedido' : 'pedidos'}</span></div><div><b>${nf0.format(d.u)}</b><span>unidades</span></div><div><b>${eur.format(d.imp)}</b><span>importe</span></div></div>
  <div class="small st" id="fDestEst"></div>
  <div class="small" style="margin-top:4px">${PLAN.P.horarios === 'reales' ? 'Recibe mercancía: ' + esc(M.horarioDe(d.dest).nombre.toLowerCase()) + '.' : 'Recibe a cualquier hora.'}</div>
  ${d.entregas.map(e => `<div class="trip"><h3><span>Pedido ${esc(e.nodo.id)}</span><span class="st small"><span class="ic ${e.aTiempo ? (e.margenH < 6 ? 'justo' : 'ok') : 'tarde'}"></span>${e.aTiempo ? 'En plazo' : 'Fuera de plazo'}</span></h3>
    <div class="meta">${esc(DATA.clientes?.[e.nodo.cli] || `Cliente ${e.nodo.cli}`)}, ${nf0.format(e.nodo.u)} uds en ${plural(e.nodo.pales, 'palé', 'palés')} (${nf1.format(e.nodo.m3)} m³, ${nf0.format(e.nodo.kg)} kg), ${eur.format(e.nodo.imp || 0)}</div>
    <div class="stop" style="border-top:0"><span></span><div>Llega en el <button class="lk" type="button" data-go="camion:${e.camion}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">vehículo ${e.camion}</button>, viaje ${e.viaje}${e.retrasoH > 1 / 60 ? `<div class="muted">El plan decía ${esc(cuando(e.llegadaPlanH))}: ${esc(horas(e.retrasoH))} de retraso por incidencias</div>` : ''}</div><div class="t">${esc(cuando(e.llegadaH))}</div></div>
    <div class="stop"><span></span><div>Fecha límite de entrega<div class="muted">caduca ${esc(cuando(e.nodo.caducaH))}</div></div><div class="t">${esc(cuando(e.nodo.limiteH))}<div class="muted">${e.aTiempo ? 'margen ' + esc(horas(e.margenH)) : 'tarde ' + esc(horas(-e.margenH))}</div></div></div>
    <div class="acts"><button class="btn" type="button" data-act="ir" data-h="${(e.llegadaH - 0.3).toFixed(2)}">Ver la llegada</button></div></div>`).join('')}`, `<span class="sign" style="font-size:20px">${esc(d.nodo.ciudad)}</span>
  <div class="kick" style="margin-top:8px">${esc(i.dir || '')}${i.cp ? `, ${esc(i.cp)}` : ''}, <button class="lk" type="button" data-go="prov:${esc(d.nodo.prov || '')}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">${esc(d.nodo.prov || '')}</button></div>
  <div class="stats"><div><b>${d.entregas.length}</b><span>${d.entregas.length === 1 ? 'order' : 'orders'}</span></div><div><b>${nf0.format(d.u)}</b><span>units</span></div><div><b>${eur.format(d.imp)}</b><span>value</span></div></div>
  <div class="small st" id="fDestEst"></div>
  <div class="small" style="margin-top:4px">${PLAN.P.horarios === 'reales' ? 'Receives goods: ' + esc(tx(M.horarioDe(d.dest).nombre).toLowerCase()) + '.' : 'Receives at any time.'}</div>
  ${d.entregas.map(e => `<div class="trip"><h3><span>Order ${esc(e.nodo.id)}</span><span class="st small"><span class="ic ${e.aTiempo ? (e.margenH < 6 ? 'justo' : 'ok') : 'tarde'}"></span>${e.aTiempo ? 'On time' : 'Late'}</span></h3>
    <div class="meta">${esc(DATA.clientes?.[e.nodo.cli] || `Customer ${e.nodo.cli}`)}, ${nf0.format(e.nodo.u)} units in ${plural(e.nodo.pales, 'pallet', 'pallets')} (${nf1.format(e.nodo.m3)} m³, ${nf0.format(e.nodo.kg)} kg), ${eur.format(e.nodo.imp || 0)}</div>
    <div class="stop" style="border-top:0"><span></span><div>Arrives in <button class="lk" type="button" data-go="camion:${e.camion}" style="all:unset;cursor:pointer;color:var(--sign);font-weight:600">vehicle ${e.camion}</button>, trip ${e.viaje}${e.retrasoH > 1 / 60 ? `<div class="muted">The plan said ${esc(cuando(e.llegadaPlanH))}: ${esc(horas(e.retrasoH))} late because of incidents</div>` : ''}</div><div class="t">${esc(cuando(e.llegadaH))}</div></div>
    <div class="stop"><span></span><div>Delivery deadline<div class="muted">expires ${esc(cuando(e.nodo.caducaH))}</div></div><div class="t">${esc(cuando(e.nodo.limiteH))}<div class="muted">${e.aTiempo ? 'margin ' + esc(horas(e.margenH)) : 'late ' + esc(horas(-e.margenH))}</div></div></div>
    <div class="acts"><button class="btn" type="button" data-act="ir" data-h="${(e.llegadaH - 0.3).toFixed(2)}">See the arrival</button></div></div>`).join('')}`);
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
    const txt = { pend: L('Pendiente de entrega', 'Waiting for delivery'), ok: L('Entregado', 'Delivered'), tarde: L('Fuera de plazo', 'Late') }[d.estado];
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
  $('#provSub').textContent = L(`${ps.length} provincias con pedidos, ordenadas por unidades. ${sin} sin pedidos; también puedes pulsarlas en el mapa.`, `${ps.length} provinces with orders, sorted by units. ${sin} without orders; you can also click them on the map.`);
  $('#lProv').innerHTML = ps.map(o => {
    const s = o.stats, est = s.ents.some(e => !e.aTiempo) ? 'tarde' : Math.min(...s.ents.map(e => e.margenH)) < 6 ? 'justo' : 'ok';
    const hechas = s.ents.filter(e => e.llegadaH <= simT).length;
    return L(`<li><button type="button" data-k="prov:${esc(o.n)}"><span class="ic ${est}"></span><span class="n">${esc(o.n)}</span><span class="r">${nf0.format(s.u)} uds</span>
      <span class="sub">${plural(s.ents.length, 'pedido', 'pedidos')}, ${hechas} ${hechas === 1 ? 'entregado' : 'entregados'}, ${plural(s.camiones.length, 'camión', 'camiones')}</span>
      <span class="bar"><i style="width:${(s.u / maxUProv * 100).toFixed(1)}%"></i></span></button></li>`, `<li><button type="button" data-k="prov:${esc(o.n)}"><span class="ic ${est}"></span><span class="n">${esc(o.n)}</span><span class="r">${nf0.format(s.u)} units</span>
      <span class="sub">${plural(s.ents.length, 'order', 'orders')}, ${hechas} delivered, ${plural(s.camiones.length, 'truck', 'trucks')}</span>
      <span class="bar"><i style="width:${(s.u / maxUProv * 100).toFixed(1)}%"></i></span></button></li>`);
  }).join('');
  enlazarLista($('#lProv'));
}
function listaEntregas() {
  const q = $('#qDest').value.trim().toLowerCase(), f = document.querySelector('input[name=fe]:checked').value;
  const ds = destList.filter(d => (f === 'todas' || d.estado === f) && (!q || `${d.nodo.ciudad} ${d.nodo.prov} ${d.entregas.map(e => e.nodo.id).join(' ')}`.toLowerCase().includes(q)))
    .sort((a, b) => Math.min(...a.entregas.map(e => e.llegadaH)) - Math.min(...b.entregas.map(e => e.llegadaH)));
  $('#destSub').textContent = L(`${plural(ds.length, 'punto de entrega', 'puntos de entrega')} de ${destList.length}, por hora de llegada.`, `${plural(ds.length, 'delivery point', 'delivery points')} of ${destList.length}, by arrival time.`);
  $('#lDest').innerHTML = ds.length ? ds.map(d => L(`<li><button type="button" data-k="dest:${d.dest}"><span class="ic ${d.estado}"></span><span class="n">${esc(d.nodo.ciudad)}</span><span class="r">${esc(cuando(Math.max(...d.entregas.map(e => e.llegadaH))))}</span>
    <span class="sub">${esc(d.nodo.prov || '')}, pedido ${d.entregas.map(e => esc(e.nodo.id)).join(' y ')}, ${nf0.format(d.u)} uds, camión ${[...new Set(d.entregas.map(e => e.camion))].join(', ')}</span></button></li>`, `<li><button type="button" data-k="dest:${d.dest}"><span class="ic ${d.estado}"></span><span class="n">${esc(d.nodo.ciudad)}</span><span class="r">${esc(cuando(Math.max(...d.entregas.map(e => e.llegadaH))))}</span>
    <span class="sub">${esc(d.nodo.prov || '')}, order ${d.entregas.map(e => esc(e.nodo.id)).join(' and ')}, ${nf0.format(d.u)} units, truck ${[...new Set(d.entregas.map(e => e.camion))].join(', ')}</span></button></li>`)).join('')
    : L(`<li class="muted small" style="padding:12px 4px">No hay puntos de entrega con ese filtro en este momento. Prueba con "Todas" o mueve la línea de tiempo.</li>`, `<li class="muted small" style="padding:12px 4px">No delivery points match this filter right now. Try "All" or move the timeline.</li>`);
  enlazarLista($('#lDest'));
}
function listaCamiones() {
  const ruta = camVis.filter(o => o.st && !o.st.enBase).length;
  $('#camSub').textContent = L(`${ruta} de ${camVis.length} vehículos en ruta ahora mismo.`, `${ruta} of ${camVis.length} vehicles on the road right now.`);
  $('#lCam').innerHTML = camVis.map(o => {
    const st = o.st || estadoCamion(o.c, simT);
    const v = st.v || st.sig || o.c.viajes[o.c.viajes.length - 1];
    const ciud = [...new Set(v.paradas.map(p => p.nodo.prov))].slice(0, 3).join(', ');
    return L(`<li><button type="button" data-k="camion:${o.c.id}"><span class="ic ${v.estado}"></span><span class="n">${esc(o.c.veh.corto)} ${o.c.id}</span><span class="r">${plural(o.c.viajes.length, 'viaje', 'viajes')}</span>
      <span class="sub">${esc(st.texto)}. Ruta: ${esc(ciud)}</span><span class="bar"><i style="width:${(st.enBase ? (st.sig ? 0 : 100) : st.prog * 100).toFixed(1)}%"></i></span></button></li>`, `<li><button type="button" data-k="camion:${o.c.id}"><span class="ic ${v.estado}"></span><span class="n">${esc(tx(o.c.veh.corto))} ${o.c.id}</span><span class="r">${plural(o.c.viajes.length, 'trip', 'trips')}</span>
      <span class="sub">${esc(st.texto)}. Route: ${esc(ciud)}</span><span class="bar"><i style="width:${(st.enBase ? (st.sig ? 0 : 100) : st.prog * 100).toFixed(1)}%"></i></span></button></li>`);
  }).join('');
  enlazarLista($('#lCam'));
}
function refrescarListas() {
  if (tab === 'camiones') {
    $('#camSub').textContent = L(`${camVis.filter(o => o.st && !o.st.enBase).length} de ${camVis.length} vehículos en ruta ahora mismo.`, `${camVis.filter(o => o.st && !o.st.enBase).length} of ${camVis.length} vehicles on the road right now.`);
    for (const o of camVis) {
      const b = document.querySelector(`#lCam button[data-k="camion:${o.c.id}"]`); if (!b || !o.st) continue;
      const v = o.st.v || o.st.sig || o.c.viajes[o.c.viajes.length - 1];
      b.querySelector('.sub').textContent = `${o.st.texto}. ${L('Ruta', 'Route')}: ${[...new Set(v.paradas.map(p => p.nodo.prov))].slice(0, 3).join(', ')}`;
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
  const partes = Object.entries(k.flotaTipos).sort((a, b) => b[1] - a[1]).map(([id, n]) => `${n} ${nombreVeh(VEH[id] || { id, corto: L('Camión', 'Truck') }, n)}`);
  return partes.length > 1 ? partes.slice(0, -1).join(', ') + ' y ' + partes[partes.length - 1] : partes[0];
}
function pintarResumen() {
  const k = PLAN.kpi, d = CMP.directo?.kpi;   // un vehículo por pedido: el punto de partida
  const tarde = k.pedidos - k.aTiempo, tardePlan = k.pedidos - k.aTiempoPlan, porIncid = k.aTiempoPlan - k.aTiempo;
  const realista = P.flota === 'tipos', flotaTxt = textoFlota(k);
  const f0 = new Date(Math.min(...DATA.pedidos.map(p => +new Date(p.fecha.replace(' ', 'T')))));
  $('#meta').innerHTML = L(`Pedidos recibidos el <b>${esc(new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }).format(f0))}</b><br>Primeros vehículos listos el <b>${esc(cuando(0))}</b>`, `Orders received on <b>${esc(new Intl.DateTimeFormat(LOC, { day: 'numeric', month: 'long', year: 'numeric' }).format(f0))}</b><br>First vehicles ready on <b>${esc(cuando(0))}</b>`);
  const quien = realista ? flotaTxt + (k.flota === 1 ? L(' basta', ' is enough') : L(' bastan', ' are enough')) : L(`${k.flota} camiones propios bastan`, `${k.flota} own trucks are enough`);
  $('#titulo').textContent = tardePlan === 0
    ? (porIncid > 0 ? L(`${quien} sobre el papel; con las incidencias, ${porIncid} ${porIncid === 1 ? 'pedido llega' : 'pedidos llegan'} tarde`, `${quien} on paper; with the incidents, ${porIncid} ${porIncid === 1 ? 'order arrives' : 'orders arrive'} late`) : L(`${quien} para servir los ${k.pedidos} pedidos a tiempo`, `${quien} to deliver all ${k.pedidos} orders on time`))
    : tardePlan === k.pedidos ? L(`Ninguno de los ${k.pedidos} pedidos llega antes de su fecha límite`, `None of the ${k.pedidos} orders arrives before its deadline`)
    : L(`${k.flota} vehículos, pero ${tarde} de ${k.pedidos} pedidos llegan fuera de plazo`, `${k.flota} vehicles, but ${tarde} of ${k.pedidos} orders arrive late`);
  $('#subtitulo').textContent = L(`${k.viajes} viajes de ida y vuelta desde Mataró, ${nf0.format(k.km)} km y ${eur.format(k.coste)}. `, `${k.viajes} round trips from Mataró, ${nf0.format(k.km)} km and ${eur.format(k.coste)}. `) + (!d ? '' : L(`Si cada pedido fuera en su propio vehículo, como hoy, harían falta ${d.flota} y ${nf0.format(d.km)} km.`, `If every order went in its own vehicle, as today, they would need ${d.flota} vehicles and ${nf0.format(d.km)} km.`));
  const perd = k.horasTrafico + k.horasMeteo + k.horasIncid;
  $('#kpis').innerHTML = L(`
    <div class="kpi big"><div class="v">${k.flota}</div><div><div class="k">${realista ? 'vehículos frigoríficos' : 'camiones en la flota'}</div><div class="d" style="color:var(--ink)">${realista ? esc(flotaTxt) : ''}</div>${d && d.flota - k.flota > 0 ? `<div class="d">${d.flota - k.flota} menos que uno por pedido</div>` : ''}</div></div>
    <div class="kpi"><div class="v">${nf0.format(k.km)}</div><div class="k">km recorridos</div>${k.kmDesvio >= 1 ? `<div class="d" style="color:var(--crit-ink)">${nf0.format(k.kmDesvio)} km de desvíos</div>` : d && 1 - k.km / d.km > 0.005 ? `<div class="d">${nf0.format((1 - k.km / d.km) * 100)} % menos km</div>` : ''}</div>
    <div class="kpi"><div class="v">${eur.format(k.coste)}</div><div class="k">coste del reparto</div><div class="d" style="color:var(--muted)">${eur.format(k.costePedido)} por pedido</div></div>
    <div class="kpi"><div class="v" style="color:${tarde ? 'var(--crit-ink)' : 'var(--good-ink)'}">${k.aTiempo}/${k.pedidos}</div><div class="k">pedidos en plazo</div>${porIncid > 0 ? `<div class="d" style="color:var(--crit-ink)">${porIncid} tarde por incidencias</div>` : ''}</div>
    <div class="kpi"><div class="v">${nf0.format(k.ocupacion * 100)} %</div><div class="k">carga media por viaje</div></div>
    <div class="kpi"><div class="v">${esc(horas(perd))}</div><div class="k">perdidas en atascos, mal tiempo e incidencias</div></div>
    <div class="kpi"><div class="v">${nf1.format(k.co2 / 1000)} t</div><div class="k">de CO₂</div><div class="d" style="color:var(--muted)">${nf0.format(k.litros)} L de gasóleo</div></div>`, `
    <div class="kpi big"><div class="v">${k.flota}</div><div><div class="k">${realista ? 'refrigerated vehicles' : 'trucks in the fleet'}</div><div class="d" style="color:var(--ink)">${realista ? esc(flotaTxt) : ''}</div>${d && d.flota - k.flota > 0 ? `<div class="d">${d.flota - k.flota} fewer than one per order</div>` : ''}</div></div>
    <div class="kpi"><div class="v">${nf0.format(k.km)}</div><div class="k">km driven</div>${k.kmDesvio >= 1 ? `<div class="d" style="color:var(--crit-ink)">${nf0.format(k.kmDesvio)} km of detours</div>` : d && 1 - k.km / d.km > 0.005 ? `<div class="d">${nf0.format((1 - k.km / d.km) * 100)}% fewer km</div>` : ''}</div>
    <div class="kpi"><div class="v">${eur.format(k.coste)}</div><div class="k">delivery cost</div><div class="d" style="color:var(--muted)">${eur.format(k.costePedido)} per order</div></div>
    <div class="kpi"><div class="v" style="color:${tarde ? 'var(--crit-ink)' : 'var(--good-ink)'}">${k.aTiempo}/${k.pedidos}</div><div class="k">orders on time</div>${porIncid > 0 ? `<div class="d" style="color:var(--crit-ink)">${porIncid} late because of incidents</div>` : ''}</div>
    <div class="kpi"><div class="v">${nf0.format(k.ocupacion * 100)}%</div><div class="k">average load per trip</div></div>
    <div class="kpi"><div class="v">${esc(horas(perd))}</div><div class="k">lost in traffic jams, bad weather and incidents</div></div>
    <div class="kpi"><div class="v">${nf1.format(k.co2 / 1000)} t</div><div class="k">of CO₂</div><div class="d" style="color:var(--muted)">${nf0.format(k.litros)} L of diesel</div></div>`);
  const algs = ['ahorros', 'ia', 'ortools'].filter(a => CMP[a] !== null && (!M.ALGORITMOS[a].necesita || DATA[M.ALGORITMOS[a].necesita]));
  const listo = algs.every(a => CMP[a]);
  if (listo) algs.splice(0, algs.length, ...algs.filter(a => CMP[a].kpi));
  if (listo && algs.length) {
    const maxF = Math.max(...algs.map(a => CMP[a].kpi.flota)), maxK = Math.max(...algs.map(a => CMP[a].kpi.km));
    $('#mini').innerHTML = L(`<div class="small muted" style="margin-bottom:4px">Vehículos necesarios según el algoritmo</div>`, `<div class="small muted" style="margin-bottom:4px">Vehicles needed by each algorithm</div>`) + algs.map(a => `<div class="r ${a === P.algoritmo ? 'on' : ''}"><span>${tx(M.ALGORITMOS[a].nombre)}</span><span class="b" style="width:${(CMP[a].kpi.flota / maxF * 100).toFixed(0)}%"></span><span class="num">${CMP[a].kpi.flota}</span></div>`).join('');
    const best = algs.reduce((a, b) => CMP[a].kpi.coste <= CMP[b].kpi.coste ? a : b);
    $('#cmpTit').textContent = L(`${M.ALGORITMOS[best].nombre} es el más barato`, `${tx(M.ALGORITMOS[best].nombre)} is the cheapest`);
    $('#cmp').innerHTML = L(`<div class="r h"><div>Algoritmo</div><div>Vehículos</div><div>Km recorridos</div><div class="num">Coste</div><div class="num">En plazo</div><div class="num">Cálculo</div><div></div></div>`, `<div class="r h"><div>Algorithm</div><div>Vehicles</div><div>Km driven</div><div class="num">Cost</div><div class="num">On time</div><div class="num">Time</div><div></div></div>`) +
      algs.map(a => { const q = CMP[a].kpi; return L(`<div class="r ${a === P.algoritmo ? 'on' : ''}">
        <div class="nm" data-l="">${M.ALGORITMOS[a].nombre}</div>
        <div class="bar" data-l="Vehículos"><i style="width:${(q.flota / maxF * 70).toFixed(1)}%"></i>${q.flota}</div>
        <div class="bar" data-l="Km"><i style="width:${(q.km / maxK * 60).toFixed(1)}%"></i>${nf0.format(q.km)}</div>
        <div class="num" data-l="Coste">${eur.format(q.coste)}</div>
        <div class="num" data-l="En plazo">${q.aTiempo}/${q.pedidos}</div>
        <div class="num" data-l="Cálculo" title="${a === 'ortools' ? 'OR-Tools se resuelve antes en Python (ia/resolver_ortools.py); aquí solo se comprueban sus rutas' : 'Tiempo de cálculo en este navegador'}">${a === 'ortools' && segORT(CMP[a]) != null ? `${nf0.format(segORT(CMP[a]))} s*` : `${nf0.format(Math.max(1, q.ms))} ms`}</div>
        <div data-l=""><button class="btn" type="button" data-alg="${a}" ${a === P.algoritmo ? 'disabled' : ''}>${a === P.algoritmo ? 'En el mapa' : 'Ver en el mapa'}</button></div></div>`, `<div class="r ${a === P.algoritmo ? 'on' : ''}">
        <div class="nm" data-l="">${tx(M.ALGORITMOS[a].nombre)}</div>
        <div class="bar" data-l="Vehicles"><i style="width:${(q.flota / maxF * 70).toFixed(1)}%"></i>${q.flota}</div>
        <div class="bar" data-l="Km"><i style="width:${(q.km / maxK * 60).toFixed(1)}%"></i>${nf0.format(q.km)}</div>
        <div class="num" data-l="Cost">${eur.format(q.coste)}</div>
        <div class="num" data-l="On time">${q.aTiempo}/${q.pedidos}</div>
        <div class="num" data-l="Time" title="${a === 'ortools' ? 'OR-Tools is solved beforehand in Python (ia/resolver_ortools.py); here its routes are only checked' : 'Calculation time in this browser'}">${a === 'ortools' && segORT(CMP[a]) != null ? `${nf0.format(segORT(CMP[a]))} s*` : `${nf0.format(Math.max(1, q.ms))} ms`}</div>
        <div data-l=""><button class="btn" type="button" data-alg="${a}" ${a === P.algoritmo ? 'disabled' : ''}>${a === P.algoritmo ? 'On the map' : 'Show on the map'}</button></div></div>`); }).join('');
    $('#cmp').querySelectorAll('button[data-alg]').forEach(b => b.onclick = () => { cambiarAlgoritmo(b.dataset.alg); sincronizarForm(); stage.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' }); });
  } else {
    $('#mini').innerHTML = L('<div class="small muted">Comparando con los otros algoritmos…</div>', '<div class="small muted">Comparing with the other algorithms…</div>');
  }
  pintarDesglose(); pintarIncidencias();
  $('#ganttTit').textContent = L(`El último vehículo vuelve a Mataró el ${cuando(k.finH)}`, `The last vehicle returns to Mataró on ${cuando(k.finH)}`);
  $('#tViajes tbody').innerHTML = PLAN.viajes.map(v => {
    const ciudades = [...new Set(v.paradas.map(p => p.nodo.ciudad + (p.nodo.prov ? ` (${p.nodo.prov})` : '')))];
    const cg = v.sim.carga;
    return `<tr data-c="${v.camion}" tabindex="0"><td>${v.num}</td><td style="white-space:nowrap">${cod(v.camion)} ${esc(tx(v.veh.corto))}</td><td>${esc(ciudades.slice(0, 4).join(', '))}${ciudades.length > 4 ? L(` y ${ciudades.length - 4} más`, ` and ${ciudades.length - 4} more`) : ''}</td>
    <td class="n">${v.ruta.length}</td><td class="n">${nf0.format(cg.pales)}</td><td class="n">${nf0.format(cg.kg)} kg</td><td class="n">${nf0.format(v.ocupacion * 100)}${L(' %', '%')}</td>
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
    el.innerHTML = L(`<h3>Coste: ${eur.format(k.coste)}</h3><div class="small muted">${nf0.format(k.km)} km a ${nf1.format(P.costeKm)} €/km constantes, como dice el enunciado. Cambia a costes reales en Ajustes para ver el desglose.</div>`, `<h3>Cost: ${eur.format(k.coste)}</h3><div class="small muted">${nf0.format(k.km)} km at a constant ${nf1.format(P.costeKm)} €/km, as the brief says. Switch to real costs in Settings to see the breakdown.</div>`);
    return;
  }
  const filas = [[L('Gasóleo', 'Diesel'), D.gasoleo], [L('Equipo de frío', 'Cooling unit'), D.frio], [L('Conductores', 'Drivers'), D.conductor], [L('Dietas', 'Allowances'), D.dietas], [L('Mantenimiento y neumáticos', 'Maintenance and tyres'), D.mantenimiento], [L('Peajes', 'Tolls'), D.peajes], [L(`Vehículos (${plural(k.dias, 'día', 'días')})`, `Vehicles (${plural(k.dias, 'day', 'days')})`), D.vehiculos]].filter(f => f[1] > 0.5);
  const max = Math.max(...filas.map(f => f[1]));
  const pr = DATOS_VIVOS.precios || DATA.precios;
  el.innerHTML = L(`<h3>Coste del reparto: ${eur.format(k.coste)}</h3>`, `<h3>Delivery cost: ${eur.format(k.coste)}</h3>`) + filas.map(([n, x]) => `<div class="r"><span>${esc(n)}</span><span class="b" style="width:${(x / max * 100).toFixed(0)}%"></span><span class="num">${eur.format(x)}</span></div>`).join('') +
    L(`<div class="small muted" style="margin-top:6px">Gasóleo a ${nf3.format(P.precioGasoleo)} €/L sin IVA${pr && !P.precioManual ? `: la mediana de ${nf0.format(pr.gasolineras || 0)} gasolineras el ${esc(pr.fecha || '')} (${nf3.format(pr.nacional)} €/L con IVA)` : ''}. Conductor a ${nf0.format(P.sueldoHora)} €/h y ${nf0.format(P.dietaNoche)} € por noche fuera.</div>`, `<div class="small muted" style="margin-top:6px">Diesel at ${nf3.format(P.precioGasoleo)} €/L without VAT${pr && !P.precioManual ? `: the median of ${nf0.format(pr.gasolineras || 0)} petrol stations on ${esc(pr.fecha || '')} (${nf3.format(pr.nacional)} €/L with VAT)` : ''}. Driver at ${nf0.format(P.sueldoHora)} €/h and ${nf0.format(P.dietaNoche)} € per night away.</div>`);
}
/** Lista de incidencias en carretera, con los botones para cortar una carretera u otra tirada. */
function pintarIncidencias() {
  const el = $('#incidencias'), lista = PLAN.incidencias.slice().sort((a, b) => a.t0 - b.t0);
  const total = lista.reduce((s, inc) => s + inc.afectados.reduce((t, a) => t + a.h, 0), 0);
  el.innerHTML = L(`<div class="cab"><h3>Incidencias en carretera</h3></div>
    <div class="small muted">${lista.length ? `${plural(lista.length, 'incidencia', 'incidencias')} que el plan no conocía; cuestan ${esc(horas(total))} de retraso en total.` : 'Ninguna. Elige pocas o muchas en Ajustes, o corta tú una carretera.'}</div>
    <div class="acts"><button class="btn" type="button" id="bCortar">Cortar una carretera</button>${P.incidencias !== 'no' ? '<button class="btn" type="button" id="bTirada">Otras incidencias</button>' : ''}</div>
    <ul>${lista.map(inc => {
      const f = faseInc(inc, simT), ret = inc.afectados.reduce((t, a) => t + a.h, 0);
      return `<li class="${f === 'pasada' ? 'pasada' : ''}"><img src="${ICONOS_INC[inc.tipo].url}" width="16" height="16" alt="" style="margin-top:2px">
        <div><button class="lk" type="button" data-inc="${esc(inc.id)}">${esc(TIPO_INC[inc.tipo])}</button> ${esc(inc.lugar)}<div class="muted">${inc.tipo === 'obras' ? 'Todo el reparto' : esc(cuando(inc.t0))}. ${inc.afectados.length ? `${plural(inc.afectados.length, 'viaje afectado', 'viajes afectados')}, +${esc(horas(ret))}` : 'No afecta a nadie'}</div></div>
        <div>${inc.manual ? `<button class="x2" type="button" data-quitar="${esc(inc.id)}" aria-label="Quitar el corte">×</button>` : ''}</div></li>`;
    }).join('')}</ul>`, `<div class="cab"><h3>Road incidents</h3></div>
    <div class="small muted">${lista.length ? `${plural(lista.length, 'incident', 'incidents')} the plan did not know; ${esc(horas(total))} of delay in total.` : 'None. Choose few or many in Settings, or close a road yourself.'}</div>
    <div class="acts"><button class="btn" type="button" id="bCortar">Close a road</button>${P.incidencias !== 'no' ? '<button class="btn" type="button" id="bTirada">Other incidents</button>' : ''}</div>
    <ul>${lista.map(inc => {
      const f = faseInc(inc, simT), ret = inc.afectados.reduce((t, a) => t + a.h, 0);
      return `<li class="${f === 'pasada' ? 'pasada' : ''}"><img src="${ICONOS_INC[inc.tipo].url}" width="16" height="16" alt="" style="margin-top:2px">
        <div><button class="lk" type="button" data-inc="${esc(inc.id)}">${esc(TIPO_INC[inc.tipo])}</button> ${esc(tx(inc.lugar))}<div class="muted">${inc.tipo === 'obras' ? 'The whole delivery' : esc(cuando(inc.t0))}. ${inc.afectados.length ? `${plural(inc.afectados.length, 'trip affected', 'trips affected')}, +${esc(horas(ret))}` : 'Affects nobody'}</div></div>
        <div>${inc.manual ? `<button class="x2" type="button" data-quitar="${esc(inc.id)}" aria-label="Remove the closure">×</button>` : ''}</div></li>`;
    }).join('')}</ul>`);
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
    ? L(`<p>Hay ${vehs.length === 1 ? 'un tipo de vehículo activo' : vehs.length + ' tipos de vehículo activos'}: ${vehs.map(v => `${v.nombre.toLowerCase()} (${v.pales} palés o ${nf0.format(v.kg)} kg, ${nf1.format(v.consumo)} L/100 km en vacío)`).join('; ')}. El volumen de cada producto viene de Supabase (columna volumen_litros); el peso se estima por familia de producto. Cada pedido ocupa entre ${Math.min(...PLAN.esc.nodos.map(x => x.pales))} y ${Math.max(...PLAN.esc.nodos.map(x => x.pales))} palés (${nf1.format(Q.m3Pale)} m³ por palé) y pesa de ${nf1.format(Math.min(...PLAN.esc.nodos.map(x => x.kg)) / 1000)} a ${nf1.format(Math.max(...PLAN.esc.nodos.map(x => x.kg)) / 1000)} t, así que una furgoneta no puede llevar ninguno entero.</p>
       <p>Las rutas se construyen pensando en cada tamaño de vehículo; a cada ruta se le pone el más barato que la lleva a tiempo, y se queda la alternativa más barata en total (esta vez, la pensada para el ${esc(K.pensadaPara.toLowerCase())}).</p>`, `<p>There ${vehs.length === 1 ? 'is one active vehicle type' : 'are ' + vehs.length + ' active vehicle types'}: ${vehs.map(v => `${tx(v.nombre).toLowerCase()} (${v.pales} pallets or ${nf0.format(v.kg)} kg, ${nf1.format(v.consumo)} L/100 km empty)`).join('; ')}. The volume of each product comes from Supabase (column volumen_litros); the weight is estimated by product family. Each order takes between ${Math.min(...PLAN.esc.nodos.map(x => x.pales))} and ${Math.max(...PLAN.esc.nodos.map(x => x.pales))} pallets (${nf1.format(Q.m3Pale)} m³ per pallet) and weighs ${nf1.format(Math.min(...PLAN.esc.nodos.map(x => x.kg)) / 1000)} to ${nf1.format(Math.max(...PLAN.esc.nodos.map(x => x.kg)) / 1000)} t, so a van cannot carry any order whole.</p>
       <p>Routes are built for each vehicle size; each route gets the cheapest vehicle that delivers it on time, and the cheapest overall option is kept (this time, the one built for the ${esc(tx(K.pensadaPara).toLowerCase())}).</p>`)
    : L(`<p>Flota homogénea de ${nf0.format(Q.capacidad)} unidades por camión, como dice el enunciado.</p>`, `<p>Equal fleet of ${nf0.format(Q.capacidad)} units per truck, as the brief says.</p>`);
  $('#notasBody').innerHTML = L(`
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
  <p>${PLAN.incidencias.length ? `Incidencias: ${PLAN.incidencias.length} que el plan no conocía. Los vehículos salen a su hora y se las encuentran: ${K.aTiempoPlan - K.aTiempo > 0 ? `${K.aTiempoPlan - K.aTiempo} pedidos pasan a llegar tarde` : 'todos los pedidos siguen llegando a tiempo'}.` : 'Sin incidencias imprevistas.'}</p></div>`, `
  <div><h3>Input data</h3>
  <p>The group database (Supabase) has ${nf0.format(n)} orders with about ${nf0.format(Math.round(s.nLineas / n))} lines each (${nf0.format(s.nLineas)} lines in total), ${nf0.format(s.nProductos)} products and ${nf0.format(s.nDestinos)} logistics centres of ${nf0.format(s.nClientes)} customers${s.m3 ? `. In total there are ${nf0.format(s.m3)} m³ and ${nf0.format(s.kg / 1000)} t of goods` : ''}.</p>
  <p>All destinations are in mainland Spain. Portugal and Andorra appear on the map because they are in the delivery area, but this scenario has no orders there.</p></div>
  <div><h3>The expiry problem</h3>
  <p>With the formula of the brief (order date + production + shelf life, the minimum of all products), orders expire between ${cadMin} and ${cadMax} days after they are placed. But every order includes a product that takes ${fab} days to make, so it is not complete until day ${fab + 1}: with the literal formula, every order arrives expired.</p>
  <p>That is why the default model assumes synchronised production: the plant schedules each product so that the whole order is finished on the same day, and the shelf life starts there. The most perishable product of each order lasts ${minc} days; we require it to arrive with at least ${nf0.format(Q.vidaResidual * 100)}% of that life left (adjustable).</p></div>
  <div><h3>How the routes are calculated</h3>
  <p>Each order travels whole in one vehicle. The savings algorithm (Clarke-Wright) starts with one trip per order and joins the trips that save the most kilometres by sharing a vehicle, as long as they fit and arrive before their deadline. Then 2-opt reorders the stops of each trip, and moving orders between trips is tested.</p>
  <p>Our own AI is an attention neural network (like the one in Transformers) trained with reinforcement learning on thousands of invented deliveries to real destinations: nobody teaches it good routes; it learns by itself because every delivery it makes is scored by its kilometres. Here it builds the routes stop by stop, and every step is checked with this same simulator. Google OR-Tools is Google's professional routing software; it is solved beforehand in Python with the same rules, and its trips are checked here${K.reparados ? ` (with these settings ${K.reparados} ${K.reparados === 1 ? 'trip had to be split' : 'trips had to be split'})` : ''}.</p>
  ${notaFlota}
  <p>Finally, the trips are shared out among vehicles of the same type: one that returns to Mataró can load and make another trip if the orders still arrive on time. ${Q.muelles ? `There are ${Q.muelles} loading docks: if many departures come together, vehicles queue${K.esperaMuelles > 0.01 ? ` (this time, ${esc(horas(K.esperaMuelles))} of waiting in total)` : ''}.` : ''}</p></div>
  <div><h3>Roads, traffic and weather</h3>
  <p>${K.fuente === 'carretera' ? 'Real road distances with a truck profile, calculated with OpenRouteService (the access km from the road to each warehouse included).' : `Road distance estimated as straight line × ${Q.factorCarretera.toFixed(2)}.`} ${K.tiempos !== 'media'
    ? `The time of each leg is what a truck takes on those roads according to OpenRouteService, never above ${nf0.format(Q.velMax)} km/h on average: the DGT limits trucks to 90 km/h on motorways and 80 on ordinary roads. The real average is ${nf0.format(K.velMedia)} km/h.`
    : `The time comes from dividing the km by an average speed of ${nf0.format(Q.velocidad)} km/h, as the brief asks.`}</p>
  <p>${Q.trafico === 'no' ? 'Traffic is turned off.' : `Rush hour in ${M.AREAS.length} metropolitan areas: at the peak, crossing Madrid, Barcelona or Valencia takes 85% more time. Peaks from 7:30 to 9:30 and from 17:30 to 19:30 on working days; on Friday, from 14:00; on Sundays and holidays, return traffic in the afternoon. Calibrated with the TomTom Traffic Index 2025 (Valencia and Barcelona, 41% average congestion). Traffic jams: ${esc(horas(K.horasTrafico))}.`}</p>
  <p>${K.meteo ? `Weather: ${esc(tx(K.meteo))}, hour by hour in each province. Rain slows trucks down by 6 to 25%, snow by 35 to 150% (chains and truck restrictions), thick fog by up to 50% and strong gusts by up to 40%. In this plan the weather costs ${esc(horas(K.horasMeteo))}.` : 'The weather is not taken into account.'}</p></div>
  <div><h3>Drivers, customers and costs</h3>
  <p>${Q.normativa === 'completa' ? `Full EU Regulation 561/2006: a 45-min break every 4.5 h; 9 h of driving per day, 10 h twice a week; daily rest of 11 h, reduced to 9 h up to three times; working day of 13 h (15 h if the rest is reduced) and 56 h per week. In this plan: ${K.pausas} breaks, ${K.descansos} rests (${K.reducidos} reduced), ${K.extendidos} days of 10 h and ${K.repostajes} refuelling stops.` : `A 45-min break every 4.5 h, at most ${nf1.format(Q.maxDia)} h of driving per day and 11 h of rest.`} Time in traffic jams counts as driving. Vehicles leave at ${Q.horaSalida}:00 on the day the order is ready.</p>
  <p>${Q.horarios === 'reales' ? `Opening hours: the database does not have them, so each centre gets one (45% open 24 h; the rest Monday to Saturday, all day or only in the morning). If the vehicle arrives when the customer is closed, it waits; a long wait counts as rest for the driver. This time there are ${K.esperasCliente} waits.` : 'All customers receive at any time.'}</p>
  <p>${Q.costes === 'km' ? `Constant cost of ${nf1.format(Q.costeKm)} €/km, as the brief asks.` : `Real costs: diesel depending on the load (${nf3.format(Q.precioGasoleo)} €/L without VAT, price from the Ministry), cooling unit while there are goods on board, driver at ${nf1.format(Q.sueldoHora)} €/h, ${nf0.format(Q.dietaNoche)} € per night away, maintenance per km and the fixed cost of each vehicle per day (depreciation, insurance and taxes). CO₂: 2.68 kg per litre of diesel.`}</p>
  <p>${PLAN.incidencias.length ? `Incidents: ${PLAN.incidencias.length} that the plan did not know. Vehicles leave on time and find them: ${K.aTiempoPlan - K.aTiempo > 0 ? `${K.aTiempoPlan - K.aTiempo} orders become late` : 'all orders still arrive on time'}.` : 'No unexpected incidents.'}</p></div>`);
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
  gtip.innerHTML = L(`<b class="cond">Viaje ${v.num}, ${esc(v.veh.corto.toLowerCase())} ${v.camion}</b><div>${esc([...new Set(v.paradas.map(p => p.nodo.prov))].join(', '))}</div><div class="muted">${v.ruta.length} pedidos, ${nf0.format(v.sim.km)} km. Sale ${esc(cuando(v.sim.inicioH))}, vuelve ${esc(cuando(v.sim.finH))}. ${esc(perdidas(v.sim))}</div>${paradasConductor(v.sim)}<div class="st"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</div>`, `<b class="cond">Trip ${v.num}, ${esc(tx(v.veh.corto).toLowerCase())} ${v.camion}</b><div>${esc([...new Set(v.paradas.map(p => p.nodo.prov))].join(', '))}</div><div class="muted">${v.ruta.length} orders, ${nf0.format(v.sim.km)} km. Leaves ${esc(cuando(v.sim.inicioH))}, returns ${esc(cuando(v.sim.finH))}. ${esc(perdidas(v.sim))}</div>${paradasConductor(v.sim)}<div class="st"><span class="ic ${v.estado}"></span>${ESTADO[v.estado]}</div>`);
  gtip.style.display = 'block';
  gtip.style.left = Math.min(e.clientX + 14, innerWidth - gtip.offsetWidth - 8) + 'px'; gtip.style.top = (e.clientY + 14) + 'px';
});
gsvg.addEventListener('pointerleave', () => { gtip.style.display = 'none'; });

/* ---------- Ajustes ---------- */
const hayTiempoReal = () => !!DATA?.distancias?.horas && P.distancias !== 'recta';
const tipos = () => P.flota === 'tipos', reales = () => P.costes !== 'km';
const AJUSTES = trAjustes([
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
]);
function htmlAjuste(a) {
  if (a.g) return `<div class="grp"><h3>${esc(a.g)}</h3>${a.help ? `<div class="help">${esc(a.help)}</div>` : ''}</div>`;
  const help = `<span class="help" id="h_${a.k}"></span>`;
  const bot = a.botones ? `<div class="row">${a.botones.map((b, i) => `<button class="btn" type="button" data-bot="${a.k}:${i}">${esc(b[0])}</button>`).join('')}</div>` : '';
  if (a.tipo === 'select') return `<div class="field" id="f_${a.k}"><label for="p_${a.k}">${esc(a.l)}</label><span></span><select id="p_${a.k}">${a.op.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select>${help}${bot}</div>`;
  if (a.tipo === 'vehiculos') return L(`<div class="field" id="f_vehiculos"><label>Vehículos disponibles</label><span></span><div class="vtab" id="vtab"></div>
    <span class="help">Consumo en vacío (con carga gasta más). €/día: amortización, financiación, seguro e impuestos. Cada viaje usa el vehículo más barato que lo lleva a tiempo.</span></div>`, `<div class="field" id="f_vehiculos"><label>Available vehicles</label><span></span><div class="vtab" id="vtab"></div>
    <span class="help">Consumption when empty (more with load). €/day: depreciation, financing, insurance and taxes. Each trip uses the cheapest vehicle that delivers it on time.</span></div>`);
  return `<div class="field" id="f_${a.k}"><label for="p_${a.k}">${esc(a.l)}</label><output id="o_${a.k}" for="p_${a.k}"></output>
    <input type="range" id="p_${a.k}" min="${a.mi}" max="${a.ma}" step="${a.st}">${help}${bot}</div>`;
}
$('#ajustes').innerHTML = AJUSTES.map(htmlAjuste).join('');
function pintarVehiculos() {
  const f = [['pales', 1, 40, 1], ['kg', 300, 30000, 50], ['consumo', 5, 50, 0.5], ['fijoDia', 0, 400, 5]];
  $('#vtab').innerHTML = L(`<span class="h">Usar</span><span class="h">Vehículo</span><span class="h">Palés</span><span class="h">Carga kg</span><span class="h">L/100</span><span class="h">€/día</span>`, `<span class="h">Use</span><span class="h">Vehicle</span><span class="h">Pallets</span><span class="h">Load kg</span><span class="h">L/100</span><span class="h">€/day</span>`) +
    P.vehiculos.map(v => `<input type="checkbox" data-v="${v.id}" data-f="usar" ${v.usar ? 'checked' : ''} aria-label="${L('Usar', 'Use')} ${esc(tx(v.nombre))}">
      <span class="vn" title="${esc(tx(v.nombre))}: ${esc(tx(v.modelo))}">${esc(EN ? tx(v.corto) : v.nombre)}</span>` +
      f.map(([k, mi, ma, st]) => `<input type="number" data-v="${v.id}" data-f="${k}" value="${v[k]}" min="${mi}" max="${ma}" step="${st}" aria-label="${esc(tx(v.corto))}: ${({ pales: L('palés', 'pallets'), kg: L('carga en kg', 'load in kg'), consumo: L('consumo en L/100 km', 'consumption in L/100 km'), fijoDia: L('coste fijo por día', 'fixed cost per day') })[k]}">`).join('')).join('');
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
  $('#modoTxt').textContent = m === 'realista' ? L('Vehículos reales, normativa europea completa, tráfico, tiempo, incidencias y costes reales.', 'Real vehicles, full EU driving rules, traffic, weather, incidents and real costs.')
    : m === 'enunciado' ? L('Camiones iguales, velocidad media fija, sin tráfico ni incidencias y coste por km constante, como dice el enunciado.', 'Equal trucks, fixed average speed, no traffic or incidents and a constant cost per km, as the brief says.')
    : L('Personalizado: mezcla de los dos modos.', 'Custom: a mix of the two modes.');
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
    if (!d.pedidos?.length) throw new Error(L('No hay pedidos con líneas en el fichero.', 'There are no orders with lines in the file.'));
    d.meteo = DATA.meteo; d.precios = DATA.precios; cortes = [];
    DATA = d; construirDatosMapa(); sel = null; simT = 0; sincronizarForm(); recalcular(); mostrarError('');
  } catch (err) { mostrarError(L(`No se ha podido leer ${f.name}: ${err.message}`, `Could not read ${f.name}: ${err.message}`)); }
});

/* ---------- Datos en vivo: precio del gasóleo y previsión del tiempo ---------- */
const URL_PRECIOS = 'https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/FiltroProducto/4';
function textoPrecio() {
  const pr = DATOS_VIVOS.precios || DATA?.precios;
  if (!pr) return L('Precio sin IVA: la empresa recupera el IVA del gasóleo.', 'Price without VAT: the company gets the VAT on diesel back.');
  const hoy = DATOS_VIVOS.precios ? L('de hoy', 'today') : L('guardado', 'saved');
  return L(`Precio ${hoy}: ${nf3.format(pr.nacional)} €/L con IVA, mediana de ${nf0.format(pr.gasolineras || 0)} gasolineras (Ministerio, ${pr.fecha}). Sin IVA: ${nf3.format(pr.nacional / 1.21)} €/L.${P.precioManual ? ' Ahora usas un precio puesto a mano.' : ''}`, `Price ${hoy}: ${nf3.format(pr.nacional)} €/L with VAT, median of ${nf0.format(pr.gasolineras || 0)} petrol stations (Ministry, ${pr.fecha}). Without VAT: ${nf3.format(pr.nacional / 1.21)} €/L.${P.precioManual ? ' You are now using a price set by hand.' : ''}`);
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
    DATOS_VIVOS.precios = { fuente: L('Ministerio para la Transición Ecológica', 'Ministry for the Ecological Transition'), fecha: datos.Fecha, nacional: Math.round(mediana(todos) * 1000) / 1000, gasolineras: todos.length,
      provincias: [...por.values()].map(o => ({ id: o.id, nombre: nombreBonito(o.nombre), precio: Math.round(mediana(o.ps) * 1000) / 1000, lat: o.la / o.ps.length, lon: o.lo / o.ps.length, n: o.ps.length })) };
    DATA.precios = DATOS_VIVOS.precios;
    if (!P.precioManual) usarPrecioHoy(true);
    sincronizarForm(); recalcular();
  } catch (e) { console.warn(L('Precio del gasóleo de hoy no disponible; uso el guardado.', 'Today\'s diesel price is not available; using the saved one.'), e.message); }
}
function textoMeteo() {
  const m = DATA?.meteo;
  if (!m) return L('No hay previsión cargada.', 'No forecast loaded.');
  return L(`${m.fuente || 'Previsión'} del ${String(m.generado || '').replace('T', ' a las ')}, cada hora en ${m.puntos.length} puntos (uno por provincia). Lluvia, nieve, niebla y viento fuerte frenan a los camiones.`, `${tx(m.fuente || 'Previsión')} from ${String(m.generado || '').replace('T', ' at ')}, every hour at ${m.puntos.length} points (one per province). Rain, snow, fog and strong wind slow trucks down.`);
}
/** Vuelve a pedir la previsión a Open-Meteo para los días del reparto (los mismos puntos). */
async function actualizarMeteo() {
  if (!PLAN || !DATA.meteo) return;
  const t0 = PLAN.esc.t0, ini = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate()), fin = new Date(ini.getTime() + 6 * 864e5);
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const pts = DATA.meteo.puntos;
  const q = new URLSearchParams({ latitude: pts.map(p => p.lat).join(','), longitude: pts.map(p => p.lon).join(','), hourly: 'temperature_2m,precipitation,snowfall,visibility,wind_gusts_10m,weather_code', timezone: 'Europe/Madrid', start_date: iso(ini), end_date: iso(fin) });
  const h = $('#h_meteo'); if (h) h.textContent = L('Pidiendo la previsión a Open-Meteo…', 'Asking Open-Meteo for the forecast…');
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
  } catch (e) { if (h) h.textContent = L(`No se ha podido actualizar la previsión (${e.message}). Se usa la guardada.`, `The forecast could not be updated (${e.message}). Using the saved one.`); }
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

function mostrarError(t) { const e = $('#err'); e.textContent = tx(t); e.style.display = t ? 'block' : 'none'; }

/* ---------- Búsqueda de pedido ---------- */
$('#fBuscar').addEventListener('submit', e => {
  e.preventDefault();
  const id = +$('#qPedido').value.replace(/\D/g, '');
  const ent = PLAN.entregas.find(x => x.nodo.id === id);
  if (!ent) { mostrarError(L(`No hay ningún pedido con el número ${$('#qPedido').value} en este escenario.`, `There is no order number ${$('#qPedido').value} in this scenario.`)); return; }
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
    $('#titulo').textContent = L('La IA está calculando las rutas…', 'The AI is calculating the routes…');
    setTimeout(recalcular, 40);
    return;
  }
  recalcular();
}

/* ---------- Reproducción ---------- */
function botonPlay() {
  $('#bPlay').setAttribute('aria-label', playing ? L('Pausar', 'Pause') : L('Reproducir', 'Play'));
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
      $('#relojSub').textContent = L(`${enRuta} de ${camVis.length} vehículos en ruta, ${hechas} de ${PLAN.entregas.length} pedidos entregados${activas ? `, ${plural(activas, 'incidencia activa', 'incidencias activas')}` : ''}`, `${enRuta} of ${camVis.length} vehicles on the road, ${hechas} of ${PLAN.entregas.length} orders delivered${activas ? `, ${plural(activas, 'active incident', 'active incidents')}` : ''}`);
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
    mostrarError(L('No se han podido cargar los datos. Abre la página con un servidor local (python -m http.server 8000) y entra en http://localhost:8000.', 'The data could not be loaded. Open the page with a local server (python -m http.server 8000) and go to http://localhost:8000.'));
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
