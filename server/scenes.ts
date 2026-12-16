import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { AnimeFluxDB } from './db';
import { createLogger } from './logger';
import { currentSeriesId, DEMO_SERIES_ID, inList, scopeOf } from './series';
import { deleteAudioTrack, generateVoiceLine, updateAudioTrack, voiceJobLabel, voiceServiceFor } from './audioEngine';
import { startJob, updateJob } from './jobs';
import { probeAudioSeconds } from './audioAnalysis';
import { createBlankShot } from '../src/core/blankShot';
import type {
  BoardEpisode,
  EpisodeBoard,
  Scene,
  SceneDetail,
  SceneShot,
  SceneStatus,
  SceneSummary,
  ScriptLine,
  ScriptLineKind,
  ShotPlace,
  StageProgress,
  StageState,
} from '../src/core/scenes';

/**
 * Scenes and the script, stored per series (see src/core/scenes.ts for the shapes).
 *
 * Tables (normalized, no JSON):
 *   scenes        (id, series_id, episode_id NULL, position, title, summary, location, created_at, updated_at)
 *   script_lines  (id, scene_id, position, kind, character_id NULL, text, direction, shot_id NULL, updated_at)
 *   shots         + scene_id NULL, scene_position          (a shot belongs to at most one scene)
 *   audio_tracks  + script_line_id NULL                    (the voiced take of a dialogue line)
 *   script_lines  + voiced_text NULL                       (the words the take was made from; a line is
 *                                                           out of date when its text no longer matches)
 *
 * Every function works inside the series the call is in (currentSeriesId) and refuses ids from
 * another series with SceneError('NOT_FOUND'). Bad input is SceneError('BAD_REQUEST'), with a
 * message the studio can show as it is.
 */

export const log = createLogger('scenes');

export class SceneError extends Error {
  constructor(readonly code: 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT', message: string) {
    super(message);
  }
}

type Row = Record<string, unknown>;

const LINE_KINDS: ScriptLineKind[] = ['action', 'dialogue', 'sound'];
/** Seconds of quiet between one spoken line and the next. */
const DEFAULT_GAP = 0.35;
/** Where the first spoken line of a shot starts. */
const FIRST_LINE_AT = 0.5;

const newId = (prefix: string) => `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

function addColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const has = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
  if (!has) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    log.info('db.migrated', { table, column });
  }
}

/** Runs the writes as one unit: all of them happen or none do. */
function atomically<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// ---------------------------------------------------------------- version

const versionKey = (seriesId: string) => `scenes_version:${seriesId}`;

function bump(db: DatabaseSync, seriesId: string) {
  db.prepare(
    `INSERT INTO studio_state (key, value) VALUES (?, '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`
  ).run(versionKey(seriesId));
}

const hash32 = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

/**
 * A counter bumped by every write in this module, joined with a fingerprint of the things the
 * stages are worked out from (shots, keyframes, sounds, renders, the saved cut, the episode list).
 * Work done elsewhere, such as an agent posing a shot, then moves the number too.
 */
export function scenesVersion(db: DatabaseSync): number {
  const seriesId = currentSeriesId(db);
  const row = db.prepare('SELECT value FROM studio_state WHERE key = ?').get(versionKey(seriesId)) as { value: string } | undefined;
  const counter = Number(row?.value ?? 0) || 0;
  const one = (sql: string) => {
    try {
      const r = db.prepare(sql).get(seriesId) as Row | undefined;
      return r ? Object.values(r).join(':') : '';
    } catch {
      // A table that does not exist yet (the saved cut) simply adds nothing
      return '';
    }
  };
  const fingerprint = [
    one('SELECT COUNT(*), COALESCE(MAX(updated_at), 0), COALESCE(SUM(updated_at), 0) FROM shots WHERE series_id = ?'),
    one('SELECT COUNT(*) FROM keyframes WHERE shot_id IN (SELECT id FROM shots WHERE series_id = ?)'),
    one(
      `SELECT COUNT(*), COALESCE(SUM(CAST(ROUND((start_time + duration_sec) * 1000) AS INTEGER)), 0)
       FROM audio_tracks WHERE shot_id IN (SELECT id FROM shots WHERE series_id = ?)`
    ),
    one(
      `SELECT COUNT(*), COUNT(output_path), COALESCE(MAX(created_at), 0)
       FROM video_renders WHERE shot_id IN (SELECT id FROM shots WHERE series_id = ?)`
    ),
    one('SELECT revision FROM video_sequences WHERE series_id = ?'),
    one('SELECT COUNT(*), COALESCE(SUM(revision), 0), MAX(updated_at) FROM episode_cuts WHERE series_id = ?'),
    one("SELECT group_concat(id || position || title, '|') FROM (SELECT id, position, title FROM story_episodes WHERE series_id = ? ORDER BY position)"),
  ].join(';');
  return counter * 2 ** 32 + hash32(fingerprint);
}

// ---------------------------------------------------------------- tables and seeding

