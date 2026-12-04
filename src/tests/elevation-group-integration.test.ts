// End-to-end elevation groups with real GDAL: HTTP upload → publish → the
// real worker process → verified COG mosaics → BBOX subsets.
// Run with TILEO_INTEGRATION=1 (requires GDAL command-line tools).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request } from 'node:http';
import { createWriteStream } from 'node:fs';
import { ZipFile } from 'yazl';
import { mkdtemp, readFile, readdir, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const integration = process.env.TILEO_INTEGRATION === '1';

test('elevation groups: upload, priority mosaics, verified COGs and BBOX subsets', { skip: !integration, timeout: 600_000 }, async t => {
  const data = await mkdtemp(join(tmpdir(), 'tileo-groups-e2e-'));
  const fixtures = await mkdtemp(join(tmpdir(), 'tileo-groups-fixtures-'));
  process.env.TILEO_DATA_DIR = data; process.env.TILEO_DISK_RESERVE_MB = '0';
  const { config } = await import('../config.js');
  const { run } = await import('../process.js');
  const { createApp } = await import('../api.js');
  const { Jobs } = await import('../jobs.js');
  const jobs = new Jobs();
  const app = await createApp(jobs);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  let worker: ChildProcess | undefined;
  const gdal = (tool: string, args: string[]) => run(tool, args, { capture: true, timeoutMs: 60000 });
  const info = async (path: string, extra: string[] = []) => JSON.parse(await gdal('gdalinfo', ['-json', ...extra, path]));
  // Row-major raw samples and validity (0/255) of band 1 via XYZ.
  const grid = async (path: string, band: string = '1', unscale = false) => {
    const out = join(fixtures, `grid-${Math.random().toString(36).slice(2)}.xyz`);
    await gdal('gdal_translate', ['-q', '-of', 'XYZ', '-ot', 'Float64', ...(unscale ? ['-unscale'] : []), '-b', band, path, out]);
    const values = (await readFile(out, 'utf8')).trim().split('\n').map(line => Number(line.trim().split(/\s+/)[2]));
    await rm(out, { force: true });
    return values;
  };
  const pixels = async (path: string) => {
    const meta = await info(path);
    const [values, mask] = await Promise.all([grid(path), grid(path, 'mask')]);
    return { width: meta.size[0] as number, height: meta.size[1] as number, at: (row: number, col: number) => ({ value: values[row * meta.size[0] + col]!, valid: mask[row * meta.size[0] + col]! > 0 }), values, mask, meta };
  };
  const ascii = async (name: string, cols: number, rows: number, x: number, y: number, cell: number, value: (r: number, c: number) => number, noData = -9999) => {
    const path = join(fixtures, `${name}.asc`);
    await writeFile(path, `ncols ${cols}\nnrows ${rows}\nxllcorner ${x}\nyllcorner ${y}\ncellsize ${cell}\nNODATA_value ${noData}\n` + Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => value(r, c)).join(' ')).join('\n') + '\n');
    return path;
  };
  try {
    // --- Fixtures -----------------------------------------------------------
    // DTM A: UTM 48S, 10 m, Float32 with scale/offset, NoData hole at (10,3), value 0 at (2,10), negatives.
    const dtmA = join(fixtures, 'dtm-a.tif'), dtmB = join(fixtures, 'dtm-b.tif'), dsm = join(fixtures, 'dsm.tif'), dem = join(fixtures, 'dem.tif');
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748', '-ot', 'Float32', '-a_scale', '0.5', '-a_offset', '10', await ascii('a', 20, 20, 700000, 9309800, 10, (r, c) => r === 10 && c === 3 ? -9999 : r * 20 + c - 50), dtmA]);
    // DTM B: overlaps A's last five columns; mask-only source (no NoData) with one masked pixel at (5,2).
    const bNoData = join(fixtures, 'b-nodata.tif'), bAlpha = join(fixtures, 'b-alpha.tif');
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748', '-ot', 'Float32', '-a_scale', '0.5', '-a_offset', '10', await ascii('b', 20, 20, 700150, 9309800, 10, (r, c) => r === 5 && c === 2 ? -9999 : 1000 + r * 20 + c), bNoData]);
    await gdal('gdalwarp', ['-q', '-dstalpha', '-r', 'near', bNoData, bAlpha]);
    await run('gdal_translate', ['-q', '-b', '1', '-mask', '2', '-a_nodata', 'none', bAlpha, dtmB], { env: { ...process.env, GDAL_TIFF_INTERNAL_MASK: 'YES' } });
    // DSM: compound CRS with EGM2008 heights (metadata provides unit, reference and datum), 5 m grid.
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748+3855', '-ot', 'Float32', await ascii('dsm', 10, 10, 700000, 9309950, 5, (r, c) => 50 + r + c, -32768), dsm]);
    // DEM: geographic Int16 with NoData at (3,3) and an exact zero.
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:4326', '-ot', 'Int16', await ascii('dem', 8, 8, 106.81, -6.25, 0.001, (r, c) => r === 3 && c === 3 ? -9999 : r * 8 + c - 5), dem]);
    const datumConflict = join(fixtures, 'egm96.tif');
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748+5773', '-ot', 'Float32', await ascii('dsm96', 10, 10, 700050, 9309950, 5, () => 1, -32768), datumConflict]);
    assert.deepEqual((await info(dtmB)).bands[0].mask.flags, ['PER_DATASET']);

    const json = (method: string, url: string, payload?: unknown) => app.inject({ method: method as 'GET', url, ...(payload !== undefined ? { payload: payload as object } : {}) });
    const upload = async (groupId: string, fileId: string, path: string) => app.inject({ method: 'POST', url: `/api/elevation-groups/${groupId}/files/${fileId}`, headers: { 'content-type': 'application/octet-stream' }, payload: await readFile(path) });

    // --- Group 1: two neighbouring DTMs, one DSM, one DEM, plus a bad file ---
    const created = await json('POST', '/api/elevation-groups', { name: 'Alun-alun Kidul', files: ['dtm-a.tif', 'dtm-b.tif', 'dsm.tif', 'dem.tif', 'broken.tif'] });
    assert.equal(created.statusCode, 201, created.body);
    const g1 = created.json(); assert.equal(g1.status, 'DRAFT'); assert.equal(g1.files.length, 5);
    const slot = (group: any, name: string) => group.files.find((file: any) => file.filename === name).fileId as string;
    for (const [name, path] of [['dtm-a.tif', dtmA], ['dtm-b.tif', dtmB], ['dsm.tif', dsm], ['dem.tif', dem]] as const) {
      const response = await upload(g1.groupId, slot(g1, name), path);
      assert.equal(response.statusCode, 200, `${name}: ${response.body}`);
      assert.equal(response.json().file.state, 'READY');
    }
    const broken = join(fixtures, 'broken.tif'); await writeFile(broken, 'definitely not a tiff');
    const rejected = await upload(g1.groupId, slot(g1, 'broken.tif'), broken);
    assert.equal(rejected.statusCode, 422); assert.equal(rejected.json().error.code, 'NOT_GEOTIFF'); assert.equal(rejected.json().error.fileId, slot(g1, 'broken.tif'));
    let detail = (await json('GET', `/api/elevation-groups/${g1.groupId}`)).json();
    assert.equal(detail.files.find((file: any) => file.filename === 'dsm.tif').inspection.metadata.verticalDatum, 'EGM2008 geoid');
    assert.equal(detail.files.find((file: any) => file.filename === 'dtm-b.tif').inspection.mask, 'per-dataset');
    const manifest1 = { layers: {
      dtm: { fileIds: [slot(g1, 'dtm-a.tif'), slot(g1, 'dtm-b.tif')], unit: 'm', heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' },
      dsm: { fileIds: [slot(g1, 'dsm.tif')] },
      dem: { fileIds: [slot(g1, 'dem.tif')], unit: 'm', heightReference: 'ellipsoid' },
    } };
    // The rejected slot blocks publishing until it is re-uploaded or removed.
    const blocked = await json('POST', `/api/elevation-groups/${g1.groupId}/plan`, manifest1);
    assert.equal(blocked.json().ok, false); assert.equal(blocked.json().issues[0].code, 'FILE_NOT_READY');
    assert.equal((await json('DELETE', `/api/elevation-groups/${g1.groupId}/files/${slot(g1, 'broken.tif')}`)).statusCode, 200);
    const plan = (await json('POST', `/api/elevation-groups/${g1.groupId}/plan`, manifest1)).json();
    assert.equal(plan.ok, true, JSON.stringify(plan.issues));
    assert.deepEqual([plan.layers.dtm.width, plan.layers.dtm.height], [35, 20]);
    assert.equal(plan.layers.dtm.noData, null, 'mixed NoData/mask sources publish a mask-only mosaic');
    assert.equal(plan.layers.dsm.verticalDatum, 'EGM2008 geoid');
    assert.equal(plan.layers.dtm.overlaps.length, 1);
    const subsetUrl = (groupId: string, kind: string, bbox: number[], width = 64, height = 64) => `/api/elevation-groups/${groupId}/layers/${kind}/subset?${new URLSearchParams({ bbox: bbox.join(','), width: String(width), height: String(height) })}`;
    assert.equal((await json('GET', subsetUrl(g1.groupId, 'dtm', [106.8, -6.25, 106.9, -6.15]))).statusCode, 409, 'draft groups are not ready');
    // Concurrent identical publishes create one job.
    const [p1, p2] = await Promise.all([json('POST', `/api/elevation-groups/${g1.groupId}/publish`, manifest1), json('POST', `/api/elevation-groups/${g1.groupId}/publish`, manifest1)]);
    assert.equal(p1.statusCode, 202, p1.body); assert.equal(p2.statusCode, 202, p2.body);
    assert.equal(p1.json().jobId, p2.json().jobId);
    assert.equal(jobs.list().filter(job => job.options.elevationGroupId === g1.groupId).length, 1);
    const changed = await json('POST', `/api/elevation-groups/${g1.groupId}/publish`, { layers: { ...manifest1.layers, dtm: { ...manifest1.layers.dtm, fileIds: [...manifest1.layers.dtm.fileIds].reverse() } } });
    assert.equal(changed.statusCode, 409);
    assert.equal((await upload(g1.groupId, slot(g1, 'dem.tif'), dem)).statusCode, 409, 'frozen groups reject uploads');
    assert.equal((await json('DELETE', `/api/elevation-groups/${g1.groupId}`)).json().error.code, 'GROUP_BUSY');
    assert.equal((await json('DELETE', `/api/jobs/${p1.json().jobId}`)).statusCode, 409, 'group jobs are deleted with their group');

    // --- Group 2: same DTMs, reversed priority; interrupted upload, then retry --
    const g2 = (await json('POST', '/api/elevation-groups', { name: 'Reversed', files: ['dtm-b.tif', 'dtm-a.tif'] })).json();
    assert.equal((await upload(g2.groupId, slot(g2, 'dtm-b.tif'), dtmB)).statusCode, 200);
    await new Promise<void>(resolve => {
      const url = new URL(`${address}/api/elevation-groups/${g2.groupId}/files/${slot(g2, 'dtm-a.tif')}`);
      const partial = request(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': '100000' } });
      partial.on('error', () => resolve());
      partial.write(Buffer.alloc(1000, 1), () => setTimeout(() => { partial.destroy(); resolve(); }, 200));
    });
    let interrupted: any;
    for (let i = 0; i < 50; i++) { interrupted = (await json('GET', `/api/elevation-groups/${g2.groupId}`)).json().files.find((file: any) => file.filename === 'dtm-a.tif'); if (interrupted.state !== 'UPLOADING') break; await sleep(100); }
    assert.equal(interrupted.state, 'PENDING'); assert.match(interrupted.code, /UPLOAD_(INTERRUPTED|FAILED|INCOMPLETE)/);
    assert.equal((await readdir(join(data, 'elevation-groups', g2.groupId, 'staging')).catch(() => [])).length, 0, 'staging is cleaned');
    assert.equal((await upload(g2.groupId, slot(g2, 'dtm-a.tif'), dtmA)).statusCode, 200, 'the failed slot can be retried');
    const manifest2 = { layers: { dtm: { fileIds: [slot(g2, 'dtm-b.tif'), slot(g2, 'dtm-a.tif')], unit: 'm', heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' } } };
    const published2 = (await json('POST', `/api/elevation-groups/${g2.groupId}/publish`, manifest2)).json();
    // Cancel while queued, then retry with the same frozen manifest.
    assert.equal((await json('POST', `/api/jobs/${published2.jobId}/cancel`)).json().status, 'CANCELLED');
    assert.equal((await json('GET', `/api/elevation-groups/${g2.groupId}`)).json().status, 'CANCELLED');
    assert.equal((await json('POST', `/api/jobs/${published2.jobId}/retry`)).json().status, 'QUEUED');

    // --- Vertical datum conflict inside one kind is rejected at publish ---------
    const g3 = (await json('POST', '/api/elevation-groups', { name: 'Conflict', files: ['egm2008.tif', 'egm96.tif'] })).json();
    await upload(g3.groupId, slot(g3, 'egm2008.tif'), dsm); await upload(g3.groupId, slot(g3, 'egm96.tif'), datumConflict);
    const conflict = await json('POST', `/api/elevation-groups/${g3.groupId}/publish`, { layers: { dsm: { fileIds: [slot(g3, 'egm2008.tif'), slot(g3, 'egm96.tif')] } } });
    assert.equal(conflict.statusCode, 422); assert.ok(conflict.json().error.issues.some((issue: any) => issue.code === 'VERTICAL_DATUM_CONFLICT'), conflict.body);

    // --- Real worker -----------------------------------------------------------
    worker = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'worker.js')], { env: { ...process.env, TILEO_DATA_DIR: data, TILEO_DISK_RESERVE_MB: '0' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let workerErrors = ''; worker.stderr!.on('data', chunk => { workerErrors += chunk; });
    const waitFor = async (groupId: string) => {
      for (let i = 0; i < 600; i++) {
        const group = (await json('GET', `/api/elevation-groups/${groupId}`)).json();
        if (group.status === 'READY') return group;
        if (['FAILED', 'CANCELLED'].includes(group.status)) assert.fail(`${group.name}: ${group.job?.code} ${group.job?.error}\n${workerErrors}`);
        await sleep(200);
      }
      assert.fail('group did not become ready');
    };
    const ready1 = await waitFor(g1.groupId), ready2 = await waitFor(g2.groupId);
    assert.deepEqual(ready1.kinds, ['dem', 'dsm', 'dtm']);
    assert.ok(ready1.layers.dtm.verification.pixels >= 35 * 20);
    const output1 = join(data, 'output', jobs.get(ready1.jobId)!.output!), output2 = join(data, 'output', jobs.get(ready2.jobId)!.output!);

    // --- Mosaic semantics --------------------------------------------------------
    const m1 = await pixels(join(output1, 'dtm.tif')), m2 = await pixels(join(output2, 'dtm.tif'));
    assert.equal(m1.meta.metadata?.IMAGE_STRUCTURE?.LAYOUT, 'COG');
    assert.deepEqual(m1.meta.bands[0].mask.flags, ['PER_DATASET']);
    assert.equal(m1.meta.bands[0].scale, 0.5); assert.equal(m1.meta.bands[0].offset, 10);
    assert.equal(m1.meta.metadata[''].TILEO_VERTICAL_DATUM, 'EGM2008 geoid');
    assert.deepEqual(m1.at(0, 0), { value: -50, valid: true }, 'negative values survive');
    assert.deepEqual(m1.at(2, 10), { value: 0, valid: true }, 'a valid zero stays valid');
    assert.equal(m1.at(10, 3).valid, false, 'holes stay invalid');
    assert.deepEqual(m1.at(0, 15), { value: 1000, valid: true }, 'last source wins on overlap');
    assert.deepEqual(m2.at(0, 15), { value: -35, valid: true }, 'reversed priority flips only the overlap');
    assert.deepEqual(m1.at(5, 17), { value: 67, valid: true }, 'a masked pixel in the priority source reveals the source below');
    assert.deepEqual(m2.at(5, 17), { value: 67, valid: true });
    assert.deepEqual(m1.at(0, 34), { value: 1019, valid: true }, 'DTM B coverage');
    // Only overlapping valid pixels differ between the two priority orders.
    for (let r = 0; r < 20; r++) for (let c = 0; c < 35; c++) {
      const a = m1.at(r, c), b = m2.at(r, c);
      if (c >= 15 && c < 20 && !(r === 5 && c === 17)) continue;
      assert.deepEqual(a, b, `pixel ${r},${c}`);
    }
    // Scale/offset are stored once: a reader that unscales gets physical metres.
    assert.equal((await grid(join(output1, 'dtm.tif'), '1', true))[15], 1000 * 0.5 + 10);
    const dsmInfo = await info(join(output1, 'dsm.tif'));
    assert.match(dsmInfo.coordinateSystem.wkt, /EGM2008/); assert.equal(dsmInfo.bands[0].noDataValue, -32768);

    // --- BBOX subsets --------------------------------------------------------------
    const exact = await app.inject(subsetUrl(g1.groupId, 'dem', [106.81, -6.25, 106.818, -6.242], 8, 8));
    assert.equal(exact.statusCode, 200, exact.body); assert.equal(exact.headers['content-type'], 'image/tiff');
    const exactPath = join(fixtures, 'dem-subset.tif'); await writeFile(exactPath, exact.rawPayload);
    const sub = await pixels(exactPath), src = await pixels(dem);
    assert.deepEqual(sub.values, src.values, 'identity grid reproduces DEM samples exactly'); assert.deepEqual(sub.mask, src.mask);
    assert.equal(sub.meta.stac?.['proj:epsg'], 4326); assert.deepEqual(sub.meta.bands[0].mask.flags, ['PER_DATASET']);
    assert.equal(sub.meta.metadata[''].TILEO_HEIGHT_REFERENCE, 'ellipsoid'); assert.equal(sub.meta.metadata[''].TILEO_DECLARED_UNIT, 'm');
    assert.deepEqual(sub.meta.cornerCoordinates.upperLeft, [106.81, -6.242]); assert.deepEqual(sub.meta.cornerCoordinates.lowerRight, [106.818, -6.25]);
    // Across the DTM seam from a projected source: values come from both files.
    const dtmBounds = ready1.layers.dtm.bounds as number[];
    const seam = await app.inject(subsetUrl(g1.groupId, 'dtm', dtmBounds, 70, 40));
    assert.equal(seam.statusCode, 200, seam.body);
    const seamPath = join(fixtures, 'dtm-seam.tif'); await writeFile(seamPath, seam.rawPayload);
    const seamPixels = await pixels(seamPath), valid = seamPixels.values.filter((_, i) => seamPixels.mask[i]! > 0);
    assert.ok(valid.some(value => value < 1000) && valid.some(value => value >= 1000), 'both DTM sources contribute');
    assert.equal(seamPixels.meta.bands[0].scale, 0.5); assert.equal(seamPixels.meta.metadata[''].TILEO_VERTICAL_DATUM, 'EGM2008 geoid');
    assert.equal(seamPixels.meta.metadata[''].TILEO_ELEVATION_KIND, 'dtm');
    // Partial coverage keeps the requested grid; outside pixels are invalid.
    const width = dtmBounds[2]! - dtmBounds[0]!;
    const partial = await app.inject(subsetUrl(g1.groupId, 'dtm', [dtmBounds[0]! - width, dtmBounds[1]!, dtmBounds[2]!, dtmBounds[3]!], 40, 20));
    assert.equal(partial.statusCode, 200);
    const partialPath = join(fixtures, 'partial.tif'); await writeFile(partialPath, partial.rawPayload);
    const partialPixels = await pixels(partialPath);
    assert.deepEqual([partialPixels.width, partialPixels.height], [40, 20]);
    assert.ok(Array.from({ length: 20 }, (_, r) => partialPixels.at(r, 0).valid).every(v => !v), 'left half is outside coverage');
    // No intersection, or an all-NoData grid, returns 204 with an empty body.
    const outside = await app.inject(subsetUrl(g1.groupId, 'dem', [10, 10, 11, 11]));
    assert.equal(outside.statusCode, 204); assert.equal(outside.body, '');
    const hole = await app.inject(subsetUrl(g1.groupId, 'dem', [106.813, -6.246, 106.814, -6.245], 1, 1));
    assert.equal(hole.statusCode, 204, 'a grid whose only pixel is NoData is empty');
    // Documented error statuses.
    assert.equal((await app.inject(subsetUrl(g1.groupId, 'dtm', [1, 1, 0, 2]))).json().error.code, 'BBOX_CROSSES_ANTIMERIDIAN');
    assert.equal((await app.inject(`/api/elevation-groups/${g1.groupId}/layers/dtm/subset?bbox=1,2,3`)).statusCode, 400);
    assert.equal((await app.inject(subsetUrl(g1.groupId, 'dtm', dtmBounds, 5000, 10))).statusCode, 413);
    assert.equal((await app.inject(subsetUrl(g2.groupId, 'dem', dtmBounds))).statusCode, 404, 'kind not in group');
    assert.equal((await app.inject(subsetUrl(g1.groupId, 'slope', dtmBounds))).statusCode, 404);
    assert.equal((await app.inject(subsetUrl('00000000-0000-4000-8000-000000000000', 'dtm', dtmBounds))).statusCode, 404);
    const savedConcurrency = config.subsetConcurrency; config.subsetConcurrency = 0;
    try { assert.equal((await app.inject(subsetUrl(g1.groupId, 'dtm', dtmBounds))).statusCode, 429); } finally { config.subsetConcurrency = savedConcurrency; }
    const savedToken = config.token; config.token = 'integration-token-0123456789abcdef';
    try {
      assert.equal((await app.inject(subsetUrl(g1.groupId, 'dtm', dtmBounds))).statusCode, 401);
      assert.equal((await app.inject({ url: subsetUrl(g1.groupId, 'dtm', dtmBounds), headers: { authorization: `Bearer ${config.token}` } })).statusCode, 200);
    } finally { config.token = savedToken; }
    // The published COG supports HTTP Range for GDAL /vsicurl/ and QGIS.
    const range = await app.inject({ url: `/api/elevation-groups/${g1.groupId}/layers/dtm/cog`, headers: { range: 'bytes=0-3' } });
    assert.equal(range.statusCode, 206); assert.deepEqual([...range.rawPayload], [0x49, 0x49, 0x2a, 0]);
    // A client that disconnects mid-request leaves no scratch behind.
    await new Promise<void>(resolve => {
      const r = request(new URL(`${address}${subsetUrl(g1.groupId, 'dtm', dtmBounds, 4096, 1024)}`));
      r.on('error', () => resolve()); r.end(); setTimeout(() => { r.destroy(); resolve(); }, 30);
    });
    for (let i = 0; i < 100 && (await readdir(join(data, 'scratch'))).some(name => name.startsWith('subset-')); i++) await sleep(100);
    assert.deepEqual((await readdir(join(data, 'scratch'))).filter(name => name.startsWith('subset-')), []);

    // --- Latency (diagnostic): p50/p95 across the seam ----------------------------
    for (const side of [512, 1024]) {
      const times: number[] = [];
      for (let i = 0; i < 5; i++) { const start = performance.now(); const r = await app.inject(subsetUrl(g1.groupId, 'dtm', dtmBounds, side, side)); assert.equal(r.statusCode, 200); times.push(performance.now() - start); }
      times.sort((a, b) => a - b);
      t.diagnostic(`subset ${side}² across seam: p50 ${times[2]!.toFixed(0)} ms, p95 ${times[4]!.toFixed(0)} ms`);
    }

    // --- Data preparation in the console -----------------------------------------------
    // ref: compound CRS, 10 m. nocrs: same grid 200 m east, no CRS (held, then a CRS is assigned).
    // coarse: 20 m on a grid offset by 5 m (resampled onto ref's grid).
    const ref = join(fixtures, 'ref.tif'), nocrs = join(fixtures, 'nocrs.tif'), coarse = join(fixtures, 'coarse.tif'), extra = join(fixtures, 'extra.tif');
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748+3855', '-ot', 'Float32', await ascii('ref', 20, 20, 700000, 9309800, 10, (r, c) => 100 + r + c), ref]);
    await gdal('gdal_translate', ['-q', '-ot', 'Float32', await ascii('nocrs', 20, 20, 700200, 9309800, 10, (r, c) => 200 + r + c), nocrs]);
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748+3855', '-ot', 'Float32', await ascii('coarse', 10, 10, 700405, 9309805, 20, (r, c) => 300 + r + c), coarse]);
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748+3855', '-ot', 'Float32', await ascii('extra', 20, 20, 700000, 9310000, 10, (r, c) => 400 + r + c), extra]);
    assert.equal((await info(nocrs)).coordinateSystem, undefined);
    const gp = (await json('POST', '/api/elevation-groups', { name: 'Prep', files: ['ref.tif', 'nocrs.tif', 'coarse.tif'] })).json();
    for (const [name, path] of [['ref.tif', ref], ['nocrs.tif', nocrs], ['coarse.tif', coarse]] as const) assert.equal((await upload(gp.groupId, slot(gp, name), path)).statusCode, 200, name);
    const held = (await json('GET', `/api/elevation-groups/${gp.groupId}`)).json().files.find((file: any) => file.filename === 'nocrs.tif');
    assert.equal(held.state, 'HELD'); assert.equal(held.code, 'MISSING_CRS'); assert.equal(held.diagnosis.coordinates, 'meters'); assert.equal(held.diagnosis.crs, null);
    const prepUrl = (name: string) => `/api/elevation-groups/${gp.groupId}/files/${slot(gp, name)}/prepare`;
    const allDtm = { layers: { dtm: { fileIds: [slot(gp, 'ref.tif'), slot(gp, 'nocrs.tif'), slot(gp, 'coarse.tif')] } } };
    assert.ok((await json('POST', `/api/elevation-groups/${gp.groupId}/plan`, allDtm)).json().issues.some((issue: any) => issue.code === 'FILE_NOT_READY' && /needs preparation/.test(issue.message)));
    assert.equal((await json('POST', prepUrl('nocrs.tif'), { assignCrs: 'EPSG:999999' })).json().error.code, 'INVALID_CRS');
    assert.equal((await json('POST', prepUrl('nocrs.tif'), { assignCrs: 'utm' })).statusCode, 400);
    assert.equal((await json('POST', prepUrl('nocrs.tif'), {})).statusCode, 400);
    const assigned = await json('POST', prepUrl('nocrs.tif'), { assignCrs: 'EPSG:32748+3855' });
    assert.equal(assigned.statusCode, 200, assigned.body);
    assert.equal(assigned.json().file.state, 'READY'); assert.equal(assigned.json().record.pixelsUnchanged, true);
    assert.equal(assigned.json().record.checksum.before, assigned.json().record.checksum.after);
    assert.equal(assigned.json().file.inspection.crs.vertical.name, 'EGM2008 height');
    // CRS normalisation with consent, and non-destructive reset to the original upload.
    const stripped = (await json('POST', prepUrl('ref.tif'), { normalize: { mode: 'strip-vertical' } })).json();
    assert.equal(stripped.file.inspection.crs.vertical, null); assert.equal(stripped.record.pixelsUnchanged, true); assert.equal(stripped.file.hasOriginal, true);
    assert.equal((await json('POST', prepUrl('ref.tif'), { normalize: { mode: 'strip-vertical' } })).json().error.code, 'NOTHING_TO_STRIP');
    const restored = (await json('POST', `/api/elevation-groups/${gp.groupId}/files/${slot(gp, 'ref.tif')}/reset`)).json();
    assert.equal(restored.file.inspection.crs.vertical.name, 'EGM2008 height'); assert.deepEqual(restored.file.prepared, []); assert.equal(restored.file.hasOriginal, false);
    assert.equal((await json('POST', `/api/elevation-groups/${gp.groupId}/files/${slot(gp, 'ref.tif')}/reset`)).json().error.code, 'NO_ORIGINAL');
    assert.equal((await json('POST', prepUrl('nocrs.tif'), { normalize: { mode: 'reproject', targetCrs: 'EPSG:3857+3855', method: 'bilinear' } })).statusCode, 400);
    const mercator = (await json('POST', prepUrl('nocrs.tif'), { normalize: { mode: 'reproject', targetCrs: 'EPSG:3857', method: 'cubicspline' } })).json();
    assert.equal(mercator.file.inspection.crs.id, 'EPSG:3857'); assert.equal(mercator.record.pixelsUnchanged, false); assert.equal(mercator.file.prepared.length, 2);
    const original = (await json('POST', `/api/elevation-groups/${gp.groupId}/files/${slot(gp, 'nocrs.tif')}/reset`)).json();
    assert.equal(original.file.state, 'HELD', 'the original upload had no CRS');
    assert.equal((await json('POST', prepUrl('nocrs.tif'), { assignCrs: 'EPSG:32748+3855' })).json().file.state, 'READY');
    assert.ok((await json('POST', `/api/elevation-groups/${gp.groupId}/plan`, allDtm)).json().issues.some((issue: any) => issue.code === 'RESOLUTION_MISMATCH'));
    const resampled = await json('POST', prepUrl('coarse.tif'), { resample: { referenceFileId: slot(gp, 'ref.tif'), method: 'bilinear' } });
    assert.equal(resampled.statusCode, 200, resampled.body);
    assert.equal(resampled.json().record.pixelsUnchanged, false); assert.deepEqual(resampled.json().file.inspection.pixelSize, [10, 10]);
    assert.equal(resampled.json().file.prepared.length, 1);
    const prepPlan = (await json('POST', `/api/elevation-groups/${gp.groupId}/plan`, allDtm)).json();
    assert.equal(prepPlan.ok, true, JSON.stringify(prepPlan.issues));
    assert.equal(prepPlan.layers.dtm.verticalDatum, 'EGM2008 geoid');
    assert.equal((await json('POST', `/api/elevation-groups/${gp.groupId}/publish`, allDtm)).statusCode, 202);
    assert.equal((await json('POST', prepUrl('ref.tif'), { noData: -1 })).statusCode, 409, 'frozen groups cannot be prepared');
    const ready3 = await waitFor(gp.groupId);
    const m3 = await pixels(join(data, 'output', jobs.get(ready3.jobId)!.output!, 'dtm.tif'));
    // The resampled tile reaches 5 m above the others, snapped outwards to one extra 10 m row.
    assert.deepEqual(m3.meta.size, [61, 21], 'ref, nocrs and the resampled tile share one grid');
    assert.deepEqual(m3.at(1, 20), { value: 200, valid: true }, 'the file whose CRS was assigned keeps its values');
    assert.equal(m3.at(0, 0).valid, false);

    // --- Revisions: add files and reprocess ------------------------------------------------
    assert.equal((await json('POST', `/api/elevation-groups/${gp.groupId}/revise`, { name: '' })).statusCode, 400);
    const revised = await json('POST', `/api/elevation-groups/${gp.groupId}/revise`, {});
    assert.equal(revised.statusCode, 201, revised.body);
    const r1 = revised.json();
    assert.equal(r1.status, 'DRAFT'); assert.equal(r1.name, 'Prep (rev 2)'); assert.equal(r1.revision, 2); assert.equal(r1.revisionOf.groupId, gp.groupId);
    assert.equal(r1.files.length, 3); assert.ok(r1.files.every((file: any) => file.state === 'READY'));
    assert.deepEqual(r1.seed.layers.dtm.fileIds, r1.files.map((file: any) => file.fileId), 'the seed manifest keeps kinds and priority');
    assert.equal(r1.files.find((file: any) => file.filename === 'coarse.tif').prepared.length, 1, 'preparation history follows the file');
    assert.equal((await json('GET', `/api/elevation-groups/${gp.groupId}`)).json().supersededBy.groupId, r1.groupId);
    const withExtra = (await json('POST', `/api/elevation-groups/${r1.groupId}/files`, { files: ['extra.tif'] })).json();
    assert.equal((await upload(r1.groupId, slot(withExtra, 'extra.tif'), extra)).statusCode, 200);
    const revisedManifest = { layers: { dtm: { fileIds: [...r1.seed.layers.dtm.fileIds, slot(withExtra, 'extra.tif')] } } };
    assert.equal((await json('POST', `/api/elevation-groups/${r1.groupId}/publish`, revisedManifest)).statusCode, 202);
    const readyR1 = await waitFor(r1.groupId);
    assert.equal(readyR1.layers.dtm.sourceCount, 4);
    assert.equal(readyR1.layers.dtm.height, 40, 'the extra tile extends the mosaic north');

    // --- Terrain tiles from a published layer ---------------------------------------------------
    assert.equal(readyR1.layers.dtm.terrainZoom.max, 14, '10 m pixels give native zoom 14');
    const tooDeep = await json('POST', `/api/elevation-groups/${r1.groupId}/layers/dtm/tiles`, { output: 'terrarium', minZoom: 12, maxZoom: 18 });
    assert.equal(tooDeep.statusCode, 400); assert.equal(tooDeep.json().error.code, 'EXCESSIVE_ZOOM');
    assert.equal((await json('POST', `/api/elevation-groups/${r1.groupId}/layers/dtm/tiles`, { output: 'cog' })).statusCode, 400);
    assert.equal((await json('POST', `/api/elevation-groups/${r1.groupId}/layers/dtm/tiles`, { output: 'terrarium', colour: 'red' })).statusCode, 400);
    const terrainRequest = await json('POST', `/api/elevation-groups/${r1.groupId}/layers/dtm/tiles`, { output: 'terrarium', minZoom: 12, maxZoom: 14, terrainNoDataHeight: -10, exportPmtiles: true });
    assert.equal(terrainRequest.statusCode, 202, terrainRequest.body);
    const terrainJobId = terrainRequest.json().output.jobId as string;
    for (let i = 0; i < 600 && ['QUEUED', 'RUNNING'].includes(jobs.get(terrainJobId)!.status); i++) await sleep(200);
    const terrainJob = jobs.get(terrainJobId)!;
    assert.equal(terrainJob.status, 'SUCCEEDED', `${terrainJob.code} ${terrainJob.error}\n${workerErrors}`);
    assert.equal(terrainJob.metadata?.format, 'terrarium'); assert.deepEqual((terrainJob.metadata?.group as any).groupId, r1.groupId);
    const withOutput = (await json('GET', `/api/elevation-groups/${r1.groupId}`)).json();
    assert.equal(withOutput.outputs.length, 1); assert.equal(withOutput.outputs[0].status, 'SUCCEEDED'); assert.equal(withOutput.outputs[0].kind, 'dtm');
    // Processed results: a search that matches a derived job shows its group once, and job-only views omit both.
    const search = async (query: string) => (await json('GET', `/api/processed-results?${query}`)).json() as { total: number; items: { id: string; type: string }[] };
    const byDerived = await search(`q=${terrainJobId}`);
    assert.deepEqual(byDerived.items.map(item => [item.type, item.id]), [['group', r1.groupId]], 'derived job search returns its group once');
    const byGroupId = await search(`q=${r1.groupId}`);
    assert.equal(byGroupId.items.filter(item => item.id === r1.groupId).length, 1, 'group search returns the group once');
    assert.ok(!(await search('type=job')).items.some(item => item.id === terrainJobId), 'group-owned jobs are not listed as separate results');
    assert.equal(byDerived.total, 1, 'the search total counts the group once');
    const secondPage = await search(`q=${terrainJobId}&pageSize=1&page=2`);
    assert.equal(secondPage.items.length, 0, 'a page past the single group is empty');
    // Group-owned jobs are renamed and downloaded through their group.
    assert.equal((await json('PATCH', `/api/jobs/${terrainJobId}`, { projectName: 'Terrain' })).statusCode, 409);
    assert.equal((await json('GET', `/api/jobs/${terrainJobId}/raw`)).statusCode, 409);
    const tilejson = (await json('GET', `/api/jobs/${terrainJobId}/tilejson`)).json();
    const [w, s, e, n] = tilejson.bounds as [number, number, number, number];
    const lon = (w + e) / 2, lat = (s + n) / 2, z = 14;
    const tx = Math.floor((lon + 180) / 360 * 2 ** z), ty = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
    const terrainTile = await app.inject(`/api/jobs/${terrainJobId}/tiles/${z}/${tx}/${ty}`);
    assert.equal(terrainTile.statusCode, 200, terrainTile.body); assert.deepEqual([...terrainTile.rawPayload.subarray(1, 4)], [0x50, 0x4e, 0x47]);
    const pmtiles = await app.inject(`/api/jobs/${terrainJobId}/download?file=pmtiles`);
    assert.equal(pmtiles.statusCode, 200); assert.equal(pmtiles.rawPayload.subarray(0, 7).toString(), 'PMTiles');
    // The terrain job keeps its own link to the COG: deleting it leaves the group intact.
    assert.equal((await json('DELETE', `/api/jobs/${terrainJobId}`)).statusCode, 200);
    assert.equal((await json('GET', `/api/elevation-groups/${r1.groupId}`)).json().outputs.length, 0);
    assert.equal((await json('GET', `/api/elevation-groups/${r1.groupId}/layers/dtm/cog`)).statusCode, 200);
    // Reprocess: a revision that is published at once with the same manifest.
    const reprocessed = await json('POST', `/api/elevation-groups/${gp.groupId}/revise`, { publish: true });
    assert.equal(reprocessed.statusCode, 201, reprocessed.body); assert.equal(reprocessed.json().revision, 3, 'numbered after the existing rev 2');
    assert.equal(reprocessed.json().name, 'Prep (rev 3)');
    const readyR2 = await waitFor(reprocessed.json().groupId);
    assert.equal(readyR2.layers.dtm.sourceCount, 3);
    // Deleting the original keeps the revisions' sources (hard links or copies).
    assert.equal((await json('DELETE', `/api/elevation-groups/${gp.groupId}`)).statusCode, 200);
    assert.equal((await json('GET', `/api/elevation-groups/${readyR2.groupId}/layers/dtm/cog`)).statusCode, 200);
    assert.equal((await json('POST', `/api/elevation-groups/${r1.groupId}/revise`, { publish: true })).statusCode, 201, 'revising a revision works after the original is gone');

    // --- Draft preview: per-block COGs + priority-ordered VRT ---------------------------------
    const gv = (await json('POST', '/api/elevation-groups', { name: 'VRT preview', files: ['a.tif', 'b.tif'] })).json();
    for (const [name, path] of [['a.tif', dtmA], ['b.tif', dtmB]] as const) assert.equal((await upload(gv.groupId, slot(gv, name), path)).statusCode, 200);
    const vrtLayers = { dtm: { fileIds: [slot(gv, 'a.tif'), slot(gv, 'b.tif')] } };
    assert.equal((await json('POST', `/api/elevation-groups/${gv.groupId}/preview`, { layers: vrtLayers, resampling: 'sideways' })).statusCode, 400);
    const building = await json('POST', `/api/elevation-groups/${gv.groupId}/preview`, { layers: vrtLayers });
    assert.equal(building.statusCode, 202, building.body);
    let pv: any;
    for (let i = 0; i < 300; i++) { pv = (await json('GET', `/api/elevation-groups/${gv.groupId}`)).json().preview; if (pv.state !== 'building') break; await sleep(100); }
    assert.equal(pv.state, 'ready', pv.error); assert.equal(pv.total, 2, 'two blocks converted to COG');
    const vk = pv.kinds.dtm; assert.equal(vk.blocks, 2); assert.equal(vk.maxzoom, 14);
    const cogs = await readdir(join(data, 'elevation-groups', gv.groupId, 'cog'));
    assert.equal(cogs.length, 2); assert.ok(cogs.every(name => /^[a-f0-9]{64}\.cog\.tif$/.test(name)), 'block COGs are content-addressed');
    const blockInfo = await info(join(data, 'elevation-groups', gv.groupId, 'cog', cogs[0]!));
    assert.equal(blockInfo.metadata?.IMAGE_STRUCTURE?.LAYOUT, 'COG');
    const vrtFile = (await readdir(join(data, 'elevation-groups', gv.groupId, 'preview'))).find(name => name.endsWith('.vrt'))!;
    const vrtText = await readFile(join(data, 'elevation-groups', gv.groupId, 'preview', vrtFile), 'utf8');
    // Each block appears for the band and (GDAL ≥ 3.12) for the mask band; compare first appearances.
    const order = [...new Set([...vrtText.matchAll(/([a-f0-9]{64})\.cog\.tif/g)].map(match => match[1]))];
    const detailFiles = (await json('GET', `/api/elevation-groups/${gv.groupId}`)).json().files;
    assert.deepEqual(order, [detailFiles[0].sha256, detailFiles[1].sha256], 'the VRT lists blocks in priority order (last wins)');
    // Same blocks, same priority as group 1's DTM: the VRT must match the verified mosaic pixel for pixel, mask included.
    const vrtPixels = await pixels(join(data, 'elevation-groups', gv.groupId, 'preview', vrtFile));
    assert.deepEqual([vrtPixels.width, vrtPixels.height], [m1.width, m1.height]);
    assert.deepEqual(vrtPixels.mask.map(v => v > 0), m1.mask.map(v => v > 0), 'VRT masks agree with the published mosaic');
    assert.deepEqual(vrtPixels.values.filter((_, i) => m1.mask[i]! > 0), m1.values.filter((_, i) => m1.mask[i]! > 0), 'VRT values agree with the published mosaic');
    // A tile over the seam carries both blocks; outside the coverage there is nothing.
    const [w0, s0, e0, n0] = vk.bounds as [number, number, number, number];
    const pz = 14, plon = (w0 + e0) / 2, plat = (s0 + n0) / 2;
    const ptx = Math.floor((plon + 180) / 360 * 2 ** pz), pty = Math.floor((1 - Math.asinh(Math.tan(plat * Math.PI / 180)) / Math.PI) / 2 * 2 ** pz);
    const tileUrl = (zz: number, xx: number, yy: number) => (vk.tiles as string).replace('{z}', String(zz)).replace('{x}', String(xx)).replace('{y}', String(yy));
    const previewTile = await app.inject(tileUrl(pz, ptx, pty));
    assert.equal(previewTile.statusCode, 200, previewTile.body); assert.equal(previewTile.headers['content-type'], 'image/png');
    assert.equal((await app.inject(tileUrl(pz, 0, 0))).statusCode, 204, 'outside the coverage');
    assert.equal((await app.inject(tileUrl(pz, ptx, pty))).rawPayload.equals(previewTile.rawPayload), true, 'served from the tile cache');
    assert.equal((await app.inject(tileUrl(pz, ptx, pty).replace(vk.version, '0000000000000000'))).statusCode, 404);
    // Incremental: reversing the priority only rebuilds the VRT, never the block COGs.
    const reversed = await json('POST', `/api/elevation-groups/${gv.groupId}/preview`, { layers: { dtm: { fileIds: [slot(gv, 'b.tif'), slot(gv, 'a.tif')] } } });
    assert.equal(reversed.statusCode, 202);
    for (let i = 0; i < 300; i++) { pv = (await json('GET', `/api/elevation-groups/${gv.groupId}`)).json().preview; if (pv.state !== 'building') break; await sleep(100); }
    assert.equal(pv.state, 'ready'); assert.equal(pv.total, 0, 'no block was converted again'); assert.notEqual(pv.kinds.dtm.version, vk.version);
    assert.equal((await app.inject(tileUrl(pz, ptx, pty))).statusCode, 404, 'tiles of the previous version are gone');
    // Grid conflicts block a preview just like a publish.
    const mixed = await json('POST', `/api/elevation-groups/${gv.groupId}/preview`, { layers: { dtm: { fileIds: [slot(gv, 'a.tif')] }, dsm: { fileIds: [slot(gv, 'b.tif')] } } });
    assert.equal(mixed.statusCode, 202, 'separate kinds are independent');
    for (let i = 0; i < 300; i++) { pv = (await json('GET', `/api/elevation-groups/${gv.groupId}`)).json().preview; if (pv.state !== 'building') break; await sleep(100); }
    assert.deepEqual(Object.keys(pv.kinds).sort(), ['dsm', 'dtm']);
    assert.equal((await json('DELETE', `/api/elevation-groups/${gv.groupId}`)).statusCode, 200);

    // --- Multi-source ingestion: sidecars, ZIP archives, S3 prefixes -----------------------
    // A GeoTIFF without any georeference: position from a world file, CRS from a .prj.
    const bare = async (name: string, value: number) => {
      const tif = join(fixtures, `${name}.tif`);
      await gdal('gdal_translate', ['-q', '-ot', 'Float32', '-co', 'PROFILE=BASELINE', await ascii(`${name}-src`, 20, 20, 0, 0, 1, (r, c) => value + r + c), tif]);
      await rm(`${tif}.aux.xml`, { force: true });
      assert.equal((await info(tif)).coordinateSystem, undefined);
      return tif;
    };
    const prj = (await gdal('gdalsrsinfo', ['-o', 'wkt_esri', 'EPSG:32748'])).trim();
    const tfw = (x: number) => `10\n0\n0\n-10\n${x + 5}\n9309995\n`;
    const waitImport = async (groupId: string) => {
      for (let i = 0; i < 600; i++) { const group = (await json('GET', `/api/elevation-groups/${groupId}`)).json(); if (!group.importing) return group; await sleep(100); }
      assert.fail('import did not finish');
    };
    // 1. Folder upload: sidecars sent first, then the raster.
    const gs = (await json('POST', '/api/elevation-groups', { name: 'Sidecars', files: ['west.tif'] })).json();
    const westSlot = slot(gs, 'west.tif'), west = await bare('west', 500);
    const putSidecar = (fileId: string, name: string, payload: string) => app.inject({ method: 'PUT', url: `/api/elevation-groups/${gs.groupId}/files/${fileId}/sidecars/${encodeURIComponent(name)}`, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from(payload) });
    assert.equal((await putSidecar(westSlot, 'east.tfw', tfw(700000))).json().error.code, 'INVALID_SIDECAR', 'a sidecar must share the raster base name');
    assert.equal((await putSidecar(westSlot, 'west.txt', 'x')).json().error.code, 'INVALID_SIDECAR');
    assert.deepEqual((await putSidecar(westSlot, 'west.tfw', tfw(700000))).json().sidecars, ['west.tfw']);
    assert.deepEqual((await putSidecar(westSlot, 'west.prj', prj)).json().sidecars.sort(), ['west.prj', 'west.tfw']);
    const embedded = await upload(gs.groupId, westSlot, west);
    assert.equal(embedded.statusCode, 200, embedded.body);
    assert.equal(embedded.json().file.state, 'READY'); assert.equal(embedded.json().file.inspection.crs.id, 'EPSG:32748');
    assert.match(embedded.json().file.prepared[0].operations[0], /embedded sidecars west\.tfw, west\.prj \(CRS from \.prj\)|embedded sidecars west\.prj, west\.tfw \(CRS from \.prj\)/);
    assert.equal(embedded.json().file.prepared[0].pixelsUnchanged, true);
    assert.deepEqual(embedded.json().file.origin.sidecars.sort(), ['west.prj', 'west.tfw']); assert.deepEqual(embedded.json().file.pendingSidecars, []);
    // 2. ZIP: nested folders, sidecars, OS junk, an orphan sidecar and a non-raster file.
    const east = await bare('east', 600), utm = join(fixtures, 'utm.tif');
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:32748', '-ot', 'Float32', await ascii('utm', 20, 20, 700000, 9309800, 10, (r, c) => 100 + r + c), utm]);
    const zipFile = join(fixtures, 'tiles.zip');
    await new Promise<void>((resolve, reject) => {
      const zip = new ZipFile();
      zip.addFile(utm, 'Jawa/utm.tif'); zip.addFile(east, 'Jawa/sub/east.tif');
      zip.addBuffer(Buffer.from(tfw(700200)), 'Jawa/sub/east.tfw'); zip.addBuffer(Buffer.from(prj), 'Jawa/sub/east.prj');
      zip.addBuffer(Buffer.from('junk'), '__MACOSX/Jawa/._utm.tif'); zip.addBuffer(Buffer.from('junk'), 'Jawa/.DS_Store');
      zip.addBuffer(Buffer.from('readme'), 'Jawa/readme.txt'); zip.addBuffer(Buffer.from(tfw(0)), 'Jawa/orphan.tfw');
      zip.end();
      zip.outputStream.pipe(createWriteStream(zipFile)).on('finish', () => resolve()).on('error', reject);
    });
    const gz = (await json('POST', '/api/elevation-groups', { name: 'Zip import', files: [] })).json();
    assert.equal(gz.files.length, 0, 'a draft can start empty');
    const archive = await app.inject({ method: 'POST', url: `/api/elevation-groups/${gz.groupId}/archive?filename=tiles.zip`, headers: { 'content-type': 'application/octet-stream' }, payload: await readFile(zipFile) });
    assert.equal(archive.statusCode, 202, archive.body);
    assert.equal(archive.json().import.rasters, 2); assert.equal(archive.json().import.sidecars, 2);
    assert.deepEqual(archive.json().import.skipped.sort(), ['Jawa/orphan.tfw (no matching GeoTIFF)', 'Jawa/readme.txt']);
    assert.ok(archive.json().importing, 'the import runs in the background');
    assert.equal((await json('POST', `/api/elevation-groups/${gz.groupId}/publish`, { layers: { dtm: { fileIds: archive.json().files.map((f: any) => f.fileId) } } })).statusCode, 409, 'publish waits for the import');
    const zipped = await waitImport(gz.groupId);
    assert.deepEqual(zipped.files.map((f: any) => [f.filename, f.state]), [['utm.tif', 'READY'], ['east.tif', 'READY']]);
    assert.equal(zipped.files[1].origin.entry, 'Jawa/sub/east.tif'); assert.equal(zipped.files[1].inspection.crs.id, 'EPSG:32748');
    const zipPlan = (await json('POST', `/api/elevation-groups/${gz.groupId}/plan`, { layers: { dtm: { fileIds: zipped.files.map((f: any) => f.fileId), unit: 'm', heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' } } })).json();
    assert.equal(zipPlan.ok, true, JSON.stringify(zipPlan.issues)); assert.equal(zipPlan.layers.dtm.width, 40, 'world-file placement lines up with ref');
    assert.deepEqual(await readdir(join(data, 'elevation-groups', gz.groupId, 'imports')).catch(() => []), [], 'the uploaded ZIP is removed after import');
    // Unsafe archives are refused before anything is extracted.
    const evil = join(fixtures, 'evil.zip');
    await new Promise<void>((resolve, reject) => { const zip = new ZipFile(); zip.addBuffer(Buffer.from('x'), 'tile.tif'); zip.end(); zip.outputStream.pipe(createWriteStream(evil)).on('finish', () => resolve()).on('error', reject); });
    const evilBytes = await readFile(evil); const name = Buffer.from('tile.tif');
    for (let i = evilBytes.indexOf(name); i >= 0; i = evilBytes.indexOf(name, i + 1)) Buffer.from('../a.tif').copy(evilBytes, i);
    const zipSlip = await app.inject({ method: 'POST', url: `/api/elevation-groups/${gz.groupId}/archive`, headers: { 'content-type': 'application/octet-stream' }, payload: evilBytes });
    assert.equal(zipSlip.statusCode, 400, zipSlip.body); assert.equal(zipSlip.json().error.code, 'INVALID_ARCHIVE');
    assert.equal((await app.inject({ method: 'POST', url: `/api/elevation-groups/${gz.groupId}/archive`, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('not a zip') })).json().error.code, 'INVALID_ARCHIVE');
    // 3. S3 / MinIO prefix with pagination (one object per page) and sidecars.
    const store = new Map<string, Buffer>([['jawa/a/ref.tif', await readFile(ref)], ['jawa/b/east.tif', await readFile(east)], ['jawa/b/east.tfw', Buffer.from(tfw(700200))], ['jawa/b/east.prj', Buffer.from(prj)], ['jawa/notes.md', Buffer.from('#')], ['other/x.tif', Buffer.from('x')]]);
    const etag = (key: string) => `"${Buffer.from(key).toString('hex').slice(0, 16)}"`;
    const s3 = createServer((rq, rs) => {
      const url = new URL(rq.url!, 'http://mock');
      if (url.pathname === '/dem/' && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '', keys = [...store.keys()].filter(key => key.startsWith(prefix)).sort();
        const start = Number(url.searchParams.get('continuation-token') ?? 0), key = keys[start];
        const next = start + 1 < keys.length ? `<NextContinuationToken>${start + 1}</NextContinuationToken>` : '';
        rs.setHeader('content-type', 'application/xml');
        rs.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${start + 1 < keys.length}</IsTruncated>${key ? `<Contents><Key>${key}</Key><Size>${store.get(key)!.length}</Size><ETag>&quot;${etag(key).slice(1, -1)}&quot;</ETag></Contents>` : ''}${next}</ListBucketResult>`);
        return;
      }
      const key = decodeURIComponent(url.pathname.replace(/^\/dem\//, '')), body = store.get(key);
      if (!body) { rs.statusCode = 404; rs.end(); return; }
      if (rq.headers['if-match'] && rq.headers['if-match'] !== etag(key) && rq.headers['if-match'] !== etag(key).slice(1, -1)) { rs.statusCode = 412; rs.end(); return; }
      rs.setHeader('etag', etag(key)); rs.setHeader('content-length', body.length); rs.end(body);
    });
    await new Promise<void>(resolve => s3.listen(0, '127.0.0.1', () => resolve()));
    const savedConnections = [...config.s3Connections];
    config.s3Connections.push({ id: 'mock-s3', name: 'Mock MinIO', endpoint: `http://127.0.0.1:${(s3.address() as { port: number }).port}`, auth: 'public', roleArn: '', externalId: '', stsEndpoint: '', roleSessionSeconds: 0, region: 'us-east-1', accessKeyId: '', secretAccessKey: '', sessionToken: '', forcePathStyle: true, allowInsecure: true, public: true, allowUnversionedRemote: true, allowedBuckets: ['dem'], allowedPrefixes: ['jawa/'] } as (typeof config.s3Connections)[number]);
    try {
      const g3s = (await json('POST', '/api/elevation-groups', { name: 'S3 import', files: [] })).json();
      const importUrl = `/api/elevation-groups/${g3s.groupId}/import/s3`;
      assert.equal((await json('POST', importUrl, { connectionId: 'mock-s3', bucket: 'dem', prefix: 'other/', dryRun: true })).json().error.code, 'STORAGE_ACCESS_DENIED', 'allowed prefixes apply');
      assert.equal((await json('POST', importUrl, { connectionId: 'mock-s3', bucket: 'private', prefix: 'jawa/', dryRun: true })).json().error.code, 'STORAGE_ACCESS_DENIED');
      const dry = (await json('POST', importUrl, { connectionId: 'mock-s3', bucket: 'dem', prefix: 'jawa/', dryRun: true })).json();
      assert.equal(dry.rasters, 2, JSON.stringify(dry)); assert.equal(dry.sidecars, 2); assert.deepEqual(dry.skipped, ['jawa/notes.md']);
      assert.equal((await json('GET', `/api/elevation-groups/${g3s.groupId}`)).json().files.length, 0, 'a dry run creates no slots');
      const imported = await json('POST', importUrl, { connectionId: 'mock-s3', bucket: 'dem', prefix: 'jawa/' });
      assert.equal(imported.statusCode, 202, imported.body);
      const s3Group = await waitImport(g3s.groupId);
      assert.deepEqual(s3Group.files.map((f: any) => [f.filename, f.state]).sort(), [['east.tif', 'READY'], ['ref.tif', 'READY']]);
      const eastFile = s3Group.files.find((f: any) => f.filename === 'east.tif');
      assert.equal(eastFile.origin.kind, 's3'); assert.equal(eastFile.origin.key, 'jawa/b/east.tif'); assert.deepEqual(eastFile.origin.sidecars.sort(), ['east.prj', 'east.tfw']);
      assert.equal(eastFile.inspection.crs.id, 'EPSG:32748');
    } finally { config.s3Connections.splice(0, config.s3Connections.length, ...savedConnections); s3.close(); }

    // --- Listing and deletion -------------------------------------------------------
    const list = (await json('GET', '/api/elevation-groups?page=1&pageSize=2')).json();
    assert.equal(list.total, 9); assert.equal(list.groups.length, 2); assert.equal((await json('GET', '/api/elevation-groups?pageSize=101')).statusCode, 400);
    const removed = await json('DELETE', `/api/elevation-groups/${g1.groupId}`);
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal(jobs.get(ready1.jobId), undefined);
    await assert.rejects(stat(output1)); await assert.rejects(stat(join(data, 'elevation-groups', g1.groupId)));
    assert.equal((await json('GET', `/api/elevation-groups/${g1.groupId}`)).statusCode, 404);
  } finally {
    worker?.kill('SIGTERM');
    if (worker && worker.exitCode === null) await new Promise(resolve => worker!.once('exit', resolve));
    await app.close();
    await rm(data, { recursive: true, force: true }); await rm(fixtures, { recursive: true, force: true });
  }
});
