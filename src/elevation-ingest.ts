// Multi-source ingestion for elevation groups: folder uploads with sidecars,
// ZIP archives and S3/MinIO prefixes all end in the same step, which turns one
// raster plus its sidecars into a self-contained GeoTIFF before inspection.
import { createWriteStream } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { openPromise, type Entry, type ZipFile } from 'yauzl';
import { run, type RunOptions } from './process.js';
import { JobError } from './types.js';
import { httpError } from './elevation-group.js';
import type { PrepRecord } from './elevation-prep.js';

export type SidecarType = 'world' | 'prj' | 'aux' | 'mask' | 'overview';
const RASTER = /\.(tif|tiff)$/i;
// Longest suffixes first: "x.tif.aux.xml" must not be read as "x.tif" + ".aux.xml" of "x".
const SIDECARS: [RegExp, SidecarType][] = [
  [/\.(tif|tiff)\.aux\.xml$/i, 'aux'], [/\.aux\.xml$/i, 'aux'],
  [/\.(tif|tiff)\.msk$/i, 'mask'], [/\.msk$/i, 'mask'],
  [/\.(tif|tiff)\.ovr$/i, 'overview'], [/\.ovr$/i, 'overview'],
  [/\.(tfw|tifw|tiffw|wld)$/i, 'world'], [/\.prj$/i, 'prj'],
];
const JUNK = (path: string) => path.split('/').some(part => part === '__MACOSX' || part === '.DS_Store' || part === 'Thumbs.db' || part === 'desktop.ini' || part.startsWith('._'));

export interface NameClass { kind: 'raster' | 'sidecar' | 'skip'; key: string; type?: SidecarType }
/** Classifies a (relative) path; `key` joins a raster with its sidecars: directory + base name, case-insensitive. */
export function classifyName(path: string): NameClass {
  const normalized = path.replaceAll('\\', '/');
  if (JUNK(normalized) || normalized.endsWith('/')) return { kind: 'skip', key: '' };
  const dir = dirname(normalized), name = basename(normalized);
  const keyOf = (base: string) => `${dir === '.' ? '' : `${dir}/`}${base}`.toLowerCase();
  for (const [pattern, type] of SIDECARS) if (pattern.test(name)) return { kind: 'sidecar', type, key: keyOf(name.replace(pattern, '')) };
  if (RASTER.test(name)) return { kind: 'raster', key: keyOf(name.replace(RASTER, '')) };
  return { kind: 'skip', key: '' };
}

export interface Bundle<T> { raster: T; rasterName: string; sidecars: { item: T; name: string; type: SidecarType }[] }
/** Groups items into raster bundles; sidecars without a raster and other files are reported as skipped. */
export function bundle<T>(items: { item: T; path: string }[]) {
  const rasters = new Map<string, Bundle<T>>(), skipped: string[] = [], sidecars: { item: T; path: string; cls: NameClass }[] = [];
  for (const { item, path } of items) {
    const cls = classifyName(path);
    if (cls.kind === 'raster') {
      if (rasters.has(cls.key)) { skipped.push(`${path} (duplicate raster name)`); continue; }
      rasters.set(cls.key, { raster: item, rasterName: basename(path.replaceAll('\\', '/')), sidecars: [] });
    } else if (cls.kind === 'sidecar') sidecars.push({ item, path, cls });
    else if (!JUNK(path.replaceAll('\\', '/')) && !path.endsWith('/')) skipped.push(path);
  }
  for (const { item, path, cls } of sidecars) {
    const target = rasters.get(cls.key);
    if (!target) { skipped.push(`${path} (no matching GeoTIFF)`); continue; }
    if (target.sidecars.some(sidecar => sidecar.type === cls.type)) { skipped.push(`${path} (duplicate ${cls.type} sidecar)`); continue; }
    target.sidecars.push({ item, name: basename(path.replaceAll('\\', '/')), type: cls.type! });
  }
  return { bundles: [...rasters.values()], skipped };
}

/** Validates a sidecar name sent for an upload slot and returns its type. */
export function sidecarFor(slotFilename: string, name: string): SidecarType {
  const slot = classifyName(slotFilename), cls = classifyName(name);
  if (cls.kind !== 'sidecar' || /[\\/\x00-\x1f]/.test(name) || name.length > 200) throw httpError(400, 'INVALID_SIDECAR', `${name.slice(0, 80)} is not a supported sidecar (.tfw, .tifw, .wld, .prj, .aux.xml, .msk, .ovr).`);
  if (cls.key !== slot.key) throw httpError(400, 'INVALID_SIDECAR', `${name} does not belong to ${slotFilename}; sidecars must share its base name.`);
  return cls.type!;
}

/**
 * Turns `raster` plus sidecars into a self-contained GeoTIFF at `output`.
 * GDAL reads world files, .aux.xml and .msk next to the raster; a .prj is not
 * read by the GTiff driver and is applied explicitly. Overviews are ignored
 * (TileO builds its own). Pixel values must stay identical (band checksums).
 * Returns null when there is nothing to embed.
 */
