import type { FastifyInstance } from 'fastify';
import type { Jobs } from './jobs.js';
import { httpError } from './elevation-group.js';

export function registerProcessedResults(app: FastifyInstance, jobs: Jobs, presentJob: (id: string) => unknown, presentGroup: (id: string) => unknown) {
  const searchable = (alias: string) => ['id','filename','projectName','stage','code','error','status']
    .map(column => `instr(job_search_fold(${alias}.${column}), @q)>0`).join(' OR ');
  const catalog = `WITH catalog AS (
    SELECT j.id, 'job' AS type, j.created, j.status FROM jobs j
    WHERE coalesce(json_extract(j.options,'$.pipeline'),'') <> 'elevation-group'
      AND json_extract(j.options,'$.groupLayer') IS NULL
      AND NOT EXISTS (SELECT 1 FROM elevation_group_outputs o WHERE o.job_id=j.id)
      AND (@q='' OR ${searchable('j')})
    UNION ALL
    SELECT g.id, 'group', g.created, CASE WHEN g.job_id IS NULL THEN 'DRAFT' WHEN p.status='SUCCEEDED' THEN 'READY'
      WHEN p.status='RUNNING' THEN 'PUBLISHING' ELSE coalesce(p.status,'FAILED') END
    FROM elevation_groups g LEFT JOIN jobs p ON p.id=g.job_id WHERE g.deleting=0 AND
      (@q='' OR instr(job_search_fold(g.name),@q)>0 OR instr(g.id,@q)>0 OR ${searchable('p')}
       OR EXISTS (SELECT 1 FROM elevation_group_outputs o JOIN jobs c ON c.id=o.job_id WHERE o.group_id=g.id AND (${searchable('c')})))
    )`;
  const where = " FROM catalog WHERE (@type='' OR type=@type) AND (@status='' OR status=@status)";
  const count = jobs.db.prepare(catalog + ' SELECT count(*) AS total' + where);
  const pageRows = jobs.db.prepare(catalog + ' SELECT id,type' + where + ' ORDER BY created DESC,id DESC,type LIMIT @limit OFFSET @offset');
  app.get<{Querystring: Record<string,string>}>('/api/processed-results', req => {
    const {q='',type='',status='',page='1',pageSize='20'} = req.query;
    if (Object.values(req.query).some(value => typeof value !== 'string') || !/^[1-9]\d{0,8}$/.test(page) || !/^[1-9]\d{0,2}$/.test(pageSize) || +pageSize>100 ||
      q.length>256 || !['','job','group'].includes(type) || !['','DRAFT','QUEUED','RUNNING','PUBLISHING','SUCCEEDED','READY','FAILED','CANCELLED'].includes(status)) {
      throw httpError(400,'INVALID_INPUT','Invalid result filters, page, or page size (1–100).');
    }
    const bind = {q:q.trim().toLowerCase(),type,status};
    return jobs.db.transaction(() => {
      const {total} = count.get(bind) as {total:number};
      const rows = pageRows.all({...bind,limit:+pageSize,offset:(+page-1)*+pageSize}) as {id:string;type:string}[];
      return {page:+page,pageSize:+pageSize,total,items:rows.map(({id,type}) => ({id,type, item:type==='job'?presentJob(id):presentGroup(id)}))};
    })();
  });
}
