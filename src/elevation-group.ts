// Elevation groups: several GeoTIFFs per area, one lossless COG mosaic per
// elevation kind (DEM, DSM, DTM), and WGS84 BBOX subsets of those mosaics.
//
// Design notes
// - Within one kind every source must share the horizontal CRS, the pixel size
//   and a pixel-aligned origin, so the mosaic is a pure copy of samples onto a
//   common grid (no resampling). Different kinds in one group are independent.
// - Composition uses one multi-source gdalwarp run on that exact grid with
//   nearest sampling and an exact transformer. Sources are ordered by priority:
//   the last valid pixel wins, NoData and masked pixels fall through to lower
//   priority sources, and holes stay invalid. The warp alpha band becomes the
//   internal mask of the published COG.
// - gdalwarp drops scale/offset/unit, so the published dataset is written from
//   a server-generated VRT that points only at server-owned, verified files.
// - Publication is verified against the sources with exact pixel windows
//   (seams, corners and centres of each source, or the whole mosaic when it
//   is small) before a group is marked ready.
import { createHash } from 'node:crypto';
import { open, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { config, toolEnvironment } from './config.js';
import { run, type RunOptions } from './process.js';
import { checkDisk } from './resources.js';
import { JobError } from './types.js';
import { gdalVersion } from './elevation-vrt.js';

export const ELEVATION_KINDS = ['dem', 'dsm', 'dtm'] as const;
export type ElevationKind = typeof ELEVATION_KINDS[number];
export type ElevationUnit = 'm' | 'ft';
export type HeightReference = 'ellipsoid' | 'orthometric';
export type MaskKind = 'all-valid' | 'nodata' | 'per-dataset' | 'alpha' | 'nodata+mask';

/** A JobError that carries its HTTP status for the API error handler. */
export function httpError(statusCode: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new JobError(code, message), { statusCode }, extra);
}

export interface GroupSourceInfo {
  driver: 'GTiff'; cog: boolean; width: number; height: number;
  geoTransform: number[]; pixelSize: [number, number];
  crsWkt: string; horizontalCrs: { key: string; name: string; id: string | null };
  verticalCrs: { name: string; datum: string | null; unit: string | null } | null;
  dataType: string; noData: number | 'nan' | null; scale: number; offset: number; bandUnit: string;
  mask: MaskKind; bounds: [number, number, number, number];
  metadataUnit?: ElevationUnit; metadataHeightReference?: HeightReference; metadataVerticalDatum?: string;
  bandUnitUnsupported?: boolean;
  warnings: string[];
}

export interface KindDeclaration { unit?: ElevationUnit; heightReference?: HeightReference; verticalDatum?: string }
export interface GroupManifest { layers: Partial<Record<ElevationKind, KindDeclaration & { fileIds: string[] }>> }
export interface PlanIssue { code: string; message: string; kind?: ElevationKind; fileIds?: string[] }
export interface PlanSource { fileId: string; filename: string; sha256: string; size: number; info: GroupSourceInfo }

export interface KindPlan {
  kind: ElevationKind; fileIds: string[]; sourceCount: number;
  crsWkt: string; horizontalCrs: GroupSourceInfo['horizontalCrs']; verticalCrs: GroupSourceInfo['verticalCrs'];
  pixelSize: [number, number]; width: number; height: number;
  /** Mosaic extent in the source CRS: minX, minY, maxX, maxY. */
  nativeBounds: [number, number, number, number];
  /** Union of the source WGS84 envelopes: west, south, east, north. */
  bounds: [number, number, number, number];
  /** Source footprints in mosaic pixel space (column, row, width, height), in priority order. */
  placements: { fileId: string; column: number; row: number; width: number; height: number }[];
  dataType: string; scale: number; offset: number; bandUnit: string;
  /** Shared source NoData value kept in the output, or null for a mask-only output. */
  noData: number | 'nan' | null;
  unit: ElevationUnit; heightReference: HeightReference; verticalDatum: string | null;
  coverageRatio: number; overlaps: [string, string][]; estimatedBytes: number;
}

const bytesPerSample: Record<string, number> = { Byte: 1, Int8: 1, Int16: 2, UInt16: 2, Int32: 4, UInt32: 4, Float32: 4, Int64: 8, UInt64: 8, Float64: 8 };
export const numericTypes = new Set(Object.keys(bytesPerSample));

export function normalizeUnit(text: unknown): ElevationUnit | 'other' | undefined {
  const value = String(text ?? '').trim();
  if (!value) return undefined;
  if (/^(m|metre|meter|metres|meters)$/i.test(value)) return 'm';
  if (/^(ft|foot|feet|international foot|international feet|foot \(international\))$/i.test(value)) return 'ft';
  return 'other';
}
const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const noDataKey = (value: GroupSourceInfo['noData']) => value === null ? 'none' : String(value);

function parseNoData(value: unknown): GroupSourceInfo['noData'] {
  if (value === undefined || value === null) return null;
  const number = Number(value);
  if (Number.isNaN(number)) return 'nan';
  return Number.isFinite(number) ? number : null;
}

// PROJJSON keeps axis units either as a string or as an object with a name.
function axisUnit(cs: any): string | null {
  const unit = cs?.axis?.[0]?.unit;
  if (!unit) return null;
  return typeof unit === 'string' ? unit : typeof unit.name === 'string' ? unit.name : null;
}
function crsIdentifier(projjson: any): string | null {
  const id = projjson?.id;
  return id && typeof id.authority === 'string' && id.code !== undefined ? `${id.authority}:${id.code}` : null;
}
// Canonical JSON (sorted keys) without identifiers, so equivalent definitions
// written with and without an EPSG code still compare equal on their content.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter(key => key !== 'id' && key !== '$schema').sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// The same horizontal CRS reads back from GDAL in different shapes: a CRS
// assigned as EPSG:4326+3855 carries the WGS 84 datum *ensemble* and no code,
// while the GeoTIFF keys written into a COG read back as EPSG:4326 with a plain
// datum. Comparing that raw PROJJSON (or only one side's EPSG code) rejects
// identical CRSs, so identity is a fingerprint of what defines the coordinates:
// datum name, ellipsoid, prime meridian, axes and projection parameters.
function unitName(unit: any): string {
  return String(typeof unit === 'string' ? unit : unit?.name ?? '').toLowerCase().replace(/^metre$/, 'meter');
}
function roundNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toPrecision(12)) : null;
}
function datumFingerprint(crs: any) {
  const datum = crs?.datum ?? crs?.datum_ensemble ?? {};
  const ellipsoid = datum.ellipsoid ?? {};
  const a = roundNumber(ellipsoid.semi_major_axis?.value ?? ellipsoid.semi_major_axis ?? ellipsoid.radius);
  const b = ellipsoid.semi_minor_axis?.value ?? ellipsoid.semi_minor_axis;
  const rf = ellipsoid.inverse_flattening !== undefined ? roundNumber(ellipsoid.inverse_flattening)
    : a !== null && b !== undefined && Number(b) !== a ? roundNumber(a / (a - Number(b))) : 0;
  const pm = crs?.prime_meridian ?? datum.prime_meridian;
  return {
    name: String(datum.name ?? '').replace(/\s+ensemble$/i, '').toLowerCase(), a, rf,
    pm: roundNumber(pm?.longitude?.value ?? pm?.longitude ?? 0),
  };
}
function axesFingerprint(cs: any, dimensions?: number) {
  const axes: any[] = Array.isArray(cs?.axis) ? cs.axis : [];
  return { subtype: String(cs?.subtype ?? ''), axes: axes.slice(0, dimensions ?? axes.length).map(axis => [String(axis?.direction ?? ''), unitName(axis?.unit)]) };
}
function crsFingerprint(crs: any): unknown {
  if (crs?.type === 'ProjectedCRS') {
    const conversion = crs.conversion ?? {};
    return {
      type: 'projected', base: crsFingerprint({ ...crs.base_crs, type: 'GeographicCRS' }), cs: axesFingerprint(crs.coordinate_system),
      method: conversion.method?.id?.code ?? String(conversion.method?.name ?? '').toLowerCase(),
      parameters: (Array.isArray(conversion.parameters) ? conversion.parameters : [])
        .map((parameter: any) => [parameter?.id?.code ?? String(parameter?.name ?? '').toLowerCase(), roundNumber(parameter?.value), unitName(parameter?.unit)])
        .sort((x: any[], y: any[]) => String(x[0]).localeCompare(String(y[0]))),
    };
  }
  const geographic = crs?.type === 'GeographicCRS' || crs?.type === 'GeodeticCRS';
  return { type: geographic ? 'geographic' : String(crs?.type ?? ''), datum: datumFingerprint(crs), cs: axesFingerprint(crs?.coordinate_system, geographic && crs?.coordinate_system?.subtype === 'ellipsoidal' ? 2 : undefined) };
}

