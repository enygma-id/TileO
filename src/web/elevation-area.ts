import type { Geometry } from 'geojson';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { AREA_BODY_LIMIT, MAX_AREA_VERTICES, areaBounds, areaMetrics, equalPosition, geometryBounds, parseArea, parseProfile, polygons, type AreaGeometry, type Position } from '../area-geometry.js';
import { createAreaMap } from './area-map.js';

type Kind = 'dem' | 'dsm' | 'dtm';
type SavedArea = { id: string; name: string; geometry: AreaGeometry };
type AreaGroup = { groupId: string; kinds: Kind[]; layers?: Partial<Record<Kind, { bounds: number[]; unit: string }>> };
interface Context {
  api(path: string, init?: RequestInit): Promise<Response>;
  getMap(): MapLibreMap | undefined;
  readOnly(): boolean;
}
interface Summary {
  kind: Kind; unit: string; areaPixels: number; validPixels: number; validPercent: number | null;
  min: number | null; max: number | null; mean: number | null;
}
interface Profile {
  unit: string;
  samples: { distanceM: number; longitude: number; latitude: number; elevation: number | null }[];
}
type Sketch = { area?: AreaGeometry; path: Position[]; draft: Position[]; drawing: boolean };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const item = document.createElement(tag);
  item.className = className;
  if (text) item.textContent = text;
  return item;
}
function button(label: string, action: () => void, primary = false) {
  const item = el('button', `${primary ? '' : 'secondary '}eg-btn`, label);
  item.type = 'button'; item.onclick = action;
  return item;
}
function field(label: string, control: HTMLElement) {
  const item = el('label', 'eg-decl-field', label);
  control.setAttribute('aria-label', label);
  item.append(control);
  return item;
}
function select(options: [string, string][]) {
  const item = el('select');
  for (const [value, label] of options) item.add(new Option(label, value));
  return item;
}
function numberInput(value: number, min: number, max: number, step = '1') {
  const input = el('input'); input.type = 'number';
  input.value = String(value); input.min = String(min); input.max = String(max); input.step = step;
  return input;
}
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob), anchor = el('a');
  anchor.href = url; anchor.download = filename;
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const fmt = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function drawProfile(profile: Profile) {
  const { samples } = profile, valid = samples.flatMap(sample => sample.elevation === null ? [] : [sample.elevation]);
  if (!valid.length) return el('p', 'hint', 'No valid elevation along this line.');
  const chart = el('div', 'eg-aoi-chart');
  const canvas = el('canvas');
  canvas.width = 640; canvas.height = 180;
  const min = Math.min(...valid), max = Math.max(...valid);
  const distance = samples.at(-1)!.distanceM;
  const label = `Profile from 0 to ${fmt(distance)} m, elevation ${fmt(min)} to ${fmt(max)} ${profile.unit}`;
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', label);
  canvas.textContent = label;
  const c = canvas.getContext('2d');
  if (c) {
    c.strokeStyle = '#738097'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(10, 10); c.lineTo(10, 170); c.lineTo(630, 170); c.stroke();
    c.strokeStyle = '#8b5cf6'; c.fillStyle = '#8b5cf6'; c.lineWidth = 3;
    let previous: { x: number; y: number } | undefined;
    for (const sample of samples) {
      if (sample.elevation === null) { previous = undefined; continue; }
      const x = 10 + 620 * sample.distanceM / distance;
      const y = min === max ? 90 : 170 - 160 * (sample.elevation - min) / (max - min);
      if (previous) { c.beginPath(); c.moveTo(previous.x, previous.y); c.lineTo(x, y); c.stroke(); }
      c.fillRect(x - 1.5, y - 1.5, 3, 3);
      previous = { x, y };
    }
  }
  chart.append(el('small', 'hint', label), canvas);
  return chart;
}

