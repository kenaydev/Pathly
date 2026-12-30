// Geometría y ordenación de paradas. Sin red ni DOM.
const R = 6371000, rad = Math.PI / 180;

export function meters(a, b) {
  const x = (b.lon - a.lon) * rad * Math.cos((a.lat + b.lat) / 2 * rad);
  return Math.hypot(x, (b.lat - a.lat) * rad) * R;
}

// Distancia mínima de un punto a una línea [[lat, lon], ...]
export function distanceToLine(p, line) {
  const kx = rad * R * Math.cos(p.lat * rad), ky = rad * R;
  const at = q => [(q[1] - p.lon) * kx, (q[0] - p.lat) * ky];
  if (line.length === 1) return Math.hypot(...at(line[0]));
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = at(line[i - 1]), [bx, by] = at(line[i]);
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export function boundsOf(line, padMeters = 0) {
  let s = 90, n = -90, w = 180, e = -180;
  for (const [lat, lon] of line) {
    s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lon); e = Math.max(e, lon);
  }
  const dLat = padMeters / (rad * R), dLon = dLat / Math.cos((s + n) / 2 * rad);
  return { s: s - dLat, n: n + dLat, w: w - dLon, e: e + dLon };
}

export const areaKm2 = b =>
  meters({ lat: b.s, lon: b.w }, { lat: b.n, lon: b.w }) * meters({ lat: (b.s + b.n) / 2, lon: b.w }, { lat: (b.s + b.n) / 2, lon: b.e }) / 1e6;

export const inside = (p, b) => p.lat >= b.s && p.lat <= b.n && p.lon >= b.w && p.lon <= b.e;

export function decodePolyline(str, precision = 6) {
  const out = [], f = 10 ** precision;
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, v = 0, b;
    do { b = str.charCodeAt(i++) - 63; v |= (b & 31) << shift; shift += 5; } while (b >= 32);
    return v & 1 ? ~(v >> 1) : v >> 1;
  };
  while (i < str.length) { lat += next(); lon += next(); out.push([lat / f, lon / f]); }
  return out;
}

export function tourCost(m, order, end) {
  let c = 0, prev = 0;
  for (const i of order) { c += m[prev][i]; prev = i; }
  return c + (end === 'return' ? m[prev][0] : 0);
}

// Matriz m[i][j] en segundos (asimétrica: hay sentidos únicos). El 0 es la salida.
// Exacto hasta 11 paradas; por encima, inserción más mejora local desde varios comienzos.
export function bestOrder(m, end = 'return') {
  const n = m.length - 1;
  if (n < 1) return [];
  return n <= 11 ? exact(m, n, end) : heuristic(m, n, end);
}

function exact(m, n, end) {
  const full = 1 << n, cost = new Float64Array(full * n).fill(Infinity), from = new Int8Array(full * n).fill(-1);
  for (let j = 0; j < n; j++) cost[(1 << j) * n + j] = m[0][j + 1];
  for (let s = 1; s < full; s++) for (let j = 0; j < n; j++) {
    const c = cost[s * n + j];
    if (c === Infinity) continue;
    for (let k = 0; k < n; k++) if (!(s >> k & 1)) {
      const at = (s | 1 << k) * n + k, v = c + m[j + 1][k + 1];
      if (v < cost[at]) { cost[at] = v; from[at] = j; }
    }
  }
  let last = -1, best = Infinity, s = full - 1;
  for (let j = 0; j < n; j++) {
    const v = cost[s * n + j] + (end === 'return' ? m[j + 1][0] : 0);
    if (v < best) { best = v; last = j; }
  }
  if (last < 0) return null;
  const order = [];
  while (last >= 0) { order.unshift(last + 1); const p = from[s * n + last]; s ^= 1 << last; last = p; }
  return order;
}

function heuristic(m, n, end) {
  const cost = o => tourCost(m, o, end);
  let best = null, bestCost = Infinity;
  const seeds = Array.from({ length: n }, (_, i) => i + 1).sort((a, b) => m[0][b] - m[0][a]).slice(0, 8);
  for (const seed of seeds) {
    let order = [seed];
    const left = new Set(Array.from({ length: n }, (_, i) => i + 1).filter(i => i !== seed));
    while (left.size) {
      let pick = null;
      for (const c of left) for (let p = 0; p <= order.length; p++) {
        const a = p ? order[p - 1] : 0;
        const b = p < order.length ? order[p] : end === 'return' ? 0 : -1;
        const v = m[a][c] + (b < 0 ? 0 : m[c][b] - m[a][b]);
        if (!pick || v < pick.v) pick = { v, c, p };
      }
      order.splice(pick.p, 0, pick.c); left.delete(pick.c);
    }
    let current = cost(order), improved = true;
    while (improved) {
      improved = false;
      search: for (let i = 0; i < n; i++) for (let len = 1; len <= n - i; len++) {
        const seg = order.slice(i, i + len), rest = [...order.slice(0, i), ...order.slice(i + len)];
        const tries = [[...order.slice(0, i), ...seg.slice().reverse(), ...order.slice(i + len)]];
        if (len <= 3) for (let p = 0; p <= rest.length; p++) if (p !== i) tries.push([...rest.slice(0, p), ...seg, ...rest.slice(p)]);
        for (const t of tries) {
          const c = cost(t);
          if (c < current - 1e-6) { order = t; current = c; improved = true; break search; }
        }
      }
    }
    if (current < bestCost) { best = order; bestCost = current; }
  }
  return Number.isFinite(bestCost) ? best : null;
}