/** Creates the tables and columns, and gives every series with shots but no scenes a first scene holding them. */
export function initScenes(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scenes (
      id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      episode_id TEXT,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scenes_series ON scenes(series_id, episode_id, position);
    CREATE TABLE IF NOT EXISTS script_lines (
      id TEXT PRIMARY KEY,
      scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      kind TEXT NOT NULL,
      character_id TEXT,
      text TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT '',
      shot_id TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS script_lines_scene ON script_lines(scene_id, position);
  `);
  addColumn(db, 'script_lines', 'voiced_text', 'TEXT');
  addColumn(db, 'shots', 'scene_id', 'TEXT');
  addColumn(db, 'shots', 'scene_position', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'audio_tracks', 'script_line_id', 'TEXT');
  addColumn(db, 'audio_tracks', 'is_alternate', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE INDEX IF NOT EXISTS shots_scene ON shots(scene_id, scene_position);
    CREATE INDEX IF NOT EXISTS audio_tracks_line ON audio_tracks(script_line_id);
  `);
  seedScenes(db);
}

/** Once per series: its shots become one scene, and the dialogue already placed in them becomes script lines. */
function seedScenes(db: DatabaseSync) {
  const series = db.prepare('SELECT id FROM series ORDER BY position, created_at').all() as Array<{ id: string }>;
  const marked = db.prepare('SELECT 1 FROM studio_state WHERE key = ?');
  const mark = db.prepare("INSERT OR IGNORE INTO studio_state (key, value) VALUES (?, '1')");
  for (const { id: seriesId } of series) {
    const flag = `scenes_seeded:${seriesId}`;
    if (marked.get(flag)) continue;
    if (db.prepare('SELECT 1 FROM scenes WHERE series_id = ?').get(seriesId)) {
      mark.run(flag);
      continue;
    }
    const shots = db.prepare('SELECT id FROM shots WHERE series_id = ? ORDER BY rowid').all(seriesId) as Array<{ id: string }>;
    if (!shots.length) continue;
    const first = db.prepare('SELECT id FROM story_episodes WHERE series_id = ? ORDER BY position LIMIT 1').get(seriesId) as { id: string } | undefined;
    const sceneId = newId('scene');
    const now = Date.now();
    let lineCount = 0;
    atomically(db, () => {
      db.prepare(
        'INSERT INTO scenes (id, series_id, episode_id, position, title, summary, location, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)'
      ).run(sceneId, seriesId, first?.id ?? null, seriesId === DEMO_SERIES_ID ? 'The duel' : 'Scene 1', '', '', now, now);
      const setShot = db.prepare('UPDATE shots SET scene_id = ?, scene_position = ? WHERE id = ?');
      shots.forEach((shot, i) => setShot.run(sceneId, i, shot.id));
      const spoken = db
        .prepare(
          `SELECT t.id, t.character_id, t.text_or_prompt, t.shot_id FROM audio_tracks t
           JOIN shots s ON s.id = t.shot_id
           WHERE t.kind = 'dialogue' AND s.scene_id = ? AND t.script_line_id IS NULL
           ORDER BY s.scene_position, t.start_time, t.created_at`
        )
        .all(sceneId) as Array<{ id: string; character_id: string | null; text_or_prompt: string; shot_id: string }>;
      const insertLine = db.prepare(
        `INSERT INTO script_lines (id, scene_id, position, kind, character_id, text, direction, shot_id, voiced_text, updated_at)
         VALUES (?, ?, ?, 'dialogue', ?, ?, '', ?, ?, ?)`
      );
      const link = db.prepare('UPDATE audio_tracks SET script_line_id = ? WHERE id = ?');
      spoken.forEach((track, i) => {
        const lineId = newId('line');
        insertLine.run(lineId, sceneId, i, track.character_id, track.text_or_prompt, track.shot_id, track.text_or_prompt, now);
        link.run(lineId, track.id);
      });
      lineCount = spoken.length;
      mark.run(flag);
      bump(db, seriesId);
    });
    log.info('scenes.seeded', { seriesId, sceneId, shots: shots.length, lines: lineCount, episodeId: first?.id ?? null });
  }
}

// ---------------------------------------------------------------- lookups

interface SceneRow {
  id: string;
  seriesId: string;
  episodeId: string | null;
  position: number;
  title: string;
  summary: string;
  location: string;
  updatedAt: number;
}

const toSceneRow = (r: Row): SceneRow => ({
  id: String(r.id),
  seriesId: String(r.series_id),
  episodeId: r.episode_id ? String(r.episode_id) : null,
  position: Number(r.position),
  title: String(r.title),
  summary: String(r.summary),
  location: String(r.location),
  updatedAt: Number(r.updated_at),
});

const toScene = (r: SceneRow): Scene => ({ ...r });

/** The scene, if it is in the series the call is for. */
function sceneRow(db: DatabaseSync, sceneId: string): SceneRow {
  const r = db.prepare('SELECT * FROM scenes WHERE id = ?').get(sceneId) as Row | undefined;
  if (!r || String(r.series_id) !== currentSeriesId(db)) {
    log.warn('scene.refused', { sceneId, reason: r ? 'other series' : 'unknown scene' });
    throw new SceneError('NOT_FOUND', 'That scene is not in this series.');
  }
  return toSceneRow(r);
}

function lineSceneId(db: DatabaseSync, lineId: string): string {
  const r = db
    .prepare('SELECT l.scene_id, s.series_id FROM script_lines l JOIN scenes s ON s.id = l.scene_id WHERE l.id = ?')
    .get(lineId) as { scene_id: string; series_id: string } | undefined;
  if (!r || r.series_id !== currentSeriesId(db)) {
    log.warn('line.refused', { lineId, reason: r ? 'other series' : 'unknown line' });
    throw new SceneError('NOT_FOUND', 'That script line is not in this series.');
  }
  return r.scene_id;
}

function checkEpisode(db: DatabaseSync, episodeId: string): void {
  if (!db.prepare('SELECT 1 FROM story_episodes WHERE id = ? AND series_id = ?').get(episodeId, currentSeriesId(db))) {
    log.warn('episode.refused', { episodeId });
    throw new SceneError('NOT_FOUND', 'That episode is not in this series.');
  }
}

function checkSpeaker(db: DatabaseSync, characterId: string): void {
  const cast = scopeOf(db).cast;
  if (!db.prepare(`SELECT 1 FROM character_roster WHERE id = ? AND series_id ${inList(cast)}`).get(characterId, ...cast)) {
    log.warn('speaker.refused', { characterId });
    throw new SceneError('NOT_FOUND', 'That character is not in this series’ cast.');
  }
}

function clean(value: string | undefined, what: string, max: number, required: boolean): string {
  const text = (value ?? '').trim();
  if (required && !text) throw new SceneError('BAD_REQUEST', `Give the ${what} some words.`);
  if (text.length > max) throw new SceneError('BAD_REQUEST', `Keep the ${what} under ${max} characters.`);
  return text;
}

function checkPosition(position: number | undefined) {
  if (position !== undefined && (!Number.isInteger(position) || position < 0))
    throw new SceneError('BAD_REQUEST', 'A position is a whole number from 0.');
}

/** `ids` with `id` placed at `position` (default the end), the others keeping their order. */
function insertAt(ids: string[], id: string, position?: number): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(position === undefined ? rest.length : Math.max(0, Math.min(position, rest.length)), 0, id);
  return rest;
}

function setOrder(db: DatabaseSync, table: 'scenes' | 'script_lines' | 'shots', column: 'position' | 'scene_position', ids: string[]) {
  const put = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
  ids.forEach((id, i) => put.run(i, id));
}

