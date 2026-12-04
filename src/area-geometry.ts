// Shared between the area editor and the API. Coordinates follow GeoJSON CRS84.
export type Position = [number, number];
export type AreaBounds = [number, number, number, number];
export type AreaGeometry = { type: 'Polygon'; coordinates: Position[][] } | { type: 'MultiPolygon'; coordinates: Position[][][] };
export type ProfileGeometry = { type: 'LineString'; coordinates: Position[] };
export const MAX_AREA_VERTICES = 1000;
export const AREA_BODY_LIMIT = 64 * 1024;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a GeoJSON object.');
  return value as Record<string, unknown>;
}

export function geometryBounds(points: Iterable<Position>): AreaBounds {
  const bounds: AreaBounds = [180, 90, -180, -90];
  for (const [x, y] of points) {
    bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
  }
  return bounds;
}

export function polygons(geometry: AreaGeometry): Position[][][] {
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

export const equalPosition = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];
const turn = (a: Position, b: Position, c: Position) =>
  Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const between = (a: Position, b: Position, p: Position) =>
  p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) &&
  p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);

function edgesIntersect(a: Position, b: Position, c: Position, d: Position) {
  const u = turn(a, b, c), v = turn(a, b, d), w = turn(c, d, a), x = turn(c, d, b);
  return (u * v < 0 && w * x < 0) || (!u && between(a, b, c)) || (!v && between(a, b, d))
    || (!w && between(c, d, a)) || (!x && between(c, d, b));
}

function crossingX(a: Position, b: Position, y: number) {
  // Include an edge's lower endpoint and exclude its upper endpoint.
  if ((a[1] > y) === (b[1] > y)) return undefined;
  return a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
}

function contains(ring: Position[], [x, y]: Position) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const crossing = crossingX(ring[i - 1]!, ring[i]!, y);
    if (crossing !== undefined && crossing > x) inside = !inside;
  }
  return inside;
}

function ringsIntersect(left: Position[], right: Position[]) {
  for (let i = 1; i < left.length; i++) {
    for (let j = 1; j < right.length; j++) {
      if (edgesIntersect(left[i - 1]!, left[i]!, right[j - 1]!, right[j]!)) return true;
    }
  }
  return false;
}

function signedArea(ring: Position[]) {
  const [x, y] = ring[0]!;
  let twice = 0;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1]!, [bx, by] = ring[i]!;
    twice += (ax - x) * (by - y) - (bx - x) * (ay - y);
  }
  return twice / 2;
}

class GeometryReader {
  private vertices = 0;

  path(value: unknown, minimum: number): Position[] {
    if (!Array.isArray(value) || value.length < minimum) throw new Error(`A path must have at least ${minimum} positions.`);
    this.vertices += value.length;
    if (this.vertices > MAX_AREA_VERTICES) throw new Error(`Use at most ${MAX_AREA_VERTICES} positions, including ring closures.`);
    const points: Position[] = value.map(point => {
      if (!Array.isArray(point) || (point.length !== 2 && point.length !== 3)) throw new Error('Each position must contain longitude and latitude.');
      const [x, y] = point;
      if (!point.every(Number.isFinite) || Math.abs(x) > 180 || Math.abs(y) > 90) throw new Error('Use finite WGS 84 longitude and latitude in range.');
      return [x, y];
    });
    for (let i = 1; i < points.length; i++) {
      if (equalPosition(points[i - 1]!, points[i]!)) throw new Error('Remove duplicate consecutive positions.');
      if (Math.abs(points[i]![0] - points[i - 1]![0]) >= 180) throw new Error('Split areas or paths that cross the antimeridian.');
    }
    return points;
  }

  private ring(value: unknown, exterior: boolean): Position[] {
    const ring = this.path(value, 4), edgeCount = ring.length - 1;
    if (!equalPosition(ring[0]!, ring[edgeCount]!)) throw new Error('Close each polygon ring by repeating its first position.');
    for (let i = 0; i < edgeCount; i++) {
      const a = ring[i]!, b = ring[i + 1]!, c = ring[(i + 2) % edgeCount]!;
      if (!turn(a, b, c) && (between(a, b, c) || between(b, c, a))) throw new Error('The polygon has overlapping edges.');
      for (let j = i + 2; j < edgeCount; j++) {
        if (i === 0 && j === edgeCount - 1) continue;
        if (edgesIntersect(a, b, ring[j]!, ring[j + 1]!)) throw new Error('Polygon edges intersect. Move the vertices so the boundary does not cross itself.');
      }
    }
    const area = signedArea(ring);
    if (area === 0) throw new Error('The polygon has no area.');
    return (area > 0) === exterior ? ring : ring.reverse();
  }

  polygon(value: unknown): Position[][] {
    if (!Array.isArray(value) || !value.length) throw new Error('A polygon needs an exterior ring.');
    const rings = value.map((ring, i) => this.ring(ring, i === 0));
    const exterior = rings[0]!;
    for (let i = 1; i < rings.length; i++) {
      const hole = rings[i]!;
      if (!contains(exterior, hole[0]!) || ringsIntersect(exterior, hole)) throw new Error('Holes must be strictly inside the exterior boundary.');
      for (const other of rings.slice(1, i)) {
        if (ringsIntersect(hole, other) || contains(hole, other[0]!) || contains(other, hole[0]!)) throw new Error('Polygon holes cannot overlap or touch.');
      }
    }
    return rings;
  }
}

