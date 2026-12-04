import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Job } from '../types.js';

export function addTileLayer(target: MapLibreMap, job: Job, color: string) {
  const vector = job.metadata?.kind === 'vector';
  const rawBounds = job.metadata?.bounds as number[] | undefined;
  const bounds = rawBounds?.length === 4 && rawBounds.every(Number.isFinite)
    ? [rawBounds[0]!, rawBounds[1]!, rawBounds[2]!, rawBounds[3]!] as [number, number, number, number]
    : null;
  const sourceId = `job-${job.id}`;
  const source: any = {
    type: vector ? 'vector' : 'raster',
    tiles: [`${location.origin}/api/jobs/${job.id}/tiles/{z}/{x}/{y}`],
    minzoom: job.options.minZoom,
    maxzoom: job.options.maxZoom,
    ...(vector ? {} : { tileSize: 256 }),
    ...(bounds ? { bounds } : {}),
  };
  const layerIds: string[] = [];
  target.addSource(sourceId, source);
  try {
    if (!vector) {
      const id = `${sourceId}-raster`; layerIds.push(id);
      target.addLayer({ id, type: 'raster', source: sourceId, paint: { 'raster-opacity': 1, 'raster-fade-duration': 120 } });
    } else {
      const vectorLayers = (job.metadata?.vectorLayers && (job.metadata.vectorLayers as any[]).length > 0)
        ? job.metadata.vectorLayers as { id: string }[]
        : [{ id: 'features' }];
      for (const [index, vectorLayer] of vectorLayers.entries()) {
        const sourceLayer = vectorLayer.id || 'features';
        const prefix = `${sourceId}-${index}`;
        const fill = `${prefix}-fill`, line = `${prefix}-line`, point = `${prefix}-point`;
        target.addLayer({ id: fill, type: 'fill', source: sourceId, 'source-layer': sourceLayer, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': color, 'fill-opacity': 0.45 } });
        target.addLayer({ id: line, type: 'line', source: sourceId, 'source-layer': sourceLayer, filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': color, 'line-width': 2 } });
        target.addLayer({ id: point, type: 'circle', source: sourceId, 'source-layer': sourceLayer, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': color, 'circle-radius': 6, 'circle-stroke-width': 1.5, 'circle-stroke-color': '#fff' } });
        layerIds.push(fill, line, point);
      }
    }
  } catch (error) {
    for (const id of [...layerIds].reverse()) { try { if (target.getLayer(id)) target.removeLayer(id); } catch { /* cleanup */ } }
    try { if (target.getSource(sourceId)) target.removeSource(sourceId); } catch { /* cleanup */ }
    throw error;
  }
  return { sourceId, layerIds, bounds, vector };
}
