import type { GeoJSONSource, Map as GLMap, MapMouseEvent } from 'maplibre-gl';
import { equalPosition, geometryBounds, MAX_AREA_VERTICES, type Position } from '../area-geometry.js';
import { drawingGeometry, type Drawing, type DrawingGeometry, type Workspace } from '../workspace-document.js';
import { iconElement } from './icons.js';
import { createAreaMap } from './area-map.js';
import { circleBetween, drawingPaths, measurementText, rectangleBetween, sameVertex } from './workspace-shapes.js';

export function node<K extends keyof HTMLElementTagNameMap>(type: K, text = '') {
  const el = document.createElement(type);
  el.textContent = text;
  return el;
}
export function action(label: string, run: () => void, disabled = false) {
  const b = node('button', label);
  b.type = 'button'; b.className = 'secondary'; b.disabled = disabled; b.onclick = run;
  return b;
}
export function field(label: string, control: HTMLElement) {
  const element = node('label', label); element.append(control); return element;
}
type Shape = 'Point' | 'LineString' | 'Polygon' | 'Rectangle' | 'Circle';
type Draft = { type: Shape; points: Position[]; measure: boolean };
type Measurement = { geometry: DrawingGeometry; text: string };
interface EditorActions {
  inform(text: string): void;
  changed(): void;
  beginDrawing(): void;
  openDrawings(): void;
  buffer(geometry: DrawingGeometry, distance: number, signal: AbortSignal): Promise<unknown>;
}

const isFixedShape = (type: Shape) => type === 'Rectangle' || type === 'Circle';
function vertexInput(value: number, limit: number) {
  const input = node('input');
  input.type = 'number';
  input.required = true;
  input.step = 'any';
  input.min = String(-limit);
  input.max = String(limit);
  input.value = String(value);
  return input;
}

const minimumPoints = (type: Shape) => type === 'Point' ? 1 : type === 'Polygon' ? 3 : 2;
function geometryFrom(type: Shape, points: Position[]): DrawingGeometry | undefined {
  if (isFixedShape(type) && points.length >= 2) {
    return type === 'Rectangle' ? rectangleBetween(points[0]!, points[1]!) : circleBetween(points[0]!, points[1]!);
  }
  if (type === 'Polygon' && points.length >= 3) return { type: 'Polygon', coordinates: [[...points, points[0]!]] };
  if (points.length >= 2) return { type: 'LineString', coordinates: points };
  if (points.length) return { type: 'Point', coordinates: points[0]! };
}