export function createElevationAreaPanel(group: AreaGroup, ctx: Context, feature?: { name: string; geometry: AreaGeometry | import('../area-geometry.js').ProfileGeometry }) {
  const root = el('section', 'eg-subset eg-aoi');
  root.setAttribute('aria-label', 'Area of Interest');
  const lifetime = new AbortController(), base = `/api/elevation-groups/${group.groupId}`;
  const mode = select([['area', 'Polygon'], ['line', 'Elevation profile']]);
  const kind = select(group.kinds.map(k => [k, k.toUpperCase()]));
  const name = el('input'); name.maxLength = 100; name.placeholder = 'Survey boundary';
  const chosen = select([['', 'New area']]);
  const width = numberInput(512, 1, 4096), height = numberInput(512, 1, 4096), count = numberInput(128, 2, 512);
  const countField = field('Samples', count);
  const file = el('input'); file.type = 'file'; file.accept = '.geojson,.json,application/geo+json';
  const vertex = select([]);
  const lon = numberInput(0, -180, 180, 'any'), lat = numberInput(0, -90, 90, 'any');
  const status = el('p', 'hint eg-aoi-status');
  status.setAttribute('role', 'status');
  const metrics = el('p', 'hint'), guidance = el('p', 'hint'), result = el('div', 'eg-aoi-result');
  metrics.setAttribute('aria-live', 'polite');
  let sketch: Sketch = { path: [], draft: [], drawing: false };
  let selected = -1, moving = false, showCoverage = true, revision = 0, busy = false;
  let profile: Profile | undefined;
  const history: Sketch[] = [];
  const saved = new Map<string, SavedArea>();
  const layerChecks = group.kinds.map(value => {
    const checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.checked = true;
    const label = el('label', 'eg-check-line'); label.append(checkbox, document.createTextNode(value.toUpperCase()));
    return { value, checkbox, label };
  });

  const lineMode = () => mode.value === 'line';
  const closed = (ring: Position[]) => [...ring, ring[0]!];
  const draftGeometry = (): Geometry | undefined => {
    if (sketch.drawing) {
      if (!lineMode() && sketch.draft.length >= 3) return { type: 'Polygon', coordinates: [closed(sketch.draft)] };
      return sketch.draft.length >= 2 ? { type: 'LineString', coordinates: sketch.draft } : undefined;
    }
    if (!lineMode()) return sketch.area;
    return sketch.path.length >= 2 ? { type: 'LineString', coordinates: sketch.path } : undefined;
  };
  function rings(): Position[][] {
    if (sketch.drawing) return [sketch.draft];
    if (lineMode()) return [sketch.path];
    return sketch.area ? polygons(sketch.area).flat() : [];
  }
  function vertexRefs() {
    const openRing = sketch.drawing || lineMode();
    return rings().flatMap((ring, ringIndex) => ring.slice(0, openRing ? ring.length : -1)
      .map((position, index) => ({ position, ring, ringIndex, index })));
  }

  function remember() {
    history.push(structuredClone(sketch));
    if (history.length > 40) history.shift();
  }
  function invalidate() { revision++; profile = undefined; result.replaceChildren(); }
  function setStatus(text = '', error = false) { status.textContent = text; status.classList.toggle('error', error); }
  function changed(rebuild = true) { invalidate(); setStatus(); refresh(rebuild); }
  function selectedLayer() { return group.layers?.[kind.value as Kind]; }
  function parseSketch() {
    const drawing = draftGeometry();
    if (!drawing || sketch.drawing) return {};
    try { return lineMode() ? { line: parseProfile(drawing) } : { area: parseArea(drawing) }; }
    catch (error) { return { invalid: message(error) }; }
  }
  function mapRender(refs: ReturnType<typeof vertexRefs>, invalid: boolean) {
    map.render({ geometry: draftGeometry(), vertices: refs.map(ref => ref.position), selected,
      invalid, picking: sketch.drawing || moving, coverage: showCoverage ? selectedLayer()?.bounds : undefined });
  }
  const map = createAreaMap(ctx.getMap, {
    pick(position, index) {
      if (busy) return;
      if (moving) { updateVertex(position); moving = false; refresh(); return; }
      if (sketch.drawing) {
        if (!lineMode() && index === 0 && sketch.draft.length >= 3) finish();
        else if (index < 0) pushPoint(position);
        return;
      }
      selected = index; refresh();
    },
    move(position, index, initial) {
      if (busy) return;
      selected = index;
      updateVertex(position, initial, false);
    },
    finish, cancel,
  });

  function pushPoint(position: Position) {
    if (!sketch.drawing) return;
    const last = sketch.draft.at(-1);
    if (last && equalPosition(last, position)) return;
    if (sketch.draft.length >= MAX_AREA_VERTICES - (lineMode() ? 0 : 1)) { setStatus('The sketch has reached the position limit.', true); return; }
    remember(); sketch.draft.push(position); selected = sketch.draft.length - 1; changed();
  }
  function updateVertex(position: Position, snapshot = true, rebuild = true) {
    const ref = vertexRefs()[selected];
    if (!ref || equalPosition(ref.position, position)) return;
    if (snapshot) remember();
    ref.ring[ref.index] = position;
    if (!sketch.drawing && !lineMode() && ref.index === 0) ref.ring[ref.ring.length - 1] = position;
    changed(rebuild);
  }
  function start() {
    if (!map.focus()) { setStatus('Open the map before drawing.', true); return; }
    remember(); selected = -1; moving = false; sketch = { ...sketch, drawing: true, draft: [] };
    changed();
  }
  function finish() {
    if (busy || !sketch.drawing) return;
    try {
      const geometry = draftGeometry();
      if (!geometry) throw new Error(lineMode() ? 'Add at least two points.' : 'Add at least three points.');
      const finished = lineMode() ? { path: parseProfile(geometry).coordinates } : { area: parseArea(geometry) };
      remember(); sketch = { ...sketch, ...finished, draft: [], drawing: false };
      selected = -1; changed();
    } catch (error) { setStatus(message(error), true); }
  }
  function cancel() {
    if (!sketch.drawing && !moving) return;
    moving = false; sketch = { ...sketch, draft: [], drawing: false };
    selected = -1; changed();
  }

  function refresh(rebuild = true) {
    if (lifetime.signal.aborted) return;
    const refs = vertexRefs(), parsed = parseSketch(), readyArea = Boolean(parsed.area);
    const ref = refs[selected];
    if (rebuild) {
      vertex.replaceChildren(new Option('Select a vertex', '-1'));
      refs.forEach((v, i) => vertex.add(new Option(`Vertex ${i + 1} · ${v.position.map(n => n.toFixed(6)).join(', ')}`, String(i))));
    }
    vertex.value = ref ? String(selected) : '-1';
    if (ref) { lon.value = String(ref.position[0]); lat.value = String(ref.position[1]); }
    for (const control of [mode, kind, width, height, count, chosen, name, file, vertex, lon, lat]) control.disabled = busy;
    move.disabled = busy || !ref || sketch.drawing;
    remove.disabled = changeVertex.disabled = busy || !ref;
    add.disabled = busy || !sketch.drawing;
    draw.disabled = busy || sketch.drawing;
    finishButton.disabled = busy || !sketch.drawing;
    cancelButton.disabled = busy || (!sketch.drawing && !moving);
    undo.disabled = busy || !history.length;
    fit.disabled = !draftGeometry();
    controls.hidden = lineMode(); countField.hidden = !lineMode(); lineTools.hidden = !lineMode();
    geojson.disabled = !readyArea;
    const writable = !ctx.readOnly() && !busy;
    save.disabled = !readyArea || !writable;
    duplicate.disabled = !readyArea || !writable;
    deleteSaved.disabled = !chosen.value || !writable;
    exportTiff.disabled = statistics.disabled = bundle.disabled = !readyArea || busy;
    difference.disabled = !readyArea || busy || !group.kinds.includes('dsm') || !group.kinds.includes('dtm');
    runProfile.disabled = !parsed.line || busy;
    csv.disabled = !profile;
    if (parsed.area) {
      const { areaM2, perimeterM } = areaMetrics(parsed.area);
      metrics.textContent = `≈ ${fmt(areaM2 / 10_000)} ha · ${fmt(perimeterM)} m perimeter · ${refs.length} vertices`;
    } else metrics.textContent = parsed.invalid ?? (refs.length ? `${refs.length} vertices` : '');
    metrics.classList.toggle('error', Boolean(parsed.invalid));
    guidance.textContent = moving ? 'Click the new position for the selected vertex.'
      : sketch.drawing ? 'Click the map to add vertices. Press Enter to finish or Escape to cancel.'
        : showCoverage ? 'Purple shows the selection. The dashed outline shows the selected layer extent.' : '';
    displayGrid();
    mapRender(refs, Boolean(parsed.invalid));
  }

  const draw = button('Draw on map', start, true);
  const finishButton = button('Finish', finish);
  const cancelButton = button('Cancel drawing', cancel);
  const undo = button('Undo', () => { const previous = history.pop(); if (previous) { sketch = previous; selected = -1; moving = false; changed(); } });
  const fit = button('Zoom to selection', () => {
    const geometry = draftGeometry();
    if (geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon') map.fit(areaBounds(geometry as AreaGeometry));
    else if (geometry?.type === 'LineString') map.fit(geometryBounds(geometry.coordinates as Position[]));
  });
  const fitLayer = button('Zoom to layer', () => { const layer = selectedLayer(); if (layer) map.fit(layer.bounds); });
  const coverage = el('input'); coverage.type = 'checkbox'; coverage.checked = true;
  const coverageLabel = el('label', 'eg-check-line'); coverageLabel.append(coverage, document.createTextNode('Show layer extent'));
  coverage.onchange = () => { showCoverage = coverage.checked; refresh(); };
  const move = button('Move on map', () => { if (map.focus()) { moving = true; refresh(); } });
  function coords(): Position | undefined {
    if (!lon.value || !lat.value || !lon.checkValidity() || !lat.checkValidity()) { setStatus('Enter longitude and latitude in range.', true); return; }
    return [Number(lon.value), Number(lat.value)];
  }
  const changeVertex = button('Apply coordinates', () => { const position = coords(); if (position) updateVertex(position); });
  const add = button('Add coordinates', () => { const position = coords(); if (position) pushPoint(position); });
  const remove = button('Remove vertex', () => {
    const ref = vertexRefs()[selected];
    if (!ref) return;
    const closedRing = !sketch.drawing && !lineMode();
    if (closedRing && ref.ring.length <= 4) { setStatus('Each polygon ring needs at least three vertices.', true); return; }
    remember(); ref.ring.splice(ref.index, 1);
    if (closedRing) ref.ring[ref.ring.length - 1] = ref.ring[0]!;
    selected = -1; changed();
  });
  vertex.onchange = () => { selected = Number(vertex.value); refresh(); };
  mode.onchange = () => { sketch = { ...sketch, drawing: false, draft: [] }; history.length = 0; selected = -1; moving = false; changed(); };

  async function task(action: () => Promise<void>) {
    if (busy || lifetime.signal.aborted) return;
    busy = true; setStatus('Working…'); refresh();
    try { await action(); }
    catch (error) { if (!lifetime.signal.aborted) setStatus(message(error), true); }
    finally { busy = false; refresh(); }
  }
  const request = (url: string, method = 'GET', payload?: unknown) => ctx.api(base + url, {
    method, signal: lifetime.signal, ...(payload === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  const populateAreas = (id = chosen.value) => {
    chosen.replaceChildren(new Option('New area', ''));
    for (const item of [...saved.values()].sort((a, b) => a.name.localeCompare(b.name))) chosen.add(new Option(item.name, item.id));
    chosen.value = saved.has(id) ? id : '';
  };
  chosen.onchange = () => {
    const item = saved.get(chosen.value);
    sketch = { ...sketch, area: item ? structuredClone(item.geometry) : undefined, drawing: false, draft: [] };
    selected = -1; moving = false; history.length = 0; name.value = item?.name ?? '';
    changed();
    if (item) map.fit(areaBounds(item.geometry));
  };
  file.onchange = () => {
    const input = file.files?.[0]; file.value = '';
    if (!input) return;
    void task(async () => {
      if (input.size > AREA_BODY_LIMIT) throw new Error('Choose a GeoJSON file up to 64 KiB.');
      const geometry = parseArea(JSON.parse(await input.text()));
      if (lifetime.signal.aborted) return;
      chosen.value = ''; name.value = input.name.replace(/\.(geojson|json)$/i, '').slice(0, 100);
      history.length = 0; selected = -1; moving = false; sketch = { ...sketch, area: geometry, drawing: false, draft: [] };
      changed(); map.fit(areaBounds(geometry)); setStatus('GeoJSON imported.');
    });
  };
  const areaName = () => name.value.trim() || 'Area of Interest';
  const stem = () => areaName().replace(/[^\p{L}\p{N}._ -]+/gu, '-').replace(/^\.+/, '') || 'area';
  async function store(duplicate: boolean) {
    const { area } = parseSketch();
    if (!area) return;
    const id = duplicate ? '' : chosen.value;
    const label = duplicate ? `${areaName().slice(0, 93)} (copy)` : areaName();
    const response = await request(id ? `/areas/${id}` : '/areas', id ? 'PUT' : 'POST', { name: label, geometry: area });
    const item = await response.json() as SavedArea;
    saved.set(item.id, item); populateAreas(item.id); name.value = item.name; setStatus('Area saved.');
  }
  const save = button('Save area', () => void task(() => store(false)));
  const duplicate = button('Duplicate area', () => void task(() => store(true)));
  const deleteSaved = button('Delete saved area', () => {
    const item = saved.get(chosen.value);
    if (!item || !confirm(`Delete the saved area “${item.name}”?`)) return;
    void task(async () => { await request(`/areas/${item.id}`, 'DELETE'); saved.delete(item.id); populateAreas(''); setStatus('Saved area deleted.'); });
  });
  const areaFeature = (geometry: AreaGeometry) => ({ type: 'Feature', properties: { name: areaName() }, geometry });
  const geojson = button('Download GeoJSON', () => {
    const { area } = parseSketch();
    if (area) saveBlob(new Blob([JSON.stringify(areaFeature(area), null, 2)], { type: 'application/geo+json' }), `${stem()}.geojson`);
  });
  const grid = () => {
    if (!width.value || !height.value || !width.checkValidity() || !height.checkValidity()) throw new Error('Enter a positive whole number for width and height.');
    return { width: Number(width.value), height: Number(height.value) };
  };
  async function exportArea(operation: 'subset' | 'statistics' | 'bundle' | 'difference') {
    const { area } = parseSketch();
    if (!area) return;
    const size = grid(), kindValue = kind.value, snapshot = revision, fileStem = stem();
    const kinds = operation === 'bundle' ? layerChecks.filter(option => option.checkbox.checked).map(option => option.value) : [kindValue];
    if (!kinds.length) throw new Error('Select at least one layer for the ZIP.');
    const payload = { ...size, geometry: area, name: areaName() };
    const response = operation === 'subset' ? await request(`/layers/${kindValue}/subset`, 'POST', payload)
      : await request('/area-analysis', 'POST', { ...payload, kinds, mode: operation });
    if (response.status === 204) { setStatus('No valid pixels for this selection. Adjust the area or grid.'); return; }
    if (operation === 'statistics') {
      const { layers } = await response.json() as { layers: Summary[] };
      if (snapshot !== revision) { setStatus(); return; }
      for (const summary of layers) {
        const data = summary.min === null || summary.max === null || summary.mean === null ? 'No valid elevation.'
          : `Min ${fmt(summary.min)} · Max ${fmt(summary.max)} · Mean ${fmt(summary.mean)} ${summary.unit}`;
        const coverageText = summary.validPercent === null ? 'No grid pixel centres fall inside the polygon.' : `${fmt(summary.validPercent)}% valid (${summary.validPixels.toLocaleString()} of ${summary.areaPixels.toLocaleString()} selected pixels)`;
        result.replaceChildren(el('strong', '', `${summary.kind.toUpperCase()} · ${coverageText}`), el('p', 'hint', data));
      }
      setStatus(); return;
    }
    const suffix = operation === 'bundle' ? '.zip' : operation === 'difference' ? '-dsm-minus-dtm.tif' : `-${kindValue}.tif`;
    saveBlob(await response.blob(), fileStem + suffix); setStatus('Download ready.');
  }
  const exportTiff = button('Download GeoTIFF', () => void task(() => exportArea('subset')), true);
  const statistics = button('Check coverage and statistics', () => void task(() => exportArea('statistics')));
  const bundle = button('Download ZIP', () => void task(() => exportArea('bundle')));
  const difference = button('Download DSM − DTM', () => void task(() => exportArea('difference')));
  const runProfile = button('Calculate profile', () => void task(async () => {
    const { line } = parseSketch();
    if (!line) return;
    if (!count.value || !count.checkValidity()) throw new Error('Enter between 2 and 512 samples.');
    const snapshot = revision;
    const response = await request(`/layers/${kind.value}/profile`, 'POST', { ...grid(), geometry: line, samples: Number(count.value) });
    const output = await response.json() as Profile;
    if (snapshot === revision) { profile = output; result.replaceChildren(drawProfile(output)); }
    setStatus();
  }), true);
  const csv = button('Download profile CSV', () => {
    if (!profile) return;
    const rows = profile.samples.map(sample => `${sample.distanceM},${sample.longitude},${sample.latitude},${sample.elevation ?? ''}`);
    const filename = `${kind.value}-elevation-profile.csv`;
    saveBlob(new Blob([['distance_m,longitude,latitude,elevation_' + profile.unit, ...rows].join('\n') + '\n'], { type: 'text/csv' }), filename);
  });
  const drawTools = el('div', 'eg-actions'); drawTools.append(draw, finishButton, cancelButton, undo, fit, fitLayer);
  const coordinateFields = el('div', 'eg-subset-grid'); coordinateFields.append(field('Vertex', vertex), field('Longitude', lon), field('Latitude', lat));
  const coordinateTools = el('div', 'eg-actions'); coordinateTools.append(add, changeVertex, move, remove);
  const editor = el('details', 'eg-aoi-section'); editor.append(el('summary', '', 'Edit coordinates'), coordinateFields, coordinateTools);
  const controls = el('div', 'eg-aoi-section');
  const savedFields = el('div', 'eg-aoi-grid'); savedFields.append(field('Saved area', chosen), field('Area name', name));
  const savedTools = el('div', 'eg-actions'); savedTools.append(save, duplicate, deleteSaved, geojson);
  const exports = el('div', 'eg-actions'); exports.append(exportTiff, statistics, difference);
  const bundleTools = el('details', 'eg-aoi-section'); bundleTools.append(el('summary', '', 'Export multiple layers'));
  const checkRow = el('div', 'eg-actions'); checkRow.append(...layerChecks.map(item => item.label), bundle); bundleTools.append(checkRow);
  controls.append(savedFields, field('Import GeoJSON', file), savedTools, exports, bundleTools);
  const lineTools = el('div', 'eg-actions'); lineTools.append(runProfile, csv);
  const settings = el('div', 'eg-aoi-grid'); settings.append(field('Mode', mode), field('Elevation layer', kind), field('Width (px)', width), field('Height (px)', height), countField);
  const resolution = el('p', 'hint');
  function displayGrid() {
    if (!width.checkValidity() || !height.checkValidity() || !width.value || !height.value) { resolution.textContent = ''; return; }
    const w = Number(width.value), h = Number(height.value);
    const points = vertexRefs().map(ref => ref.position);
    let spacing = '';
    if (points.length >= 2) {
      const [west, south, east, north] = geometryBounds(points);
      const middle = (south + north) / 2 * Math.PI / 180;
      const dx = (east - west) * 111320 * Math.cos(middle) / w, dy = (north - south) * 110540 / h;
      if (dx > 0 && dy > 0) spacing = ` · ≈ ${fmt(dx)} × ${fmt(dy)} m per pixel`;
    }
    resolution.textContent = `${w.toLocaleString()} × ${h.toLocaleString()} px${spacing} · EPSG:4326`;
  }
  for (const input of [kind, width, height, count]) input.oninput = () => changed();
  root.append(el('strong', '', 'Area of Interest'), settings, resolution, drawTools, coverageLabel, guidance, metrics, editor, controls, lineTools, status, result);
  if (feature) {
    name.value = feature.name;
    if (feature.geometry.type === 'LineString') { mode.value = 'line'; sketch.path = feature.geometry.coordinates; }
    else sketch.area = feature.geometry;
    settings.firstElementChild?.remove();
    controls.replaceChildren(exports, bundleTools);
    if (!group.kinds.includes('dsm') || !group.kinds.includes('dtm')) controls.append(el('p', 'hint', 'DSM − DTM requires both layers from the same group in this workspace.'));
    root.replaceChildren(el('strong', '', feature.name), settings, resolution, controls, lineTools, status, result);
  }
  queueMicrotask(() => {
    if (lifetime.signal.aborted) return;
    refresh();
    if (feature) return;
    void request('/areas').then(async response => {
      for (const item of (await response.json() as { areas: SavedArea[] }).areas) if (!saved.has(item.id)) saved.set(item.id, item);
      populateAreas(); refresh();
    }).catch(error => { if (!lifetime.signal.aborted) setStatus(message(error), true); });
  });

  return { root, close() { lifetime.abort(); map.close(); } };
}
