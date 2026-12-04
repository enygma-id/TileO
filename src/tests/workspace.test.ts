import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { config } from '../config.js';
import { createApp } from '../api.js';
import { Jobs } from '../jobs.js';
import { ElevationGroups } from '../elevation-group-store.js';
import { parseOptions } from '../types.js';
import { areaMetrics, parseArea } from '../area-geometry.js';

test('catalog pages return each parent once and workspace revisions retain independent drawings', async () => {
  const previous = config.data;
  config.data = await mkdtemp(join(tmpdir(), 'tileo-workspace-'));
  const jobs = new Jobs();
  const app = await createApp(jobs);
  try {
    const groups = new ElevationGroups(jobs.db);
    const group = groups.create('Survey', [], Date.now() + 60_000);
    const enqueue = (filename:string) => jobs.enqueue({id:randomUUID(),filename,input:filename,size:1,sha256:'hash',options:parseOptions({})});
    const source = enqueue('ortho.tif');
    const children = [enqueue('terrain A'),enqueue('terrain B')];
    for(const job of children) groups.addOutput(group.id,'dsm',job.id);
    for(const q of ['terrain', children[0]!.id]) {
      const result=(await app.inject('/api/processed-results?type=group&q='+q)).json();
      assert.equal(result.total,1);assert.equal(result.items[0].id,group.id);
      assert.equal(result.items[0].item.outputs.length,2);
    }
    const page=async(p:number)=>(await app.inject('/api/processed-results?pageSize=1&page='+p)).json();
    const first=await page(1), second=await page(2);
    assert.equal(first.total,2);assert.notEqual(first.items[0].id,second.items[0].id);
    assert.equal((await page(3)).items.length,0);
    assert.equal((await app.inject('/api/processed-results?status=DRAFT')).json().items[0].id,group.id);
    assert.equal((await app.inject('/api/processed-results?pageSize=101')).statusCode,400);
    assert.equal((await app.inject('/api/jobs')).json().length,3);
    const feature={type:'Feature',id:randomUUID(),properties:{name:'Mark',note:'survey',visible:false,color:'#123456',opacity:0.65,size:8},geometry:{type:'Point',coordinates:[106,-6]}};
    const layer={type:'job',id:source.id,name:'Ortho',visible:false,opacity:0.5};
    const created=await app.inject({method:'POST',url:'/api/workspaces',payload:{name:'Survey',layers:[layer],features:[feature]}});
    assert.equal(created.statusCode,201);
    const doc=created.json(), url='/api/workspaces/'+doc.id;
    const payload={...doc,name:'Revised',camera:{center:[106,-6],zoom:12,bearing:4,pitch:25}};
    assert.equal((await app.inject({method:'PUT',url,payload})).statusCode,200);
    assert.equal((await app.inject({method:'PUT',url,payload})).statusCode,409);
    assert.equal((await app.inject({method:'PUT',url,payload:{...payload,revision:2,layers:[layer,layer]}})).statusCode,400);
    assert.equal((await app.inject('/api/workspaces')).json().workspaces[0].featureCount,1);
    const empty = (await app.inject({ method: 'POST', url: '/api/workspaces', payload: { name: 'RÉVISED % notes' } })).json();
    const searched = (await app.inject('/api/workspaces?q=r%C3%A9vised%20%25&filter=empty')).json();
    assert.deepEqual(searched.workspaces.map((workspace: { id: string }) => workspace.id), [empty.id]);
    assert.equal((await app.inject('/api/workspaces?filter=drawings&q=REVISED')).json().workspaces[0].id, doc.id);
    assert.equal((await app.inject('/api/workspaces?filter=layers')).json().total, 1);
    const workspacePage = async (page: number) => (await app.inject('/api/workspaces?pageSize=1&page=' + page)).json();
    assert.equal((await workspacePage(1)).total, 2);
    assert.notEqual((await workspacePage(1)).workspaces[0].id, (await workspacePage(2)).workspaces[0].id);
    assert.equal((await workspacePage(3)).workspaces.length, 0);
    assert.equal((await app.inject('/api/workspaces?filter=bad')).statusCode, 400);
    jobs.cancel(source.id);
    jobs.remove(source.id);
    const restored=(await app.inject(url)).json();
    assert.deepEqual(restored.features,[feature]);assert.deepEqual(restored.layers,[layer]);assert.deepEqual(restored.camera,payload.camera);
    assert.equal((await app.inject({method:'DELETE',url})).statusCode,204);
    assert.equal((await app.inject(url)).statusCode,404);assert.ok(groups.get(group.id));
  } finally {
    await app.close();await rm(config.data,{recursive:true,force:true});config.data=previous;
  }
});

test('workspace buffers form a usable area around points and bent lines', { skip: process.env.TILEO_INTEGRATION !== '1' }, async () => {
  const previous = config.data;
  config.data = await mkdtemp(join(tmpdir(), 'tileo-buffer-'));
  const app = await createApp();
  const buffer = (geometry: object, distanceMeters = 50) => app.inject({
    method: 'POST', url: '/api/workspaces/buffer', payload: { geometry, distanceMeters },
  });
  try {
    const point = { type: 'Point', coordinates: [106.82, -6.18] };
    const result = await buffer(point);
    assert.equal(result.statusCode, 200, result.body);
    const { areaM2 } = areaMetrics(parseArea(result.json().geometry));
    assert.ok(Math.abs(areaM2 / (Math.PI * 50 ** 2) - 1) < 0.03);
    const line = await buffer({ type: 'LineString', coordinates: [[106.82,-6.18], [106.83,-6.18], [106.83,-6.19]] });
    assert.equal(line.statusCode, 200, line.body);
    assert.ok(areaMetrics(parseArea(line.json().geometry)).areaM2 > 200_000);
    assert.equal((await buffer(point, -50)).statusCode, 400);
    assert.equal((await buffer({ type: 'Point', coordinates: [179.99999, 0] })).statusCode, 422);
    assert.deepEqual((await app.inject('/api/workspaces')).json(), { workspaces: [] });
  } finally {
    await app.close();
    await rm(config.data, { recursive: true, force: true });
    config.data = previous;
  }
});