/** GDAL ≥3.x reports PROJJSON in the STAC block; older builds under coordinateSystem. */
export const projjsonOf = (info: any) => info?.coordinateSystem?.projjson ?? info?.stac?.['proj:projjson'];

/** Splits a GDAL PROJJSON CRS into horizontal identity and optional vertical part. */
export function describeCrs(projjson: any): Pick<GroupSourceInfo, 'horizontalCrs' | 'verticalCrs'> & { ellipsoidal: boolean } {
  if (!projjson || typeof projjson !== 'object') throw new JobError('MISSING_CRS', 'The GeoTIFF has no readable CRS definition.');
  const compound = projjson.type === 'CompoundCRS' && Array.isArray(projjson.components);
  const horizontal = compound ? projjson.components[0] : projjson;
  const vertical = compound ? projjson.components.find((component: any) => component?.type === 'VerticalCRS') : null;
  const id = crsIdentifier(horizontal);
  // A 3D geographic CRS carries ellipsoidal heights; compare its 2D identity.
  const ellipsoidal = !compound && horizontal?.type === 'GeographicCRS' && horizontal?.coordinate_system?.axis?.length === 3;
  const key = horizontal?.coordinate_system ? `fp:${createHash('sha256').update(canonical(crsFingerprint(horizontal))).digest('hex')}`
    : id ?? `sha256:${createHash('sha256').update(canonical(horizontal)).digest('hex')}`;
  return {
    horizontalCrs: { key, name: String(horizontal?.name ?? 'Unnamed CRS'), id },
    verticalCrs: vertical ? { name: String(vertical.name ?? 'Unnamed vertical CRS'), datum: vertical.datum?.name ? String(vertical.datum.name) : vertical.datum_ensemble?.name ? String(vertical.datum_ensemble.name) : null, unit: axisUnit(vertical.coordinate_system) } : null,
    ellipsoidal,
  };
}

async function readMagic(path: string) {
  const handle = await open(path, 'r');
  try { const buffer = Buffer.alloc(4); const { bytesRead } = await handle.read(buffer, 0, 4, 0); return buffer.subarray(0, bytesRead); }
  finally { await handle.close(); }
}
export function isTiffSignature(bytes: Buffer) {
  const tiff = [[0x49, 0x49, 0x2a, 0x00], [0x4d, 0x4d, 0x00, 0x2a], [0x49, 0x49, 0x2b, 0x00], [0x4d, 0x4d, 0x00, 0x2b]];
  return bytes.length === 4 && tiff.some(signature => signature.every((byte, i) => bytes[i] === byte));
}

/** Interprets `gdalinfo -json` output for a group source; throws JobError with a reason. */
export function interpretSource(info: any): GroupSourceInfo {
  if (info?.driverShortName !== 'GTiff') throw new JobError('UNSUPPORTED_DRIVER', `GDAL opened this file as ${info?.driverShortName ?? 'an unknown format'}; elevation groups accept GeoTIFF/COG only.`);
  const files = Array.isArray(info.files) ? info.files : [];
  if (files.length > 1) throw new JobError('NOT_SELF_CONTAINED', 'The GeoTIFF depends on sidecar files. Upload a self-contained GeoTIFF with internal overviews and masks.');
  if (!Array.isArray(info.size) || info.size.length !== 2 || !Array.isArray(info.bands)) throw new JobError('UNSUPPORTED_ELEVATION', 'GDAL did not report raster dimensions.');
  if (info.bands.length !== 1) throw new JobError('BAND_COUNT', `Elevation sources must contain exactly one band (found ${info.bands.length}).`);
  const band = info.bands[0];
  if (!numericTypes.has(band.type) || band.colorTable) throw new JobError('UNSUPPORTED_ELEVATION', `Band 1 must hold numeric elevation samples without a palette (found ${band.type}${band.colorTable ? ' with a palette' : ''}).`);
  const gt = info.geoTransform as number[] | undefined;
  if (!Array.isArray(gt) || gt.length !== 6 || !gt.every(Number.isFinite)) throw new JobError('MISSING_GEOREFERENCE', 'The GeoTIFF has no affine georeference.');
  if (gt[2] !== 0 || gt[4] !== 0 || !(gt[1]! > 0) || !(gt[5]! < 0)) throw new JobError('NOT_NORTH_UP', 'The GeoTIFF grid must be north-up without rotation (positive pixel width, negative pixel height). Warp it to a north-up grid first.');
  const crsWkt = info.coordinateSystem?.wkt as string | undefined;
  if (!crsWkt) throw new JobError('MISSING_CRS', 'The GeoTIFF has no embedded CRS. Assign the correct CRS before uploading.');
  const { horizontalCrs, verticalCrs, ellipsoidal } = describeCrs(projjsonOf(info));
  const scale = band.scale ?? 1, offset = band.offset ?? 0;
  if (![scale, offset].every(Number.isFinite)) throw new JobError('INVALID_ELEVATION', 'Band scale and offset must be finite numbers.');
  const flags: string[] = band.mask?.flags ?? [];
  const noData = parseNoData(band.noDataValue);
  const mask: MaskKind = flags.includes('PER_DATASET') ? (noData !== null ? 'nodata+mask' : 'per-dataset') : flags.includes('ALPHA') ? 'alpha' : flags.includes('NODATA') || noData !== null ? 'nodata' : 'all-valid';
  const coordinates = info.wgs84Extent?.coordinates?.[0] as number[][] | undefined;
  if (!coordinates?.length) throw new JobError('MISSING_EXTENT', 'Could not determine the WGS84 coverage of this GeoTIFF from its CRS.');
  const lons = coordinates.map(c => c[0]!), lats = coordinates.map(c => c[1]!);
  const bounds: [number, number, number, number] = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  if (!bounds.every(Number.isFinite)) throw new JobError('MISSING_EXTENT', 'The WGS84 coverage is not finite.');
  const warnings: string[] = [];
  if (mask === 'nodata+mask') warnings.push('The file has both NoData and an internal mask; GDAL composites it using NoData.');
  if (bounds[2] - bounds[0] > 180) warnings.push('Coverage spans more than 180° of longitude; BBOX subsets cannot cross the antimeridian.');
  const bandUnit = String(band.unit ?? '');
  const heightAxis = ellipsoidal ? projjsonOf(info).coordinate_system.axis[2] : undefined;
  const fromBand = normalizeUnit(bandUnit), fromVertical = normalizeUnit(verticalCrs?.unit ?? (heightAxis ? axisUnit({ axis: [heightAxis] }) : null));
  const metadataUnit = fromBand === 'm' || fromBand === 'ft' ? fromBand : fromBand === undefined && (fromVertical === 'm' || fromVertical === 'ft') ? fromVertical : undefined;
  if (fromBand === 'other') warnings.push(`Band unit "${bandUnit}" is not meters or feet.`);
  const metadataHeightReference: HeightReference | undefined = verticalCrs ? 'orthometric' : ellipsoidal ? 'ellipsoid' : undefined;
  const metadataVerticalDatum = verticalCrs?.datum ?? undefined;
  return {
    driver: 'GTiff', cog: info.metadata?.IMAGE_STRUCTURE?.LAYOUT === 'COG', width: info.size[0], height: info.size[1],
    geoTransform: gt, pixelSize: [gt[1]!, -gt[5]!], crsWkt, horizontalCrs, verticalCrs,
    dataType: band.type, noData, scale, offset, bandUnit, mask, bounds,
    ...(metadataUnit ? { metadataUnit } : {}), ...(metadataHeightReference ? { metadataHeightReference } : {}), ...(metadataVerticalDatum ? { metadataVerticalDatum } : {}),
    ...(fromBand === 'other' ? { bandUnitUnsupported: true } : {}),
    warnings,
  };
}

