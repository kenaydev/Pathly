import { createTomTom } from './tomtom.js';
import { createOsm } from './osm.js';

const $ = id => document.getElementById(id);
const KEY = 'ruta-eficiente';
const state = { origin: null, home: null, stops: [], zones: [], options: { vehicle: 'van', end: 'return', service: 3, avoidWorks: true }, key: '' };
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  if (saved) Object.assign(state, saved, { options: { ...state.options, ...saved.options } });
} catch { /* datos dañados: se empieza de cero */ }
let result = null, busy = false, marking = false, api;

const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* modo privado */ } };
const pending = () => state.stops.filter(s => !s.done);
const id = () => Math.random().toString(36).slice(2);

// Construye nodos con texto plano: las direcciones vienen de servicios externos.
function el(tag, props = {}, ...children) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children.filter(c => c != null && c !== false));
  return n;
}
const say = (text, error = false) => { $('status').textContent = text; $('status').classList.toggle('error', error); };
const duration = s => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
const distance = m => m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toLocaleString('es', { maximumFractionDigits: 1 })} km`;
const clock = ms => new Date(ms).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });

// Mapa
const map = L.map('map').setView([40.4168, -3.7038], 6);
let base, flow;
const drawn = L.layerGroup().addTo(map);
function useProvider() {
  api = state.key ? createTomTom(state.key) : createOsm();
  base?.remove(); flow?.remove();
  base = L.tileLayer(api.tiles.url, { attribution: api.tiles.attribution, maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(map);
  flow = api.trafficTiles && L.tileLayer(api.trafficTiles, { maxZoom: 19, opacity: .65 }).addTo(map);
  $('mode').textContent = state.key ? 'Tráfico, obras y cortes en directo.' : 'Modo básico: sin tráfico ni obras en directo. Se activan con una clave gratuita en Ajustes.';
}
const pin = (cls, text) => L.divIcon({ className: '', html: `<div class="${cls}" style="width:30px;height:30px">${text}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] });

function drawMap() {
  drawn.clearLayers();
  for (const leg of result?.legs || []) {
    L.polyline(leg.line, { color: '#fff', weight: 9, opacity: .9 }).addTo(drawn);
    L.polyline(leg.line, { color: '#0b63ce', weight: 5 }).addTo(drawn);
  }
  for (const i of result?.incidents || []) {
    const closed = i.category === 8;
    if (!closed && i.category !== 9 && !i.onRoute) continue;
    const text = el('div', {}, el('b', { textContent: i.kind }), ` ${[i.from, i.to].filter(Boolean).join(' → ')}`);
    L.polyline(i.line, { color: closed ? '#b3261e' : '#e07b00', weight: 6, dashArray: '2 9' }).bindPopup(text).addTo(drawn);
  }
  for (const z of state.zones) L.marker([z.lat, z.lon], { icon: pin('cut', '×'), title: 'Corte marcado' }).addTo(drawn);
  if (state.origin) L.marker([state.origin.lat, state.origin.lon], { icon: pin('pin origin', 'S'), title: 'Salida' }).addTo(drawn);
  let n = 0;
  for (const s of state.stops) L.marker([s.lat, s.lon], { icon: pin(`pin${s.done ? ' done' : ''}`, s.done ? '✓' : ++n), title: s.label }).addTo(drawn);
}
function fit() {
  const pts = [state.origin, ...state.stops].filter(Boolean).map(p => [p.lat, p.lon]).concat((result?.legs || []).flatMap(l => l.line));
  if (pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 16 });
}

