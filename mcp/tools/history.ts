import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { AnimeBonesDB } from '../../server/db';
import { backupDir, createBackup, listBackups, resolveBackupPath } from '../../server/backups';
import { errorResult, jsonResult, McpToolModule, shotIdSchema, withIdsForShot } from '../registry';

/** Opens a backup through a temporary copy so the backup file itself is never modified. */
function withBackupDb<T>(backupPath: string, fn: (db: AnimeBonesDB) => T): T {
  const tmp = path.join(os.tmpdir(), `anime-bones-restore-${process.pid}-${Date.now()}.sqlite`);
  fs.copyFileSync(backupPath, tmp);
  const db = new AnimeBonesDB(tmp);
  try {
    return fn(db);
  } finally {
    db.close();
    for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) {
      try {
        fs.unlinkSync(f);
      } catch {
        // already gone
      }
    }
  }
}

export const historyModule: McpToolModule = {
  name: 'history',
  description: 'Undo/redo for every scene edit, revision history, and whole-database backups',
  register(server, ctx) {
    server.registerTool(
      'undo',
      {
        title: 'Undo',
        description:
          'Undo the last change(s) to a shot, whether made through MCP or in the Studio UI. The open Studio reloads within ~1.5s.',
        inputSchema: { shotId: shotIdSchema, steps: z.number().int().min(1).max(100).default(1) },
      },
      async ({ shotId, steps }) => {
        const res = ctx.db.history.undo(shotId, steps);
        return res.ok ? jsonResult({ shotId, ...res, history: ctx.db.history.list(shotId, 5) }) : errorResult(res.message);
      }
    );

    server.registerTool(
      'redo',
      {
        title: 'Redo',
        description: 'Redo change(s) previously undone. Any new edit after an undo clears the redo stack.',
        inputSchema: { shotId: shotIdSchema, steps: z.number().int().min(1).max(100).default(1) },
      },
      async ({ shotId, steps }) => {
        const res = ctx.db.history.redo(shotId, steps);
        return res.ok ? jsonResult({ shotId, ...res, history: ctx.db.history.list(shotId, 5) }) : errorResult(res.message);
      }
    );

    server.registerTool(
      'list_history',
      {
        title: 'List Edit History',
        description:
          'Newest-first list of revisions for a shot: sequence number, what changed (tool name or "Studio edit"), source (mcp/ui/system) and time. isCurrent marks the live state.',
        inputSchema: { shotId: shotIdSchema, limit: z.number().int().min(1).max(300).default(30) },
      },
      async ({ shotId, limit }) => {
        const h = ctx.db.history.list(shotId, limit);
        return jsonResult({
          shotId,
          ...h,
          revisions: h.revisions.map((r) => ({ ...r, at: new Date(r.createdAt).toISOString() })),
        });
      }
    );

    server.registerTool(
      'restore_revision',
      {
        title: 'Restore Revision',
        description:
          'Jump a shot back (or forward) to any revision from list_history. Recorded as a new revision, so it can be undone too.',
        inputSchema: { shotId: shotIdSchema, seq: z.number().int().min(1) },
      },
      async ({ shotId, seq }) => {
        const res = ctx.db.history.restore(shotId, seq);
        return res.ok ? jsonResult({ shotId, ...res }) : errorResult(res.message);
      }
    );

    server.registerTool(
      'create_backup',
      {
        title: 'Create Backup',
        description:
          'Snapshot the entire database (all shots, characters, history) to the backups/ folder. Manual backups are never deleted automatically.',
        inputSchema: { reason: z.string().min(1).max(60).default('manual').describe('Short note, used in the file name') },
      },
      async ({ reason }) => {
        const info = createBackup(ctx.db.raw, ctx.db.dbPath, reason, 'manual');
        return jsonResult({ ok: true, backup: { ...info, at: new Date(info.createdAt).toISOString() } });
      }
    );

    server.registerTool(
      'list_backups',
      {
        title: 'List Backups',
        description:
          'Newest-first list of database backups: manual ones and automatic ones (taken at MCP startup, every 10 minutes of editing, and before destructive tools such as reset or clear).',
        inputSchema: { limit: z.number().int().min(1).max(200).default(30) },
      },
      async ({ limit }) => {
        const all = listBackups(ctx.db.dbPath);
        return jsonResult({
          folder: backupDir(ctx.db.dbPath),
          total: all.length,
          backups: all.slice(0, limit).map((b) => ({ ...b, at: new Date(b.createdAt).toISOString() })),
        });
      }
    );

    server.registerTool(
      'list_backup_shots',
      {
        title: 'List Shots in a Backup',
        description: 'Show which shots a backup file contains, with titles and last-edit times, without changing anything.',
        inputSchema: { file: z.string().min(1).describe('Backup file name from list_backups') },
      },
      async ({ file }) => {
        const p = resolveBackupPath(ctx.db.dbPath, file);
        if (!p) return errorResult(`Backup "${file}" not found in ${backupDir(ctx.db.dbPath)}.`);
        const shots = withBackupDb(p, (db) => db.listShots());
        return jsonResult({ file, shots: shots.map((s) => ({ ...s, at: new Date(s.updatedAt).toISOString() })) });
      }
    );

    server.registerTool(
      'restore_shot_from_backup',
      {
        title: 'Restore Shot from Backup',
        description:
          'Copy a shot out of a backup file into the live database, replacing the live shot (or into a different shot id). A fresh backup is taken first and the restore is recorded in undo history, so it is fully reversible.',
        inputSchema: {
          file: z.string().min(1).describe('Backup file name from list_backups'),
          shotId: shotIdSchema.describe('Shot to read from the backup'),
          targetShotId: z.string().min(1).optional().describe('Write into this shot id instead (default: same id)'),
        },
      },
      async ({ file, shotId, targetShotId }) => {
        const p = resolveBackupPath(ctx.db.dbPath, file);
        if (!p) return errorResult(`Backup "${file}" not found in ${backupDir(ctx.db.dbPath)}.`);
        const shot = withBackupDb(p, (db) => db.loadShot(shotId));
        if (!shot) return errorResult(`Shot "${shotId}" is not in backup "${file}".`);
        const target = targetShotId ?? shotId;
        ctx.db.saveShot(target, target === shotId ? shot : withIdsForShot(shot, target));
        return jsonResult({
          ok: true,
          restoredFrom: file,
          shotId: target,
          title: shot.title,
          actors: shot.actors.map((a) => a.character.id),
          note: 'Use undo to revert this restore.',
        });
      }
    );
  },
};