/** Validates the file content (TIFF signature, GDAL driver) and reads elevation metadata. */
export async function inspectGroupSource(path: string, execution: RunOptions): Promise<GroupSourceInfo> {
  if (!isTiffSignature(await readMagic(path))) throw new JobError('NOT_GEOTIFF', 'The file content is not a TIFF (signature check failed).');
  let info: any;
  try { info = JSON.parse(await run('gdalinfo', ['-json', '-nomd', '-norat', '-noct', path], { ...execution, capture: true })); }
  catch (error) {
    if (error instanceof JobError && error.code === 'TOOL_FAILED') throw new JobError('UNREADABLE_GEOTIFF', 'GDAL could not read this GeoTIFF.');
    throw error;
  }
  // -nomd hides IMAGE_STRUCTURE; read the COG layout flag in a second light call.
  try {
    const structure = JSON.parse(await run('gdalinfo', ['-json', '-mdd', 'IMAGE_STRUCTURE', '-norat', '-noct', path], { ...execution, capture: true }));
    info.metadata = { IMAGE_STRUCTURE: structure.metadata?.IMAGE_STRUCTURE ?? {} };
  } catch { /* the layout flag is informational only */ }
  try {
    const result = interpretSource(info);
    const suspect = diagnoseSource(info).suspectCrs;
    if (suspect) result.warnings.push(suspect);
    return result;
  } catch (error) {
    // Rejections a user can repair in the console (no CRS, a CRS that cannot
    // place the grid, several bands) carry a diagnosis so the file is held.
    if (error instanceof JobError) Object.assign(error, { diagnosis: diagnoseSource(info), holdable: HOLDABLE_CODES.has(error.code) && numericBands(info) });
    throw error;
  }
}

/** Rejections the console can repair on the server without the user re-uploading. */
export const HOLDABLE_CODES = new Set(['MISSING_CRS', 'MISSING_EXTENT', 'BAND_COUNT']);
const numericBands = (info: any) => Array.isArray(info?.bands) && info.bands.length > 0 && info.bands.every((band: any) => /^(Int|UInt|Float|Byte)/.test(String(band?.type)) && !band?.colorTable);

export interface SourceDiagnosis {
  driver: string | null; width: number | null; height: number | null; bands: number; dataType: string | null;
  origin: [number, number] | null; pixelSize: [number, number] | null;
  crs: { name: string; id: string | null; vertical: string | null; axisUnit: string | null } | null;
  /** What the georeference numbers look like, independent of any CRS label. */
  coordinates: 'degrees' | 'meters' | 'unknown';
  noData: string | null; bandUnit: string | null;
  /** Set when the CRS label contradicts the coordinates (for example UTM with degree values). */
  suspectCrs: string | null;
}

/** A read-only summary of a GeoTIFF for the data-preparation tools, also for files that fail inspection. */
export function diagnoseSource(info: any): SourceDiagnosis {
  const gt = Array.isArray(info?.geoTransform) && info.geoTransform.length === 6 ? info.geoTransform as number[] : null;
  const band = info?.bands?.[0];
  const coordinates: SourceDiagnosis['coordinates'] = !gt ? 'unknown'
    : Math.abs(gt[0]!) <= 360 && Math.abs(gt[3]!) <= 90 && Math.abs(gt[1]!) < 0.1 ? 'degrees'
    : Math.abs(gt[0]!) > 1000 || Math.abs(gt[1]!) >= 0.1 ? 'meters' : 'unknown';
  let crs: SourceDiagnosis['crs'] = null;
  if (info?.coordinateSystem?.wkt) {
    try {
      const projjson = projjsonOf(info), described = describeCrs(projjson);
      const horizontal = projjson?.type === 'CompoundCRS' ? projjson.components?.[0] : projjson;
      const unit = horizontal?.coordinate_system?.axis?.[0]?.unit;
      crs = { name: described.horizontalCrs.name, id: described.horizontalCrs.id ?? crsIdentifier(projjson), vertical: described.verticalCrs?.name ?? null, axisUnit: typeof unit === 'string' ? unit : unit?.name ?? null };
    } catch { crs = { name: 'Unreadable CRS', id: null, vertical: null, axisUnit: null }; }
  }
  const degreeAxes = /degree/i.test(crs?.axisUnit ?? ''), meterAxes = /met(er|re)|foot|feet/i.test(crs?.axisUnit ?? '');
  const suspectCrs = crs && coordinates === 'meters' && degreeAxes ? `The CRS ${crs.name} uses degrees but the coordinates look like meters; the CRS label is probably wrong.`
    : crs && coordinates === 'degrees' && meterAxes ? `The CRS ${crs.name} uses meters but the coordinates look like degrees (origin ${gt![0]}, ${gt![3]}); the CRS label is probably wrong.` : null;
  const noData = band?.noDataValue;
  return {
    driver: info?.driverShortName ?? null, width: info?.size?.[0] ?? null, height: info?.size?.[1] ?? null,
    bands: Array.isArray(info?.bands) ? info.bands.length : 0, dataType: band?.type ?? null,
    origin: gt ? [gt[0]!, gt[3]!] : null, pixelSize: gt ? [gt[1]!, Math.abs(gt[5]!)] : null, crs, coordinates,
    noData: noData === undefined || noData === null ? null : String(noData), bandUnit: band?.unit ?? null, suspectCrs,
  };
}

const near = (a: number, b: number, tolerance = 1e-9) => Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));

/** Parses and normalizes a publish manifest. File membership is validated by planGroup. */
export function parseManifest(input: unknown): GroupManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'INVALID_MANIFEST', 'The manifest must be a JSON object with a layers map.');
  const layersInput = (input as Record<string, unknown>).layers;
  for (const key of Object.keys(input)) if (key !== 'layers') throw httpError(400, 'INVALID_MANIFEST', `Unknown manifest field: ${key}.`);
  if (!layersInput || typeof layersInput !== 'object' || Array.isArray(layersInput)) throw httpError(400, 'INVALID_MANIFEST', 'manifest.layers must map dem/dsm/dtm to their files.');
  const layers: GroupManifest['layers'] = {};
  for (const [kind, raw] of Object.entries(layersInput)) {
    if (!(ELEVATION_KINDS as readonly string[]).includes(kind)) throw httpError(400, 'INVALID_MANIFEST', `Unknown elevation kind: ${kind}. Use dem, dsm, or dtm.`);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw httpError(400, 'INVALID_MANIFEST', `manifest.layers.${kind} must be an object.`);
    const value = raw as Record<string, unknown>;
    for (const key of Object.keys(value)) if (!['fileIds', 'unit', 'heightReference', 'verticalDatum'].includes(key)) throw httpError(400, 'INVALID_MANIFEST', `Unknown field manifest.layers.${kind}.${key}.`);
    if (!Array.isArray(value.fileIds) || !value.fileIds.length || value.fileIds.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) throw httpError(400, 'INVALID_MANIFEST', `manifest.layers.${kind}.fileIds must list at least one uploaded fileId in priority order (last wins).`);
    if (new Set(value.fileIds).size !== value.fileIds.length) throw httpError(400, 'INVALID_MANIFEST', `manifest.layers.${kind}.fileIds lists a file twice.`);
    const layer: KindDeclaration & { fileIds: string[] } = { fileIds: value.fileIds as string[] };
    if (value.unit !== undefined && value.unit !== null) { if (value.unit !== 'm' && value.unit !== 'ft') throw httpError(400, 'INVALID_MANIFEST', `manifest.layers.${kind}.unit must be m or ft.`); layer.unit = value.unit; }
    if (value.heightReference !== undefined && value.heightReference !== null) { if (value.heightReference !== 'ellipsoid' && value.heightReference !== 'orthometric') throw httpError(400, 'INVALID_MANIFEST', `manifest.layers.${kind}.heightReference must be ellipsoid or orthometric.`); layer.heightReference = value.heightReference; }
    if (value.verticalDatum !== undefined && value.verticalDatum !== null && value.verticalDatum !== '') {
      if (typeof value.verticalDatum !== 'string' || value.verticalDatum.length > 120 || /[\x00-\x1f]/.test(value.verticalDatum)) throw httpError(400, 'INVALID_MANIFEST', `manifest.layers.${kind}.verticalDatum must be a short datum name, for example "EGM2008 geoid".`);
      layer.verticalDatum = value.verticalDatum.trim();
    }
    layers[kind as ElevationKind] = layer;
  }
  if (!Object.keys(layers).length) throw httpError(400, 'INVALID_MANIFEST', 'The manifest must contain at least one elevation kind.');
  return { layers };
}

