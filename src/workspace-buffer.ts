import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { distanceMeters, geometryBounds, parseArea, type AreaGeometry, type Position } from './area-geometry.js';
import { config } from './config.js';
import { httpError } from './elevation-group.js';
import { run } from './process.js';
import { drawingGeometry } from './workspace-document.js';

export async function workspaceBuffer(input: unknown, distance: unknown, signal: AbortSignal): Promise<AreaGeometry> {
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 1 || distance > 100_000) {
    throw httpError(400, 'INVALID_BUFFER', 'Use a buffer distance from 1 to 100,000 metres.');
  }

  let geometry;
  try { geometry = drawingGeometry(input); }
  catch (error) { throw httpError(400, 'INVALID_BUFFER', error instanceof Error ? error.message : String(error)); }
  if (geometry.type !== 'Point' && geometry.type !== 'LineString') {
    throw httpError(400, 'INVALID_BUFFER', 'Choose a point or line to buffer.');
  }

  const points = geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates;
  const [west, south, east, north] = geometryBounds(points);
  const center: Position = [(west + east) / 2, (south + north) / 2];
  if (points.some(point => distanceMeters(center, point) > 250_000)) {
    throw httpError(400, 'INVALID_BUFFER', 'Use a line within 250 km of its center. Split longer lines into sections.');
  }

  // A local azimuthal equidistant CRS keeps the offsets in metres. OGR's
  // SQLite dialect uses GEOS to dissolve overlapping joins and round the ends.
  const projection = `+proj=aeqd +lat_0=${center[1]} +lon_0=${center[0]} +datum=WGS84 +units=m +type=crs`;
  const scratch = await mkdtemp(join(config.data, 'scratch', 'workspace-buffer-'));
  const source = join(scratch, 'source.geojson');
  const projected = join(scratch, 'workspace.geojson');
  const execution = { signal, deadlineMs: Date.now() + 20_000 };
  try {
    await writeFile(source, JSON.stringify({
      type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry }],
    }));
    await run('ogr2ogr', ['-f', 'GeoJSON', '-nln', 'workspace', '-t_srs', projection, projected, source], execution);
    const result = await run('ogr2ogr', [
      '-f', 'GeoJSON', '-dialect', 'SQLite', '-sql', `SELECT ST_Buffer(geometry, ${distance}, 8) AS geometry FROM workspace`,
      '-s_srs', projection, '-t_srs', 'EPSG:4326', '-lco', 'COORDINATE_PRECISION=9', '/vsistdout/', projected,
    ], { ...execution, capture: true });
    try {
      return parseArea(JSON.parse(result).features?.[0]?.geometry);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw httpError(422, 'INVALID_BUFFER_RESULT', 'The buffer cannot be saved as a workspace area. ' + detail);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
