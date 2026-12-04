import { fromUrl, type RemoteSourceOptions, type BlockedSourceOptions } from 'geotiff';
import proj4 from 'proj4';
import type { Map, AddProtocolAction } from 'maplibre-gl';
import type { Job } from '../types.js';
import { colorizeElevation, tileCellMeters, unitToMeters, ELEVATION_GRADIENT } from './elevation-style.js';

export interface TiffGeoref {
  crsWkt: string;
  geoTransform: number[];
  width: number;
  height: number;
  bands: { type: string; noData: number | null; colorInterpretation?: string; scale?: number; offset?: number; unit?: string }[];
  display?: { mode: string; kind: string; minimum: number; maximum: number; unit: string };
  bounds?: number[]; nativeZoom?: number;
}

// Encodes metre heights as a Terrarium PNG so MapLibre can drape the COG over real 3D terrain.
async function terrariumTile(grid: Float32Array, fill: number, factor: number) {
  const rgba = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) {
    const meters = Number.isNaN(grid[i]!) ? fill : grid[i]! * factor, v = Math.max(0, Math.min(65535.99, meters + 32768));
    rgba[i * 4] = Math.floor(v / 256); rgba[i * 4 + 1] = Math.floor(v) % 256; rgba[i * 4 + 2] = Math.floor((v - Math.floor(v)) * 256); rgba[i * 4 + 3] = 255;
  }
  const canvas = new OffscreenCanvas(256, 256); canvas.getContext('2d')!.putImageData(new ImageData(rgba, 256, 256), 0, 0);
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

function enableTerrain(map: Map, id: string, protocol: string, bounds: number[] | undefined, maxzoom: number | undefined, tilt: boolean) {
  map.addSource(id, { type: 'raster-dem', tiles: [`${protocol}://tiles/{z}/{x}/{y}`], tileSize: 256, encoding: 'terrarium', ...(maxzoom !== undefined ? { maxzoom } : {}), ...(bounds ? { bounds: bounds as [number, number, number, number] } : {}) });
  map.setMaxPitch(85);
  map.setTerrain({ source: id, exaggeration: 1.5 });
  if (tilt) map.easeTo({ pitch: 60, duration: 600 });
}

const KIND_INFO: Record<string, { name: string; text: string }> = {
  dem: { name: 'Digital Elevation Model', text: 'Ground height above the vertical datum.' },
  dsm: { name: 'Digital Surface Model', text: 'Top-of-surface height: includes buildings, trees and other objects.' },
  dtm: { name: 'Digital Terrain Model', text: 'Bare-earth height: buildings and vegetation removed.' },
  scientific: { name: 'Scientific raster', text: 'Numeric values shown on a colour ramp.' },
};
const HEIGHT_REFERENCE: Record<string, string> = { ellipsoid: 'Ellipsoidal heights (above the WGS 84 ellipsoid)', orthometric: 'Orthometric heights (above mean sea level / geoid)' };

/**
 * GDAL writes internal masks as extra 1-bit IFDs (NewSubfileType bit 4) beside
 * the full image and each overview. They are not pixel levels; treating one as
 * an overview renders the 0/1 mask instead of heights.
 */
function isMaskImage(image: { fileDirectory: unknown }) {
  const directory = image.fileDirectory as { getValue?: (tag: string) => unknown; NewSubfileType?: unknown };
  const type = Number(typeof directory.getValue === 'function' ? directory.getValue('NewSubfileType') : directory.NewSubfileType);
  return Number.isFinite(type) && (type & 4) !== 0;
}

/**
 * proj4 cannot parse compound CRSs (for example WGS 84 + EGM2008 height). Only
 * the horizontal part matters for placing pixels, so return the first component
 * of a WKT2 COMPOUNDCRS or WKT1 COMPD_CS, and any other WKT unchanged.
 */
