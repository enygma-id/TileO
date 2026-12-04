import { areaMetrics, destinationPoint, distanceMeters, equalPosition, geometryBounds, lineLengthMeters, polygons, type AreaGeometry, type Position } from '../area-geometry.js';
import type { DrawingGeometry } from '../workspace-document.js';

export function rectangleBetween(first: Position, second: Position): AreaGeometry {
  const [west, south, east, north] = geometryBounds([first, second]);
  if (east === west || north === south) throw new Error('Choose two opposite corners with a different longitude and latitude.');
  if (east - west >= 180) throw new Error('Choose a rectangle that does not cross the antimeridian.');
  return { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] };
}

export function circleBetween(center: Position, edge: Position): AreaGeometry {
  const radius = distanceMeters(center, edge);
  if (!radius) throw new Error('Choose a point on the edge of the circle.');
  if (radius >= distanceMeters(center, [center[0], center[1] < 0 ? -90 : 90])) {
    throw new Error('Choose a circle that does not reach a pole.');
  }
  const ring = Array.from({ length: 64 }, (_, index) => destinationPoint(center, radius, 2 * Math.PI * index / 64));
  const [west, , east] = geometryBounds(ring);
  if (east - west >= 180) throw new Error('Choose a circle that does not cross the antimeridian.');
  return { type: 'Polygon', coordinates: [[...ring, ring[0]!]] };
}

/** Polygon paths include their closing position. */
export function drawingPaths(geometry: DrawingGeometry): Position[][] {
  if (geometry.type === 'Point') return [[geometry.coordinates]];
  if (geometry.type === 'LineString') return [geometry.coordinates];
  return polygons(geometry).flat();
}

export function sameVertex(a?: Position, b?: Position) {
  return a && b ? equalPosition(a, b) : a === b;
}

export function measurementText(geometry: DrawingGeometry): string {
  if (geometry.type === 'Point') return '';
  if (geometry.type === 'LineString') {
    const length = lineLengthMeters(geometry.coordinates);
    return (length >= 1000 ? `${(length / 1000).toFixed(2)} km` : `${length.toFixed(1)} m`) + ' length';
  }
  const { areaM2, perimeterM } = areaMetrics(geometry);
  // Include square metres in the standard readout for local survey work.
  return `${areaM2.toFixed(1)} m² · ${perimeterM.toFixed(1)} m perimeter`;
}
