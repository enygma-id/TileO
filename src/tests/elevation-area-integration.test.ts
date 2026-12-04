// Areas of Interest on published elevation groups, with real GDAL and the worker:
// saved areas, statistics with NoData and holes, partial coverage, profiles,
// bundles and DSM − DTM for compatible and incompatible pairs.
// Run with TILEO_INTEGRATION=1 (requires GDAL command-line tools).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const integration = process.env.TILEO_INTEGRATION === '1';

test('elevation AOI: statistics, holes, partial coverage, profiles, bundles and DSM − DTM', { skip: !integration, timeout: 600_000 }, async () => {
  const data = await mkdtemp(join(tmpdir(), 'tileo-aoi-e2e-'));
  const fixtures = await mkdtemp(join(tmpdir(), 'tileo-aoi-fixtures-'));
  process.env.TILEO_DATA_DIR = data; process.env.TILEO_DISK_RESERVE_MB = '0';
  const { run } = await import('../process.js');
  const { createApp } = await import('../api.js');
  const { Jobs } = await import('../jobs.js');
  const jobs = new Jobs();
  const app = await createApp(jobs);
  let worker: ChildProcess | undefined;
  const gdal = (tool: string, args: string[]) => run(tool, args, { capture: true, timeoutMs: 60000 });
  // 20 × 20 cells of 0.001° from (106.81, -6.25). Row 10, column 3 is NoData in the DTM.
  const ascii = async (name: string, cols: number, rows: number, value: (r: number, c: number) => number, noData = -9999) => {
    const path = join(fixtures, `${name}.asc`);
    await writeFile(path, `ncols ${cols}\nnrows ${rows}\nxllcorner 106.81\nyllcorner -6.25\ncellsize 0.001\nNODATA_value ${noData}\n` + Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => value(r, c)).join(' ')).join('\n') + '\n');
    return path;
  };
  const json = (method: string, url: string, payload?: unknown) => app.inject({ method: method as 'GET', url, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const upload = async (groupId: string, fileId: string, path: string) => app.inject({ method: 'POST', url: `/api/elevation-groups/${groupId}/files/${fileId}`, headers: { 'content-type': 'application/octet-stream' }, payload: await readFile(path) });
  const slot = (group: any, name: string) => group.files.find((file: any) => file.filename === name).fileId as string;
  try {
    const dtm = join(fixtures, 'dtm.tif'), dsm = join(fixtures, 'dsm.tif');
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:4326', '-ot', 'Float32', await ascii('dtm', 20, 20, (r, c) => r === 10 && c === 3 ? -9999 : r * 20 + c - 50), dtm]);
    await gdal('gdal_translate', ['-q', '-a_srs', 'EPSG:4326', '-ot', 'Float32', await ascii('dsm', 20, 20, (r, c) => 50 + r + c), dsm]);

    const egm2008 = { unit: 'm', heightReference: 'orthometric', verticalDatum: 'EGM2008 geoid' };
    const egm96 = { unit: 'm', heightReference: 'orthometric', verticalDatum: 'EGM96 geoid' };

    // Group A: a DTM and a DSM with the same grid and reference, so DSM − DTM is allowed.
    const a = (await json('POST', '/api/elevation-groups', { name: 'AOI compatible', files: ['dtm.tif', 'dsm.tif'] })).json();
    assert.equal((await upload(a.groupId, slot(a, 'dtm.tif'), dtm)).statusCode, 200);
    assert.equal((await upload(a.groupId, slot(a, 'dsm.tif'), dsm)).statusCode, 200);
    // Group B: the same DTM with a DSM that declares a different vertical datum.
    const b = (await json('POST', '/api/elevation-groups', { name: 'AOI mixed datum', files: ['dtm.tif', 'dsm.tif'] })).json();
    assert.equal((await upload(b.groupId, slot(b, 'dtm.tif'), dtm)).statusCode, 200);
    assert.equal((await upload(b.groupId, slot(b, 'dsm.tif'), dsm)).statusCode, 200);

    const publishA = await json('POST', `/api/elevation-groups/${a.groupId}/publish`, { layers: { dtm: { fileIds: [slot(a, 'dtm.tif')], ...egm2008 }, dsm: { fileIds: [slot(a, 'dsm.tif')], ...egm2008 } } });
    assert.equal(publishA.statusCode, 202, publishA.body);
    const publishB = await json('POST', `/api/elevation-groups/${b.groupId}/publish`, { layers: { dtm: { fileIds: [slot(b, 'dtm.tif')], ...egm2008 }, dsm: { fileIds: [slot(b, 'dsm.tif')], ...egm96 } } });
    assert.equal(publishB.statusCode, 202, publishB.body);

    worker = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'worker.js')], { env: { ...process.env, TILEO_DATA_DIR: data, TILEO_DISK_RESERVE_MB: '0' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let workerErrors = ''; worker.stderr!.on('data', chunk => { workerErrors += chunk; });
    const waitReady = async (groupId: string) => {
      for (let i = 0; i < 600; i++) {
        const group = (await json('GET', `/api/elevation-groups/${groupId}`)).json();
        if (group.status === 'READY') return group;
        if (['FAILED', 'CANCELLED'].includes(group.status)) assert.fail(`${group.name}: ${group.job?.code} ${group.job?.error}\n${workerErrors}`);
        await sleep(200);
      }
      assert.fail('group did not become ready');
    };
    await waitReady(a.groupId); await waitReady(b.groupId);

    const analysis = (groupId: string, body: Record<string, unknown>) => json('POST', `/api/elevation-groups/${groupId}/area-analysis`, { width: 64, height: 64, ...body });
    const inside = { type: 'Polygon', coordinates: [[[106.812, -6.248], [106.828, -6.248], [106.828, -6.232], [106.812, -6.232], [106.812, -6.248]]] };
    const partial = { type: 'Polygon', coordinates: [[[106.825, -6.248], [106.845, -6.248], [106.845, -6.232], [106.825, -6.232], [106.825, -6.248]]] };
    const holed = { type: 'Polygon', coordinates: [inside.coordinates[0], [[106.815, -6.245], [106.82, -6.245], [106.82, -6.24], [106.815, -6.24], [106.815, -6.245]]] };
    const outsideLine = { type: 'LineString', coordinates: [[106.9, -6.2], [106.95, -6.2]] };
    const insideLine = { type: 'LineString', coordinates: [[106.815, -6.241], [106.825, -6.241]] };

    // Saved areas: create, rename and delete on the group.
    const saved = await json('POST', `/api/elevation-groups/${a.groupId}/areas`, { name: 'Blok utara', geometry: inside });
    assert.equal(saved.statusCode, 201, saved.body);
    const areaId = saved.json().id as string;
    assert.ok((await json('GET', `/api/elevation-groups/${a.groupId}/areas`)).json().areas.some((area: any) => area.id === areaId));
    assert.equal((await json('PUT', `/api/elevation-groups/${a.groupId}/areas/${areaId}`, { name: 'Blok utara (revisi)', geometry: inside })).json().name, 'Blok utara (revisi)');
    const byId = await analysis(a.groupId, { areaId, kinds: ['dtm'], mode: 'statistics' });
    assert.equal(byId.statusCode, 200, byId.body);

    // Statistics: the NoData pixel inside the polygon is not counted; the DTM range is reported.
    const full = (await analysis(a.groupId, { geometry: inside, kinds: ['dtm', 'dsm'], mode: 'statistics' })).json();
    const dtmStats = full.layers.find((layer: any) => layer.kind === 'dtm');
    assert.equal(dtmStats.validPixels < dtmStats.areaPixels, true, 'NoData inside the polygon is excluded');
    assert.ok(dtmStats.validPercent > 90 && dtmStats.validPercent < 100, `validPercent ${dtmStats.validPercent}`);
    assert.ok(Number.isFinite(dtmStats.min) && Number.isFinite(dtmStats.max) && dtmStats.min <= dtmStats.mean && dtmStats.mean <= dtmStats.max);

    // Partial coverage: only the part west of the DTM edge has values.
    const part = (await analysis(a.groupId, { geometry: partial, kinds: ['dtm'], mode: 'statistics' })).json().layers[0];
    assert.ok(part.validPixels > 0 && part.validPixels < part.areaPixels, `partial coverage ${part.validPixels}/${part.areaPixels}`);
    assert.ok(part.validPercent < 60, `expected under 60% coverage, got ${part.validPercent}`);

    // Holes: the excluded ring reduces the counted pixels.
    const withHole = (await analysis(a.groupId, { geometry: holed, kinds: ['dtm'], mode: 'statistics' })).json().layers[0];
    const solid = (await analysis(a.groupId, { geometry: inside, kinds: ['dtm'], mode: 'statistics' })).json().layers[0];
    assert.ok(withHole.areaPixels < solid.areaPixels, 'a hole is not part of the analysed area');

    // Bundle: GeoJSON, manifest and one GeoTIFF per kind.
    const bundle = await analysis(a.groupId, { geometry: inside, kinds: ['dtm', 'dsm'], mode: 'bundle' });
    assert.equal(bundle.statusCode, 200); assert.equal(bundle.headers['content-type'], 'application/zip');
    for (const name of ['area.geojson', 'manifest.json', 'dtm.tif', 'dsm.tif']) assert.ok(bundle.rawPayload.includes(Buffer.from(name)), `bundle lacks ${name}`);

    // Difference: compatible pair returns a GeoTIFF; incompatible datums are refused with the reason.
    const difference = await analysis(a.groupId, { geometry: inside, mode: 'difference' });
    assert.equal(difference.statusCode, 200, difference.body);
    assert.ok([Buffer.from('II*\0'), Buffer.from('MM\0*')].some(sig => difference.rawPayload.subarray(0, 4).equals(sig)), 'difference is a GeoTIFF');
    const mixed = await analysis(b.groupId, { geometry: inside, mode: 'difference' });
    assert.equal(mixed.statusCode, 409); assert.equal(mixed.json().error.code, 'INCOMPATIBLE_ELEVATION_LAYERS');
    assert.match(mixed.json().error.message, /datum/i);

    // Profiles: a line through the coverage returns values; a line outside it keeps empty samples.
    // A horizontal line on a source cell edge, sampled on a large grid, must still return values.
    const profile = (await json('POST', `/api/elevation-groups/${a.groupId}/layers/dtm/profile`, { geometry: insideLine, width: 512, height: 512, samples: 5 })).json();
    assert.equal(profile.samples.length, 5);
    assert.ok(profile.samples.every((sample: any) => typeof sample.elevation === 'number' || sample.elevation === null));
    assert.ok(profile.samples.some((sample: any) => typeof sample.elevation === 'number'), 'a line inside the coverage has values');
    const empty = (await json('POST', `/api/elevation-groups/${a.groupId}/layers/dtm/profile`, { geometry: outsideLine, width: 64, height: 64, samples: 5 })).json();
    assert.ok(empty.samples.every((sample: any) => sample.elevation === null), 'a line without coverage stays empty');

    // Invalid input is explained.
    assert.equal((await analysis(a.groupId, { geometry: inside, kinds: ['slope'], mode: 'statistics' })).statusCode, 400);
    assert.equal((await json('DELETE', `/api/elevation-groups/${a.groupId}/areas/${areaId}`)).statusCode, 204);
  } finally {
    worker?.kill('SIGTERM');
    if (worker && worker.exitCode === null) await new Promise(resolve => worker!.once('exit', resolve));
    await app.close();
    await rm(data, { recursive: true, force: true });
    await rm(fixtures, { recursive: true, force: true });
  }
});
