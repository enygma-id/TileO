import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { JobError, type Job } from './types.js';
import { httpError, type GroupManifest, type GroupSourceInfo, type KindPlan, type SourceDiagnosis } from './elevation-group.js';
import type { PrepRecord } from './elevation-prep.js';
import type { AreaGeometry } from './area-geometry.js';

export interface SavedElevationArea { id: string; name: string; geometry: AreaGeometry; created: string; updated: string }
type AreaRow = Omit<SavedElevationArea, 'geometry'> & { geometry: string };
const presentArea = (row: AreaRow): SavedElevationArea => ({ ...row, geometry: JSON.parse(row.geometry) as AreaGeometry });

/** HELD: the bytes are stored but inspection rejected them for a reason the console can repair. */
export type FileState = 'PENDING' | 'UPLOADING' | 'READY' | 'REJECTED' | 'HELD' | 'PREPARING';
export interface GroupFile {
  fileId: string; position: number; filename: string; state: FileState;
  stored: string | null; size: number | null; sha256: string | null;
  inspection: GroupSourceInfo | null; code: string | null; error: string | null; updated: string;
  diagnosis: SourceDiagnosis | null; prepared: PrepRecord[];
  /** Where the bytes came from: browser upload, ZIP entry or S3 object (key, ETag). */
  origin: FileOrigin | null;
}
export type FileOrigin = { kind: 'upload'; sidecars?: string[] } | { kind: 'zip'; archive: string; entry: string; sidecars?: string[] } | { kind: 's3'; bucket: string; key: string; etag: string; size: number; sidecars?: string[] };
export interface GroupRow {
  id: string; name: string; created: string; updated: string; expires: number | null;
  manifest: GroupManifest | null; manifestHash: string | null; plan: Partial<Record<string, KindPlan>> | null; jobId: string | null; deleting: boolean;
  /** Group this one was revised from, its revision number, and the manifest a revision starts with. */
  revisionOf: string | null; revision: number; seed: GroupManifest | null;
}

/**
 * Elevation groups share the jobs database so that freezing a manifest and
 * enqueuing its publish job happen in one SQLite transaction.
 */