export function horizontalWkt(wkt: string): string {
  const text = wkt.trim();
  const head = /^(COMPOUNDCRS|COMPD_CS)\s*\[/i.exec(text);
  if (!head) return wkt;
  let i = head[0].length, quoted = false;
  // Skip the compound's quoted name and the comma after it.
  for (; i < text.length; i++) { const ch = text[i]; if (ch === '"') quoted = !quoted; else if (!quoted && ch === ',') { i++; break; } }
  const start = i; let depth = 0; quoted = false;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '[') depth++;
    else if (!quoted && ch === ']' && --depth === 0) return text.slice(start, i + 1).trim();
  }
  return wkt;
}

export function elevationLegend(info: { kind: string; unit?: string; minimum: number; maximum: number; terrain: boolean; heightReference?: string }): import('maplibre-gl').IControl {
  const kind = KIND_INFO[info.kind] ?? KIND_INFO.scientific!, unit = info.unit && info.unit !== 'unknown' ? info.unit : '';
  const node = document.createElement('div');
  node.className = 'maplibregl-ctrl elevation-legend';
  node.setAttribute('role', 'group'); node.setAttribute('aria-label', `${info.kind.toUpperCase()} elevation legend`);
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string | undefined, text?: string) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; node.append(el); return el; };
  add('strong', undefined, `${info.kind.toUpperCase()} · ${kind.name}`);
  add('p', 'elevation-legend-desc', kind.text);
  add('div', 'elevation-legend-unit', `Height${unit ? ` (${unit})` : ' (unit not declared)'}`);
  add('div', 'elevation-legend-ramp').style.background = ELEVATION_GRADIENT;
  const ticks = add('div', 'elevation-legend-range');
  const span = info.maximum - info.minimum, digits = span >= 100 ? 0 : span >= 10 ? 1 : 2;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) add('span', undefined).textContent = (info.minimum + span * t).toLocaleString(undefined, { maximumFractionDigits: digits });
  const notes = ['Low → high: blue, green, yellow, brown, white.', 'Shading shows slope (hillshade); transparent = NoData.'];
  if (info.terrain) notes.push('Drag with right mouse / Ctrl to tilt the view and see the 3D relief.');
  if (info.heightReference && HEIGHT_REFERENCE[info.heightReference]) notes.push(HEIGHT_REFERENCE[info.heightReference]!);
  const list = add('ul', 'elevation-legend-notes');
  for (const text of notes) { const li = document.createElement('li'); li.textContent = text; list.append(li); }
  return { onAdd: () => node, onRemove: () => node.remove() };
}

