import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createLogger } from './logger';

const log = createLogger('series');

/**
 * Series: the top-level container that keeps one story's world apart from another's.
 *
 * Every character, world bible entry, plotline, episode, timeline event and shot belongs to
 * exactly one series. A series sees only its own, unless it sits in a shared universe and has
 * the switch for that kind turned on: then it sees what the other series in that universe
 * with the same switch on have, and they see what it has. Nothing is ever moved or copied, so
 * turning a switch off puts the walls straight back.
 */

export const MAIN_SERIES_ID = 'main';
/** The duel that ships with the studio, kept apart as a scene to try features on. */
export const DEMO_SERIES_ID = 'demo';
const DEMO_SHOT_ID = 'samurai-duel-60s';
const DEMO_CAST = ['kuro', 'shiro'];

export type ShareKind = 'cast' | 'world' | 'timeline';
const SHARE_COLUMN: Record<ShareKind, string> = { cast: 'share_cast', world: 'share_world', timeline: 'share_timeline' };

/** Which series' things a request may see, for each kind. The first id is always the series itself. */
export interface Scope {
  seriesId: string;
  cast: string[];
  world: string[];
  timeline: string[];
}

export interface SeriesRecord {
  id: string;
  name: string;
  universeId: string | null;
  universeName: string | null;
  share: Record<ShareKind, boolean>;
  /** Names of the other series each kind is actually shared with right now. */
  sharedWith: Record<ShareKind, string[]>;
  /** The series' shot; null until one is made. */
  shotId: string | null;
  counts: { characters: number; bibleEntries: number };
}

export class SeriesError extends Error {
  constructor(readonly code: 'BAD_REQUEST' | 'NOT_FOUND', message: string) {
    super(message);
  }
}

const requested = new AsyncLocalStorage<string | undefined>();

/**
 * The series this process works in when a call names none and comes from no studio window.
 * Each agent connection (one MCP server process) holds its own, so several agents can work on
 * several stories at the same time without moving each other or the person watching.
 */
let processSeries: string | null = null;

export function pinProcessSeries(db: DatabaseSync, seriesId: string) {
  if (!exists(db, seriesId)) {
    log.warn('process.pin.unknown', { seriesId });
    throw new SeriesError('NOT_FOUND', 'That series no longer exists. Call list_series for the ids.');
  }
  processSeries = seriesId;
  log.info('process.pinned', { seriesId });
}

export const pinnedProcessSeries = () => processSeries;

/**
 * The shot this process works on when a call names none. Like the series pin, each agent connection
 * holds its own. It counts only while the shot is in the series the call is for.
 */
let processShot: string | null = null;

export function pinProcessShot(shotId: string | null) {
  processShot = shotId;
  log.info('process.shot.pinned', { shotId });
}

export const pinnedShotId = () => processShot;

/** Runs `work` on behalf of one series (the studio sends its series with every request). */
export function runInSeries<T>(seriesId: string | undefined, work: () => T): T {
  return requested.run(seriesId || undefined, work);
}

function addColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const has = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** Tables whose rows belong to a series. */
const OWNED_TABLES = ['shots', 'character_roster', 'bible_entries', 'story_plotlines', 'story_episodes'];

