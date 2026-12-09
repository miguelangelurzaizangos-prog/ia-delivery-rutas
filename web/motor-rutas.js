/* ==========================================================================
   Motor de rutas · IA DELIVERY SL  (versión 4: simulación realista)
   --------------------------------------------------------------------------
   Resuelve un problema de rutas de vehículos (VRP) y lo simula hora a hora:
     - un pedido siempre en un único vehículo (como dice el enunciado)
     - fecha límite de entrega por pedido (caducidad del producto más perecedero)
     - flota por tipos (furgoneta, camión rígido y tráiler frigorífico) con palés,
       peso y volumen, o flota homogénea en unidades (modo "como el enunciado")
     - normativa europea de conducción (Reglamento CE 561/2006): pausa de 45 min
       cada 4,5 h, 9 h al día (10 h dos veces por semana), descanso de 11 h
       (9 h tres veces), jornada máxima de 13 o 15 h y 56 h a la semana
     - tiempo real del camión en cada tramo (OpenRouteService) con el límite de la DGT
     - hora punta en 22 áreas metropolitanas según la hora y el día
     - tiempo meteorológico previsto (lluvia, nieve, niebla y viento)
     - repostajes, carga en muelles de Mataró y horarios de recepción de los clientes
     - costes reales: gasóleo según la carga, equipo de frío, conductor, dietas,
       mantenimiento, peajes y vehículos; emisiones de CO₂
   Después reparte los viajes entre vehículos para saber la FLOTA y, por último,
   "ejecuta" el plan con incidencias que nadie conocía (accidentes, retenciones,
   obras y cortes de carretera) para ver qué pasa de verdad.

   Tres algoritmos para poder compararlos:
     directo   → un vehículo por pedido (lo que hace hoy la subcontrata)
     vecino    → vecino más cercano (voraz, rápido y sencillo)
     ahorros   → Clarke-Wright + 2-opt + recolocación entre rutas
   Funciona igual en el navegador (window.MotorRutas) y en Node (require).
   ========================================================================== */
