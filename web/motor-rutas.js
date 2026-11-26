/* ==========================================================================
   Motor de rutas · IA DELIVERY SL
   --------------------------------------------------------------------------
   Resuelve un problema de rutas de vehículos (VRP) con:
     - capacidad del camión (unidades de producto, todas iguales)
     - fecha límite de entrega por pedido (caducidad del producto más perecedero)
     - un pedido siempre en un único camión (no se parte)
     - salida y vuelta a Mataró con el mismo conductor
     - normativa de conducción (4,5 h seguidas + pausa, 9 h/día + descanso)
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
    velocidad: 75,             // km/h de media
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
    return { origen, nodos, dist, n, t0, P, fuente, reales, estimadas };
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
    let km = 0, horasConduccion = 0, prev = 0, prevPt = esc.origen;
    const llegadas = new Array(ruta.length);
    // 'pierna' = qué tramo del viaje es: 0 = Mataró→1ª parada, 1 = 1ª→2ª…, ruta.length = vuelta a Mataró.
    // El mapa lo usa para mover el camión por la carretera real de esa pierna.
    let pierna = 0;
    const addTramo = (tipo, t0, t1, a, b, f0, f1) => {
      if (tramos) tramos.push({ tipo, t0, t1, a, b, f0, f1, pierna });
    };
    const conducir = (horas, a, b) => {
      let resto = horas, hecho = 0;
      while (resto > 1e-9) {
        const tramo = Math.min(resto, P.maxSeguida - st.seguida, P.maxDia - st.dia);
        if (tramo > 1e-9) {
          addTramo('conduce', st.t, st.t + tramo, a, b, hecho / horas, (hecho + tramo) / horas);
          st.t += tramo; st.seguida += tramo; st.dia += tramo;
          resto -= tramo; hecho += tramo;
        }
        if (resto > 1e-9) {
          const f = hecho / horas;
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
    };
    for (let k = 0; k < ruta.length; k++) {
      pierna = k;
      const nodo = nodos[ruta[k]];
      const idx = ruta[k] + 1;
      const d = dist[prev * n + idx];
      if (d > 1e-6) conducir(d / P.velocidad, prevPt, nodo);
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
    conducir(vuelta / P.velocidad, prevPt, esc.origen);
    km += vuelta;
    return { llegadas, km, finH: st.t, horasConduccion, tramos };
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

  const API = { PARAMS_DEFECTO, ALGORITMOS, planificar, simularViaje, construirEscenario, haversine, leerSQL };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.MotorRutas = API;
})(typeof self !== 'undefined' ? self : this);
