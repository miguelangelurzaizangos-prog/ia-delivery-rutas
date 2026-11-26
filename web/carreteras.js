/* ==========================================================================
   Trazados por carretera · IA DELIVERY SL
   --------------------------------------------------------------------------
   Pide a la API Directions de Mapbox el dibujo real de cada viaje
   (Mataró → paradas → Mataró) y lo parte en "piernas": una por cada tramo
   entre dos puntos seguidos. El mapa usa esas piernas para mover cada camión
   por la carretera y no en línea recta.

   - Una petición por viaje (Mapbox admite hasta 25 puntos por petición).
   - Los trazados se guardan en memoria y en el navegador para no repetir
     peticiones, y se pueden precargar desde data/trazados.json.
   ========================================================================== */
(function (root) {
  'use strict';

  const TOLERANCIA = 0.0008;   // grados (~80 m): simplifica el trazado sin que se note
  const MAX_PUNTOS = 25;       // límite de Mapbox Directions por petición
  const CLAVE_LOCAL = 'iadelivery.trazados.v1';

  const cache = new Map();     // clave del viaje → piernas [[lon, lat], ...]
  const enCurso = new Map();   // clave → promesa (para no pedir dos veces lo mismo)

  /** Identificador de un viaje a partir de sus puntos (redondeados a ~1 m). */
  function clave(puntos) {
    return puntos.map(p => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(';');
  }

  /** Simplificación Ramer–Douglas–Peucker: quita puntos que casi no cambian la forma. */
  function simplificar(pts, tol) {
    if (pts.length < 3) return pts.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
    const guardar = new Uint8Array(pts.length);
    guardar[0] = guardar[pts.length - 1] = 1;
    const pila = [[0, pts.length - 1]];
    while (pila.length) {
      const [a, b] = pila.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      let max = 0, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = pts[i];
        let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        const ex = ax + t * dx - px, ey = ay + t * dy - py, d = ex * ex + ey * ey;
        if (d > max) { max = d; idx = i; }
      }
      if (max > tol * tol) { guardar[idx] = 1; pila.push([a, idx], [idx, b]); }
    }
    const out = [];
    for (let i = 0; i < pts.length; i++) if (guardar[i]) out.push([+pts[i][0].toFixed(5), +pts[i][1].toFixed(5)]);
    return out;
  }

  const mismo = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;

  /** Pide a Mapbox el trazado de un viaje y lo devuelve partido en piernas. */
  async function pedir(token, puntos) {
    // Puntos repetidos seguidos (dos pedidos al mismo almacén) → pierna de longitud cero
    const unicos = [], indice = [];
    for (const p of puntos) {
      if (!unicos.length || !mismo(unicos[unicos.length - 1], p)) unicos.push(p);
      indice.push(unicos.length - 1);
    }
    const piernasUnicas = [];
    for (let s = 0; s < unicos.length - 1; s += MAX_PUNTOS - 1) {
      const trozo = unicos.slice(s, Math.min(unicos.length, s + MAX_PUNTOS));
      const url = 'https://api.mapbox.com/directions/v5/mapbox/driving/' +
        trozo.map(p => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(';') +
        '?geometries=geojson&overview=full&annotations=distance&access_token=' + encodeURIComponent(token);
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'el token de Mapbox no es válido para esta dirección' : `Mapbox respondió ${r.status}`);
      const j = await r.json();
      if (j.code !== 'Ok' || !j.routes?.length) throw new Error(j.message || 'Mapbox no encontró ruta');
      const coords = j.routes[0].geometry.coordinates;
      let off = 0;
      for (const leg of j.routes[0].legs) {
        const n = leg.annotation.distance.length;          // nº de segmentos de esta pierna
        piernasUnicas.push(simplificar(coords.slice(off, off + n + 1), TOLERANCIA));
        off += n;
      }
    }
    const piernas = [];
    for (let i = 0; i < puntos.length - 1; i++) {
      const a = indice[i], b = indice[i + 1];
      piernas.push(a === b ? [puntos[i], puntos[i + 1]] : piernasUnicas[a]);
    }
    return piernas;
  }

  /** Devuelve el trazado (de la caché si ya lo tenemos). */
  function trazado(token, puntos) {
    const k = clave(puntos);
    if (cache.has(k)) return Promise.resolve(cache.get(k));
    if (enCurso.has(k)) return enCurso.get(k);
    const pr = pedir(token, puntos).then(piernas => {
      cache.set(k, piernas); enCurso.delete(k); guardarLocal(); return piernas;
    }, e => { enCurso.delete(k); throw e; });
    enCurso.set(k, pr);
    return pr;
  }

  function enCache(puntos) { return cache.get(clave(puntos)) || null; }

  /** Carga trazados guardados (fichero de la carpeta data o el navegador). */
  const base = new Set();     // trazados que vienen del fichero (no hace falta guardarlos en el navegador)
  function precargar(obj, delFichero) { if (obj) for (const [k, v] of Object.entries(obj)) { cache.set(k, v); if (delFichero) base.add(k); } }
  function cargarLocal() { try { precargar(JSON.parse(localStorage.getItem(CLAVE_LOCAL) || '{}')); } catch (e) { /* sin almacenamiento */ } }
  let tGuardar = null;
  function guardarLocal() {
    clearTimeout(tGuardar);
    tGuardar = setTimeout(() => {
      try { localStorage.setItem(CLAVE_LOCAL, JSON.stringify(Object.fromEntries([...cache].filter(([k]) => !base.has(k))))); } catch (e) { /* lleno: se queda en memoria */ }
    }, 1500);
  }
  function exportar() { return Object.fromEntries(cache); }

  /* ---------- Geometría de las piernas ---------- */

  /** Longitudes acumuladas (km) de una polilínea [[lon, lat], ...]. */
  function acumulado(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const k = Math.cos((y0 + y1) / 2 * Math.PI / 180);
      const dx = (x1 - x0) * 111.32 * k, dy = (y1 - y0) * 110.57;
      cum.push(cum[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    return cum;
  }

  /** Punto y rumbo (grados, 0 = este, sentido antihorario) a una fracción f de la pierna. */
  function puntoEn(pts, cum, f) {
    const L = cum[cum.length - 1];
    if (!L || pts.length < 2) return { p: pts[0], ang: 0 };
    const d = Math.max(0, Math.min(1, f)) * L;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
    const seg = cum[hi] - cum[lo] || 1, t = (d - cum[lo]) / seg;
    const a = pts[lo], b = pts[hi];
    const k = Math.cos(a[1] * Math.PI / 180);
    return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], ang: Math.atan2(b[1] - a[1], (b[0] - a[0]) * k) * 180 / Math.PI };
  }

  const API = { clave, simplificar, trazado, enCache, precargar, cargarLocal, exportar, acumulado, puntoEn };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.Carreteras = API;
})(typeof self !== 'undefined' ? self : this);