/** The scenes in one episode (or in none, with null), in order. Scenes whose episode was deleted count as in none. */
function sceneIdsIn(db: DatabaseSync, seriesId: string, episodeId: string | null): string[] {
  const rows = (
    episodeId
      ? db.prepare('SELECT id FROM scenes WHERE series_id = ? AND episode_id = ? ORDER BY position, rowid').all(seriesId, episodeId)
      : db
          .prepare(
            `SELECT id FROM scenes WHERE series_id = ?
             AND (episode_id IS NULL OR episode_id NOT IN (SELECT id FROM story_episodes WHERE series_id = ?))
             ORDER BY position, rowid`
          )
          .all(seriesId, seriesId)
  ) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** The episode a scene is really in: null when it has none, or its episode is gone. */
function liveEpisode(db: DatabaseSync, scene: SceneRow): string | null {
  if (!scene.episodeId) return null;
  return db.prepare('SELECT 1 FROM story_episodes WHERE id = ? AND series_id = ?').get(scene.episodeId, scene.seriesId) ? scene.episodeId : null;
}

const shotIdsOf = (db: DatabaseSync, sceneId: string) =>
  (db.prepare('SELECT id FROM shots WHERE scene_id = ? ORDER BY scene_position, rowid').all(sceneId) as Array<{ id: string }>).map((r) => r.id);

const lineIdsOf = (db: DatabaseSync, sceneId: string) =>
  (db.prepare('SELECT id FROM script_lines WHERE scene_id = ? ORDER BY position, rowid').all(sceneId) as Array<{ id: string }>).map((r) => r.id);

const touch = (db: DatabaseSync, sceneId: string) => db.prepare('UPDATE scenes SET updated_at = ? WHERE id = ?').run(Date.now(), sceneId);

function sceneShots(db: DatabaseSync, sceneId: string): SceneShot[] {
  const rows = db
    .prepare('SELECT id, title, duration FROM shots WHERE scene_id = ? ORDER BY scene_position, rowid')
    .all(sceneId) as Array<{ id: string; title: string; duration: number }>;
  return rows.map((r, position) => ({ id: String(r.id), title: String(r.title), duration: Number(r.duration), position }));
}

// ---------------------------------------------------------------- script lines

export function readSceneLines(db: DatabaseSync, sceneId: string): ScriptLine[] {
  const rows = db
    .prepare(
      `SELECT l.*,
              (SELECT t.id FROM audio_tracks t WHERE t.script_line_id = l.id AND t.is_alternate=0 ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1) AS track_id,
              (SELECT t.character_id FROM audio_tracks t WHERE t.script_line_id = l.id AND t.is_alternate=0 ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1) AS track_character
       FROM script_lines l WHERE l.scene_id = ? ORDER BY l.position, l.rowid`
    )
    .all(sceneId) as Row[];
  return rows.map((r, position) => {
    const kind = String(r.kind) as ScriptLineKind;
    const characterId = r.character_id ? String(r.character_id) : null;
    const trackId = r.track_id ? String(r.track_id) : null;
    // A take is out of date when the words changed since, or someone else now speaks the line
    const changedWords = String(r.voiced_text ?? '').trim() !== String(r.text).trim();
    const changedSpeaker = Boolean(r.track_character && characterId && String(r.track_character) !== characterId);
    return {
      id: String(r.id),
      sceneId: String(r.scene_id),
      position,
      kind,
      characterId,
      text: String(r.text),
      direction: String(r.direction),
      shotId: r.shot_id ? String(r.shot_id) : null,
      audioTrackId: trackId,
      voiceStale: kind === 'dialogue' && trackId !== null && (changedWords || changedSpeaker),
      updatedAt: Number(r.updated_at),
    };
  });
}

function readLine(db: DatabaseSync, lineId: string): ScriptLine {
  const found = readSceneLines(db, lineSceneId(db, lineId)).find((l) => l.id === lineId);
  if (!found) throw new SceneError('NOT_FOUND', 'That script line is not in this series.');
  return found;
}

/** Keep the performance with its script line, including takes recorded outside the studio. */
export function getRecordingLine(db: DatabaseSync, lineId: string) {
  const line = readLine(db, lineId);
  if (line.kind !== 'dialogue' || !line.characterId || !line.text.trim()) {
    throw new SceneError('BAD_REQUEST', 'Choose a dialogue line with words and a speaker.');
  }
  return line;
}

function selectRecording(db: DatabaseSync, line: ScriptLine, trackId: string, shotId: string, start: number, words: string) {
  db.prepare('UPDATE audio_tracks SET is_alternate=CASE WHEN id=? THEN 0 ELSE 1 END WHERE script_line_id=?').run(trackId,line.id);
  db.prepare('UPDATE audio_tracks SET shot_id=?,start_time=? WHERE id=?').run(shotId,start,trackId);
  db.prepare('UPDATE script_lines SET voiced_text=?,shot_id=?,updated_at=? WHERE id=?').run(words,shotId,Date.now(),line.id);
}

export function chooseLineRecording(db: AnimeFluxDB, lineId: string, trackId: string, expectedCurrent: string | null) {
  const raw=db.raw;
  return atomically(raw,()=>{
    const line=getRecordingLine(raw,lineId),take=db.getAudioTrack(trackId);
    if(!take || take.scriptLineId!==lineId || take.kind!=='dialogue')throw new SceneError('BAD_REQUEST','Choose a recording from this dialogue line.');
    if(line.audioTrackId===trackId)return line;
    if(line.audioTrackId!==expectedCurrent)throw new SceneError('CONFLICT','Another recording is now current. Refresh the takes and choose again.');
    const previous=line.audioTrackId ? db.getAudioTrack(line.audioTrackId) : null;
    const shotId=line.shotId ?? sceneShots(raw,line.sceneId)[0]?.id;
    if(!shotId)throw new SceneError('BAD_REQUEST','Add a shot to this scene before choosing a recording.');
    const start=previous?.shotId===shotId ? previous.startTime : nextDialogueStart(raw,shotId,null);
    selectRecording(raw,line,trackId,shotId,start,take.textOrPrompt);
    touch(raw,line.sceneId);
    bump(raw,currentSeriesId(raw));
    return readLine(raw,lineId);
  });
}

export function attachRecordedTake(db: AnimeFluxDB, line: ScriptLine, media: {
  id: string; label: string; filePath: string; audioUrl: string; durationSec: number;
  provider?: string; voiceId?: string;
}, selection: 'if_missing' | 'alternate' | 'current') {
  const raw = db.raw;
  return atomically(raw, () => {
    const latest = getRecordingLine(raw, line.id);
    if (latest.text.trim() !== line.text.trim() || latest.characterId !== line.characterId || latest.shotId !== line.shotId) {
      throw new SceneError('CONFLICT', 'The line changed during import. Review the script and try again.');
    }
    const shotId = latest.shotId ?? sceneShots(raw, latest.sceneId)[0]?.id;
    if (!shotId) throw new SceneError('BAD_REQUEST', 'Add a shot to this scene before recording dialogue.');
    const previous = latest.audioTrackId ? db.getAudioTrack(latest.audioTrackId) : null;
    const startTime = previous?.shotId === shotId ? previous.startTime : nextDialogueStart(raw, shotId, null);
    const current = selection === 'current' || (selection === 'if_missing' && !previous);
    db.saveAudioTrack({ ...media, shotId, kind: 'dialogue', provider: media.provider ?? 'recorded', voiceId: media.voiceId ?? null,
      characterId: latest.characterId, textOrPrompt: latest.text.trim(), scriptLineId: line.id,
      volume: 1, startTime, createdAt: Date.now() });
    if (current) {
      selectRecording(raw,latest,media.id,shotId,startTime,latest.text.trim());
    } else {
      raw.prepare('UPDATE audio_tracks SET is_alternate=1 WHERE id=?').run(media.id);
    }
    touch(raw, latest.sceneId);
    bump(raw, currentSeriesId(raw));
    return { trackId: media.id, lineId: line.id, shotId, current, durationSeconds: media.durationSec, path: media.audioUrl.slice(1) };
  });
}

export interface LineInput {
  kind: ScriptLineKind;
  text: string;
  characterId?: string | null;
  direction?: string;
  shotId?: string | null;
}

interface CheckedLine {
  kind: ScriptLineKind;
  text: string;
  characterId: string | null;
  direction: string;
  shotId: string | null;
}

/** Checks a whole line against the scene it will be in, returning what to store. */
function checkLine(db: DatabaseSync, sceneId: string, line: LineInput, label = 'This line'): CheckedLine {
  if (!LINE_KINDS.includes(line.kind)) throw new SceneError('BAD_REQUEST', `${label} must be an action, dialogue or sound line.`);
  const text = clean(line.text, 'line', 2000, true);
  const direction = clean(line.direction, 'direction', 500, false);
  let characterId: string | null = null;
  if (line.kind === 'dialogue') {
    if (!line.characterId) throw new SceneError('BAD_REQUEST', `${label} needs a speaker.`);
    checkSpeaker(db, line.characterId);
    characterId = line.characterId;
  }
  let shotId: string | null = null;
  if (line.shotId) {
    if (!db.prepare('SELECT 1 FROM shots WHERE id = ? AND scene_id = ?').get(line.shotId, sceneId))
      throw new SceneError('BAD_REQUEST', `${label} names a shot that is not in this scene.`);
    shotId = line.shotId;
  }
  return { kind: line.kind, text, characterId, direction, shotId };
}

/** A take stays in its shot when its line stops being dialogue; it just no longer belongs to a line. */
const unlinkTakes = (db: DatabaseSync, lineId: string) => db.prepare('UPDATE audio_tracks SET script_line_id = NULL WHERE script_line_id = ?').run(lineId);

/** Adds a line at `position` (default: the end). */
export function addLine(db: DatabaseSync, sceneId: string, line: LineInput & { position?: number }): ScriptLine {
  const scene = sceneRow(db, sceneId);
  checkPosition(line.position);
  const checked = checkLine(db, sceneId, line);
  const lineId = newId('line');
  atomically(db, () => {
    db.prepare(
      'INSERT INTO script_lines (id, scene_id, position, kind, character_id, text, direction, shot_id, voiced_text, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?, NULL, ?)'
    ).run(lineId, sceneId, checked.kind, checked.characterId, checked.text, checked.direction, checked.shotId, Date.now());
    setOrder(db, 'script_lines', 'position', insertAt(lineIdsOf(db, sceneId), lineId, line.position));
    touch(db, sceneId);
    bump(db, scene.seriesId);
  });
  log.info('line.added', { sceneId, lineId, kind: checked.kind, characterId: checked.characterId, chars: checked.text.length });
  return readLine(db, lineId);
}

/** Where a take goes in a shot: after the last spoken line already there, or at the start. */
function nextDialogueStart(db: DatabaseSync, shotId: string, exceptTrackId: string | null): number {
  const r = db
    .prepare("SELECT MAX(start_time + duration_sec) AS end FROM audio_tracks WHERE shot_id = ? AND is_alternate=0 AND kind = 'dialogue' AND id <> ?")
    .get(shotId, exceptTrackId ?? '') as { end: number | null };
  return r.end === null ? FIRST_LINE_AT : round3(r.end + DEFAULT_GAP);
}

/** Changes a line. Changing the words of a voiced dialogue line keeps the take but marks it out of date (see SceneDetail status). */
export function updateLine(db: DatabaseSync, lineId: string, patch: Partial<LineInput>): ScriptLine {
  const sceneId = lineSceneId(db, lineId);
  const scene = sceneRow(db, sceneId);
  const before = readLine(db, lineId);
  const next = checkLine(db, sceneId, {
    kind: patch.kind ?? before.kind,
    text: patch.text ?? before.text,
    characterId: patch.characterId !== undefined ? patch.characterId : before.characterId,
    direction: patch.direction ?? before.direction,
    shotId: patch.shotId !== undefined ? patch.shotId : before.shotId,
  });
  atomically(db, () => {
    db.prepare('UPDATE script_lines SET kind = ?, character_id = ?, text = ?, direction = ?, shot_id = ?, updated_at = ? WHERE id = ?').run(
      next.kind,
      next.characterId,
      next.text,
      next.direction,
      next.shotId,
      Date.now(),
      lineId
    );
    if (next.kind !== 'dialogue') {
      unlinkTakes(db, lineId);
      db.prepare('UPDATE script_lines SET voiced_text = NULL WHERE id = ?').run(lineId);
    } else if (before.audioTrackId && next.shotId && next.shotId !== before.shotId) {
      // Moving a voiced line to another shot takes its voice with it, after what is already said there
      db.prepare('UPDATE audio_tracks SET shot_id = ?, start_time = ? WHERE id = ?').run(
        next.shotId,
        nextDialogueStart(db, next.shotId, before.audioTrackId),
        before.audioTrackId
      );
    }
    touch(db, sceneId);
    bump(db, scene.seriesId);
  });
  const changed = (['kind', 'text', 'characterId', 'direction', 'shotId'] as const).filter((k) => before[k] !== next[k]);
  log.info('line.updated', { sceneId, lineId, fields: changed });
  return readLine(db, lineId);
}

export function deleteLine(db: DatabaseSync, lineId: string): { lineId: string } {
  const sceneId = lineSceneId(db, lineId);
  const scene = sceneRow(db, sceneId);
  atomically(db, () => {
    unlinkTakes(db, lineId);
    db.prepare('DELETE FROM script_lines WHERE id = ?').run(lineId);
    setOrder(db, 'script_lines', 'position', lineIdsOf(db, sceneId));
    touch(db, sceneId);
    bump(db, scene.seriesId);
  });
  log.info('line.deleted', { sceneId, lineId });
  return { lineId };
}

export function moveLine(db: DatabaseSync, lineId: string, position: number): SceneDetail {
  checkPosition(position);
  const sceneId = lineSceneId(db, lineId);
  const scene = sceneRow(db, sceneId);
  atomically(db, () => {
    setOrder(db, 'script_lines', 'position', insertAt(lineIdsOf(db, sceneId), lineId, position));
    touch(db, sceneId);
    bump(db, scene.seriesId);
  });
  log.info('line.moved', { sceneId, lineId, position });
  return getScene(db, sceneId);
}

/** Replaces a scene's whole script. Lines that carry an existing `id` keep it (and their voiced take). */
export function replaceScript(db: DatabaseSync, sceneId: string, lines: Array<LineInput & { id?: string }>): SceneDetail {
  const scene = sceneRow(db, sceneId);
  if (lines.length > 500) throw new SceneError('BAD_REQUEST', 'A scene’s script can have up to 500 lines.');
  const existing = new Set(lineIdsOf(db, sceneId));
  const seen = new Set<string>();
  const checked = lines.map((line, i) => {
    const keep = line.id && existing.has(line.id) && !seen.has(line.id) ? line.id : null;
    if (keep) seen.add(keep);
    return { id: keep ?? newId('line'), isNew: !keep, ...checkLine(db, sceneId, line, `Line ${i + 1}`) };
  });
  const counts = { kept: 0, added: 0, removed: 0 };
  atomically(db, () => {
    const before = new Map(readSceneLines(db, sceneId).map((l) => [l.id, l]));
    const now = Date.now();
    for (const id of before.keys()) {
      if (seen.has(id)) continue;
      unlinkTakes(db, id);
      db.prepare('DELETE FROM script_lines WHERE id = ?').run(id);
      counts.removed++;
    }
    checked.forEach((line, position) => {
      if (line.isNew) {
        db.prepare(
          'INSERT INTO script_lines (id, scene_id, position, kind, character_id, text, direction, shot_id, voiced_text, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)'
        ).run(line.id, sceneId, position, line.kind, line.characterId, line.text, line.direction, line.shotId, now);
        counts.added++;
        return;
      }
      const old = before.get(line.id)!;
      const same =
        old.kind === line.kind && old.characterId === line.characterId && old.text === line.text && old.direction === line.direction && old.shotId === line.shotId;
      db.prepare('UPDATE script_lines SET position = ?, kind = ?, character_id = ?, text = ?, direction = ?, shot_id = ?, updated_at = ? WHERE id = ?').run(
        position,
        line.kind,
        line.characterId,
        line.text,
        line.direction,
        line.shotId,
        same ? old.updatedAt : now,
        line.id
      );
      if (line.kind !== 'dialogue') {
        unlinkTakes(db, line.id);
        db.prepare('UPDATE script_lines SET voiced_text = NULL WHERE id = ?').run(line.id);
      }
      counts.kept++;
    });
    touch(db, sceneId);
    bump(db, scene.seriesId);
  });
  log.info('script.replaced', { sceneId, lines: lines.length, ...counts });
  return getScene(db, sceneId);
}

// ---------------------------------------------------------------- status

const stateOf = (done: number, total: number, note: string): StageState => ({
  progress: (total === 0 ? 'none' : done >= total ? 'done' : done > 0 ? 'started' : 'none') as StageProgress,
  done,
  total,
  note,
});

interface SavedCutInfo {
  /** Gallery paths and `shot:<id>` entries for clips in any saved cut (excluding guide stand-ins). */
  cut: Set<string>;
  /** Gallery paths, shot ids and scene ids overlapped by unmuted non-dialogue (`sfx` or `music`) cues in a saved cut. */
  soundPaths: Set<string>;
  soundShots: Set<string>;
  soundScenes: Set<string>;
}

/**
 * Reads the saved cuts (`video_sequences` and `episode_cuts`) for the current series once to collect:
 * 1. Which renders and shots appear in the cut (`cut`: gallery paths plus `shot:<id>` for non-guide clips).
 * 2. Which clips, shots and scenes are overlapped on the timeline by unmuted `sfx` or `music` cues.
 */
function savedCutInfo(db: DatabaseSync): SavedCutInfo {
  const cut = new Set<string>();
  const soundPaths = new Set<string>();
  const soundShots = new Set<string>();
  const soundScenes = new Set<string>();
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const guides = db.prepare('SELECT guide_path FROM video_renders WHERE shot_id = ? AND guide_path IS NOT NULL');
  const seriesId = currentSeriesId(db);

  for (const table of ['video_sequences', 'episode_cuts']) {
    if (!exists.get(table)) continue;
    const rows = db
      .prepare(`SELECT data FROM ${table} WHERE series_id = ? AND json_valid(data)`)
      .all(seriesId) as Array<{ data: string }>;

    for (const row of rows) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(row.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      const clips = Array.isArray(parsed?.clips) ? (parsed.clips as Array<Record<string, unknown>>) : [];
      if (!clips.length) continue;

      const rawFps = parsed?.fps;
      const fps = typeof rawFps === 'number' && Number.isFinite(rawFps) && rawFps > 0 ? rawFps : 24;

      const rawCues = Array.isArray(parsed?.audioCues) ? (parsed.audioCues as Array<Record<string, unknown>>) : [];
      const soundCues: Array<{ start: number; end: number }> = [];
      for (const cue of rawCues) {
        if (!cue || typeof cue !== 'object') continue;
        if (cue.role !== 'sfx' && cue.role !== 'music') continue;
        if (cue.mute === true) continue;
        const at = Number(cue.at);
        const length = Number(cue.length);
        if (!Number.isFinite(at) || !Number.isFinite(length) || length <= 0) continue;
        soundCues.push({ start: at, end: at + length });
      }

      let frameCursor = 0;
      for (const clip of clips) {
        if (!clip || typeof clip !== 'object') continue;
        const start = typeof clip.start === 'number' && Number.isFinite(clip.start) ? clip.start : 0;
        const end = typeof clip.end === 'number' && Number.isFinite(clip.end) ? clip.end : start;
        const frames = Math.max(1, Math.round(Math.max(0, end - start) * fps));
        const spanStart = frameCursor / fps;
        const spanEnd = (frameCursor + frames) / fps;
        frameCursor += frames;

        const normalPath = typeof clip.path === 'string' && clip.path ? clip.path.replace(/\\/g, '/').replace(/^\/+/, '') : '';
        const shotId = typeof clip.shotId === 'string' && clip.shotId ? clip.shotId : null;
        const sceneId = typeof clip.sceneId === 'string' && clip.sceneId ? clip.sceneId : null;

        if (normalPath) {
          cut.add(normalPath);
          if (shotId && !/(^|\/)(flat|depth|mask|matte|guide)-[^/]*$/.test(normalPath)) {
            if (!guides.all(shotId).some((g) => inCut(new Set([normalPath]), String(g.guide_path)))) {
              cut.add(`shot:${shotId}`);
            }
          }
        }

        if (soundCues.length && soundCues.some((cue) => cue.start < spanEnd && cue.end > spanStart)) {
          if (normalPath) soundPaths.add(normalPath);
          if (shotId) soundShots.add(shotId);
          if (sceneId) soundScenes.add(sceneId);
        }
      }
    }
  }

  return { cut, soundPaths, soundShots, soundScenes };
}

/** A render's file (an absolute path on disk) is a clip when the cut names it by its gallery path. */
function inCut(cut: Set<string>, outputPath: string): boolean {
  const normal = outputPath.replace(/\\/g, '/');
  for (const clip of cut) if (normal === clip || normal.endsWith(`/${clip}`)) return true;
  return false;
}

function statusOf(db: DatabaseSync, sceneId: string, lines: ScriptLine[], shots: SceneShot[], cutInfo: SavedCutInfo): SceneStatus {
  const dialogue = lines.filter((l) => l.kind === 'dialogue');
  const voiced = dialogue.filter((l) => l.audioTrackId && !l.voiceStale).length;
  const stale = dialogue.filter((l) => l.voiceStale).length;

  const script: StageState = lines.length
    ? { progress: 'done', done: lines.length, total: lines.length, note: plural(lines.length, 'line') }
    : { progress: 'none', done: 0, total: 0, note: 'No script yet' };

  let voice: StageState;
  if (!lines.length) voice = { progress: 'none', done: 0, total: 0, note: 'No script yet' };
  else if (!dialogue.length) voice = { progress: 'not-needed', done: 0, total: 0, note: 'No dialogue' };
  else voice = stateOf(voiced, dialogue.length, `${voiced} of ${plural(dialogue.length, 'line')} voiced${stale ? `, ${stale} changed since` : ''}`);

  const perShot = (what: string, test: (shotId: string) => boolean): StageState => {
    if (!shots.length) return { progress: 'none', done: 0, total: 0, note: 'No shots yet' };
    const done = shots.filter((s) => test(s.id)).length;
    return stateOf(done, shots.length, `${done} of ${plural(shots.length, 'shot')} ${what}`);
  };
  const blocked = db.prepare('SELECT 1 FROM keyframes WHERE shot_id = ? GROUP BY actor_id HAVING COUNT(*) >= 2 LIMIT 1');
  const sounded = db.prepare("SELECT 1 FROM audio_tracks WHERE shot_id = ? AND kind IN ('sfx', 'music') LIMIT 1");
  const rendered = db.prepare('SELECT 1 FROM video_renders WHERE shot_id = ? AND output_path IS NOT NULL LIMIT 1');
  const renderPaths = db.prepare('SELECT output_path FROM video_renders WHERE shot_id = ? AND output_path IS NOT NULL');
  const takes = db.prepare("SELECT output_path FROM video_renders WHERE shot_id = ? AND status='completed' AND output_path IS NOT NULL");
  const sceneHasCutSound = cutInfo.soundScenes.has(sceneId);

  return {
    script,
    voice,
    blocking: perShot('blocked', (id) => Boolean(blocked.get(id))),
    sound: perShot('with sound', (id) => {
      if (Boolean(sounded.get(id))) return true;
      if (sceneHasCutSound || cutInfo.soundShots.has(id)) return true;
      if (cutInfo.soundPaths.size > 0) {
        const made = renderPaths.all(id);
        if (made.some((row) => inCut(cutInfo.soundPaths, String(row.output_path)))) return true;
      }
      return false;
    }),
    video: perShot('rendered', (id) => Boolean(rendered.get(id))),
    cut: perShot('in the cut', (id) => {
      const made = takes.all(id);
      return made.length > 0 && (cutInfo.cut.has(`shot:${id}`) || made.some((row) => inCut(cutInfo.cut, String(row.output_path))));
    }),
  };
}

function summarize(db: DatabaseSync, scene: SceneRow, cutInfo: SavedCutInfo): SceneDetail {
  const lines = readSceneLines(db, scene.id);
  const shots = sceneShots(db, scene.id);
  const speakers: string[] = [];
  for (const l of lines) if (l.kind === 'dialogue' && l.characterId && !speakers.includes(l.characterId)) speakers.push(l.characterId);
  return {
    ...toScene(scene),
    shots,
    lineCount: lines.length,
    dialogueCount: lines.filter((l) => l.kind === 'dialogue').length,
    speakerIds: speakers,
    status: statusOf(db, scene.id, lines, shots, cutInfo),
    lines,
  };
}

const withoutLines = ({ lines: _lines, ...summary }: SceneDetail): SceneSummary => summary;

// ---------------------------------------------------------------- scenes

/** Every episode of the current series with its scenes in order, scenes in no episode, and shots in no scene. */
export function getBoard(db: DatabaseSync): EpisodeBoard {
  const seriesId = currentSeriesId(db);
  const cutInfo = savedCutInfo(db);
  const episodes = db.prepare('SELECT id, title FROM story_episodes WHERE series_id = ? ORDER BY position').all(seriesId) as Array<{ id: string; title: string }>;
  const byId = new Map((db.prepare('SELECT * FROM scenes WHERE series_id = ?').all(seriesId) as Row[]).map((r) => [String(r.id), toSceneRow(r)]));
  const summaries = (ids: string[]) => ids.map((id) => withoutLines(summarize(db, byId.get(id)!, cutInfo)));
  const board: BoardEpisode[] = episodes.map((e, position) => ({
    id: e.id,
    title: e.title,
    position,
    scenes: summaries(sceneIdsIn(db, seriesId, e.id)),
  }));
  const loose = (
    db
      .prepare('SELECT id, title, duration FROM shots WHERE series_id = ? AND (scene_id IS NULL OR scene_id NOT IN (SELECT id FROM scenes)) ORDER BY rowid')
      .all(seriesId) as Array<{ id: string; title: string; duration: number }>
  ).map((r, position) => ({ id: String(r.id), title: String(r.title), duration: Number(r.duration), position }));
  return { seriesId, episodes: board, unplaced: summaries(sceneIdsIn(db, seriesId, null)), looseShots: loose, version: scenesVersion(db) };
}

export function getScene(db: DatabaseSync, sceneId: string): SceneDetail {
  return summarize(db, sceneRow(db, sceneId), savedCutInfo(db));
}

/** A new scene, with one blank shot ready for blocking. Placed last in its episode unless `position`. */
export function createScene(
  db: AnimeFluxDB,
  input: { episodeId?: string | null; title: string; summary?: string; location?: string; position?: number }
): SceneDetail {
  const raw = db.raw;
  const seriesId = currentSeriesId(raw);
  const title = clean(input.title, 'scene title', 200, true);
  const summary = clean(input.summary, 'summary', 4000, false);
  const location = clean(input.location, 'location', 200, false);
  checkPosition(input.position);
  const episodeId = input.episodeId ?? null;
  if (episodeId) checkEpisode(raw, episodeId);
  const sceneId = newId('scene');
  const now = Date.now();
  atomically(raw, () => {
    raw
      .prepare('INSERT INTO scenes (id, series_id, episode_id, position, title, summary, location, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)')
      .run(sceneId, seriesId, episodeId, title, summary, location, now, now);
    setOrder(raw, 'scenes', 'position', insertAt(sceneIdsIn(raw, seriesId, episodeId), sceneId, input.position));
    bump(raw, seriesId);
  });
  log.info('scene.created', { sceneId, seriesId, episodeId, position: input.position ?? null });
  addShotToScene(db, sceneId, {});
  return getScene(raw, sceneId);
}

export function updateScene(db: DatabaseSync, sceneId: string, patch: { title?: string; summary?: string; location?: string }): SceneDetail {
  const scene = sceneRow(db, sceneId);
  const title = patch.title === undefined ? scene.title : clean(patch.title, 'scene title', 200, true);
  const summary = patch.summary === undefined ? scene.summary : clean(patch.summary, 'summary', 4000, false);
  const location = patch.location === undefined ? scene.location : clean(patch.location, 'location', 200, false);
  const fields = (['title', 'summary', 'location'] as const).filter((k) => patch[k] !== undefined);
  if (fields.length) {
    atomically(db, () => {
      db.prepare('UPDATE scenes SET title = ?, summary = ?, location = ?, updated_at = ? WHERE id = ?').run(title, summary, location, Date.now(), sceneId);
      bump(db, scene.seriesId);
    });
    log.info('scene.updated', { sceneId, fields });
  }
  return getScene(db, sceneId);
}

/** Moves a scene to another place in its episode, or into another episode (null: out of every episode). */
export function moveScene(db: DatabaseSync, sceneId: string, to: { episodeId?: string | null; position: number }): EpisodeBoard {
  const scene = sceneRow(db, sceneId);
  checkPosition(to.position);
  const from = liveEpisode(db, scene);
  const target = to.episodeId === undefined ? from : to.episodeId;
  if (target) checkEpisode(db, target);
  atomically(db, () => {
    if (target !== scene.episodeId) {
      db.prepare('UPDATE scenes SET episode_id = ? WHERE id = ?').run(target, sceneId);
      if (target !== from) setOrder(db, 'scenes', 'position', sceneIdsIn(db, scene.seriesId, from));
    }
    setOrder(db, 'scenes', 'position', insertAt(sceneIdsIn(db, scene.seriesId, target), sceneId, to.position));
    touch(db, sceneId);
    bump(db, scene.seriesId);
  });
  log.info('scene.moved', { sceneId, fromEpisodeId: from, episodeId: target, position: to.position });
  return getBoard(db);
}

/**
 * Removes a scene and its script lines. Its shots are kept and become loose shots; voiced takes
 * stay in their shots. Nothing the person made is deleted with it.
 */
export function deleteScene(db: DatabaseSync, sceneId: string): { sceneId: string; looseShots: string[] } {
  const scene = sceneRow(db, sceneId);
  const shots = shotIdsOf(db, sceneId);
  atomically(db, () => {
    db.prepare('UPDATE shots SET scene_id = NULL, scene_position = 0 WHERE scene_id = ?').run(sceneId);
    db.prepare('UPDATE audio_tracks SET script_line_id = NULL WHERE script_line_id IN (SELECT id FROM script_lines WHERE scene_id = ?)').run(sceneId);
    db.prepare('DELETE FROM script_lines WHERE scene_id = ?').run(sceneId);
    db.prepare('DELETE FROM scenes WHERE id = ?').run(sceneId);
    setOrder(db, 'scenes', 'position', sceneIdsIn(db, scene.seriesId, liveEpisode(db, scene)));
    bump(db, scene.seriesId);
  });
  log.info('scene.deleted', { sceneId, seriesId: scene.seriesId, looseShots: shots.length });
  return { sceneId, looseShots: shots };
}

// ---------------------------------------------------------------- shots

/** A new blank shot at the end of the scene (or at `position`). */
export function addShotToScene(db: AnimeFluxDB, sceneId: string, input: { title?: string; duration?: number; position?: number }): SceneShot {
  const raw = db.raw;
  const scene = sceneRow(raw, sceneId);
  checkPosition(input.position);
  if (input.duration !== undefined && (!Number.isFinite(input.duration) || input.duration < 0.5 || input.duration > 600))
    throw new SceneError('BAD_REQUEST', 'A shot lasts between 0.5 and 600 seconds.');
  const existing = shotIdsOf(raw, sceneId);
  const title = clean(input.title, 'shot title', 200, false) || `${scene.title}, shot ${existing.length + 1}`;
  const shotId = newId('shot');
  const shot = createBlankShot(title);
  if (input.duration !== undefined) shot.duration = input.duration;
  // saveShot opens its own transaction and files a new shot under the series the call is in
  db.saveShot(shotId, shot);
  atomically(raw, () => {
    raw.prepare('UPDATE shots SET series_id = ?, scene_id = ? WHERE id = ?').run(scene.seriesId, sceneId, shotId);
    setOrder(raw, 'shots', 'scene_position', insertAt(shotIdsOf(raw, sceneId), shotId, input.position));
    touch(raw, sceneId);
    bump(raw, scene.seriesId);
  });
  log.info('shot.added', { sceneId, shotId, duration: shot.duration });
  const added = sceneShots(raw, sceneId).find((s) => s.id === shotId);
  if (!added) throw new SceneError('CONFLICT', 'The new shot could not be placed in the scene.');
  return added;
}

/** Puts an existing shot of the series into a scene (or out of every scene, with null). */
export function attachShot(db: DatabaseSync, shotId: string, sceneId: string | null, position?: number): SceneDetail | null {
  const seriesId = currentSeriesId(db);
  checkPosition(position);
  const shot = db.prepare('SELECT series_id, scene_id FROM shots WHERE id = ?').get(shotId) as { series_id: string; scene_id: string | null } | undefined;
  if (!shot || shot.series_id !== seriesId) {
    log.warn('shot.refused', { shotId, reason: shot ? 'other series' : 'unknown shot' });
    throw new SceneError('NOT_FOUND', 'That shot is not in this series.');
  }
  const target = sceneId ? sceneRow(db, sceneId) : null;
  const oldScene = shot.scene_id && db.prepare('SELECT 1 FROM scenes WHERE id = ?').get(shot.scene_id) ? shot.scene_id : null;
  atomically(db, () => {
    const leaving = oldScene !== null && oldScene !== target?.id;
    // Lines that played in this shot no longer have a shot
    if (leaving) db.prepare('UPDATE script_lines SET shot_id = NULL WHERE scene_id = ? AND shot_id = ?').run(oldScene, shotId);
    db.prepare('UPDATE shots SET scene_id = ?, scene_position = 0 WHERE id = ?').run(target?.id ?? null, shotId);
    if (leaving) {
      setOrder(db, 'shots', 'scene_position', shotIdsOf(db, oldScene));
      touch(db, oldScene);
    }
    if (target) {
      setOrder(db, 'shots', 'scene_position', insertAt(shotIdsOf(db, target.id), shotId, position));
      touch(db, target.id);
    }
    bump(db, seriesId);
  });
  log.info('shot.attached', { shotId, sceneId: target?.id ?? null, fromSceneId: oldScene, position: position ?? null });
  return target ? getScene(db, target.id) : null;
}

/** Sets a shot's length to end `padding` seconds after its last voiced line. Recorded in the shot's undo history. */
export function fitShotToDialogue(db: AnimeFluxDB, shotId: string, padding = 0.5): { shotId: string; duration: number; previous: number } {
  if (!Number.isFinite(padding) || padding < 0 || padding > 10) throw new SceneError('BAD_REQUEST', 'Padding is between 0 and 10 seconds.');
  const raw = db.raw;
  const seriesId = currentSeriesId(raw);
  const owner = raw.prepare('SELECT series_id FROM shots WHERE id = ?').get(shotId) as { series_id: string } | undefined;
  if (!owner || owner.series_id !== seriesId) throw new SceneError('NOT_FOUND', 'That shot is not in this series.');
  const spoken = raw.prepare("SELECT MAX(start_time + duration_sec) AS end FROM audio_tracks WHERE shot_id = ? AND is_alternate=0 AND kind = 'dialogue'").get(shotId) as { end: number | null };
  if (spoken.end === null) throw new SceneError('BAD_REQUEST', 'This shot has no voiced dialogue to fit to.');
  const shot = db.loadShot(shotId);
  if (!shot) throw new SceneError('NOT_FOUND', 'That shot is not in this series.');
  const previous = shot.duration;
  // Whole tenths, rounded up, so the last word is never clipped
  const duration = Math.max(0.5, Math.ceil((spoken.end + padding) * 10 - 1e-9) / 10);
  db.history.withContext({ label: 'Fit to dialogue', source: db.history.context.source }, () => db.saveShot(shotId, { ...shot, duration }));
  bump(raw, seriesId);
  log.info('shot.fitted', { shotId, duration, previous, padding });
  return { shotId, duration, previous };
}

/** Where a shot sits in the story; null for an unknown shot. */
export function placeOfShot(db: DatabaseSync, shotId: string): ShotPlace | null {
  const seriesId = currentSeriesId(db);
  const shot = db.prepare('SELECT id, title, scene_id FROM shots WHERE id = ? AND series_id = ?').get(shotId, seriesId) as
    | { id: string; title: string; scene_id: string | null }
    | undefined;
  if (!shot) return null;
  const place: ShotPlace = {
    shotId: shot.id,
    shotTitle: shot.title,
    sceneId: null,
    sceneTitle: null,
    sceneNumber: null,
    episodeId: null,
    episodeTitle: null,
    episodeNumber: null,
    shotNumber: null,
  };
  const found = shot.scene_id ? (db.prepare('SELECT * FROM scenes WHERE id = ? AND series_id = ?').get(shot.scene_id, seriesId) as Row | undefined) : undefined;
  if (!found) return place;
  const scene = toSceneRow(found);
  place.sceneId = scene.id;
  place.sceneTitle = scene.title;
  place.shotNumber = shotIdsOf(db, scene.id).indexOf(shotId) + 1 || null;
  const episodes = db.prepare('SELECT id, title FROM story_episodes WHERE series_id = ? ORDER BY position').all(seriesId) as Array<{ id: string; title: string }>;
  const at = episodes.findIndex((e) => e.id === liveEpisode(db, scene));
  if (at >= 0) {
    place.episodeId = episodes[at].id;
    place.episodeTitle = episodes[at].title;
    place.episodeNumber = at + 1;
  }
  place.sceneNumber = sceneIdsIn(db, seriesId, at >= 0 ? episodes[at].id : null).indexOf(scene.id) + 1 || null;
  return place;
}

// ---------------------------------------------------------------- voicing

/** Scenes being voiced right now, so two callers cannot make the same takes twice. */
const voicing = new Set<string>();

/** The length of a WAV file from its header, for when ffprobe is not there to ask. */
function wavSeconds(file: string): number | null {
  try {
    const b = fs.readFileSync(file);
    if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF') return null;
    const byteRate = b.readUInt32LE(28);
    let at = 12;
    while (at + 8 <= b.length) {
      const size = b.readUInt32LE(at + 4);
      if (b.toString('ascii', at, at + 4) === 'data') return byteRate > 0 ? Math.min(size, b.length - at - 8) / byteRate : null;
      at += 8 + size + (size % 2);
    }
  } catch {
    // unknown length
  }
  return null;
}

/**
 * Speaks dialogue lines with each speaker's assigned voice and places the takes in their shot,
 * one after another in script order, each starting `gap` seconds after the one before. A line
 * with no shot goes in the scene's first shot. Already voiced lines are skipped unless `redo`.
 * Real lengths are measured from the files, so the timing is true. Lines are voiced one at a time;
 * a failure stops nothing else and is reported per line.
 *
 * A line whose words changed since its take was made counts as not voiced, and is voiced again.
 * The old take is removed once the new one exists, so a failed redo never loses the voice it had.
 */
export async function voiceLines(
  db: AnimeFluxDB,
  sceneId: string,
  opts: { lineIds?: string[]; redo?: boolean; gap?: number }
): Promise<{
  voiced: Array<{ lineId: string; trackId: string; shotId: string; startTime: number; durationSec: number }>;
  failed: Array<{ lineId: string; message: string }>;
  skipped: Array<{ lineId: string; reason: string }>;
}> {
  const raw = db.raw;
  const scene = sceneRow(raw, sceneId);
  const gap = opts.gap ?? DEFAULT_GAP;
  if (!Number.isFinite(gap) || gap < 0 || gap > 10) throw new SceneError('BAD_REQUEST', 'The gap between lines is between 0 and 10 seconds.');
  const scriptLines = readSceneLines(raw, sceneId);
  const wanted = opts.lineIds ? new Set(opts.lineIds) : null;
  if (wanted) {
    const known = new Set(scriptLines.map((l) => l.id));
    if ([...wanted].some((id) => !known.has(id))) throw new SceneError('NOT_FOUND', 'One of those lines is not in this scene.');
  }
  if (voicing.has(sceneId)) throw new SceneError('CONFLICT', 'This scene is already being voiced. Wait for it to finish.');
  voicing.add(sceneId);

  const started = Date.now();
  const shotIds = sceneShots(raw, sceneId).map((s) => s.id);
  const voiced: Array<{ lineId: string; trackId: string; shotId: string; startTime: number; durationSec: number }> = [];
  const failed: Array<{ lineId: string; message: string }> = [];
  const skipped: Array<{ lineId: string; reason: string }> = [];
  /** Per shot: where the last voiced line so far ends. */
  const ends = new Map<string, number>();
  const changedShots = new Set<string>();
  /** Render queue: every line about to be voiced waits there as queued, so the whole scene shows in line. */
  const queued = new Map<string, string>();
  const reached = new Set<string>();
  try {
    for (const line of scriptLines) {
      if (line.kind !== 'dialogue' || !line.characterId || !line.text.trim()) continue;
      const selected = !wanted || wanted.has(line.id);
      const take = line.audioTrackId ? db.getAudioTrack(line.audioTrackId) : null;
      if (!selected || (take !== null && !line.voiceStale && !(opts.redo && selected))) continue;
      const shotId = line.shotId && shotIds.includes(line.shotId) ? line.shotId : shotIds[0];
      if (!shotId) continue;
      queued.set(
        line.id,
        startJob({
          service: voiceServiceFor(db, line.characterId),
          kind: 'voice',
          label: voiceJobLabel(db, line.characterId, line.text.trim()),
          shotId,
          sceneId,
          status: 'queued',
        })
      );
    }
    for (const line of scriptLines) {
      if (line.kind !== 'dialogue') {
        if (wanted?.has(line.id)) skipped.push({ lineId: line.id, reason: 'This is not a spoken line.' });
        continue;
      }
      const selected = !wanted || wanted.has(line.id);
      const take = line.audioTrackId ? db.getAudioTrack(line.audioTrackId) : null;
      const keep = take !== null && !line.voiceStale && !(opts.redo && selected);

      if (keep || !selected) {
        if (!take) continue;
        let startTime = take.startTime;
        // A kept take that the new ones now run into moves to just after them
        const end = ends.get(take.shotId);
        if (end !== undefined && changedShots.has(take.shotId) && startTime < end + gap - 1e-6) {
          startTime = round3(end + gap);
          updateAudioTrack(db, take.id, { startTime });
        }
        ends.set(take.shotId, startTime + take.durationSec);
        if (selected) skipped.push({ lineId: line.id, reason: 'Already voiced.' });
        continue;
      }

      const shotId = line.shotId && shotIds.includes(line.shotId) ? line.shotId : shotIds[0];
      const problem = !line.characterId
        ? 'This line has no speaker.'
        : !line.text.trim()
          ? 'This line has no words.'
          : !shotId
            ? 'Add a shot to this scene first.'
            : null;
      if (problem || !shotId || !line.characterId) {
        failed.push({ lineId: line.id, message: problem ?? 'This line cannot be voiced.' });
        log.warn('voice.failed', { sceneId, lineId: line.id, reason: problem });
        continue;
      }

      const lineStarted = Date.now();
      reached.add(line.id);
      const previousEnd = ends.get(shotId);
      const startTime = round3(previousEnd === undefined ? FIRST_LINE_AT : previousEnd + gap);
      let madeId: string | null = null;
      try {
        const spokenText = line.text.trim();
        const made = await generateVoiceLine(db, { shotId, characterId: line.characterId, text: spokenText, startTime, scriptLineId: line.id, jobId: queued.get(line.id), direction: line.direction || undefined });
        madeId = made.id;
        let durationSec = await probeAudioSeconds(made.filePath);
        if (durationSec === null) durationSec = wavSeconds(made.filePath);
        if (durationSec === null) {
          durationSec = made.durationSec;
          log.warn('line.length.estimated', { sceneId, lineId: line.id, trackId: made.id });
        }
        const track = updateAudioTrack(db, made.id, { startTime, durationSec });

        // The line may have been removed while the voice was being made
        atomically(raw, () => {
          if (!raw.prepare('SELECT 1 FROM script_lines WHERE id = ?').get(line.id)) throw new Error('This line was removed while it was being voiced.');
          raw.prepare('UPDATE audio_tracks SET is_alternate = CASE WHEN id=? THEN 0 ELSE 1 END WHERE script_line_id=?').run(made.id, line.id);
          raw.prepare('UPDATE script_lines SET voiced_text = ?, shot_id = COALESCE(shot_id, ?), updated_at = ? WHERE id = ?').run(spokenText, shotId, Date.now(), line.id);
          touch(raw, sceneId);
          bump(raw, scene.seriesId);
        });
        ends.set(shotId, track.startTime + track.durationSec);
        changedShots.add(shotId);
        voiced.push({ lineId: line.id, trackId: track.id, shotId, startTime: track.startTime, durationSec: track.durationSec });
        log.info('line.voiced', { sceneId, lineId: line.id, trackId: track.id, shotId, ms: Date.now() - lineStarted, durationSec: track.durationSec, again: Boolean(take) });
      } catch (error) {
        failed.push({ lineId: line.id, message: error instanceof Error ? error.message : 'This line could not be voiced.' });
        log.warn('voice.failed', { sceneId, lineId: line.id, ms: Date.now() - lineStarted }, error);
        // The queue shows this line as failed too, even when the voice was made but could not be kept
        const jobId = queued.get(line.id);
        if (jobId) updateJob(jobId, { status: 'failed', error: error instanceof Error ? error.message : 'This line could not be voiced.' });
        // A take that was made but could not be kept is not left behind
        if (madeId && !voiced.some((v) => v.trackId === madeId)) deleteAudioTrack(db, madeId);
      }
    }
  } finally {
    // A line that never got its turn (the run stopped early) leaves the queue as cancelled
    for (const [lineId, jobId] of queued) if (!reached.has(lineId)) updateJob(jobId, { status: 'cancelled', detail: 'The scene stopped being voiced before this line.' });
    voicing.delete(sceneId);
  }
  log.info('scene.voiced', { sceneId, voiced: voiced.length, failed: failed.length, skipped: skipped.length, ms: Date.now() - started });
  return { voiced, failed, skipped };
}

/**
 * Adds a spoken line from the Screening room: the speaker says `text` at `at` seconds into the shot.
 * The line joins the shot's scene script in time order (after the last line spoken before `at`) and is
 * voiced with the speaker's assigned voice. The take stays where it was asked for; nothing else moves.
 * A shot that belongs to no scene still gets the take, with no script line.
 */
export async function addLineAtTime(
  db: AnimeFluxDB,
  input: { shotId: string; characterId: string; text: string; direction?: string; at: number }
): Promise<{ lineId: string | null; trackId: string; startTime: number; durationSec: number }> {
  const raw = db.raw;
  const text = input.text.trim();
  if (!text) throw new SceneError('BAD_REQUEST', 'Write what they say first.');
  const at = round3(Math.max(0, input.at));
  const place = placeOfShot(raw, input.shotId);
  if (!place) throw new SceneError('NOT_FOUND', 'That shot was not found.');
  const sceneId = place.sceneId;

  let lineId: string | null = null;
  if (sceneId) {
    const lines = readSceneLines(raw, sceneId);
    const starts = new Map(
      (raw.prepare("SELECT script_line_id AS lineId, start_time AS start FROM audio_tracks WHERE shot_id = ? AND is_alternate = 0 AND kind = 'dialogue' AND script_line_id IS NOT NULL").all(input.shotId) as Array<{ lineId: string; start: number }>).map((r) => [r.lineId, Number(r.start)])
    );
    // After the last line of this shot spoken before `at`; else before the first spoken after it; else at the end
    let position = lines.length;
    const before = lines.map((l, i) => ({ i, start: starts.get(l.id) })).filter((x) => x.start !== undefined && x.start! <= at);
    const after = lines.map((l, i) => ({ i, start: starts.get(l.id) })).filter((x) => x.start !== undefined && x.start! > at);
    if (before.length) position = before[before.length - 1].i + 1;
    else if (after.length) position = after[0].i;
    lineId = addLine(raw, sceneId, { kind: 'dialogue', text, characterId: input.characterId, direction: input.direction?.trim() || undefined, shotId: input.shotId, position }).id;
  }

  let madeId: string | null = null;
  try {
    const made = await generateVoiceLine(db, { shotId: input.shotId, characterId: input.characterId, text, startTime: at, scriptLineId: lineId, direction: input.direction?.trim() || undefined });
    madeId = made.id;
    let durationSec = await probeAudioSeconds(made.filePath);
    if (durationSec === null) durationSec = wavSeconds(made.filePath);
    if (durationSec === null) durationSec = made.durationSec;
    const track = updateAudioTrack(db, made.id, { startTime: at, durationSec });
    if (lineId && sceneId) {
      const id = lineId;
      atomically(raw, () => {
        if (!raw.prepare('SELECT 1 FROM script_lines WHERE id = ?').get(id)) throw new Error('This line was removed while it was being voiced.');
        raw.prepare('UPDATE audio_tracks SET is_alternate = CASE WHEN id=? THEN 0 ELSE 1 END WHERE script_line_id=?').run(made.id, id);
        raw.prepare('UPDATE script_lines SET voiced_text = ?, updated_at = ? WHERE id = ?').run(text, Date.now(), id);
        touch(raw, sceneId);
        bump(raw, currentSeriesId(raw));
      });
    }
    log.info('line.added.at', { shotId: input.shotId, sceneId, lineId, trackId: track.id, at, durationSec: track.durationSec });
    return { lineId, trackId: track.id, startTime: track.startTime, durationSec: track.durationSec };
  } catch (error) {
    // The words stay in the script so they can be voiced again from the Scenes page; a take that could not be kept goes
    if (madeId) deleteAudioTrack(db, madeId);
    log.warn('line.added.at.failed', { shotId: input.shotId, lineId }, error);
    throw error;
  }
}

// ---------------------------------------------------------------- hooks for the story and series

/** Episodes removed from the story leave their scenes in no episode; the scenes and their work stay. */
export function detachScenesFromMissingEpisodes(db: DatabaseSync, seriesId: string): void {
  const result = db
    .prepare(
      `UPDATE scenes SET episode_id = NULL
       WHERE series_id = ? AND episode_id IS NOT NULL AND episode_id NOT IN (SELECT id FROM story_episodes WHERE series_id = ?)`
    )
    .run(seriesId, seriesId);
  if (!result.changes) return;
  setOrder(db, 'scenes', 'position', sceneIdsIn(db, seriesId, null));
  bump(db, seriesId);
  log.info('scenes.detached', { seriesId, scenes: Number(result.changes) });
}

/** For when a series is deleted: its scenes and script lines go with it. Its shots and voiced takes stay the caller's to remove. */
export function removeSeriesScenes(db: DatabaseSync, seriesId: string): void {
  db.prepare('UPDATE audio_tracks SET script_line_id = NULL WHERE script_line_id IN (SELECT l.id FROM script_lines l JOIN scenes s ON s.id = l.scene_id WHERE s.series_id = ?)').run(seriesId);
  db.prepare('DELETE FROM script_lines WHERE scene_id IN (SELECT id FROM scenes WHERE series_id = ?)').run(seriesId);
  db.prepare('UPDATE shots SET scene_id = NULL WHERE series_id = ?').run(seriesId);
  const result = db.prepare('DELETE FROM scenes WHERE series_id = ?').run(seriesId);
  db.prepare('DELETE FROM studio_state WHERE key IN (?, ?)').run(versionKey(seriesId), `scenes_seeded:${seriesId}`);
  log.info('scenes.removed', { seriesId, scenes: Number(result.changes) });
}
