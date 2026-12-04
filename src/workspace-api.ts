import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { httpError } from './elevation-group.js';
import type { Jobs } from './jobs.js';
import { workspaceContent } from './workspace-document.js';
import { workspaceBuffer } from './workspace-buffer.js';

export function registerWorkspaces(app:FastifyInstance,jobs:Jobs) {
  const db=jobs.db;
  db.exec('CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated TEXT NOT NULL, content TEXT NOT NULL)');
  const write=()=>{if(config.production) throw httpError(403,'PRODUCTION_READ_ONLY','Workspace changes require a writable instance.');};
  const path='/api/workspaces', opts={bodyLimit:2*1024*1024};
  const get=(id:string)=>{
    const row=db.prepare('SELECT revision,content FROM workspaces WHERE id=?').get(id) as {revision:number;content:string}|undefined;
    if(!row)throw httpError(404,'NOT_FOUND','Workspace not found.');
    return {id,revision:row.revision,...JSON.parse(row.content)};
  };
  const parse=(body:unknown)=>{try{return workspaceContent(body);}catch(e){throw httpError(400,'INVALID_WORKSPACE',String(e));}};
  const summary = `SELECT id, revision, updated, json_extract(content,'$.name') AS name,
    json_array_length(content,'$.layers') AS layerCount, json_array_length(content,'$.features') AS featureCount
    FROM workspaces`;
  const order = ' ORDER BY updated DESC, id';
  const all = db.prepare(summary + order);
  const matches = `WITH catalog AS (${summary}) SELECT * FROM catalog
    WHERE (@q = '' OR instr(job_search_fold(name), @q) > 0 OR instr(id, @q) > 0)
      AND CASE @filter
        WHEN 'layers' THEN layerCount > 0
        WHEN 'drawings' THEN featureCount > 0
        WHEN 'empty' THEN layerCount = 0 AND featureCount = 0
        ELSE 1
      END`;
  const count = db.prepare(`SELECT count(*) AS total FROM (${matches})`);
  const pageRows = db.prepare(matches + order + ' LIMIT @limit OFFSET @offset');
  const catalogPage = db.transaction((q: string, filter: string, page: number, pageSize: number) => {
    const { total } = count.get({ q, filter }) as { total: number };
    return { workspaces: pageRows.all({ q, filter, limit: pageSize, offset: (page - 1) * pageSize }), page, pageSize, total };
  });
  app.get<{ Querystring: Record<string, string> }>(path, req => {
    const { q, filter, page, pageSize } = req.query;
    if ([q, filter, page, pageSize].every(value => value === undefined)) return { workspaces: all.all() };
    const query = q ?? '', kind = filter ?? 'all', number = page ?? '1', limit = pageSize ?? '20';
    if ([query, kind, number, limit].some(value => typeof value !== 'string') || query.length > 256 ||
      !['all', 'layers', 'drawings', 'empty'].includes(kind) || !/^[1-9]\d{0,8}$/.test(number) ||
      !/^[1-9]\d{0,2}$/.test(limit) || +limit > 100) {
      throw httpError(400, 'INVALID_INPUT', 'Invalid workspace search, filter, or page size (1–100).');
    }
    return catalogPage(query.trim().toLowerCase(), kind, +number, +limit);
  });

  let buffering = 0;
  app.post<{ Body: { geometry?: unknown; distanceMeters?: unknown } }>(path + '/buffer', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    if (buffering >= 2) throw httpError(429, 'BUFFER_BUSY', 'Buffer tools are busy. Try again shortly.');
    const controller = new AbortController();
    const stop = () => { if (!reply.raw.writableFinished) controller.abort(); };
    reply.raw.once('close', stop);
    buffering++;
    try {
      return { geometry: await workspaceBuffer(req.body?.geometry, req.body?.distanceMeters, controller.signal) };
    } finally {
      buffering--;
      reply.raw.removeListener('close', stop);
    }
  });
  app.get<{Params:{id:string}}>(path+'/:id',req=>get(req.params.id));
  app.post<{Body:{name?:string}}>(path,opts,async(req,reply)=>{
    write();const content=parse({layers:[],features:[],camera:null,...req.body}),id=randomUUID();
    db.prepare('INSERT INTO workspaces VALUES(?,1,?,?)').run(id,new Date().toISOString(),JSON.stringify(content));
    return reply.code(201).send(get(id));
  });
  app.put<{Params:{id:string};Body:{revision:number}}>(path+'/:id',opts,req=>{
    write();const content=parse(req.body);get(req.params.id);
    if(!Number.isSafeInteger(req.body.revision))throw httpError(400,'INVALID_WORKSPACE','Supply the workspace revision.');
    const updated=db.prepare('UPDATE workspaces SET content=?,updated=?,revision=revision+1 WHERE id=? AND revision=?')
      .run(JSON.stringify(content),new Date().toISOString(),req.params.id,req.body.revision);
    if(!updated.changes)throw httpError(409,'WORKSPACE_CHANGED','Another session saved this workspace. Export your drawings before reopening it.');
    return get(req.params.id);
  });
  app.delete<{Params:{id:string}}>(path+'/:id',async(req,reply)=>{
    write();get(req.params.id);db.prepare('DELETE FROM workspaces WHERE id=?').run(req.params.id);return reply.code(204).send();
  });
}
