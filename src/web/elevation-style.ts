// Shared elevation preview styling: hypsometric colour ramp + hillshade.
export const ELEVATION_STOPS: readonly [number, number, number, number][] = [
  [0, 38, 83, 150], [0.2, 52, 148, 160], [0.4, 106, 176, 98], [0.6, 224, 214, 98], [0.8, 178, 112, 62], [1, 248, 244, 240],
];
export const ELEVATION_GRADIENT = `linear-gradient(to right, ${ELEVATION_STOPS.map(([t, r, g, b]) => `rgb(${r},${g},${b}) ${t * 100}%`).join(', ')})`;

export function rampColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  for (let i = 1; i < ELEVATION_STOPS.length; i++) {
    const hi = ELEVATION_STOPS[i]!, lo = ELEVATION_STOPS[i - 1]!;
    if (x <= hi[0]) { const k = (x - lo[0]) / (hi[0] - lo[0]); return [lo[1] + (hi[1] - lo[1]) * k, lo[2] + (hi[2] - lo[2]) * k, lo[3] + (hi[3] - lo[3]) * k]; }
  }
  const last = ELEVATION_STOPS[ELEVATION_STOPS.length - 1]!; return [last[1], last[2], last[3]];
}

/**
 * Colours a size×size grid of heights (NaN = no data) into rgba.
 * `cell` is the ground size of one pixel in the same unit as the heights.
 */
export function colorizeElevation(heights: Float32Array, size: number, cell: number, low: number, high: number, alpha: number, rgba: Uint8ClampedArray) {
  const range = high - low, exaggeration = 2;
  const at = (x: number, y: number, fallback: number) => { const v = heights[Math.max(0, Math.min(size - 1, y)) * size + Math.max(0, Math.min(size - 1, x))]!; return Number.isNaN(v) ? fallback : v; };
  const azimuth = (315 * Math.PI) / 180, altitude = (45 * Math.PI) / 180, lx = Math.sin(azimuth) * Math.cos(altitude), ly = Math.cos(azimuth) * Math.cos(altitude), lz = Math.sin(altitude);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, h = heights[i]!;
    if (Number.isNaN(h)) continue;
    const [r, g, b] = rampColor(range === 0 ? 0.5 : (h - low) / range);
    let shade = 1;
    if (cell > 0) {
      const dzdx = (at(x + 1, y, h) - at(x - 1, y, h)) / (2 * cell) * exaggeration, dzdy = (at(x, y + 1, h) - at(x, y - 1, h)) / (2 * cell) * exaggeration;
      const norm = Math.hypot(dzdx, dzdy, 1), dot = (-dzdx * lx + dzdy * ly + lz) / norm;
      // Flat ground (dot = lz) keeps the ramp colour at shade 1.
      shade = Math.max(0.55, Math.min(1.25, 0.45 + 0.55 * Math.max(0, dot) / lz));
    }
    rgba[i * 4] = Math.min(255, r * shade); rgba[i * 4 + 1] = Math.min(255, g * shade); rgba[i * 4 + 2] = Math.min(255, b * shade); rgba[i * 4 + 3] = alpha;
  }
}

/** Ground metres covered by one 256 px Web Mercator tile pixel at the tile's centre latitude. */
export function tileCellMeters(z: number, y: number) {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  return (40075016.68557849 / 2 ** z / 256) * Math.cos(lat);
}
export const unitToMeters = (unit?: string) => /^(ft|foot|feet|international foot|international feet)$/i.test(unit ?? '') ? 0.3048 : 1;