export function initSeries(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS universes (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS series (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      universe_id TEXT REFERENCES universes(id) ON DELETE SET NULL,
      share_cast INTEGER NOT NULL DEFAULT 1,
      share_world INTEGER NOT NULL DEFAULT 1,
      share_timeline INTEGER NOT NULL DEFAULT 1,
      position INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS series_story (
      series_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, title TEXT NOT NULL, synopsis TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS series_timeline (series_id TEXT PRIMARY KEY, events TEXT NOT NULL);
  `);
  for (const table of OWNED_TABLES) {
    addColumn(db, table, 'series_id', `TEXT NOT NULL DEFAULT '${MAIN_SERIES_ID}'`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${table}_series ON ${table}(series_id)`);
  }

  // Everything made before series existed becomes the first series.
  if (!db.prepare('SELECT 1 FROM series LIMIT 1').get()) {
    const old = db.prepare('SELECT revision, title, synopsis FROM project_story WHERE id = 1').get() as
      | { revision: number; title: string; synopsis: string }
      | undefined;
    const timeline = db.prepare('SELECT events FROM story_timeline WHERE id = 1').get() as { events: string } | undefined;
    db.prepare('INSERT INTO series (id, name, position, created_at) VALUES (?, ?, 0, ?)').run(
      MAIN_SERIES_ID,
      old?.title.trim() || 'First series',
      Date.now()
    );
    db.prepare('INSERT OR IGNORE INTO series_story VALUES (?, ?, ?, ?)').run(
      MAIN_SERIES_ID,
      old?.revision ?? 0,
      old?.title ?? '',
      old?.synopsis ?? ''
    );
    db.prepare('INSERT OR IGNORE INTO series_timeline VALUES (?, ?)').run(MAIN_SERIES_ID, timeline?.events ?? '[]');
  }
}

/** The studio's database in this process, for working out a default shot while a request is parsed. */
let processDb: DatabaseSync | null = null;
export function useSeriesDb(db: DatabaseSync) {
  processDb = db;
}

const FIRST_SHOT_ID = 'samurai-duel-60s';

/** The shot a call means when it names none: the one in the series it is working in. */
export function defaultShotId(): string {
  if (!processDb) return FIRST_SHOT_ID;
  if (processShot) {
    const pinned = processDb.prepare('SELECT id FROM shots WHERE id = ? AND series_id = ?').get(processShot, currentSeriesId(processDb));
    if (pinned) return processShot;
  }
  const row = processDb
    .prepare('SELECT id FROM shots WHERE series_id = ? ORDER BY rowid LIMIT 1')
    .get(currentSeriesId(processDb)) as { id: string } | undefined;
  return row?.id ?? FIRST_SHOT_ID;
}

const exists = (db: DatabaseSync, id: string) => Boolean(db.prepare('SELECT 1 FROM series WHERE id = ?').get(id));

/** The series the studio was last switched to; an agent that names no series works here. */
export function getActiveSeriesId(db: DatabaseSync): string {
  const row = db.prepare("SELECT value FROM studio_state WHERE key = 'active_series'").get() as { value: string } | undefined;
  return row && exists(db, row.value) ? row.value : MAIN_SERIES_ID;
}

export function getActiveSeries(db: DatabaseSync): { seriesId: string; changedBy: string } {
  const by = db.prepare("SELECT value FROM studio_state WHERE key = 'active_series_by'").get() as { value: string } | undefined;
  return { seriesId: getActiveSeriesId(db), changedBy: by?.value ?? 'ui' };
}

export function setActiveSeries(db: DatabaseSync, seriesId: string, changedBy: 'ui' | 'mcp') {
  if (!exists(db, seriesId)) {
    log.warn('active.switch.unknown', { seriesId, changedBy });
    throw new SeriesError('NOT_FOUND', 'That series no longer exists.');
  }
  const put = db.prepare('INSERT INTO studio_state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  put.run('active_series', seriesId);
  put.run('active_series_by', changedBy);
  log.info('active.switched', { seriesId, changedBy });
}

/** The series a call is for: the one named, else the one the request came from, else the active one. */
export function currentSeriesId(db: DatabaseSync, seriesId?: string): string {
  const wanted = seriesId ?? requested.getStore() ?? processSeries ?? undefined;
  if (wanted && exists(db, wanted)) return wanted;
  if (wanted) {
    const fallback = getActiveSeriesId(db);
    log.warn('series.unknown', { requested: wanted, fallback, source: seriesId ? 'call' : requested.getStore() ? 'studio' : 'process' });
    return fallback;
  }
  return getActiveSeriesId(db);
}

/** The series ids that share `kind` with `seriesId` (itself first). */
function sharing(db: DatabaseSync, seriesId: string, kind: ShareKind): string[] {
  const column = SHARE_COLUMN[kind];
  const own = db.prepare(`SELECT universe_id AS universeId, ${column} AS shared FROM series WHERE id = ?`).get(seriesId) as
    | { universeId: string | null; shared: number }
    | undefined;
  if (!own?.universeId || !own.shared) return [seriesId];
  const others = db
    .prepare(`SELECT id FROM series WHERE universe_id = ? AND ${column} = 1 AND id <> ? ORDER BY position`)
    .all(own.universeId, seriesId) as Array<{ id: string }>;
  return [seriesId, ...others.map((o) => o.id)];
}

export function scopeOf(db: DatabaseSync, seriesId?: string): Scope {
  const id = currentSeriesId(db, seriesId);
  return { seriesId: id, cast: sharing(db, id, 'cast'), world: sharing(db, id, 'world'), timeline: sharing(db, id, 'timeline') };
}

/** `IN (?, ?, …)` for a list of series ids. */
export const inList = (ids: string[]) => `IN (${ids.map(() => '?').join(', ')})`;

export function seriesOfShot(db: DatabaseSync, shotId: string): string | null {
  const row = db.prepare('SELECT series_id AS seriesId FROM shots WHERE id = ?').get(shotId) as { seriesId: string } | undefined;
  return row?.seriesId ?? null;
}

export function listSeries(db: DatabaseSync): SeriesRecord[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.name, s.universe_id AS universeId, u.name AS universeName,
              s.share_cast AS shareCast, s.share_world AS shareWorld, s.share_timeline AS shareTimeline,
              (SELECT id FROM shots WHERE series_id = s.id ORDER BY rowid LIMIT 1) AS shotId,
              (SELECT COUNT(*) FROM character_roster WHERE series_id = s.id) AS characters,
              (SELECT COUNT(*) FROM bible_entries WHERE series_id = s.id) AS bibleEntries
       FROM series s LEFT JOIN universes u ON u.id = s.universe_id
       ORDER BY s.position, s.created_at`
    )
    .all() as Array<Record<string, unknown>>;
  const names = new Map(rows.map((r) => [String(r.id), String(r.name)]));
  const withNames = (id: string, kind: ShareKind) =>
    sharing(db, id, kind)
      .slice(1)
      .map((other) => names.get(other) ?? other);
  return rows.map((r) => {
    const id = String(r.id);
    return {
      id,
      name: String(r.name),
      universeId: r.universeId ? String(r.universeId) : null,
      universeName: r.universeName ? String(r.universeName) : null,
      share: { cast: Boolean(r.shareCast), world: Boolean(r.shareWorld), timeline: Boolean(r.shareTimeline) },
      sharedWith: { cast: withNames(id, 'cast'), world: withNames(id, 'world'), timeline: withNames(id, 'timeline') },
      shotId: r.shotId ? String(r.shotId) : null,
      counts: { characters: Number(r.characters), bibleEntries: Number(r.bibleEntries) },
    };
  });
}

export function listUniverses(db: DatabaseSync): Array<{ id: string; name: string; series: string[] }> {
  const rows = db.prepare('SELECT id, name FROM universes ORDER BY name COLLATE NOCASE').all() as Array<{ id: string; name: string }>;
  const members = db.prepare('SELECT name FROM series WHERE universe_id = ? ORDER BY position');
  return rows.map((u) => ({ ...u, series: (members.all(u.id) as Array<{ name: string }>).map((m) => m.name) }));
}

function cleanName(name: string, what: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) throw new SeriesError('BAD_REQUEST', `Give the ${what} a name.`);
  if (clean.length > 80) throw new SeriesError('BAD_REQUEST', `Keep the ${what} name under 80 characters.`);
  return clean;
}

/**
 * Once: Kuro, Shiro and their duel leave the first series for a demo series of their own, which
 * comes first in the list and is where a new window opens. Runs after the shot is seeded.
 */
export function splitDemoSeries(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM studio_state WHERE key = 'demo_split'").get()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!exists(db, DEMO_SERIES_ID)) {
      db.prepare('INSERT INTO series (id, name, position, created_at) VALUES (?, ?, ?, ?)').run(
        DEMO_SERIES_ID,
        'Samurai duel demo',
        -1,
        Date.now()
      );
      db.prepare("INSERT OR IGNORE INTO series_story VALUES (?, 0, 'Samurai duel demo', '')").run(DEMO_SERIES_ID);
      db.prepare("INSERT OR IGNORE INTO series_timeline VALUES (?, '[]')").run(DEMO_SERIES_ID);
    }
    db.prepare('UPDATE shots SET series_id = ? WHERE id = ?').run(DEMO_SERIES_ID, DEMO_SHOT_ID);
    db.prepare(`UPDATE character_roster SET series_id = ? WHERE id ${inList(DEMO_CAST)}`).run(DEMO_SERIES_ID, ...DEMO_CAST);
    const put = db.prepare('INSERT INTO studio_state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    put.run('active_series', DEMO_SERIES_ID);
    put.run('active_series_by', 'ui');
    put.run('demo_split', String(Date.now()));
    db.exec('COMMIT');
    log.info('demo.split', { seriesId: DEMO_SERIES_ID, shotId: DEMO_SHOT_ID, characters: DEMO_CAST.length });
  } catch (error) {
    db.exec('ROLLBACK');
    log.error('demo.split.failed', error);
    throw error;
  }
}

/** Series that have no shot yet (the first series, after the duel moved out). */
export function seriesWithoutShot(db: DatabaseSync): Array<{ id: string; name: string }> {
  return db.prepare('SELECT id, name FROM series WHERE id NOT IN (SELECT series_id FROM shots)').all() as Array<{ id: string; name: string }>;
}

/** Makes the series row and its empty story; the caller adds its shot and starter world entries. */
export function insertSeries(db: DatabaseSync, name: string): string {
  const clean = cleanName(name, 'series');
  if (db.prepare('SELECT 1 FROM series WHERE name = ? COLLATE NOCASE').get(clean)) {
    log.warn('series.create.refused', { name: clean, reason: 'duplicate name' });
    throw new SeriesError('BAD_REQUEST', `There is already a series called “${clean}”.`);
  }
  const id = randomUUID();
  const next = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM series').get() as { n: number }).n;
  db.prepare('INSERT INTO series (id, name, position, created_at) VALUES (?, ?, ?, ?)').run(id, clean, next, Date.now());
  db.prepare('INSERT INTO series_story VALUES (?, 0, ?, ?)').run(id, clean, '');
  db.prepare("INSERT INTO series_timeline VALUES (?, '[]')").run(id);
  log.info('series.created', { seriesId: id, name: clean, position: next });
  return id;
}

export function renameSeries(db: DatabaseSync, seriesId: string, name: string) {
  const clean = cleanName(name, 'series');
  if (db.prepare('SELECT 1 FROM series WHERE name = ? COLLATE NOCASE AND id <> ?').get(clean, seriesId)) {
    log.warn('series.rename.refused', { seriesId, name: clean, reason: 'duplicate name' });
    throw new SeriesError('BAD_REQUEST', `There is already a series called “${clean}”.`);
  }
  if (!db.prepare('UPDATE series SET name = ? WHERE id = ?').run(clean, seriesId).changes) {
    log.warn('series.rename.unknown', { seriesId });
    throw new SeriesError('NOT_FOUND', 'That series no longer exists.');
  }
  log.info('series.renamed', { seriesId, name: clean });
}

/**
 * Puts a series in a shared universe (an existing one, or a new one by name), or takes it out
 * with `null`. Joining turns all three switches on: joining is the decision to share.
 */
export function setSeriesUniverse(db: DatabaseSync, seriesId: string, universe: { id: string } | { name: string } | null) {
  if (!exists(db, seriesId)) {
    log.warn('universe.change.unknown', { seriesId });
    throw new SeriesError('NOT_FOUND', 'That series no longer exists.');
  }
  let universeId: string | null = null;
  if (universe && 'id' in universe) {
    if (!db.prepare('SELECT 1 FROM universes WHERE id = ?').get(universe.id))
      throw new SeriesError('NOT_FOUND', 'That shared universe no longer exists.');
    universeId = universe.id;
  } else if (universe) {
    const clean = cleanName(universe.name, 'shared universe');
    const same = db.prepare('SELECT id FROM universes WHERE name = ? COLLATE NOCASE').get(clean) as { id: string } | undefined;
    universeId = same?.id ?? randomUUID();
    if (!same) {
      db.prepare('INSERT INTO universes VALUES (?, ?)').run(universeId, clean);
      log.info('universe.created', { universeId, name: clean });
    }
  }
  const before = db.prepare('SELECT universe_id AS universeId FROM series WHERE id = ?').get(seriesId) as { universeId: string | null };
  if (before.universeId !== universeId) {
    db.prepare('UPDATE series SET universe_id = ?, share_cast = 1, share_world = 1, share_timeline = 1 WHERE id = ?').run(universeId, seriesId);
    log.info('series.universe.changed', { seriesId, from: before.universeId, universeId, joined: universeId !== null });
  }
  // A universe nobody is in is just a leftover name
  db.exec('DELETE FROM universes WHERE id NOT IN (SELECT universe_id FROM series WHERE universe_id IS NOT NULL)');
}

export function setSeriesSharing(db: DatabaseSync, seriesId: string, share: Partial<Record<ShareKind, boolean>>) {
  if (!exists(db, seriesId)) {
    log.warn('sharing.change.unknown', { seriesId });
    throw new SeriesError('NOT_FOUND', 'That series no longer exists.');
  }
  const changed: Partial<Record<ShareKind, boolean>> = {};
  for (const kind of Object.keys(SHARE_COLUMN) as ShareKind[]) {
    if (share[kind] === undefined) continue;
    db.prepare(`UPDATE series SET ${SHARE_COLUMN[kind]} = ? WHERE id = ?`).run(share[kind] ? 1 : 0, seriesId);
    changed[kind] = share[kind];
  }
  log.info('series.sharing.changed', { seriesId, ...changed });
}