/** Stable hash of the frozen manifest and the exact uploaded bytes it references. */
export function manifestHash(manifest: GroupManifest, sources: Map<string, PlanSource>) {
  const canonicalManifest = ELEVATION_KINDS.filter(kind => manifest.layers[kind]).map(kind => {
    const layer = manifest.layers[kind]!;
    return { kind, unit: layer.unit ?? null, heightReference: layer.heightReference ?? null, verticalDatum: layer.verticalDatum ?? null, files: layer.fileIds.map(id => [id, sources.get(id)?.sha256 ?? null]) };
  });
  return createHash('sha256').update(JSON.stringify(canonicalManifest)).digest('hex');
}

function planKind(kind: ElevationKind, layer: KindDeclaration & { fileIds: string[] }, sources: PlanSource[], issues: PlanIssue[]): KindPlan | undefined {
  const before = issues.length;
  const issue = (code: string, message: string, fileIds?: string[]) => issues.push({ code, message, kind, ...(fileIds ? { fileIds } : {}) });
  const first = sources[0]!.info;
  const label = (source: PlanSource) => `${source.filename}`;
  for (const source of sources.slice(1)) {
    const info = source.info;
    if (info.horizontalCrs.key !== first.horizontalCrs.key) issue('CRS_MISMATCH', `${label(source)} uses ${info.horizontalCrs.name}; ${kind.toUpperCase()} sources must share ${first.horizontalCrs.name}.`, [source.fileId]);
    if (!near(info.pixelSize[0], first.pixelSize[0]) || !near(info.pixelSize[1], first.pixelSize[1])) issue('RESOLUTION_MISMATCH', `${label(source)} has pixel size ${info.pixelSize.join(' × ')}; expected ${first.pixelSize.join(' × ')}.`, [source.fileId]);
    else {
      const column = (info.geoTransform[0]! - first.geoTransform[0]!) / first.pixelSize[0], row = (first.geoTransform[3]! - info.geoTransform[3]!) / first.pixelSize[1];
      if (Math.abs(column - Math.round(column)) > 1e-6 || Math.abs(row - Math.round(row)) > 1e-6) issue('GRID_MISALIGNED', `${label(source)} is offset by a fraction of a pixel (${(column % 1).toFixed(4)}, ${(row % 1).toFixed(4)}). Snap it to the grid of ${sources[0]!.filename}.`, [source.fileId]);
    }
    if (info.dataType !== first.dataType) issue('DATA_TYPE_MISMATCH', `${label(source)} stores ${info.dataType}; expected ${first.dataType}.`, [source.fileId]);
    if (info.scale !== first.scale || info.offset !== first.offset) issue('SCALE_OFFSET_MISMATCH', `${label(source)} uses scale ${info.scale} / offset ${info.offset}; expected ${first.scale} / ${first.offset}.`, [source.fileId]);
    if (normalizeUnit(info.bandUnit) !== normalizeUnit(first.bandUnit)) issue('UNIT_CONFLICT', `${label(source)} declares band unit "${info.bandUnit || 'none'}"; ${sources[0]!.filename} declares "${first.bandUnit || 'none'}".`, [source.fileId, sources[0]!.fileId]);
  }
  // Vertical semantics: metadata first, user declarations fill gaps, conflicts reject.
  const resolve = <T extends string>(name: string, label: string, metadata: (info: GroupSourceInfo) => T | undefined, declared: T | undefined, normalize: (value: T) => string = value => value) => {
    const values = new Map<string, { value: T; fileIds: string[] }>();
    const missing: string[] = [];
    for (const source of sources) {
      const value = metadata(source.info);
      if (value === undefined) { missing.push(source.fileId); continue; }
      const key = normalize(value), entry = values.get(key) ?? { value, fileIds: [] };
      entry.fileIds.push(source.fileId); values.set(key, entry);
    }
    if (values.size > 1) { issue(`${name}_CONFLICT`, `${kind.toUpperCase()} sources disagree on ${label}: ${[...values.values()].map(entry => `${entry.value} (${entry.fileIds.length} file${entry.fileIds.length > 1 ? 's' : ''})`).join(' vs ')}.`, [...values.values()].flatMap(entry => entry.fileIds)); return undefined; }
    const fromMetadata = [...values.values()][0]?.value;
    if (declared !== undefined && fromMetadata !== undefined && normalize(declared) !== normalize(fromMetadata)) { issue(`${name}_CONFLICT`, `The declared ${label} (${declared}) contradicts file metadata (${fromMetadata}).`, [...values.values()].flatMap(entry => entry.fileIds)); return undefined; }
    const resolved = fromMetadata ?? declared;
    if (missing.length && declared === undefined) { issue(`${name}_REQUIRED`, `Declare the ${label} for ${kind.toUpperCase()}: ${missing.length} file${missing.length > 1 ? 's do' : ' does'} not record it.`, missing); return undefined; }
    return resolved;
  };
  const unit = resolve<ElevationUnit>('UNIT', 'elevation unit', info => info.metadataUnit, layer.unit);
  if (first.bandUnitUnsupported) issue('UNSUPPORTED_UNIT', `Band unit "${first.bandUnit}" is not meters or feet.`, [sources[0]!.fileId]);
  const heightReference = resolve<HeightReference>('HEIGHT_REFERENCE', 'height reference', info => info.metadataHeightReference, layer.heightReference);
  let verticalDatum: string | null = null;
  if (heightReference === 'orthometric') verticalDatum = resolve<string>('VERTICAL_DATUM', 'vertical datum', info => info.metadataVerticalDatum, layer.verticalDatum, normalizeName) ?? null;
  else if (heightReference === 'ellipsoid') verticalDatum = layer.verticalDatum ?? null;
  // NoData policy: keep one shared value; otherwise publish a mask-only mosaic.
  const noDataValues = new Set(sources.map(source => noDataKey(source.info.noData)));
  const noData = noDataValues.size === 1 ? first.noData : null;
  // Placement in integer pixel space relative to the first source.
  const placements = sources.map(source => ({
    fileId: source.fileId,
    column: Math.round((source.info.geoTransform[0]! - first.geoTransform[0]!) / first.pixelSize[0]),
    row: Math.round((first.geoTransform[3]! - source.info.geoTransform[3]!) / first.pixelSize[1]),
    width: source.info.width, height: source.info.height,
  }));
  const minColumn = Math.min(...placements.map(p => p.column)), minRow = Math.min(...placements.map(p => p.row));
  for (const p of placements) { p.column -= minColumn; p.row -= minRow; }
  const width = Math.max(...placements.map(p => p.column + p.width)), height = Math.max(...placements.map(p => p.row + p.height));
  const pixels = width * height;
  if (pixels > config.elevationGroupMaxPixels) issue('MOSAIC_TOO_LARGE', `The ${kind.toUpperCase()} mosaic would be ${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')} pixels, above the configured limit of ${config.elevationGroupMaxPixels.toLocaleString('en-US')} pixels. Split the area into several groups.`);
  const overlaps: [string, string][] = [];
  for (let i = 0; i < placements.length; i++) for (let j = i + 1; j < placements.length; j++) {
    const a = placements[i]!, b = placements[j]!;
    if (a.column < b.column + b.width && b.column < a.column + a.width && a.row < b.row + b.height && b.row < a.row + a.height) overlaps.push([a.fileId, b.fileId]);
  }
  const sample = bytesPerSample[first.dataType] ?? 8;
  // Warp scratch (samples + alpha, uncompressed worst case) plus the COG and overviews.
  const estimatedBytes = Math.ceil(pixels * (sample + 1) + pixels * sample * 1.34);
  if (issues.length > before) return undefined;
  const originX = first.geoTransform[0]! + minColumn * first.pixelSize[0], originY = first.geoTransform[3]! - minRow * first.pixelSize[1];
  return {
    kind, fileIds: layer.fileIds, sourceCount: sources.length, crsWkt: first.crsWkt, horizontalCrs: first.horizontalCrs, verticalCrs: first.verticalCrs,
    pixelSize: first.pixelSize, width, height,
    nativeBounds: [originX, originY - height * first.pixelSize[1], originX + width * first.pixelSize[0], originY],
    bounds: [Math.min(...sources.map(s => s.info.bounds[0])), Math.min(...sources.map(s => s.info.bounds[1])), Math.max(...sources.map(s => s.info.bounds[2])), Math.max(...sources.map(s => s.info.bounds[3]))],
    placements, dataType: first.dataType, scale: first.scale, offset: first.offset, bandUnit: first.bandUnit, noData,
    unit: unit!, heightReference: heightReference!, verticalDatum,
    coverageRatio: Math.min(1, placements.reduce((sum, p) => sum + p.width * p.height, 0) / pixels),
    overlaps, estimatedBytes,
  };
}

