/**
 * IA propia de rutas: la red neuronal entrenada en Python (ia/entrenar.py) funcionando en el navegador.
 *
 * La red tiene dos partes:
 *  · Codificador: convierte cada pedido (posición, cuánto ocupa, cuándo caduca) en un vector de
 *    128 números, mirando a la vez todos los demás pedidos con "atención" (3 capas, 8 cabezas).
 *  · Decodificador: construye las rutas paso a paso. En cada paso puntúa todos los destinos
 *    posibles según dónde está el vehículo y cuánto le queda, y elige el mejor. Volver a Mataró
 *    cierra el viaje y empieza otro.
 * Se prueban varias salidas distintas y el mapa girado/reflejado (8 simetrías) y se queda el
 * reparto con menos km. Cada destino elegido se comprueba con el simulador completo (capacidad,
 * caducidad, normativa del conductor, tráfico…), así que la IA nunca propone un viaje imposible.
 *
 * Pesos: web/data/ia-modelo.json (los genera ia/exportar_pesos.py).
 */
(function (root) {
  'use strict';

  const LON0 = -9.6, LAT0 = 35.8, COS_LAT = Math.cos(40 * Math.PI / 180), ESCALA = 10.1;
  const LIMITE_ESCALA = 72, DRIVE_ESCALA = 27;

  /* ---------- Pesos ---------- */
  function b64aFloat32(b64) {
    let bin;
    if (typeof atob === 'function') bin = atob(b64);
    else bin = Buffer.from(b64, 'base64').toString('binary');
    const buf = new ArrayBuffer(bin.length);
    const u8 = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Float32Array(buf);
  }
  const cachePesos = new WeakMap();
  function pesos(modelo) {
    let W = cachePesos.get(modelo);
    if (!W) {
      W = {};
      for (const [k, v] of Object.entries(modelo.pesos)) W[k] = b64aFloat32(v);
      cachePesos.set(modelo, W);
    }
    return W;
  }

  /* ---------- Álgebra mínima (matrices en Float32Array, fila a fila) ---------- */
  /** y = x·Wᵀ + b, con W de forma [dout, din] como en PyTorch. */
  function lineal(x, n, din, W, b, dout) {
    const y = new Float32Array(n * dout);
    const fila = new Float64Array(din);
    const k4 = din - (din % 4);
    for (let i = 0; i < n; i++) {
      const xo = i * din, yo = i * dout;
      for (let k = 0; k < din; k++) fila[k] = x[xo + k];
      for (let o = 0; o < dout; o++) {
        const wo = o * din;
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0, k = 0;
        for (; k < k4; k += 4) {
          s0 += fila[k] * W[wo + k]; s1 += fila[k + 1] * W[wo + k + 1];
          s2 += fila[k + 2] * W[wo + k + 2]; s3 += fila[k + 3] * W[wo + k + 3];
        }
        for (; k < din; k++) s0 += fila[k] * W[wo + k];
        y[yo + o] = s0 + s1 + s2 + s3 + (b ? b[o] : 0);
      }
    }
    return y;
  }
  function normaCapa(x, n, d, g, b) {
    for (let i = 0; i < n; i++) {
      const o = i * d;
      let m = 0;
      for (let k = 0; k < d; k++) m += x[o + k];
      m /= d;
      let v = 0;
      for (let k = 0; k < d; k++) { const t = x[o + k] - m; v += t * t; }
      const inv = 1 / Math.sqrt(v / d + 1e-5);
      for (let k = 0; k < d; k++) x[o + k] = (x[o + k] - m) * inv * g[k] + b[k];
    }
    return x;
  }
  /** Autoatención multicabeza (nn.MultiheadAttention con batch_first). */
  function autoatencion(x, n, d, H, inW, inB, outW, outB) {
    const qkv = lineal(x, n, d, inW, inB, 3 * d);
    const dk = d / H, esc = 1 / Math.sqrt(dk);
    const out = new Float32Array(n * d);
    const pes = new Float32Array(n);
    for (let h = 0; h < H; h++) {
      const qo = h * dk, ko = d + h * dk, vo = 2 * d + h * dk;
      for (let i = 0; i < n; i++) {
        let mx = -Infinity;
        for (let j = 0; j < n; j++) {
          let s = 0;
          for (let k = 0; k < dk; k++) s += qkv[i * 3 * d + qo + k] * qkv[j * 3 * d + ko + k];
          s *= esc; pes[j] = s; if (s > mx) mx = s;
        }
        let z = 0;
        for (let j = 0; j < n; j++) { pes[j] = Math.exp(pes[j] - mx); z += pes[j]; }
        for (let k = 0; k < dk; k++) {
          let s = 0;
          for (let j = 0; j < n; j++) s += pes[j] * qkv[j * 3 * d + vo + k];
          out[i * d + h * dk + k] = s / z;
        }
      }
    }
    return lineal(out, n, d, outW, outB, d);
  }

  /** Codificador: (N+1) puntos → vectores h, media del grafo y claves/valores del decodificador. */
  function codificar(M, W, xy, dem, lim) {
    const { d, cabezas: H, capas, ff } = M;
    const n = xy.length / 2;
    let h = new Float32Array(n * d);
    h.set(lineal(xy.subarray(0, 2), 1, 2, W['emb_almacen.weight'], W['emb_almacen.bias'], d), 0);
    const f = new Float32Array((n - 1) * 4);
    for (let i = 1; i < n; i++) {
      f[(i - 1) * 4] = xy[2 * i]; f[(i - 1) * 4 + 1] = xy[2 * i + 1];
      f[(i - 1) * 4 + 2] = dem[i]; f[(i - 1) * 4 + 3] = lim[i] / LIMITE_ESCALA;
    }
    h.set(lineal(f, n - 1, 4, W['emb_pedido.weight'], W['emb_pedido.bias'], d), d);
    for (let c = 0; c < capas; c++) {
      const p = `capas.${c}.`;
      const a = autoatencion(h, n, d, H, W[p + 'att.in_proj_weight'], W[p + 'att.in_proj_bias'], W[p + 'att.out_proj.weight'], W[p + 'att.out_proj.bias']);
      for (let k = 0; k < h.length; k++) a[k] += h[k];
      h = normaCapa(a, n, d, W[p + 'n1.weight'], W[p + 'n1.bias']);
      const t = lineal(h, n, d, W[p + 'ff.0.weight'], W[p + 'ff.0.bias'], ff);
      for (let k = 0; k < t.length; k++) if (t[k] < 0) t[k] = 0;
      const u = lineal(t, n, ff, W[p + 'ff.2.weight'], W[p + 'ff.2.bias'], d);
      for (let k = 0; k < u.length; k++) u[k] += h[k];
      h = normaCapa(u, n, d, W[p + 'n2.weight'], W[p + 'n2.bias']);
    }
    const grafo = new Float32Array(d);
    for (let i = 0; i < n; i++) for (let k = 0; k < d; k++) grafo[k] += h[i * d + k] / n;
    const kv = lineal(h, n, d, W['kv.weight'], null, 3 * d);
    return { n, h, kv, qGrafo: lineal(grafo, 1, d, W['q_grafo.weight'], null, d) };
  }

  function transcurrido(dh) {
    const dias = Math.floor(dh / 9), resto = dh - 9 * dias;
    return dias * 20.75 + resto + (resto > 4.5 ? 0.75 : 0);
  }

  const cachesCod = new WeakMap();      // por modelo: codificaciones ya calculadas
  const SIMETRIAS = [(x, y) => [x, y], (x, y) => [y, x], (x, y) => [1 - x, y], (x, y) => [y, 1 - x],
    (x, y) => [x, 1 - y], (x, y) => [1 - y, x], (x, y) => [1 - x, 1 - y], (x, y) => [1 - y, 1 - x]];

  /**
   * Un reparto completo, eligiendo siempre el destino con más puntuación (decisión voraz).
   * ent: datos del reparto; cod: salida del codificador; inicio: primer pedido (índice de nodo, ≥ 1).
   * factible(ruta): comprobación exacta con el simulador (null si no hay que comprobar).
   */
  function construir(M, W, ent, cod, inicio, factible) {
    const { d, cabezas: H } = M;
    const { n, kv, h, qGrafo } = cod;
    const dk = d / H;
    const { dem, lim, horas, servicio } = ent;
    const visitado = new Uint8Array(n); visitado[0] = 1;
    let quedan = n - 1;
    const rutas = [];
    let ruta = [], actual = 0, carga = 0, cond = 0, paradas = 0;
    const ir = j => {
      cond += horas[actual * n + j]; carga += dem[j]; paradas++;
      visitado[j] = 1; quedan--; ruta.push(j); actual = j;
    };
    const cerrar = () => { if (ruta.length) rutas.push(ruta); ruta = []; actual = 0; carga = 0; cond = 0; paradas = 0; };
    ir(inicio);
    const qAct = lineal(h, n, d, W['q_actual.weight'], null, d);      // q_actual de cada nodo, de una vez
    const Wst = W['q_estado.weight'], Wsal = W['salida.weight'];
    const ok = new Uint8Array(n), logit = new Float32Array(n), comp = new Float32Array(n);
    const q = new Float32Array(d), g = new Float32Array(d), gs = new Float32Array(d);
    let pasos = 0;
    while (quedan > 0 && pasos++ < 4 * n) {
      // Máscara aproximada (la misma con la que se entrenó)
      let alguno = false;
      for (let j = 1; j < n; j++) {
        ok[j] = 0;
        if (visitado[j] || carga + dem[j] > 1 + 1e-6) continue;
        const llega = transcurrido(cond + horas[actual * n + j]) + servicio * paradas;
        if (llega <= lim[j] + 1e-6) { ok[j] = 1; alguno = true; }
      }
      ok[0] = actual !== 0 ? 1 : 0;
      if (!alguno && actual === 0) {           // nadie cabe ni llega desde Mataró: sale el más cercano solo
        let mejor = -1;
        for (let j = 1; j < n; j++) if (!visitado[j] && (mejor < 0 || horas[j] < horas[mejor])) mejor = j;
        ir(mejor); cerrar(); continue;
      }
      // Consulta: grafo + nodo actual + estado del vehículo
      const t = transcurrido(cond) + servicio * paradas;
      const est = [1 - carga, t / LIMITE_ESCALA, cond / DRIVE_ESCALA];
      for (let k = 0; k < d; k++) q[k] = qGrafo[k] + qAct[actual * d + k] + Wst[k * 3] * est[0] + Wst[k * 3 + 1] * est[1] + Wst[k * 3 + 2] * est[2];
      // Vistazo (atención sobre los destinos posibles)
      for (let hh = 0; hh < H; hh++) {
        let mx = -Infinity;
        for (let j = 0; j < n; j++) {
          if (!ok[j]) continue;
          let s = 0;
          for (let k = 0; k < dk; k++) s += q[hh * dk + k] * kv[j * 3 * d + hh * dk + k];
          s /= Math.sqrt(dk); comp[j] = s; if (s > mx) mx = s;
        }
        let z = 0;
        for (let j = 0; j < n; j++) if (ok[j]) { comp[j] = Math.exp(comp[j] - mx); z += comp[j]; }
        for (let k = 0; k < dk; k++) {
          let s = 0;
          for (let j = 0; j < n; j++) if (ok[j]) s += comp[j] * kv[j * 3 * d + d + hh * dk + k];
          g[hh * dk + k] = s / z;
        }
      }
      for (let o = 0; o < d; o++) { let s = 0; for (let k = 0; k < d; k++) s += Wsal[o * d + k] * g[k]; gs[o] = s; }
      for (let j = 0; j < n; j++) {
        if (!ok[j]) { logit[j] = -Infinity; continue; }
        let s = 0;
        for (let k = 0; k < d; k++) s += gs[k] * kv[j * 3 * d + 2 * d + k];
        logit[j] = 10 * Math.tanh(s / Math.sqrt(d));
      }
      // Elegir el mejor; si el simulador completo dice que no llega a tiempo, el siguiente
      let elegido = -1;
      for (;;) {
        let b = -1;
        for (let j = 0; j < n; j++) if (logit[j] > -Infinity && (b < 0 || logit[j] > logit[b])) b = j;
        if (b < 0) break;
        if (b === 0 || !factible || factible([...ruta, b].map(x => x - 1))) { elegido = b; break; }
        logit[b] = -Infinity;
      }
      if (elegido <= 0) {
        if (actual === 0) {                     // desde Mataró nadie pasa la comprobación: el más cercano, solo
          let b = -1;
          for (let j = 1; j < n; j++) if (!visitado[j] && (b < 0 || horas[j] < horas[b])) b = j;
          ir(b); cerrar();
        } else cerrar();
        continue;
      }
      ir(elegido);
    }
    cerrar();
    return rutas.map(r => r.map(x => x - 1));
  }

  /**
   * Rutas de la IA para el escenario del motor (esc) con su vehículo de referencia (esc.vehRuta).
   * opc.salidas: cuántos primeros pedidos distintos se prueban; opc.simetrias: 1 a 8.
   */
  function rutas(esc, modelo, opc) {
    opc = Object.assign({ salidas: 8, simetrias: 8 }, opc || {});
    const M = modelo, W = pesos(modelo);
    const { nodos, P } = esc;
    const V = esc.vehRuta;
    const n = nodos.length + 1;
    const homog = P.flota === 'homogenea';
    const dem = new Float32Array(n), lim = new Float32Array(n);
    lim[0] = 1e4;
    let palesMedios = 0;
    for (const nd of nodos) {
      dem[nd.i + 1] = homog ? nd.u / P.capacidad : Math.max(nd.pales / V.pales, nd.kg / V.kg, nd.m3 / V.m3);
      lim[nd.i + 1] = nd.imposible ? 1e4 : nd.limiteH;
      palesMedios += nd.pales / nodos.length;
    }
    const servicio = homog ? P.descarga : P.descargaFija + P.minPale * palesMedios / 60;
    const horas = new Float32Array(esc.horas);
    const ent = { dem, lim, horas, servicio };
    const factible = r => !!esc._factible(r);
    // Primeros pedidos: repartidos entre los más lejanos y los más cercanos a Mataró
    const orden = nodos.map(nd => nd.i + 1).sort((a, b) => horas[b] - horas[a]);
    const S = Math.min(opc.salidas, orden.length);
    const inicios = opc.inicios || Array.from({ length: S }, (_, k) => orden[Math.floor(k * orden.length / S)]);
    const kmDe = rr => rr.reduce((s, r) => { let km = 0, prev = 0; for (const i of r) { km += esc.dist[prev * n + i + 1]; prev = i + 1; } return s + km + esc.dist[prev * n]; }, 0);
    let mejor = null;
    for (let s = 0; s < Math.min(8, opc.simetrias); s++) {
      const xy = new Float32Array(2 * n);
      const pts = [esc.origen, ...nodos];
      for (let i = 0; i < n; i++) {
        const x = (pts[i].lon - LON0) * COS_LAT / ESCALA, y = (pts[i].lat - LAT0) / ESCALA;
        const [a, b] = SIMETRIAS[s](x, y);
        xy[2 * i] = a; xy[2 * i + 1] = b;
      }
      // El codificador solo depende de los pedidos y del vehículo: se guarda para no repetirlo
      const clave = s + '|' + Array.from(xy).join(',') + '|' + Array.from(dem).join(',') + '|' + Array.from(lim).join(',');
      let cacheCod = cachesCod.get(modelo);
      if (!cacheCod) { cacheCod = new Map(); cachesCod.set(modelo, cacheCod); }
      let cod = cacheCod.get(clave);
      if (!cod) {
        cod = codificar(M, W, xy, dem, lim);
        cacheCod.set(clave, cod);
        if (cacheCod.size > 24) cacheCod.delete(cacheCod.keys().next().value);
      }
      for (const ini of inicios) {
        const sol = construir(M, W, ent, cod, ini, factible);
        const km = kmDe(sol);
        if (!mejor || km < mejor.km) mejor = { km, sol };
      }
    }
    return mejor.sol;
  }

  const API = { rutas, transcurrido };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.IARutas = API;
})(typeof self !== 'undefined' ? self : this);
