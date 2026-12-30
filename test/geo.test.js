import test from 'node:test';
import assert from 'node:assert/strict';
import { bestOrder, decodePolyline, distanceToLine, tourCost } from '../js/geo.js';

function random(seed) { return () => (seed = seed * 16807 % 2147483647) / 2147483647; }
function matrix(n, seed) { const r = random(seed); return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? 0 : 1 + r() * 100)); }
const perms = a => a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p]));

test('encuentra el óptimo con costes asimétricos', () => {
  for (const end of ['return', 'free']) for (let seed = 1; seed < 9; seed++) {
    const m = matrix(7, seed), best = Math.min(...perms([1, 2, 3, 4, 5, 6]).map(p => tourCost(m, p, end)));
    assert.ok(Math.abs(tourCost(m, bestOrder(m, end), end) - best) < 1e-9);
  }
});
test('con 49 paradas visita todas, mejora el orden original y es rápido', () => {
  const m = matrix(50, 5), t = Date.now(), o = bestOrder(m, 'return');
  assert.deepEqual([...o].sort((a, b) => a - b), Array.from({ length: 49 }, (_, i) => i + 1));
  assert.ok(tourCost(m, o, 'return') < tourCost(m, Array.from({ length: 49 }, (_, i) => i + 1), 'return') / 2);
  assert.ok(Date.now() - t < 5000);
});
test('avisa si una parada es inaccesible', () => {
  assert.equal(bestOrder([[0, 1, Infinity], [1, 0, Infinity], [1, 1, 0]], 'free'), null);
});
test('polilínea y distancia a la línea', () => {
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.ok(Math.abs(distanceToLine({ lat: 0.001, lon: 0.5 }, [[0, 0], [0, 1]]) - 111.19) < 0.1);
});
