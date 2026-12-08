import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createLogger } from './logger';

/**
 * Whole-database backups via SQLite `VACUUM INTO` (a consistent snapshot even while the
 * Studio and the MCP server both have the database open in WAL mode).
 *
 * Files live in `<db folder>/backups/`:
 *   animeflux_<YYYYMMDD-HHMMSS>_<manual|auto>_<reason>.sqlite
 * Manual backups are never pruned; the newest MAX_AUTO_BACKUPS automatic ones are kept.
 */

const log = createLogger('backup');

const MAX_AUTO_BACKUPS = 30;
const PERIODIC_INTERVAL_MS = 10 * 60 * 1000;
const lastPeriodic = new Map<string, number>();

export interface BackupInfo {
  file: string;
  path: string;
  kind: 'manual' | 'auto';
  reason: string;
  bytes: number;
  createdAt: number;
}

export function backupDir(dbPath: string): string {
  return path.join(path.dirname(dbPath), 'backups');
}

function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'backup';
}

const FILE_RE = /^(?:animeflux|anime-bones)_(\d{8}-\d{6})(?:-\d+)?_(manual|auto)_(.+)\.sqlite$/;

export function listBackups(dbPath: string): BackupInfo[] {
  const dir = backupDir(dbPath);
  if (!fs.existsSync(dir)) return [];
  const out: BackupInfo[] = [];
  for (const file of fs.readdirSync(dir)) {
    const m = FILE_RE.exec(file);
    if (!m) continue;
    const full = path.join(dir, file);
    const st = fs.statSync(full);
    out.push({
      file,
      path: full,
      kind: m[2] as 'manual' | 'auto',
      reason: m[3],
      bytes: st.size,
      createdAt: st.mtimeMs,
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export function createBackup(db: DatabaseSync, dbPath: string, reason: string, kind: 'manual' | 'auto'): BackupInfo {
  const dir = backupDir(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  let file = `animeflux_${stamp()}_${kind}_${slug(reason)}.sqlite`;
  let n = 1;
  while (fs.existsSync(path.join(dir, file))) {
    file = `animeflux_${stamp()}-${n++}_${kind}_${slug(reason)}.sqlite`;
  }
  const full = path.join(dir, file);
  const done = log.time('backup.made', { file, kind, reason: slug(reason) });
  try {
    db.exec(`VACUUM INTO '${full.replace(/'/g, "''")}'`);
  } catch (err) {
    log.error('backup.failed', err, { file, kind, reason: slug(reason) });
    throw err;
  }
  const st = fs.statSync(full);
  done({ bytes: st.size });
  if (kind === 'auto') pruneAutoBackups(dbPath);
  return { file, path: full, kind, reason: slug(reason), bytes: st.size, createdAt: st.mtimeMs };
}

function pruneAutoBackups(dbPath: string) {
  const autos = listBackups(dbPath).filter((b) => b.kind === 'auto');
  let pruned = 0;
  for (const old of autos.slice(MAX_AUTO_BACKUPS)) {
    try {
      fs.unlinkSync(old.path);
      pruned += 1;
    } catch (err) {
      // A backup another process is reading can't be removed on Windows; try again next time.
      log.warn('backup.prune_failed', { file: old.file }, err);
    }
  }
  if (pruned > 0) log.info('backup.pruned', { count: pruned, kept: MAX_AUTO_BACKUPS });
}

/** Takes an automatic backup at most every 10 minutes while edits are happening. */
export function maybePeriodicBackup(db: DatabaseSync, dbPath: string) {
  // Temporary copies (e.g. a backup opened for restore) never back themselves up
  if (path.resolve(dbPath).startsWith(path.resolve(os.tmpdir()))) return;
  const now = Date.now();
  let last = lastPeriodic.get(dbPath);
  if (last === undefined) {
    last = listBackups(dbPath).find((b) => b.kind === 'auto')?.createdAt ?? 0;
  }
  if (now - last < PERIODIC_INTERVAL_MS) {
    lastPeriodic.set(dbPath, last);
    return;
  }
  lastPeriodic.set(dbPath, now);
  try {
    createBackup(db, dbPath, 'periodic', 'auto');
  } catch (err) {
    log.error('backup.periodic_failed', err, { dbFile: path.basename(dbPath) });
  }
}

/** Resolves a backup by file name (or absolute path inside the backup folder). */
export function resolveBackupPath(dbPath: string, fileOrPath: string): string | null {
  const dir = backupDir(dbPath);
  const name = path.basename(fileOrPath);
  const candidate = path.resolve(dir, name);
  if (fs.existsSync(candidate)) return candidate;
  log.warn('backup.not_found', { file: name });
  return null;
}
