// Draft previews for elevation groups (Technical Specification §3 Stage 3,
// "VRT mode"): every block becomes its own COG with overviews, content-addressed
// by the source SHA-256 so unchanged blocks are never converted twice, and a
// priority-ordered VRT indexes them per kind. Terrain-RGB tiles are cut from
// the VRT on request. The VRT is a fast, unverified view; publishing still
// builds the verified mosaic COG.
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run, type RunOptions } from './process.js';
import { toolEnvironment } from './config.js';
import { terrainPng } from './elevation.js';
import type { Resampling } from './elevation-prep.js';

const OVERVIEW_RESAMPLING: Record<Resampling, string> = { near: 'NEAREST', bilinear: 'BILINEAR', cubic: 'CUBIC', cubicspline: 'CUBICSPLINE', lanczos: 'LANCZOS', average: 'AVERAGE', mode: 'MODE' };

let version: Promise<[number, number]> | undefined;
/** GDAL major.minor; gdalbuildvrt honours per-dataset masks from 3.12. */
export function gdalVersion() {
  version ??= run('gdalinfo', ['--version'], { capture: true, timeoutMs: 30000 }).then(text => {
    const match = /GDAL (\d+)\.(\d+)/.exec(text);
    return match ? [Number(match[1]), Number(match[2])] as [number, number] : [0, 0] as [number, number];
  });
  return version;
}

/** One block as a COG with internal overviews; written atomically next to its final name. */
export async function blockCog(source: string, target: string, resampling: Resampling, execution: RunOptions) {
  const temporary = `${target}.partial.tif`;
  await rm(temporary, { force: true });
  await run('gdal_translate', ['-q', '-of', 'COG', '-co', 'COMPRESS=DEFLATE', '-co', 'PREDICTOR=YES', '-co', 'BLOCKSIZE=512', '-co', 'OVERVIEWS=IGNORE_EXISTING',
    '-co', `RESAMPLING=${OVERVIEW_RESAMPLING[resampling]}`, '-co', 'BIGTIFF=IF_SAFER', source, temporary],
  { ...execution, env: { ...(execution.env ?? toolEnvironment()), GDAL_TIFF_INTERNAL_MASK: 'YES' } });
  await rename(temporary, target);
}

/** Builds a VRT whose sources are listed in priority order: later blocks win where they overlap. */
export async function buildVrt(blocks: string[], output: string, execution: RunOptions) {
  const list = `${output}.list.txt`;
  await writeFile(list, `${blocks.join('\n')}\n`);
  try { await run('gdalbuildvrt', ['-q', '-overwrite', '-input_file_list', list, output], execution); }
  finally { await rm(list, { force: true }); }
}

const WORLD = 20037508.342789244;
/** Web-mercator bounds of an XYZ tile and whether it touches WGS84 bounds. */
export function tileBounds(z: number, x: number, y: number) {
  const span = 2 * WORLD / 2 ** z;
  return [-WORLD + x * span, WORLD - (y + 1) * span, -WORLD + (x + 1) * span, WORLD - y * span] as const;
}
export function tileTouches(bounds: number[], z: number, x: number, y: number) {
  const n = 2 ** z, lon = (tx: number) => tx / n * 360 - 180;
  const lat = (ty: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI;
  return !(lon(x + 1) <= bounds[0]! || lon(x) >= bounds[2]! || lat(y) <= bounds[1]! || lat(y + 1) >= bounds[3]!);
}

/**
 * A 256 px Terrain-RGB tile from the VRT: heights resampled into the tile grid,
 * scale/offset and feet applied, empty pixels filled with `fill` metres.
 * Returns null when the tile holds no valid pixel.
 */
export async function vrtTerrainTile(vrt: string, z: number, x: number, y: number, physical: { scale: number; offset: number; factor: number; fill: number }, scratch: string, execution: RunOptions) {
  const [minX, minY, maxX, maxY] = tileBounds(z, x, y);
  const raw = join(scratch, 'tile.bin');
  await run('gdalwarp', ['-q', '-overwrite', '-of', 'ENVI', '-ot', 'Float64', '-t_srs', 'EPSG:3857', '-te', String(minX), String(minY), String(maxX), String(maxY), '-ts', '256', '256',
    '-r', 'bilinear', '-dstnodata', 'nan', '-novshiftgrid', '-wm', '64', vrt, raw], execution);
  const header = await readFile(join(scratch, 'tile.hdr'), 'utf8'), data = await readFile(raw);
  const little = /byte order\s*=\s*0\b/i.test(header);
  const heights = new Float64Array(256 * 256);
  let valid = 0;
  for (let i = 0; i < heights.length; i++) {
    const value = little ? data.readDoubleLE(i * 8) : data.readDoubleBE(i * 8);
    if (Number.isFinite(value)) { heights[i] = (value * physical.scale + physical.offset) * physical.factor; valid++; }
    else heights[i] = physical.fill;
  }
  return valid ? terrainPng(heights, 'mapbox') : null;
}
