/* ==========================================================================
   Motor de rutas · IA DELIVERY SL
   --------------------------------------------------------------------------
   Resuelve un problema de rutas de vehículos (VRP) con:
     - capacidad del camión (unidades de producto, todas iguales)
     - fecha límite de entrega por pedido (caducidad del producto más perecedero)
     - un pedido siempre en un único camión (no se parte)
     - salida y vuelta a Mataró con el mismo conductor
     - normativa de conducción (4,5 h seguidas + pausa, 9 h/día + descanso)
     - tiempo real del camión en cada tramo (OpenRouteService) con el límite de la DGT
     - hora punta en las áreas metropolitanas según la hora y el día de la semana
   y después reparte los viajes entre camiones para saber la FLOTA MÍNIMA.

   Tres algoritmos para poder compararlos:
     directo   → un camión por pedido (lo que hace hoy la subcontrata)
     vecino    → vecino más cercano (voraz, rápido y sencillo)
     ahorros   → Clarke-Wright + 2-opt + recolocación entre rutas
   Funciona igual en el navegador (window.MotorRutas) y en Node (require).
   ========================================================================== */
(function (root) {
  'use strict';

  const H_DIA = 24;

  /** Parámetros por defecto. Todos se pueden cambiar desde la interfaz. */
  const PARAMS_DEFECTO = {
    algoritmo: 'ahorros',
    capacidad: 30000,          // unidades por camión
    tiempos: 'carretera',      // 'carretera' (tiempo real del camión en cada tramo) | 'media' (km ÷ velocidad media)
    velocidad: 75,             // km/h de media (modo 'media')
    velMax: 90,                // km/h: límite de la DGT para camiones en autovía. Ningún tramo va más rápido de media.
    trafico: 'normal',         // hora punta en áreas metropolitanas: 'no' | 'normal' | 'intenso'
    costeKm: 1.2,              // € por km recorrido (constante)
    distancias: 'carretera',   // 'carretera' (tabla real de OpenRouteService) | 'recta' (línea recta × factor)
    factorCarretera: 1.25,     // km por carretera / km en línea recta (si no hay tabla real)
    maxSeguida: 4.5,           // horas de conducción antes de una pausa
    pausa: 0.75,               // horas de pausa
    maxDia: 9,                 // horas de conducción al día
    descansoDiario: 11,        // horas de descanso diario
    descarga: 0.75,            // horas de descarga en cada parada
    carga: 1.5,                // horas para cargar el camión entre viajes
    vidaResidual: 0.7,         // fracción de vida útil que debe quedar al entregar
    modeloCaducidad: 'sincronizada', // 'sincronizada' | 'literal'
    diasInicio: 1,             // la fabricación empieza al día siguiente del pedido
    horaSalida: 6              // hora a la que salen los camiones cuando el pedido está listo
  };

  /* ---------- Geometría ---------- */

  /** Distancia en línea recta (km) entre dos puntos {lat, lon}. */
  function haversine(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /* ---------- Tráfico: hora punta en las áreas metropolitanas ---------- */

  /**
   * Áreas metropolitanas donde el tráfico frena a los camiones.
   * r = radio en km; pico = cuánto se alarga el tiempo de paso en plena hora punta
   * (1,85 = un 85 % más). Calibrado con el TomTom Traffic Index 2025: Valencia
   * (41,6 % de congestión media), Barcelona (41,1 %), Madrid y Murcia (30,1 %).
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

  /**
   * Intensidad de la hora punta (0 = vía libre, 1 = pico) a lo largo del día.
   * Puntos [hora, intensidad] que se unen con rectas.
   */
  const PERFILES = {
    laborable: [[0, 0], [6, 0.05], [7, 0.5], [7.5, 1], [9.5, 1], [10, 0.3], [13, 0.3], [14, 0.5], [15, 0.4], [17, 0.6], [17.5, 1], [19.5, 1], [20.5, 0.35], [22, 0.05], [24, 0]],
    viernes: [[0, 0], [6, 0.05], [7, 0.5], [7.5, 1], [9.5, 1], [10, 0.3], [13, 0.35], [14, 0.7], [15, 0.9], [16, 1], [20, 1], [21, 0.3], [22.5, 0.05], [24, 0]],
    sabado: [[0, 0], [9, 0.1], [11, 0.35], [14, 0.35], [15, 0.2], [19, 0.3], [21, 0.1], [24, 0]],
    domingo: [[0, 0], [10, 0.1], [17, 0.3], [19, 0.7], [21.5, 0.6], [23, 0.1], [24, 0]]   // también festivos: vuelta a las ciudades por la tarde
  };
  const NIVEL_TRAFICO = { no: 0, normal: 1, intenso: 1.4 };

  /** Festivos nacionales (mes-día) y Viernes Santo. Un festivo se comporta como un domingo. */
  const FESTIVOS = new Set(['01-01', '01-06', '05-01', '08-15', '10-12', '11-01', '12-06', '12-08', '12-25',
    '2026-04-03', '2027-03-26', '2028-04-14']);

  function tipoDia(f) {
    const md = String(f.getMonth() + 1).padStart(2, '0') + '-' + String(f.getDate()).padStart(2, '0');
    if (FESTIVOS.has(md) || FESTIVOS.has(f.getFullYear() + '-' + md)) return 'domingo';
    return ['domingo', 'laborable', 'laborable', 'laborable', 'laborable', 'viernes', 'sabado'][f.getDay()];
  }

  function interpolar(puntos, h) {
    for (let k = 1; k < puntos.length; k++) {
      const [h1, v1] = puntos[k];
      if (h <= h1) { const [h0, v0] = puntos[k - 1]; return v0 + (v1 - v0) * (h - h0) / (h1 - h0 || 1); }
    }
    return 0;
  }

  /** Cuánto se alarga el tiempo de paso por el área z en la hora t del plan (1 = nada). */
  function multiplicador(esc, z, t) {
    const nivel = NIVEL_TRAFICO[esc.P.trafico] ?? 1;
    if (z < 0 || !nivel) return 1;
    const abs = esc.cal.h0 + Math.max(0, t);
    const d = Math.floor(abs / 24), hora = abs - d * 24;
    const tipo = esc.cal.dias[Math.min(d, esc.cal.dias.length - 1)];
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

  /**
   * Trozos de un tramo A→B según el área que atraviesa: [{f0, f1, z}].
   * f0 y f1 son la fracción del tramo (0 = salida, 1 = llegada). Se muestrea la
   * línea A→B cada ~2 km; para saber qué áreas cruza basta con esa aproximación.
   */
  function trozosZona(esc, ia, ib) {
    const clave = ia * esc.n + ib;
    let r = esc.zonas.get(clave);
    if (r) return r;
    const a = esc.pts[ia], b = esc.pts[ib];
    const N = Math.min(600, Math.max(4, Math.ceil(haversine(a, b) / 2)));
    r = [];
    for (let k = 0; k < N; k++) {
      const f = (k + 0.5) / N;
      const z = areaEn(a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f);
      const ult = r[r.length - 1];
      if (ult && ult.z === z) ult.f1 = (k + 1) / N;
      else r.push({ f0: k / N, f1: (k + 1) / N, z });
    }
    esc.zonas.set(clave, r);
    return r;
  }

  /* ---------- Escenario: pedidos → nodos con ventana de tiempo ---------- */

  function fechaLocal(str) {           // '2026-11-25 17:26:37' → Date (hora local)
    const [d, t = '00:00:00'] = str.split(' ');
    const [y, m, dd] = d.split('-').map(Number);
    const [hh, mi, ss] = t.split(':').map(Number);
    return new Date(y, m - 1, dd, hh, mi, ss || 0);
  }

  /**
   * Prepara el escenario: calcula para cada pedido cuándo está listo para salir
   * (readyH) y cuándo tiene que estar entregado como muy tarde (limiteH).
   * Todas las horas son relativas a t0 = el primer momento en que sale un camión.
   */
  function construirEscenario(data, P) {
    const origen = { lat: data.origen.lat, lon: data.origen.lon };
    const crudo = data.pedidos.map(p => {
      const fp = fechaLocal(p.fecha);
      const dia = new Date(fp.getFullYear(), fp.getMonth(), fp.getDate());
      // Listo para salir: día siguiente + días de fabricación del producto más lento
      const listo = new Date(dia.getTime());
      listo.setDate(listo.getDate() + P.diasInicio + p.fab);
      listo.setHours(P.horaSalida, 0, 0, 0);
      let caduca, limite;
      if (P.modeloCaducidad === 'literal') {
        // Fórmula del enunciado: Fecha Pedido + Tiempo Fabricación + Días Caducidad (mínimo)
        caduca = new Date(fp.getTime() + p.cad * H_DIA * 3600e3);
      } else {
        // Fabricación sincronizada: todo termina el mismo día y la vida útil cuenta desde ahí
        caduca = new Date(listo.getTime() + p.minc * H_DIA * 3600e3);
      }
      // Debe llegar con al menos 'vidaResidual' de su vida útil por delante
      limite = new Date(caduca.getTime() - P.vidaResidual * p.minc * H_DIA * 3600e3);
      const d = data.destinos[p.dest];
      return { p, d, listo, caduca, limite };
    });
    const t0 = new Date(Math.min(...crudo.map(c => c.listo.getTime())));
    const h = x => (x.getTime() - t0.getTime()) / 3600e3;
    const nodos = crudo.map((c, i) => ({
      i, id: c.p.id, dest: c.p.dest, lat: c.d.lat, lon: c.d.lon,
      ciudad: c.d.ciudad, prov: c.d.prov, u: c.p.u, imp: c.p.imp, cli: c.p.cli,
      readyH: h(c.listo), limiteH: h(c.limite), caducaH: h(c.caduca)
    }));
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
        let h = usarTiempoReal && idx[a] !== undefined && idx[b] !== undefined ? tabla.horas[idx[a]][idx[b]] : null;
        if (h == null) h = km / P.velocidad;
        else { h = Math.max(h, km / P.velMax); tReales++; }
        horas[a * n + b] = h;
      }
    const tiempos = tReales === 0 ? 'media' : tReales === n * (n - 1) ? 'carretera' : 'mixta';

    // Calendario para la hora punta: hora del día en t0 y tipo de cada día del plan
    const h0 = t0.getHours() + t0.getMinutes() / 60;
    const dias = [];
    for (let d = 0; d < 120; d++) dias.push(tipoDia(new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + d)));

    return { origen, nodos, pts, dist, horas, n, t0, P, fuente, tiempos, reales, estimadas, cal: { h0, dias }, zonas: new Map() };
  }

  /* ---------- Simulación de un viaje con normativa de conducción ---------- */

  /**
   * Simula un viaje Mataró → paradas → Mataró saliendo en 'inicioH'.
   * Devuelve llegadas, km, fin, y los tramos (conduce / pausa / descanso / descarga)
   * que la interfaz usa para animar el camión.
   */
  function simularViaje(esc, ruta, inicioH, conTramos) {
    const { P, nodos, dist, n } = esc;
    const tramos = conTramos ? [] : null;
    const st = { t: inicioH, seguida: 0, dia: 0 };
    let km = 0, horasConduccion = 0, horasTrafico = 0, prev = 0, prevPt = esc.origen;
    const llegadas = new Array(ruta.length);
    // 'pierna' = qué tramo del viaje es: 0 = Mataró→1ª parada, 1 = 1ª→2ª…, ruta.length = vuelta a Mataró.
    // El mapa lo usa para mover el camión por la carretera real de esa pierna.
    let pierna = 0;
    const addTramo = (tipo, t0, t1, a, b, f0, f1, m = 1, z = -1) => {
      if (!tramos) return;
      // Une con el anterior si es la misma conducción a casi el mismo ritmo (menos tramos que dibujar)
      const u = tramos[tramos.length - 1];
      if (tipo === 'conduce' && u && u.tipo === 'conduce' && u.pierna === pierna && u.z === z &&
          Math.abs(u.m - m) < 0.04 && Math.abs(u.t1 - t0) < 1e-9 && Math.abs(u.f1 - f0) < 1e-9) {
        u.t1 = t1; u.f1 = f1; u.m = Math.max(u.m, m); return;
      }
      tramos.push({ tipo, t0, t1, a, b, f0, f1, pierna, m, z });
    };
    /** Conduce 'horas' (ya con tráfico) avanzando de fa a fb del tramo, con pausas y descansos. */
    const avanzar = (horas, fa, fb, m, z, a, b) => {
      let resto = horas, hecho = 0;
      while (resto > 1e-9) {
        const tramo = Math.min(resto, P.maxSeguida - st.seguida, P.maxDia - st.dia);
        if (tramo > 1e-9) {
          addTramo('conduce', st.t, st.t + tramo, a, b, fa + (fb - fa) * hecho / horas, fa + (fb - fa) * (hecho + tramo) / horas, m, z);
          st.t += tramo; st.seguida += tramo; st.dia += tramo;
          resto -= tramo; hecho += tramo;
        }
        if (resto > 1e-9) {
          const f = fa + (fb - fa) * hecho / horas;
          if (st.dia >= P.maxDia - 1e-9) {
            addTramo('descanso', st.t, st.t + P.descansoDiario, a, b, f, f);
            st.t += P.descansoDiario; st.dia = 0; st.seguida = 0;
          } else {
            addTramo('pausa', st.t, st.t + P.pausa, a, b, f, f);
            st.t += P.pausa; st.seguida = 0;
          }
        }
      }
      horasConduccion += horas;
      horasTrafico += horas - horas / m;
    };
    /**
     * Conduce el tramo ia→ib (índices de la matriz). Fuera de las áreas metropolitanas
     * va a su ritmo normal; dentro, en pasos de 6 minutos, cada uno con el tráfico de esa hora.
     */
    const conducir = (ia, ib, a, b) => {
      const base = esc.horas[ia * n + ib];
      if (!(base > 1e-9)) return;
      const trozos = (NIVEL_TRAFICO[P.trafico] ?? 1) > 0 ? trozosZona(esc, ia, ib) : [{ f0: 0, f1: 1, z: -1 }];
      for (const r of trozos) {
        const bt = base * (r.f1 - r.f0);
        if (r.z < 0) { avanzar(bt, r.f0, r.f1, 1, -1, a, b); continue; }
        const pasos = Math.max(1, Math.ceil(bt / 0.1));
        for (let s = 0; s < pasos; s++) {
          const fa = r.f0 + (r.f1 - r.f0) * s / pasos, fb = r.f0 + (r.f1 - r.f0) * (s + 1) / pasos;
          const m = multiplicador(esc, r.z, st.t);
          avanzar(bt / pasos * m, fa, fb, m, r.z, a, b);
        }
      }
    };
    for (let k = 0; k < ruta.length; k++) {
      pierna = k;
      const nodo = nodos[ruta[k]];
      const idx = ruta[k] + 1;
      const d = dist[prev * n + idx];
      if (d > 1e-6) conducir(prev, idx, prevPt, nodo);
      km += d;
      llegadas[k] = st.t;
      // Descarga una vez por destino (si el siguiente pedido va al mismo sitio, no se repite)
      const siguienteMismo = k + 1 < ruta.length && nodos[ruta[k + 1]].dest === nodo.dest;
      if (!siguienteMismo) {
        addTramo('descarga', st.t, st.t + P.descarga, nodo, nodo, 1, 1);
        st.t += P.descarga;
      }
      prev = idx; prevPt = nodo;
    }
    pierna = ruta.length;
    const vuelta = dist[prev * n + 0];
    if (vuelta > 1e-6) conducir(prev, 0, prevPt, esc.origen);
    km += vuelta;
    return { llegadas, km, finH: st.t, horasConduccion, horasTrafico, tramos };
  }

  /** ¿Cumple el viaje capacidad y fechas límite? (los pedidos imposibles no bloquean) */
  function evaluar(esc, ruta, inicioH) {
    let u = 0, inicio = inicioH;
    for (const i of ruta) { u += esc.nodos[i].u; inicio = Math.max(inicio, esc.nodos[i].readyH); }
    if (u > esc.P.capacidad) return null;
    const sim = simularViaje(esc, ruta, inicio, false);
    for (let k = 0; k < ruta.length; k++) {
      const nd = esc.nodos[ruta[k]];
      if (!nd.imposible && sim.llegadas[k] > nd.limiteH + 1e-9) return null;
    }
    sim.u = u; sim.inicioH = inicio;
    return sim;
  }

  /** Marca los pedidos que ni yendo directos llegan a tiempo (p. ej. modelo literal). */
  function marcarImposibles(esc) {
    let k = 0;
    for (const nd of esc.nodos) {
      nd.imposible = false;
      const sim = simularViaje(esc, [nd.i], nd.readyH, false);
      if (sim.llegadas[0] > nd.limiteH + 1e-9) { nd.imposible = true; k++; }
    }
    return k;
  }

  /* ---------- Algoritmo 1: un camión por pedido ---------- */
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
    for (let a = 0; a < nodos.length; a++)
      for (let b = a + 1; b < nodos.length; b++) {
        // Con distancias por carretera A→B y B→A pueden diferir: se usa la media de los dos sentidos
        const ida = (x, y) => (dist[x * n + y] + dist[y * n + x]) / 2;
        const s = ida(0, a + 1) + ida(0, b + 1) - ida(a + 1, b + 1);
        if (s > 0) ahorros.push([s, a, b]);
      }
    ahorros.sort((x, y) => y[0] - x[0]);
    // 3) Unir rutas por los extremos mientras quepa y se llegue a tiempo
    for (const [, a, b] of ahorros) {
      const ra = rutaDe.get(a), rb = rutaDe.get(b);
      if (ra === rb) continue;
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

  /* ---------- Asignación de viajes a camiones (flota mínima) ---------- */

  /**
   * Un camión puede hacer varios viajes si vuelve a Mataró a tiempo de cargar
   * y el siguiente viaje sigue llegando antes de la fecha límite.
   * Se colocan primero los viajes con menos margen; cada viaje va al camión que
   * quede libre lo más tarde posible sin romper plazos (mejor ajuste).
   */
  function asignarFlota(esc, rutas) {
    const viajes = rutas.map((ruta, idx) => {
      const ev = evaluar(esc, ruta, 0) || forzar(esc, ruta);
      const margen = Math.min(...ruta.map((i, k) => esc.nodos[i].imposible ? Infinity : esc.nodos[i].limiteH - ev.llegadas[k]));
      return { idx, ruta, ev, margen };
    });
    viajes.sort((a, b) => a.margen - b.margen || (b.ev.finH - b.ev.inicioH) - (a.ev.finH - a.ev.inicioH));
    const camiones = [];
    for (const v of viajes) {
      // Un viaje con pedidos que ya van fuera de plazo no puede esperar a otro camión
      const sinEspera = v.ruta.some(i => esc.nodos[i].imposible);
      let elegido = null, evElegido = null;
      for (const c of camiones) {
        const inicio = c.libreH + esc.P.carga;
        if (sinEspera && inicio > v.ev.inicioH + 1e-9) continue;
        const ev = evaluar(esc, v.ruta, inicio);
        if (ev && (!elegido || c.libreH > elegido.libreH)) { elegido = c; evElegido = ev; }
      }
      if (!elegido) {
        elegido = { id: camiones.length + 1, libreH: -Infinity, viajes: [] };
        camiones.push(elegido);
        evElegido = v.ev;
      }
      const sim = simularViaje(esc, v.ruta, evElegido.inicioH, true);
      sim.u = evElegido.u; sim.inicioH = evElegido.inicioH;
      v.sim = sim; v.camion = elegido.id;
      elegido.viajes.push(v);
      elegido.libreH = sim.finH;
    }
    for (const c of camiones) c.viajes.sort((a, b) => a.sim.inicioH - b.sim.inicioH);
    return camiones;
  }

  /** Para rutas que no cumplen plazos (pedidos imposibles): se simulan igualmente. */
  function forzar(esc, ruta) {
    let u = 0, inicio = 0;
    for (const i of ruta) { u += esc.nodos[i].u; inicio = Math.max(inicio, esc.nodos[i].readyH); }
    const sim = simularViaje(esc, ruta, inicio, false);
    sim.u = u; sim.inicioH = inicio;
    return sim;
  }

  /* ---------- Orquestación ---------- */

  const ALGORITMOS = {
    directo: { nombre: 'Un camión por pedido', fn: rutasDirecto },
    vecino: { nombre: 'Vecino más cercano', fn: rutasVecino },
    ahorros: { nombre: 'Ahorros + mejora local', fn: rutasAhorros }
  };

  /** Ejecuta un algoritmo y devuelve el plan completo con indicadores. */
  function planificar(data, paramsUsuario) {
    const P = Object.assign({}, PARAMS_DEFECTO, paramsUsuario || {});
    const tIni = (typeof performance !== 'undefined' ? performance : Date).now();
    const esc = construirEscenario(data, P);
    const imposibles = marcarImposibles(esc);
    const maxU = Math.max(...esc.nodos.map(nd => nd.u));
    if (maxU > P.capacidad) {
      return { error: `Hay pedidos de ${maxU.toLocaleString('es-ES')} unidades y el camión solo admite ${P.capacidad.toLocaleString('es-ES')}. Sube la capacidad: un pedido no se puede repartir entre dos camiones.`, P };
    }
    const rutas = ALGORITMOS[P.algoritmo].fn(esc);
    const camiones = asignarFlota(esc, rutas);
    const viajes = camiones.flatMap(c => c.viajes);
    viajes.sort((a, b) => a.camion - b.camion || a.sim.inicioH - b.sim.inicioH);
    viajes.forEach((v, k) => { v.num = k + 1; });

    // Estado de cada entrega
    const entregas = [];
    for (const v of viajes) {
      v.paradas = v.ruta.map((i, k) => {
        const nd = esc.nodos[i];
        const llegada = v.sim.llegadas[k];
        const margen = nd.limiteH - llegada;
        const e = { nodo: nd, llegadaH: llegada, margenH: margen, aTiempo: margen >= -1e-9, viaje: v.num, camion: v.camion };
        entregas.push(e);
        return e;
      });
      v.margenMin = Math.min(...v.paradas.map(p => p.margenH));
      v.estado = v.margenMin < -1e-9 ? 'tarde' : v.margenMin < 6 ? 'justo' : 'ok';
    }
    const km = viajes.reduce((s, v) => s + v.sim.km, 0);
    const uTot = esc.nodos.reduce((s, nd) => s + nd.u, 0);
    const tFin = (typeof performance !== 'undefined' ? performance : Date).now();
    return {
      P, esc, camiones, viajes, entregas, imposibles,
      kpi: {
        flota: camiones.length,
        viajes: viajes.length,
        km,
        fuente: esc.fuente,
        coste: km * P.costeKm,
        costePedido: km * P.costeKm / esc.nodos.length,
        aTiempo: entregas.filter(e => e.aTiempo).length,
        pedidos: esc.nodos.length,
        ocupacion: uTot / (viajes.length * P.capacidad),
        horasConduccion: viajes.reduce((s, v) => s + v.sim.horasConduccion, 0),
        horasTrafico: viajes.reduce((s, v) => s + v.sim.horasTrafico, 0),
        velMedia: km / Math.max(1e-9, viajes.reduce((s, v) => s + v.sim.horasConduccion, 0)),
        tiempos: esc.tiempos,
        finH: Math.max(...viajes.map(v => v.sim.finH)),
        ultimaEntregaH: Math.max(...entregas.map(e => e.llegadaH)),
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

  const API = { PARAMS_DEFECTO, ALGORITMOS, AREAS, planificar, simularViaje, construirEscenario, multiplicador, haversine, leerSQL };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.MotorRutas = API;
})(typeof self !== 'undefined' ? self : this);