/**
 * Validates a manifest against the uploaded files without touching GDAL: every
 * ready file must be assigned to exactly one kind, and each kind must be
 * grid-compatible with consistent vertical semantics.
 */
const notReady = (file: { filename: string; state: string }) => file.state === 'HELD' ? `${file.filename} needs preparation (for example assign its CRS) before it can be used.`
  : file.state === 'PREPARING' ? `${file.filename} is being prepared.` : `${file.filename} is ${file.state.toLowerCase()}; upload it again or remove it from the group.`;
export function planGroup(manifest: GroupManifest, files: { fileId: string; filename: string; state: string; sha256: string | null; size: number | null; inspection: GroupSourceInfo | null }[]) {
  const issues: PlanIssue[] = [];
  const byId = new Map(files.map(file => [file.fileId, file]));
  const assigned = new Map<string, ElevationKind>();
  const sources = new Map<string, PlanSource>();
  for (const file of files) if (file.state === 'READY' && file.inspection && file.sha256) sources.set(file.fileId, { fileId: file.fileId, filename: file.filename, sha256: file.sha256, size: file.size ?? 0, info: file.inspection });
  for (const kind of ELEVATION_KINDS) {
    for (const fileId of manifest.layers[kind]?.fileIds ?? []) {
      const file = byId.get(fileId);
      if (!file) { issues.push({ code: 'UNKNOWN_FILE', message: `fileId ${fileId} is not part of this group.`, kind, fileIds: [fileId] }); continue; }
      if (assigned.has(fileId)) issues.push({ code: 'FILE_ASSIGNED_TWICE', message: `${file.filename} is assigned to both ${assigned.get(fileId)!.toUpperCase()} and ${kind.toUpperCase()}.`, kind, fileIds: [fileId] });
      assigned.set(fileId, kind);
      if (file.state !== 'READY') issues.push({ code: 'FILE_NOT_READY', message: notReady(file), kind, fileIds: [fileId] });
    }
  }
  for (const file of files) if (!assigned.has(file.fileId)) issues.push({ code: file.state === 'READY' ? 'FILE_UNASSIGNED' : 'FILE_NOT_READY', message: file.state === 'READY' ? `${file.filename} is not assigned to DEM, DSM, or DTM.` : notReady(file), fileIds: [file.fileId] });
  const totalBytes = [...sources.values()].reduce((sum, source) => sum + source.size, 0);
  if (totalBytes > config.elevationGroupBytes) issues.push({ code: 'GROUP_TOO_LARGE', message: `The group holds ${totalBytes} bytes, above the configured limit.` });
  const layers: Partial<Record<ElevationKind, KindPlan>> = {};
  for (const kind of ELEVATION_KINDS) {
    const layer = manifest.layers[kind];
    if (!layer) continue;
    const kindSources = layer.fileIds.map(id => sources.get(id)).filter((source): source is PlanSource => !!source);
    if (kindSources.length !== layer.fileIds.length) continue;
    const plan = planKind(kind, layer, kindSources, issues);
    if (plan) layers[kind] = plan;
  }
  const estimatedBytes = Object.values(layers).reduce((sum, layer) => sum + layer!.estimatedBytes, 0);
  if (!issues.length && estimatedBytes > config.scratchBytes) issues.push({ code: 'SCRATCH_LIMIT', message: `Publishing needs about ${Math.ceil(estimatedBytes / 1024 ** 2)} MiB of scratch space, above TILEO_MAX_SCRATCH_MB.` });
  return { ok: issues.length === 0, issues, layers, sources, totalBytes, estimatedBytes, hash: manifestHash(manifest, sources) };
}

// ---------------------------------------------------------------------------
// GDAL helpers shared by publish and subset

const xml = (value: string | number) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const gdalNoData = (value: number | 'nan') => value === 'nan' ? 'nan' : String(value);

/**
 * VRT that exposes band 1 of a warped file as the value band and band 2 (warp
 * alpha) as the per-dataset mask, while restoring scale/offset/unit/NoData.
 */
/**
 * Two-band VRT for the composite: band 1 copies each source's values where its
 * own mask is valid (UseMaskBand), band 2 is an alpha band that is 255 wherever
 * any source is valid (mask sources with NODATA 0, so invalid pixels never
 * clear an earlier source). Sources are listed in priority order: last wins.
 */
export function compositeVrt(options: { sources: { path: string; column: number; row: number; width: number; height: number }[]; width: number; height: number; geoTransform: number[]; crsWkt: string; dataType: string; noData: number | 'nan' | null }) {
  const rect = (s: { column: number; row: number; width: number; height: number }) => `<SrcRect xOff="0" yOff="0" xSize="${s.width}" ySize="${s.height}"/><DstRect xOff="${s.column}" yOff="${s.row}" xSize="${s.width}" ySize="${s.height}"/>`;
  const name = (path: string) => `<SourceFilename relativeToVRT="0">${xml(path)}</SourceFilename>`;
  return `<VRTDataset rasterXSize="${options.width}" rasterYSize="${options.height}">
  <SRS>${xml(options.crsWkt)}</SRS>
  <GeoTransform>${options.geoTransform.map(value => value.toPrecision(17)).join(', ')}</GeoTransform>
  <VRTRasterBand dataType="${xml(options.dataType)}" band="1">
    ${options.noData !== null ? `<NoDataValue>${xml(gdalNoData(options.noData))}</NoDataValue>` : ''}
${options.sources.map(s => `    <ComplexSource>${name(s.path)}<SourceBand>1</SourceBand>${rect(s)}<UseMaskBand>true</UseMaskBand></ComplexSource>`).join('\n')}
  </VRTRasterBand>
  <VRTRasterBand dataType="Byte" band="2">
    <ColorInterp>Alpha</ColorInterp>
${options.sources.map(s => `    <ComplexSource>${name(s.path)}<SourceBand>mask,1</SourceBand>${rect(s)}<NODATA>0</NODATA></ComplexSource>`).join('\n')}
  </VRTRasterBand>
</VRTDataset>
`;
}

