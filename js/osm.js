// Sin clave: OpenStreetMap. Respeta sentidos y cortes marcados a mano, pero no conoce el tráfico en directo.
import { getJson, ServiceError } from './http.js';
import { bestOrder, decodePolyline, tourCost } from './geo.js';
import { zoneBox } from './tomtom.js';

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const VALHALLA = 'https://valhalla1.openstreetmap.de';
const COSTING = { car: 'auto', van: 'auto', truck: 'truck', motorcycle: 'motorcycle', bicycle: 'bicycle' };
const MAX_STOPS = 48, CHUNK = 20; // límites del servidor público

export function createOsm() {
  async function search(q, near) {
    const box = near ? `&viewbox=${near.lon - 0.4},${near.lat + 0.3},${near.lon + 0.4},${near.lat - 0.3}` : '';
    const d = await getJson(`${NOMINATIM}/search?format=jsonv2&limit=5&addressdetails=1&accept-language=es&q=${encodeURIComponent(q)}${box}`, { service: 'El buscador de direcciones' });
    return d.map(r => ({ lat: +r.lat, lon: +r.lon, label: r.display_name.split(', ').slice(0, 4).join(', '), approx: /\d/.test(q) && !r.address?.house_number }));
  }

  async function reverse(p) {
    const d = await getJson(`${NOMINATIM}/reverse?format=jsonv2&accept-language=es&lat=${p.lat}&lon=${p.lon}`, { service: 'El buscador de direcciones' });
    return d.display_name?.split(', ').slice(0, 3).join(', ');
  }

  const call = (path, req) => getJson(`${VALHALLA}/${path}?json=${encodeURIComponent(JSON.stringify(req))}`, { service: 'El servidor de rutas' });

  async function plan({ origin, home = origin, stops, end, vehicle, zones }) {
    if (stops.length > MAX_STOPS) throw new ServiceError(`Sin clave de TomTom el máximo es de ${MAX_STOPS} paradas.`);
    const all = [origin, ...stops, home].map(p => ({ lat: p.lat, lon: p.lon }));
    const homeAt = all.length - 1;
    const common = { costing: COSTING[vehicle], units: 'kilometers' };
    if (zones.length) common.exclude_polygons = zones.map(z => {
      const b = zoneBox(z);
      return [[b.w, b.s], [b.e, b.s], [b.e, b.n], [b.w, b.n], [b.w, b.s]];
    });

    const m = await call('sources_to_targets', { ...common, sources: all.slice(0, -1), targets: all });
    const times = m.sources_to_targets.map((row, i) => row.map((c, j) => i === j ? 0 : c.time ?? Infinity));
    // Nadie vuelve a la salida a mitad de ruta: la columna 0 pasa a ser el regreso a la base.
    for (const row of times) row[0] = row[homeAt];
    for (const row of times) row.length = homeAt;
    const order = bestOrder(times, end);
    if (!order) throw new ServiceError('Hay alguna parada a la que no se puede llegar. Revisa las direcciones y los cortes marcados.');

    const path = [all[0], ...order.map(i => all[i]), ...(end === 'return' ? [all[homeAt]] : [])];
    const legs = [];
    for (let i = 0; i < path.length - 1; i += CHUNK - 1) {
      const d = await call('route', { ...common, locations: path.slice(i, i + CHUNK), language: 'es-ES' });
      for (const l of d.trip.legs) legs.push({
        meters: l.summary.length * 1000, seconds: l.summary.time, delay: 0,
        line: decodePolyline(l.shape), steps: l.maneuvers.map(s => s.instruction),
      });
    }
    const baseline = tourCost(times, stops.map((_, i) => i + 1), end), optimum = tourCost(times, order, end);
    const actual = legs.reduce((s, l) => s + l.seconds, 0);
    return {
      order: order.map(i => i - 1), legs, incidents: [], traffic: false,
      baseline: Number.isFinite(baseline) ? actual + baseline - optimum : null,
      notes: ['Calculada sin tráfico ni obras en directo. Añade una clave de TomTom en Ajustes para tenerlos en cuenta.'],
    };
  }

  return {
    id: 'osm', search, reverse, plan, pause: 1100, // Nominatim: máximo una petición por segundo
    tiles: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
    trafficTiles: null,
  };
}
