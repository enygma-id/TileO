import type { GeoJSONSource, Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type { Position } from '../area-geometry.js';

const sourceId = 'tileo-area-editor';
const vertexLayer = sourceId + '-vertices';
const snapLayer = sourceId + '-snap';
const layerIds = [sourceId + '-fill', sourceId + '-line', sourceId + '-coverage', vertexLayer, snapLayer];
export const AREA_MAP_CHANGE = 'tileo:area-map-change';

export interface AreaMapState {
  geometry?: Geometry;
  vertices: Position[];
  selected: number;
  invalid: boolean;
  coverage?: number[];
  snap?: Position;
  picking: boolean;
}
interface Callbacks {
  pick(position: Position, vertex: number): void;
  move(position: Position, vertex: number, initial: boolean): void;
  finish(): void;
  cancel(): void;
  hover?(position: Position | undefined): void;
}

export function createAreaMap(getMap: () => MapLibreMap | undefined, callbacks: Callbacks) {
  let map: MapLibreMap | undefined;
  let state: AreaMapState = { vertices: [], selected: -1, invalid: false, picking: false };
  let dragging = -1, moved = false, pan = false, cursor: string | undefined, doubleZoom = false;

  function draw() {
    if (!map) return;
    const source = map.getSource<GeoJSONSource>(sourceId);
    if (!source && !map.isStyleLoaded()) return;
    const features: Feature[] = [];
    if (state.geometry) features.push({ type: 'Feature', properties: { role: 'area', invalid: state.invalid }, geometry: state.geometry });
    if (state.coverage) {
      const [w, s, e, n] = state.coverage as [number, number, number, number];
      features.push({ type: 'Feature', properties: { role: 'coverage' }, geometry: { type: 'LineString', coordinates: [[w, s], [e, s], [e, n], [w, n], [w, s]] } });
    }
    state.vertices.forEach((coordinates, index) => {
      features.push({ type: 'Feature', properties: { role: 'vertex', index, selected: index === state.selected }, geometry: { type: 'Point', coordinates } });
    });
    if (state.snap) features.push({ type: 'Feature', properties: { role: 'snap' }, geometry: { type: 'Point', coordinates: state.snap } });
    const data: FeatureCollection = { type: 'FeatureCollection', features };
    if (source) source.setData(data);
    else {
      map.addSource(sourceId, { type: 'geojson', data });
      map.addLayer({ id: layerIds[0]!, source: sourceId, type: 'fill', filter: ['==', ['get', 'role'], 'area'], paint: { 'fill-color': ['case', ['get', 'invalid'], '#dc2626', '#7c3aed'], 'fill-opacity': 0.2 } });
      map.addLayer({ id: layerIds[1]!, source: sourceId, type: 'line', filter: ['==', ['get', 'role'], 'area'], paint: { 'line-color': ['case', ['get', 'invalid'], '#dc2626', '#7c3aed'], 'line-width': 2.5 } });
      map.addLayer({ id: layerIds[2]!, source: sourceId, type: 'line', filter: ['==', ['get', 'role'], 'coverage'], paint: { 'line-color': '#0891b2', 'line-width': 2, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: vertexLayer, source: sourceId, type: 'circle', filter: ['==', ['get', 'role'], 'vertex'], paint: { 'circle-radius': ['case', ['get', 'selected'], 7, 5], 'circle-color': ['case', ['get', 'selected'], '#eab308', '#7c3aed'], 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' } });
      map.addLayer({ id: snapLayer, source: sourceId, type: 'circle', filter: ['==', ['get', 'role'], 'snap'], paint: { 'circle-radius': 9, 'circle-opacity': 0, 'circle-stroke-width': 2, 'circle-stroke-color': '#0d9488' } });
    }
  }

  const point = (e: MapMouseEvent): Position => {
    const { lng, lat } = e.lngLat.wrap();
    return [Number(lng.toFixed(8)), Number(lat.toFixed(8))];
  };
  const vertexAt = (e: MapMouseEvent) => {
    if (!map?.getLayer(vertexLayer)) return -1;
    const { x, y } = e.point;
    const hit = map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers: [vertexLayer] })[0];
    return typeof hit?.properties.index === 'number' ? hit.properties.index : -1;
  };
  const click = (e: MapMouseEvent) => {
    if (moved) { moved = false; return; }
    const vertex = vertexAt(e);
    if (state.picking || vertex >= 0) { e.preventDefault(); callbacks.pick(point(e), vertex); }
  };
  const down = (e: MapMouseEvent) => {
    moved = false;
    if (!map || e.originalEvent.button !== 0 || state.picking) return;
    const vertex = vertexAt(e);
    if (vertex < 0) return;
    e.preventDefault();
    pan = map.dragPan.isEnabled();
    map.dragPan.disable();
    dragging = vertex;
    window.addEventListener('mouseup', stopDrag, { once: true });
  };
  const move = (e: MapMouseEvent) => {
    if (dragging < 0) {
      if (state.picking) callbacks.hover?.(point(e));
      else if (state.snap) callbacks.hover?.(undefined);
      return;
    }
    const initial = !moved;
    moved = true;
    callbacks.move(point(e), dragging, initial);
  };
  const leave = () => callbacks.hover?.(undefined);
  function stopDrag() {
    if (dragging >= 0 && pan) map?.dragPan.enable();
    dragging = -1;
    pan = false;
    window.removeEventListener('mouseup', stopDrag);
  }
  const keys = (event: KeyboardEvent) => {
    if (!state.picking || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    if (event.key === 'Enter') callbacks.finish();
    else callbacks.cancel();
  };
  const load = () => draw();
  const order = () => {
    const layers = map?.getStyle()?.layers;
    if (!map || !layers || !map.getSource(sourceId)) return;
    if (layers.slice(-layerIds.length).some((layer, i) => layer.id !== layerIds[i])) {
      for (const id of layerIds) if (map.getLayer(id)) map.moveLayer(id);
    }
  };
  function replaceMap() { render(state); }
  const removed = () => detach(false);

  function detach(clear: boolean) {
    if (!map) return;
    stopDrag();
    map.off('click', click); map.off('mousedown', down); map.off('mousemove', move);
    map.off('style.load', load); map.off('idle', order); map.off('idle', load); map.off('remove', removed);
    const canvas = map.getCanvas();
    canvas.removeEventListener('keydown', keys);
    canvas.removeEventListener('mouseleave', leave);
    canvas.classList.remove('tileo-area-map-active');
    if (cursor !== undefined) canvas.style.cursor = cursor;
    if (doubleZoom) map.doubleClickZoom.enable();
    if (clear) {
      for (const layer of layerIds) if (map.getLayer(layer)) map.removeLayer(layer);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
    }
    cursor = undefined;
    doubleZoom = false;
    map = undefined;
  }

  function attach() {
    const next = getMap();
    if (!next || map === next) return next;
    detach(true);
    map = next;
    map.on('click', click); map.on('mousedown', down); map.on('mousemove', move);
    map.on('style.load', load);
    if (!map.isStyleLoaded()) map.once('idle', load);
    map.on('idle', order);
    map.on('remove', removed);
    const canvas = map.getCanvas();
    canvas.classList.add('tileo-area-map-active');
    canvas.addEventListener('keydown', keys);
    if (callbacks.hover) canvas.addEventListener('mouseleave', leave);
    return map;
  }

  function render(next: AreaMapState) {
    state = next;
    if (!attach()) return;
    const canvas = map!.getCanvas();
    if (next.picking && cursor === undefined) {
      cursor = canvas.style.cursor;
      canvas.style.cursor = 'crosshair';
      doubleZoom = map!.doubleClickZoom.isEnabled();
      if (doubleZoom) map!.doubleClickZoom.disable();
    } else if (!next.picking && cursor !== undefined) {
      canvas.style.cursor = cursor;
      cursor = undefined;
      if (doubleZoom) map!.doubleClickZoom.enable();
      doubleZoom = false;
    }
    draw();
  }

  window.addEventListener(AREA_MAP_CHANGE, replaceMap);
  return {
    render, close() { window.removeEventListener(AREA_MAP_CHANGE, replaceMap); detach(true); },
    focus(scroll = true) {
      const canvas = attach()?.getCanvas();
      if (!canvas) return false;
      if (scroll) canvas.scrollIntoView({ block: 'nearest' });
      canvas.focus({ preventScroll: true });
      return true;
    },
    fit(bounds: number[]) {
      attach()?.fitBounds([[bounds[0]!, bounds[1]!], [bounds[2]!, bounds[3]!]], { padding: 45, maxZoom: 17, duration: 450 });
    },
  };
}