// Renders the original TIFF bytes (grayscale, RGB or RGBA) straight from the
// uploaded file. Unlike the 1536 px PNG preview this streams full-resolution
// windows on demand, so the compare view shows the true source data.
export async function showOriginalTiff(
  map: Map,
  gl: { addProtocol: (name: string, handler: AddProtocolAction) => void; removeProtocol: (name: string) => void },
  options: { url: string; protocol: string; georef: TiffGeoref; bounds?: number[]; tilt?: boolean },
): Promise<() => void> {
  const lifetime = new AbortController();
  let settled = false;
  let legend: import('maplibre-gl').IControl | undefined;
  const cleanup = () => {
    if (settled) return;
    settled = true;
    lifetime.abort();
    map.off('remove', cleanup);
    if (legend) { try { map.removeControl(legend); } catch { /* map already removed */ } }
    try { gl.removeProtocol(options.protocol); } catch { /* already removed */ }
    try { gl.removeProtocol(`${options.protocol}-dem`); } catch { /* not registered */ }
    try { map.setTerrain(null); if (map.getSource('original-tiff-dem')) map.removeSource('original-tiff-dem'); map.setMaxPitch(60); } catch { /* map already removed */ }
  };
  map.once('remove', cleanup);
  try {
    const tiff = await fromUrl(options.url, { allowFullFile: false, blockSize: 65536, cacheSize: 32 } as RemoteSourceOptions & BlockedSourceOptions, lifetime.signal);
    const base = await tiff.getImage();
    const samples = base.getSamplesPerPixel();
    if (![1, 2, 3, 4].includes(samples)) throw new Error('Only grayscale, RGB and RGBA TIFFs can be previewed directly.');
    const numeric = ['elevation', 'scientific'].includes(options.georef.display?.mode ?? '') ? options.georef.display : undefined;
    if (numeric && (samples !== 1 || !Number.isFinite(numeric.minimum) || !Number.isFinite(numeric.maximum))) throw new Error('Invalid numeric-raster preview metadata.');
    if (!numeric && !options.georef.bands.every(band => ['Byte', 'UInt16'].includes(band.type))) throw new Error('Only 8-bit and unsigned 16-bit TIFFs can be previewed directly.');
    const palette = options.georef.bands[0]?.colorInterpretation === 'Palette';
    const whiteIsZero = base.fileDirectory.getValue('PhotometricInterpretation') === 0;
    const maximum = options.georef.bands.map(band => band.type === 'UInt16' ? 65535 : 255);
    const { crsWkt, geoTransform } = options.georef;
    if (!crsWkt || !geoTransform) throw new Error('TIFF georeferencing metadata is missing.');
    const transform = proj4('EPSG:3857', horizontalWkt(crsWkt));
    const [a, b, c, d, e, f] = geoTransform as [number, number, number, number, number, number];
    const determinant = b * f - c * e;
    if (!Number.isFinite(determinant) || determinant === 0) throw new Error('Invalid TIFF geotransform.');
    const images = [base];
    for (let i = 1, count = await tiff.getImageCount(); i < count; i++) { const image = await tiff.getImage(i); if (!isMaskImage(image)) images.push(image); }
    images.sort((x, y) => y.getWidth() - x.getWidth());
    const bandNoData = options.georef.bands?.[0]?.noData ?? base.getGDALNoData();
    const sampleIndex = Array.from({ length: samples }, (_, i) => i);
    const tileHandler = (dem: boolean): AddProtocolAction => async (request, abort) => {
      const signal = AbortSignal.any([lifetime.signal, abort.signal]); signal.throwIfAborted();
      const match = /\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url);
      if (!match) throw new Error('Invalid TIFF tile URL.');
      const [z, x, y] = match.slice(1).map(Number) as [number, number, number];
      const span = 40075016.68557849 / 2 ** z, coordinates = new Float64Array(256 * 256 * 2);
      let west = Infinity, north = Infinity, east = -Infinity, south = -Infinity;
      for (let row = 0; row < 256; row++) for (let col = 0; col < 256; col++) {
        const position = transform.forward([-20037508.342789244 + (x + (col + 0.5) / 256) * span, 20037508.342789244 - (y + (row + 0.5) / 256) * span]);
        const dx = position[0]! - a, dy = position[1]! - d;
        const u = (f * dx - c * dy) / determinant, v = (-e * dx + b * dy) / determinant;
        const p = (row * 256 + col) * 2; coordinates[p] = u; coordinates[p + 1] = v;
        if (Number.isFinite(u) && Number.isFinite(v)) { west = Math.min(west, u); east = Math.max(east, u); north = Math.min(north, v); south = Math.max(south, v); }
      }
      const desired = Math.max((east - west) / 256, (south - north) / 256);
      let image = base;
      for (const candidate of images) if (base.getWidth() / candidate.getWidth() <= desired) image = candidate;
      const sx = image.getWidth() / base.getWidth(), sy = image.getHeight() / base.getHeight();
      const window = [Math.max(0, Math.floor(west * sx)), Math.max(0, Math.floor(north * sy)), Math.min(image.getWidth(), Math.ceil(east * sx) + 1), Math.min(image.getHeight(), Math.ceil(south * sy) + 1)];
      const rgba = new Uint8ClampedArray(256 * 256 * 4);
      const grid = numeric ? new Float32Array(256 * 256).fill(NaN) : undefined;
      if (window[0]! < window[2]! && window[1]! < window[3]!) {
        if (image.getTileWidth() * image.getTileHeight() * 8 > 128 * 1024 ** 2) throw new Error('Source TIFF strips exceed the preview memory budget. Prepare a tiled GeoTIFF for comparison.');
        const width = Math.min(1024, window[2]! - window[0]!), height = Math.min(1024, window[3]! - window[1]!);
        // Bound decoded work even for a rotated raster or a very coarse map tile.
        if ((window[2]! - window[0]!) * (window[3]! - window[1]!) > 16777216) throw new Error('Zoom in to render this TIFF within the preview memory budget.');
        const values = palette
          ? await image.readRGB({ window, width, height, interleave: true, signal })
          : await image.readRasters({ window, width, height, samples: sampleIndex, interleave: true, signal });
        const channels = palette ? 3 : samples;
        for (let i = 0; i < 256 * 256; i++) {
          const u = coordinates[i * 2]!, v = coordinates[i * 2 + 1]!;
          if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || v < 0 || u >= base.getWidth() || v >= base.getHeight()) continue;
          const col = Math.floor((u * sx - window[0]!) * width / (window[2]! - window[0]!));
          const row = Math.floor((v * sy - window[1]!) * height / (window[3]! - window[1]!));
          if (col < 0 || row < 0 || col >= width || row >= height) continue;
          const offset = (row * width + col) * channels;
          const clamp = (n: unknown, band = 0) => Math.max(0, Math.min(255, Math.round(Number(n) * 255 / (palette ? 255 : maximum[band]!))));
          if (!palette && samples <= 2) {
            const value = Number(values[offset]);
            if (!Number.isFinite(value) || value === bandNoData) continue;
            if (numeric) {
              const height = value * (options.georef.bands[0]?.scale ?? 1) + (options.georef.bands[0]?.offset ?? 0);
              if (!Number.isFinite(height)) continue;
              grid![i] = height;
            } else {
              const gray = whiteIsZero ? 255 - clamp(value) : clamp(value);
              const alpha = samples === 2 ? clamp(values[offset + 1], 1) : 255;
              rgba[i * 4] = gray; rgba[i * 4 + 1] = gray; rgba[i * 4 + 2] = gray; rgba[i * 4 + 3] = alpha;
            }
          } else {
            const alpha = !palette && samples === 4 ? clamp(values[offset + 3], 3) : 255;
            if (!Number.isFinite(alpha) || alpha === 0) continue;
            rgba[i * 4] = clamp(values[offset]); rgba[i * 4 + 1] = clamp(values[offset + 1], 1); rgba[i * 4 + 2] = clamp(values[offset + 2], 2); rgba[i * 4 + 3] = alpha;
          }
        }
      }
      if (dem && numeric && grid) { const data = await terrariumTile(grid, numeric.minimum * unitToMeters(numeric.unit), unitToMeters(numeric.unit)); signal.throwIfAborted(); return { data }; }
      if (numeric && grid) colorizeElevation(grid, 256, tileCellMeters(z, y) / unitToMeters(numeric.unit), numeric.minimum, numeric.maximum, 255, rgba);
      signal.throwIfAborted();
      const canvas = new OffscreenCanvas(256, 256); canvas.getContext('2d')!.putImageData(new ImageData(rgba, 256, 256), 0, 0);
      const data = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
      signal.throwIfAborted(); return { data };
    };
    gl.addProtocol(options.protocol, tileHandler(false));
    const demProtocol = `${options.protocol}-dem`, terrain = numeric?.mode === 'elevation';
    if (terrain) gl.addProtocol(demProtocol, tileHandler(true));
    lifetime.signal.throwIfAborted();
    map.addSource('original-tiff', { type: 'raster', tiles: [`${options.protocol}://tiles/{z}/{x}/{y}`], tileSize: 256, minzoom: 0, maxzoom: options.georef.nativeZoom ?? 18, ...(options.bounds ? { bounds: options.bounds as [number, number, number, number] } : {}) });
    map.addLayer({ id: 'original-tiff', type: 'raster', source: 'original-tiff', paint: { 'raster-resampling': numeric ? 'nearest' : 'linear', 'raster-fade-duration': 120 } });
    if (terrain) enableTerrain(map, 'original-tiff-dem', demProtocol, options.bounds, options.georef.nativeZoom ?? 18, options.tilt !== false);
    if (numeric) {
      legend = elevationLegend({ kind: numeric.kind, unit: numeric.unit, minimum: numeric.minimum, maximum: numeric.maximum, terrain });
      map.addControl(legend, 'bottom-right');
    }
    return cleanup;
  } catch (error) { cleanup(); throw error; }
}

