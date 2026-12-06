import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createLogger } from './logger';
import { currentSeriesId } from './series';
import type { Job, JobKind, JobService, JobStatus, QueueState } from '../src/core/jobs';

/**
 * The render queue. Every long piece of work registers here, from the studio server and from
 * every MCP process alike, in the shared database, so the Queue tab shows an agent's renders
 * next to the person's own.
 *
 * Services report through `runJob` (most work: start, finish, fail) or through `startJob` and
 * `updateJob` (work that outlives the call that started it, like a local GPU render or a fal
 * request that sits in fal's queue).
 *
 * A job left queued or running by a process that has since stopped is shown as interrupted.
 */

const log = createLogger('queue');

const KEEP_FINISHED = 400;
const KEEP_DAYS = 14;

let jobsDb: DatabaseSync | null = null;
/** Who asks, for this process: the MCP server sets 'mcp'. */
let jobSource: 'studio' | 'mcp' = 'studio';

/** The database jobs go to, set once when it opens. Creates the table. */
export function useJobsDb(db: DatabaseSync) {
  jobsDb = db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      series_id TEXT,
      service TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      progress REAL,
      detail TEXT NOT NULL DEFAULT '',
      shot_id TEXT,
      scene_id TEXT,
      ref_id TEXT,
      output_path TEXT,
      error TEXT,
      source TEXT NOT NULL,
      pid INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jobs_updated ON jobs (updated_at DESC);
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status);
  `);
}

export function setJobSource(source: 'studio' | 'mcp') {
  jobSource = source;
}

export interface JobStart {
  service: JobService;
  kind: JobKind;
  label: string;
  shotId?: string | null;
  sceneId?: string | null;
  refId?: string | null;
  /** Default 'running'. Use 'queued' for work that waits its turn first. */
  status?: 'queued' | 'running';
  detail?: string;
}

export interface JobPatch {
  status?: JobStatus;
  /** 0 to 1. */
  progress?: number | null;
  detail?: string;
  refId?: string | null;
  outputPath?: string | null;
  error?: string | null;
}

/** Registers a job and returns its id. Never throws: a queue problem must not stop the work. */
export function startJob(start: JobStart): string {
  const id = `job-${randomUUID().slice(0, 8)}`;
  if (!jobsDb) return id;
  const now = Date.now();
  const status = start.status ?? 'running';
  let series: string | null = null;
  try {
    series = currentSeriesId(jobsDb);
  } catch {
    series = null;
  }
  try {
    jobsDb
      .prepare(
        `INSERT INTO jobs (id, series_id, service, kind, label, status, progress, detail, shot_id, scene_id, ref_id,
           output_path, error, source, pid, created_at, started_at, finished_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        id,
        series,
        start.service,
        start.kind,
        start.label.slice(0, 300),
        status,
        start.detail ?? '',
        start.shotId ?? null,
        start.sceneId ?? null,
        start.refId ?? null,
        jobSource,
        process.pid,
        now,
        status === 'running' ? now : null,
        now
      );
    log.info('job.started', { jobId: id, service: start.service, kind: start.kind, status, shotId: start.shotId ?? undefined });
    prune();
  } catch (err) {
    log.warn('job.start.failed', { service: start.service, kind: start.kind }, err);
  }
  return id;
}

