import type { DatabaseSync } from 'node:sqlite';
import type { ShotState } from '../src/core/types';
import { createLogger } from './logger';

const log = createLogger('history');

/**
 * Linear undo/redo history per shot.
 *
 * Every committed change stores a full snapshot of the shot. `cursor` points at the revision
 * the live shot currently matches; undo/redo move the cursor and re-apply that snapshot.
 * A new change after an undo discards the redo branch, like any editor.
 *
 * Snapshots are kept as JSON text: history is an opaque archive that is never queried
 * column-by-column, and JSON keeps old snapshots restorable across schema migrations.
 * All live scene data stays in the normalized tables.
 */

export interface HistoryContext {
  label: string;
  source: 'ui' | 'mcp' | 'system';
}

export interface RevisionInfo {
  seq: number;
  label: string;
  source: string;
  createdAt: number;
  isCurrent: boolean;
}

const MAX_REVISIONS_PER_SHOT = 300;
const COALESCE_WINDOW_MS = 1500;

export function initHistoryTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shot_revisions (
      shot_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      label TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      snapshot TEXT NOT NULL,
      PRIMARY KEY (shot_id, seq)
    );

    CREATE TABLE IF NOT EXISTS shot_history_cursor (
      shot_id TEXT PRIMARY KEY,
      current_seq INTEGER NOT NULL
    );
  `);
}

export class ShotHistory {
  /** Who is mutating right now. The MCP server sets this per tool call. */
  context: HistoryContext = { label: 'Studio edit', source: 'ui' };
  private suspended = 0;

  constructor(
    private db: DatabaseSync,
    private loadShot: (shotId: string) => ShotState | null,
    private applyShot: (shotId: string, shot: ShotState) => void
  ) {
    initHistoryTables(db);
  }

  /** Run `fn` with a specific history label/source. */
  withContext<T>(ctx: HistoryContext, fn: () => T): T {
    const prev = this.context;
    this.context = ctx;
    try {
      return fn();
    } finally {
      this.context = prev;
    }
  }

  private cursor(shotId: string): number | null {
    const row = this.db.prepare('SELECT current_seq FROM shot_history_cursor WHERE shot_id = ?').get(shotId) as
      | { current_seq: number }
      | undefined;
    return row ? Number(row.current_seq) : null;
  }

  private setCursor(shotId: string, seq: number) {
    this.db
      .prepare(
        'INSERT INTO shot_history_cursor (shot_id, current_seq) VALUES (?, ?) ON CONFLICT(shot_id) DO UPDATE SET current_seq = excluded.current_seq'
      )
      .run(shotId, seq);
  }

  private insertRevision(shotId: string, seq: number, label: string, source: string, snapshot: string) {
    this.db
      .prepare('INSERT INTO shot_revisions (shot_id, seq, label, source, created_at, snapshot) VALUES (?, ?, ?, ?, ?, ?)')
      .run(shotId, seq, label, source, Date.now(), snapshot);
  }

  /** Called before a mutation: makes sure the pre-change state exists as revision 1. */
  beforeMutation(shotId: string) {
    if (this.suspended > 0 || this.cursor(shotId) !== null) return;
    const current = this.loadShot(shotId);
    if (!current) return;
    this.insertRevision(shotId, 1, 'Baseline (before first tracked edit)', 'system', JSON.stringify(current));
    this.setCursor(shotId, 1);
  }

  /** Called after a committed mutation: records the new state as the next revision. */
  afterMutation(shotId: string) {
    if (this.suspended > 0) return;
    const current = this.loadShot(shotId);
    if (!current) return;
    const snapshot = JSON.stringify(current);
    const { label, source } = this.context;
    const cursor = this.cursor(shotId) ?? 0;

    // Anything after the cursor is a redo branch that this edit replaces
    const discarded = this.db.prepare('DELETE FROM shot_revisions WHERE shot_id = ? AND seq > ?').run(shotId, cursor);
    if (Number(discarded.changes) > 0) log.debug('revision.redo_discarded', { shotId, count: Number(discarded.changes), label });

    // Coalesce rapid repeats of the same action (e.g. dragging a slider) into one revision
    const head = this.db
      .prepare('SELECT seq, label, source, created_at FROM shot_revisions WHERE shot_id = ? AND seq = ?')
      .get(shotId, cursor) as { seq: number; label: string; source: string; created_at: number } | undefined;
    if (
      head &&
      head.seq > 1 &&
      head.label === label &&
      head.source === source &&
      Date.now() - Number(head.created_at) < COALESCE_WINDOW_MS
    ) {
      this.db
        .prepare('UPDATE shot_revisions SET snapshot = ?, created_at = ? WHERE shot_id = ? AND seq = ?')
        .run(snapshot, Date.now(), shotId, head.seq);
      return;
    }

    const seq = cursor + 1;
    this.insertRevision(shotId, seq, label, source, snapshot);
    this.setCursor(shotId, seq);
    log.debug('revision.recorded', { shotId, seq, label, source });

    // Prune the oldest revisions beyond the cap
    const pruned = this.db
      .prepare('DELETE FROM shot_revisions WHERE shot_id = ? AND seq <= ?')
      .run(shotId, seq - MAX_REVISIONS_PER_SHOT);
    if (Number(pruned.changes) > 0) log.debug('revision.pruned', { shotId, count: Number(pruned.changes), keep: MAX_REVISIONS_PER_SHOT });
  }

  private snapshotAt(shotId: string, seq: number): { shot: ShotState; label: string } | null {
    const row = this.db
      .prepare('SELECT snapshot, label FROM shot_revisions WHERE shot_id = ? AND seq = ?')
      .get(shotId, seq) as { snapshot: string; label: string } | undefined;
    return row ? { shot: JSON.parse(row.snapshot) as ShotState, label: row.label } : null;
  }

  private applyWithoutRecording(shotId: string, shot: ShotState) {
    this.suspended += 1;
    try {
      this.applyShot(shotId, shot);
    } catch (err) {
      log.error('revision.apply_failed', err, { shotId });
      throw err;
    } finally {
      this.suspended -= 1;
    }
  }

  undo(shotId: string, steps = 1): { ok: boolean; message: string; seq?: number; undone?: string[] } {
    const cursor = this.cursor(shotId);
    if (cursor === null) return { ok: false, message: 'No history recorded for this shot yet.' };
    const minSeq = (
      this.db.prepare('SELECT MIN(seq) AS m FROM shot_revisions WHERE shot_id = ?').get(shotId) as { m: number | null }
    ).m;
    if (minSeq === null || cursor <= minSeq) {
      log.info('undo.refused', { shotId, reason: 'nothing to undo' });
      return { ok: false, message: 'Nothing to undo.' };
    }
    const target = Math.max(minSeq, cursor - Math.max(1, steps));
    const snap = this.snapshotAt(shotId, target);
    if (!snap) {
      log.error('revision.missing', undefined, { shotId, seq: target, op: 'undo' });
      return { ok: false, message: `Revision ${target} is missing.` };
    }
    const undone = (
      this.db
        .prepare('SELECT label FROM shot_revisions WHERE shot_id = ? AND seq > ? AND seq <= ? ORDER BY seq DESC')
        .all(shotId, target, cursor) as Array<{ label: string }>
    ).map((r) => r.label);
    this.applyWithoutRecording(shotId, snap.shot);
    this.setCursor(shotId, target);
    log.info('undo.done', { shotId, fromSeq: cursor, toSeq: target, changes: undone.length });
    return { ok: true, message: `Undid ${undone.length} change(s).`, seq: target, undone };
  }

  redo(shotId: string, steps = 1): { ok: boolean; message: string; seq?: number; redone?: string[] } {
    const cursor = this.cursor(shotId);
    if (cursor === null) return { ok: false, message: 'No history recorded for this shot yet.' };
    const maxSeq = (
      this.db.prepare('SELECT MAX(seq) AS m FROM shot_revisions WHERE shot_id = ?').get(shotId) as { m: number | null }
    ).m;
    if (maxSeq === null || cursor >= maxSeq) {
      log.info('redo.refused', { shotId, reason: 'nothing to redo' });
      return { ok: false, message: 'Nothing to redo.' };
    }
    const target = Math.min(maxSeq, cursor + Math.max(1, steps));
    const snap = this.snapshotAt(shotId, target);
    if (!snap) {
      log.error('revision.missing', undefined, { shotId, seq: target, op: 'redo' });
      return { ok: false, message: `Revision ${target} is missing.` };
    }
    const redone = (
      this.db
        .prepare('SELECT label FROM shot_revisions WHERE shot_id = ? AND seq > ? AND seq <= ? ORDER BY seq ASC')
        .all(shotId, cursor, target) as Array<{ label: string }>
    ).map((r) => r.label);
    this.applyWithoutRecording(shotId, snap.shot);
    this.setCursor(shotId, target);
    log.info('redo.done', { shotId, fromSeq: cursor, toSeq: target, changes: redone.length });
    return { ok: true, message: `Redid ${redone.length} change(s).`, seq: target, redone };
  }

  list(shotId: string, limit = 50): { cursor: number | null; canUndo: boolean; canRedo: boolean; revisions: RevisionInfo[] } {
    const cursor = this.cursor(shotId);
    const rows = this.db
      .prepare('SELECT seq, label, source, created_at FROM shot_revisions WHERE shot_id = ? ORDER BY seq DESC LIMIT ?')
      .all(shotId, limit) as Array<{ seq: number; label: string; source: string; created_at: number }>;
    const bounds = this.db
      .prepare('SELECT MIN(seq) AS lo, MAX(seq) AS hi FROM shot_revisions WHERE shot_id = ?')
      .get(shotId) as { lo: number | null; hi: number | null };
    return {
      cursor,
      canUndo: cursor !== null && bounds.lo !== null && cursor > bounds.lo,
      canRedo: cursor !== null && bounds.hi !== null && cursor < bounds.hi,
      revisions: rows.map((r) => ({
        seq: Number(r.seq),
        label: r.label,
        source: r.source,
        createdAt: Number(r.created_at),
        isCurrent: Number(r.seq) === cursor,
      })),
    };
  }

  /** Jump to any revision. Recorded as a new revision, so it can itself be undone. */
  restore(shotId: string, seq: number): { ok: boolean; message: string } {
    const snap = this.snapshotAt(shotId, seq);
    if (!snap) {
      log.warn('revision.not_found', { shotId, seq });
      return { ok: false, message: `Revision ${seq} not found for shot "${shotId}".` };
    }
    this.withContext({ label: `Restore revision ${seq} (${snap.label})`, source: this.context.source }, () => {
      this.beforeMutation(shotId);
      this.applyWithoutRecording(shotId, snap.shot);
      this.afterMutation(shotId);
    });
    log.info('revision.restored', { shotId, seq, source: this.context.source });
    return { ok: true, message: `Restored revision ${seq} ("${snap.label}") as a new revision.` };
  }
}
