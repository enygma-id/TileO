// Server-side data preparation for elevation group sources: the console
// equivalent of docs/PERSIAPAN_DATA_ELEVASI.md. Each operation writes a new
// GeoTIFF next to the stored source, verifies it, and only then replaces it.
//
// - Metadata fixes (assign CRS, NoData, pick a band) never touch pixel values;
//   the band checksum of the result must equal the source band.
// - Resampling to the grid of another file changes pixel values by design and
//   is recorded as such.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run, type RunOptions } from './process.js';
import { JobError } from './types.js';
import { describeCrs, httpError, projjsonOf, type GroupSourceInfo } from './elevation-group.js';

export type Resampling = 'near' | 'bilinear' | 'cubic' | 'cubicspline' | 'lanczos' | 'average' | 'mode';
export interface PrepRequest {
  /** EPSG code, optionally compound: EPSG:9470 or EPSG:9470+3855. */
  assignCrs?: string;
  /** New NoData value; 'nan' for floating point; 'none' removes it. */
  noData?: number | 'nan' | 'none';
  /** 1-based band to keep from a multi-band file. */
  band?: number;
  /** Warp onto the grid (CRS, pixel size, alignment, data type) of another READY file. */
  resample?: { referenceFileId: string; method: Resampling };
  /**
   * CRS normalisation with explicit consent:
   * - strip-vertical: keep the horizontal CRS, drop the vertical part (labels only; pixels unchanged);
   * - reproject: warp to another horizontal CRS (for example EPSG:3857), resampling pixels.
   */
  normalize?: { mode: 'strip-vertical' } | { mode: 'reproject'; targetCrs: string; method: Resampling };
}
export interface PrepRecord {
  at: string; operations: string[]; pixelsUnchanged: boolean;
  checksum?: { before: number; after: number }; reference?: string;
}

export const RESAMPLING: Resampling[] = ['bilinear', 'cubic', 'cubicspline', 'lanczos', 'average', 'mode', 'near'];
const CRS_CODE = /^EPSG:\d{4,6}(\+\d{4,6})?$/i;

/** Validates the request shape; the CRS is checked against PROJ separately. */
export function parsePrepRequest(body: unknown): PrepRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'INVALID_INPUT', 'Send a JSON object with assignCrs, noData, band or resample.');
  const value = body as Record<string, unknown>;
  const unknown = Object.keys(value).filter(key => !['assignCrs', 'noData', 'band', 'resample', 'normalize'].includes(key));
  if (unknown.length) throw httpError(400, 'INVALID_INPUT', `Unknown preparation fields: ${unknown.join(', ')}.`);
  const request: PrepRequest = {};
  if (value.assignCrs !== undefined) {
    if (typeof value.assignCrs !== 'string' || !CRS_CODE.test(value.assignCrs.trim())) throw httpError(400, 'INVALID_CRS', 'assignCrs must be an EPSG code such as EPSG:9470 or a compound code such as EPSG:9470+3855.');
    request.assignCrs = value.assignCrs.trim().toUpperCase();
  }
  if (value.noData !== undefined) {
    if (value.noData === 'nan' || value.noData === 'none') request.noData = value.noData;
    else if (typeof value.noData === 'number' && Number.isFinite(value.noData)) request.noData = value.noData;
    else throw httpError(400, 'INVALID_INPUT', 'noData must be a finite number, "nan" or "none".');
  }
  if (value.band !== undefined) {
    if (!Number.isInteger(value.band) || (value.band as number) < 1 || (value.band as number) > 1000) throw httpError(400, 'INVALID_INPUT', 'band must be a 1-based band number.');
    request.band = value.band as number;
  }
  if (value.resample !== undefined) {
    const resample = value.resample as Record<string, unknown> | null;
    if (!resample || typeof resample !== 'object' || typeof resample.referenceFileId !== 'string' || !RESAMPLING.includes(resample.method as Resampling)) throw httpError(400, 'INVALID_INPUT', `resample needs referenceFileId and method (${RESAMPLING.join(', ')}).`);
    request.resample = { referenceFileId: resample.referenceFileId, method: resample.method as Resampling };
  }
  if (value.normalize !== undefined) {
    const normalize = value.normalize as Record<string, unknown> | null;
    if (normalize?.mode === 'strip-vertical') request.normalize = { mode: 'strip-vertical' };
    else if (normalize?.mode === 'reproject') {
      if (typeof normalize.targetCrs !== 'string' || !CRS_CODE.test(normalize.targetCrs.trim()) || normalize.targetCrs.includes('+')) throw httpError(400, 'INVALID_CRS', 'normalize.targetCrs must be a horizontal EPSG code such as EPSG:3857 or EPSG:9488.');
      if (!RESAMPLING.includes(normalize.method as Resampling)) throw httpError(400, 'INVALID_INPUT', `normalize.method must be one of ${RESAMPLING.join(', ')}.`);
      request.normalize = { mode: 'reproject', targetCrs: normalize.targetCrs.trim().toUpperCase(), method: normalize.method as Resampling };
    } else throw httpError(400, 'INVALID_INPUT', 'normalize.mode must be strip-vertical or reproject.');
  }
  if ([request.resample, request.normalize?.mode === 'reproject'].filter(Boolean).length > 1) throw httpError(400, 'INVALID_INPUT', 'Choose either a reference grid or a target CRS, not both.');
  if (request.normalize?.mode === 'strip-vertical' && request.assignCrs) throw httpError(400, 'INVALID_INPUT', 'Assign a horizontal CRS directly instead of combining it with strip-vertical.');
  if (!request.assignCrs && request.noData === undefined && !request.band && !request.resample && !request.normalize) throw httpError(400, 'INVALID_INPUT', 'Choose at least one preparation step.');
  return request;
}