// Panel
function render() {
  const todo = pending();
  $('qLabel').textContent = state.origin ? 'Añadir entrega' : 'Punto de salida';
  $('empty').hidden = !!state.origin || state.stops.length > 0;
  $('locate').textContent = result || state.stops.some(s => s.done) ? 'Seguir desde aquí' : 'Salir de mi ubicación';
  $('go').disabled = busy || !state.origin || !todo.length;
  $('go').textContent = busy ? 'Calculando…' : result ? 'Recalcular ruta' : 'Calcular ruta';
  $('block').setAttribute('aria-pressed', marking);
  $('map').classList.toggle('marking', marking);

  const list = [];
  if (state.origin) list.push(el('li', {},
    el('span', { className: 'num origin', textContent: 'S' }),
    el('div', {}, el('div', { className: 'label', textContent: state.origin.label }), el('div', { className: 'meta', textContent: 'Salida' })),
    remover('Quitar salida', () => { state.origin = state.home = null; })));
  let at = result?.at, n = 0;
  for (const s of state.stops) {
    const i = s.done ? -1 : n++, leg = result?.legs[i];
    let meta = '';
    if (leg) { at += leg.seconds * 1000; meta = `Llegada ${clock(at)} · ${distance(leg.meters)}${leg.delay >= 60 ? ` · ${duration(leg.delay)} de retraso` : ''}`; at += state.options.service * 60000; }
    const li = el('li', { className: s.done ? 'done' : '' },
      el('span', { className: 'num', textContent: s.done ? '✓' : n }),
      el('div', {}, el('div', { className: 'label', textContent: s.label }), s.approx && el('div', { className: 'meta approx', textContent: 'Ubicación aproximada: no se ha encontrado el número' }), meta && el('div', { className: 'meta', textContent: meta })),
      remover(`Quitar ${s.label}`, () => { state.stops = state.stops.filter(x => x !== s); }));
    if (s.done || leg) {
      const actions = el('div', { className: 'actions' });
      if (i === 0) {
        actions.append(...navLinks(s));
      }
      if (i === 0 || s.done) actions.append(el('button', { textContent: s.done ? 'Deshacer' : 'Entregado', onclick: () => toggle(s) }));
      if (actions.children.length) li.append(actions);
    }
    if (leg?.steps.length) li.append(steps(leg));
    list.push(li);
  }
  const back = result?.legs[n];
  if (back) list.push(el('li', {}, el('span', { className: 'num origin', textContent: 'F' }),
    el('div', {}, el('div', { className: 'label', textContent: 'Vuelta a la base' }), el('div', { className: 'meta', textContent: `Llegada ${clock(at + back.seconds * 1000)} · ${distance(back.meters)}` })), el('span'), !n && state.home ? el('div', { className: 'actions' }, ...navLinks(state.home)) : null, steps(back)));
  $('stops').replaceChildren(...list);

  $('summary').hidden = !result;
  if (result) {
    const sum = f => result.legs.reduce((t, l) => t + l[f], 0), delay = sum('delay'), saved = result.baseline == null ? 0 : result.baseline - sum('seconds');
    $('summary').replaceChildren(
      el('div', {}, el('strong', { textContent: duration(sum('seconds')) }), ` al volante · ${distance(sum('meters'))}`),
      delay >= 60 ? el('div', { className: 'delay', textContent: `Incluye ${duration(delay)} de retraso por tráfico` }) : '',
      saved >= 60 ? el('div', { className: 'saved', textContent: `${duration(saved)} menos que en el orden en que las pusiste` }) : '',
      ...result.notes.map(t => el('div', { className: 'note', textContent: t })));
  }
  const issues = (result?.incidents || []).filter(i => i.onRoute);
  fill('issues', `Incidencias en el recorrido (${issues.length})`, issues.map(i => el('li', {}, el('b', { textContent: i.kind }), ` ${[i.from, i.to].filter(Boolean).join(' → ')}`, i.text && i.text !== i.kind ? el('div', { className: 'meta', textContent: i.text }) : null)));
  fill('zones', `Cortes marcados por ti (${state.zones.length})`, state.zones.map((z, i) => el('li', { className: 'row' },
    el('span', { textContent: z.label || `Corte ${i + 1}`, style: 'flex:1' }), remover('Quitar corte', () => { state.zones = state.zones.filter(x => x !== z); }))));
  drawMap();
}
const navLinks = p => {
  const mode = state.options.vehicle === 'bicycle' ? 'bicycling' : 'driving';
  return [
    el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}&travelmode=${mode}&dir_action=navigate`, target: '_blank', rel: 'noopener', textContent: 'Abrir en Google Maps' }),
    el('a', { href: `https://waze.com/ul?ll=${p.lat},${p.lon}&navigate=yes`, target: '_blank', rel: 'noopener', textContent: 'Waze' }),
  ];
};
const fill = (box, title, items) => { $(box).hidden = !items.length; $(box).firstElementChild.textContent = title; $(box).lastElementChild.replaceChildren(...items); };
const steps = leg => { const d = el('details', { className: 'steps' }, el('summary', { textContent: 'Indicaciones' })); d.append(el('ul', {}, ...leg.steps.map(t => el('li', { textContent: t })))); return d; };
const remover = (label, fn) => { const b = el('button', { className: 'remove quiet', textContent: '✕', onclick: () => { if (!busy) { fn(); changed(); } } }); b.setAttribute('aria-label', label); return b; };

function changed() { result = null; save(); render(); }

function toggle(s) {
  if (busy) return;
  s.done = !s.done;
  if (s.done && result) {
    // La siguiente entrega sigue siendo válida: se descuenta el tramo hecho sin perder la ruta.
    state.stops = [...state.stops.filter(x => x.done), ...pending()];
    result.legs.shift(); result.at = Date.now() + state.options.service * 60000; result.baseline = null;
    if (!result.legs.length) result = null;
    if (!pending().length) say(result ? 'Entregas completadas. Queda la vuelta a la base.' : 'Reparto completado.');
    save(); render();
  } else changed();
}

