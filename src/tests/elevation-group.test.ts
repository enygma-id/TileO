import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Jobs } from '../jobs.js';
import { parseOptions } from '../types.js';
import { ElevationGroups } from '../elevation-group-store.js';
import { compositeVrt, describeCrs, isTiffSignature, maskedVrt, parseBbox, parseManifest, parseSubsetSize, planGroup, validationWindows, type GroupSourceInfo } from '../elevation-group.js';

const utm = { key: 'EPSG:32748', name: 'WGS 84 / UTM zone 48S', id: 'EPSG:32748' };
function source(overrides: Partial<GroupSourceInfo> = {}): GroupSourceInfo {
  return {
    driver: 'GTiff', cog: false, width: 100, height: 100, geoTransform: [700000, 10, 0, 9310000, 0, -10], pixelSize: [10, 10],
    crsWkt: 'PROJCRS[...]', horizontalCrs: utm, verticalCrs: null, dataType: 'Float32', noData: -9999, scale: 1, offset: 0, bandUnit: 'm',
    mask: 'nodata', bounds: [106.8, -6.25, 106.81, -6.24], metadataUnit: 'm', warnings: [], ...overrides,
  };
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const file = (n: number, info: GroupSourceInfo, state = 'READY') => ({ fileId: id(n), filename: `tile-${n}.tif`, state, sha256: `sha-${n}`, size: 1000, inspection: info });

test('BBOX and grid parameters reject invalid, inverted, antimeridian and oversized requests', () => {
  assert.deepEqual(parseBbox('106.80,-6.25,106.90,-6.15'), [106.8, -6.25, 106.9, -6.15]);
  for (const bad of [undefined, '', '1,2,3', '1,2,3,x', 'NaN,0,1,1', 'Infinity,0,1,1', '-181,0,1,1', '0,-91,1,1', '0,0,1,91', '0,1,1,0', '0,0,0,1', '0,0,1,0', '1e999,0,1,1']) {
    assert.throws(() => parseBbox(bad), (error: any) => error.statusCode === 400, String(bad));
  }
  assert.throws(() => parseBbox('170,0,-170,1'), (error: any) => error.code === 'BBOX_CROSSES_ANTIMERIDIAN' && error.statusCode === 400);
  assert.deepEqual(parseSubsetSize('512', '256'), { width: 512, height: 256 });
  for (const [w, h] of [['0', '1'], ['-1', '1'], ['1.5', '1'], [undefined, '1'], ['abc', '1']]) assert.throws(() => parseSubsetSize(w, h), (error: any) => error.statusCode === 400);
  assert.throws(() => parseSubsetSize('4097', '1'), (error: any) => error.statusCode === 413);
  assert.throws(() => parseSubsetSize('4096', '1025'), (error: any) => error.statusCode === 413 && /4,194,304/.test(error.message));
  assert.deepEqual(parseSubsetSize('4096', '1024'), { width: 4096, height: 1024 });
});

test('manifest parsing is strict about kinds, fields and file lists', () => {
  assert.deepEqual(parseManifest({ layers: { dtm: { fileIds: [id(1)], unit: 'm', verticalDatum: ' EGM2008 geoid ' } } }), { layers: { dtm: { fileIds: [id(1)], unit: 'm', verticalDatum: 'EGM2008 geoid' } } });
  for (const bad of [null, [], { layers: {} }, { layers: { slope: { fileIds: [id(1)] } } }, { layers: { dtm: { fileIds: [] } } }, { layers: { dtm: { fileIds: [id(1), id(1)] } } }, { layers: { dtm: { fileIds: [id(1)], unit: 'yd' } } }, { layers: { dtm: { fileIds: [id(1)], extra: 1 } } }, { layers: { dtm: { fileIds: ['../x'] } } }, { layers: {}, other: 1 }]) {
    assert.throws(() => parseManifest(bad), (error: any) => error.statusCode === 400, JSON.stringify(bad));
  }
});

test('planning a kind aligns grids exactly and reports per-file conflicts', () => {
  const a = source(), b = source({ geoTransform: [701000, 10, 0, 9310000, 0, -10] });
  const ok = planGroup({ layers: { dtm: { fileIds: [id(1), id(2)], heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' } } }, [file(1, a), file(2, b)]);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  const dtm = ok.layers.dtm!;
  assert.deepEqual([dtm.width, dtm.height], [200, 100]);
  assert.deepEqual(dtm.nativeBounds, [700000, 9309000, 702000, 9310000]);
  assert.deepEqual(dtm.placements.map(p => [p.column, p.row]), [[0, 0], [100, 0]]);
  assert.equal(dtm.noData, -9999); assert.equal(dtm.coverageRatio, 1); assert.deepEqual(dtm.overlaps, []);
  // Priority order is part of the frozen manifest identity.
  const reversed = planGroup({ layers: { dtm: { fileIds: [id(2), id(1)], heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' } } }, [file(1, a), file(2, b)]);
  assert.notEqual(reversed.hash, ok.hash);

  const misaligned = planGroup({ layers: { dtm: { fileIds: [id(1), id(2)], heightReference: 'orthometric', verticalDatum: 'x' } } }, [file(1, a), file(2, source({ geoTransform: [701005, 10, 0, 9310000, 0, -10] }))]);
  assert.equal(misaligned.issues[0]!.code, 'GRID_MISALIGNED'); assert.deepEqual(misaligned.issues[0]!.fileIds, [id(2)]);
  const mixed = planGroup({ layers: { dtm: { fileIds: [id(1), id(2)] } } }, [file(1, a), file(2, source({ horizontalCrs: { key: 'EPSG:32749', name: 'UTM 49S', id: 'EPSG:32749' }, pixelSize: [5, 5], dataType: 'Int16', scale: 0.1, bandUnit: 'ft', metadataUnit: 'ft' }))]);
  assert.deepEqual(new Set(mixed.issues.map(issue => issue.code)), new Set(['CRS_MISMATCH', 'RESOLUTION_MISMATCH', 'DATA_TYPE_MISMATCH', 'SCALE_OFFSET_MISMATCH', 'UNIT_CONFLICT', 'HEIGHT_REFERENCE_REQUIRED']));

  // Vertical semantics: metadata wins, declarations fill gaps, conflicts reject.
  const egm2008 = { verticalCrs: { name: 'EGM2008 height', datum: 'EGM2008 geoid', unit: 'metre' }, metadataHeightReference: 'orthometric' as const, metadataVerticalDatum: 'EGM2008 geoid' };
  const egm96 = { verticalCrs: { name: 'EGM96 height', datum: 'EGM96 geoid', unit: 'metre' }, metadataHeightReference: 'orthometric' as const, metadataVerticalDatum: 'EGM96 geoid' };
  const datum = planGroup({ layers: { dtm: { fileIds: [id(1), id(2)] } } }, [file(1, source(egm2008)), file(2, source({ ...egm96, geoTransform: b.geoTransform }))]);
  assert.equal(datum.issues.find(issue => issue.code === 'VERTICAL_DATUM_CONFLICT')?.fileIds?.length, 2);
  const contradicts = planGroup({ layers: { dtm: { fileIds: [id(1)], unit: 'ft', heightReference: 'orthometric' } } }, [file(1, source(egm2008))]);
  assert.deepEqual(contradicts.issues.map(issue => issue.code), ['UNIT_CONFLICT']);
  const missing = planGroup({ layers: { dtm: { fileIds: [id(1)], heightReference: 'orthometric' } } }, [file(1, source({ metadataUnit: undefined, bandUnit: '' }))]);
  assert.deepEqual(missing.issues.map(issue => issue.code), ['UNIT_REQUIRED', 'VERTICAL_DATUM_REQUIRED']);
  assert.equal(planGroup({ layers: { dtm: { fileIds: [id(1)], heightReference: 'ellipsoid' } } }, [file(1, source())]).ok, true);
});

test('group membership: every file is ready and assigned once; NoData policy falls back to a mask-only mosaic', () => {
  const a = source(), b = source({ geoTransform: [700500, 10, 0, 9310000, 0, -10], noData: null, mask: 'per-dataset' });
  const declared = { heightReference: 'ellipsoid' as const };
  const twice = planGroup({ layers: { dtm: { fileIds: [id(1)], ...declared }, dsm: { fileIds: [id(1)], ...declared } } }, [file(1, a)]);
  assert.ok(twice.issues.some(issue => issue.code === 'FILE_ASSIGNED_TWICE'));
  const unassigned = planGroup({ layers: { dtm: { fileIds: [id(1)], ...declared } } }, [file(1, a), file(2, b)]);
  assert.deepEqual(unassigned.issues.map(issue => [issue.code, issue.fileIds]), [['FILE_UNASSIGNED', [id(2)]]]);
  const pending = planGroup({ layers: { dtm: { fileIds: [id(1)], ...declared } } }, [file(1, a), { ...file(2, b), state: 'REJECTED', inspection: null as unknown as GroupSourceInfo }]);
  assert.deepEqual(pending.issues.map(issue => issue.code), ['FILE_NOT_READY']);
  const overlap = planGroup({ layers: { dtm: { fileIds: [id(1), id(2)], ...declared } } }, [file(1, a), file(2, b)]);
  assert.equal(overlap.ok, true);
  assert.equal(overlap.layers.dtm!.noData, null);
  assert.deepEqual(overlap.layers.dtm!.overlaps, [[id(1), id(2)]]);
  // Different kinds keep independent grids.
  const kinds = planGroup({ layers: { dtm: { fileIds: [id(1)], ...declared }, dsm: { fileIds: [id(2)], ...declared } } }, [file(1, a), file(2, source({ pixelSize: [0.5, 0.5], geoTransform: [700000.25, 0.5, 0, 9310000, 0, -0.5] }))]);
  assert.equal(kinds.ok, true, JSON.stringify(kinds.issues));
});

test('validation windows cover every seam, corner and centre, or the full raster when small', () => {
  assert.deepEqual(validationWindows({ width: 300, height: 200, placements: [] }), [{ column: 0, row: 0, width: 300, height: 200 }]);
  const windows = validationWindows({ width: 4000, height: 2000, placements: [{ fileId: 'a', column: 0, row: 0, width: 2000, height: 2000 }, { fileId: 'b', column: 2000, row: 0, width: 2000, height: 2000 }] });
  assert.ok(windows.some(w => w.column <= 2000 && w.column + w.width > 2000), 'a window straddles the seam');
  assert.ok(windows.every(w => w.column >= 0 && w.row >= 0 && w.column + w.width <= 4000 && w.row + w.height <= 2000));
});

test('large groups: every seam is verified and the composite copies pixels in priority order', () => {
  // 20 × 14 tiles (like a DEMNAS strip): every corner and edge midpoint gets a window.
  const placements = Array.from({ length: 280 }, (_, i) => ({ fileId: `t${i}`, column: (i % 20) * 3333, row: Math.floor(i / 20) * 3333, width: 3333, height: 3333 }));
  const windows = validationWindows({ width: 20 * 3333, height: 14 * 3333, placements });
  assert.ok(windows.length > 1000 && windows.length <= 3000, `${windows.length} windows`);
  const covers = (x: number, y: number) => windows.some(w => w.column <= x && x < w.column + w.width && w.row <= y && y < w.row + w.height);
  for (const p of placements) for (const [x, y] of [[p.column, p.row], [p.column + p.width / 2, p.row], [p.column, p.row + p.height / 2]]) assert.ok(covers(Math.min(x!, 20 * 3333 - 1), Math.min(y!, 14 * 3333 - 1)), `seam at ${x},${y}`);
  const xmlText = compositeVrt({ sources: [{ path: '/d/a.tif', column: 0, row: 0, width: 10, height: 10 }, { path: '/d/b&c.tif', column: 5, row: 0, width: 10, height: 10 }], width: 15, height: 10, geoTransform: [0, 1, 0, 10, 0, -1], crsWkt: 'GEOGCRS["x"]', dataType: 'Float32', noData: 'nan' });
  const band1 = xmlText.slice(xmlText.indexOf('band="1"'), xmlText.indexOf('band="2"')), band2 = xmlText.slice(xmlText.indexOf('band="2"'));
  assert.ok(band1.indexOf('/d/a.tif') < band1.indexOf('/d/b&amp;c.tif'), 'priority order: the last source wins');
  assert.match(band1, /<NoDataValue>nan<\/NoDataValue>/); assert.equal((band1.match(/<UseMaskBand>true<\/UseMaskBand>/g) ?? []).length, 2);
  assert.match(band1, /<DstRect xOff="5" yOff="0" xSize="10" ySize="10"\/>/);
  assert.equal((band2.match(/<SourceBand>mask,1<\/SourceBand>/g) ?? []).length, 2); assert.match(band2, /<ColorInterp>Alpha<\/ColorInterp>/);
  assert.equal((band2.match(/<NODATA>0<\/NODATA>/g) ?? []).length, 2, 'invalid mask pixels never clear an earlier source');
});

test('CRS identity survives GDAL round trips: datum ensemble vs datum, with or without EPSG codes', async () => {
  const { run } = await import('../process.js');
  const projjson = async (crs: string) => JSON.parse(await run('projinfo', ['-q', '-o', 'PROJJSON', crs], { capture: true }));
  const strip = (value: any): any => Array.isArray(value) ? value.map(strip) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'id').map(([k, v]) => [k, strip(v)])) : value;
  const key = async (crs: string) => describeCrs(await projjson(crs)).horizontalCrs.key;
  // EPSG:4326+3855 as assigned with -a_srs (ensemble, no code on the component) vs a COG that reads back as EPSG:4326.
  const compound = await projjson('EPSG:4326+3855');
  const assigned = { ...compound, components: [strip(compound.components[0]), compound.components[1]] };
  const cog = await projjson('EPSG:4326');
  cog.datum = { type: 'GeodeticReferenceFrame', name: 'World Geodetic System 1984', ellipsoid: cog.datum_ensemble.ellipsoid }; delete cog.datum_ensemble;
  assert.equal(describeCrs(assigned).horizontalCrs.key, describeCrs(cog).horizontalCrs.key);
  assert.equal(await key('EPSG:9470'), describeCrs(strip(await projjson('EPSG:9470'))).horizontalCrs.key);
  assert.equal(await key('EPSG:9470'), describeCrs((await projjson('EPSG:9529')).components[0]).horizontalCrs.key);
  assert.equal(await key('EPSG:4979'), await key('EPSG:4326'));
  // Different datums, zones or axis definitions stay distinct.
  assert.notEqual(await key('EPSG:9470'), await key('EPSG:4326'));
  assert.notEqual(await key('EPSG:9488'), await key('EPSG:32748'));
  assert.notEqual(await key('EPSG:32748'), await key('EPSG:32749'));
  assert.match(await key('EPSG:32748'), /^fp:/);
});

test('CRS description separates horizontal identity from the vertical datum; signatures and VRT escaping', () => {
  const compound = describeCrs({ type: 'CompoundCRS', name: 'UTM + EGM2008', components: [{ type: 'ProjectedCRS', name: 'WGS 84 / UTM zone 48S', id: { authority: 'EPSG', code: 32748 } }, { type: 'VerticalCRS', name: 'EGM2008 height', datum: { name: 'EGM2008 geoid' }, coordinate_system: { axis: [{ unit: 'metre' }] } }] });
  assert.equal(compound.horizontalCrs.key, 'EPSG:32748'); assert.equal(compound.verticalCrs?.datum, 'EGM2008 geoid'); assert.equal(compound.verticalCrs?.unit, 'metre');
  const anonymous = describeCrs({ type: 'ProjectedCRS', name: 'custom', base_crs: { name: 'x' } });
  assert.match(anonymous.horizontalCrs.key, /^sha256:/);
  assert.equal(isTiffSignature(Buffer.from([0x49, 0x49, 0x2a, 0])), true);
  assert.equal(isTiffSignature(Buffer.from('%PDF')), false);
  const vrt = maskedVrt({ source: '/data/a&b<c>.tif', width: 2, height: 2, geoTransform: [0, 1, 0, 0, 0, -1], crsWkt: 'GEOGCRS["x"]', dataType: 'Float32', noData: null, scale: 0.5, offset: 10, unit: 'm' });
  assert.match(vrt, /a&amp;b&lt;c&gt;\.tif/); assert.match(vrt, /GEOGCRS\[&quot;x&quot;\]/); assert.doesNotMatch(vrt, /NoDataValue/); assert.match(vrt, /<MaskBand>/);
});

test('group tables migrate an existing jobs database and freeze exactly one publish job per manifest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tileo-groups-'));
  try {
    const path = join(dir, 'jobs.sqlite');
    const legacy = new Jobs(path);
    legacy.enqueue({ id: 'legacy-job', filename: 'old.tif', input: 'old.tif', sha256: 'x', size: 1, options: parseOptions({}) });
    legacy.close();
    const jobs = new Jobs(path), groups = new ElevationGroups(jobs.db);
    assert.equal(jobs.get('legacy-job')?.filename, 'old.tif');
    const tables = jobs.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row: any) => row.name);
    assert.ok(tables.includes('elevation_groups') && tables.includes('elevation_group_files'));
    new ElevationGroups(jobs.db); // idempotent migration
    const group = groups.create('Alun-alun', ['a.tif', 'b.tif'], Date.now() + 1000);
    const [first] = groups.files(group.id);
    groups.beginUpload(group.id, first!.fileId);
    groups.resetInterruptedUploads();
    assert.equal(groups.file(group.id, first!.fileId)?.state, 'PENDING');
    assert.equal(groups.file(group.id, first!.fileId)?.code, 'UPLOAD_INTERRUPTED');
    let enqueued = 0;
    const enqueue = () => { enqueued++; return jobs.enqueue({ id: `00000000-0000-4000-8000-00000000000${enqueued}`, filename: 'g', input: `elevation-group-${group.id}`, sha256: 'h', size: 1, options: { ...parseOptions({}), pipeline: 'elevation-group', elevationGroupId: group.id } }); };
    const manifest = { layers: { dtm: { fileIds: [first!.fileId] } } };
    const one = groups.freeze(group.id, manifest, 'hash-1', {}, enqueue, () => {});
    const two = groups.freeze(group.id, manifest, 'hash-1', {}, enqueue, () => {});
    assert.equal(one.created, true); assert.equal(two.created, false); assert.equal(two.jobId, one.jobId); assert.equal(enqueued, 1);
    assert.throws(() => groups.freeze(group.id, manifest, 'hash-2', {}, enqueue, () => {}), (error: any) => error.statusCode === 409);
    assert.throws(() => groups.beginUpload(group.id, first!.fileId), (error: any) => error.code === 'GROUP_FROZEN');
    assert.equal(groups.byJob(one.jobId)?.id, group.id);
    // A failed validation inside the transaction leaves no job behind.
    const other = groups.create('B', ['c.tif'], Date.now() + 1000);
    assert.throws(() => groups.freeze(other.id, manifest, 'h', {}, enqueue, () => { throw new Error('changed'); }), /changed/);
    assert.equal(groups.get(other.id)?.jobId, null);
    assert.equal(groups.expiredDrafts(Date.now() + 5000).includes(other.id), true);
    jobs.close();
    // The same file opened read-only by a second connection still sees the frozen state.
    const reader = new Database(path, { readonly: true });
    assert.equal((reader.prepare('SELECT count(*) n FROM jobs').get() as { n: number }).n, 2);
    reader.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
