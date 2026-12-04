import type { FastifyInstance, FastifyReply } from 'fastify';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { AREA_BODY_LIMIT, areaMetrics, parseArea, parseProfile, type AreaGeometry } from './area-geometry.js';
import { buildDifference, buildProfile, confirmDifferenceCompatibility, prepareArea, sampleLayer, summarizeArea } from './elevation-area.js';
import { ELEVATION_KINDS, httpError, parseSubsetSize, type Bbox, type SubsetLayer, type SubsetSize } from './elevation-group.js';
import type { ElevationGroups, GroupRow } from './elevation-group-store.js';
import type { RunOptions } from './process.js';

type Download = { path: string; name: string; type: string; bbox?: Bbox; size?: SubsetSize };
export type SubsetRunner = (
  reply: FastifyReply, group: GroupRow, reserveBytes: number,
  run: (scratch: string, options: RunOptions) => Promise<Download | { json: unknown } | null>,
) => Promise<unknown>;

const groupRoute = '/api/elevation-groups/:groupId';
const areaRoute = groupRoute + '/areas';
const bodyOptions = { bodyLimit: AREA_BODY_LIMIT };
type GroupParams = { groupId: string };
type LayerParams = GroupParams & { kind: string };
type AreaParams = GroupParams & { areaId: string };
type Body = Record<string, unknown>;

function parseGeometry<T>(parse: (input: unknown) => T, input: unknown) {
  try { return parse(input); }
  catch (error) { throw httpError(400, 'INVALID_AOI', error instanceof Error ? error.message : 'Invalid geometry.'); }
}

function areaName(name: unknown, fallback?: string): string {
  if (name === undefined && fallback !== undefined) return fallback;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 || /[\x00-\x1f\x7f]/.test(name)) {
    throw httpError(400, 'INVALID_AOI', 'Use an area name of 1–100 printable characters.');
  }
  return name.trim();
}

function sizeOf(body: Body) {
  if (typeof body.width !== 'number' || typeof body.height !== 'number') throw httpError(400, 'INVALID_SIZE', 'width and height must be positive integers.');
  return parseSubsetSize(String(body.width), String(body.height));
}

const safeFile = (name: string) => name.replace(/[^a-zA-Z0-9._ -]+/g, '-').trim().slice(0, 80) || 'area';
const download = (path: string, name: string, bbox: Bbox, size: SubsetSize, type = 'image/tiff'): Download => ({ path, name, type, bbox, size });
const jsonBytes = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

