import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('processed jobs can be renamed and their raw input downloaded', async () => {
  const data = await mkdtemp(join(tmpdir(), 'tileo-rename-'));
  process.env.TILEO_DATA_DIR = data; process.env.TILEO_DISK_RESERVE_MB = '0';
  const { createApp } = await import('../api.js');
  const { Jobs } = await import('../jobs.js');
  const jobs = new Jobs();
  const app = await createApp(jobs);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const json = (body: unknown) => ({ method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const raw = '{"type":"FeatureCollection","features":[]}';
    const upload = await fetch(`${base}/api/jobs?filename=${encodeURIComponent('batas survei.geojson')}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: raw });
    assert.equal(upload.status, 202, await upload.clone().text());
    const job = await upload.json();

    const renamed = await fetch(`${base}/api/jobs/${job.id}`, json({ projectName: '  Survei Yogyakarta  ' }));
    assert.equal(renamed.status, 200, await renamed.clone().text());
    const renamedBody = await renamed.json();
    assert.equal(renamedBody.projectName, 'Survei Yogyakarta');
    assert.equal(renamedBody.filename, 'batas survei.geojson');
    assert.equal((await (await fetch(`${base}/api/jobs/${job.id}`)).json()).projectName, 'Survei Yogyakarta');

    assert.equal((await fetch(`${base}/api/jobs/${job.id}`, json({ projectName: 'line\nbreak' }))).status, 400);
    assert.equal((await fetch(`${base}/api/jobs/${job.id}`, json({}))).status, 400);
    assert.equal((await fetch(`${base}/api/jobs/00000000-0000-0000-0000-000000000000`, json({ projectName: 'x' }))).status, 404);

    const download = await fetch(`${base}/api/jobs/${job.id}/raw`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/octet-stream');
    assert.match(download.headers.get('content-disposition') ?? '', /^attachment; filename="batas survei\.geojson"/);
    assert.equal(await download.text(), raw);
    const range = await fetch(`${base}/api/jobs/${job.id}/raw`, { headers: { range: 'bytes=0-3' } });
    assert.equal(range.status, 206); assert.equal(await range.text(), '{"ty');

    const cleared = await fetch(`${base}/api/jobs/${job.id}`, json({ projectName: null }));
    assert.equal(cleared.status, 200, await cleared.clone().text()); assert.equal((await cleared.json()).projectName, undefined);

    assert.equal((await fetch(`${base}/api/jobs/${job.id}/cancel`, { method: 'POST' })).status, 200);
    assert.equal((await fetch(`${base}/api/jobs/${job.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(`${base}/api/jobs/${job.id}/raw`)).status, 404);
  } finally { await app.close(); await rm(data, { recursive: true, force: true }); }
});
