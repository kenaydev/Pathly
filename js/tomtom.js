// Con clave: tráfico en directo, cortes, obras y sentidos de circulación.
import { getJson, ServiceError } from './http.js';
import { areaKm2, boundsOf, distanceToLine, inside, meters } from './geo.js';

const API = 'https://api.tomtom.com';
const service = 'TomTom';
const MAX_ZONES = 10; // límite de rectángulos evitables por petición
const KINDS = { 1: 'Accidente', 3: 'Peligro', 7: 'Carril cortado', 8: 'Calle cortada', 9: 'Obras', 11: 'Inundación', 14: 'Vehículo averiado' };

export const zoneBox = z => boundsOf([[z.lat, z.lon]], 25);

export function createTomTom(key) {
  const k = encodeURIComponent(key);

  const place = (r, fallback) => ({ lat: r.position.lat, lon: r.position.lon ?? r.position.lng, label: r.address?.freeformAddress || fallback });

  async function search(q, near) {
    const bias = near ? `&lat=${near.lat}&lon=${near.lon}` : '';
    const d = await getJson(`${API}/search/2/geocode/${encodeURIComponent(q)}.json?key=${k}&language=es-ES&limit=5${bias}`, { service });
    return d.results.map(r => ({ ...place(r, q), approx: /\d/.test(q) && !r.address?.streetNumber }));
  }

  async function reverse(p) {
    const d = await getJson(`${API}/search/2/reverseGeocode/${p.lat},${p.lon}.json?key=${k}&language=es-ES`, { service });
    return d.addresses?.[0]?.address?.freeformAddress;
  }

  async function calculate(points, { vehicle, boxes, best = false }) {
    const q = new URLSearchParams({ key, traffic: 'true', routeType: 'fastest', travelMode: vehicle, language: 'es-ES', instructionsType: 'text', computeBestOrder: String(best) });
    if (vehicle === 'truck' || vehicle === 'van') q.set('vehicleCommercial', 'true');
    const body = boxes.length ? {
      avoidAreas: { rectangles: boxes.map(b => ({ southWestCorner: { latitude: b.s, longitude: b.w }, northEastCorner: { latitude: b.n, longitude: b.e } })) },
    } : undefined;
    const d = await getJson(`${API}/routing/1/calculateRoute/${points.map(p => `${p.lat},${p.lon}`).join(':')}/json?${q}`, { service, body });
    if (!d.routes?.length) throw new ServiceError('No hay ninguna ruta posible entre esas paradas.');
    return d;
  }

  async function optimize(points, end, vehicle) {
    const d = await getJson(`${API}/routing/waypointoptimization/1?key=${k}`, {
      service,
      body: {
        waypoints: points.map(p => ({ point: { latitude: p.lat, longitude: p.lon } })),
        options: {
          travelMode: vehicle === 'truck' ? 'truck' : 'car', traffic: 'live', departAt: 'now',
          waypointConstraints: { originIndex: 0, destinationIndex: end === 'return' ? points.length - 1 : -1 },
        },
      },
    });
    return d.optimizedOrder;
  }

  async function incidentsNear(line) {
    const b = boundsOf(line, 200);
    if (areaKm2(b) > 9900) return null;
    const fields = '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,events{description},from,to,endTime}}}';
    const d = await getJson(`${API}/traffic/services/5/incidentDetails?key=${k}&bbox=${b.w},${b.s},${b.e},${b.n}&fields=${encodeURIComponent(fields)}&language=es-ES&categoryFilter=1,3,7,8,9,11,14&timeValidityFilter=present`, { service });
    return (d.incidents || []).map(i => {
      const c = i.geometry.type === 'Point' ? [i.geometry.coordinates] : i.geometry.coordinates;
      const l = c.map(([lon, lat]) => [lat, lon]), p = i.properties;
      const probes = l.flatMap((q, n) => n ? [[(q[0] + l[n - 1][0]) / 2, (q[1] + l[n - 1][1]) / 2], q] : [q]);
      const near = probes.filter(([lat, lon]) => distanceToLine({ lat, lon }, line) < 12).length;
      return {
        id: p.id, category: p.iconCategory, kind: KINDS[p.iconCategory] || 'Incidencia', line: l,
        text: p.events?.map(e => e.description).filter(Boolean).join('. ') || '', from: p.from || '', to: p.to || '',
        onRoute: near >= Math.min(2, probes.length),
      };
    });
  }

  async function plan({ origin, home = origin, stops, end, vehicle, zones, avoidWorks }) {
    if (stops.length > 149) throw new ServiceError('El máximo es de 149 paradas por ruta.');
    if (zones.length > MAX_ZONES) throw new ServiceError(`TomTom admite como mucho ${MAX_ZONES} cortes marcados a mano. Quita alguno.`);
    const boxes = zones.map(zoneBox), notes = [], n = stops.length;
    const pointsFor = order => [origin, ...order.map(i => stops[i]), ...(end === 'return' ? [home] : [])];
    const entered = stops.map((_, i) => i);
    const run = async (order, best) => {
      const d = await calculate(pointsFor(order), { vehicle, boxes, best });
      if (best && d.optimizedWaypoints?.length) {
        const count = end === 'return' ? order.length : order.length - 1, sorted = order.slice();
        for (const w of d.optimizedWaypoints) if (w.providedIndex < count) sorted[w.optimizedIndex] = order[w.providedIndex];
        order = sorted;
      }
      return { order, route: d.routes[0] };
    };

    // Se comparan varios órdenes con tráfico real y gana el más rápido, así que nunca empeora el original.
    const jobs = [run(entered, false)];
    if (n > 1) {
      if (n + (end === 'return' ? 2 : 1) <= 12 && vehicle !== 'bicycle') jobs.push(
        optimize(pointsFor(entered), end, vehicle).then(o => run(o.filter(i => i > 0 && i <= n).map(i => i - 1), false)));
      if (end === 'return') jobs.push(run(entered, true));
      else {
        const far = entered.slice().sort((a, b) => meters(origin, stops[b]) - meters(origin, stops[a])).slice(0, 3);
        for (const last of far) jobs.push(run([...entered.filter(i => i !== last), last], true));
      }
    }
    const settled = await Promise.allSettled(jobs);
    const done = settled.filter(r => r.status === 'fulfilled').map(r => r.value).filter(c => new Set(c.order).size === n);
    if (!done.length) throw settled.find(r => r.status === 'rejected')?.reason ?? new ServiceError('No se ha podido calcular la ruta.');
    if (n > 1 && settled.slice(1).every(r => r.status === 'rejected')) notes.push('No se ha podido optimizar el orden; se mantiene el que pusiste.');
    const time = c => c.route.summary.travelTimeInSeconds;
    let chosen = done.reduce((a, b) => time(b) < time(a) ? b : a);
    const baseline = settled[0].status === 'fulfilled' ? time(settled[0].value) : null;

    const lineOf = r => r.legs.flatMap(l => l.points.map(p => [p.latitude, p.longitude]));
    let incidents = [];
    try {
      const loaded = await incidentsNear(lineOf(chosen.route));
      if (!loaded) notes.push('La zona es demasiado grande para listar las incidencias, pero la ruta sí las tiene en cuenta.');
      incidents = loaded || [];
      if (avoidWorks) {
        const works = incidents.filter(i => i.category === 9 && i.onRoute);
        const usable = works.map(i => boundsOf(i.line, 10)).filter(b =>
          areaKm2(b) < 0.5 && ![origin, home, ...stops].some(p => inside(p, b))).slice(0, MAX_ZONES - boxes.length);
        if (usable.length) {
          try {
            const d = await calculate(pointsFor(chosen.order), { vehicle, boxes: [...boxes, ...usable] });
            const extra = d.routes[0].summary.travelTimeInSeconds - time(chosen);
            const again = await incidentsNear(lineOf(d.routes[0]));
            if (again && again.filter(i => i.category === 9 && i.onRoute).length < works.length) {
              chosen = { ...chosen, route: d.routes[0] };
              incidents = again;
              notes.push(`Ruta desviada para esquivar obras${extra > 60 ? ` (+${Math.round(extra / 60)} min)` : ''}.`);
            }
          } catch { /* sin alternativa: se mantiene la ruta y se avisa abajo */ }
        }
        const left = incidents.filter(i => i.category === 9 && i.onRoute).length;
        if (left) notes.push(left === 1 ? 'Queda 1 tramo en obras que no se ha podido esquivar.' : `Quedan ${left} tramos en obras que no se han podido esquivar.`);
      }
    } catch (e) { notes.push(`No se han podido cargar las incidencias. ${e.message}`); }

    return { order: chosen.order, legs: toLegs(chosen.route), baseline, incidents, notes, traffic: true };
  }

  return {
    id: 'tomtom', search, reverse, plan, pause: 250,
    tiles: { url: `${API}/map/1/tile/basic/main/{z}/{x}/{y}.png?key=${k}`, attribution: '© TomTom' },
    trafficTiles: `${API}/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${k}`,
  };
}

function toLegs(route) {
  const legs = route.legs.map(l => ({
    meters: l.summary.lengthInMeters, seconds: l.summary.travelTimeInSeconds, delay: l.summary.trafficDelayInSeconds || 0,
    line: l.points.map(p => [p.latitude, p.longitude]), steps: [],
  }));
  let leg = 0;
  for (const i of route.guidance?.instructions || []) {
    if (i.message) legs[leg]?.steps.push(i.message);
    if (/^WAYPOINT/.test(i.maneuver || '') && leg < legs.length - 1) leg++;
  }
  return legs;
}
