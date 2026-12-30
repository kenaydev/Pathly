import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTomTom } from '../js/tomtom.js';
import { createOsm } from '../js/osm.js';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
const P = (lat, lon) => ({ lat, lon, label: `${lat}` });
const origin = P(40, -3), stops = [P(40.03, -3), P(40.01, -3), P(40.02, -3)];
const base = { origin, stops, end: 'return', vehicle: 'van', zones: [], avoidWorks: true };

// Simula TomTom en una única calle: el coste es la distancia en latitud.
function fakeTomTom({ incidents = () => [], optimizer = true } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url), body = init.body && JSON.parse(init.body);
    calls.push({ u, body });
    if (u.pathname.includes('waypointoptimization')) return optimizer ? json({ optimizedOrder: [0, 2, 3, 1, 4] }) : json({}, 500);
    if (u.pathname.includes('incidentDetails')) return json({ incidents: incidents(calls) });
    let pts = u.pathname.split('/')[4].split(':').map(s => s.split(',').map(Number));
    const extra = {};
    if (u.searchParams.get('computeBestOrder') === 'true') {
      const mid = pts.slice(1, -1).map((p, i) => ({ p, i })).sort((a, b) => a.p[0] - b.p[0]);
      extra.optimizedWaypoints = mid.map((m, i) => ({ providedIndex: m.i, optimizedIndex: i }));
      pts = [pts[0], ...mid.map(m => m.p), pts.at(-1)];
    }
    const legs = pts.slice(1).map((p, i) => {
      const s = Math.round(Math.abs(p[0] - pts[i][0]) * 1e5);
      return { summary: { lengthInMeters: s, travelTimeInSeconds: s, trafficDelayInSeconds: 60 }, points: [pts[i], p].map(([latitude, longitude]) => ({ latitude, longitude })) };
    });
    const instructions = legs.flatMap((_, i) => [{ message: `tramo ${i}`, maneuver: 'STRAIGHT' }, { message: `fin ${i}`, maneuver: i < legs.length - 1 ? 'WAYPOINT_LEFT' : 'ARRIVE' }]);
    return json({ ...extra, routes: [{ summary: { travelTimeInSeconds: legs.reduce((t, l) => t + l.summary.travelTimeInSeconds, 0) }, legs, guidance: { instructions } }] });
  };
  return calls;
}

test('TomTom: elige el orden más rápido, con tráfico y las indicaciones en su tramo', async () => {
  for (const optimizer of [true, false]) {
    const calls = fakeTomTom({ optimizer });
    const r = await createTomTom('k').plan(base);
    assert.deepEqual(r.order, [1, 2, 0]);
    assert.ok(r.baseline > r.legs.reduce((t, l) => t + l.seconds, 0));
    assert.deepEqual(r.legs.map(l => l.steps), [0, 1, 2, 3].map(i => [`tramo ${i}`, `fin ${i}`]));
    assert.ok(calls.filter(c => c.u.pathname.includes('calculateRoute')).every(c => c.u.searchParams.get('traffic') === 'true'));
  }
});
test('a mitad de reparto se vuelve a la base, no a la posición actual', async () => {
  const home = P(39.9, -3);
  const calls = fakeTomTom({ optimizer: false });
  await createTomTom('k').plan({ ...base, home });
  assert.ok(calls.filter(c => c.u.pathname.includes('calculateRoute')).every(c => c.u.pathname.includes(':39.9,-3/')));
  let last;
  globalThis.fetch = async url => {
    const u = new URL(url), q = JSON.parse(u.searchParams.get('json'));
    if (u.pathname === '/sources_to_targets') return json({ sources_to_targets: q.sources.map(a => q.targets.map(b => ({ time: Math.abs(a.lat - b.lat) * 1e5 }))) });
    last = q.locations.at(-1);
    return json({ trip: { legs: q.locations.slice(1).map(() => ({ summary: { length: 1, time: 10 }, shape: '??', maneuvers: [] })) } });
  };
  await createOsm().plan({ ...base, home });
  assert.equal(last.lat, 39.9);
});
test('TomTom: final libre termina en la parada más conveniente', async () => {
  fakeTomTom({ optimizer: false });
  const r = await createTomTom('k').plan({ ...base, end: 'free' });
  assert.deepEqual(r.order, [1, 2, 0]);
  assert.equal(r.legs.length, 3);
});
test('TomTom: envía los cortes marcados y esquiva obras', async () => {
  const work = { geometry: { type: 'LineString', coordinates: [[-3, 40.014], [-3, 40.015]] }, properties: { id: 'w', iconCategory: 9 } };
  const calls = fakeTomTom({ incidents: c => c.filter(x => x.u.pathname.includes('incidentDetails')).length === 1 ? [work] : [] });
  const r = await createTomTom('k').plan({ ...base, zones: [P(40.5, -3)] });
  const routes = calls.filter(c => c.u.pathname.includes('calculateRoute'));
  assert.ok(routes.every(c => c.body.avoidAreas.rectangles.length >= 1));
  assert.equal(routes.at(-1).body.avoidAreas.rectangles.length, 2);
  assert.match(r.notes.join(), /esquivar obras/);
});
test('TomTom: avisa de las obras que no puede esquivar', async () => {
  const work = { geometry: { type: 'LineString', coordinates: [[-3, 40.014], [-3, 40.015]] }, properties: { id: 'w', iconCategory: 9 } };
  fakeTomTom({ incidents: () => [work] });
  assert.match((await createTomTom('k').plan(base)).notes.join(), /Queda 1 tramo en obras/);
});
test('TomTom: clave rechazada', async () => {
  globalThis.fetch = async () => new Response('<h1>Forbidden</h1>', { status: 403 });
  await assert.rejects(createTomTom('mala').plan(base), /rechazado la clave/);
});
test('OSM: ordena, manda los cortes y parte rutas largas', async () => {
  const many = Array.from({ length: 30 }, (_, i) => P(40 + ((i * 7) % 30 + 1) / 100, -3)), routes = [];
  globalThis.fetch = async url => {
    const u = new URL(url), q = JSON.parse(u.searchParams.get('json'));
    assert.equal(q.exclude_polygons.length, 1);
    if (u.pathname === '/sources_to_targets') return json({ sources_to_targets: q.sources.map(a => q.targets.map(b => ({ time: Math.abs(a.lat - b.lat) * 1e5 }))) });
    routes.push(q.locations.length);
    return json({ trip: { legs: q.locations.slice(1).map(() => ({ summary: { length: 1, time: 10 }, shape: '??', maneuvers: [{ instruction: 'Gira' }] })) } });
  };
  const r = await createOsm().plan({ ...base, stops: many, zones: [P(41, -3)] });
  assert.equal(r.legs.length, 31);
  assert.deepEqual(routes, [20, 13]);
  assert.equal(new Set(r.order).size, 30);
});