export class ElevationGroups {
  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS elevation_groups (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
      expires INTEGER, manifest TEXT, manifest_hash TEXT, plan TEXT, job_id TEXT, deleting INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS elevation_groups_created ON elevation_groups(created);
    CREATE UNIQUE INDEX IF NOT EXISTS elevation_groups_job ON elevation_groups(job_id) WHERE job_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS elevation_group_files (
      group_id TEXT NOT NULL REFERENCES elevation_groups(id) ON DELETE CASCADE, file_id TEXT NOT NULL, position INTEGER NOT NULL,
      filename TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'PENDING', stored TEXT, size INTEGER, sha256 TEXT,
      inspection TEXT, code TEXT, error TEXT, updated TEXT NOT NULL, PRIMARY KEY(group_id, file_id)
    ); CREATE TABLE IF NOT EXISTS elevation_group_areas (
      group_id TEXT NOT NULL REFERENCES elevation_groups(id) ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL,
      geometry TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(group_id, id)
    );`);
    // Columns added after the first release of elevation groups.
    const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name));
    const groupColumns = columns('elevation_groups'), fileColumns = columns('elevation_group_files');
    if (!groupColumns.has('revision_of')) db.exec('ALTER TABLE elevation_groups ADD COLUMN revision_of TEXT');
    if (!groupColumns.has('revision')) db.exec('ALTER TABLE elevation_groups ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
    if (!groupColumns.has('seed')) db.exec('ALTER TABLE elevation_groups ADD COLUMN seed TEXT');
    if (!fileColumns.has('diagnosis')) db.exec('ALTER TABLE elevation_group_files ADD COLUMN diagnosis TEXT');
    if (!fileColumns.has('prepared')) db.exec('ALTER TABLE elevation_group_files ADD COLUMN prepared TEXT');
    if (!fileColumns.has('origin')) db.exec('ALTER TABLE elevation_group_files ADD COLUMN origin TEXT');
    // Derived tile jobs (Terrain-RGB / Terrarium) built from a published layer.
    db.exec('CREATE TABLE IF NOT EXISTS elevation_group_outputs (group_id TEXT NOT NULL, kind TEXT NOT NULL, job_id TEXT PRIMARY KEY, created TEXT NOT NULL); CREATE INDEX IF NOT EXISTS elevation_group_outputs_group ON elevation_group_outputs(group_id, created);');
  }
  private decodeGroup(row: any): GroupRow | undefined {
    if (!row) return undefined;
    return { id: row.id, name: row.name, created: row.created, updated: row.updated, expires: row.expires, manifest: row.manifest ? JSON.parse(row.manifest) : null, manifestHash: row.manifest_hash, plan: row.plan ? JSON.parse(row.plan) : null, jobId: row.job_id, deleting: !!row.deleting,
      revisionOf: row.revision_of ?? null, revision: row.revision ?? 1, seed: row.seed ? JSON.parse(row.seed) : null };
  }
  private decodeFile(row: any): GroupFile {
    return { fileId: row.file_id, position: row.position, filename: row.filename, state: row.state, stored: row.stored, size: row.size, sha256: row.sha256, inspection: row.inspection ? JSON.parse(row.inspection) : null, code: row.code, error: row.error, updated: row.updated,
      diagnosis: row.diagnosis ? JSON.parse(row.diagnosis) : null, prepared: row.prepared ? JSON.parse(row.prepared) : [], origin: row.origin ? JSON.parse(row.origin) : null };
  }
  create(name: string, filenames: string[], expires: number) {
    const id = randomUUID(), now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO elevation_groups(id,name,created,updated,expires) VALUES(?,?,?,?,?)').run(id, name, now, now, expires);
      const insert = this.db.prepare('INSERT INTO elevation_group_files(group_id,file_id,position,filename,updated) VALUES(?,?,?,?,?)');
      filenames.forEach((filename, position) => insert.run(id, randomUUID(), position, filename, now));
    }).immediate();
    return this.get(id)!;
  }
  get(id: string) { return this.decodeGroup(this.db.prepare('SELECT * FROM elevation_groups WHERE id=?').get(id)); }
  byJob(jobId: string) { return this.decodeGroup(this.db.prepare('SELECT * FROM elevation_groups WHERE job_id=?').get(jobId)); }
  files(id: string) { return this.db.prepare('SELECT * FROM elevation_group_files WHERE group_id=? ORDER BY position').all(id).map(row => this.decodeFile(row)); }
  file(id: string, fileId: string) { const row = this.db.prepare('SELECT * FROM elevation_group_files WHERE group_id=? AND file_id=?').get(id, fileId); return row ? this.decodeFile(row) : undefined; }
  list(limit: number, offset: number) {
    const total = (this.db.prepare('SELECT count(*) AS n FROM elevation_groups WHERE deleting=0').get() as { n: number }).n;
    const rows = this.db.prepare('SELECT * FROM elevation_groups WHERE deleting=0 ORDER BY created DESC, id LIMIT ? OFFSET ?').all(limit, offset).map(row => this.decodeGroup(row)!);
    return { total, rows };
  }
  private touch(id: string) { this.db.prepare('UPDATE elevation_groups SET updated=? WHERE id=?').run(new Date().toISOString(), id); }
  /** Marks a slot as receiving bytes. Only drafts accept uploads. */
  beginUpload(id: string, fileId: string) {
    this.db.transaction(() => {
      const group = this.get(id);
      if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
      if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; its sources can no longer change.');
      const result = this.db.prepare("UPDATE elevation_group_files SET state='UPLOADING', code=NULL, error=NULL, updated=? WHERE group_id=? AND file_id=?").run(new Date().toISOString(), id, fileId);
      if (!result.changes) throw new JobError('NOT_FOUND', 'Upload slot not found.');
      this.touch(id);
    }).immediate();
  }
  completeUpload(id: string, fileId: string, stored: string, size: number, sha256: string, inspection: GroupSourceInfo) {
    this.db.prepare("UPDATE elevation_group_files SET state='READY', stored=?, size=?, sha256=?, inspection=?, diagnosis=NULL, prepared=NULL, code=NULL, error=NULL, updated=? WHERE group_id=? AND file_id=?")
      .run(stored, size, sha256, JSON.stringify(inspection), new Date().toISOString(), id, fileId);
    this.touch(id);
  }
  /** Adds upload slots to a draft in one transaction and returns their IDs in order. */
  addSlots(id: string, filenames: string[], origins: (FileOrigin | null)[] = []) {
    return this.db.transaction(() => {
      const group = this.get(id);
      if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
      if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; revise it to add files.');
      const position = Math.max(-1, ...this.files(id).map(file => file.position)) + 1, now = new Date().toISOString();
      const insert = this.db.prepare('INSERT INTO elevation_group_files(group_id,file_id,position,filename,origin,updated) VALUES(?,?,?,?,?,?)');
      const ids = filenames.map((filename, i) => { const fileId = randomUUID(); insert.run(id, fileId, position + i, filename, origins[i] ? JSON.stringify(origins[i]) : null, now); return fileId; });
      this.touch(id);
      return ids;
    }).immediate();
  }
  setOrigin(id: string, fileId: string, origin: FileOrigin) { this.db.prepare('UPDATE elevation_group_files SET origin=? WHERE group_id=? AND file_id=?').run(JSON.stringify(origin), id, fileId); }
  /** Appends a record to a file's preparation history (for example embedded sidecars). */
  appendPrepared(id: string, fileId: string, record: PrepRecord) {
    const file = this.file(id, fileId); if (!file) return;
    this.db.prepare('UPDATE elevation_group_files SET prepared=? WHERE group_id=? AND file_id=?').run(JSON.stringify([...file.prepared, record].slice(-20)), id, fileId);
  }
  /** Keeps uploaded bytes that failed inspection for a reason the console can repair. */
  holdUpload(id: string, fileId: string, stored: string, size: number, sha256: string, code: string, error: string, diagnosis: SourceDiagnosis) {
    this.db.prepare("UPDATE elevation_group_files SET state='HELD', stored=?, size=?, sha256=?, inspection=NULL, diagnosis=?, prepared=NULL, code=?, error=?, updated=? WHERE group_id=? AND file_id=?")
      .run(stored, size, sha256, JSON.stringify(diagnosis), code, error.slice(0, 2000), new Date().toISOString(), id, fileId);
    this.touch(id);
  }
  /** Claims a stored file for a preparation step; only draft groups and settled files qualify. */
  beginPrepare(id: string, fileId: string) {
    return this.db.transaction(() => {
      const group = this.get(id);
      if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
      if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; revise it to prepare its files again.');
      const file = this.file(id, fileId);
      if (!file) throw new JobError('NOT_FOUND', 'Upload slot not found.');
      if (!file.stored || !['READY', 'HELD'].includes(file.state)) throw httpError(409, 'FILE_NOT_STORED', `${file.filename} has no stored bytes to prepare; upload it first.`);
      this.db.prepare("UPDATE elevation_group_files SET state='PREPARING', updated=? WHERE group_id=? AND file_id=?").run(new Date().toISOString(), id, fileId);
      this.touch(id);
      return file;
    }).immediate();
  }
  /** Records the outcome of a preparation step: new bytes plus READY inspection or HELD diagnosis. */
  finishPrepare(id: string, fileId: string, result: { size: number; sha256: string; inspection: GroupSourceInfo | null; diagnosis: SourceDiagnosis | null; code: string | null; error: string | null; record: PrepRecord }) {
    const file = this.file(id, fileId)!;
    const prepared = JSON.stringify([...file.prepared, result.record].slice(-20));
    this.db.prepare('UPDATE elevation_group_files SET state=?, size=?, sha256=?, inspection=?, diagnosis=?, prepared=?, code=?, error=?, updated=? WHERE group_id=? AND file_id=?')
      .run(result.inspection ? 'READY' : 'HELD', result.size, result.sha256, result.inspection ? JSON.stringify(result.inspection) : null, result.diagnosis ? JSON.stringify(result.diagnosis) : null, prepared, result.code, result.error?.slice(0, 2000) ?? null, new Date().toISOString(), id, fileId);
    this.touch(id);
  }
  /** Puts the original upload back and clears the preparation history. */
  restoreOriginal(id: string, fileId: string, result: { size: number; sha256: string; inspection: GroupSourceInfo | null; diagnosis: SourceDiagnosis | null; code: string | null; error: string | null }) {
    this.db.prepare('UPDATE elevation_group_files SET state=?, size=?, sha256=?, inspection=?, diagnosis=?, prepared=NULL, code=?, error=?, updated=? WHERE group_id=? AND file_id=?')
      .run(result.inspection ? 'READY' : 'HELD', result.size, result.sha256, result.inspection ? JSON.stringify(result.inspection) : null, result.diagnosis ? JSON.stringify(result.diagnosis) : null, result.code, result.error?.slice(0, 2000) ?? null, new Date().toISOString(), id, fileId);
    this.touch(id);
  }
  /** Returns a file to its previous settled state after a failed preparation step. */
  abortPrepare(id: string, fileId: string, previous: GroupFile) {
    this.db.prepare('UPDATE elevation_group_files SET state=?, updated=? WHERE group_id=? AND file_id=? AND state=?').run(previous.state, new Date().toISOString(), id, fileId, 'PREPARING');
  }
  /** Keeps a previously accepted file when a replacement upload is interrupted. */
  failUpload(id: string, fileId: string, code: string, error: string, rejected: boolean) {
    this.db.prepare(`UPDATE elevation_group_files SET state=CASE WHEN ? THEN 'REJECTED' WHEN stored IS NOT NULL THEN 'READY' ELSE 'PENDING' END,
      stored=CASE WHEN ? THEN NULL ELSE stored END, size=CASE WHEN ? THEN NULL ELSE size END, sha256=CASE WHEN ? THEN NULL ELSE sha256 END, inspection=CASE WHEN ? THEN NULL ELSE inspection END,
      code=?, error=?, updated=? WHERE group_id=? AND file_id=?`).run(rejected ? 1 : 0, rejected ? 1 : 0, rejected ? 1 : 0, rejected ? 1 : 0, rejected ? 1 : 0, code, error.slice(0, 2000), new Date().toISOString(), id, fileId);
    this.touch(id);
  }
  removeFile(id: string, fileId: string) {
    return this.db.transaction(() => {
      const group = this.get(id);
      if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
      if (group.jobId) throw httpError(409, 'GROUP_FROZEN', 'This group has been published; its sources can no longer change.');
      const file = this.file(id, fileId);
      if (!file) throw new JobError('NOT_FOUND', 'Upload slot not found.');
      if (file.state === 'UPLOADING') throw httpError(409, 'UPLOAD_ACTIVE', `${file.filename} is still uploading.`);
      this.db.prepare('DELETE FROM elevation_group_files WHERE group_id=? AND file_id=?').run(id, fileId);
      this.touch(id);
      return file;
    }).immediate();
  }
  /** Resets slots that were mid-transfer when the API stopped. */
  resetInterruptedUploads() {
    this.db.prepare("UPDATE elevation_group_files SET state=CASE WHEN stored IS NOT NULL THEN 'READY' ELSE 'PENDING' END, code='UPLOAD_INTERRUPTED', error='The upload was interrupted. Send the file again.' WHERE state='UPLOADING'").run();
    // A preparation step never replaces the stored file before it is verified, so the previous bytes are intact.
    this.db.prepare("UPDATE elevation_group_files SET state=CASE WHEN inspection IS NOT NULL THEN 'READY' ELSE 'HELD' END WHERE state='PREPARING'").run();
  }
  /**
   * Creates a draft revision of a published group. Its file rows reuse the
   * stored sources' inspection and checksums (the caller links or copies the
   * bytes, in the same order) and the manifest is remapped to the new file IDs
   * so the composer opens with the same kinds, priority and declarations.
   */
  createRevision(source: GroupRow, name: string, files: GroupFile[], expires: number, revision = source.revision + 1) {
    const id = randomUUID(), now = new Date().toISOString();
    const mapping = new Map(files.map(file => [file.fileId, randomUUID()]));
    const seed = source.manifest ? { layers: Object.fromEntries(Object.entries(source.manifest.layers).map(([kind, layer]) => [kind, { ...layer, fileIds: layer!.fileIds.filter(fileId => mapping.has(fileId)).map(fileId => mapping.get(fileId)!) }])) } : null;
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO elevation_groups(id,name,created,updated,expires,revision_of,revision,seed) VALUES(?,?,?,?,?,?,?,?)').run(id, name, now, now, expires, source.id, revision, seed ? JSON.stringify(seed) : null);
      const insert = this.db.prepare("INSERT INTO elevation_group_files(group_id,file_id,position,filename,state,stored,size,sha256,inspection,prepared,origin,updated) VALUES(?,?,?,?,'READY',?,?,?,?,?,?,?)");
      files.forEach((file, position) => { const newId = mapping.get(file.fileId)!; insert.run(id, newId, position, file.filename, `${newId}.tif`, file.size, file.sha256, JSON.stringify(file.inspection), file.prepared.length ? JSON.stringify(file.prepared) : null, file.origin ? JSON.stringify(file.origin) : null, now); });
    }).immediate();
    return this.get(id)!;
  }
  addOutput(id: string, kind: string, jobId: string) { this.db.prepare('INSERT INTO elevation_group_outputs(group_id,kind,job_id,created) VALUES(?,?,?,?)').run(id, kind, jobId, new Date().toISOString()); }
  outputs(id: string) { return this.db.prepare('SELECT kind, job_id AS jobId FROM elevation_group_outputs WHERE group_id=? ORDER BY created DESC').all(id) as { kind: string; jobId: string }[]; }
  /** The newest revision made from a group, if any. */
  latestRevisionOf(id: string) {
    return this.decodeGroup(this.db.prepare('SELECT * FROM elevation_groups WHERE revision_of=? AND deleting=0 ORDER BY revision DESC, created DESC LIMIT 1').get(id));
  }
  /**
   * Freezes the manifest and enqueues exactly one publish job. A repeated
   * request with the same manifest hash returns the existing job.
   */
  freeze(id: string, manifest: GroupManifest, hash: string, plan: Record<string, KindPlan>, enqueue: () => Job, validate: () => void): { job: Job | undefined; jobId: string; created: boolean } {
    return this.db.transaction(() => {
      const group = this.get(id);
      if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
      if (group.jobId) {
        if (group.manifestHash !== hash) throw httpError(409, 'GROUP_FROZEN', 'This group was already published with a different manifest. Create a new group to change sources or priority.');
        return { job: undefined, jobId: group.jobId, created: false };
      }
      validate();
      const job = enqueue();
      this.db.prepare('UPDATE elevation_groups SET manifest=?, manifest_hash=?, plan=?, job_id=?, expires=NULL, updated=? WHERE id=?').run(JSON.stringify(manifest), hash, JSON.stringify(plan), job.id, new Date().toISOString(), id);
      return { job, jobId: job.id, created: true };
    }).immediate();
  }
  areas(groupId: string) {
    return (this.db.prepare('SELECT id, name, geometry, created, updated FROM elevation_group_areas WHERE group_id=? ORDER BY name COLLATE NOCASE, id').all(groupId) as AreaRow[]).map(presentArea);
  }
  area(groupId: string, id: string) {
    const row = this.db.prepare('SELECT id, name, geometry, created, updated FROM elevation_group_areas WHERE group_id=? AND id=?').get(groupId, id) as AreaRow | undefined;
    return row ? presentArea(row) : undefined;
  }
  saveArea(groupId: string, id: string | undefined, name: string, geometry: AreaGeometry) {
    return this.db.transaction(() => {
      const group = this.get(groupId);
      if (!group || group.deleting) throw new JobError('NOT_FOUND', 'Elevation group not found.');
      const now = new Date().toISOString(), json = JSON.stringify(geometry);
      if (id) {
        const result = this.db.prepare('UPDATE elevation_group_areas SET name=?, geometry=?, updated=? WHERE group_id=? AND id=?').run(name, json, now, groupId, id);
        if (!result.changes) throw new JobError('NOT_FOUND', 'Saved area not found.');
      } else {
        const { count } = this.db.prepare('SELECT count(*) AS count FROM elevation_group_areas WHERE group_id=?').get(groupId) as { count: number };
        if (count >= 100) throw httpError(409, 'AREA_LIMIT', 'This group already has 100 saved areas. Delete one before saving another.');
        id = randomUUID();
        this.db.prepare('INSERT INTO elevation_group_areas(group_id,id,name,geometry,created,updated) VALUES (?,?,?,?,?,?)').run(groupId, id, name, json, now, now);
      }
      return presentArea(this.db.prepare('SELECT id, name, geometry, created, updated FROM elevation_group_areas WHERE group_id=? AND id=?').get(groupId, id) as AreaRow);
    }).immediate();
  }
  deleteArea(groupId: string, id: string) {
    const result = this.db.prepare('DELETE FROM elevation_group_areas WHERE group_id=? AND id=?').run(groupId, id);
    if (!result.changes) throw new JobError('NOT_FOUND', 'Saved area not found.');
  }
  markDeleting(id: string) { this.db.prepare('UPDATE elevation_groups SET deleting=1, updated=? WHERE id=?').run(new Date().toISOString(), id); }
  remove(id: string) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM elevation_group_files WHERE group_id=?').run(id);
      this.db.prepare('DELETE FROM elevation_group_outputs WHERE group_id=?').run(id);
      this.db.prepare('DELETE FROM elevation_group_areas WHERE group_id=?').run(id);
      this.db.prepare('DELETE FROM elevation_groups WHERE id=?').run(id);
    }).immediate();
  }
  expiredDrafts(now = Date.now()) {
    return this.db.prepare('SELECT id FROM elevation_groups WHERE deleting=1 OR (job_id IS NULL AND expires IS NOT NULL AND expires<=?)').all(now).map(row => (row as { id: string }).id);
  }
  extendDraft(id: string, expires: number) { this.db.prepare('UPDATE elevation_groups SET expires=? WHERE id=? AND job_id IS NULL').run(expires, id); }
}