function add(p) {
  if (!state.origin) { state.origin = state.home = p; say('Salida fijada. Ahora añade las entregas.'); }
  else { state.stops.push({ ...p, id: id(), done: false }); say(''); }
  changed(); fit();
}

async function calculate() {
  if (busy) return;
  const todo = pending();
  busy = true; say(''); render();
  try {
    const r = await api.plan({ origin: state.origin, home: state.home || state.origin, stops: todo, zones: state.zones, ...state.options });
    state.stops = [...state.stops.filter(s => s.done), ...r.order.map(i => todo[i])];
    result = { ...r, at: Date.now() };
    save();
  } catch (e) { result = null; say(e.message, true); }
  busy = false; render();
  if (result) { fit(); $('summary').scrollIntoView({ block: 'nearest' }); }
}

const near = () => state.origin || (map.getZoom() > 9 ? { lat: map.getCenter().lat, lon: map.getCenter().lng } : null);

$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!q || busy) return;
  busy = true; render(); say('Buscando…');
  try {
    const found = await api.search(q, near());
    say(found.length ? '' : 'No se ha encontrado esa dirección. Prueba a añadir la ciudad.', !found.length);
    $('results').replaceChildren(...found.map(p => el('li', {}, el('button', { type: 'button', textContent: p.label, onclick: () => {
      if (busy) return;
      $('results').replaceChildren(); $('q').value = ''; add(p); $('q').focus();
    } }))));
  } catch (err) { say(err.message, true); }
  busy = false; render();
};

map.on('click', async ({ latlng }) => {
  if (busy) return;
  const p = { lat: +latlng.lat.toFixed(6), lon: +latlng.wrap().lng.toFixed(6), label: `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}` };
  const cut = marking;
  marking = false; busy = true; render();
  try { p.label = await api.reverse(p) || p.label; } catch { /* se queda con las coordenadas */ }
  busy = false;
  if (cut) { state.zones.push(p); say('Corte añadido. La próxima ruta evitará ese punto.'); changed(); }
  else add(p);
});

$('block').onclick = () => { marking = !marking; say(marking ? 'Toca en el mapa el punto de la calle por el que no se puede pasar.' : ''); render(); };
$('locate').onclick = () => {
  if (!navigator.geolocation) return say('Este navegador no da la ubicación.', true);
  say('Buscando tu ubicación…');
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (busy) return say('');
    const again = !!result || state.stops.some(s => s.done);
    state.origin = { lat: coords.latitude, lon: coords.longitude, label: 'Mi ubicación' };
    if (!again || !state.home) state.home = state.origin; // al seguir a mitad de reparto se conserva la base
    say(''); changed(); fit();
    if (again && pending().length) calculate();
  }, () => say('No se ha podido obtener la ubicación. Da permiso o busca la dirección.', true), { enableHighAccuracy: true, timeout: 15000 });
};
$('go').onclick = calculate;

$('openPaste').onclick = () => { $('paste').returnValue = ''; $('paste').showModal(); };
$('paste').onclose = async () => {
  if ($('paste').returnValue !== 'ok' || busy) return;
  const lines = $('list').value.split('\n').map(l => l.trim()).filter(Boolean), missed = [];
  if (!lines.length) return;
  busy = true; render();
  for (const [i, line] of lines.entries()) {
    say(`Buscando ${i + 1} de ${lines.length}…`);
    try {
      const [p] = await api.search(line, near());
      if (p) state.stops.push({ ...p, id: id(), done: false }); else missed.push(line);
    } catch { missed.push(line); }
    if (i < lines.length - 1) await new Promise(r => setTimeout(r, api.pause));
  }
  busy = false; $('list').value = missed.join('\n');
  changed(); fit();
  say(missed.length ? `No se han encontrado ${missed.length} direcciones. Siguen en «Pegar lista» para corregirlas.` : `${lines.length} entregas añadidas. Comprueba las direcciones, sobre todo las marcadas como aproximadas.`, missed.length > 0);
};

$('openSettings').onclick = () => {
  const o = state.options;
  $('vehicle').value = o.vehicle; $('end').value = o.end; $('service').value = o.service; $('avoidWorks').checked = o.avoidWorks; $('key').value = state.key;
  $('settings').returnValue = 'cancel'; $('settings').showModal();
};
$('settings').querySelector('form').onsubmit = () => {
  state.options = { vehicle: $('vehicle').value, end: $('end').value, service: Math.max(0, +$('service').value || 0), avoidWorks: $('avoidWorks').checked };
  const key = $('key').value.trim();
  if (key !== state.key) { state.key = key; useProvider(); }
  say(''); changed();
};
$('clear').onclick = () => { if (busy) return; state.origin = state.home = null; state.stops = []; state.zones = []; $('settings').close(); say('Ruta vaciada.'); changed(); };

useProvider(); render(); fit();