function unwrapGeoJson(value: unknown): Record<string, unknown> {
  const item = object(value);
  if (item.crs != null) throw new Error('Export the GeoJSON in WGS 84 without a custom CRS.');
  if (item.type === 'Feature') return unwrapGeometry(item.geometry);
  if (item.type === 'FeatureCollection') {
    if (!Array.isArray(item.features) || item.features.length !== 1 || object(item.features[0]).type !== 'Feature') throw new Error('Import a single Polygon or MultiPolygon feature.');
    return unwrapGeoJson(item.features[0]);
  }
  return item;
}

function unwrapGeometry(value: unknown) {
  const geometry = object(value);
  if (geometry.crs != null) throw new Error('Export the GeoJSON in WGS 84 without a custom CRS.');
  return geometry;
}

export function parseArea(value: unknown): AreaGeometry {
  const geometry = unwrapGeoJson(value);
  const reader = new GeometryReader();
  let area: AreaGeometry;
  if (geometry.type === 'Polygon') area = { type: 'Polygon', coordinates: reader.polygon(geometry.coordinates) };
  else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) && geometry.coordinates.length) {
    const parts = geometry.coordinates.map(part => reader.polygon(part));
    const inside = (part: Position[][], point: Position) => contains(part[0]!, point) && !part.slice(1).some(hole => contains(hole, point));
    for (const [i, a] of parts.entries()) {
      for (const b of parts.slice(0, i)) {
        if (a.some(ring => b.some(other => ringsIntersect(ring, other))) || inside(a, b[0]![0]!) || inside(b, a[0]![0]!)) {
          throw new Error('MultiPolygon parts cannot overlap or touch.');
        }
      }
    }
    area = { type: 'MultiPolygon', coordinates: parts };
  } else throw new Error('Choose a GeoJSON Polygon or MultiPolygon.');
  const [west, , east] = areaBounds(area);
  if (east - west >= 180) throw new Error('Choose an area spanning less than 180° longitude.');
  return area;
}

export function parseProfile(value: unknown): ProfileGeometry {
  const line = unwrapGeoJson(value);
  if (line.type !== 'LineString') throw new Error('Choose a GeoJSON LineString.');
  const points = new GeometryReader().path(line.coordinates, 2);
  const [west, , east] = geometryBounds(points);
  if (east - west >= 180) throw new Error('Choose a line spanning less than 180° longitude.');
  return { type: 'LineString', coordinates: points };
}

export const areaBounds = (geometry: AreaGeometry) => geometryBounds(polygons(geometry).flat(2));

const radians = Math.PI / 180;
const earthRadius = 6_371_008.8;

export function distanceMeters(a: Position, b: Position) {
  const h = Math.sin((b[1] - a[1]) * radians / 2) ** 2
    + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin((b[0] - a[0]) * radians / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

export function destinationPoint([longitude, latitude]: Position, distance: number, bearingRadians: number): Position {
  const angular = distance / earthRadius;
  const lat = latitude * radians;
  const targetLat = Math.asin(Math.max(-1, Math.min(1,
    Math.sin(lat) * Math.cos(angular) + Math.cos(lat) * Math.sin(angular) * Math.cos(bearingRadians))));
  const offset = Math.atan2(Math.sin(bearingRadians) * Math.sin(angular) * Math.cos(lat),
    Math.cos(angular) - Math.sin(lat) * Math.sin(targetLat));
  return [((longitude + offset / radians + 540) % 360) - 180, targetLat / radians];
}

export function lineLengthMeters(points: Position[]) {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += distanceMeters(points[i - 1]!, points[i]!);
  return length;
}

export function areaMetrics(area: AreaGeometry) {
  let areaM2 = 0, perimeterM = 0;
  for (const polygon of polygons(area)) {
    for (const [i, ring] of polygon.entries()) {
      let sum = 0;
      const base = Math.sin(ring[0]![1] * radians);
      for (let j = 1; j < ring.length; j++) {
        const a = ring[j - 1]!, b = ring[j]!;
        perimeterM += distanceMeters(a, b);
        sum += (b[0] - a[0]) * radians * (Math.sin(a[1] * radians) + Math.sin(b[1] * radians) - 2 * base);
      }
      areaM2 += Math.abs(sum) * earthRadius ** 2 / 2 * (i === 0 ? 1 : -1);
    }
  }
  return { areaM2: Math.max(0, areaM2), perimeterM };
}

/** Rasterize using pixel centres, including the left edge of each span and excluding its right edge. */
export function rasterizeArea(area: AreaGeometry, [west, south, east, north]: AreaBounds, width: number, height: number) {
  const rings = polygons(area).flat();
  const valid = new Uint8Array(width * height);
  const dx = (east - west) / width, dy = (north - south) / height;
  let pixels = 0;
  for (let row = 0; row < height; row++) {
    const y = north - (row + 0.5) * dy;
    const crossings: number[] = [];
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const crossing = crossingX(ring[i - 1]!, ring[i]!, y);
        if (crossing !== undefined) crossings.push(crossing);
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 1; i < crossings.length; i += 2) {
      const start = Math.max(0, Math.ceil((crossings[i - 1]! - west) / dx - 0.5));
      const end = Math.min(width, Math.ceil((crossings[i]! - west) / dx - 0.5));
      if (start >= end) continue;
      valid.fill(1, row * width + start, row * width + end);
      pixels += end - start;
    }
  }
  return { valid, pixels };
}