export async function embedSidecars(raster: string, sidecars: { path: string; type: SidecarType; name: string }[], workDir: string, output: string, execution: RunOptions): Promise<PrepRecord | null> {
  const used = sidecars.filter(sidecar => sidecar.type !== 'overview');
  if (!used.length) return null;
  const source = join(workDir, 'bundle.tif');
  await copyFile(raster, source);
  for (const sidecar of used) {
    if (sidecar.type === 'world') await copyFile(sidecar.path, join(workDir, 'bundle.tfw'));
    if (sidecar.type === 'aux') await copyFile(sidecar.path, join(workDir, 'bundle.tif.aux.xml'));
    if (sidecar.type === 'mask') await copyFile(sidecar.path, join(workDir, 'bundle.tif.msk'));
  }
  const prj = used.find(sidecar => sidecar.type === 'prj');
  const info = JSON.parse(await run('gdalinfo', ['-json', '-nomd', '-norat', '-noct', '-checksum', source], { ...execution, capture: true }));
  const type = String(info.bands?.[0]?.type ?? '');
  const predictor = /^Float/.test(type) ? 3 : /Int/.test(type) ? 2 : 1;
  const env = { ...(execution.env ?? process.env), GDAL_TIFF_INTERNAL_MASK: 'YES' };
  await run('gdal_translate', ['-q', ...(prj ? ['-a_srs', prj.path] : []), '-co', 'TILED=YES', '-co', 'COMPRESS=DEFLATE', '-co', `PREDICTOR=${predictor}`, '-co', 'BIGTIFF=IF_SAFER', source, output], { ...execution, env });
  const after = JSON.parse(await run('gdalinfo', ['-json', '-nomd', '-norat', '-noct', '-checksum', output], { ...execution, capture: true }));
  const before = (info.bands ?? []).map((band: { checksum?: number }) => band.checksum), sums = (after.bands ?? []).map((band: { checksum?: number }) => band.checksum);
  if (JSON.stringify(before) !== JSON.stringify(sums)) throw new JobError('SIDECAR_VERIFY_FAILED', 'Embedding the sidecars changed pixel values; the file was not accepted.');
  const names = used.map(sidecar => sidecar.name).join(', ');
  const ignored = sidecars.filter(sidecar => sidecar.type === 'overview').map(sidecar => sidecar.name);
  return {
    at: new Date().toISOString(), pixelsUnchanged: true, checksum: { before: before[0], after: sums[0] },
    operations: [`embedded sidecars ${names}${prj ? ' (CRS from .prj)' : ''}${ignored.length ? `; ignored ${ignored.join(', ')} (overviews are rebuilt)` : ''}`],
  };
}

// ---- ZIP archives ---------------------------------------------------------------
export interface ArchiveLimits { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number }
export interface ArchiveListing { zip: ZipFile; entries: { entry: Entry; path: string }[]; totalBytes: number }

/** Reads the central directory with zip-slip, symlink, duplicate, size and ratio checks. Nothing is extracted. */
export async function listArchive(path: string, limits: ArchiveLimits, signal?: AbortSignal): Promise<ArchiveListing> {
  const zip = await openPromise(path, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true })
    .catch(() => { throw httpError(400, 'INVALID_ARCHIVE', 'The ZIP central directory could not be read.'); });
  try {
    if (zip.entryCount > limits.maxEntries) throw httpError(413, 'ARCHIVE_LIMIT', `The ZIP has ${zip.entryCount} entries; the limit is ${limits.maxEntries}.`);
    const entries: ArchiveListing['entries'] = [], seen = new Set<string>();
    let totalBytes = 0;
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      const name = entry.fileName;
      if (name.endsWith('/') || JUNK(name)) continue;
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (kind !== 0 && kind !== 0o100000) throw httpError(400, 'INVALID_ARCHIVE', `The ZIP contains a symlink or special file (${name.slice(0, 80)}).`);
      if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').includes('..')) throw httpError(400, 'INVALID_ARCHIVE', 'The ZIP contains an absolute or parent-relative path.');
      if (classifyName(name).kind === 'skip') { entries.push({ entry, path: name }); continue; }
      const key = name.toLowerCase();
      if (seen.has(key)) throw httpError(400, 'INVALID_ARCHIVE', `The ZIP contains ${name} twice.`);
      seen.add(key);
      if (entry.uncompressedSize > limits.maxEntryBytes) throw httpError(413, 'UPLOAD_LIMIT', `${name} exceeds the per-file size limit.`);
      // A tiny compressed entry that claims a huge size is a decompression bomb.
      if (entry.uncompressedSize > 256 * 1024 ** 2 && entry.uncompressedSize / Math.max(1, entry.compressedSize) > 200) throw httpError(400, 'INVALID_ARCHIVE', `${name} has an implausible compression ratio.`);
      totalBytes += entry.uncompressedSize;
      if (totalBytes > limits.maxTotalBytes) throw httpError(413, 'GROUP_TOO_LARGE', 'The extracted files would exceed the total size limit of the group.');
      entries.push({ entry, path: name });
    }
    return { zip, entries, totalBytes };
  } catch (error) {
    zip.close();
    // yauzl rejects unsafe names (absolute, '..', backslashes) and corrupt records while iterating.
    if (error instanceof JobError || (error instanceof Error && error.name === 'AbortError')) throw error;
    throw httpError(400, 'INVALID_ARCHIVE', `The ZIP is invalid or unsafe: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Extracts one entry to `target`, verifying its CRC-32 and declared size. */
export async function extractEntry(zip: ZipFile, entry: Entry, target: string, signal?: AbortSignal) {
  let checksum = 0, size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _encoding, callback) { checksum = crc32(chunk, checksum); size += chunk.length; callback(null, chunk); },
    flush(callback) { callback(checksum === entry.crc32 && size === entry.uncompressedSize ? undefined : new JobError('INVALID_ARCHIVE', `${entry.fileName} failed its ZIP integrity check.`)); },
  });
  await pipeline(await zip.openReadStreamPromise(entry), check, createWriteStream(target, { flags: 'wx' }), { signal });
  return size;
}