/** Changes a job. Finishing statuses stamp the finish time. Never throws. */
export function updateJob(id: string, patch: JobPatch) {
  if (!jobsDb) return;
  const now = Date.now();
  const sets: string[] = ['updated_at = ?'];
  const values: Array<string | number | null> = [now];
  const put = (column: string, value: string | number | null) => {
    sets.push(`${column} = ?`);
    values.push(value);
  };
  if (patch.status) {
    put('status', patch.status);
    if (patch.status === 'running') sets.push('started_at = COALESCE(started_at, ' + now + ')');
    if (!['queued', 'running'].includes(patch.status)) put('finished_at', now);
    if (patch.status === 'done') put('progress', 1);
  }
  if (patch.progress !== undefined) put('progress', patch.progress === null ? null : Math.max(0, Math.min(1, patch.progress)));
  if (patch.detail !== undefined) put('detail', patch.detail.slice(0, 300));
  if (patch.refId !== undefined) put('ref_id', patch.refId);
  if (patch.outputPath !== undefined) put('output_path', patch.outputPath);
  if (patch.error !== undefined) put('error', patch.error === null ? null : patch.error.slice(0, 600));
  try {
    jobsDb.prepare(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    if (patch.status && !['queued', 'running'].includes(patch.status)) {
      const row = jobsDb.prepare('SELECT service, kind, started_at, created_at FROM jobs WHERE id = ?').get(id) as
        | { service: string; kind: string; started_at: number | null; created_at: number }
        | undefined;
      const ms = row ? now - (row.started_at ?? row.created_at) : undefined;
      const data = { jobId: id, service: row?.service, kind: row?.kind, status: patch.status, ms };
      if (patch.status === 'failed') log.warn('job.failed', { ...data, message: patch.error ?? undefined });
      else log.info('job.finished', data);
    }
  } catch (err) {
    log.warn('job.update.failed', { jobId: id }, err);
  }
}

/** What a running job can tell the queue while it works. */
export interface JobHandle {
  id: string;
  progress(value: number | null, detail?: string): void;
  detail(text: string): void;
  /** Marks it as waiting its turn at the service (with what the service said), or back to running. */
  waiting(detail: string): void;
  running(detail?: string): void;
  ref(refId: string): void;
}

function handle(id: string): JobHandle {
  return {
    id,
    progress: (value, detail) => updateJob(id, { progress: value, ...(detail !== undefined ? { detail } : {}) }),
    detail: (text) => updateJob(id, { detail: text }),
    waiting: (detail) => updateJob(id, { status: 'queued', detail }),
    running: (detail) => updateJob(id, { status: 'running', ...(detail !== undefined ? { detail } : {}) }),
    ref: (refId) => updateJob(id, { refId }),
  };
}

/** A plain sentence from an error, without stack or JSON. */
function plain(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split('\n')[0].slice(0, 600);
}

/**
 * Runs `work` as a job: queued or running while it works, then done with its output, or failed
 * with the reason (and the error is thrown on, unchanged). `output` picks the finished file
 * and id from the result, when there are any.
 */
export async function runJob<T>(
  start: JobStart,
  work: (job: JobHandle) => Promise<T>,
  output?: (result: T) => { outputPath?: string | null; refId?: string | null }
): Promise<T> {
  const id = startJob(start);
  try {
    const result = await work(handle(id));
    let out: { outputPath?: string | null; refId?: string | null } = {};
    try {
      out = output ? output(result) : {};
    } catch {
      out = {};
    }
    updateJob(id, { status: 'done', detail: '', ...out });
    return result;
  } catch (err) {
    updateJob(id, { status: 'failed', error: plain(err) });
    throw err;
  }
}

const alive = new Map<number, boolean>();
function processAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  const known = alive.get(pid);
  if (known !== undefined) return known;
  let ok = true;
  try {
    process.kill(pid, 0);
  } catch (err) {
    // EPERM means it exists but belongs to someone else
    ok = (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  alive.set(pid, ok);
  // Check again in a while; a process that is alive now may stop later
  setTimeout(() => alive.delete(pid), 10_000).unref?.();
  return ok;
}

/** Marks jobs whose process has stopped as interrupted. */
function settleOrphans(db: DatabaseSync) {
  const open = db.prepare("SELECT id, pid FROM jobs WHERE status IN ('queued','running')").all() as Array<{ id: string; pid: number }>;
  for (const j of open) {
    if (!processAlive(Number(j.pid))) {
      db.prepare("UPDATE jobs SET status = 'interrupted', finished_at = ?, updated_at = ?, detail = ? WHERE id = ?").run(
        Date.now(),
        Date.now(),
        'The studio or agent that was doing this stopped before it finished.',
        j.id
      );
      log.warn('job.interrupted', { jobId: j.id, pid: j.pid });
    }
  }
}

function toJob(r: Record<string, unknown>): Job {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return {
    id: String(r.id),
    seriesId: s(r.series_id),
    service: String(r.service) as JobService,
    kind: String(r.kind) as JobKind,
    label: String(r.label),
    status: String(r.status) as JobStatus,
    progress: n(r.progress),
    detail: String(r.detail ?? ''),
    shotId: s(r.shot_id),
    sceneId: s(r.scene_id),
    refId: s(r.ref_id),
    outputPath: s(r.output_path),
    error: s(r.error),
    source: String(r.source) === 'mcp' ? 'mcp' : 'studio',
    createdAt: Number(r.created_at),
    startedAt: n(r.started_at),
    finishedAt: n(r.finished_at),
    updatedAt: Number(r.updated_at),
  };
}

/** Changes whenever a job changes. Cheap; the studio polls it. */
export function queueVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT MAX(updated_at) AS v, COUNT(*) AS n FROM jobs').get() as { v: number | null; n: number };
  return (row.v ?? 0) * 1000 + (row.n % 1000);
}

/**
 * The queue: active jobs first (running, then queued, oldest first), then finished ones, newest
 * first. Every series unless `seriesOnly`, since the services are shared by all of them.
 */
export function listQueue(
  db: DatabaseSync,
  opts: { seriesOnly?: boolean; activeOnly?: boolean; service?: JobService; limit?: number } = {}
): QueueState {
  settleOrphans(db);
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (opts.seriesOnly) {
    where.push('series_id = ?');
    args.push(currentSeriesId(db));
  }
  if (opts.activeOnly) where.push("status IN ('queued','running')");
  if (opts.service) {
    where.push('service = ?');
    args.push(opts.service);
  }
  const sql = `SELECT * FROM jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,
             CASE WHEN status IN ('queued','running') THEN created_at ELSE -COALESCE(finished_at, updated_at) END
    LIMIT ?`;
  const jobs = (db.prepare(sql).all(...args, Math.min(500, opts.limit ?? 200)) as Array<Record<string, unknown>>).map(toJob);
  const dayAgo = Date.now() - 86_400_000;
  const c = db
    .prepare(
      `SELECT SUM(status = 'queued') AS queued, SUM(status = 'running') AS running,
              SUM(status = 'failed' AND finished_at > ?) AS failed FROM jobs`
    )
    .get(dayAgo) as { queued: number | null; running: number | null; failed: number | null };
  return {
    jobs,
    version: queueVersion(db),
    counts: { queued: c.queued ?? 0, running: c.running ?? 0, failedToday: c.failed ?? 0 },
  };
}

export function getJob(db: DatabaseSync, id: string): Job | null {
  settleOrphans(db);
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? toJob(row) : null;
}

/** Removes finished jobs from the list. The files they made are kept. */
export function clearFinished(db: DatabaseSync): { removed: number } {
  const r = db.prepare("DELETE FROM jobs WHERE status NOT IN ('queued','running')").run();
  log.info('queue.cleared', { removed: Number(r.changes) });
  return { removed: Number(r.changes) };
}

let pruned = 0;
function prune() {
  if (!jobsDb || Date.now() - pruned < 60_000) return;
  pruned = Date.now();
  jobsDb.prepare("DELETE FROM jobs WHERE status NOT IN ('queued','running') AND updated_at < ?").run(Date.now() - KEEP_DAYS * 86_400_000);
  jobsDb
    .prepare(
      `DELETE FROM jobs WHERE status NOT IN ('queued','running') AND id NOT IN (
         SELECT id FROM jobs WHERE status NOT IN ('queued','running') ORDER BY updated_at DESC LIMIT ?)`
    )
    .run(KEEP_FINISHED);
}