/** Resolves an EPSG code with PROJ so that a typo is rejected before any file is written. */
export async function resolveCrs(code: string, execution: RunOptions) {
  try { return (await run('gdalsrsinfo', ['-o', 'wkt2', code], { ...execution, capture: true, timeoutMs: 30000 })).trim(); }
  catch { throw httpError(400, 'INVALID_CRS', `PROJ does not know ${code}. Check the EPSG code.`); }
}

const isFloat = (type: string | null | undefined) => /^(Float|CFloat)/.test(type ?? '');
const creation = (type: string | null | undefined) => ['-co', 'COMPRESS=DEFLATE', '-co', `PREDICTOR=${isFloat(type) ? 3 : /Int/.test(type ?? '') ? 2 : 1}`, '-co', 'TILED=YES', '-co', 'BIGTIFF=IF_SAFER'];
const noDataArg = (value: number | 'nan' | 'none') => value === 'none' ? 'none' : value === 'nan' ? 'nan' : String(value);

async function info(path: string, execution: RunOptions, checksum = false) {
  return JSON.parse(await run('gdalinfo', ['-json', '-nomd', '-norat', '-noct', ...(checksum ? ['-checksum'] : []), path], { ...execution, capture: true }));
}

/**
 * Writes the prepared GeoTIFF to `output` and describes what changed.
 * `reference` is the inspection of the file whose grid a resample targets.
 */
