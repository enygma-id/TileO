import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { areaBounds, distanceMeters, geometryBounds, rasterizeArea, type AreaGeometry, type Position, type ProfileGeometry } from './area-geometry.js';
import { buildSubset, httpError, maskedVrt, rawRasterBand, readWindow, toolEnv, type Bbox, type KindPlan, type SubsetLayer, type SubsetSize } from './elevation-group.js';
import { run, type RunOptions } from './process.js';

type AreaLayer = { layer: SubsetLayer; file: string };
type Grid = { bbox: Bbox; size: SubsetSize };
type Samples = Awaited<ReturnType<typeof readWindow>>;

export function gridTransform({ bbox: [west, south, east, north], size: { width, height } }: Grid) {
  return [west, (east - west) / width, 0, north, 0, (south - north) / height];
}

export async function prepareArea(geometry: AreaGeometry, size: SubsetSize, scratch: string) {
  const bbox = areaBounds(geometry), { width, height } = size;
  const { valid, pixels } = rasterizeArea(geometry, bbox, width, height);
  const raw = join(scratch, 'area-mask.bin'), mask = join(scratch, 'area-mask.vrt');
  await writeFile(raw, valid);
  await writeFile(mask, `<VRTDataset rasterXSize="${width}" rasterYSize="${height}">${rawRasterBand(raw, 1, 'Byte', width)}</VRTDataset>`);
  return { bbox, size, mask, pixels };
}

export async function sampleLayer(source: AreaLayer, groupId: string, grid: Grid, scratch: string, execution: RunOptions, mask?: string) {
  const directory = join(scratch, source.layer.kind);
  await mkdir(directory);
  return buildSubset(source.file, source.layer, groupId, grid.bbox, grid.size, directory, execution, mask);
}

async function readSamples(file: string, size: SubsetSize, scratch: string, execution: RunOptions) {
  return readWindow(file, { column: 0, row: 0, ...size }, scratch, toolEnv(execution, scratch));
}

function elevationAt(samples: Samples, index: number, layer: SubsetLayer) {
  if (!samples.valid[index]) return null;
  const value = samples.values[index]! * layer.scale + layer.offset;
  return Number.isFinite(value) ? value : null;
}

export async function summarizeArea(file: string | null, layer: SubsetLayer, size: SubsetSize, areaPixels: number, scratch: string, execution: RunOptions) {
  const samples = file ? await readSamples(file, size, scratch, execution) : null;
  let validPixels = 0, min = Infinity, max = -Infinity, mean = 0;
  if (samples) {
    for (let i = 0; i < samples.values.length; i++) {
      const value = elevationAt(samples, i, layer);
      if (value === null) continue;
      validPixels++;
      min = Math.min(min, value);
      max = Math.max(max, value);
      // A weighted mean avoids overflowing the sum for large Float64 values.
      mean = mean * ((validPixels - 1) / validPixels) + value / validPixels;
    }
  }
  return {
    kind: layer.kind, unit: layer.unit, heightReference: layer.heightReference, verticalDatum: layer.verticalDatum,
    areaPixels, validPixels, validPercent: areaPixels ? 100 * validPixels / areaPixels : null,
    min: validPixels ? min : null, max: validPixels ? max : null, mean: validPixels ? mean : null,
  };
}

export function confirmDifferenceCompatibility(dsm: KindPlan | undefined, dtm: KindPlan | undefined) {
  const reject = (reason:string):never => { throw httpError(409, 'INCOMPATIBLE_ELEVATION_LAYERS', reason); };
  if (!dsm || !dtm) return reject('Both DSM and DTM must be published.');
  const datum = (layer: KindPlan) => layer.verticalDatum?.trim().toLowerCase() ?? null;
  if (dsm.unit !== dtm.unit) reject('DSM and DTM height units differ.');
  if (dsm.heightReference !== dtm.heightReference || datum(dsm) !== datum(dtm) || (dsm.heightReference === 'orthometric' && !datum(dsm)))
    reject('DSM and DTM require the same known vertical reference and datum.');
  if (dsm.horizontalCrs.key !== dtm.horizontalCrs.key) reject('DSM and DTM horizontal coordinate systems differ.');
  if (dsm.verticalCrs && dtm.verticalCrs && (dsm.verticalCrs.name !== dtm.verticalCrs.name || dsm.verticalCrs.datum !== dtm.verticalCrs.datum))
    reject('DSM and DTM vertical coordinate systems differ.');
  // Compare the native lattice (upper-left origin and pixel spacing), not the extents.
  for (const [axis, index] of [0, 3].entries()) {
    const spacing = dsm.pixelSize[axis]!;
    const shift = (dsm.nativeBounds[index]! - dtm.nativeBounds[index]!) / spacing;
    if (!Number.isFinite(shift) || Math.abs(spacing / dtm.pixelSize[axis]! - 1) > 1e-10 || Math.abs(shift - Math.round(shift)) > 1e-6) reject('DSM and DTM pixel sizes or native grid origins do not align.');
  }
}