(function (root) {
  'use strict';

  const H_DIA = 24;
  const CO2_LITRO = 2.68;      // kg de CO₂ por litro de gasóleo quemado (factor habitual del MITECO)

  /**
   * Vehículos frigoríficos. Datos de catálogos y alquiladoras (Petit Forestier, Schmitz Cargobull,
   * DSV) y del Observatorio de costes del transporte. Todo se puede cambiar en Ajustes.
   *   pales/kg/m3 ...... capacidad útil (palé europeo 1,2 × 0,8 m)
   *   consumo .......... L/100 km en vacío; consumoT: L/100 km más por cada tonelada de carga
   *   frio ............. L/h del equipo de frío mientras lleva mercancía
   *   deposito ......... litros de gasóleo (con un 15 % de reserva sale la autonomía)
   *   mantKm ........... €/km de neumáticos, mantenimiento y reparaciones
   *   fijoDia .......... €/día de amortización, financiación, seguro e impuestos
   */
  const VEHICULOS = [
    { id: 'furgoneta', nombre: 'Furgoneta frigorífica', corto: 'Furgoneta', modelo: '3,5 t con caja isoterma (tipo Mercedes-Benz Sprinter)',
      pales: 4, kg: 1000, m3: 12, consumo: 11, consumoT: 2.0, frio: 0.6, deposito: 90, mantKm: 0.06, fijoDia: 45, usar: true },
    { id: 'rigido', nombre: 'Camión rígido frigorífico', corto: 'Rígido', modelo: '19 t, 18 palés (tipo Iveco Eurocargo o Renault D)',
      pales: 18, kg: 9350, m3: 40, consumo: 21, consumoT: 0.55, frio: 1.5, deposito: 300, mantKm: 0.09, fijoDia: 85, usar: true },
    { id: 'trailer', nombre: 'Tráiler frigorífico', corto: 'Tráiler', modelo: '40 t: tractora + semirremolque frigorífico de 13,6 m (tipo Volvo FH + Schmitz S.KO Cool)',
      pales: 33, kg: 25000, m3: 85, consumo: 25, consumoT: 0.45, frio: 2.5, deposito: 900, mantKm: 0.12, fijoDia: 160, usar: true }
  ];

  /** Parámetros por defecto (modo realista). Todos se pueden cambiar desde la interfaz. */
  const PARAMS_DEFECTO = {
    algoritmo: 'ahorros',
    // Flota
    flota: 'tipos',            // 'tipos' (palés, kg y m³ por vehículo) | 'homogenea' (enunciado: unidades)
    capacidad: 30000,          // unidades por camión (flota homogénea)
    vehiculos: VEHICULOS,
    m3Pale: 1.4,               // m³ de mercancía que caben en un palé europeo (1,2 × 0,8 × 1,8 m al 90 %)
    // Tiempos de viaje
    tiempos: 'carretera',      // 'carretera' (tiempo real del camión en cada tramo) | 'media' (km ÷ velocidad media)
    velocidad: 75,             // km/h de media (modo 'media')
    velMax: 90,                // km/h: límite de la DGT para camiones en autovía. Ningún tramo va más rápido de media.
    trafico: 'normal',         // hora punta en áreas metropolitanas: 'no' | 'normal' | 'intenso'
    meteo: 'prevision',        // 'prevision' (si hay datos de tiempo) | 'no'
    incidencias: 'pocas',      // incidencias imprevistas en la ejecución: 'no' | 'pocas' | 'muchas'
    semilla: 1,                // cambia la tirada de incidencias
    // Conductores
    normativa: 'completa',     // 'completa' (CE 561/2006 entera) | 'basica' (4,5 h + 45 min, 9 h + 11 h)
    maxSeguida: 4.5,           // horas de conducción antes de una pausa
    pausa: 0.75,               // horas de pausa
    maxDia: 9,                 // horas de conducción al día (normativa básica)
    descansoDiario: 11,        // horas de descanso diario
    // Operación
    descarga: 0.75,            // h de descarga por parada (flota homogénea)
    carga: 1.5,                // h de carga en Mataró (flota homogénea)
    descargaFija: 0.33,        // h fijas por parada: atraque, papeles y control de temperatura
    minPale: 3,                // min por palé al descargar con transpaleta
    cargaFija: 0.33,           // h fijas al cargar en Mataró
    minPaleCarga: 2,           // min por palé al cargar
    repostaje: 0.33,           // h por repostaje
    muelles: 6,                // muelles de carga en Mataró (0 = sin límite)
    anticipoCarga: 6,          // h antes de la salida en que ya se puede cargar (turno de noche)
    horarios: 'reales',        // 'reales' (cada cliente recibe en su horario) | 'abiertos' (24 h)
    // Costes
    costes: 'reales',          // 'reales' (desglose) | 'km' (€ por km constante, como el enunciado)
    costeKm: 1.2,              // €/km (modo 'km')
    precioGasoleo: 1.429,      // €/L sin IVA (la empresa recupera el IVA); se actualiza con el precio del día
    sueldoHora: 22,            // € por hora de trabajo del conductor (salario + Seguridad Social)
    dietaNoche: 55,            // € por noche fuera (cena, alojamiento o parking vigilado y desayuno)
    peajeKm: 0,                // €/km de peajes (0: se va por autovías libres)
    // Distancias y caducidad
    distancias: 'carretera',   // 'carretera' (tabla real de OpenRouteService) | 'recta' (línea recta × factor)
    factorCarretera: 1.25,     // km por carretera / km en línea recta (si no hay tabla real)
    vidaResidual: 0.7,         // fracción de vida útil que debe quedar al entregar
    modeloCaducidad: 'sincronizada', // 'sincronizada' | 'literal'
    diasInicio: 1,             // la fabricación empieza al día siguiente del pedido
    horaSalida: 6              // hora a la que salen los camiones cuando el pedido está listo
  };

  /** Dos formas de trabajar: lo más parecido a la realidad, o exactamente las suposiciones del enunciado. */
  const MODOS = {
    realista: { flota: 'tipos', tiempos: 'carretera', trafico: 'normal', meteo: 'prevision', incidencias: 'pocas',
      normativa: 'completa', horarios: 'reales', muelles: 6, costes: 'reales' },
    enunciado: { flota: 'homogenea', tiempos: 'media', trafico: 'no', meteo: 'no', incidencias: 'no',
      normativa: 'basica', horarios: 'abiertos', muelles: 0, costes: 'km' }
  };

  /* ---------- Utilidades ---------- */

  /** Distancia en línea recta (km) entre dos puntos {lat, lon}. */
  function haversine(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  const lerp = (a, b, f) => ({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });

  /** Números aleatorios repetibles (misma semilla → mismas incidencias). */
  function aleatorio(semilla) {
    let s = (semilla * 2654435761) >>> 0 || 1;
    return () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fechaLocal(str) {           // '2026-11-25 17:26:37' o '2026-12-11T00:00' → Date (hora local)
    const [d, t = '00:00:00'] = str.replace('T', ' ').split(' ');
    const [y, m, dd] = d.split('-').map(Number);
    const [hh, mi, ss] = t.split(':').map(Number);
    return new Date(y, m - 1, dd, hh || 0, mi || 0, ss || 0);
  }

  /* ---------- Tráfico: hora punta en las áreas metropolitanas ---------- */

  /**
   * Áreas metropolitanas donde el tráfico frena a los camiones.
   * r = radio en km; pico = cuánto se alarga el tiempo de paso en plena hora punta
   * (1,85 = un 85 % más). Calibrado con el TomTom Traffic Index 2025: Valencia
   * (41,6 % de congestión media), Barcelona (41,1 %), Murcia (30,1 %).
   * Los camiones van sobre todo por rondas y autovías de circunvalación, así que
   * el pico es algo menor que el del centro urbano.
   */
  const AREAS = [
    { nombre: 'Madrid', lat: 40.4168, lon: -3.7038, r: 22, pico: 1.85 },
    { nombre: 'Barcelona', lat: 41.3874, lon: 2.1686, r: 18, pico: 1.85 },
    { nombre: 'Valencia', lat: 39.4699, lon: -0.3763, r: 14, pico: 1.85 },
    { nombre: 'Sevilla', lat: 37.3891, lon: -5.9845, r: 12, pico: 1.6 },
    { nombre: 'Málaga', lat: 36.7213, lon: -4.4214, r: 12, pico: 1.6 },
    { nombre: 'Bilbao', lat: 43.2630, lon: -2.9350, r: 12, pico: 1.6 },
    { nombre: 'Zaragoza', lat: 41.6488, lon: -0.8891, r: 9, pico: 1.45 },
    { nombre: 'Alicante', lat: 38.3452, lon: -0.4810, r: 10, pico: 1.45 },
    { nombre: 'Murcia', lat: 37.9922, lon: -1.1307, r: 9, pico: 1.45 },
    { nombre: 'Vigo', lat: 42.2406, lon: -8.7207, r: 8, pico: 1.4 },
    { nombre: 'Granada', lat: 37.1773, lon: -3.5986, r: 8, pico: 1.4 },
    { nombre: 'San Sebastián', lat: 43.3183, lon: -1.9812, r: 7, pico: 1.4 },
    { nombre: 'Oviedo', lat: 43.3614, lon: -5.8494, r: 7, pico: 1.35 },
    { nombre: 'Gijón', lat: 43.5322, lon: -5.6611, r: 7, pico: 1.35 },
    { nombre: 'A Coruña', lat: 43.3623, lon: -8.4115, r: 8, pico: 1.35 },
    { nombre: 'Bahía de Cádiz', lat: 36.5800, lon: -6.1900, r: 12, pico: 1.3 },
    { nombre: 'Valladolid', lat: 41.6523, lon: -4.7245, r: 7, pico: 1.3 },
    { nombre: 'Córdoba', lat: 37.8882, lon: -4.7794, r: 6, pico: 1.3 },
    { nombre: 'Pamplona', lat: 42.8125, lon: -1.6458, r: 6, pico: 1.3 },
    { nombre: 'Santander', lat: 43.4623, lon: -3.8099, r: 6, pico: 1.3 },
    { nombre: 'Tarragona', lat: 41.1189, lon: 1.2445, r: 8, pico: 1.3 },
    { nombre: 'Castellón', lat: 39.9864, lon: -0.0513, r: 6, pico: 1.3 }
  ];

  /** Intensidad de la hora punta (0 = vía libre, 1 = pico) a lo largo del día: puntos [hora, intensidad]. */
  const PERFILES = {
    laborable: [[0, 0], [6, 0.05], [7, 0.5], [7.5, 1], [9.5, 1], [10, 0.3], [13, 0.3], [14, 0.5], [15, 0.4], [17, 0.6], [17.5, 1], [19.5, 1], [20.5, 0.35], [22, 0.05], [24, 0]],
    viernes: [[0, 0], [6, 0.05], [7, 0.5], [7.5, 1], [9.5, 1], [10, 0.3], [13, 0.35], [14, 0.7], [15, 0.9], [16, 1], [20, 1], [21, 0.3], [22.5, 0.05], [24, 0]],
    sabado: [[0, 0], [9, 0.1], [11, 0.35], [14, 0.35], [15, 0.2], [19, 0.3], [21, 0.1], [24, 0]],
    domingo: [[0, 0], [10, 0.1], [17, 0.3], [19, 0.7], [21.5, 0.6], [23, 0.1], [24, 0]]   // también festivos
  };
  const NIVEL_TRAFICO = { no: 0, normal: 1, intenso: 1.4 };

  /** Festivos nacionales (mes-día) y Viernes Santo. Un festivo se comporta como un domingo. */
  const FESTIVOS = new Set(['01-01', '01-06', '05-01', '08-15', '10-12', '11-01', '12-06', '12-08', '12-25',
    '2026-04-03', '2027-03-26', '2028-04-14']);

  function esFestivo(f) {
    const md = String(f.getMonth() + 1).padStart(2, '0') + '-' + String(f.getDate()).padStart(2, '0');
    return FESTIVOS.has(md) || FESTIVOS.has(f.getFullYear() + '-' + md);
  }
  function tipoDia(f) {
    if (esFestivo(f)) return 'domingo';
    return ['domingo', 'laborable', 'laborable', 'laborable', 'laborable', 'viernes', 'sabado'][f.getDay()];
  }

  function interpolar(puntos, h) {
    for (let k = 1; k < puntos.length; k++) {
      const [h1, v1] = puntos[k];
      if (h <= h1) { const [h0, v0] = puntos[k - 1]; return v0 + (v1 - v0) * (h - h0) / (h1 - h0 || 1); }
    }
    return 0;
  }

  /** Día del plan (0 = día de t0) y hora del día para la hora t del plan. */
  function diaHora(esc, t) {
    const abs = esc.cal.h0 + t;
    const d = Math.floor(abs / 24);
    return { d, hora: abs - d * 24 };
  }

  /** Cuánto se alarga el tiempo de paso por el área z en la hora t del plan (1 = nada). */
  function multiplicador(esc, z, t) {
    const nivel = NIVEL_TRAFICO[esc.P.trafico] ?? 1;
    if (z < 0 || !nivel) return 1;
    const { d, hora } = diaHora(esc, Math.max(0, t));
    const tipo = esc.cal.dias[Math.min(Math.max(d, 0), esc.cal.dias.length - 1)];
    return 1 + (AREAS[z].pico - 1) * interpolar(PERFILES[tipo], hora) * nivel;
  }

  /** Área metropolitana que contiene el punto, o -1. */
  function areaEn(lat, lon) {
    for (let z = 0; z < AREAS.length; z++) {
      const A = AREAS[z];
      const dy = (lat - A.lat) * 111.2, dx = (lon - A.lon) * 111.2 * Math.cos(A.lat * Math.PI / 180);
      if (dx * dx + dy * dy <= A.r * A.r) return z;
    }
    return -1;
  }

  /* ---------- Tiempo meteorológico ---------- */

  /**
   * Cuánto frena el tiempo a un camión (multiplica el tiempo de paso). Supuestos del simulador,
   * en la línea de las recomendaciones de la DGT para vehículos pesados:
   *   lluvia ≥ 0,5 mm/h +6 %, ≥ 2 mm/h +12 %, ≥ 6 mm/h +25 %
   *   nieve > 0,05 cm/h +35 %, ≥ 0,5 cm/h +70 % (cadenas), ≥ 2 cm/h +150 % (restricciones a camiones)
   *   niebla: visibilidad < 1.000 m +12 %, < 300 m +30 %, < 100 m +50 %
   *   viento: rachas ≥ 60 km/h +5 %, ≥ 80 km/h +15 %, ≥ 100 km/h +40 % (riesgo de vuelco con la caja vacía)
   */
  function factorTiempo(p, s, v, g) {
    let f = 1, causa = null;
    if (s > 0.05) { f *= s >= 2 ? 2.5 : s >= 0.5 ? 1.7 : 1.35; causa = 'nieve'; }
    else if (p >= 0.5) { f *= p >= 6 ? 1.25 : p >= 2 ? 1.12 : 1.06; causa = 'lluvia'; }
    if (v != null && v < 1000) { f *= v < 100 ? 1.5 : v < 300 ? 1.3 : 1.12; causa = causa || 'niebla'; }
    if (g >= 60) { f *= g >= 100 ? 1.4 : g >= 80 ? 1.15 : 1.05; causa = causa || 'viento'; }
    return { f: Math.min(f, 3), causa };
  }

  function prepararMeteo(esc, M) {
    if (!M || !M.puntos || !M.puntos.length || !M.horas) return null;
    const ini = fechaLocal(M.inicio);
    return { off: (esc.t0 - ini) / 3600e3, horas: M.horas, pts: M.puntos, M, cache: new Map(), fuente: M.fuente || 'previsión' };
  }

  /** Punto meteorológico más cercano a (lat, lon). Se guarda por celdas de 0,1° para ir rápido. */
  function puntoMeteo(met, lat, lon) {
    const clave = Math.round(lat * 10) * 10000 + Math.round(lon * 10);
    let k = met.cache.get(clave);
    if (k !== undefined) return k;
    let mejor = Infinity; k = -1;
    for (let j = 0; j < met.pts.length; j++) {
      const p = met.pts[j], dy = p.lat - lat, dx = (p.lon - lon) * 0.77;
      const d = dx * dx + dy * dy;
      if (d < mejor) { mejor = d; k = j; }
    }
    met.cache.set(clave, k);
    return k;
  }

  /** Tiempo en el punto k a la hora t del plan, o null si no hay previsión para esa hora. */
  function tiempoEn(esc, k, t) {
    const met = esc.met;
    if (!met || k < 0) return null;
    const i = Math.floor(met.off + t);
    if (i < 0 || i >= met.horas) return null;
    const M = met.M, p = M.p[k][i], s = M.s[k][i], v = M.v[k][i], g = M.g[k][i];
    if (p == null && s == null && v == null && g == null) return null;
    const r = factorTiempo(p || 0, s || 0, v, g || 0);
    return { f: r.f, causa: r.causa, p: p || 0, s: s || 0, v, g: g || 0, temp: M.t ? M.t[k][i] : null, cod: M.c ? M.c[k][i] : null, punto: met.pts[k].n };
  }

  /** Tiempo que hace en (lat, lon) a la hora t (para el mapa). */
  function meteoEn(esc, lat, lon, t) {
    if (!esc.met) return null;
    return tiempoEn(esc, puntoMeteo(esc.met, lat, lon), t);
  }

  /* ---------- Precio del gasóleo ---------- */

  /** Precio del gasóleo A en la provincia más cercana (€/L con IVA), si hay tabla de precios. */
  function precioEn(esc, lat, lon) {
    const pr = esc.precios;
    if (!pr || !pr.provincias || !pr.provincias.length) return null;
    let mejor = null, dm = Infinity;
    for (const p of pr.provincias) {
      const dy = p.lat - lat, dx = (p.lon - lon) * 0.77, d = dx * dx + dy * dy;
      if (d < dm) { dm = d; mejor = p; }
    }
    return mejor;
  }

  /* ---------- Horarios de recepción de los clientes ---------- */

  /**
   * La base de datos no trae horarios de recepción. Se asigna uno a cada centro (siempre el
   * mismo para el mismo destino), con un reparto parecido al de la distribución alimentaria:
   * casi la mitad son plataformas abiertas 24 h; el resto recibe de lunes a sábado, todo el día
   * o solo por la mañana. Los domingos y festivos solo reciben las plataformas de 24 h.
   */
  const HORARIOS = [
    { id: '24h', nombre: 'Abierto 24 h todos los días', siempre: true },
    { id: 'ls', nombre: 'De lunes a sábado, de 5:00 a 22:00', abre: 5, cierra: 22, dias: [1, 2, 3, 4, 5, 6] },
    { id: 'manana', nombre: 'De lunes a sábado, de 6:00 a 14:00', abre: 6, cierra: 14, dias: [1, 2, 3, 4, 5, 6] }
  ];
  function horarioDe(dest) {
    const h = (Math.imul(Number(dest) + 7, 2654435761) >>> 0) % 100;
    return h < 45 ? HORARIOS[0] : h < 82 ? HORARIOS[1] : HORARIOS[2];
  }

  /** Primera hora ≥ t en que el cliente puede recibir y terminar la descarga (dur horas). */
  function aperturaDesde(esc, dest, t, dur) {
    if (esc.P.horarios !== 'reales') return t;
    const H = horarioDe(dest);
    if (H.siempre) return t;
    const { d } = diaHora(esc, t);
    for (let k = Math.max(0, d); k < d + 21; k++) {
      const idx = Math.min(k, esc.cal.dow.length - 1);
      if (esc.cal.fest[idx] || !H.dias.includes(esc.cal.dow[idx])) continue;
      const ini = k * 24 + H.abre - esc.cal.h0, fin = k * 24 + H.cierra - esc.cal.h0;
      const s = Math.max(t, ini);
      if (s + dur <= fin + 1e-9) return s;
    }
    return t;
  }

  /* ---------- Escenario: pedidos → nodos con ventana de tiempo ---------- */

  /**
   * Prepara el escenario: calcula para cada pedido cuándo está listo para salir
   * (readyH) y cuándo tiene que estar entregado como muy tarde (limiteH).
   * Todas las horas son relativas a t0 = el primer momento en que sale un camión.
   */
  function construirEscenario(data, P) {
    const origen = { lat: data.origen.lat, lon: data.origen.lon, nombre: 'Mataró' };
    let volEstimado = false;
    const crudo = data.pedidos.map(p => {
      const fp = fechaLocal(p.fecha);
      const dia = new Date(fp.getFullYear(), fp.getMonth(), fp.getDate());
      // Listo para salir: día siguiente + días de fabricación del producto más lento
      const listo = new Date(dia.getTime());
      listo.setDate(listo.getDate() + P.diasInicio + p.fab);
      listo.setHours(P.horaSalida, 0, 0, 0);
      let caduca;
      if (P.modeloCaducidad === 'literal') {
        // Fórmula del enunciado: Fecha Pedido + Tiempo Fabricación + Días Caducidad (mínimo)
        caduca = new Date(fp.getTime() + p.cad * H_DIA * 3600e3);
      } else {
        // Fabricación sincronizada: todo termina el mismo día y la vida útil cuenta desde ahí
        caduca = new Date(listo.getTime() + p.minc * H_DIA * 3600e3);
      }
      // Debe llegar con al menos 'vidaResidual' de su vida útil por delante
      const limite = new Date(caduca.getTime() - P.vidaResidual * p.minc * H_DIA * 3600e3);
      const d = data.destinos[p.dest];
      return { p, d, listo, caduca, limite };
    });
    const t0 = new Date(Math.min(...crudo.map(c => c.listo.getTime())));
    const h = x => (x.getTime() - t0.getTime()) / 3600e3;
    const nodos = crudo.map((c, i) => {
      // Volumen y peso: de Supabase si están; si no, la media de la BD del grupo (1,01 L y 0,66 kg por unidad)
      let m3 = c.p.m3, kg = c.p.kg;
      if (!(m3 > 0) || !(kg > 0)) { volEstimado = true; m3 = c.p.u * 0.00101; kg = c.p.u * 0.656; }
      return {
        i, id: c.p.id, dest: c.p.dest, lat: c.d.lat, lon: c.d.lon,
        ciudad: c.d.ciudad, prov: c.d.prov, u: c.p.u, imp: c.p.imp, cli: c.p.cli,
        m3, kg, pales: Math.ceil(m3 / P.m3Pale - 1e-9),
        readyH: h(c.listo), limiteH: h(c.limite), caducaH: h(c.caduca)
      };
    });
    // Matriz de distancias. Índice 0 = Mataró, i+1 = nodo i.
    // Con la tabla real (distancias.json) los km son por carretera y pueden ser distintos
    // en cada sentido (A→B ≠ B→A). Si falta un dato, se usa línea recta × factor.
    const pts = [origen, ...nodos];
    const n = pts.length;
    const dist = new Float64Array(n * n);
    const tabla = P.distancias === 'carretera' && data.distancias ? data.distancias : null;
    const fila = tabla ? new Map(tabla.ids.map((id, k) => [String(id), k])) : null;
    const idx = pts.map((p, a) => (tabla ? fila.get(a === 0 ? 'origen' : String(nodos[a - 1].dest)) : undefined));
    let reales = 0, estimadas = 0;
    for (let a = 0; a < n; a++)
      for (let b = 0; b < n; b++) {
        if (a === b) continue;
        let km = null;
        if (tabla && idx[a] !== undefined && idx[b] !== undefined) km = tabla.km[idx[a]][idx[b]];
        if (km == null) { km = haversine(pts[a], pts[b]) * P.factorCarretera; estimadas++; } else reales++;
        dist[a * n + b] = km;
      }
    const fuente = !tabla ? 'recta' : estimadas === 0 ? 'carretera' : 'mixta';

    // Horas de conducción sin tráfico de cada tramo.
    //  · 'carretera': el tiempo real del camión según OpenRouteService (tiene en cuenta el tipo
    //    de vía: autovía, nacional, travesías…), sin bajar nunca de km ÷ velMax (límite de la DGT).
    //  · 'media': km ÷ velocidad media, como pide el enunciado.
    const usarTiempoReal = tabla && P.tiempos === 'carretera' && Array.isArray(tabla.horas);
    const horas = new Float64Array(n * n);
    let tReales = 0;
    for (let a = 0; a < n; a++)
      for (let b = 0; b < n; b++) {
        if (a === b) continue;
        const km = dist[a * n + b];
        let hh = usarTiempoReal && idx[a] !== undefined && idx[b] !== undefined ? tabla.horas[idx[a]][idx[b]] : null;
        if (hh == null) hh = km / P.velocidad;
        else { hh = Math.max(hh, km / P.velMax); tReales++; }
        horas[a * n + b] = hh;
      }
    const tiempos = tReales === 0 ? 'media' : tReales === n * (n - 1) ? 'carretera' : 'mixta';

    // Calendario: hora del día en t0, tipo de día, día de la semana y festivos
    const h0 = t0.getHours() + t0.getMinutes() / 60;
    const dias = [], dow = [], fest = [];
    for (let d = 0; d < 120; d++) {
      const f = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + d);
      dias.push(tipoDia(f)); dow.push(f.getDay()); fest.push(esFestivo(f));
    }

    const esc = { origen, nodos, pts, dist, horas, n, t0, P, fuente, tiempos, reales, estimadas, volEstimado,
      cal: { h0, dias, dow, fest }, trozos: new Map(), incid: [], spans: new Map(), precios: data.precios || null };
    esc.met = P.meteo !== 'no' ? prepararMeteo(esc, data.meteo) : null;
    return esc;
  }

  /**
   * Trozos de un tramo A→B: [{f0, f1, z, k}]. f0 y f1 son la fracción del tramo (0 = salida,
   * 1 = llegada), z el área metropolitana que cruza (-1 si ninguna) y k el punto meteorológico
   * más cercano. Se muestrea la línea A→B cada ~3 km; para saber por dónde pasa basta con esa
   * aproximación. Los trozos se cortan a 8 km dentro de una ciudad y a 50 km fuera, para que el
   * tráfico y el tiempo se vuelvan a mirar a menudo.
   */
  function trozosTramo(esc, ia, ib) {
    const clave = ia * esc.n + ib;
    let r = esc.trozos.get(clave);
    if (r) return r;
    const a = esc.pts[ia], b = esc.pts[ib];
    const L = Math.max(0.01, haversine(a, b));
    const N = Math.min(500, Math.max(4, Math.ceil(L / 3)));
    const conZonas = (NIVEL_TRAFICO[esc.P.trafico] ?? 1) > 0;
    r = [];
    for (let s = 0; s < N; s++) {
      const f = (s + 0.5) / N, p = lerp(a, b, f);
      const z = conZonas ? areaEn(p.lat, p.lon) : -1;
      const k = esc.met ? puntoMeteo(esc.met, p.lat, p.lon) : -1;
      const ult = r[r.length - 1], maxF = (z >= 0 ? 8 : 50) / L;
      if (ult && ult.z === z && ult.k === k && (s + 1) / N - ult.f0 <= maxF + 1e-9) ult.f1 = (s + 1) / N;
      else r.push({ f0: s / N, f1: (s + 1) / N, z, k });
    }
    esc.trozos.set(clave, r);
    return r;
  }

  /* ---------- Incidencias imprevistas ---------- */

  /**
   * Trozos del tramo ia→ib afectados por cada incidencia: [{f0, f1, inc}].
   * Una incidencia afecta al tramo en el que se generó y a cualquier tramo cuya línea pase
   * a menos de su radio. Las que pone el usuario en el mapa traen sus tramos ya calculados
   * con el trazado real de las carreteras (inc.anclas).
   */
  function spansIncid(esc, ia, ib) {
    const clave = ia * esc.n + ib;
    let r = esc.spans.get(clave);
    if (r) return r;
    r = [];
    const a = esc.pts[ia], b = esc.pts[ib];
    const L = Math.max(0.01, haversine(a, b));
    const cosLat = Math.cos(a.lat * Math.PI / 180);
    const bx = (b.lon - a.lon) * 111.32 * cosLat, by = (b.lat - a.lat) * 111.32;
    const len2 = bx * bx + by * by || 1e-9;
    for (const inc of esc.incid) {
      const ancla = inc.anclas && inc.anclas.find(x => x.ia === ia && x.ib === ib);
      if (ancla) { r.push({ f0: ancla.f0, f1: ancla.f1, inc }); continue; }
      if (inc.via && inc.via.ia === ia && inc.via.ib === ib) {
        const m = inc.radio / L;
        r.push({ f0: Math.max(0, inc.via.f - m), f1: Math.min(1, inc.via.f + m), inc });
        continue;
      }
      if (inc.anclas) continue;   // puesta a mano con trazado real: solo cuentan sus tramos
      const px = (inc.lon - a.lon) * 111.32 * cosLat, py = (inc.lat - a.lat) * 111.32;
      const t = Math.max(0, Math.min(1, (px * bx + py * by) / len2));
      const dx = px - t * bx, dy = py - t * by, d = Math.sqrt(dx * dx + dy * dy);
      if (d <= inc.radio) {
        const m = Math.sqrt(inc.radio * inc.radio - d * d) / L;
        r.push({ f0: Math.max(0, t - m), f1: Math.min(1, t + m), inc });
      }
    }
    r.sort((x, y) => x.f0 - y.f0);
    esc.spans.set(clave, r);
    return r;
  }

  const TEXTOS = {
    accidente: ['Accidente entre dos turismos', 'Choque por alcance en el carril derecho', 'Camión averiado ocupando un carril', 'Salida de vía de un turismo'],
    retencion: ['Retención por exceso de vehículos', 'Tráfico lento por un vehículo averiado', 'Retención por un control de la Guardia Civil', 'Retención por un accidente en el sentido contrario'],
    obras: ['Obras: un carril cortado', 'Obras de asfaltado con paso alternativo', 'Obras en un puente: velocidad limitada a 60 km/h'],
    corte: ['Carretera cortada por un accidente grave', 'Corte por un desprendimiento de rocas', 'Corte por un incendio forestal', 'Corte por una prueba deportiva']
  };

  /**
   * Genera incidencias imprevistas sobre los viajes del plan (siempre las mismas con la misma
   * semilla). Se colocan donde pasan los camiones, para que afecten de verdad:
   *   accidente → retención parada de 15 min a 1 h 15 min mientras dura
   *   retencion → el tramo de 14 km alrededor va de 1,8 a 3,2 veces más lento
   *   obras ...... todo el reparto: el tramo va de 1,2 a 1,5 veces más lento
   *   corte ...... desvío de 12 a 52 km por otras carreteras
   */
  function generarIncidencias(esc, viajes, nivel, semilla) {
    const N = { pocas: 6, muchas: 16 }[nivel] || 0;
    if (!N) return [];
    const rnd = aleatorio(semilla * 9973 + 17);
    const elige = arr => arr[Math.floor(rnd() * arr.length) % arr.length];
    // Piernas con conducción, con su peso en km
    const piernas = [];
    for (const v of viajes) {
      const pts = [0, ...v.ruta.map(i => i + 1), 0];
      for (let k = 0; k + 1 < pts.length; k++) {
        const km = esc.dist[pts[k] * esc.n + pts[k + 1]];
        const trs = v.sim.tramos.filter(tr => tr.pierna === k && tr.tipo === 'conduce');
        if (km > 30 && trs.length) piernas.push({ v, k, ia: pts[k], ib: pts[k + 1], km, trs });
      }
    }
    const total = piernas.reduce((s, p) => s + p.km, 0);
    const lista = [];
    for (let i = 0; i < N && piernas.length; i++) {
      let x = rnd() * total, p = piernas[0];
      for (const q of piernas) { x -= q.km; if (x <= 0) { p = q; break; } }
      const f = 0.12 + 0.76 * rnd();
      // Hora a la que el camión pasa por ese punto
      let tPaso = p.trs[0].t0;
      for (const tr of p.trs) if (f >= tr.f0 && f <= tr.f1 + 1e-9) { tPaso = tr.t0 + (tr.f1 > tr.f0 ? (f - tr.f0) / (tr.f1 - tr.f0) : 0) * (tr.t1 - tr.t0); break; }
      const pos = lerp(esc.pts[p.ia], esc.pts[p.ib], f);
      const r = rnd();
      const tipo = r < 0.34 ? 'accidente' : r < 0.6 ? 'retencion' : r < 0.8 ? 'obras' : 'corte';
      const inc = { id: 'i' + (i + 1), tipo, lat: pos.lat, lon: pos.lon, via: { ia: p.ia, ib: p.ib, f }, viaje: p.v.num, pierna: p.k };
      if (tipo === 'accidente') Object.assign(inc, { t0: tPaso - 0.2 - 0.8 * rnd(), radio: 4, retraso: 0.25 + rnd(), texto: elige(TEXTOS.accidente) });
      if (tipo === 'retencion') Object.assign(inc, { t0: tPaso - 0.3 - 0.7 * rnd(), radio: 7, factor: 1.8 + 1.4 * rnd(), texto: elige(TEXTOS.retencion) });
      if (tipo === 'obras') Object.assign(inc, { t0: -48, t1: 24 * 60, radio: 4, factor: 1.2 + 0.3 * rnd(), texto: elige(TEXTOS.obras) });
      if (tipo === 'corte') Object.assign(inc, { t0: tPaso - 0.3 - rnd(), radio: 3, desvioKm: 12 + 40 * rnd(), texto: elige(TEXTOS.corte) });
      if (inc.t1 == null) inc.t1 = inc.t0 + (tipo === 'corte' ? 2 + 6 * rnd() : 1 + 2.5 * rnd());
      // Con nieve, el corte es por la nieve
      const met = meteoEn(esc, pos.lat, pos.lon, tPaso);
      if (tipo === 'corte' && met && met.s > 0.05) inc.texto = 'Carretera cortada a camiones por la nieve';
      inc.lugar = lugarCercano(esc, pos);
      lista.push(inc);
    }
    return lista;
  }

  /** Nombre del sitio más cercano (área metropolitana o provincia del destino más próximo). */
  function lugarCercano(esc, pos) {
    let mejor = null, dm = Infinity;
    for (const A of AREAS) { const d = haversine(pos, A); if (d < A.r + 15 && d < dm) { dm = d; mejor = 'cerca de ' + A.nombre; } }
    if (mejor) return mejor;
    let nd = null; dm = Infinity;
    for (const x of esc.nodos) { const d = haversine(pos, x); if (d < dm) { dm = d; nd = x; } }
    const dO = haversine(pos, esc.origen);
    if (dO < dm) return 'cerca de Mataró';
    return nd && nd.prov ? 'en la provincia de ' + nd.prov : 'en ruta';
  }

  /* ---------- Simulación de un viaje ---------- */

  /** Carga de una ruta: unidades, palés, kg y m³. */
  function cargaDe(esc, ruta) {
    let u = 0, pales = 0, kg = 0, m3 = 0;
    for (const i of ruta) { const nd = esc.nodos[i]; u += nd.u; pales += nd.pales; kg += nd.kg; m3 += nd.m3; }
    return { u, pales, kg, m3 };
  }

  /** ¿Cabe la carga en el vehículo? En flota homogénea se cuenta en unidades, como el enunciado. */
  function cabe(esc, c, veh) {
    if (esc.P.flota === 'homogenea') return c.u <= esc.P.capacidad;
    return c.pales <= veh.pales && c.kg <= veh.kg + 1e-6 && c.m3 <= veh.m3 + 1e-6;
  }

  /** Horas que tarda en cargarse el vehículo en Mataró. */
  function horasCarga(esc, ruta) {
    if (esc.P.flota === 'homogenea') return esc.P.carga;
    return esc.P.cargaFija + cargaDe(esc, ruta).pales * esc.P.minPaleCarga / 60;
  }

  /**
   * Simula un viaje Mataró → paradas → Mataró saliendo en 'inicioH' con el vehículo opc.veh.
   * Devuelve llegadas (hora de entrega de cada pedido), km, fin, consumos, horas de cada tipo y
   * los tramos (conduce / atasco / desvio / pausa / descanso / espera / descarga / repostaje)
   * que la interfaz usa para animar el camión y dibujar el Gantt.
   * Con opc.incid = true se aplican las incidencias imprevistas (ejecución real del plan).
   */
  function simularViaje(esc, ruta, inicioH, conTramos, opc) {
    opc = opc || {};
    const { P, nodos, dist, n } = esc;
    const veh = opc.veh || esc.vehRuta || null;
    const conIncid = !!opc.incid && esc.incid.length > 0;
    const completa = P.normativa === 'completa';
    const tramos = conTramos ? [] : null;
    const R = { km: 0, horasConduccion: 0, horasTrafico: 0, horasMeteo: 0, horasIncid: 0, horasEspera: 0, horasEsperaPagada: 0,
      horasTrabajo: 0, pausas: 0, descansos: 0, reducidos: 0, extendidos: 0, noches: 0, repostajes: [], litros: 0, litrosFrio: 0,
      kmDesvio: 0, incidencias: [], esperasCliente: 0 };
    const st = { t: inicioH, seguida: 0, dia: 0, jIni: inicioH, extHoy: false, ext: 0, red: 0, semana: 0 };
    const llegadas = new Array(ruta.length);
    let pierna = 0, kmDepo = 0, legBase = 0, ultimaDescarga = inicioH;
    let kgBordo = 0;
    for (const i of ruta) kgBordo += nodos[i].kg;
    let pa = esc.origen, pb = esc.origen;
    const consumoKm = () => (veh ? (veh.consumo + veh.consumoT * kgBordo / 1000) / 100 : 0);
    const autonomia = veh && veh.deposito ? veh.deposito / ((veh.consumo + veh.consumoT * veh.kg / 1000) / 100) * 0.85 : Infinity;

    const add = (tipo, t0, t1, f0, f1, info) => {
      if (!tramos || t1 - t0 < 1e-9) return;
      const m = info && info.m || 1, z = info && info.z != null ? info.z : -1, causa = info && info.causa || null;
      // Une con el anterior si es la misma conducción a casi el mismo ritmo (menos tramos que dibujar)
      const u = tramos[tramos.length - 1];
      if (tipo === 'conduce' && u && u.tipo === 'conduce' && u.pierna === pierna && u.z === z && u.causa === causa &&
          Math.abs(u.m - m) < 0.04 && Math.abs(u.t1 - t0) < 1e-9 && Math.abs(u.f1 - f0) < 1e-9) {
        u.t1 = t1; u.f1 = f1; u.m = Math.max(u.m, m); return;
      }
      tramos.push(Object.assign({ tipo, t0, t1, a: pa, b: pb, f0, f1, pierna, m, z, causa }, info && info.extra));
    };
    // Normativa: con la completa, jornada de 15 h si aún puede reducir el descanso (9 h), si no 13 h
    const amp = () => (completa ? (st.red < 3 ? 15 : 13) : Infinity);
    const limDia = () => (completa ? (st.extHoy ? 10 : 9) : P.maxDia);
    const durDescanso = () => (completa ? (st.red < 3 ? 9 : 11) : P.descansoDiario);
    const descanso = f => {
      let d = durDescanso(), semanal = false;
      if (completa && st.semana >= 56 - 1e-9) { d = 45; semanal = true; }
      const reducido = completa && !semanal && d < 11;
      add('descanso', st.t, st.t + d, f, f, { extra: { reducido, semanal } });
      st.t += d; st.seguida = 0; st.dia = 0; st.jIni = st.t; st.extHoy = false;
      if (reducido) { st.red++; R.reducidos++; }
      if (semanal) { st.semana = 0; st.red = 0; st.ext = 0; }
      R.descansos++; R.noches++;
    };
    const pausa = f => {
      add('pausa', st.t, st.t + P.pausa, f, f);
      st.t += P.pausa; st.seguida = 0; R.pausas++;
    };
    /** Conduce h horas (ya con tráfico y tiempo) avanzando de fa a fb del tramo, con pausas y descansos. */
    const avanzar = (h, fa, fb, info) => {
      let resto = h, hecho = 0;
      while (resto > 1e-9) {
        let tramo = Math.min(resto, P.maxSeguida - st.seguida, limDia() - st.dia, st.jIni + amp() - st.t);
        if (completa) tramo = Math.min(tramo, 56 - st.semana);
        if (tramo > 1e-9) {
          add(info.tipo || 'conduce', st.t, st.t + tramo, fa + (fb - fa) * hecho / h, fa + (fb - fa) * (hecho + tramo) / h, info);
          st.t += tramo; st.seguida += tramo; st.dia += tramo; st.semana += tramo;
          resto -= tramo; hecho += tramo;
        }
        if (resto > 1e-9) {
          const f = fa + (fb - fa) * hecho / h;
          // Día de 10 h (dos veces por semana) si con esa hora termina esta pierna
          if (completa && !st.extHoy && st.ext < 2 && st.dia >= 9 - 1e-9 && st.seguida < P.maxSeguida - 1e-9) {
            const falta = resto + legBase * (1 - fb);
            if (falta <= 1 + 1e-9 && st.t + falta <= st.jIni + amp()) { st.extHoy = true; st.ext++; R.extendidos++; continue; }
          }
          if (st.dia >= limDia() - 1e-9 || st.jIni + amp() - st.t <= 1e-9 || (completa && st.semana >= 56 - 1e-9) ||
              st.t + P.pausa + 0.05 > st.jIni + amp()) descanso(f);
          else pausa(f);
        }
      }
      R.horasConduccion += h;
    };
    /** Otro trabajo (descargar, repostar): no cuenta como conducción, pero sí para la jornada. */
    const trabajo = (h, tipo, f, extra) => {
      if (completa && st.t + h > st.jIni + amp() + 1e-9) descanso(f);
      add(tipo, st.t, st.t + h, f, f, { extra });
      st.t += h; R.horasTrabajo += h;
    };
    /** Espera (cliente cerrado). Si es larga sirve de descanso diario; si dura 45 min o más, de pausa. */
    const esperar = (hasta, f, extra) => {
      const w = hasta - st.t;
      if (w <= 1e-9) return;
      if (w >= durDescanso() - 1e-9) {
        const reducido = completa && w < 11 - 1e-9;
        add('espera', st.t, hasta, f, f, { extra: Object.assign({ descanso: true }, extra) });
        st.t = hasta; st.seguida = 0; st.dia = 0; st.jIni = hasta; st.extHoy = false;
        if (reducido) { st.red++; R.reducidos++; }
        R.descansos++; R.noches++; R.horasEspera += w;
        return;
      }
      if (completa && hasta > st.jIni + amp() + 1e-9) { descanso(f); esperar(hasta, f, extra); return; }
      add('espera', st.t, hasta, f, f, { extra });
      if (w >= P.pausa - 1e-9) st.seguida = 0;
      st.t = hasta; R.horasEspera += w; R.horasEsperaPagada += w;
    };
    const repostar = f => {
      const p = lerp(pa, pb, f), pr = precioEn(esc, p.lat, p.lon);
      trabajo(P.repostaje, 'repostaje', f, { precio: pr ? pr.precio : null, provincia: pr ? pr.nombre : null });
      R.repostajes.push({ t: st.t, precio: pr ? pr.precio : null, provincia: pr ? pr.nombre : null });
      kmDepo = 0;
    };
    /**
     * Conduce el tramo ia→ib (índices de la matriz) trozo a trozo: en cada trozo mira el tráfico
     * de esa hora, el tiempo que hace y las incidencias, y reposta si no le llega el gasóleo.
     */
    const conducir = (ia, ib) => {
      const base = esc.horas[ia * n + ib], kmT = dist[ia * n + ib];
      if (!(base > 1e-9)) return;
      legBase = base;
      const trozos = trozosTramo(esc, ia, ib);
      const spans = conIncid ? spansIncid(esc, ia, ib) : null;
      // Puntos de corte: los de los trozos y los bordes de las incidencias
      let cortes = trozos.map(r => r.f0);
      if (spans && spans.length) {
        for (const sp of spans) cortes.push(sp.f0, sp.f1);
        cortes = [...new Set(cortes.map(x => Math.round(x * 1e6) / 1e6))].filter(x => x >= 0 && x < 1).sort((x, y) => x - y);
      }
      cortes.push(1);
      const aplicadas = new Set();
      let it = 0;
      for (let c = 0; c + 1 < cortes.length; c++) {
        const fa = cortes[c], fb = cortes[c + 1];
        if (fb - fa < 1e-9) continue;
        const mid = (fa + fb) / 2;
        while (it + 1 < trozos.length && trozos[it].f1 <= mid) it++;
        const tr = trozos[it];
        let mi = 1, incTramo = null;
        if (spans) for (const sp of spans) {
          if (mid < sp.f0 || mid > sp.f1) continue;
          const inc = sp.inc;
          if (st.t < inc.t0 || st.t > inc.t1) continue;
          if ((inc.tipo === 'accidente' || inc.tipo === 'corte') && !aplicadas.has(inc.id)) {
            aplicadas.add(inc.id);
            if (inc.tipo === 'accidente') {
              // Cola parada: más larga cuanto antes llegue el camión después del accidente
              const h = inc.retraso * Math.max(0.3, (inc.t1 - st.t) / (inc.t1 - inc.t0));
              avanzar(h, fa, fa, { tipo: 'atasco', causa: 'accidente', extra: { inc: inc.id } });
              R.horasIncid += h; R.incidencias.push({ id: inc.id, h, km: 0 });
              R.litros += h * 3;  // al ralentí, unos 3 L/h
            } else {
              const h = inc.desvioKm / 55 + 0.15;   // desvío por carreteras secundarias
              avanzar(h, fa, fa, { tipo: 'desvio', causa: 'corte', extra: { inc: inc.id, km: inc.desvioKm } });
              R.km += inc.desvioKm; R.kmDesvio += inc.desvioKm; R.litros += inc.desvioKm * consumoKm() * 1.1; kmDepo += inc.desvioKm;
              R.horasIncid += h; R.incidencias.push({ id: inc.id, h, km: inc.desvioKm });
            }
          } else if ((inc.tipo === 'retencion' || inc.tipo === 'obras') && inc.factor > mi) {
            mi = inc.factor; incTramo = inc;
          }
        }
        const bt = base * (fb - fa), kmP = kmT * (fb - fa);
        if (veh && kmDepo + kmP > autonomia) repostar(fa);
        const mt = multiplicador(esc, tr.z, st.t);
        const met = tr.k >= 0 ? tiempoEn(esc, tr.k, st.t) : null;
        const mm = met ? met.f : 1;
        const m = Math.min(4, mt * mm * mi);
        let causa = null;
        if (mi > 1.01) causa = incTramo.tipo;
        else if (mm > 1.01 && mm >= mt) causa = met.causa;
        else if (mt > 1.01) causa = 'trafico';
        else if (mm > 1.01) causa = met.causa;
        avanzar(bt * m, fa, fb, { m, z: mt > 1.01 ? tr.z : -1, causa, extra: incTramo ? { inc: incTramo.id } : null });
        R.horasTrafico += bt * (mt - 1); R.horasMeteo += bt * mt * (mm - 1);
        if (mi > 1) {
          const extraH = bt * mt * mm * (mi - 1);
          R.horasIncid += extraH;
          const ya = R.incidencias.find(x => x.id === incTramo.id);
          if (ya) ya.h += extraH; else R.incidencias.push({ id: incTramo.id, h: extraH, km: 0 });
        }
        R.km += kmP; R.litros += kmP * consumoKm() * (1 + 0.15 * (m - 1)); kmDepo += kmP;   // en atasco gasta algo más
      }
    };

    let prev = 0;
    for (let k = 0; k < ruta.length; k++) {
      const nodo = nodos[ruta[k]];
      // Varios pedidos al mismo destino: se descargan juntos en la primera parada
      if (k > 0 && nodos[ruta[k - 1]].dest === nodo.dest) { llegadas[k] = llegadas[k - 1]; prev = ruta[k] + 1; continue; }
      pierna = k; pb = nodo;
      conducir(prev, ruta[k] + 1);
      let palesG = 0, kgG = 0;
      for (let j = k; j < ruta.length && nodos[ruta[j]].dest === nodo.dest; j++) { palesG += nodos[ruta[j]].pales; kgG += nodos[ruta[j]].kg; }
      const durDesc = P.flota === 'homogenea' ? P.descarga : P.descargaFija + palesG * P.minPale / 60;
      const abre = aperturaDesde(esc, nodo.dest, st.t, durDesc);
      if (abre > st.t + 1e-9) { R.esperasCliente++; esperar(abre, 1, { cliente: true, abre }); }
      llegadas[k] = st.t;
      trabajo(durDesc, 'descarga', 1, { pales: palesG });
      kgBordo = Math.max(0, kgBordo - kgG);
      ultimaDescarga = st.t;
      prev = ruta[k] + 1; pa = nodo;
    }
    pierna = ruta.length; pb = esc.origen;
    conducir(prev, 0);
    if (veh) R.litrosFrio = Math.max(0, ultimaDescarga - inicioH) * (veh.frio || 0);
    return Object.assign(R, { llegadas, finH: st.t, inicioH, tramos });
  }

  /** ¿Cumple el viaje capacidad y fechas límite? (los pedidos imposibles no bloquean) */
  function evaluar(esc, ruta, inicioH, veh) {
    veh = veh || esc.vehRuta;
    let inicio = inicioH;
    for (const i of ruta) inicio = Math.max(inicio, esc.nodos[i].readyH);
    const c = cargaDe(esc, ruta);
    if (!cabe(esc, c, veh)) return null;
    const sim = simularViaje(esc, ruta, inicio, false, { veh });
    for (let k = 0; k < ruta.length; k++) {
      const nd = esc.nodos[ruta[k]];
      if (!nd.imposible && sim.llegadas[k] > nd.limiteH + 1e-9) return null;
    }
    sim.carga = c; sim.u = c.u; sim.inicioH = inicio;
    return sim;
  }

  /** Para rutas que no cumplen plazos (pedidos imposibles): se simulan igualmente. */
  function forzar(esc, ruta, veh) {
    let inicio = 0;
    for (const i of ruta) inicio = Math.max(inicio, esc.nodos[i].readyH);
    const sim = simularViaje(esc, ruta, inicio, false, { veh: veh || esc.vehRuta });
    sim.carga = cargaDe(esc, ruta); sim.u = sim.carga.u; sim.inicioH = inicio;
    return sim;
  }

  /** Marca los pedidos que ni yendo directos llegan a tiempo (p. ej. modelo literal). */
  function marcarImposibles(esc) {
    let k = 0;
    for (const nd of esc.nodos) {
      nd.imposible = false;
      const sim = simularViaje(esc, [nd.i], nd.readyH, false, { veh: esc.vehRuta });
      if (sim.llegadas[0] > nd.limiteH + 1e-9) { nd.imposible = true; k++; }
    }
    return k;
  }

  /* ---------- Algoritmo 1: un vehículo por pedido ---------- */
  function rutasDirecto(esc) {
    return esc.nodos.map(nd => [nd.i]);
  }

  /* ---------- Algoritmo 2: vecino más cercano ---------- */
  function rutasVecino(esc) {
    const { nodos, dist, n } = esc;
    const libre = new Set(nodos.map(nd => nd.i));
    const rutas = [];
    while (libre.size) {
      const ruta = [];
      let actual = 0;
      for (;;) {
        let mejor = -1, mejorD = Infinity;
        for (const i of libre) {
          const d = dist[actual * n + i + 1];
          if (d < mejorD && evaluar(esc, [...ruta, i], 0)) { mejor = i; mejorD = d; }
        }
        if (mejor < 0) break;
        ruta.push(mejor); libre.delete(mejor); actual = mejor + 1;
      }
      if (!ruta.length) { const i = libre.values().next().value; ruta.push(i); libre.delete(i); }
      rutas.push(ruta);
    }
    return rutas;
  }

  /* ---------- Algoritmo 3: Clarke-Wright (ahorros) + mejora local ---------- */
  function kmRuta(esc, ruta) {
    const { dist, n } = esc;
    let km = 0, prev = 0;
    for (const i of ruta) { km += dist[prev * n + i + 1]; prev = i + 1; }
    return km + dist[prev * n];
  }

  function rutasAhorros(esc) {
    const { nodos, dist, n } = esc;
    // 1) Cada pedido empieza en su propia ruta
    const rutaDe = new Map();
    let rutas = nodos.map(nd => { const r = [nd.i]; rutaDe.set(nd.i, r); return r; });
    // 2) Ahorro de unir i y j: d(0,i) + d(0,j) - d(i,j)
    const ahorros = [];
    const ida = (x, y) => (dist[x * n + y] + dist[y * n + x]) / 2;   // A→B y B→A pueden diferir: media de los dos sentidos
    for (let a = 0; a < nodos.length; a++)
      for (let b = a + 1; b < nodos.length; b++) {
        const s = ida(0, a + 1) + ida(0, b + 1) - ida(a + 1, b + 1);
        if (s > 0) ahorros.push([s, a, b]);
      }
    ahorros.sort((x, y) => y[0] - x[0]);
    // 3) Unir rutas por los extremos mientras quepa y se llegue a tiempo
    for (const [, a, b] of ahorros) {
      const ra = rutaDe.get(a), rb = rutaDe.get(b);
      if (ra === rb) continue;
      if (!cabe(esc, cargaDe(esc, [...ra, ...rb]), esc.vehRuta)) continue;
      const opciones = [];
      if (ra[ra.length - 1] === a && rb[0] === b) opciones.push([...ra, ...rb]);
      if (rb[rb.length - 1] === b && ra[0] === a) opciones.push([...rb, ...ra]);
      if (ra[ra.length - 1] === a && rb[rb.length - 1] === b) opciones.push([...ra, ...rb.slice().reverse()]);
      if (ra[0] === a && rb[0] === b) opciones.push([...ra.slice().reverse(), ...rb]);
      let elegida = null, mejorKm = Infinity;
      for (const r of opciones) {
        const km = kmRuta(esc, r);
        if (km < mejorKm && evaluar(esc, r, 0)) { elegida = r; mejorKm = km; }
      }
      if (!elegida) continue;
      rutas = rutas.filter(r => r !== ra && r !== rb);
      rutas.push(elegida);
      for (const i of elegida) rutaDe.set(i, elegida);
    }
    // 4) 2-opt dentro de cada ruta
    rutas = rutas.map(r => dosOpt(esc, r));
    // 5) Recolocar pedidos entre rutas si baja el total de km
    rutas = recolocar(esc, rutas);
    return rutas.map(r => dosOpt(esc, r));
  }

  /** 2-opt: invierte tramos de la ruta mientras se acorte y siga siendo válida. */
  function dosOpt(esc, ruta) {
    if (ruta.length < 3) return ruta;
    let mejor = ruta.slice(), mejorKm = kmRuta(esc, mejor), mejora = true;
    while (mejora) {
      mejora = false;
      for (let i = 0; i < mejor.length - 1; i++)
        for (let j = i + 1; j < mejor.length; j++) {
          const cand = [...mejor.slice(0, i), ...mejor.slice(i, j + 1).reverse(), ...mejor.slice(j + 1)];
          const km = kmRuta(esc, cand);
          if (km < mejorKm - 1e-6 && evaluar(esc, cand, 0)) { mejor = cand; mejorKm = km; mejora = true; }
        }
    }
    return mejor;
  }

  /** Mueve un pedido a la mejor posición de otra ruta si el total de km baja. */
  function recolocar(esc, rutas) {
    rutas = rutas.map(r => r.slice());
    let mejora = true, vueltas = 0;
    while (mejora && vueltas++ < 8) {
      mejora = false;
      for (let ra = 0; ra < rutas.length; ra++) {
        for (let k = 0; k < rutas[ra].length; k++) {
          const i = rutas[ra][k];
          const sinI = rutas[ra].filter((_, x) => x !== k);
          const ganancia = kmRuta(esc, rutas[ra]) - (sinI.length ? kmRuta(esc, sinI) : 0);
          let mejor = null;
          for (let rb = 0; rb < rutas.length; rb++) {
            if (rb === ra) continue;
            if (!cabe(esc, cargaDe(esc, [...rutas[rb], i]), esc.vehRuta)) continue;
            const base = kmRuta(esc, rutas[rb]);
            for (let pos = 0; pos <= rutas[rb].length; pos++) {
              const cand = [...rutas[rb].slice(0, pos), i, ...rutas[rb].slice(pos)];
              const coste = kmRuta(esc, cand) - base;
              if (coste < ganancia - 1e-6 && (!mejor || coste < mejor.coste) && evaluar(esc, cand, 0))
                mejor = { rb, cand, coste };
            }
          }
          if (mejor) {
            rutas[mejor.rb] = mejor.cand;
            rutas[ra] = sinI;
            mejora = true;
            k--;
            if (!sinI.length) break;
          }
        }
      }
      rutas = rutas.filter(r => r.length);
    }
    return rutas;
  }

  /* ---------- Vehículo de cada viaje, flota, muelles y costes ---------- */

  /** Coste de un viaje (sin el coste fijo del vehículo, que va por días de flota). */
  function costeViaje(esc, sim, veh, cargaH) {
    const P = esc.P;
    if (P.costes === 'km') {
      const total = sim.km * P.costeKm;
      return { total, km: total, gasoleo: 0, frio: 0, conductor: 0, dietas: 0, mantenimiento: 0, peajes: 0,
        litros: sim.litros + sim.litrosFrio, co2: (sim.litros + sim.litrosFrio) * CO2_LITRO };
    }
    const gasoleo = sim.litros * P.precioGasoleo;
    const frio = sim.litrosFrio * P.precioGasoleo;
    const horasPagadas = sim.horasConduccion + sim.horasTrabajo + sim.horasEsperaPagada + (cargaH || 0);
    const conductor = horasPagadas * P.sueldoHora;
    const dietas = sim.noches * P.dietaNoche;
    const mantenimiento = sim.km * (veh ? veh.mantKm : 0.1);
    const peajes = sim.km * P.peajeKm;
    return { total: gasoleo + frio + conductor + dietas + mantenimiento + peajes, gasoleo, frio, conductor, dietas, mantenimiento, peajes,
      litros: sim.litros + sim.litrosFrio, co2: (sim.litros + sim.litrosFrio) * CO2_LITRO, horasPagadas };
  }

  /** El vehículo más barato que lleva la ruta y llega a tiempo (si ninguno llega, el que menos tarde). */
  function elegirVehiculo(esc, ruta) {
    const c = cargaDe(esc, ruta);
    let mejor = null;
    for (const v of esc.vehs) {
      if (!cabe(esc, c, v)) continue;
      const ev = evaluar(esc, ruta, 0, v) || forzar(esc, ruta, v);
      let tarde = 0;
      ruta.forEach((i, k) => { if (!esc.nodos[i].imposible && ev.llegadas[k] > esc.nodos[i].limiteH + 1e-9) tarde++; });
      const coste = costeViaje(esc, ev, v, horasCarga(esc, ruta)).total + v.fijoDia * Math.max(1, (ev.finH - ev.inicioH) / 24);
      if (!mejor || tarde < mejor.tarde || (tarde === mejor.tarde && coste < mejor.coste)) mejor = { v, tarde, coste };
    }
    return mejor ? mejor.v : esc.vehRuta;
  }

  /**
   * Un vehículo puede hacer varios viajes si vuelve a Mataró a tiempo de cargar y el
   * siguiente viaje sigue llegando antes de la fecha límite. Solo encadena viajes del
   * mismo tipo de vehículo. Se colocan primero los viajes con menos margen; cada viaje
   * va al vehículo que quede libre lo más tarde posible sin romper plazos (mejor ajuste).
   */
  function asignarFlota(esc, viajesIn) {
    const viajes = viajesIn.map((x, idx) => {
      const ev = evaluar(esc, x.ruta, 0, x.veh) || forzar(esc, x.ruta, x.veh);
      const margen = Math.min(...x.ruta.map((i, k) => esc.nodos[i].imposible ? Infinity : esc.nodos[i].limiteH - ev.llegadas[k]));
      return { idx, ruta: x.ruta, veh: x.veh, ev, margen };
    });
    viajes.sort((a, b) => a.margen - b.margen || (b.ev.finH - b.ev.inicioH) - (a.ev.finH - a.ev.inicioH));
    const camiones = [];
    for (const v of viajes) {
      // Un viaje con pedidos que ya van fuera de plazo no puede esperar a otro camión
      const sinEspera = v.ruta.some(i => esc.nodos[i].imposible);
      const L = horasCarga(esc, v.ruta);
      let elegido = null, evElegido = null;
      for (const c of camiones) {
        if (c.veh.id !== v.veh.id) continue;
        const inicio = c.libreH + L;
        if (sinEspera && inicio > v.ev.inicioH + 1e-9) continue;
        const ev = evaluar(esc, v.ruta, inicio, v.veh);
        if (ev && (!elegido || c.libreH > elegido.libreH)) { elegido = c; evElegido = ev; }
      }
      if (!elegido) {
        elegido = { id: camiones.length + 1, veh: v.veh, libreH: -Infinity, viajes: [] };
        camiones.push(elegido);
        evElegido = v.ev;
      }
      const sim = simularViaje(esc, v.ruta, evElegido.inicioH, true, { veh: v.veh });
      sim.carga = evElegido.carga; sim.u = evElegido.u;
      v.sim = sim; v.camion = elegido.id;
      elegido.viajes.push(v);
      elegido.libreH = sim.finH;
    }
    for (const c of camiones) c.viajes.sort((a, b) => a.sim.inicioH - b.sim.inicioH);
    return camiones;
  }

  /**
   * Muelles de carga de Mataró. Por orden de salida, cada viaje ocupa el primer muelle libre
   * desde que su mercancía está lista (el turno de noche puede empezar 'anticipoCarga' horas
   * antes) y su vehículo está en la base. Si no termina de cargar a tiempo, sale más tarde.
   */
  function programarMuelles(esc, camiones) {
    const P = esc.P;
    // Por orden de salida; a la misma hora, primero los que tienen menos margen
    const lista = camiones.flatMap(c => c.viajes.map(v => ({ v, c })))
      .sort((x, y) => x.v.sim.inicioH - y.v.sim.inicioH || x.v.margen - y.v.margen);
    const libre = new Array(Math.max(0, P.muelles | 0)).fill(-Infinity);
    const vuelta = new Map();
    let espera = 0;
    for (const { v, c } of lista) {
      const L = horasCarga(esc, v.ruta);
      if (!libre.length) {          // sin límite de muelles: se carga justo antes de salir
        v.cargaMuelle = { muelle: null, ini: v.sim.inicioH - L, fin: v.sim.inicioH };
        vuelta.set(c.id, v.sim.finH);
        continue;
      }
      const listo = Math.max(...v.ruta.map(i => esc.nodos[i].readyH)) - P.anticipoCarga;
      const enBase = vuelta.has(c.id) ? vuelta.get(c.id) : -Infinity;
      let d = 0;
      for (let k = 1; k < libre.length; k++) if (libre[k] < libre[d]) d = k;
      const ini = Math.max(listo, enBase, libre[d]), fin = ini + L;
      libre[d] = fin;
      if (fin > v.sim.inicioH + 1e-9) {       // la cola del muelle retrasa la salida
        espera += fin - v.sim.inicioH;
        const sim = simularViaje(esc, v.ruta, fin, true, { veh: v.veh });
        sim.carga = v.sim.carga; sim.u = v.sim.u;
        v.esperaMuelle = fin - v.sim.inicioH;
        v.sim = sim;
      }
      v.cargaMuelle = { muelle: d + 1, ini, fin };
      vuelta.set(c.id, v.sim.finH);
    }
    for (const c of camiones) c.viajes.sort((a, b) => a.sim.inicioH - b.sim.inicioH);
    return espera;
  }

  /** Coste total, retrasos y días de una solución. */
  function resumirSolucion(esc, camiones) {
    let coste = 0, tarde = 0, finH = 0;
    for (const c of camiones) for (const v of c.viajes) {
      coste += costeViaje(esc, v.sim, v.veh, horasCarga(esc, v.ruta)).total;
      v.ruta.forEach((i, k) => { if (v.sim.llegadas[k] > esc.nodos[i].limiteH + 1e-9) tarde++; });
      finH = Math.max(finH, v.sim.finH);
    }
    const dias = Math.max(1, Math.ceil(finH / 24));
    if (esc.P.costes !== 'km') for (const c of camiones) coste += c.veh.fijoDia * dias;
    return { coste, tarde, dias };
  }

  /* ---------- Ejecución real: el plan frente a las incidencias ---------- */

  /**
   * Vuelve a simular cada vehículo con las incidencias. El plan no las conocía: los viajes
   * salen a su hora (o más tarde si el vehículo vuelve tarde del viaje anterior) y siguen la
   * misma ruta, así que algunas entregas pueden llegar tarde.
   */
  function ejecutar(esc, camiones) {
    for (const c of camiones) {
      let libre = -Infinity;
      for (const v of c.viajes) {
        v.plan = v.sim;
        if (!esc.incid.length) continue;
        const inicio = Math.max(v.plan.inicioH, libre + horasCarga(esc, v.ruta));
        const sim = simularViaje(esc, v.ruta, inicio, true, { veh: v.veh, incid: true });
        sim.carga = v.plan.carga; sim.u = v.plan.u;
        v.sim = sim;
        libre = sim.finH;
      }
    }
  }

  /** Copia de los vehículos con los cambios del usuario y valores que falten. */
  function vehiculosDe(P) {
    const lista = Array.isArray(P.vehiculos) && P.vehiculos.length ? P.vehiculos : VEHICULOS;
    return VEHICULOS.map(base => Object.assign({}, base, lista.find(v => v.id === base.id) || {}));
  }

  /** Vehículo de la flota homogénea: un tráiler frigorífico, pero con la capacidad en unidades. */
  function vehiculoHomogeneo(P) {
    const t = vehiculosDe(P).find(v => v.id === 'trailer');
    return Object.assign({}, t, { id: 'homogeneo', nombre: 'Camión frigorífico', corto: 'Camión', modelo: 'Flota homogénea: todos iguales, capacidad en unidades' });
  }

  /* ---------- Orquestación ---------- */

  /* ---------- Algoritmo 4: IA propia (red neuronal entrenada por refuerzo) ---------- */
  function rutasIA(esc) {
    const IA = root.IARutas || (typeof require === 'function' ? require('./ia-rutas.js') : null);
    if (!IA || !esc.modeloIA) return null;
    const rutas = IA.rutas(esc, esc.modeloIA, esc.P.iaOpciones);
    // Híbrido (solo para el análisis): la IA construye y la búsqueda local de siempre pule
    if (esc.P.iaOpciones && esc.P.iaOpciones.mejora) return recolocar(esc, rutas.map(r => dosOpt(esc, r))).map(r => dosOpt(esc, r));
    return rutas;
  }

  /* ---------- Algoritmo 5: Google OR-Tools (resuelto antes en Python, ia/resolver_ortools.py) ---------- */
  /**
   * OR-Tools no funciona en el navegador: sus rutas se calculan antes con los parámetros por defecto
   * y aquí se comprueban con el simulador. Si con los ajustes actuales un viaje ya no cabe o no
   * llega a tiempo, se parte en trozos que sí (y se cuenta en esc.reparados).
   */
  function rutasExternas(esc, lista) {
    if (!lista) return null;
    const porId = new Map(esc.nodos.map(nd => [nd.id, nd.i]));
    const usados = new Set();
    const rutas = [];
    esc.reparados = 0;
    const sueltos = [];
    for (const ids of lista) {
      let r = ids.map(id => porId.get(id)).filter(i => i !== undefined && !usados.has(i));
      r.forEach(i => usados.add(i));
      if (!r.length) continue;
      if (evaluar(esc, r, 0)) { rutas.push(r); continue; }
      // Reparación: se sacan del viaje los pedidos que no caben o llegan tarde (el que más estorba primero)
      esc.reparados++;
      while (r.length && !evaluar(esc, r, 0)) {
        let mejor = -1, mejorKm = Infinity;
        for (let k = 0; k < r.length; k++) {
          const sin = r.filter((_, x) => x !== k);
          if (!sin.length || evaluar(esc, sin, 0)) { const km = sin.length ? kmRuta(esc, sin) : 0; if (km < mejorKm) { mejor = k; mejorKm = km; } }
        }
        if (mejor < 0) mejor = r.length - 1;      // ninguno arregla el viaje él solo: se quita el último
        sueltos.push(r[mejor]);
        r = r.filter((_, x) => x !== mejor);
      }
      if (r.length) rutas.push(r);
    }
    for (const nd of esc.nodos) if (!usados.has(nd.i)) sueltos.push(nd.i);   // pedidos nuevos
    // Cada pedido suelto va al hueco más barato de otro viaje donde quepa y llegue a tiempo; si no hay, solo
    for (const i of sueltos) {
      let mejor = null;
      for (let rb = 0; rb < rutas.length; rb++) {
        if (!cabe(esc, cargaDe(esc, [...rutas[rb], i]), esc.vehRuta)) continue;
        const base = kmRuta(esc, rutas[rb]);
        for (let pos = 0; pos <= rutas[rb].length; pos++) {
          const cand = [...rutas[rb].slice(0, pos), i, ...rutas[rb].slice(pos)];
          const coste = kmRuta(esc, cand) - base;
          if ((!mejor || coste < mejor.coste) && evaluar(esc, cand, 0)) mejor = { rb, cand, coste };
        }
      }
      if (mejor) rutas[mejor.rb] = mejor.cand; else rutas.push([i]);
    }
    return rutas;
  }
  function rutasORTools(esc) {
    const sol = esc.ortools && esc.ortools.soluciones;
    if (!sol) return null;
    const modo = esc.P.flota === 'homogenea' ? 'enunciado' : 'realista';
    const s = sol[`${modo}:${esc.vehRuta.id}`];
    return s ? rutasExternas(esc, s.rutas) : null;
  }

  const ALGORITMOS = {
    directo: { nombre: 'Un vehículo por pedido', fn: rutasDirecto },
    vecino: { nombre: 'Vecino más cercano', fn: rutasVecino },
    ahorros: { nombre: 'Ahorros + mejora local', fn: rutasAhorros },
    ia: { nombre: 'IA propia (red neuronal)', fn: rutasIA, necesita: 'iaModelo' },
    ortools: { nombre: 'Google OR-Tools', fn: rutasORTools, necesita: 'ortools' }
  };

  /**
   * Ejecuta un algoritmo y devuelve el plan completo con indicadores.
   * Con flota por tipos, las rutas se construyen pensando en cada tamaño de vehículo (cada
   * tamaño da rutas distintas); a cada ruta se le pone el vehículo más barato que la lleva a
   * tiempo, y se queda la alternativa más barata en total.
   * data.meteo (previsión), data.precios (gasóleo) y data.cortes (cortes puestos a mano) son opcionales.
   */
  function planificar(data, paramsUsuario) {
    const P = Object.assign({}, PARAMS_DEFECTO, paramsUsuario || {});
    P.vehiculos = vehiculosDe(P);
    const tIni = (typeof performance !== 'undefined' ? performance : Date).now();
    const esc = construirEscenario(data, P);

    let alternativas;
    if (P.flota === 'tipos') {
      esc.vehs = P.vehiculos.filter(v => v.usar).sort((a, b) => a.pales - b.pales || a.kg - b.kg);
      if (!esc.vehs.length) return { error: 'Activa al menos un tipo de vehículo en Ajustes.', P };
      const noCabe = esc.nodos.find(nd => !esc.vehs.some(v => cabe(esc, nd, v)));
      if (noCabe) {
        return { error: `El pedido ${noCabe.id} ocupa ${noCabe.pales} palés y pesa ${Math.round(noCabe.kg).toLocaleString('es-ES')} kg: no cabe en ningún vehículo activo. Activa uno más grande; un pedido no se puede repartir entre dos vehículos.`, P };
      }
      alternativas = esc.vehs.filter(v => esc.nodos.some(nd => cabe(esc, nd, v)));
    } else {
      esc.vehs = [vehiculoHomogeneo(P)];
      const maxU = Math.max(...esc.nodos.map(nd => nd.u));
      if (maxU > P.capacidad) {
        return { error: `Hay pedidos de ${maxU.toLocaleString('es-ES')} unidades y el camión solo admite ${P.capacidad.toLocaleString('es-ES')}. Sube la capacidad: un pedido no se puede repartir entre dos camiones.`, P };
      }
      alternativas = esc.vehs;
    }
    esc.vehRuta = alternativas[alternativas.length - 1];
    const imposibles = marcarImposibles(esc);
    esc.modeloIA = data.iaModelo || null;
    esc.ortools = data.ortools || null;
    esc._factible = r => evaluar(esc, r, 0);
    const alg = ALGORITMOS[P.algoritmo];
    if (!alg) return { error: `Algoritmo desconocido: ${P.algoritmo}`, P };
    if (alg.necesita && !data[alg.necesita]) return { error: `Faltan los datos de «${alg.nombre}» (web/data/${alg.necesita === 'iaModelo' ? 'ia-modelo' : 'ortools'}.json).`, P };

    let mejor = null;
    const probar = P.algoritmo === 'directo' ? [esc.vehRuta] : alternativas;
    const tAlg = (typeof performance !== 'undefined' ? performance : Date).now();
    for (const V of probar) {
      esc.vehRuta = V;
      esc.reparados = 0;
      const rutas = alg.fn(esc);
      if (!rutas) continue;                       // OR-Tools sin solución para este vehículo
      const viajesV = rutas.map(r => ({ ruta: r, veh: P.flota === 'tipos' ? elegirVehiculo(esc, r) : V }));
      const camiones = asignarFlota(esc, viajesV);
      const esperaMuelles = programarMuelles(esc, camiones);
      const res = resumirSolucion(esc, camiones);
      if (!mejor || res.tarde < mejor.tarde || (res.tarde === mejor.tarde && res.coste < mejor.coste - 1e-6))
        mejor = Object.assign({ V, camiones, esperaMuelles, reparados: esc.reparados || 0 }, res);
    }
    if (!mejor) return { error: `«${alg.nombre}» no tiene rutas para estos ajustes.`, P };
    const msAlgoritmo = (typeof performance !== 'undefined' ? performance : Date).now() - tAlg;
    esc.vehRuta = mejor.V;
    const camiones = mejor.camiones;
    const viajes = camiones.flatMap(c => c.viajes);
    viajes.sort((a, b) => a.camion - b.camion || a.sim.inicioH - b.sim.inicioH);
    viajes.forEach((v, k) => { v.num = k + 1; });

    // Incidencias imprevistas (generadas sobre el plan) y las que puso el usuario; ejecución real
    esc.incid = generarIncidencias(esc, viajes, P.incidencias, P.semilla).concat((data.cortes || []).map(x => Object.assign({}, x)));
    esc.spans = new Map();
    ejecutar(esc, camiones);

    // Estado de cada entrega (plan y realidad)
    const entregas = [];
    for (const v of viajes) {
      v.paradas = v.ruta.map((i, k) => {
        const nd = esc.nodos[i];
        const llegada = v.sim.llegadas[k], llegadaPlan = v.plan.llegadas[k];
        const margen = nd.limiteH - llegada;
        const e = { nodo: nd, llegadaH: llegada, llegadaPlanH: llegadaPlan, margenH: margen, aTiempo: margen >= -1e-9,
          aTiempoPlan: nd.limiteH - llegadaPlan >= -1e-9, retrasoH: llegada - llegadaPlan, viaje: v.num, camion: v.camion };
        entregas.push(e);
        return e;
      });
      v.margenMin = Math.min(...v.paradas.map(p => p.margenH));
      v.estado = v.margenMin < -1e-9 ? 'tarde' : v.margenMin < 6 ? 'justo' : 'ok';
      v.coste = costeViaje(esc, v.sim, v.veh, horasCarga(esc, v.ruta));
      v.costePlan = costeViaje(esc, v.plan, v.veh, horasCarga(esc, v.ruta));
      const c = v.sim.carga;
      v.ocupacion = P.flota === 'homogenea' ? c.u / P.capacidad : Math.max(c.pales / v.veh.pales, c.kg / v.veh.kg);
    }
    // Incidencias: a quién afectan y cuánto
    for (const inc of esc.incid) {
      inc.afectados = viajes.filter(v => v.sim.incidencias.some(x => x.id === inc.id))
        .map(v => ({ viaje: v.num, camion: v.camion, h: v.sim.incidencias.find(x => x.id === inc.id).h }));
    }

    const suma = f => viajes.reduce((s, v) => s + f(v), 0);
    const km = suma(v => v.sim.km);
    const finH = Math.max(...viajes.map(v => v.sim.finH));
    const dias = Math.max(1, Math.ceil(finH / 24));
    const desglose = { gasoleo: 0, frio: 0, conductor: 0, dietas: 0, mantenimiento: 0, peajes: 0, vehiculos: 0, km: 0 };
    for (const v of viajes) for (const k of Object.keys(desglose)) if (v.coste[k]) desglose[k] += v.coste[k];
    if (P.costes !== 'km') for (const c of camiones) desglose.vehiculos += c.veh.fijoDia * dias;
    const coste = Object.values(desglose).reduce((s, x) => s + x, 0);
    const costePlan = suma(v => v.costePlan.total) + (P.costes !== 'km' ? desglose.vehiculos : 0);
    const flotaTipos = {};
    for (const c of camiones) flotaTipos[c.veh.id] = (flotaTipos[c.veh.id] || 0) + 1;
    const horasCond = suma(v => v.sim.horasConduccion);
    const tFin = (typeof performance !== 'undefined' ? performance : Date).now();
    return {
      P, esc, camiones, viajes, entregas, imposibles, incidencias: esc.incid,
      kpi: {
        flota: camiones.length, flotaTipos, pensadaPara: mejor.V.nombre,
        viajes: viajes.length,
        km, kmPlan: suma(v => v.plan.km), kmDesvio: suma(v => v.sim.kmDesvio),
        fuente: esc.fuente, tiempos: esc.tiempos, meteo: esc.met ? esc.met.fuente : null, volEstimado: esc.volEstimado,
        coste, costePlan, desglose, costePedido: coste / esc.nodos.length,
        litros: suma(v => v.coste.litros), co2: suma(v => v.coste.co2),
        aTiempo: entregas.filter(e => e.aTiempo).length, aTiempoPlan: entregas.filter(e => e.aTiempoPlan).length,
        pedidos: esc.nodos.length,
        ocupacion: suma(v => v.ocupacion) / viajes.length,
        pales: esc.nodos.reduce((s, nd) => s + nd.pales, 0), kg: esc.nodos.reduce((s, nd) => s + nd.kg, 0),
        horasConduccion: horasCond,
        horasTrafico: suma(v => v.sim.horasTrafico), horasMeteo: suma(v => v.sim.horasMeteo), horasIncid: suma(v => v.sim.horasIncid),
        horasEspera: suma(v => v.sim.horasEspera), esperasCliente: suma(v => v.sim.esperasCliente), esperaMuelles: mejor.esperaMuelles,
        pausas: suma(v => v.sim.pausas), descansos: suma(v => v.sim.descansos), reducidos: suma(v => v.sim.reducidos),
        extendidos: suma(v => v.sim.extendidos), repostajes: suma(v => v.sim.repostajes.length),
        velMedia: (km - suma(v => v.sim.kmDesvio)) / Math.max(1e-9, horasCond - suma(v => v.sim.horasIncid)),
        finH, dias,
        ultimaEntregaH: Math.max(...entregas.map(e => e.llegadaH)),
        reparados: mejor.reparados, msAlgoritmo,
        ms: tFin - tIni
      }
    };
  }

  /* ---------- Lector del volcado SQL (para cargar otro escenario) ---------- */

  /** Lee un .sql exportado de BDIADelivery y lo convierte al formato del simulador. */
  function leerSQL(texto) {
    const tablas = {};
    const re = /INSERT INTO (\w+) \(([^)]*)\) VALUES\s*([\s\S]*?);\s*$/gm;
    let m;
    while ((m = re.exec(texto))) {
      const cols = m[2].split(',').map(s => s.trim());
      const filas = tablas[m[1]] || (tablas[m[1]] = []);
      for (const fila of separarFilas(m[3])) {
        const vals = separarCampos(fila), o = {};
        cols.forEach((c, k) => { o[c] = vals[k]; });
        filas.push(o);
      }
    }
    const req = ['Pedidos', 'LineasPedido', 'Productos', 'Destinos'];
    for (const t of req) if (!tablas[t]) throw new Error(`El fichero no tiene datos de la tabla ${t}.`);
    const prov = {};
    (tablas.Provincias || []).forEach(r => { prov[r.IdProvincia] = r.Nombre; });
    const prod = {};
    tablas.Productos.forEach(r => { prod[r.IdProducto] = { f: +r.TiempoFabricacionMedioDias, c: +r.CaducidadDias, p: +r.PrecioVenta }; });
    const destinos = {};
    tablas.Destinos.forEach(r => {
      destinos[r.IdDestino] = { ciudad: r.Ciudad, dir: r.Direccion, prov: prov[r.IdProvincia] || null, pais: r.Pais, cp: r.CodigoPostal, lat: +r.Latitud, lon: +r.Longitud };
    });
    const lineas = {};
    tablas.LineasPedido.forEach(r => { (lineas[r.IdPedido] || (lineas[r.IdPedido] = [])).push([r.IdProducto, +r.Cantidad]); });
    const pedidos = [];
    tablas.Pedidos.forEach(r => {
      const ls = lineas[r.IdPedido];
      if (!ls || !destinos[r.IdDestino]) return;
      let u = 0, imp = 0, cad = Infinity, fab = 0, minc = Infinity;
      for (const [pid, q] of ls) {
        const pr = prod[pid]; if (!pr) continue;
        u += q; imp += pr.p * q;
        cad = Math.min(cad, pr.f + pr.c); fab = Math.max(fab, pr.f); minc = Math.min(minc, pr.c);
      }
      pedidos.push({ id: +r.IdPedido, fecha: r.FechaPedido, cli: +r.IdCliente, dest: +r.IdDestino, lin: ls.length, u, imp: Math.round(imp * 100) / 100, cad, fab, minc });
    });
    const usados = {};
    pedidos.forEach(p => { usados[p.dest] = destinos[p.dest]; });
    return {
      origen: { nombre: 'IA DELIVERY SL · Mataró', lat: 41.5381, lon: 2.4445 },
      pedidos, destinos: usados,
      todosDestinos: Object.entries(destinos).map(([k, v]) => [+k, v.lat, v.lon]),
      stats: { nProductos: tablas.Productos.length, nDestinos: tablas.Destinos.length, nClientes: (tablas.Clientes || []).length, nPedidos: pedidos.length, nLineas: tablas.LineasPedido.length }
    };
  }

  function separarFilas(cuerpo) {
    const filas = []; let prof = 0, ini = -1, q = false;
    for (let i = 0; i < cuerpo.length; i++) {
      const c = cuerpo[i];
      if (q) { if (c === "'") { if (cuerpo[i + 1] === "'") i++; else q = false; } continue; }
      if (c === "'") q = true;
      else if (c === '(') { if (prof++ === 0) ini = i + 1; }
      else if (c === ')') { if (--prof === 0) filas.push(cuerpo.slice(ini, i)); }
    }
    return filas;
  }

  function separarCampos(fila) {
    const out = []; let prof = 0, cur = '', q = false;
    for (let i = 0; i < fila.length; i++) {
      const c = fila[i];
      if (q) { if (c === "'") { if (fila[i + 1] === "'") { cur += "'"; i++; } else q = false; } else cur += c; continue; }
      if (c === "'") { q = true; continue; }
      if (c === '(') prof++;
      if (c === ')') prof--;
      if (c === ',' && prof === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
    }
    out.push(cur.trim());
    return out;
  }

  const API = { PARAMS_DEFECTO, VEHICULOS, MODOS, ALGORITMOS, AREAS, HORARIOS, planificar, simularViaje, construirEscenario,
    multiplicador, meteoEn, factorTiempo, precioEn, horarioDe, haversine, leerSQL, lugarCercano };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.MotorRutas = API;
})(typeof self !== 'undefined' ? self : this);