export async function prepareSource(source: string, output: string, scratch: string, request0: PrepRequest, reference: (GroupSourceInfo & { filename: string }) | null, execution: RunOptions): Promise<PrepRecord> {
  let request = request0;
  const before = await info(source, execution);
  const band = request.band ?? 1;
  const sourceBand = before.bands?.[band - 1];
  if (!sourceBand) throw httpError(400, 'INVALID_INPUT', `The file has ${before.bands?.length ?? 0} band(s); band ${band} does not exist.`);
  const type = sourceBand.type as string;
  if (request.noData === 'nan' && !isFloat(type)) throw httpError(400, 'INVALID_INPUT', `NaN NoData needs a floating-point band; this band is ${type}.`);
  const operations: string[] = [];
  if (request.normalize?.mode === 'strip-vertical') {
    // Keep only the horizontal component. With an EPSG code it is used directly,
    // otherwise its PROJJSON definition is written out and assigned.
    const projjson = before.coordinateSystem?.wkt ? projjsonOf(before) : null;
    if (projjson?.type !== 'CompoundCRS' || !projjson.components?.[0]) throw httpError(400, 'NOTHING_TO_STRIP', 'This file has no vertical CRS to remove.');
    const horizontal = projjson.components[0], id = horizontal.id;
    let code = id?.authority && id.code ? `${id.authority}:${id.code}` : null;
    if (!code) { code = join(scratch, 'horizontal.json'); await writeFile(code, JSON.stringify(horizontal)); }
    operations.push(`removed the vertical CRS ${projjson.components[1]?.name ?? ''} (kept ${horizontal.name}; heights unchanged)`.replace('  ', ' '));
    request = { ...request, assignCrs: code };
  }
  const srs = request.assignCrs ? (request.assignCrs.startsWith('EPSG:') ? await resolveCrs(request.assignCrs, execution) : request.assignCrs) : null;
  if (request.band || (before.bands?.length ?? 0) > 1) operations.push(`kept band ${band} of ${before.bands.length}`);
  if (request.assignCrs && request.normalize?.mode !== 'strip-vertical') operations.push(`${before.coordinateSystem?.wkt ? 'replaced the CRS label with' : 'assigned CRS'} ${request.assignCrs}`);
  if (request.noData !== undefined) operations.push(request.noData === 'none' ? 'removed NoData' : `set NoData to ${request.noData}`);

  if (request.normalize?.mode === 'reproject') {
    // Reprojection to a chosen horizontal CRS; GDAL picks the output grid. The
    // vertical part is dropped (no height shift): declare it again in the group.
    if (!before.coordinateSystem?.wkt) throw httpError(400, 'MISSING_CRS', 'Assign the source CRS before reprojecting.');
    const { targetCrs, method } = request.normalize;
    await resolveCrs(targetCrs, execution);
    const dstNoData = sourceBand.noDataValue !== undefined && sourceBand.noDataValue !== null ? String(sourceBand.noDataValue) : isFloat(type) ? 'nan' : null;
    await run('gdalwarp', ['-q', '-overwrite', '-srcband', String(band), '-t_srs', targetCrs, '-novshiftgrid', '-r', method, '-ot', type,
      ...(dstNoData ? ['-dstnodata', dstNoData] : []), '-wm', '256', '-multi', ...creation(type), source, output], execution);
    operations.push(`reprojected to ${targetCrs} (${method})`);
    return { at: new Date().toISOString(), operations, pixelsUnchanged: false };
  }
  if (!request.resample) {
    await run('gdal_translate', ['-q', '-b', String(band), ...(srs ? ['-a_srs', request.assignCrs!] : []), ...(request.noData !== undefined ? ['-a_nodata', noDataArg(request.noData)] : []), ...creation(type), source, output], execution);
    // The band checksum covers raw sample values; labels and NoData are not part of it.
    const sums = await Promise.all([info(source, execution, true), info(output, execution, true)]);
    const a = sums[0].bands?.[band - 1]?.checksum, b = sums[1].bands?.[0]?.checksum;
    if (typeof a !== 'number' || a !== b) throw new JobError('PREP_VERIFY_FAILED', `Pixel checksum changed (${a} → ${b}); the prepared file was discarded.`);
    return { at: new Date().toISOString(), operations, pixelsUnchanged: true, checksum: { before: a, after: b } };
  }

  // Resample onto the reference grid. A first VRT pass gives the footprint in
  // the reference CRS; its extent is then snapped outwards to whole reference
  // pixels so the result aligns exactly with the reference tile.
  if (!reference) throw httpError(400, 'INVALID_INPUT', 'The reference file is not ready.');
  if (!before.coordinateSystem?.wkt && !srs) throw httpError(400, 'MISSING_CRS', 'Assign the source CRS before resampling; GDAL cannot reproject a file without one.');
  const targetSrs = join(scratch, 'reference.wkt');
  await writeFile(targetSrs, reference.crsWkt);
  const [px, py] = reference.pixelSize, rx = reference.geoTransform[0]!, ry = reference.geoTransform[3]!;
  const footprint = join(scratch, 'footprint.vrt');
  // Resampling moves pixels horizontally only. A different vertical datum needs
  // an explicit height conversion, so it is refused instead of relabelled.
  let sourceVertical: string | null = null;
  if (srs) { try { sourceVertical = describeCrs(JSON.parse(await run('gdalsrsinfo', ['-o', 'projjson', request.assignCrs!], { ...execution, capture: true }))).verticalCrs?.name ?? null; } catch { sourceVertical = null; } }
  else if (before.coordinateSystem?.wkt) { try { sourceVertical = describeCrs(projjsonOf(before)).verticalCrs?.name ?? null; } catch { sourceVertical = null; } }
  if (sourceVertical && reference.verticalCrs && sourceVertical !== reference.verticalCrs.name) throw httpError(400, 'VERTICAL_DATUM_MISMATCH', `${sourceVertical} heights cannot be resampled onto ${reference.filename} (${reference.verticalCrs.name}) without a height conversion. Convert them first; see docs/PERSIAPAN_DATA_ELEVASI.md §5.8.`);
  const common = ['-srcband', String(band), ...(srs ? ['-s_srs', request.assignCrs!] : []), '-t_srs', targetSrs, '-novshiftgrid'];
  await run('gdalwarp', ['-q', '-overwrite', '-of', 'VRT', ...common, '-tr', String(px), String(py), source, footprint], execution);
  const grid = await info(footprint, execution);
  const g = grid.geoTransform as number[], [w, h] = grid.size as [number, number];
  // Columns grow east from rx and rows grow south from ry; round outwards, with
  // a small tolerance so an edge already on the grid does not gain a pixel.
  const minX = rx + Math.floor((g[0]! - rx) / px + 1e-7) * px, maxX = rx + Math.ceil((g[0]! + g[1]! * w - rx) / px - 1e-7) * px;
  const maxY = ry - Math.floor((ry - g[3]!) / py + 1e-7) * py, minY = ry - Math.ceil((ry - (g[3]! + g[5]! * h)) / py - 1e-7) * py;
  const dstNoData = reference.noData !== null ? String(reference.noData) : isFloat(reference.dataType) ? 'nan' : null;
  const sourceNoData = request.noData !== undefined ? noDataArg(request.noData) : null;
  await run('gdalwarp', ['-q', '-overwrite', ...common, ...(sourceNoData && sourceNoData !== 'none' ? ['-srcnodata', sourceNoData] : []),
    '-te', ...[minX, minY, maxX, maxY].map(value => value.toPrecision(17)), '-tr', String(px), String(py), '-r', request.resample.method,
    '-ot', reference.dataType, ...(dstNoData ? ['-dstnodata', dstNoData] : []), '-wm', '256', '-multi', ...creation(reference.dataType), source, output], execution);
  operations.push(`resampled (${request.resample.method}) onto the grid of ${reference.filename}: ${reference.horizontalCrs.name}, ${px} × ${py}`);
  return { at: new Date().toISOString(), operations, pixelsUnchanged: false, reference: reference.filename };
}