export function registerElevationAreaRoutes(app: FastifyInstance, deps: {
  groups: ElevationGroups;
  findGroup: (id: string) => GroupRow;
  readOnly: () => void;
  readyLayer: (groupId: string, kind: string) => { group: GroupRow; layer: SubsetLayer; file: string };
  withSubset: SubsetRunner;
}) {
  const { groups, findGroup, readOnly, readyLayer, withSubset } = deps;

  function areaFrom(groupId: string, body: Body) {
    if (body.areaId === undefined) return { geometry: parseGeometry(parseArea, body.geometry), name: areaName(body.name, 'area') };
    if (body.geometry !== undefined || typeof body.areaId !== 'string') throw httpError(400, 'INVALID_AOI', 'Send either geometry or a saved area ID.');
    const saved = groups.area(groupId, body.areaId);
    if (!saved) throw httpError(404, 'NOT_FOUND', 'Saved area not found.');
    return { geometry: saved.geometry, name: areaName(body.name, saved.name) };
  }

  app.get<{ Params: GroupParams }>(areaRoute, async req => ({ areas: groups.areas(findGroup(req.params.groupId).id) }));
  app.post<{ Params: GroupParams; Body: Body }>(areaRoute, bodyOptions, async (req, reply) => {
    readOnly();
    const group = findGroup(req.params.groupId), body = req.body ?? {};
    const area = groups.saveArea(group.id, undefined, areaName(body.name), parseGeometry(parseArea, body.geometry));
    return reply.code(201).send(area);
  });
  app.put<{ Params: AreaParams; Body: Body }>(areaRoute + '/:areaId', bodyOptions, async req => {
    readOnly();
    const group = findGroup(req.params.groupId), body = req.body ?? {};
    return groups.saveArea(group.id, req.params.areaId, areaName(body.name), parseGeometry(parseArea, body.geometry));
  });
  app.delete<{ Params: AreaParams }>(areaRoute + '/:areaId', async (req, reply) => {
    readOnly();
    groups.deleteArea(findGroup(req.params.groupId).id, req.params.areaId);
    return reply.code(204).send();
  });

  app.post<{ Params: LayerParams; Body: Body }>(groupRoute + '/layers/:kind/subset', bodyOptions, async (req, reply) => {
    const { group, ...source } = readyLayer(req.params.groupId, req.params.kind), body = req.body ?? {};
    const { geometry, name } = areaFrom(group.id, body), size = sizeOf(body);
    return withSubset(reply, group, size.width * size.height * 32, async (scratch, execution) => {
      const grid = await prepareArea(geometry, size, scratch);
      if (!grid.pixels) return null;
      const file = await sampleLayer(source, group.id, grid, scratch, execution, grid.mask);
      return file ? download(file, `${safeFile(name)}-${source.layer.kind}.tif`, grid.bbox, size) : null;
    });
  });

  app.post<{ Params: GroupParams; Body: Body }>(groupRoute + '/area-analysis', bodyOptions, async (req, reply) => {
    const group = findGroup(req.params.groupId), body = req.body ?? {};
    const { geometry, name } = areaFrom(group.id, body), size = sizeOf(body);
    const mode = body.mode ?? 'statistics';
    if (mode === 'difference') {
      const dsm = readyLayer(group.id, 'dsm'), dtm = readyLayer(group.id, 'dtm');
      confirmDifferenceCompatibility(group.plan?.dsm, group.plan?.dtm);
      return withSubset(reply, group, size.width * size.height * 80, async (scratch, execution) => {
        const grid = await prepareArea(geometry, size, scratch);
        if (!grid.pixels) return null;
        const file = await buildDifference(dsm, dtm, group.id, grid, scratch, execution);
        return file ? download(file, `${safeFile(name)}-dsm-minus-dtm.tif`, grid.bbox, size) : null;
      });
    }
    if (mode !== 'statistics' && mode !== 'bundle') throw httpError(400, 'INVALID_AOI', 'mode must be statistics, bundle, or difference.');
    const kinds = body.kinds;
    if (!Array.isArray(kinds) || !kinds.length || kinds.length > ELEVATION_KINDS.length
      || new Set(kinds).size !== kinds.length || !kinds.every(kind => ELEVATION_KINDS.some(value => value === kind))) {
      throw httpError(400, 'INVALID_AOI', 'Select one or more distinct kinds: dem, dsm, or dtm.');
    }
    const sources = kinds.map(kind => readyLayer(group.id, kind));
    return withSubset(reply, group, size.width * size.height * (32 + 20 * sources.length), async (scratch, execution) => {
      const grid = await prepareArea(geometry, size, scratch);
      const files = new Map<string, string>();
      const layers = [];
      for (const source of sources) {
        execution.signal?.throwIfAborted();
        const file = grid.pixels ? await sampleLayer(source, group.id, grid, scratch, execution, grid.mask) : null;
        const summary = await summarizeArea(file, source.layer, size, grid.pixels, scratch, execution);
        if (file) files.set(`${source.layer.kind}.tif`, file);
        layers.push({ ...summary, ...(mode === 'bundle' ? { file: file ? `${source.layer.kind}.tif` : null } : {}) });
      }
      const manifest = { groupId: group.id, name, bbox: grid.bbox, grid: size, crs: 'EPSG:4326', resampling: 'nearest', ...areaMetrics(geometry), layers };
      if (mode === 'statistics') return { json: manifest };
      if (!files.size) return null;
      const zip = new ZipFile(), path = join(scratch, 'area.zip');
      const done = pipeline(zip.outputStream, createWriteStream(path, { flags: 'wx' }), { signal: execution.signal });
      zip.on('error', error => zip.outputStream.destroy(error));
      zip.addBuffer(jsonBytes(areaFeature(name, geometry)), 'area.geojson');
      zip.addBuffer(jsonBytes(manifest), 'manifest.json');
      for (const [filename, file] of files) zip.addFile(file, filename, { compress: false });
      zip.end();
      await done;
      return download(path, `${safeFile(name)}.zip`, grid.bbox, size, 'application/zip');
    });
  });

  app.post<{ Params: LayerParams; Body: Body }>(groupRoute + '/layers/:kind/profile', bodyOptions, async (req, reply) => {
    const { group, ...source } = readyLayer(req.params.groupId, req.params.kind), body = req.body ?? {};
    const line = parseGeometry(parseProfile, body.geometry), size = sizeOf(body), count = body.samples ?? 128;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > 512) throw httpError(400, 'INVALID_AOI', 'Use between 2 and 512 profile samples.');
    return withSubset(reply, group, size.width * size.height * 35, async (scratch, execution) => ({
      json: await buildProfile(line, count, size, source, group.id, scratch, execution),
    }));
  });
}

function areaFeature(name: string, geometry: AreaGeometry) {
  return { type: 'Feature', properties: { name }, geometry };
}
