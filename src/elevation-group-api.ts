import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readdirSync } from 'node:fs';
import { copyFile, link, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { addAbortSignal, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import type { Jobs } from './jobs.js';
import { checkDisk } from './resources.js';
import { JobError, parseOptions, type Job } from './types.js';
import { ElevationGroups, type FileOrigin, type GroupFile, type GroupRow } from './elevation-group-store.js';
import { ELEVATION_KINDS, bboxIntersects, buildSubset, httpError, inspectGroupSource, parseBbox, parseManifest, parseSubsetSize, planGroup, type ElevationKind, type GroupManifest, type KindPlan, type SourceDiagnosis, type SubsetLayer } from './elevation-group.js';
import { parsePrepRequest, prepareSource, type PrepRecord } from './elevation-prep.js';
import { bundle, classifyName, embedSidecars, extractEntry, listArchive, sidecarFor, type SidecarType } from './elevation-ingest.js';
import { s3Fetch, s3List, type ResolvedS3Access } from './storage.js';
import { terrainGrid } from './elevation.js';
import { blockCog, buildVrt, gdalVersion, tileTouches, vrtTerrainTile } from './elevation-vrt.js';
import { RESAMPLING, type Resampling } from './elevation-prep.js';
import { inspect } from './inspect.js';
import { registerElevationAreaRoutes, type SubsetRunner } from './elevation-area-api.js';
import { registerProcessedResults } from './processed-results.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const groupDirectory = (id: string) => join(config.data, 'elevation-groups', id);
export const groupSourcePath = (id: string, fileId: string) => join(groupDirectory(id), 'sources', `${fileId}.tif`);
/** The bytes as first uploaded, kept once a preparation step replaces the source. */
const groupRawPath = (id: string, fileId: string) => join(groupDirectory(id), 'raw', `${fileId}.tif`);
const sidecarDirectory = (id: string, fileId: string) => join(groupDirectory(id), 'sidecars', fileId);
const linkOrCopy = async (from: string, to: string) => { try { await link(from, to); } catch { await copyFile(from, to); } };

function validName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\x00-\x1f\x7f]/.test(value)) throw httpError(400, 'INVALID_INPUT', 'Group name must be 1–100 printable characters.');
  return value.trim();
}
function validFilenames(value: unknown, existing = 0) {
  if (!Array.isArray(value) || !value.length) throw httpError(400, 'INVALID_INPUT', 'files must list at least one GeoTIFF filename.');
  if (value.length + existing > config.elevationGroupMaxFiles) throw httpError(413, 'GROUP_FILE_LIMIT', `A group can hold at most ${config.elevationGroupMaxFiles} files.`);
  return value.map(entry => {
    const name = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? (entry as { filename?: unknown }).filename : undefined;
    if (typeof name !== 'string' || !name || name.length > 200 || /[\\/\x00-\x1f]/.test(name) || !/\.(tif|tiff)$/i.test(name)) throw httpError(400, 'INVALID_INPUT', `Invalid GeoTIFF filename: ${String(name).slice(0, 60)}. Use .tif or .tiff names without paths.`);
    return name;
  });
}