export function maskedVrt(options: { source: string; mask?: string; width: number; height: number; geoTransform: number[]; crsWkt: string; dataType: string; noData: number | 'nan' | null; scale: number; offset: number; unit: string }) {
  const source = (band: number, file = options.source) => vrtBandSource(file, band, options);
  return `<VRTDataset rasterXSize="${options.width}" rasterYSize="${options.height}">
  <SRS>${xml(options.crsWkt)}</SRS>
  <GeoTransform>${options.geoTransform.map(value => value.toPrecision(17)).join(', ')}</GeoTransform>
  <VRTRasterBand dataType="${xml(options.dataType)}" band="1">
    ${options.noData !== null ? `<NoDataValue>${xml(gdalNoData(options.noData))}</NoDataValue>` : ''}
    ${options.unit ? `<UnitType>${xml(options.unit)}</UnitType>` : ''}
    <Offset>${options.offset}</Offset><Scale>${options.scale}</Scale>
    ${source(1)}
  </VRTRasterBand>
  <MaskBand><VRTRasterBand dataType="Byte">${options.mask ? source(1, options.mask) : source(2)}</VRTRasterBand></MaskBand>
</VRTDataset>
`;
}

function vrtBandSource(file: string, band: number, size: { width: number; height: number }) {
  const rect = `xOff="0" yOff="0" xSize="${size.width}" ySize="${size.height}"`;
  return `<SimpleSource><SourceFilename relativeToVRT="0">${xml(file)}</SourceFilename><SourceBand>${band}</SourceBand><SrcRect ${rect}/><DstRect ${rect}/></SimpleSource>`;
}

export function toolEnv(execution: RunOptions, scratch: string): RunOptions {
  return { ...execution, env: { ...(execution.env ?? toolEnvironment()), CPL_TMPDIR: scratch, GDAL_TIFF_INTERNAL_MASK: 'YES' } };
}

export async function readWindow(path: string, window: { column: number; row: number; width: number; height: number }, scratch: string, execution: RunOptions) {
  const raw = join(scratch, `window-${createHash('sha1').update(`${path}:${window.column}:${window.row}:${Math.random()}`).digest('hex').slice(0, 12)}.bin`);
  await run('gdal_translate', ['-q', '-of', 'ENVI', '-ot', 'Float64', '-co', 'INTERLEAVE=BSQ', '-b', '1', '-b', 'mask', '-srcwin', String(window.column), String(window.row), String(window.width), String(window.height), path, raw], execution);
  const header = raw.replace(/\.bin$/, '.hdr');
  try {
    const text = await readFile(header, 'utf8');
    if (!/data type\s*=\s*5\b/i.test(text) || !/bands\s*=\s*2\b/i.test(text) || !/interleave\s*=\s*bsq/i.test(text)) throw new JobError('INVALID_MOSAIC', 'Unexpected GDAL validation buffer layout.');
    const little = /byte order\s*=\s*0\b/i.test(text);
    const buffer = await readFile(raw), count = window.width * window.height;
    if (buffer.length !== count * 16) throw new JobError('INVALID_MOSAIC', 'Truncated GDAL validation buffer.');
    const values = new Float64Array(count), valid = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      values[i] = little ? buffer.readDoubleLE(i * 8) : buffer.readDoubleBE(i * 8);
      valid[i] = (little ? buffer.readDoubleLE((count + i) * 8) : buffer.readDoubleBE((count + i) * 8)) > 0 ? 1 : 0;
    }
    return { values, valid };
  } finally { await rm(raw, { force: true }); await rm(header, { force: true }); await rm(`${raw}.aux.xml`, { force: true }); }
}

/**
 * Windows that cover each source's centre, corners and edge midpoints (seams),
 * or the whole mosaic when small. The budget grows with the number of sources
 * so that every seam of large groups is checked, up to 3,000 windows.
 */
export function validationWindows(plan: Pick<KindPlan, 'width' | 'height' | 'placements'>, size = 256, fullLimit = 1_048_576, maxWindows = Math.min(3000, Math.max(40, plan.placements.length * 9))) {
  if (plan.width * plan.height <= fullLimit) return [{ column: 0, row: 0, width: plan.width, height: plan.height }];
  const windows = new Map<string, { column: number; row: number; width: number; height: number }>();
  const add = (cx: number, cy: number) => {
    const width = Math.min(size, plan.width), height = Math.min(size, plan.height);
    const column = Math.max(0, Math.min(plan.width - width, Math.round(cx - width / 2)));
    const row = Math.max(0, Math.min(plan.height - height, Math.round(cy - height / 2)));
    windows.set(`${column}:${row}`, { column, row, width, height });
  };
  for (const p of plan.placements) {
    add(p.column + p.width / 2, p.row + p.height / 2);
    add(p.column, p.row); add(p.column + p.width, p.row); add(p.column, p.row + p.height); add(p.column + p.width, p.row + p.height);
    add(p.column + p.width / 2, p.row); add(p.column + p.width / 2, p.row + p.height); add(p.column, p.row + p.height / 2); add(p.column + p.width, p.row + p.height / 2);
  }
  return [...windows.values()].slice(0, maxWindows);
}

/** Recomputes the expected composite for each window from the sources and compares it exactly. */
async function verifyMosaic(plan: KindPlan, sourcePaths: string[], cog: string, scratch: string, execution: RunOptions) {
  let checked = 0;
  // Four windows at a time; the first mismatch stops the others.
  const queue = validationWindows(plan);
  const check = async (window: (typeof queue)[number]) => {
    execution.signal?.throwIfAborted();
    const count = window.width * window.height;
    const expected = new Float64Array(count), expectedValid = new Uint8Array(count);
    for (let s = 0; s < plan.placements.length; s++) {
      const p = plan.placements[s]!;
      const c0 = Math.max(window.column, p.column), r0 = Math.max(window.row, p.row);
      const c1 = Math.min(window.column + window.width, p.column + p.width), r1 = Math.min(window.row + window.height, p.row + p.height);
      if (c0 >= c1 || r0 >= r1) continue;
      const part = await readWindow(sourcePaths[s]!, { column: c0 - p.column, row: r0 - p.row, width: c1 - c0, height: r1 - r0 }, scratch, execution);
      for (let y = 0; y < r1 - r0; y++) for (let x = 0; x < c1 - c0; x++) {
        const from = y * (c1 - c0) + x;
        if (!part.valid[from]) continue;
        const to = (r0 - window.row + y) * window.width + (c0 - window.column + x);
        expected[to] = part.values[from]!; expectedValid[to] = 1;
      }
    }
    const actual = await readWindow(cog, window, scratch, execution);
    let maskMismatch = 0, valueMismatch = 0;
    for (let i = 0; i < count; i++) {
      if (actual.valid[i] !== expectedValid[i]) maskMismatch++;
      else if (expectedValid[i] && !Object.is(actual.values[i], expected[i])) valueMismatch++;
    }
    if (maskMismatch || valueMismatch) throw new JobError('INVALID_MOSAIC', `${plan.kind.toUpperCase()} mosaic verification failed at pixel window ${window.column},${window.row} (${window.width}×${window.height}): ${maskMismatch} mask and ${valueMismatch} value mismatches against the prioritised sources.`);
    checked += count;
  };
  let failure: unknown;
  await Promise.all([0, 1, 2, 3].map(async () => { for (let window = queue.shift(); window && !failure; window = queue.shift()) { try { await check(window); } catch (error) { failure ??= error; } } }));
  if (failure) throw failure;
  return checked;
}

async function sameHorizontal(resultProjjson: any, plan: KindPlan, firstSource: string, execution: RunOptions) {
  try {
    // Plans frozen before fingerprint keys existed carry a raw-JSON key; derive
    // the expected identity from the first source instead.
    const expected = plan.horizontalCrs.key.startsWith('fp:') ? plan.horizontalCrs.key
      : describeCrs(projjsonOf(JSON.parse(await run('gdalinfo', ['-json', '-nomd', '-norat', '-noct', firstSource], { ...execution, capture: true })))).horizontalCrs.key;
    return describeCrs(resultProjjson).horizontalCrs.key === expected;
  } catch { return false; }
}

export interface GroupBuildInput { groupId: string; name: string; plans: KindPlan[]; sourcePath: (fileId: string) => string }