export async function showCog(map: Map, gl: { addProtocol: (name: string, handler: AddProtocolAction) => void; removeProtocol: (name: string) => void }, job: Job, source = false, url?: string, layerId = 'cog-elevation') {
  const lifetime = new AbortController();
  map.once('remove', () => lifetime.abort());
  const tiff = await fromUrl(url ?? `/api/jobs/${job.id}/${source ? 'source' : 'cog'}`, { allowFullFile: false, blockSize: 65536, cacheSize: 32 } as RemoteSourceOptions & BlockedSourceOptions, lifetime.signal);
  const base = await tiff.getImage();
  const meta = job.metadata?.cog as { crsWkt: string; geoTransform: number[]; scale: number; offset: number; noData?: number | string } | undefined;
  if (!meta?.crsWkt || !meta.geoTransform) throw new Error('COG preview metadata is missing. Recreate this job to enable elevation rendering.');
  const transform = proj4('EPSG:3857', horizontalWkt(meta.crsWkt));
  const [a, b, c, d, e, f] = meta.geoTransform as [number, number, number, number, number, number];
  const determinant = b * f - c * e;
  if (!Number.isFinite(determinant) || determinant === 0) throw new Error('Invalid COG geotransform.');
  const images = [base];
  for (let i = 1, count = await tiff.getImageCount(); i < count; i++) { const image = await tiff.getImage(i); if (!isMaskImage(image)) images.push(image); }
  images.sort((x, y) => y.getWidth() - x.getWidth());
  const statistics = job.metadata?.sourceStatistics as Record<string, string>;
  const minimum = Number(statistics?.STATISTICS_MINIMUM ?? 0) * meta.scale + meta.offset;
  const maximum = Number(statistics?.STATISTICS_MAXIMUM ?? 1) * meta.scale + meta.offset;
  const low = Math.min(minimum, maximum), range = Math.max(1e-9, Math.abs(maximum - minimum));
  const protocol = `tileo-cog-${layerId}-${job.id}${source ? '-source' : ''}`;
  const tileHandler = (dem: boolean): AddProtocolAction => async (request, abort) => {
    const signal = AbortSignal.any([lifetime.signal, abort.signal]); signal.throwIfAborted();
    const match = /\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url);
    if (!match) throw new Error('Invalid COG tile URL.');
    const [z, x, y] = match.slice(1).map(Number) as [number, number, number];
    const span = 40075016.68557849 / 2 ** z, coordinates = new Float64Array(256 * 256 * 2);
    let west = Infinity, north = Infinity, east = -Infinity, south = -Infinity;
    for (let row = 0; row < 256; row++) for (let col = 0; col < 256; col++) {
      const position = transform.forward([-20037508.342789244 + (x + (col + 0.5) / 256) * span, 20037508.342789244 - (y + (row + 0.5) / 256) * span]);
      const dx = position[0]! - a, dy = position[1]! - d;
      const u = (f * dx - c * dy) / determinant, v = (-e * dx + b * dy) / determinant;
      const p = (row * 256 + col) * 2; coordinates[p] = u; coordinates[p + 1] = v;
      if (Number.isFinite(u) && Number.isFinite(v)) { west = Math.min(west, u); east = Math.max(east, u); north = Math.min(north, v); south = Math.max(south, v); }
    }
    const desired = Math.max((east - west) / 256, (south - north) / 256);
    let image = base;
    for (const candidate of images) if (base.getWidth() / candidate.getWidth() <= desired) image = candidate;
    const sx = image.getWidth() / base.getWidth(), sy = image.getHeight() / base.getHeight();
    const window = [Math.max(0, Math.floor(west * sx)), Math.max(0, Math.floor(north * sy)), Math.min(image.getWidth(), Math.ceil(east * sx) + 1), Math.min(image.getHeight(), Math.ceil(south * sy) + 1)];
    const rgba = new Uint8ClampedArray(256 * 256 * 4);
    const grid = new Float32Array(256 * 256).fill(NaN);
    if (window[0]! < window[2]! && window[1]! < window[3]!) {
      if (source && image.getTileWidth() * image.getTileHeight() * 8 > 128 * 1024 ** 2) throw new Error('Source TIFF strips exceed the preview memory budget. Prepare a tiled GeoTIFF for comparison.');
      const width = Math.min(1024, window[2]! - window[0]!), height = Math.min(1024, window[3]! - window[1]!);
      // Bound decoded work even for a rotated raster or a very coarse map tile.
      if ((window[2]! - window[0]!) * (window[3]! - window[1]!) > 16777216) throw new Error('Zoom in to render this COG within the preview memory budget.');
      const values = await image.readRasters({ window, width, height, samples: [0], interleave: true, signal });
      const noData = image.getGDALNoData();
      for (let i = 0; i < 256 * 256; i++) {
        const u = coordinates[i * 2]!, v = coordinates[i * 2 + 1]!;
        if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || v < 0 || u >= base.getWidth() || v >= base.getHeight()) continue;
        const col = Math.floor((u * sx - window[0]!) * width / (window[2]! - window[0]!));
        const row = Math.floor((v * sy - window[1]!) * height / (window[3]! - window[1]!));
        if (col < 0 || row < 0 || col >= width || row >= height) continue;
        const value = Number(values[row * width + col]);
        if (!Number.isFinite(value) || value === noData) continue;
        grid[i] = value * meta.scale + meta.offset;
      }
    }
    if (dem) { const data = await terrariumTile(grid, low * unitToMeters(job.options.elevationUnit), unitToMeters(job.options.elevationUnit)); signal.throwIfAborted(); return { data }; }
    colorizeElevation(grid, 256, tileCellMeters(z, y) / unitToMeters(job.options.elevationUnit), low, low + range, 235, rgba);
    signal.throwIfAborted();
    const canvas = new OffscreenCanvas(256, 256); canvas.getContext('2d')!.putImageData(new ImageData(rgba, 256, 256), 0, 0);
    const data = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
    signal.throwIfAborted(); return { data };
  };
  const demProtocol = `${protocol}-dem`, terrain = layerId === 'cog-elevation' && job.metadata?.kind === 'elevation';
  lifetime.signal.throwIfAborted();
  gl.addProtocol(protocol, tileHandler(false));
  if (terrain) gl.addProtocol(demProtocol, tileHandler(true));
  const cogLegend = elevationLegend({ kind: job.metadata?.kind === 'scientific' ? 'scientific' : job.options.elevationKind ?? 'dem', unit: job.options.elevationUnit, minimum: low, maximum: low + range, terrain, heightReference: job.options.heightReference });
  if (!source && layerId === 'cog-elevation') map.addControl(cogLegend, 'bottom-right');
  lifetime.signal.addEventListener('abort', () => { try { if (map.hasControl(cogLegend)) map.removeControl(cogLegend); } catch { /* map removed */ } gl.removeProtocol(protocol); if (terrain) gl.removeProtocol(demProtocol); }, { once: true });
  lifetime.signal.throwIfAborted();
  map.addSource(layerId, { type: 'raster', tiles: [`${protocol}://tiles/{z}/{x}/{y}`], tileSize: 256, ...(job.metadata?.bounds ? { bounds: job.metadata.bounds as [number, number, number, number] } : {}) });
  map.addLayer({ id: layerId, type: 'raster', source: layerId, paint: { 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } });
  if (terrain) enableTerrain(map, 'cog-dem', demProtocol, job.metadata?.bounds as number[] | undefined, undefined, !source);
}