type Status = 'DRAFT' | 'QUEUED' | 'PUBLISHING' | 'READY' | 'FAILED' | 'CANCELLED';
function groupStatus(group: GroupRow, job: Job | undefined): Status {
  if (!group.jobId) return 'DRAFT';
  if (!job) return 'FAILED';
  return job.status === 'QUEUED' ? 'QUEUED' : job.status === 'RUNNING' ? 'PUBLISHING' : job.status === 'SUCCEEDED' ? 'READY' : job.status;
}
function publicInspection(file: GroupFile) {
  const info = file.inspection;
  if (!info) return null;
  return {
    driver: info.driver, cog: info.cog, width: info.width, height: info.height, pixelSize: info.pixelSize, bounds: info.bounds,
    crs: { horizontal: info.horizontalCrs.name, id: info.horizontalCrs.id, vertical: info.verticalCrs },
    dataType: info.dataType, noData: info.noData, scale: info.scale, offset: info.offset, bandUnit: info.bandUnit, mask: info.mask,
    metadata: { unit: info.metadataUnit ?? null, heightReference: info.metadataHeightReference ?? null, verticalDatum: info.metadataVerticalDatum ?? null },
    warnings: info.warnings,
  };
}
function publicFile(groupId: string, file: GroupFile) {
  return {
    fileId: file.fileId, filename: file.filename, position: file.position, state: file.state, size: file.size, sha256: file.sha256, code: file.code, error: file.error,
    inspection: publicInspection(file), diagnosis: file.diagnosis, prepared: file.prepared, hasOriginal: existsSync(groupRawPath(groupId, file.fileId)), origin: file.origin,
    pendingSidecars: existsSync(sidecarDirectory(groupId, file.fileId)) ? readdirSync(sidecarDirectory(groupId, file.fileId)).filter(name => !name.startsWith('.')) : [],
    uploadUrl: `/api/elevation-groups/${groupId}/files/${file.fileId}`, prepareUrl: `/api/elevation-groups/${groupId}/files/${file.fileId}/prepare`, resetUrl: `/api/elevation-groups/${groupId}/files/${file.fileId}/reset`,
  };
}
const sha256File = async (path: string) => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(); } }));
  return hash.digest('hex');
};
/** Native web-map zoom of a layer, measured like inspect() does from its WGS84 footprint and pixel grid. */
function nativeZoom(bounds: number[], width: number, height: number) {
  const distance = (a: number[], b: number[]) => {
    const lat1 = a[1]! * Math.PI / 180, lat2 = b[1]! * Math.PI / 180, dlat = lat2 - lat1, dlon = (b[0]! - a[0]!) * Math.PI / 180;
    const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
    return 2 * 6378137 * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  const [w, s, e, n] = bounds as [number, number, number, number];
  const resolution = Math.min(distance([w, n], [w, s]) / height, distance([w, s], [e, s]) / width);
  return resolution > 0 && Number.isFinite(resolution) ? Math.max(0, Math.min(22, Math.ceil(Math.log2(156543.03392 / resolution)))) : null;
}
function unionBounds(list: number[][]) {
  if (!list.length) return null;
  return [Math.min(...list.map(b => b[0]!)), Math.min(...list.map(b => b[1]!)), Math.max(...list.map(b => b[2]!)), Math.max(...list.map(b => b[3]!))];
}
function publicPlan(plan: KindPlan) {
  const { crsWkt: _wkt, ...rest } = plan;
  return rest;
}

export function registerElevationGroupRoutes(app: FastifyInstance, jobs: Jobs, deps: {
  presentJob: (job: Job) => unknown;
  sendFileRange: (reply: FastifyReply, file: string, mime: string, range?: string) => Promise<unknown>;
  /** Resolves storage access for a request body (connectionId or a session-bound credentialId, plus bucket). */
  storageAccess: (req: FastifyRequest, body: Record<string, unknown>) => Promise<{ access: ResolvedS3Access; bucket: string }>;
}) {
  const groups = new ElevationGroups(jobs.db);
  const activeUploads = new Map<string, Set<string>>();
  const activeSubsets = new Map<symbol, { groupId: string; controller: AbortController; done: Promise<void> }>();
  let uploadCount = 0, prepCount = 0;
  const activePreps = new Map<string, AbortController>();
  interface PreviewKind { version: string; vrt: string; bounds: number[]; minzoom: number; maxzoom: number; scale: number; offset: number; factor: number; unit: string; heightReference: string | null; blocks: number }
  interface PreviewState { state: 'building' | 'ready' | 'failed'; done: number; total: number; error: string | null; resampling: Resampling; kinds: Partial<Record<ElevationKind, PreviewKind>>; controller: AbortController; finished: Promise<void> }
  const previews = new Map<string, PreviewState>();
  const imports = new Map<string, { label: string; total: number; finished: number; failed: number; controller: AbortController; done: Promise<void> }>();
  const readOnly = () => { if (config.production) throw new JobError('PRODUCTION_READ_ONLY', 'Elevation group uploads are disabled on the hosted production instance. Run TileO locally.'); };
  const uploading = (id: string) => (activeUploads.get(id)?.size ?? 0) > 0;
  const draftExpiry = () => Date.now() + config.elevationDraftHours * 3600_000;
  const findGroup = (id: string) => {
    const group = uuid.test(id) ? groups.get(id) : undefined;
    if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
    return group;
  };
  const findSlot = (groupId: string, id: string) => {
    const slot = uuid.test(id) ? groups.file(groupId, id) : undefined;
    if (!slot) throw new JobError('NOT_FOUND', 'Upload slot not found.');
    return slot;
  };
  const jobFor = (group: GroupRow) => group.jobId ? jobs.get(group.jobId) : undefined;

  function layersOf(group: GroupRow, job: Job | undefined, status: Status) {
    const base = `/api/elevation-groups/${group.id}/layers`;
    const built = status === 'READY' ? (job?.metadata?.layers as Record<string, Record<string, unknown>> | undefined) : undefined;
    const layers: Record<string, unknown> = {};
    for (const kind of ELEVATION_KINDS) {
      const plan = group.plan?.[kind];
      if (!plan) continue;
      const result = built?.[kind];
      layers[kind] = {
        kind, sourceCount: plan.sourceCount, fileIds: plan.fileIds, bounds: plan.bounds, nativeBounds: plan.nativeBounds,
        crs: { horizontal: plan.horizontalCrs.name, id: plan.horizontalCrs.id, vertical: plan.verticalCrs },
        resolution: plan.pixelSize, width: plan.width, height: plan.height, dataType: plan.dataType, noData: plan.noData, scale: plan.scale, offset: plan.offset,
        unit: plan.unit, heightReference: plan.heightReference, verticalDatum: plan.verticalDatum, coverageRatio: plan.coverageRatio,
        ...(result ? { minimum: result.minimum, maximum: result.maximum, validPercent: result.validPercent, bytes: result.bytes, verification: result.verification,
          preview: { crsWkt: (result.crs as { wkt?: string } | undefined)?.wkt, geoTransform: result.geoTransform } } : {}),
        links: { subset: `${base}/${kind}/subset`, cog: `${base}/${kind}/cog`, tiles: `${base}/${kind}/tiles` },
        ...(result ? { terrainZoom: (() => { const max = nativeZoom(plan.bounds, plan.width, plan.height); return max === null ? null : { min: Math.max(0, max - 8), max }; })() } : {}),
      };
    }
    return layers;
  }
  function outputView(kind: string, job: Job) {
    const links = `/api/jobs/${job.id}`;
    return {
      jobId: job.id, kind, format: job.options.elevationOutput, minZoom: job.options.minZoom, maxZoom: job.options.maxZoom, pmtiles: !!job.options.exportPmtiles,
      terrainNoDataHeight: job.options.terrainNoDataHeight, status: job.status, stage: job.stage, progress: job.progress, code: job.code, error: job.error, created: job.created,
      links: { job: links, tiles: `${links}/tiles/{z}/{x}/{y}`, tilejson: `${links}/tilejson`, mbtiles: `${links}/download?file=terrain`, ...(job.options.exportPmtiles ? { pmtiles: `${links}/download?file=pmtiles` } : {}) },
    };
  }
  function present(group: GroupRow, detail = true) {
    const job = jobFor(group), status = groupStatus(group, job);
    const files = groups.files(group.id);
    const parent = group.revisionOf ? groups.get(group.revisionOf) : undefined, newer = groups.latestRevisionOf(group.id);
    return {
      groupId: group.id, name: group.name, status, created: group.created, updated: group.updated,
      revision: group.revision, revisionOf: parent && !parent.deleting ? { groupId: parent.id, name: parent.name } : group.revisionOf ? { groupId: group.revisionOf, name: null } : null,
      supersededBy: newer ? { groupId: newer.id, name: newer.name, revision: newer.revision } : null,
      heldFiles: files.filter(file => file.state === 'HELD').length,
      preview: (() => { const state = previews.get(group.id); return state ? { state: state.state, done: state.done, total: state.total, error: state.error, resampling: state.resampling,
        kinds: Object.fromEntries(Object.entries(state.kinds).map(([kind, entry]) => [kind, { version: entry!.version, bounds: entry!.bounds, minzoom: entry!.minzoom, maxzoom: entry!.maxzoom, unit: entry!.unit, heightReference: entry!.heightReference, blocks: entry!.blocks, tiles: `/api/elevation-groups/${group.id}/preview/${kind}/${entry!.version}/{z}/{x}/{y}` }])) } : null; })(),
      importing: (() => { const state = imports.get(group.id); return state ? { label: state.label, total: state.total, finished: state.finished, failed: state.failed } : null; })(),
      outputs: groups.outputs(group.id).map(output => ({ output, job: jobs.get(output.jobId) })).filter(entry => entry.job).map(({ output, job }) => outputView(output.kind, job!)),
      expiresAt: group.expires ? new Date(group.expires).toISOString() : null,
      jobId: group.jobId, kinds: ELEVATION_KINDS.filter(kind => group.plan?.[kind]),
      fileCount: files.length, readyFiles: files.filter(file => file.state === 'READY').length,
      job: job ? { status: job.status, stage: job.stage, progress: job.progress, code: job.code, error: job.error, attempt: job.attempt } : null,
      ...(detail ? { files: files.map(file => publicFile(group.id, file)), manifest: group.manifest, seed: group.jobId ? null : group.seed, layers: layersOf(group, job, status) } : { bounds: unionBounds(Object.values(group.plan ?? {}).map(plan => plan!.bounds)) }),
    };
  }

  // Deletion owns every artefact of a group: sources, staging, publish job,
  // per-attempt logs/scratch and the published output directory.
  async function destroy(group: GroupRow) {
    groups.markDeleting(group.id);
    const preview = previews.get(group.id);
    if (preview) { preview.controller.abort(httpError(404, 'NOT_FOUND', 'The elevation group was deleted.')); await preview.finished.catch(() => undefined); previews.delete(group.id); }
    const running = imports.get(group.id);
    if (running) { running.controller.abort(httpError(404, 'NOT_FOUND', 'The elevation group was deleted.')); await running.done.catch(() => undefined); }
    const pending = [...activeSubsets.values()].filter(entry => entry.groupId === group.id);
    for (const entry of pending) entry.controller.abort(httpError(404, 'NOT_FOUND', 'The elevation group was deleted.'));
    await Promise.all(pending.map(entry => entry.done));
    const job = jobFor(group);
    if (job) {
      jobs.remove(job.id);
      const removals = [rm(join(config.data, 'output', job.output ?? `${job.id}-${job.attempt}-elevation-group`), { recursive: true, force: true })];
      for (let attempt = 1; attempt <= Math.max(1, job.attempt); attempt++) {
        removals.push(rm(join(config.data, 'logs', `${job.id}-${attempt}.log`), { force: true }), rm(join(config.data, 'scratch', `${job.id}-${attempt}`), { recursive: true, force: true }));
      }
      await Promise.all(removals);
    }
    await rm(groupDirectory(group.id), { recursive: true, force: true, maxRetries: 3 });
    groups.remove(group.id);
  }

  app.post('/api/elevation-groups', async (req, reply) => {
    readOnly();
    const body = (req.body ?? {}) as Record<string, unknown>;
    // An empty file list starts a draft that is filled from a ZIP or an S3 prefix.
    const name = validName(body.name), filenames = Array.isArray(body.files) && !body.files.length ? [] : validFilenames(body.files);
    const group = groups.create(name, filenames, draftExpiry());
    await mkdir(join(groupDirectory(group.id), 'sources'), { recursive: true });
    reply.code(201);
    return present(group);
  });
  app.get<{ Querystring: { page?: string; pageSize?: string } }>('/api/elevation-groups', async req => {
    const page = req.query.page === undefined ? 1 : Number(req.query.page), pageSize = req.query.pageSize === undefined ? 20 : Number(req.query.pageSize);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw httpError(400, 'INVALID_INPUT', 'page must be ≥ 1 and pageSize 1–100.');
    const { total, rows } = groups.list(pageSize, (page - 1) * pageSize);
    return { groups: rows.map(group => present(group, false)), page, pageSize, total };
  });
  app.get<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId', async req => present(findGroup(req.params.groupId)));
  app.post<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId/files', async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId);
    if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; its sources can no longer change.');
    const filenames = validFilenames(((req.body ?? {}) as Record<string, unknown>).files, groups.files(group.id).length);
    groups.addSlots(group.id, filenames);
    groups.extendDraft(group.id, draftExpiry());
    reply.code(201);
    return present(groups.get(group.id)!);
  });
  app.delete<{ Params: { groupId: string; fileId: string } }>('/api/elevation-groups/:groupId/files/:fileId', async req => {
    const group = findGroup(req.params.groupId);
    const { fileId } = findSlot(group.id, req.params.fileId);
    if (activeUploads.get(group.id)?.has(fileId)) throw httpError(409, 'UPLOAD_ACTIVE', 'This file is still uploading.');
    if (activePreps.has(`${group.id}/${fileId}`)) throw httpError(409, 'PREP_ACTIVE', 'This file is being prepared. Wait for it to finish.');
    const file = groups.removeFile(group.id, fileId);
    await rm(groupSourcePath(group.id, file.fileId), { force: true }); await rm(groupRawPath(group.id, file.fileId), { force: true });
    await rm(sidecarDirectory(group.id, file.fileId), { recursive: true, force: true });
    return present(groups.get(group.id)!);
  });

  // ---- Ingestion -------------------------------------------------------------------
  // Every path (browser upload, ZIP entry, S3 object) ends here: sidecars are
  // embedded into a self-contained GeoTIFF, the result is inspected, and the
  // slot becomes READY, HELD (repairable) or REJECTED.
  const claim = (groupId: string, fileId: string) => { const set = activeUploads.get(groupId) ?? new Set<string>(); set.add(fileId); activeUploads.set(groupId, set); return () => { set.delete(fileId); if (!set.size) activeUploads.delete(groupId); }; };
  async function pendingSidecars(groupId: string, fileId: string) {
    const directory = sidecarDirectory(groupId, fileId);
    const names = await readdir(directory).catch(() => [] as string[]);
    return names.map(name => ({ path: join(directory, name), name, type: classifyName(name).type! })).filter(sidecar => sidecar.type);
  }
  async function ingestStaged(group: GroupRow, fileId: string, filename: string, staging: string, staged: string, size: number, sha256: string, sidecars: { path: string; name: string; type: SidecarType }[], origin: FileOrigin | null, signal?: AbortSignal): Promise<{ status: 200 | 422; body: unknown }> {
    const timer = AbortSignal.timeout(config.elevationInspectSeconds * 1000);
    const execution = { signal: signal ? AbortSignal.any([signal, timer]) : timer, timeoutMs: config.elevationInspectSeconds * 1000, log: join(staging, 'inspect.log') };
    const reject = (code: string, message: string) => {
      groups.failUpload(group.id, fileId, code, message, true);
      if (origin) groups.setOrigin(group.id, fileId, origin);
      return { status: 422 as const, body: { error: { code, message: `${filename}: ${message}`, fileId, filename } } };
    };
    let path = staged, record: PrepRecord | null = null;
    if (sidecars.length) {
      try { record = await embedSidecars(staged, sidecars, staging, join(staging, 'embedded.tif'), execution); }
      catch (error) { return reject(error instanceof JobError && error.code !== 'TOOL_FAILED' ? error.code : 'SIDECAR_FAILED', error instanceof JobError && error.code !== 'TOOL_FAILED' ? error.message : 'GDAL could not combine the GeoTIFF with its sidecars.'); }
      if (record) { path = join(staging, 'embedded.tif'); size = (await stat(path)).size; sha256 = await sha256File(path); }
    }
    let inspection;
    try { inspection = await inspectGroupSource(path, execution); }
    catch (error) {
      const timedOut = timer.aborted || (error instanceof JobError && error.code === 'TIMEOUT');
      if (signal?.aborted) throw signal.reason;
      const e = timedOut ? new JobError('INSPECTION_TIMEOUT', `Inspection exceeded ${config.elevationInspectSeconds} s.`) : error instanceof JobError ? error : new JobError('INSPECTION_FAILED', 'The file could not be inspected.');
      const held = !timedOut && error instanceof JobError ? error as JobError & { holdable?: boolean; diagnosis?: SourceDiagnosis } : undefined;
      if (!held?.holdable || !held.diagnosis) return reject(e.code, e.message);
      // Keep the bytes so the console can assign a CRS or pick a band without a new transfer.
      await mkdir(join(groupDirectory(group.id), 'sources'), { recursive: true });
      await rename(path, groupSourcePath(group.id, fileId)); await rm(groupRawPath(group.id, fileId), { force: true });
      groups.holdUpload(group.id, fileId, `${fileId}.tif`, size, sha256, held.code, held.message, held.diagnosis);
    }
    if (inspection) {
      const handle = await open(path, 'r+'); try { await handle.sync(); } finally { await handle.close(); }
      await mkdir(join(groupDirectory(group.id), 'sources'), { recursive: true });
      await rename(path, groupSourcePath(group.id, fileId)); await rm(groupRawPath(group.id, fileId), { force: true });
      groups.completeUpload(group.id, fileId, `${fileId}.tif`, size, sha256, inspection);
    }
    if (record) groups.appendPrepared(group.id, fileId, record);
    if (origin) groups.setOrigin(group.id, fileId, { ...origin, ...(sidecars.length ? { sidecars: sidecars.map(sidecar => sidecar.name) } : {}) });
    await rm(sidecarDirectory(group.id, fileId), { recursive: true, force: true });
    groups.extendDraft(group.id, draftExpiry());
    return { status: 200, body: { file: publicFile(group.id, groups.file(group.id, fileId)!) } };
  }

  // Sidecars (.tfw, .prj, .aux.xml, .msk, .ovr) for a slot are sent before its raster.
  app.put<{ Params: { groupId: string; fileId: string; name: string } }>('/api/elevation-groups/:groupId/files/:fileId/sidecars/:name', { bodyLimit: config.uploadBytes }, async req => {
    readOnly();
    const group = findGroup(req.params.groupId);
    const slot = findSlot(group.id, req.params.fileId);
    if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; its sources can no longer change.');
    if (activeUploads.get(group.id)?.has(slot.fileId)) throw httpError(409, 'UPLOAD_ACTIVE', `${slot.filename} is uploading; send its sidecars first.`);
    const name = req.params.name;
    sidecarFor(slot.filename, name);
    if (!(req.body instanceof Readable)) throw httpError(400, 'INVALID_INPUT', 'Send the sidecar as application/octet-stream.');
    const directory = sidecarDirectory(group.id, slot.fileId), temp = join(directory, `.${randomUUID()}`);
    const target = resolve(directory, name);
    if (!target.startsWith(resolve(directory) + sep)) throw httpError(400, 'INVALID_SIDECAR', 'The sidecar path is outside the upload slot.');
    await mkdir(directory, { recursive: true });
    await checkDisk(Number(req.headers['content-length'] ?? 0));
    try { await pipeline(req.body, createWriteStream(temp, { flags: 'wx' })); await rename(temp, target); }
    finally { await rm(temp, { force: true }); }
    return { fileId: slot.fileId, sidecars: (await pendingSidecars(group.id, slot.fileId)).map(sidecar => sidecar.name) };
  });

  app.post<{ Params: { groupId: string; fileId: string } }>('/api/elevation-groups/:groupId/files/:fileId', { bodyLimit: config.uploadBytes }, async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId);
    const slot = findSlot(group.id, req.params.fileId);
    const { fileId } = slot;
    if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; its sources can no longer change.');
    if (activeUploads.get(group.id)?.has(fileId)) throw httpError(409, 'UPLOAD_ACTIVE', `${slot.filename} is already uploading.`);
    if (!(req.body instanceof Readable)) throw httpError(400, 'INVALID_INPUT', 'Send the file as application/octet-stream.');
    if (uploadCount >= 2) throw new JobError('UPLOAD_BUSY', 'Two uploads are already in progress. Retry this file shortly.');
    const length = Number(req.headers['content-length'] ?? 0);
    if (length > config.uploadBytes) throw new JobError('UPLOAD_LIMIT', `${slot.filename} exceeds the per-file upload limit.`);
    const otherBytes = groups.files(group.id).filter(file => file.fileId !== fileId && file.state === 'READY').reduce((sum, file) => sum + (file.size ?? 0), 0);
    if (otherBytes + length > config.elevationGroupBytes) throw httpError(413, 'GROUP_TOO_LARGE', 'This file would exceed the total size limit of the group.');
    groups.beginUpload(group.id, fileId);
    const release = claim(group.id, fileId);
    uploadCount++;
    const staging = join(groupDirectory(group.id), 'staging', randomUUID());
    const staged = join(staging, 'source.tif');
    const controller = new AbortController();
    let size = 0, nextDiskCheck = 0, settled = false;
    const hash = createHash('sha256');
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length; hash.update(chunk);
      if (size > config.uploadBytes) { callback(new JobError('UPLOAD_LIMIT', 'The upload exceeds the per-file size limit.')); return; }
      if (otherBytes + size > config.elevationGroupBytes) { callback(httpError(413, 'GROUP_TOO_LARGE', 'The upload exceeds the total size limit of the group.')); return; }
      if (size >= nextDiskCheck) { nextDiskCheck = size + 64 * 1024 ** 2; checkDisk().then(() => callback(null, chunk), callback); }
      else callback(null, chunk);
    } });
    try {
      req.raw.once('aborted', () => controller.abort(new JobError('UPLOAD_INTERRUPTED', 'The upload was interrupted.')));
      req.raw.setTimeout?.(120000, () => req.raw.destroy(new Error('Upload stalled.')));
      await checkDisk(length);
      await mkdir(staging, { recursive: true });
      try { await pipeline(req.body, meter, createWriteStream(staged, { flags: 'wx' })); }
      catch (error) {
        const e = error instanceof JobError ? error : new JobError('UPLOAD_INTERRUPTED', 'The upload was interrupted. Send the file again.');
        groups.failUpload(group.id, fileId, e.code, e.message, false); settled = true; throw e;
      }
      if (!size || (length && size !== length)) { groups.failUpload(group.id, fileId, 'UPLOAD_INCOMPLETE', 'The upload was empty or incomplete. Send the file again.', false); settled = true; throw httpError(400, 'UPLOAD_INCOMPLETE', `${slot.filename}: the upload was empty or incomplete.`); }
      const sidecars = await pendingSidecars(group.id, fileId);
      const result = await ingestStaged(group, fileId, slot.filename, staging, staged, size, hash.digest('hex'), sidecars, { kind: 'upload' }, controller.signal);
      settled = true;
      reply.code(result.status);
      return result.body;
    } finally {
      if (!settled) groups.failUpload(group.id, fileId, 'UPLOAD_FAILED', 'The upload did not complete. Send the file again.', false);
      uploadCount--; release();
      req.raw.setTimeout?.(0);
      await rm(staging, { recursive: true, force: true });
    }
  });

  // ---- Background imports (ZIP archives and S3 prefixes) ----------------------------
  interface ImportTask { fileId: string; filename: string; fetch: (staging: string, signal: AbortSignal) => Promise<{ raster: string; size: number; sha256: string; sidecars: { path: string; name: string; type: SidecarType }[]; origin: FileOrigin }> }
  function startImport(group: GroupRow, label: string, tasks: ImportTask[], cleanup: () => Promise<void>) {
    const controller = new AbortController();
    const state = { label, total: tasks.length, finished: 0, failed: 0, controller, done: Promise.resolve() };
    const queue = [...tasks];
    // Every slot is claimed up front, so publish and delete wait for the whole import.
    const releases = new Map(tasks.map(task => [task.fileId, claim(group.id, task.fileId)]));
    for (const task of tasks) groups.beginUpload(group.id, task.fileId);
    const lane = async () => {
      for (let task = queue.shift(); task; task = queue.shift()) {
        const staging = join(groupDirectory(group.id), 'staging', `${task.fileId}-${randomUUID()}`);
        try {
          controller.signal.throwIfAborted();
          await mkdir(staging, { recursive: true });
          const fetched = await task.fetch(staging, controller.signal);
          const result = await ingestStaged(group, task.fileId, task.filename, staging, fetched.raster, fetched.size, fetched.sha256, fetched.sidecars, fetched.origin, controller.signal);
          if (result.status !== 200) state.failed++;
        } catch (error) {
          state.failed++;
          const e = error instanceof JobError ? error : new JobError('IMPORT_FAILED', error instanceof Error ? error.message : String(error));
          if (groups.file(group.id, task.fileId)) groups.failUpload(group.id, task.fileId, e.code, `${e.message} Import it again or remove it.`, false);
        } finally {
          state.finished++;
          releases.get(task.fileId)!();
          await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    };
    state.done = Promise.all([lane(), lane()]).then(() => undefined).finally(async () => {
      for (const release of releases.values()) release();
      await cleanup().catch(error => app.log.error(error));
      imports.delete(group.id);
    });
    imports.set(group.id, state);
    return state;
  }
  const ensureCapacity = (group: GroupRow, count: number, bytes: number) => {
    const files = groups.files(group.id);
    if (files.length + count > config.elevationGroupMaxFiles) throw httpError(413, 'GROUP_FILE_LIMIT', `This adds ${count} GeoTIFFs to ${files.length}; a group can hold at most ${config.elevationGroupMaxFiles}. Split the area into several groups.`);
    const existing = files.filter(file => file.state === 'READY' || file.state === 'HELD').reduce((sum, file) => sum + (file.size ?? 0), 0);
    if (existing + bytes > config.elevationGroupBytes) throw httpError(413, 'GROUP_TOO_LARGE', 'The files would exceed the total size limit of the group.');
  };
  const draftOnly = (group: GroupRow) => {
    if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; revise it to add files.');
    if (imports.has(group.id)) throw httpError(409, 'IMPORT_ACTIVE', 'An import into this group is still running.');
  };

  // ZIP: GeoTIFFs with optional sidecars, in any folder layout.
  app.post<{ Params: { groupId: string }; Querystring: { filename?: string } }>('/api/elevation-groups/:groupId/archive', { bodyLimit: config.elevationGroupBytes }, async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId);
    draftOnly(group);
    if (!(req.body instanceof Readable)) throw httpError(400, 'INVALID_INPUT', 'Send the ZIP as application/octet-stream.');
    const archiveName = String(req.query.filename ?? 'archive.zip').replace(/[\\/\x00-\x1f]/g, '').slice(0, 200) || 'archive.zip';
    const directory = join(groupDirectory(group.id), 'imports'), zipPath = join(directory, `${randomUUID()}.zip`);
    await mkdir(directory, { recursive: true });
    let size = 0, nextDiskCheck = 0, handedOver = false;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > config.elevationGroupBytes) { callback(httpError(413, 'GROUP_TOO_LARGE', 'The ZIP exceeds the total size limit of the group.')); return; }
      if (size >= nextDiskCheck) { nextDiskCheck = size + 64 * 1024 ** 2; checkDisk().then(() => callback(null, chunk), callback); }
      else callback(null, chunk);
    } });
    let listing: Awaited<ReturnType<typeof listArchive>> | undefined;
    try {
      req.raw.setTimeout?.(120000, () => req.raw.destroy(new Error('Upload stalled.')));
      await checkDisk(Number(req.headers['content-length'] ?? 0) * 2);
      await pipeline(req.body, meter, createWriteStream(zipPath, { flags: 'wx' }));
      listing = await listArchive(zipPath, { maxEntries: config.elevationGroupMaxFiles * 8 + 1000, maxEntryBytes: config.uploadBytes, maxTotalBytes: config.elevationGroupBytes });
      const { bundles, skipped } = bundle(listing.entries.map(item => ({ item: item.entry, path: item.path })));
      if (!bundles.length) throw httpError(400, 'NO_GEOTIFFS', `The ZIP contains no .tif or .tiff files${skipped.length ? ` (skipped: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ', …' : ''})` : ''}.`);
      ensureCapacity(group, bundles.length, bundles.reduce((sum, b) => sum + b.raster.uncompressedSize + b.sidecars.reduce((s, c) => s + c.item.uncompressedSize, 0), 0));
      await checkDisk(listing.totalBytes);
      const fileIds = groups.addSlots(group.id, bundles.map(b => b.rasterName), bundles.map(b => ({ kind: 'zip', archive: archiveName, entry: b.raster.fileName })));
      const zip = listing.zip;
      const tasks: ImportTask[] = bundles.map((b, i) => ({
        fileId: fileIds[i]!, filename: b.rasterName,
        fetch: async (staging, signal) => {
          const raster = join(staging, 'source.tif');
          const rasterSize = await extractEntry(zip, b.raster, raster, signal);
          const sidecars = [];
          for (const [index, sidecar] of b.sidecars.entries()) { const path = join(staging, `sidecar-${index}`); await extractEntry(zip, sidecar.item, path, signal); sidecars.push({ path, name: sidecar.name, type: sidecar.type }); }
          return { raster, size: rasterSize, sha256: await sha256File(raster), sidecars, origin: { kind: 'zip', archive: archiveName, entry: b.raster.fileName } };
        },
      }));
      handedOver = true;
      startImport(group, `ZIP ${archiveName}`, tasks, async () => { zip.close(); await rm(zipPath, { force: true }); });
      groups.extendDraft(group.id, draftExpiry());
      reply.code(202);
      return { ...present(groups.get(group.id)!), import: { source: 'zip', rasters: bundles.length, sidecars: bundles.reduce((sum, b) => sum + b.sidecars.length, 0), skipped } };
    } finally {
      req.raw.setTimeout?.(0);
      if (!handedOver) { listing?.zip.close(); await rm(zipPath, { force: true }); }
    }
  });

  // S3 / MinIO prefix: list (dryRun) or import every GeoTIFF with its sidecars.
  app.post<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId/import/s3', async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId);
    draftOnly(group);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const prefix = typeof body.prefix === 'string' ? body.prefix.trim().replace(/^\/+/, '') : '';
    const { access, bucket } = await deps.storageAccess(req, body);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(new JobError('TIMEOUT', 'Listing the prefix exceeded its deadline.')), config.remoteInspectSeconds * 1000);
    const objects: { key: string; size: number; etag: string }[] = [];
    try {
      let token: string | undefined;
      const cap = config.elevationGroupMaxFiles * 8 + 1000;
      do {
        const page = await s3List(access, bucket, prefix, { ...(token ? { continuationToken: token } : {}), signal: controller.signal });
        objects.push(...page.objects.filter(object => !object.key.endsWith('/')));
        token = page.next ?? undefined;
        if (objects.length > cap) throw httpError(413, 'ARCHIVE_LIMIT', `The prefix holds more than ${cap} objects. Choose a narrower prefix.`);
      } while (token);
    } finally { clearTimeout(timer); }
    const { bundles, skipped } = bundle(objects.map(object => ({ item: object, path: object.key })));
    const bytes = bundles.reduce((sum, b) => sum + b.raster.size + b.sidecars.reduce((s, c) => s + c.item.size, 0), 0);
    const summary = { source: 's3', bucket, prefix, rasters: bundles.length, sidecars: bundles.reduce((sum, b) => sum + b.sidecars.length, 0), totalBytes: bytes, skipped: skipped.slice(0, 200),
      files: bundles.slice(0, 500).map(b => ({ key: b.raster.key, size: b.raster.size, sidecars: b.sidecars.map(s => s.name) })) };
    if (body.dryRun === true) return summary;
    if (!bundles.length) throw httpError(400, 'NO_GEOTIFFS', `No .tif or .tiff objects under s3://${bucket}/${prefix}.`);
    const tooBig = bundles.find(b => b.raster.size > config.uploadBytes);
    if (tooBig) throw httpError(413, 'UPLOAD_LIMIT', `${tooBig.raster.key} exceeds the per-file size limit.`);
    ensureCapacity(group, bundles.length, bytes);
    const fileIds = groups.addSlots(group.id, bundles.map(b => b.rasterName), bundles.map(b => ({ kind: 's3', bucket, key: b.raster.key, etag: b.raster.etag, size: b.raster.size })));
    const download = async (key: string, etag: string, expected: number, target: string, signal: AbortSignal) => {
      const response = await s3Fetch(access, bucket, key, { ...(etag ? { etag } : {}), signal });
      if (!response.body) throw new JobError('STORAGE_REQUEST_FAILED', `S3 returned no body for ${key}.`);
      let size = 0;
      const hash = createHash('sha256');
      const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) { size += chunk.length; hash.update(chunk); callback(size > config.uploadBytes ? new JobError('UPLOAD_LIMIT', `${key} exceeds the per-file size limit.`) : null, chunk); } });
      await checkDisk(expected);
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), meter, createWriteStream(target, { flags: 'wx' }), { signal });
      if (size !== expected) throw new JobError('STORAGE_OBJECT_CHANGED', `${key} changed while it was imported.`);
      return { size, sha256: hash.digest('hex') };
    };
    const tasks: ImportTask[] = bundles.map((b, i) => ({
      fileId: fileIds[i]!, filename: b.rasterName,
      fetch: async (staging, signal) => {
        const raster = join(staging, 'source.tif');
        const { size, sha256 } = await download(b.raster.key, b.raster.etag, b.raster.size, raster, signal);
        const sidecars = [];
        for (const [index, sidecar] of b.sidecars.entries()) { const path = join(staging, `sidecar-${index}`); await download(sidecar.item.key, sidecar.item.etag, sidecar.item.size, path, signal); sidecars.push({ path, name: sidecar.name, type: sidecar.type }); }
        return { raster, size, sha256, sidecars, origin: { kind: 's3', bucket, key: b.raster.key, etag: b.raster.etag, size: b.raster.size } };
      },
    }));
    startImport(group, `s3://${bucket}/${prefix}`, tasks, async () => undefined);
    groups.extendDraft(group.id, draftExpiry());
    reply.code(202);
    return { ...present(groups.get(group.id)!), import: summary };
  });

  const planFor = (group: GroupRow, body: unknown) => {
    const manifest = parseManifest(body);
    return { manifest, plan: planGroup(manifest, groups.files(group.id)) };
  };
  const planResponse = (plan: ReturnType<typeof planGroup>) => ({
    ok: plan.ok, issues: plan.issues, totalBytes: plan.totalBytes, estimatedScratchBytes: plan.estimatedBytes, manifestHash: plan.hash,
    layers: Object.fromEntries(Object.entries(plan.layers).map(([kind, layer]) => [kind, publicPlan(layer!)])),
  });
  app.post<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId/plan', async req => {
    const group = findGroup(req.params.groupId);
    const { plan } = planFor(group, req.body);
    return planResponse(plan);
  });
  const busy = (id: string) => uploading(id) || imports.has(id) || previews.get(id)?.state === 'building' || [...activePreps.keys()].some(key => key.startsWith(`${id}/`));
  /** Plans, validates and freezes a group, enqueuing its publish job once. */
  function publish(group: GroupRow, body: unknown): { status: number; body: unknown } {
    const { manifest, plan } = planFor(group, body);
    if (group.jobId && group.manifestHash === plan.hash) return { status: 202, body: { ...present(group), created: false } };
    if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group was already published with a different manifest. Revise it to change sources or priority.');
    if (busy(group.id)) throw httpError(409, 'UPLOAD_ACTIVE', 'Wait until every upload and preparation step has finished before publishing.');
    if (!plan.ok) return { status: 422, body: { error: { code: 'GROUP_VALIDATION_FAILED', message: plan.issues.map(issue => issue.message).slice(0, 3).join(' ') + (plan.issues.length > 3 ? ` (+${plan.issues.length - 3} more)` : ''), issues: plan.issues } } };
    const result = groups.freeze(group.id, manifest, plan.hash, plan.layers as Record<string, KindPlan>, () => jobs.enqueue({
      id: randomUUID(), filename: `${group.name} · elevation group`, input: `elevation-group-${group.id}`, sha256: plan.hash, size: plan.totalBytes,
      options: { ...parseOptions({}), pipeline: 'elevation-group', elevationGroupId: group.id, tileFormat: 'png' },
    }), () => {
      // Re-validate inside the write transaction: no slot may have changed or
      // started uploading since the plan was computed.
      if (busy(group.id)) throw httpError(409, 'UPLOAD_ACTIVE', 'Wait until every upload and preparation step has finished before publishing.');
      const fresh = planGroup(manifest, groups.files(group.id));
      if (!fresh.ok || fresh.hash !== plan.hash) throw httpError(409, 'GROUP_CHANGED', 'The group files changed while publishing. Review the plan and publish again.');
    });
    return { status: 202, body: { ...present(groups.get(group.id)!), created: result.created } };
  }
  app.post<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId/publish', async (req, reply) => {
    readOnly();
    const result = publish(findGroup(req.params.groupId), req.body);
    reply.code(result.status);
    return result.body;
  });

  // Revisions: a published group stays immutable (its COGs remain served); a
  // revision is a new draft that starts from the same stored sources, kinds,
  // priority and declarations. With publish=true it is rebuilt immediately.
  app.post<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId/revise', async (req, reply) => {
    readOnly();
    const source = findGroup(req.params.groupId);
    if (!source.jobId || !source.manifest) throw httpError(409, 'GROUP_NOT_PUBLISHED', 'Only a published group can be revised; keep editing the draft instead.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Number after the newest existing revision so repeated revisions of one group stay distinct.
    const next = Math.max(source.revision, groups.latestRevisionOf(source.id)?.revision ?? 0) + 1;
    const base = source.name.replace(/\s+\(rev \d+\)$/, '');
    const name = body.name === undefined ? `${base} (rev ${next})`.slice(0, 100) : validName(body.name);
    const files = groups.files(source.id).filter(file => file.state === 'READY' && file.stored);
    if (!files.length) throw httpError(409, 'GROUP_EMPTY', 'The group has no stored sources to revise.');
    const total = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
    let copied = 0;
    const revision = groups.createRevision(source, name, files, draftExpiry(), next);
    try {
      await mkdir(join(groupDirectory(revision.id), 'sources'), { recursive: true });
      const fresh = groups.files(revision.id);
      for (const [index, file] of files.entries()) {
        const from = groupSourcePath(source.id, file.fileId), to = groupSourcePath(revision.id, fresh[index]!.fileId);
        // Hard links cost no space; frozen sources are never modified in place.
        try { await link(from, to); } catch { if (!copied) await checkDisk(total); await copyFile(from, to); copied++; }
        const cog = join(groupDirectory(source.id), 'cog', `${file.sha256}.cog.tif`);
        if (file.sha256 && existsSync(cog)) { await mkdir(join(groupDirectory(revision.id), 'cog'), { recursive: true }); await linkOrCopy(cog, join(groupDirectory(revision.id), 'cog', `${file.sha256}.cog.tif`)).catch(() => undefined); }
        const raw = groupRawPath(source.id, file.fileId);
        if (existsSync(raw)) { await mkdir(join(groupDirectory(revision.id), 'raw'), { recursive: true }); await linkOrCopy(raw, groupRawPath(revision.id, fresh[index]!.fileId)); }
      }
    } catch (error) { await destroy(revision); throw error; }
    if (body.publish === true) {
      const manifest: GroupManifest | null = revision.seed;
      const result = publish(groups.get(revision.id)!, manifest);
      reply.code(result.status === 202 ? 201 : result.status);
      return result.body;
    }
    reply.code(201);
    return present(groups.get(revision.id)!);
  });

  // Restores the uploaded bytes of a prepared file so it can be prepared differently.
  app.post<{ Params: { groupId: string; fileId: string } }>('/api/elevation-groups/:groupId/files/:fileId/reset', async req => {
    readOnly();
    const group = findGroup(req.params.groupId);
    const { fileId } = findSlot(group.id, req.params.fileId);
    const key = `${group.id}/${fileId}`;
    if (activePreps.has(key) || activeUploads.get(group.id)?.has(fileId)) throw httpError(409, 'PREP_ACTIVE', 'This file is already being uploaded or prepared.');
    const raw = groupRawPath(group.id, fileId);
    if (!existsSync(raw)) throw httpError(409, 'NO_ORIGINAL', 'This file has not been prepared; it already is the original upload.');
    const previous = groups.beginPrepare(group.id, fileId);
    const controller = new AbortController();
    activePreps.set(key, controller);
    let settled = false;
    try {
      let inspection = null, diagnosis: SourceDiagnosis | null = null, code: string | null = null, error: string | null = null;
      try { inspection = await inspectGroupSource(raw, { signal: controller.signal, timeoutMs: config.elevationInspectSeconds * 1000 }); }
      catch (failure) { const e = failure as JobError & { diagnosis?: SourceDiagnosis }; diagnosis = e.diagnosis ?? null; code = e instanceof JobError ? e.code : 'INSPECTION_FAILED'; error = e instanceof Error ? e.message : String(e); }
      const size = (await stat(raw)).size, sha256 = await sha256File(raw);
      await rename(raw, groupSourcePath(group.id, fileId));
      groups.restoreOriginal(group.id, fileId, { size, sha256, inspection, diagnosis, code, error }); settled = true;
      return { file: publicFile(group.id, groups.file(group.id, fileId)!) };
    } finally {
      if (!settled) groups.abortPrepare(group.id, fileId, previous);
      activePreps.delete(key);
    }
  });

  // Data preparation in the console: assign a CRS, set NoData, keep one band, or
  // resample onto the grid of another file. The stored source is replaced only
  // after the result is verified and inspected.
  app.post<{ Params: { groupId: string; fileId: string } }>('/api/elevation-groups/:groupId/files/:fileId/prepare', async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId);
    const { fileId } = findSlot(group.id, req.params.fileId);
    const request = parsePrepRequest(req.body);
    const key = `${group.id}/${fileId}`;
    if (activePreps.has(key) || activeUploads.get(group.id)?.has(fileId)) throw httpError(409, 'PREP_ACTIVE', 'This file is already being uploaded or prepared.');
    if (prepCount >= config.elevationPrepConcurrency) throw httpError(429, 'PREP_BUSY', 'Another file is being prepared. Retry shortly.');
    let reference: (NonNullable<GroupFile['inspection']> & { filename: string }) | null = null;
    if (request.resample) {
      const ref = groups.file(group.id, request.resample.referenceFileId);
      if (!ref || ref.state !== 'READY' || !ref.inspection) throw httpError(409, 'REFERENCE_NOT_READY', 'The reference file must be uploaded and ready.');
      if (ref.fileId === fileId) throw httpError(400, 'INVALID_INPUT', 'A file cannot be resampled onto its own grid.');
      reference = { ...ref.inspection, filename: ref.filename };
    }
    const previous = groups.beginPrepare(group.id, fileId);
    const controller = new AbortController();
    activePreps.set(key, controller); prepCount++;
    const scratch = join(groupDirectory(group.id), 'prep', randomUUID());
    const output = join(scratch, 'prepared.tif');
    const execution = { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(config.elevationPrepSeconds * 1000)]), timeoutMs: config.elevationPrepSeconds * 1000, log: join(scratch, 'prepare.log') };
    let settled = false;
    try {
      await mkdir(scratch, { recursive: true });
      await checkDisk((previous.size ?? 0) * 2);
      const record = await prepareSource(groupSourcePath(group.id, fileId), output, scratch, request, reference, execution);
      let inspection = null, diagnosis: SourceDiagnosis | null = null, code: string | null = null, error: string | null = null;
      try { inspection = await inspectGroupSource(output, execution); }
      catch (failure) {
        const e = failure as JobError & { holdable?: boolean; diagnosis?: SourceDiagnosis };
        if (!(e instanceof JobError) || !e.holdable || !e.diagnosis) {
          // The step produced something inspection rejects outright: keep the previous file.
          throw httpError(422, e instanceof JobError ? e.code : 'PREP_FAILED', `The prepared file was rejected: ${e instanceof Error ? e.message : String(e)} The original file is unchanged.`);
        }
        diagnosis = e.diagnosis; code = e.code; error = e.message;
      }
      const handle = await open(output, 'r+'); try { await handle.sync(); } finally { await handle.close(); }
      const size = (await stat(output)).size, sha256 = await sha256File(output);
      // Forensic retention: the first preparation step keeps the uploaded bytes.
      const raw = groupRawPath(group.id, fileId);
      if (!existsSync(raw)) { await mkdir(join(groupDirectory(group.id), 'raw'), { recursive: true }); await linkOrCopy(groupSourcePath(group.id, fileId), raw); }
      await rename(output, groupSourcePath(group.id, fileId));
      groups.finishPrepare(group.id, fileId, { size, sha256, inspection, diagnosis, code, error, record }); settled = true;
      groups.extendDraft(group.id, draftExpiry());
      return { file: publicFile(group.id, groups.file(group.id, fileId)!), record };
    } catch (error) {
      if (error instanceof JobError && error.code === 'TIMEOUT') throw httpError(504, 'PREP_TIMEOUT', `Preparation exceeded ${config.elevationPrepSeconds} s; the original file is unchanged.`);
      if (error instanceof JobError && ['TOOL_FAILED', 'TOOL_HOST_FAILED', 'MEMORY_LIMIT'].includes(error.code)) { app.log.error(error); throw httpError(422, 'PREP_FAILED', `GDAL could not prepare ${previous.filename}; the original file is unchanged.`); }
      throw error;
    } finally {
      if (!settled) groups.abortPrepare(group.id, fileId, previous);
      activePreps.delete(key); prepCount--;
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
  });
  app.delete<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId', async req => {
    const group = findGroup(req.params.groupId);
    if (busy(group.id)) throw httpError(409, 'UPLOAD_ACTIVE', 'Wait until uploads and preparation steps finish before deleting the group.');
    const job = jobFor(group);
    if (job && ['QUEUED', 'RUNNING'].includes(job.status)) throw httpError(409, 'GROUP_BUSY', 'The group is still publishing. Cancel its job first, then delete the group.');
    await destroy(group);
    return { deleted: true, groupId: group.id };
  });

  const readyLayer = (groupId: string, kind: string) => {
    const group = findGroup(groupId);
    if (!(ELEVATION_KINDS as readonly string[]).includes(kind)) throw new JobError('NOT_FOUND', 'Elevation kind must be dem, dsm, or dtm.');
    const job = jobFor(group), status = groupStatus(group, job);
    if (group.plan && !group.plan[kind]) throw httpError(404, 'LAYER_NOT_FOUND', `This group has no ${kind.toUpperCase()} layer.`);
    if (status !== 'READY' || !job?.output) throw httpError(409, 'GROUP_NOT_READY', `The group is ${status.toLowerCase()}; subsets are available once it is ready.`, { status });
    const layer = (job.metadata?.layers as Record<string, SubsetLayer & { file: string }> | undefined)?.[kind];
    if (!layer) throw httpError(404, 'LAYER_NOT_FOUND', `This group has no ${kind.toUpperCase()} layer.`);
    return { group, job, layer: { ...layer, kind: kind as ElevationKind }, file: join(config.data, 'output', job.output, layer.file) };
  };
  // ---- Draft preview: per-block COGs + priority-ordered VRT (unverified, fast) --------------
  // Issues that make a VRT wrong (not merely incomplete metadata) block the preview of a kind.
  const VRT_BLOCKING = new Set(['FILE_NOT_READY', 'FILE_UNASSIGNED', 'CRS_MISMATCH', 'RESOLUTION_MISMATCH', 'GRID_MISALIGNED', 'DATA_TYPE_MISMATCH', 'SCALE_OFFSET_MISMATCH', 'UNIT_CONFLICT']);
  app.post<{ Params: { groupId: string } }>('/api/elevation-groups/:groupId/preview', async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId);
    if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group is published; preview its layers instead.');
    if (uploading(group.id) || imports.has(group.id) || [...activePreps.keys()].some(key => key.startsWith(`${group.id}/`))) throw httpError(409, 'UPLOAD_ACTIVE', 'Wait until uploads, imports and preparation steps finish.');
    if (previews.get(group.id)?.state === 'building') throw httpError(409, 'PREVIEW_ACTIVE', 'A preview is already being built.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const resampling = (body.resampling ?? 'average') as Resampling;
    if (!RESAMPLING.includes(resampling)) throw httpError(400, 'INVALID_INPUT', `resampling must be one of ${RESAMPLING.join(', ')}.`);
    const manifest = parseManifest({ layers: body.layers });
    const files = groups.files(group.id), plan = planGroup(manifest, files);
    const blocking = plan.issues.filter(issue => VRT_BLOCKING.has(issue.code));
    if (blocking.length) { reply.code(422); return { error: { code: 'PREVIEW_NOT_POSSIBLE', message: `Resolve these first: ${blocking.slice(0, 3).map(issue => issue.message).join(' ')}${blocking.length > 3 ? ` (+${blocking.length - 3} more)` : ''}`, issues: blocking } }; }
    const [major, minor] = await gdalVersion();
    const byId = new Map(files.map(file => [file.fileId, file]));
    const kinds: { kind: ElevationKind; blocks: GroupFile[] }[] = Object.entries(manifest.layers).map(([kind, layer]) => ({ kind: kind as ElevationKind, blocks: layer!.fileIds.map(id => byId.get(id)!) }));
    if ((major < 3 || (major === 3 && minor < 12)) && kinds.some(entry => entry.blocks.some(file => ['per-dataset', 'alpha', 'nodata+mask'].includes(file.inspection!.mask))))
      throw httpError(409, 'VRT_MASKS_UNSUPPORTED', `GDAL ${major}.${minor} ignores per-dataset masks in VRTs; publish the group to see masked blocks correctly (needs GDAL 3.12).`);
    const directory = join(groupDirectory(group.id), 'cog'), previewDir = join(groupDirectory(group.id), 'preview');
    await mkdir(directory, { recursive: true }); await mkdir(previewDir, { recursive: true });
    const cogPath = (file: GroupFile) => join(directory, `${file.sha256}.cog.tif`);
    const unique = new Map<string, GroupFile>();
    for (const entry of kinds) for (const file of entry.blocks) unique.set(file.sha256!, file);
    const missing = [...unique.values()].filter(file => !existsSync(cogPath(file)));
    await checkDisk(missing.reduce((sum, file) => sum + (file.size ?? 0), 0) * 2);
    const controller = new AbortController();
    const state: PreviewState = { state: 'building', done: 0, total: missing.length, error: null, resampling, kinds: {}, controller, finished: Promise.resolve() };
    const execution = { signal: controller.signal, timeoutMs: config.elevationPrepSeconds * 1000, log: join(previewDir, 'build.log') };
    state.finished = (async () => {
      try {
        // Two blocks at a time; each COG is content-addressed, so revisions and repeated previews reuse it.
        const queue = [...missing];
        await Promise.all([0, 1].map(async () => { for (let file = queue.shift(); file; file = queue.shift()) { await blockCog(groupSourcePath(group.id, file.fileId), cogPath(file), resampling, execution); state.done++; } }));
        for (const { kind, blocks } of kinds) {
          const version = createHash('sha256').update(JSON.stringify([kind, resampling, blocks.map(file => file.sha256)])).digest('hex').slice(0, 16);
          const vrt = join(previewDir, `${kind}-${version}.vrt`);
          await buildVrt(blocks.map(cogPath), vrt, execution);
          const infos = blocks.map(file => file.inspection!);
          const bounds = [Math.min(...infos.map(i => i.bounds[0])), Math.min(...infos.map(i => i.bounds[1])), Math.max(...infos.map(i => i.bounds[2])), Math.max(...infos.map(i => i.bounds[3]))];
          const maxzoom = Math.max(...infos.map(i => nativeZoom(i.bounds, i.width, i.height) ?? 0));
          const declared = manifest.layers[kind]!;
          const unit = infos[0]!.metadataUnit ?? declared.unit ?? 'm';
          state.kinds[kind] = { version, vrt, bounds, maxzoom, minzoom: Math.max(0, maxzoom - 10), scale: infos[0]!.scale, offset: infos[0]!.offset, factor: unit === 'ft' ? 0.3048 : 1, unit, heightReference: infos[0]!.metadataHeightReference ?? declared.heightReference ?? null, blocks: blocks.length };
        }
        // Drop VRTs and tile caches of earlier previews.
        const keep = new Set(Object.values(state.kinds).flatMap(entry => [`${entry!.vrt.split(/[\\/]/).pop()}`, `tiles-${entry!.version}`]));
        for (const name of await readdir(previewDir)) if (!keep.has(name) && name !== 'build.log') await rm(join(previewDir, name), { recursive: true, force: true });
        state.state = 'ready';
      } catch (error) {
        state.state = 'failed';
        state.error = error instanceof JobError && !['TOOL_FAILED'].includes(error.code) ? error.message : 'GDAL could not build the preview. Check the server log.';
        if (!(error instanceof JobError && error.code === 'CANCELLED')) app.log.error(error);
      }
    })();
    previews.set(group.id, state);
    reply.code(202);
    return present(groups.get(group.id)!);
  });
  // Terrain-RGB tiles cut from the preview VRT, cached on disk per preview version.
  let tileSlots = 0; const tileWaiters: (() => void)[] = [];
  const tileSlot = async () => {
    if (tileSlots >= 4) { if (tileWaiters.length > 256) throw httpError(503, 'PREVIEW_BUSY', 'Too many preview tiles are pending.'); await new Promise<void>(resolve => tileWaiters.push(resolve)); }
    tileSlots++;
    return () => { tileSlots--; tileWaiters.shift()?.(); };
  };
  app.get<{ Params: { groupId: string; kind: string; version: string; z: string; x: string; y: string } }>('/api/elevation-groups/:groupId/preview/:kind/:version/:z/:x/:y', async (req, reply) => {
    const group = findGroup(req.params.groupId);
    const entry = previews.get(group.id)?.kinds[req.params.kind as ElevationKind];
    if (!entry || entry.version !== req.params.version) throw httpError(404, 'PREVIEW_NOT_FOUND', 'This preview is no longer available. Build it again.');
    const [z, x, y] = [req.params.z, req.params.x, req.params.y.replace(/\.png$/, '')].map(Number) as [number, number, number];
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > 22 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw httpError(400, 'INVALID_TILE', 'Invalid tile coordinates.');
    if (z < entry.minzoom || z > entry.maxzoom || !tileTouches(entry.bounds, z, x, y)) return reply.code(204).send();
    const cacheDir = join(groupDirectory(group.id), 'preview', `tiles-${entry.version}`, String(z), String(x)), cached = join(cacheDir, `${y}.png`);
    const send = (data: Buffer | null) => data ? reply.type('image/png').header('Cache-Control', 'private, max-age=300').send(data) : reply.code(204).send();
    const existing = await readFile(cached).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing) return send(existing);
    if (existsSync(`${cached}.empty`)) return reply.code(204).send();
    const release = await tileSlot();
    const scratch = join(config.data, 'scratch', `preview-${randomUUID()}`);
    try {
      await mkdir(scratch, { recursive: true });
      const png = await vrtTerrainTile(entry.vrt, z, x, y, { scale: entry.scale, offset: entry.offset, factor: entry.factor, fill: 0 }, scratch, { timeoutMs: 30000, log: join(scratch, 'tile.log') });
      await mkdir(cacheDir, { recursive: true });
      if (png) {
        const temporary = join(cacheDir, `.${randomUUID()}.png`);
        try { await writeFile(temporary, png, { flag: 'wx' }); await rename(temporary, cached); }
        finally { await rm(temporary, { force: true }); }
      } else await writeFile(`${cached}.empty`, '');
      return send(png);
    } finally { release(); await rm(scratch, { recursive: true, force: true }); }
  });

  // Terrain tiles from a published layer: a regular elevation job that reads the
  // verified group COG directly, so it is served, previewed, downloaded and
  // listed like any other job, and linked back to the group.
  app.post<{ Params: { groupId: string; kind: string } }>('/api/elevation-groups/:groupId/layers/:kind/tiles', async (req, reply) => {
    readOnly();
    const { group, layer, file } = readyLayer(req.params.groupId, req.params.kind);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const unknown = Object.keys(body).filter(key => !['output', 'minZoom', 'maxZoom', 'terrainNoDataHeight', 'exportPmtiles'].includes(key));
    if (unknown.length) throw httpError(400, 'INVALID_OPTIONS', `Unknown terrain option: ${unknown.join(', ')}.`);
    const built = layer as unknown as { unit: string; heightReference: string };
    if (!['m', 'ft'].includes(built.unit) || !['orthometric', 'ellipsoid'].includes(built.heightReference)) throw httpError(409, 'ELEVATION_METADATA_REQUIRED', 'Terrain tiles need a layer with a known unit and height reference.');
    const options = parseOptions({
      pipeline: 'elevation', rasterPurpose: 'elevation', elevationOutput: body.output ?? 'terrain-rgb', elevationKind: req.params.kind, elevationUnit: built.unit, heightReference: built.heightReference,
      terrainNoDataHeight: body.terrainNoDataHeight ?? 0, exportPmtiles: body.exportPmtiles ?? false, minZoom: body.minZoom, maxZoom: body.maxZoom,
    });
    if (options.elevationOutput === 'cog') throw httpError(400, 'INVALID_OPTIONS', 'output must be terrain-rgb or terrarium; the layer COG is already published.');
    // Fail fast with the same checks the worker applies.
    const info = await inspect(file, options, { timeoutMs: config.elevationInspectSeconds * 1000 });
    if (info.nativeZoom !== undefined && options.maxZoom > info.nativeZoom) throw httpError(400, 'EXCESSIVE_ZOOM', `Maximum terrain zoom ${options.maxZoom} exceeds the layer resolution (recommended ${info.nativeZoom}).`, { recommendedMaxZoom: info.nativeZoom });
    const tiles = Array.from({ length: options.maxZoom - options.minZoom + 1 }, (_, i) => terrainGrid(info.bounds!, options.minZoom + i).count).reduce((a, b) => a + b, 0);
    if (tiles > config.maxTiles) throw httpError(413, 'TILE_LIMIT', `${tiles.toLocaleString('en-US')} terrain tiles exceed the limit of ${config.maxTiles.toLocaleString('en-US')}. Raise the minimum zoom or lower the maximum zoom.`);
    const id = randomUUID(), input = `${id}.tif`, target = join(config.data, 'input', input);
    await linkOrCopy(file, target);
    try {
      const size = (await stat(target)).size, sha256 = await sha256File(target);
      const kindLabel = req.params.kind.toUpperCase(), format = options.elevationOutput === 'terrarium' ? 'Terrarium' : 'Terrain-RGB';
      const job = jobs.enqueue({ id, filename: `${group.name} · ${kindLabel} ${format}.tif`, input, sha256, size, options: { ...options, groupLayer: { groupId: group.id, kind: req.params.kind as ElevationKind, name: group.name } } });
      groups.addOutput(group.id, req.params.kind, job.id);
      reply.code(202);
      return { output: outputView(req.params.kind, job), job: deps.presentJob(job), estimatedTiles: tiles };
    } catch (error) { await rm(target, { force: true }); throw error; }
  });
  app.get<{ Params: { groupId: string; kind: string } }>('/api/elevation-groups/:groupId/layers/:kind/cog', async (req, reply) => {
    const { file } = readyLayer(req.params.groupId, req.params.kind);
    return deps.sendFileRange(reply, file, 'image/tiff', req.headers.range);
  });
  const withSubset: SubsetRunner = async (reply, group, reserveBytes, operation) => {
    if (activeSubsets.size >= config.subsetConcurrency) throw httpError(429, 'SUBSET_BUSY', 'Subset capacity is full. Retry shortly.');
    const key = Symbol('subset'), controller = new AbortController();
    const directory = join(config.data, 'scratch', `subset-${randomUUID()}`);
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return; cleaned = true;
      clearTimeout(timer);
      await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      activeSubsets.delete(key); finish();
    };
    activeSubsets.set(key, { groupId: group.id, controller, done });
    const timer = setTimeout(() => controller.abort(httpError(504, 'SUBSET_TIMEOUT', `The subset exceeded ${config.subsetSeconds} s.`)), config.subsetSeconds * 1000);
    // A client that disconnects before the response stops GDAL immediately.
    const onClose = () => { if (!reply.raw.writableFinished) controller.abort(new JobError('CLIENT_CLOSED', 'The client closed the connection.')); };
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed) onClose();
    try {
      await mkdir(directory, { recursive: true });
      await checkDisk(reserveBytes);
      controller.signal.throwIfAborted();
      const result = await operation(directory, { signal: controller.signal, timeoutMs: config.subsetSeconds * 1000, log: join(directory, 'subset.log') });
      controller.signal.throwIfAborted();
      if (!result || 'json' in result) {
        await cleanup();
        return result ? reply.send(result.json) : reply.code(204).send();
      }
      const bytes = (await stat(result.path)).size;
      controller.signal.throwIfAborted();
      clearTimeout(timer);
      const stream = addAbortSignal(controller.signal, createReadStream(result.path));
      stream.once('close', () => void cleanup());
      if (result.bbox) reply.header('X-TileO-Bbox', result.bbox.join(','));
      if (result.size) reply.header('X-TileO-Grid', `${result.size.width}x${result.size.height}`);
      return reply.type(result.type).header('Content-Length', bytes)
        .header('Content-Disposition', `attachment; filename="${result.name}"`).send(stream);
    } catch (error) {
      await cleanup();
      const reason = controller.signal.reason;
      if (reason instanceof JobError) throw reason;
      if (error instanceof JobError && error.code === 'TIMEOUT') throw httpError(504, 'SUBSET_TIMEOUT', `The subset exceeded ${config.subsetSeconds} s.`);
      if (error instanceof JobError && ['TOOL_FAILED', 'TOOL_MISSING', 'TOOL_HOST_FAILED', 'MEMORY_LIMIT'].includes(error.code)) { app.log.error(error); throw httpError(500, 'SUBSET_FAILED', 'GDAL could not produce this subset. Check the server log.'); }
      throw error;
    }
  };
  app.get<{ Params: { groupId: string; kind: string }; Querystring: { bbox?: string; width?: string; height?: string } }>('/api/elevation-groups/:groupId/layers/:kind/subset', async (req, reply) => {
    findGroup(req.params.groupId);
    const bbox = parseBbox(req.query.bbox);
    const size = parseSubsetSize(req.query.width, req.query.height);
    const { group, layer, file } = readyLayer(req.params.groupId, req.params.kind);
    if (!bboxIntersects(bbox, layer.bounds)) return reply.code(204).send();
    const safe = `${group.name}`.replace(/[^a-zA-Z0-9._ -]+/g, '-').trim().slice(0, 80) || 'elevation';
    return withSubset(reply, group, size.width * size.height * 24, async (directory, execution) => {
      const path = await buildSubset(file, layer, group.id, bbox, size, directory, execution);
      return path ? { path, name: `${safe}-${layer.kind}-subset.tif`, type: 'image/tiff', bbox, size } : null;
    });
  });
  registerElevationAreaRoutes(app, { groups, findGroup, readyLayer, readOnly, withSubset });
  registerProcessedResults(app, jobs, id => deps.presentJob(jobs.get(id)!), id => {
    const group = findGroup(id), summary = present(group, false);
    return { ...summary, layers: layersOf(group, jobFor(group), summary.status) };
  });

  // Housekeeping: interrupted transfers cannot resume, expired drafts and
  // half-deleted groups are reclaimed, and orphaned subset scratch is removed.
  const sweep = async () => {
    for (const id of groups.expiredDrafts()) {
      const group = groups.get(id);
      if (group && !busy(id)) await destroy(group).catch(error => app.log.error(error));
    }
  };
  const startup = async () => {
    groups.resetInterruptedUploads();
    for (const id of await readdir(join(config.data, 'elevation-groups')).catch(() => [] as string[])) {
      if (!uuid.test(id)) continue;
      if (!groups.get(id)) { await rm(groupDirectory(id), { recursive: true, force: true }); continue; }
      await rm(join(groupDirectory(id), 'staging'), { recursive: true, force: true });
      await rm(join(groupDirectory(id), 'prep'), { recursive: true, force: true });
      await rm(join(groupDirectory(id), 'imports'), { recursive: true, force: true });
    }
    for (const name of await readdir(join(config.data, 'scratch')).catch(() => [] as string[])) {
      if (/^(subset|preview)-[a-f0-9-]{36}$/.test(name)) await rm(join(config.data, 'scratch', name), { recursive: true, force: true });
    }
    await sweep();
  };
  const interval = setInterval(() => void sweep().catch(error => app.log.error(error)), 10 * 60_000);
  interval.unref();
  app.addHook('onClose', async () => {
    clearInterval(interval);
    for (const entry of activeSubsets.values()) entry.controller.abort(new JobError('CANCELLED', 'Server shutting down.'));
    for (const controller of activePreps.values()) controller.abort(new JobError('CANCELLED', 'Server shutting down.'));
    for (const state of imports.values()) state.controller.abort(new JobError('CANCELLED', 'Server shutting down.'));
    for (const state of previews.values()) state.controller.abort(new JobError('CANCELLED', 'Server shutting down.'));
    await Promise.all([...previews.values()].map(state => state.finished.catch(() => undefined)));
    await Promise.all([...imports.values()].map(state => state.done.catch(() => undefined)));
    await Promise.all([...activeSubsets.values()].map(entry => entry.done));
  });
  return { groups, ready: startup() };
}