export async function buildElevationGroup(input: GroupBuildInput, output: string, scratch: string, execution: RunOptions, progress: (stage: string, percent: number) => void) {
  await mkdir(output, { recursive: true });
  const work = toolEnv(execution, scratch);
  const layers: Record<string, unknown> = {};
  const total = input.plans.length;
  for (const [index, plan] of input.plans.entries()) {
    execution.signal?.throwIfAborted();
    const base = 8 + Math.floor(index / total * 84), span = 84 / total;
    const label = plan.kind.toUpperCase();
    await checkDisk(plan.estimatedBytes);
    const sources = plan.fileIds.map(input.sourcePath);
    progress(`${label}: compositing ${plan.sourceCount} source${plan.sourceCount > 1 ? 's' : ''} by priority`, base);
    const warped = join(scratch, `${plan.kind}-composite.tif`);
    const [major, minor] = await gdalVersion();
    if (major > 3 || (major === 3 && minor >= 3)) {
      // Sources share one grid (the plan checked it), so the mosaic is a pure
      // pixel copy: a VRT places each source at its offset in priority order.
      // GDAL's warper is avoided here: on GDAL 3.12 it marked a few columns
      // beside a source edge as valid NaN when several sources were warped.
      const composite = join(scratch, `${plan.kind}-composite.vrt`);
      await writeFile(composite, compositeVrt({ sources: plan.placements.map((placement, i) => ({ path: sources[i]!, ...placement })), width: plan.width, height: plan.height,
        geoTransform: [plan.nativeBounds[0], plan.pixelSize[0], 0, plan.nativeBounds[3], 0, -plan.pixelSize[1]], crsWkt: plan.crsWkt, dataType: plan.dataType, noData: plan.noData }));
      await run('gdal_translate', ['-q', '-of', 'GTiff', '-co', 'TILED=YES', '-co', 'COMPRESS=DEFLATE', '-co', 'ZLEVEL=1', '-co', 'BIGTIFF=YES', composite, warped], work);
      await rm(composite, { force: true });
    } else {
      await run('gdalwarp', ['-q', '-overwrite', '-of', 'GTiff', '-r', 'near', '-et', '0', '-ovr', 'NONE', '-ot', plan.dataType,
        '-te', ...plan.nativeBounds.map(value => value.toPrecision(17)), '-ts', String(plan.width), String(plan.height),
        '-dstalpha', '-dstnodata', plan.noData === null ? 'None' : gdalNoData(plan.noData),
        '-wo', `NUM_THREADS=${config.threads}`, '-wm', '256', '-multi',
        '-co', 'TILED=YES', '-co', 'COMPRESS=DEFLATE', '-co', 'ZLEVEL=1', '-co', 'BIGTIFF=YES',
        // Long source lists go through --optfile: Windows limits a command line to 32,767 characters.
        ...(sources.length > 50 ? ['--optfile', await (async () => { const file = join(scratch, `${plan.kind}-sources.txt`); await writeFile(file, sources.map(path => `"${path}"`).join('\n')); return file; })()] : sources), warped], work);
    }
    progress(`${label}: writing lossless COG with internal mask`, Math.floor(base + span * 0.45));
    const vrt = join(scratch, `${plan.kind}-publish.vrt`);
    await writeFile(vrt, maskedVrt({ source: warped, width: plan.width, height: plan.height, geoTransform: [plan.nativeBounds[0], plan.pixelSize[0], 0, plan.nativeBounds[3], 0, -plan.pixelSize[1]], crsWkt: plan.crsWkt, dataType: plan.dataType, noData: plan.noData, scale: plan.scale, offset: plan.offset, unit: plan.bandUnit }));
    const cog = join(output, `${plan.kind}.tif`);
    await run('gdal_translate', ['-q', '-of', 'COG', '-co', 'GEOTIFF_VERSION=1.1', '-co', 'COMPRESS=DEFLATE', '-co', 'PREDICTOR=YES', '-co', 'BLOCKSIZE=512', '-co', 'BIGTIFF=IF_SAFER', '-co', 'RESAMPLING=NEAREST',
      '-mo', `TILEO_ELEVATION_KIND=${plan.kind}`, '-mo', `TILEO_DECLARED_UNIT=${plan.unit}`, '-mo', `TILEO_HEIGHT_REFERENCE=${plan.heightReference}`,
      ...(plan.verticalDatum ? ['-mo', `TILEO_VERTICAL_DATUM=${plan.verticalDatum}`] : []), '-mo', `TILEO_ELEVATION_GROUP=${input.groupId}`, '-mo', `TILEO_SOURCE_COUNT=${plan.sourceCount}`,
      vrt, cog], work);
    await rm(warped, { force: true }); await rm(vrt, { force: true });
    progress(`${label}: validating COG layout, georeference and metadata`, Math.floor(base + span * 0.65));
    const result = JSON.parse(await run('gdalinfo', ['-json', '-stats', cog], { ...work, capture: true }));
    const band = result.bands?.[0], failures: string[] = [];
    if (result.metadata?.IMAGE_STRUCTURE?.LAYOUT !== 'COG') failures.push('layout is not COG');
    if (result.bands?.length !== 1 || !band) failures.push('band count');
    if (JSON.stringify(result.size) !== JSON.stringify([plan.width, plan.height])) failures.push('raster size');
    const expectedTransform = [plan.nativeBounds[0], plan.pixelSize[0], 0, plan.nativeBounds[3], 0, -plan.pixelSize[1]];
    if (!result.geoTransform?.every((value: number, i: number) => near(value, expectedTransform[i]!, 1e-12))) failures.push('geotransform');
    if (!await sameHorizontal(projjsonOf(result), plan, sources[0]!, work)) failures.push('horizontal CRS');
    if (plan.verticalCrs && describeCrs(projjsonOf(result)).verticalCrs?.name !== plan.verticalCrs.name) failures.push('vertical CRS');
    if (band) {
      if (band.type !== plan.dataType) failures.push(`data type ${band.type}`);
      if ((band.scale ?? 1) !== plan.scale || (band.offset ?? 0) !== plan.offset) failures.push('scale/offset');
      if ((band.unit ?? '') !== plan.bandUnit) failures.push('unit');
      if (noDataKey(parseNoData(band.noDataValue)) !== noDataKey(plan.noData)) failures.push('NoData');
      if (!band.mask?.flags?.includes('PER_DATASET')) failures.push('internal mask');
      if (Math.max(plan.width, plan.height) > 512 && !band.overviews?.length) failures.push('overviews');
    }
    if (result.metadata?.['']?.TILEO_ELEVATION_KIND !== plan.kind) failures.push('kind metadata');
    if (failures.length) throw new JobError('INVALID_COG', `${label} COG did not pass validation (${failures.join(', ')}).`);
    const stats = band.metadata?.[''] ?? {};
    if (Number(stats.STATISTICS_VALID_PERCENT) === 0) throw new JobError('EMPTY_ELEVATION', `${label} mosaic has no valid pixels.`);
    progress(`${label}: verifying pixels against prioritised sources`, Math.floor(base + span * 0.8));
    const verifiedPixels = await verifyMosaic(plan, sources, cog, scratch, work);
    const raw = [Number(stats.STATISTICS_MINIMUM), Number(stats.STATISTICS_MAXIMUM)];
    const file = await open(cog, 'r+'); try { await file.sync(); } finally { await file.close(); }
    layers[plan.kind] = {
      file: `${plan.kind}.tif`, bytes: (await stat(cog)).size, kind: plan.kind, sourceCount: plan.sourceCount, fileIds: plan.fileIds,
      crs: { horizontal: plan.horizontalCrs, vertical: plan.verticalCrs, wkt: result.coordinateSystem?.wkt },
      width: plan.width, height: plan.height, pixelSize: plan.pixelSize, nativeBounds: plan.nativeBounds, bounds: plan.bounds, geoTransform: result.geoTransform,
      dataType: plan.dataType, noData: plan.noData, scale: plan.scale, offset: plan.offset, bandUnit: plan.bandUnit,
      unit: plan.unit, heightReference: plan.heightReference, verticalDatum: plan.verticalDatum,
      coverageRatio: plan.coverageRatio, validPercent: Number(stats.STATISTICS_VALID_PERCENT),
      ...(raw.every(Number.isFinite) ? { minimum: raw[0]! * plan.scale + plan.offset, maximum: raw[1]! * plan.scale + plan.offset } : {}),
      verification: { pixels: verifiedPixels, windows: validationWindows(plan).length },
    };
  }
  execution.signal?.throwIfAborted();
  const metadata = { kind: 'elevation-group', groupId: input.groupId, name: input.name, layers };
  await writeFile(join(output, 'manifest.json'), JSON.stringify(metadata, null, 2));
  const handle = await open(join(output, 'manifest.json'), 'r+'); try { await handle.sync(); } finally { await handle.close(); }
  progress('Elevation group verified', 95);
  return metadata;
}