export async function buildDifference(dsm: AreaLayer, dtm: AreaLayer, groupId: string, grid: Grid & { mask: string }, scratch: string, execution: RunOptions) {
  const surface = await sampleLayer(dsm, groupId, grid, scratch, execution, grid.mask);
  if (!surface) return null;
  const terrain = await sampleLayer(dtm, groupId, grid, scratch, execution, grid.mask);
  if (!terrain) return null;
  const a = await readSamples(surface, grid.size, scratch, execution), b = await readSamples(terrain, grid.size, scratch, execution);
  const values = Buffer.alloc(a.values.length * 8), mask = Buffer.alloc(a.values.length);
  let any = false;
  for (let i = 0; i < a.values.length; i++) {
    const surfaceHeight = elevationAt(a, i, dsm.layer), terrainHeight = elevationAt(b, i, dtm.layer);
    if (surfaceHeight === null || terrainHeight === null) continue;
    const difference = surfaceHeight - terrainHeight;
    if (!Number.isFinite(difference)) continue;
    values.writeDoubleLE(difference, i * 8);
    mask[i] = 255;
    any = true;
  }
  if (!any) return null;
  const size = grid.size, dataFile = join(scratch, 'difference.bin'), maskFile = join(scratch, 'difference-mask.bin');
  await writeFile(dataFile, values);
  await writeFile(maskFile, mask);
  const raw = join(scratch, 'difference-raw.vrt'), vrt = join(scratch, 'difference.vrt'), output = join(scratch, 'difference.tif');
  await writeFile(raw, `<VRTDataset rasterXSize="${size.width}" rasterYSize="${size.height}">
    ${rawRasterBand(dataFile, 1, 'Float64', size.width)}
    ${rawRasterBand(maskFile, 2, 'Byte', size.width)}
  </VRTDataset>`);
  await writeFile(vrt, maskedVrt({ source: raw, ...size, geoTransform: gridTransform(grid), crsWkt: 'EPSG:4326', dataType: 'Float64', noData: null, scale: 1, offset: 0, unit: dsm.layer.unit }));
  await run('gdal_translate', ['-q', '-of', 'GTiff', '-co', 'COMPRESS=DEFLATE', '-co', 'PREDICTOR=3', '-co', 'TILED=YES', '-co', 'GEOTIFF_VERSION=1.1',
    '-mo', 'TILEO_ELEVATION_KIND=dsm-minus-dtm', '-mo', `TILEO_ELEVATION_GROUP=${groupId}`, '-mo', `TILEO_BBOX=${grid.bbox.join(',')}`,
    '-mo', `TILEO_DECLARED_UNIT=${dsm.layer.unit}`, '-mo', 'TILEO_CLIP=polygon', '-mo', 'TILEO_RESAMPLING=nearest',
    '-mo', `TILEO_SOURCE_HEIGHT_REFERENCE=${dsm.layer.heightReference}`,
    ...(dsm.layer.verticalDatum ? ['-mo', `TILEO_SOURCE_VERTICAL_DATUM=${dsm.layer.verticalDatum}`] : []), vrt, output], toolEnv(execution, scratch));
  return output;
}

function interpolateProfile(line: ProfileGeometry, count: number) {
  const points = line.coordinates;
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1]! + distanceMeters(points[i - 1]!, points[i]!));
  const total = cumulative.at(-1)!;
  if (!(total > 0)) throw httpError(400, 'INVALID_AOI', 'Draw a profile line with a non-zero length.');
  let segment = 1;
  const result: { distanceM: number; position: Position }[] = [];
  for (let i = 0; i < count; i++) {
    const distanceM = total * i / (count - 1);
    while (segment < points.length - 1 && distanceM > cumulative[segment]!) segment++;
    const a = points[segment - 1]!, b = points[segment]!;
    const length = cumulative[segment]! - cumulative[segment - 1]!;
    const ratio = length ? (distanceM - cumulative[segment - 1]!) / length : 0;
    result.push({ distanceM, position: i === count - 1 ? points.at(-1)! : [a[0] + ratio * (b[0] - a[0]), a[1] + ratio * (b[1] - a[1])] });
  }
  return result;
}

export async function buildProfile(line: ProfileGeometry, count: number, size: SubsetSize, source: AreaLayer, groupId: string, scratch: string, execution: RunOptions) {
  const stations = interpolateProfile(line, count);
  const [west, south, east, north] = geometryBounds(line.coordinates);
  // Pad by roughly half a grid pixel so the endpoints and axis-aligned lines can be sampled.
  // A horizontal or vertical line has no extent on one axis, so both pads use the longer span;
  // otherwise a line on a source cell edge can sample NoData at a very large grid.
  const span = Math.max(east - west, north - south, 1e-6);
  const dx = span / Math.max(2, size.width) / 2;
  const dy = span / Math.max(2, size.height) / 2;
  const bbox: Bbox = [Math.max(-180, west - dx), Math.max(-90, south - dy), Math.min(180, east + dx), Math.min(90, north + dy)];
  const file = await sampleLayer(source, groupId, { bbox, size }, scratch, execution);
  const samples = file ? await readSamples(file, size, scratch, execution) : null;
  const { width, height } = size;
  const grid = gridTransform({ bbox, size });
  const profile = stations.map(({ distanceM, position }) => {
    const column = Math.max(0, Math.min(width - 1, Math.floor((position[0] - grid[0]!) / grid[1]!)));
    const row = Math.max(0, Math.min(height - 1, Math.floor((position[1] - grid[3]!) / grid[5]!)));
    return { distanceM, longitude: position[0], latitude: position[1], elevation: samples ? elevationAt(samples, row * width + column, source.layer) : null };
  });
  const { layer } = source;
  return { kind: layer.kind, unit: layer.unit, heightReference: layer.heightReference, verticalDatum: layer.verticalDatum, bbox, grid: size, samples: profile };
}