export function drawingEditor(map: GLMap, doc: Workspace, root: HTMLElement, tools: HTMLElement, draftTools: HTMLElement, actions: EditorActions) {
  const { inform, changed } = actions;
  const lifetime = new AbortController();
  let selected = '', vertex = -1, draft: Draft | undefined, measurement: Measurement | undefined;
  let cursor: Position | undefined, snapTarget: Position | undefined, snapping = false;
  let bufferOpen = false, bufferPending = false, appearanceOpen = false;
  const snapshot = () => structuredClone({ features: doc.features, selected, vertex, draft, measurement });
  const undo: ReturnType<typeof snapshot>[] = [], redo: typeof undo = [];
  const current = () => measurement ? undefined : doc.features.find(f => f.id === selected);
  const remember = () => { undo.push(snapshot()); if (undo.length > 40) undo.shift(); redo.length = 0; };
  function clearCursor() { cursor = snapTarget = undefined; }
  function restore(from: typeof undo, to: typeof undo) {
    const state = from.pop();
    if (!state) return;
    to.push(snapshot());
    doc.features = state.features;
    selected = state.selected;
    vertex = state.vertex;
    draft = state.draft;
    measurement = state.measurement;
    clearCursor();
    inform(draft ? drawingHint(draft.type) : measurement?.text ?? '');
    render();
  }
  function drawingHint(type: Shape) {
    if (type === 'Point') return 'Place a point on the map.';
    if (type === 'Rectangle') return draft?.points.length ? 'Place the opposite corner.' : 'Place the first corner.';
    if (type === 'Circle') return draft?.points.length ? 'Place a point on the edge.' : 'Place the center of the circle.';
    return 'Add vertices on the map.';
  }
  function displayedGeometry() {
    if (!draft) return measurement?.geometry ?? current()?.geometry;
    const last = draft.points.at(-1);
    const points = last && cursor && !sameVertex(last, cursor) ? [...draft.points, cursor] : draft.points;
    try { return geometryFrom(draft.type, points); }
    catch { return geometryFrom(draft.type, draft.points); }
  }
  function vertices() {
    const geometry = measurement?.geometry ?? current()?.geometry;
    const closed = !draft && (geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon');
    const rings = draft ? [draft.points] : geometry ? drawingPaths(geometry) : [];
    return rings.flatMap(ring => ring.slice(0, closed ? -1 : ring.length)
      .map((p, index) => ({ p, index, ring, closed })));
  }
  function addDrawing(geometry: DrawingGeometry, name: string) {
    if (doc.features.length >= 250) throw new Error('This workspace already contains 250 drawings.');
    selected = crypto.randomUUID();
    doc.features.push({ type: 'Feature', id: selected, properties: { name: name.slice(0, 160), note: '' }, geometry });
  }
  function finish() {
    if (!draft) return;
    try {
      if (draft.points.length < minimumPoints(draft.type)) throw new Error('Add more vertices before finishing this drawing.');
      const geometry = drawingGeometry(geometryFrom(draft.type, draft.points));
      remember();
      if (draft.measure) {
        measurement = { geometry, text: measurementText(geometry) };
        selected = '';
        inform(measurement.text);
      } else {
        addDrawing(geometry, draft.type + ' ' + (doc.features.length + 1));
        inform('Drawing added.');
      }
      draft = undefined;
      vertex = -1;
      clearCursor();
      render();
    } catch (error) { inform(String(error)); }
  }
  function cancel() {
    if (!draft) return;
    remember();
    draft = undefined;
    vertex = -1;
    clearCursor();
    inform('Drawing cancelled.');
    render();
  }

  const snapTolerance = 10;
  let projectedVertices: { position: Position; featureId: string; x: number; y: number }[] | undefined;
  const invalidateSnap = () => { projectedVertices = undefined; };
  map.on('move', invalidateSnap);
  function snap(position: Position, exclude?: string) {
    if (!snapping) return undefined;
    const center = map.getCenter().lng;
    const project = ([lng, lat]: Position) => map.project([lng + 360 * Math.round((center - lng) / 360), lat]);
    if (!projectedVertices) {
      projectedVertices = [];
      for (const feature of doc.features) {
        if (feature.properties.visible === false) continue;
        for (const path of drawingPaths(feature.geometry)) {
          for (const candidate of path) {
            const { x, y } = project(candidate);
            projectedVertices.push({ position: candidate, featureId: feature.id, x, y });
          }
        }
      }
    }
    const { x, y } = project(position);
    let nearest: Position | undefined;
    let squaredDistance = snapTolerance ** 2;
    for (const candidate of projectedVertices) {
      if (candidate.featureId === exclude) continue;
      const distance = (candidate.x - x) ** 2 + (candidate.y - y) ** 2;
      if (distance > squaredDistance) continue;
      squaredDistance = distance;
      nearest = candidate.position;
    }
    return nearest;
  }
  function updateVertex(position: Position, index: number) {
    const ref = vertices()[index];
    const feature = current();
    if (!ref || !feature || measurement) return;
    if (feature.geometry.type === 'Point') feature.geometry = { type: 'Point', coordinates: position };
    else {
      ref.ring[ref.index] = position;
      if (ref.closed) ref.ring[ref.ring.length - 1] = ref.ring[0]!;
    }
    invalidateSnap();
  }
  function move(position: Position, index: number, initial: boolean) {
    if (!vertices()[index] || measurement) return;
    if (initial) remember();
    vertex = index;
    // Exclude the drawing being edited so it cannot snap a vertex to itself.
    snapTarget = snap(position, selected);
    updateVertex(snapTarget ?? position, index);
    render();
  }
  const editor = createAreaMap(() => map, {
    pick(position, index) {
      if (!draft) {
        vertex = index;
        clearCursor();
        render();
        return;
      }
      if (index === 0 && draft.type === 'Polygon' && draft.points.length >= 3) { finish(); return; }
      if (index >= 0) return;
      const point = snap(position) ?? position;
      if (sameVertex(draft.points.at(-1), point)) return;
      if (draft.points.length >= MAX_AREA_VERTICES - (draft.type === 'Polygon' ? 1 : 0)) {
        inform('Finish the drawing before adding more vertices.');
        return;
      }
      if (isFixedShape(draft.type) && draft.points.length) {
        try { drawingGeometry(geometryFrom(draft.type, [...draft.points, point])); }
        catch (error) { inform(String(error)); return; }
      }
      remember();
      draft.points.push(point);
      clearCursor();
      if (draft.type === 'Point' || (isFixedShape(draft.type) && draft.points.length === 2)) { finish(); return; }
      const result = draft.measure ? geometryFrom(draft.type, draft.points) : undefined;
      inform(result ? measurementText(result) || drawingHint(draft.type) : drawingHint(draft.type));
      render();
    },
    move, finish, cancel,
    hover(position) {
      const target = position && snap(position);
      const next = target ?? position;
      if (sameVertex(cursor, next) && sameVertex(snapTarget, target)) return;
      cursor = next;
      snapTarget = target;
      drawActive();
    },
  });
  function drawMap() {
    const data = {type:'FeatureCollection' as const,features:doc.features.flatMap((feature, order) => feature.properties.visible === false ? [] : [{ ...feature, properties: { ...feature.properties, drawingId: feature.id, order } }])};
    const source=map.getSource<GeoJSONSource>('ws-drawings');
    if (source) source.setData(data);
    else if (map.isStyleLoaded()) {
      map.addSource('ws-drawings',{type:'geojson',data});
      map.addLayer({id:'ws-fill',type:'fill',source:'ws-drawings',filter:['==',['geometry-type'],'Polygon'],
        layout:{'fill-sort-key':['get','order']},paint:{'fill-color':['coalesce',['get','color'],'#087f8c'],'fill-opacity':['*',0.25,['coalesce',['get','opacity'],1]]}});
      map.addLayer({id:'ws-line',type:'line',source:'ws-drawings',filter:['!=',['geometry-type'],'Point'],
        layout:{'line-sort-key':['get','order']},paint:{'line-color':['coalesce',['get','color'],'#087f8c'],'line-width':['coalesce',['get','size'],3],'line-opacity':['coalesce',['get','opacity'],1]}});
      map.addLayer({id:'ws-points',type:'circle',source:'ws-drawings',filter:['==',['geometry-type'],'Point'],
        layout:{'circle-sort-key':['get','order']},paint:{'circle-color':['coalesce',['get','color'],'#087f8c'],'circle-radius':['coalesce',['get','size'],5],'circle-opacity':['coalesce',['get','opacity'],1]}});
    }
    drawActive();
  }
  function drawActive() {
    const geometry = displayedGeometry();
    let invalid = false;
    if (geometry && !draft) try { drawingGeometry(geometry); } catch { invalid = true; }
    const visible = draft || measurement || current()?.properties.visible !== false;
    editor.render({ geometry: visible && (draft || measurement || invalid) ? geometry : undefined, vertices: visible ? vertices().map(v => v.p) : [], selected: vertex, picking: !!draft, invalid, snap: snapTarget });
  }
  function download(single:boolean) {
    try {
      const f=current(), features=single && f ? [f] : doc.features;
      features.forEach(f=>drawingGeometry(f.geometry));
      const url=URL.createObjectURL(new Blob([JSON.stringify(single ? f : {type:'FeatureCollection',features},null,2)],{type:'application/geo+json'}));
      const a=node('a'); a.href=url; a.download=(single?f?.properties.name:doc.name)+'.geojson'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(e){inform(String(e));}
  }
  function importGeometry(value: unknown, name: string, note: string, output: Drawing[]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Each GeoJSON geometry must be an object.');
    const geometry = value as Record<string, unknown>;
    const add = (part: unknown, suffix = '') => {
      const parsed = drawingGeometry(part);
      output.push({ type: 'Feature', id: crypto.randomUUID(), geometry: parsed, properties: { name: (name + suffix).slice(0, 160), note } });
    };
    if (geometry.crs != null) throw new Error('Export the GeoJSON in WGS 84 without a custom CRS.');
    if (geometry.type === 'GeometryCollection') {
      if (!Array.isArray(geometry.geometries) || !geometry.geometries.length) throw new Error('A GeometryCollection needs at least one geometry.');
      geometry.geometries.forEach((part, index) => importGeometry(part, `${name} · ${index + 1}`, note, output));
    } else if (geometry.type === 'MultiPoint') {
      if (!Array.isArray(geometry.coordinates) || !geometry.coordinates.length) throw new Error('A MultiPoint needs at least one position.');
      geometry.coordinates.forEach((coordinates, index) => add({ type: 'Point', coordinates }, ` · ${index + 1}`));
    } else if (geometry.type === 'MultiLineString') {
      if (!Array.isArray(geometry.coordinates) || !geometry.coordinates.length) throw new Error('A MultiLineString needs at least one line.');
      geometry.coordinates.forEach((coordinates, index) => add({ type: 'LineString', coordinates }, ` · ${index + 1}`));
    } else {
      add(value);
    }
  }
  function toolButton(label: string, icon: string, run: () => void, compact = false) {
    const button = action(label, run);
    button.prepend(iconElement(icon));
    button.title = label;
    if (compact) {
      button.classList.add('ws-icon-action');
      button.setAttribute('aria-label', label);
      button.replaceChildren(iconElement(icon));
    }
    return button;
  }

  const modes = [
    { type: 'Point', label: 'Point', icon: 'map-location-dot' },
    { type: 'LineString', label: 'Line', icon: 'pen' },
    { type: 'Polygon', label: 'Polygon', icon: 'map' },
  ] as const;
  function startDrawing(type: Shape, measure = false) {
    if (draft) return;
    if (!measure && doc.features.length >= 250) { inform('This workspace already contains 250 drawings.'); return; }
    actions.beginDrawing();
    more.open = false;
    bufferOpen = false;
    remember();
    measurement = undefined;
    draft = { type, points: [], measure };
    vertex = -1;
    clearCursor();
    inform(drawingHint(type));
    render();
    editor.focus(false);
  }
  const shapeTools = node('div');
  shapeTools.className = 'ws-shapes';
  const drawButtons = modes.map(({ type, label, icon }) => toolButton(label, icon, () => startDrawing(type)));
  shapeTools.append(...drawButtons);

  const more = node('details');
  more.className = 'ws-more-tools';
  const summary = node('summary', 'More tools');
  summary.append(iconElement('chevron-down'));
  const menu = node('div');
  menu.className = 'ws-more-menu';
  const extendedTools = [
    action('Rectangle', () => startDrawing('Rectangle')),
    action('Circle', () => startDrawing('Circle')),
    action('Measure distance', () => startDrawing('LineString', true)),
    action('Measure area', () => startDrawing('Polygon', true)),
  ];
  const snapToggle = action('Snap to vertices', () => {
    snapping = !snapping;
    snapToggle.setAttribute('aria-pressed', String(snapping));
    clearCursor();
    drawActive();
    inform(snapping ? 'Snapping to saved vertices is on.' : 'Snapping is off.');
  });
  snapToggle.setAttribute('aria-pressed', 'false');
  const bufferTool = action('Buffer', () => {
    more.open = false;
    bufferOpen = true;
    render();
    actions.openDrawings();
    bufferSource.focus();
  });
  menu.append(...extendedTools, snapToggle, bufferTool);
  more.append(summary, menu);
  more.onkeydown = event => {
    if (event.key !== 'Escape') return;
    more.open = false;
    summary.focus();
  };
  const closeMenuOutside = (event: PointerEvent) => {
    if (event.target instanceof Node && !more.contains(event.target)) more.open = false;
  };
  document.addEventListener('pointerdown', closeMenuOutside, { signal: lifetime.signal });

  const historyTools = node('div');
  historyTools.className = 'ws-history';
  const undoButton = toolButton('Undo', 'arrow-rotate-left', () => restore(undo, redo), true);
  const redoButton = toolButton('Redo', 'rotate-right', () => restore(redo, undo), true);
  historyTools.append(undoButton, redoButton);
  tools.append(shapeTools, more, historyTools);

  const finishButton = toolButton('Finish drawing', 'check', () => { finish(); editor.focus(false); });
  finishButton.classList.add('ws-finish');
  finishButton.setAttribute('aria-label', 'Finish drawing');
  finishButton.replaceChildren(iconElement('check'), document.createTextNode('Finish'));
  const cancelButton = toolButton('Cancel drawing', 'xmark', () => { cancel(); editor.focus(false); }, true);
  const undoVertex = toolButton('Undo vertex', 'arrow-rotate-left', () => { restore(undo, redo); editor.focus(false); }, true);
  const saveMeasurement = action('Save measurement', () => {
    if (!measurement) return;
    try {
      remember();
      addDrawing(measurement.geometry, measurement.geometry.type === 'LineString' ? 'Measured distance' : 'Measured area');
      measurement = undefined;
      inform('Measurement saved as a drawing.');
      render();
    } catch (error) { inform(String(error)); }
  });
  saveMeasurement.classList.add('ws-finish');
  const clearMeasurement = toolButton('Clear measurement', 'xmark', () => {
    remember();
    measurement = undefined;
    clearCursor();
    inform('');
    render();
  }, true);
  draftTools.append(finishButton, undoVertex, cancelButton, saveMeasurement, clearMeasurement);

  const bufferSection = node('section');
  bufferSection.className = 'ws-buffer-form';
  const bufferTitle = node('strong', 'Buffer');
  const bufferSource = node('select');
  const radius = node('input');
  radius.type = 'number';
  radius.required = true;
  radius.min = '1';
  radius.max = '100000';
  radius.step = 'any';
  radius.value = '50';
  const bufferFeedback = node('p');
  bufferFeedback.setAttribute('role', 'status');
  const createBuffer = action('Create buffer', async () => {
    if (bufferPending || !radius.reportValidity()) return;
    const source = doc.features.find(feature => feature.id === bufferSource.value);
    if (!source) return;
    if (doc.features.length >= 250) { bufferFeedback.textContent = 'This workspace already contains 250 drawings.'; return; }
    const original = JSON.stringify(source.geometry);
    bufferPending = true;
    bufferFeedback.textContent = 'Creating buffer…';
    render();
    try {
      const output = await actions.buffer(source.geometry, Number(radius.value), lifetime.signal);
      if (lifetime.signal.aborted) return;
      if (draft || JSON.stringify(doc.features.find(feature => feature.id === source.id)?.geometry) !== original) {
        throw new Error('The source changed. Select it and run Buffer again.');
      }
      const geometry = drawingGeometry(output);
      remember();
      addDrawing(geometry, `${source.properties.name} · Buffer ${radius.value} m`);
      measurement = undefined;
      vertex = -1;
      clearCursor();
      bufferOpen = false;
      bufferFeedback.textContent = '';
      inform('Buffer added as an area drawing.');
    } catch (error) {
      if (!lifetime.signal.aborted) bufferFeedback.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      bufferPending = false;
      if (!lifetime.signal.aborted) render();
    }
  });
  const bufferButtons = node('div');
  bufferButtons.className = 'eg-actions';
  const closeBuffer = action('Close buffer', () => { bufferOpen = false; render(); });
  bufferButtons.append(createBuffer, closeBuffer);
  bufferSection.append(bufferTitle, field('Buffer source', bufferSource), field('Distance (m)', radius), bufferButtons, bufferFeedback);

  function renderBuffer() {
    if (!bufferOpen) return;
    const previous = bufferSource.value;
    const eligible = doc.features.filter(feature => feature.geometry.type === 'Point' || feature.geometry.type === 'LineString');
    bufferSource.replaceChildren(new Option('Choose a point or line', ''));
    for (const feature of eligible) bufferSource.add(new Option(feature.properties.name, feature.id));
    const preferred = eligible.find(feature => feature.id === previous || (!previous && feature.id === selected));
    bufferSource.value = preferred?.id ?? '';
    bufferSource.disabled = radius.disabled = bufferPending;
    closeBuffer.disabled = bufferPending;
    createBuffer.disabled = bufferPending || !bufferSource.value;
    bufferSource.onchange = () => { createBuffer.disabled = !bufferSource.value; bufferFeedback.textContent = ''; };
    root.append(bufferSection);
  }


  function render() {
    invalidateSnap();
    changed();
    root.replaceChildren();
    drawButtons.forEach((button, index) => {
      const active = !draft?.measure && draft?.type === modes[index]!.type;
      button.disabled = !!draft && !active;
      button.setAttribute('aria-pressed', String(active));
    });
    undoButton.disabled = !!draft || !undo.length;
    redoButton.disabled = !!draft || !redo.length;
    for (const button of extendedTools) button.disabled = !!draft;
    bufferTool.disabled = !!draft || bufferPending || !doc.features.some(feature => feature.geometry.type === 'Point' || feature.geometry.type === 'LineString');
    draftTools.hidden = !draft && !measurement;
    draftTools.setAttribute('aria-label', measurement ? 'Measurement' : 'Active drawing');
    const manualFinish = draft && !isFixedShape(draft.type) && draft.type !== 'Point';
    finishButton.hidden = !manualFinish;
    finishButton.disabled = !draft || draft.points.length < minimumPoints(draft.type);
    undoVertex.hidden = !draft || draft.type === 'Point';
    undoVertex.disabled = !draft?.points.length;
    cancelButton.hidden = !draft;
    saveMeasurement.hidden = clearMeasurement.hidden = !measurement;
    renderBuffer();
    const list=node('select'); list.add(new Option('Choose a drawing',''));
    list.setAttribute('aria-label', 'Drawing');
    doc.features.forEach(f=>list.add(new Option(f.properties.name,f.id))); list.value=selected; list.disabled=!!draft;
    list.onchange=()=>{measurement=undefined;selected=list.value;vertex=-1;render();};root.append(field('Drawing',list));
    const f=current();
    if(f&&!draft) {
      const name=node('input'),note=node('textarea'); name.value=f.properties.name;name.maxLength=160;note.value=f.properties.note;note.maxLength=4000;
      name.onchange=()=>{remember();f.properties.name=name.value.trim()||f.properties.name;name.value=f.properties.name;list.selectedOptions[0]!.text=f.properties.name;changed();};
      note.onchange=()=>{remember();f.properties.note=note.value;};
      root.append(field('Drawing name',name),field('Notes',note));
      const appearance = node('details');
      appearance.className = 'ws-drawing-appearance';
      appearance.open = appearanceOpen;
      appearance.ontoggle = () => { appearanceOpen = appearance.open; };
      appearance.append(node('summary', 'Appearance and order'));
      const visible = node('input');
      visible.type = 'checkbox';
      visible.checked = f.properties.visible !== false;
      const color = node('input');
      color.type = 'color';
      color.value = f.properties.color ?? '#087f8c';
      const opacity = node('input');
      opacity.type = 'range';
      opacity.min = '0'; opacity.max = '1'; opacity.step = '0.05';
      opacity.value = String(f.properties.opacity ?? 1);
      const size = node('input');
      size.type = 'range';
      size.min = '1'; size.max = '16';
      size.value = String(f.properties.size ?? (f.geometry.type === 'Point' ? 5 : 3));
      for (const [input, key] of [[opacity, 'opacity'], [size, 'size']] as const) {
        input.oninput = () => {
          const snapshot = f.properties[key];
          f.properties[key] = input.valueAsNumber;
          drawMap();
          if (snapshot === undefined) delete f.properties[key];
          else f.properties[key] = snapshot;
        };
        input.onchange = () => { remember(); f.properties[key] = input.valueAsNumber; drawMap(); };
      }
      color.onchange = () => { remember(); f.properties.color = color.value; drawMap(); };
      visible.onchange = () => { remember(); f.properties.visible = visible.checked; invalidateSnap(); drawMap(); };
      const index = doc.features.indexOf(f);
      const reorder = (offset: number) => {
        appearanceOpen = true;
        remember();
        doc.features.splice(index, 1);
        doc.features.splice(index + offset, 0, f);
        render();
      };
      const order = node('div');
      order.className = 'eg-actions';
      order.append(action('Bring forward', () => reorder(1), index === doc.features.length - 1),
        action('Send backward', () => reorder(-1), index === 0), action('Duplicate drawing', () => {
          if (doc.features.length >= 250) { inform('This workspace already contains 250 drawings.'); return; }
          remember();
          const copy = structuredClone(f);
          copy.id = crypto.randomUUID();
          copy.properties.name = f.properties.name.slice(0, 153) + ' (copy)';
          doc.features.splice(index + 1, 0, copy);
          selected = copy.id;
          vertex = -1;
          render();
        }));
      appearance.append(field('Visible on map', visible), field('Color', color), field('Opacity', opacity),
        field(f.geometry.type === 'Point' ? 'Point radius' : 'Stroke width', size), order);
      root.append(appearance);
      let measure = '';
      try { measure = measurementText(drawingGeometry(f.geometry)); }
      catch (error) { measure = String(error); }
      if (measure) {
        const measurement = node('p', measure);
        measurement.className = 'ws-measurement';
        root.append(measurement);
      }
      const refs=vertices(), select=node('select');
      select.setAttribute('aria-label', 'Vertex (drag on map to move)');
      select.add(new Option('Choose a vertex','-1'));
      refs.forEach((r,i)=>select.add(new Option((i+1)+'. '+r.p.join(', '),String(i)))); select.value=String(vertex);
      select.onchange=()=>{vertex=Number(select.value);render();};
      const remove=action('Remove vertex',()=>{
        const v=refs[vertex];if(!v)return;remember();v.ring.splice(v.index,1);
        if(v.closed)v.ring[v.ring.length-1]=v.ring[0]!;vertex=-1;render();
      },!refs[vertex] || f.geometry.type==='Point' || (refs[vertex]?.ring.length??0)<=(refs[vertex]?.closed?4:2));
      const options = node('div');
      options.className = 'eg-actions';
      options.append(remove, action('Download selected GeoJSON', () => download(true)),
        action('Delete drawing', () => {
          remember();
          doc.features = doc.features.filter(drawing => drawing !== f);
          selected = '';
          vertex = -1;
          render();
        }));
      root.append(field('Vertex (drag on map to move)', select));
      const ref = refs[vertex];
      if (ref) {
        const coordinates = node('div');
        coordinates.className = 'ws-vertex-fields';
        const lon = vertexInput(ref.p[0], 180);
        const lat = vertexInput(ref.p[1], 90);
        coordinates.append(field('Longitude', lon), field('Latitude', lat), action('Apply coordinates', () => {
          if (!lon.reportValidity() || !lat.reportValidity()) return;
          const position: Position = [lon.valueAsNumber, lat.valueAsNumber];
          if (equalPosition(ref.p, position)) return;
          remember();
          updateVertex(position, vertex);
          clearCursor();
          render();
        }));
        const next = ref.ring[ref.index + 1] ?? ref.ring[ref.index - 1];
        const positionCount = drawingPaths(f.geometry).reduce((count, path) => count + path.length, 0);
        if (next && positionCount < MAX_AREA_VERTICES) {
          options.prepend(action('Insert vertex', () => {
            const insertAt = ref.index + (ref.index + 1 < ref.ring.length ? 1 : 0);
            remember();
            ref.ring.splice(insertAt, 0, [(ref.p[0] + next[0]) / 2, (ref.p[1] + next[1]) / 2]);
            vertex += insertAt - ref.index;
            render();
          }));
        }
        root.append(coordinates);
      }
      root.append(options);
    }
    const file=node('input'); file.type='file'; file.accept='.geojson,.json';file.disabled=!!draft;
    file.onchange=async()=>{
      try {
        const input=file.files?.[0];if(!input)return;
        if(input.size>2*1024*1024)throw new Error('Choose a file up to 2 MiB.');
        const data=JSON.parse(await input.text());
        const records=data.type==='FeatureCollection'?data.features:[data];
        if(!Array.isArray(records)||!records.length)throw new Error('This file contains no GeoJSON features.');
        if(data.crs != null)throw new Error('Export the GeoJSON in WGS 84 without a custom CRS.');
        const added:Drawing[]=[];
        records.forEach((record, index) => {
          if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error(`Feature ${index + 1} is not a GeoJSON object.`);
          const feature = record as Record<string, unknown>;
          const isFeature = feature.type === 'Feature';
          if (data.type === 'FeatureCollection' && !isFeature) throw new Error(`Item ${index + 1} in a FeatureCollection is not a Feature.`);
          const properties = isFeature && feature.properties && typeof feature.properties === 'object' && !Array.isArray(feature.properties)
            ? feature.properties as Record<string, unknown> : {};
          const label = typeof properties.name === 'string' && properties.name.trim() ? properties.name.trim() : `Drawing ${index + 1}`;
          const note = typeof properties.note === 'string' ? properties.note.slice(0, 4000) : '';
          importGeometry(isFeature ? feature.geometry : feature, label, note, added);
        });
        if(!added.length||added.length+doc.features.length>250)throw new Error(`This import would exceed the 250 drawings per workspace limit (${doc.features.length} already present).`);
        remember();measurement=undefined;doc.features.push(...added);selected=added[0]!.id;vertex=-1;render();
        const positions = added.flatMap(drawing => drawingPaths(drawing.geometry).flat());
        const bounds = geometryBounds(positions);
        if (bounds[0] === bounds[2] && bounds[1] === bounds[3]) map.easeTo({ center: [bounds[0], bounds[1]], zoom: Math.max(map.getZoom(), 14), duration: 450 });
        else map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 72, maxZoom: 16, duration: 450 });
        inform(`Imported ${added.length} ${added.length === 1 ? 'drawing' : 'drawings'} from ${input.name}; map zoomed to the imported features. Save the workspace to keep the changes.`);
      }catch(e){inform(`GeoJSON import failed: ${e instanceof Error ? e.message : String(e)}`);}
      finally { file.value = ''; }
    };
    const importHelp = node('p', 'Import WGS 84 GeoJSON as editable workspace drawings. Supported types are Point, MultiPoint, LineString, MultiLineString, Polygon, MultiPolygon and GeometryCollection. The map zooms to imported features.');
    importHelp.className = 'ws-import-help';
    root.append(field('Import GeoJSON',file),importHelp,action('Download all GeoJSON',()=>download(false),!doc.features.length));
    drawMap();
  }
  render();
  function selectOnMap(event: MapMouseEvent) {
    if (draft || measurement || event.defaultPrevented || !map.getLayer('ws-points')) return;
    const { x, y } = event.point;
    const match = map.queryRenderedFeatures([[x - 4, y - 4], [x + 4, y + 4]],
      { layers: ['ws-points', 'ws-line', 'ws-fill'] }).find(feature => feature.properties.opacity !== 0);
    const id = match?.properties.drawingId;
    if (typeof id !== 'string') return;
    selected = id;
    vertex = -1;
    render();
    actions.openDrawings();
  }
  map.on('click', selectOnMap);
  return {
    current, render, drawMap, hasDraft: () => !!draft,
    close() {
      lifetime.abort();
      map.off('move', invalidateSnap);
      map.off('click', selectOnMap);
      editor.close();
    },
  };
}