// ---------------------------------------------------------------------------
// BBOX subset

export type Bbox = [number, number, number, number];

export function parseBbox(value: unknown): Bbox {
  if (typeof value !== 'string' || !value.trim()) throw httpError(400, 'INVALID_BBOX', 'bbox is required as west,south,east,north in WGS84 degrees.');
  const parts = value.split(',');
  if (parts.length !== 4 || parts.some(part => !/^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/.test(part))) throw httpError(400, 'INVALID_BBOX', 'bbox must contain four finite numbers: west,south,east,north.');
  const [west, south, east, north] = parts.map(Number) as Bbox;
  if (![west, south, east, north].every(Number.isFinite)) throw httpError(400, 'INVALID_BBOX', 'bbox values must be finite.');
  if (west < -180 || east > 180 || south < -90 || north > 90 || west > 180 || east < -180) throw httpError(400, 'INVALID_BBOX', 'bbox longitude must be within -180..180 and latitude within -90..90.');
  if (west > east) throw httpError(400, 'BBOX_CROSSES_ANTIMERIDIAN', 'west is greater than east. BBOX subsets cannot cross the antimeridian; request each side separately.');
  if (south > north) throw httpError(400, 'INVALID_BBOX', 'south must be less than north.');
  if (west === east || south === north) throw httpError(400, 'INVALID_BBOX', 'bbox must have a non-zero width and height.');
  return [west, south, east, north];
}

export function parseSubsetSize(width: unknown, height: unknown) {
  const parse = (name: string, value: unknown) => {
    if (typeof value !== 'string' || !/^\d{1,9}$/.test(value)) throw httpError(400, 'INVALID_SIZE', `${name} is required as a positive integer.`);
    const number = Number(value);
    if (number < 1) throw httpError(400, 'INVALID_SIZE', `${name} must be at least 1.`);
    if (number > config.subsetMaxSide) throw httpError(413, 'SUBSET_TOO_LARGE', `${name} exceeds the limit of ${config.subsetMaxSide} pixels.`);
    return number;
  };
  const w = parse('width', width), h = parse('height', height);
  if (w * h > config.subsetMaxPixels) throw httpError(413, 'SUBSET_TOO_LARGE', `width × height exceeds the limit of ${config.subsetMaxPixels.toLocaleString('en-US')} pixels.`);
  return { width: w, height: h };
}

export const bboxIntersects = (a: Bbox, b: number[]) => a[0] < b[2]! && b[0]! < a[2] && a[1] < b[3]! && b[1]! < a[3];

export interface SubsetLayer { kind: ElevationKind; dataType: string; noData: number | 'nan' | null; scale: number; offset: number; bandUnit: string; unit: string; heightReference: string; verticalDatum: string | null; bounds: number[] }
export type SubsetSize = { width: number; height: number };

/** Raw bands written by TileO. Filenames are local to this request's scratch directory. */
export function rawRasterBand(path: string, band: number, dataType: 'Byte' | 'Float64', width: number) {
  const bytes = dataType === 'Byte' ? 1 : 8;
  return `<VRTRasterBand dataType="${dataType}" band="${band}" subClass="VRTRawRasterBand">
    <SourceFilename relativeToVRT="1">${xml(basename(path))}</SourceFilename>
    <ImageOffset>0</ImageOffset><PixelOffset>${bytes}</PixelOffset><LineOffset>${width * bytes}</LineOffset><ByteOrder>LSB</ByteOrder>
  </VRTRasterBand>`;
}

/**
 * Samples a published COG onto an explicit EPSG:4326 grid whose outer pixel
 * edges match the BBOX. Returns null when no output pixel is valid (HTTP 204).
 */
export async function buildSubset(cog: string, layer: SubsetLayer, groupId: string, bbox: Bbox, size: SubsetSize, scratch: string, execution: RunOptions, areaMask?: string): Promise<string | null> {
  if (!bboxIntersects(bbox, layer.bounds)) return null;
  const work = toolEnv(execution, scratch);
  const warped = join(scratch, 'subset-warped.tif');
  await run('gdalwarp', ['-q', '-overwrite', '-of', 'GTiff', '-t_srs', 'EPSG:4326', '-te', ...bbox.map(String), '-ts', String(size.width), String(size.height),
    '-r', 'near', '-ovr', 'NONE', '-novshift', '-ot', layer.dataType, '-dstalpha', '-dstnodata', layer.noData === null ? 'None' : gdalNoData(layer.noData),
    '-wo', 'NUM_THREADS=1', '-wm', '64', cog, warped], work);
  const info = JSON.parse(await run('gdalinfo', ['-json', ...(areaMask ? [] : ['-mm']), warped], { ...work, capture: true }));
  let mask: string | undefined;
  if (areaMask) {
    // Combine the warped validity band with the AOI on the destination grid.
    // Using 0/1 for the AOI preserves the source's alpha on selected pixels.
    mask = join(scratch, 'subset-mask.vrt');
    await writeFile(mask, `<VRTDataset rasterXSize="${size.width}" rasterYSize="${size.height}">
      <VRTRasterBand dataType="Byte" band="1" subClass="VRTDerivedRasterBand">
        <PixelFunctionType>mul</PixelFunctionType>
        ${vrtBandSource(warped, 2, size)}
        ${vrtBandSource(areaMask, 1, size)}
      </VRTRasterBand>
    </VRTDataset>`);
    const validity = JSON.parse(await run('gdalinfo', ['-json', '-mm', mask], { ...work, capture: true }));
    if (!(Number(validity.bands?.[0]?.computedMax) > 0)) return null;
  } else if (!(Number(info.bands?.[1]?.computedMax) > 0)) return null;
  const vrt = join(scratch, 'subset.vrt'), output = join(scratch, 'subset.tif');
  await writeFile(vrt, maskedVrt({ source: warped, mask, width: size.width, height: size.height, geoTransform: info.geoTransform, crsWkt: info.coordinateSystem.wkt, dataType: layer.dataType, noData: layer.noData, scale: layer.scale, offset: layer.offset, unit: layer.bandUnit }));
  await run('gdal_translate', ['-q', '-of', 'GTiff', '-co', 'COMPRESS=DEFLATE', '-co', `PREDICTOR=${/^Float/.test(layer.dataType) ? 3 : 2}`, '-co', 'TILED=YES', '-co', 'GEOTIFF_VERSION=1.1',
    '-mo', `TILEO_ELEVATION_KIND=${layer.kind}`, '-mo', `TILEO_DECLARED_UNIT=${layer.unit}`, '-mo', `TILEO_HEIGHT_REFERENCE=${layer.heightReference}`,
    ...(layer.verticalDatum ? ['-mo', `TILEO_VERTICAL_DATUM=${layer.verticalDatum}`] : []), '-mo', `TILEO_ELEVATION_GROUP=${groupId}`,
    '-mo', `TILEO_BBOX=${bbox.join(',')}`, '-mo', 'TILEO_RESAMPLING=nearest', ...(areaMask ? ['-mo', 'TILEO_CLIP=polygon'] : []), vrt, output], work);
  await rm(warped, { force: true }); await rm(vrt, { force: true });
  return output;
}
