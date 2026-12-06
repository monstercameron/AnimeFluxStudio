// What the gallery knows about each file beyond its name: where it came from (which character, shot
// and series, which model, from which prompt), and what people have said about it (a rating, a note
// and tags). Files stay where they are; this only reads the studio's own records and keeps the notes.

import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { GalleryNote, GalleryOrigin } from '../src/core/gallery';
import { VIDEO_MODELS } from '../src/core/studioSettings';
import { scanStudioGallery } from './gallery';
import { placeOfShot } from './scenes';
import { describePlace } from '../src/core/scenes';
import { currentSeriesId } from './series';
import { createLogger } from './logger';

const log = createLogger('gallery');

export class GalleryError extends Error {}

export function initGalleryNotes(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS gallery_notes (
      path TEXT PRIMARY KEY,
      rating INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );
  `);
}

const TAG = /^[\p{L}\p{N}][\p{L}\p{N} '’_-]{0,31}$/u;

export function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== 'string') continue;
    const tag = t.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!TAG.test(tag) || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 12) break;
  }
  return out;
}

function rowToNote(r: { rating: number; note: string; tags: string; updated_at: number }): GalleryNote {
  let tags: unknown = [];
  try {
    tags = JSON.parse(r.tags);
  } catch {
    // A hand-edited row: no tags rather than none of the notes
  }
  return { rating: Math.max(0, Math.min(5, Math.round(r.rating))), note: r.note, tags: cleanTags(tags), updatedAt: r.updated_at };
}

export function listGalleryNotes(db: DatabaseSync): Record<string, GalleryNote> {
  initGalleryNotes(db);
  const rows = db.prepare('SELECT path, rating, note, tags, updated_at FROM gallery_notes').all() as Array<{ path: string; rating: number; note: string; tags: string; updated_at: number }>;
  return Object.fromEntries(rows.map((r) => [r.path, rowToNote(r)]));
}

/** Changes what is said about one file. A file with no rating, note or tags left has no row. */
export function setGalleryNote(db: DatabaseSync, key: string, patch: { rating?: number; note?: string; tags?: string[] }): GalleryNote {
  initGalleryNotes(db);
  const clean = key.trim();
  if (!clean || clean.length > 1000) {
    log.warn('note.refused', { reason: 'no path given' });
    throw new GalleryError('Name the file by its path in the gallery.');
  }
  const current = listGalleryNotes(db)[clean] ?? { rating: 0, note: '', tags: [], updatedAt: 0 };
  if (patch.rating !== undefined && (!Number.isInteger(patch.rating) || patch.rating < 0 || patch.rating > 5)) {
    log.warn('note.refused', { path: clean, reason: 'rating out of range', rating: patch.rating });
    throw new GalleryError('A rating is a whole number of stars from 0 to 5, where 0 clears it.');
  }
  if (patch.note !== undefined && patch.note.length > 4000) {
    log.warn('note.refused', { path: clean, reason: 'note too long', length: patch.note.length });
    throw new GalleryError('Keep a note under 4,000 characters.');
  }
  const next: GalleryNote = {
    rating: patch.rating ?? current.rating,
    note: patch.note !== undefined ? patch.note.trim() : current.note,
    tags: patch.tags !== undefined ? cleanTags(patch.tags) : current.tags,
    updatedAt: Date.now(),
  };
  if (!next.rating && !next.note && next.tags.length === 0) {
    db.prepare('DELETE FROM gallery_notes WHERE path = ?').run(clean);
  } else {
    db.prepare(
      `INSERT INTO gallery_notes (path, rating, note, tags, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET rating = excluded.rating, note = excluded.note, tags = excluded.tags, updated_at = excluded.updated_at`
    ).run(clean, next.rating, next.note, JSON.stringify(next.tags), next.updatedAt);
  }
  const fields = [
    patch.rating !== undefined && 'rating',
    patch.note !== undefined && 'note',
    patch.tags !== undefined && 'tags',
  ].filter(Boolean);
  log.info('note.changed', { path: clean, fields, cleared: !next.rating && !next.note && next.tags.length === 0 });
  return next;
}

// ---------------------------------------------------------------- where each file came from

const SLOT_NAMES: Record<string, string> = {
  main_portrait: 'portrait',
  front_full: 'front view',
  action_pose: 'action pose',
  side_back: 'side and back',
  expressions: 'expressions',
};

const AUDIO_KINDS: Record<string, string> = { dialogue: 'Dialogue', sfx: 'Sound effect', music: 'Music' };

const modelName = (id: string) => VIDEO_MODELS.find((m) => m.id === id)?.name.split(',')[0] ?? id;

/** A path relative to the studio folder, with forward slashes, as the gallery names files. */
function relative(file: string | null | undefined): string | null {
  if (!file) return null;
  const rel = path.relative(process.cwd(), path.resolve(file));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** The 13-digit time most generated files carry in their names. */
function stampIn(name: string): number | undefined {
  const m = /(1[6-9]\d{11})/.exec(name);
  return m ? Number(m[1]) : undefined;
}

interface Lookups {
  characters: Map<string, { name: string; seriesId: string | null }>;
  shots: Map<string, { title: string; seriesId: string | null }>;
  /** Folder name under exports/ to shot id. */
  shotFolders: Map<string, string>;
  series: Map<string, string>;
  /** Where each shot sits in the story, looked up once per shot per scan. */
  places: Map<string, Pick<GalleryOrigin, 'sceneId' | 'sceneTitle' | 'episodeTitle' | 'placeText'>>;
}

/** The episode and scene a shot belongs to, or nothing for a shot in no scene (or while scenes are unavailable). */
function placeFor(db: DatabaseSync, shotId: string, l: Lookups): Pick<GalleryOrigin, 'sceneId' | 'sceneTitle' | 'episodeTitle' | 'placeText'> {
  const known = l.places.get(shotId);
  if (known) return known;
  let place: Pick<GalleryOrigin, 'sceneId' | 'sceneTitle' | 'episodeTitle' | 'placeText'> = {};
  try {
    // Scenes belong to a series; a shot of another series has no place to show here
    const owner = l.shots.get(shotId)?.seriesId;
    const found = owner && owner !== currentSeriesId(db) ? null : placeOfShot(db, shotId);
    if (found?.sceneId) {
      place = {
        sceneId: found.sceneId,
        sceneTitle: found.sceneTitle ?? undefined,
        episodeTitle: found.episodeTitle ?? undefined,
        placeText: describePlace(found) || undefined,
      };
    }
  } catch (err) {
    log.warn('place.failed', { shotId }, err);
  }
  l.places.set(shotId, place);
  return place;
}

function lookups(db: DatabaseSync): Lookups {
  const characters = new Map<string, { name: string; seriesId: string | null }>();
  for (const r of db.prepare('SELECT shot_id AS shotId, id, name FROM actors').all() as Array<{ shotId: string; id: string; name: string }>) {
    if (!characters.has(r.id)) characters.set(r.id, { name: r.name.replace(/\s*\(.*?\)\s*/g, ' ').trim(), seriesId: null });
  }
  for (const r of db.prepare('SELECT id, name, series_id AS seriesId FROM character_roster').all() as Array<{ id: string; name: string; seriesId: string | null }>) {
    characters.set(r.id, { name: r.name, seriesId: r.seriesId });
  }
  const shots = new Map<string, { title: string; seriesId: string | null }>();
  const shotFolders = new Map<string, string>();
  for (const r of db.prepare('SELECT id, title, series_id AS seriesId FROM shots').all() as Array<{ id: string; title: string; seriesId: string | null }>) {
    shots.set(r.id, { title: r.title, seriesId: r.seriesId });
    shotFolders.set(r.id.replace(/[^a-z0-9_-]+/gi, '_'), r.id);
  }
  const series = new Map<string, string>();
  for (const r of db.prepare('SELECT id, name FROM series').all() as Array<{ id: string; name: string }>) series.set(r.id, r.name);
  return { characters, shots, shotFolders, series, places: new Map() };
}

function withNames(o: GalleryOrigin, l: Lookups, db: DatabaseSync): GalleryOrigin {
  const character = o.characterId ? l.characters.get(o.characterId) : undefined;
  const shot = o.shotId ? l.shots.get(o.shotId) : undefined;
  const seriesId = o.seriesId ?? shot?.seriesId ?? character?.seriesId ?? undefined;
  return {
    ...o,
    characterName: o.characterName ?? character?.name,
    shotTitle: shot?.title,
    seriesId: seriesId ?? undefined,
    seriesName: seriesId ? l.series.get(seriesId) : undefined,
    ...(o.shotId ? placeFor(db, o.shotId, l) : {}),
  };
}

/** Everything the studio's records say about its files, by gallery path. */
function recordedOrigins(db: DatabaseSync, l: Lookups): Map<string, GalleryOrigin> {
  const out = new Map<string, GalleryOrigin>();
  const put = (file: string | null | undefined, o: GalleryOrigin) => {
    const rel = relative(file);
    if (rel && !out.has(rel)) out.set(rel, o);
  };
  const name = (id: string | null | undefined) => (id ? l.characters.get(id)?.name : undefined);

  for (const r of db.prepare('SELECT actor_id AS actorId, shot_id AS shotId, name, prompt, model, source, file_path AS filePath, created_at AS createdAt FROM character_sheets').all() as Array<
    Record<string, string | number>
  >) {
    const who = name(String(r.actorId)) ?? String(r.name);
    put(String(r.filePath), {
      what: 'Reference sheet',
      title: `${who}’s reference sheet`,
      characterId: String(r.actorId),
      characterName: who,
      shotId: String(r.shotId),
      prompt: String(r.prompt) || undefined,
      model: r.source === 'chatgpt-desktop' ? 'ChatGPT app' : String(r.model),
      createdAt: Number(r.createdAt),
    });
  }

  for (const r of db.prepare('SELECT character_id AS characterId, view_slot AS slot, prompt, approved, file_path AS filePath, created_at AS createdAt FROM character_concepts').all() as Array<
    Record<string, string | number>
  >) {
    const who = name(String(r.characterId)) ?? 'A character';
    const slot = SLOT_NAMES[String(r.slot)] ?? String(r.slot).replace(/_/g, ' ');
    put(String(r.filePath), {
      what: 'Concept picture',
      title: `${who}, ${slot}`,
      characterId: String(r.characterId),
      prompt: String(r.prompt) || undefined,
      detail: Number(r.approved) ? 'Ticked for the reference sheet' : undefined,
      createdAt: Number(r.createdAt),
    });
  }

function audioSourceName(raw: string): { label: string; short: string } {
  const s = raw.toLowerCase();
  if (s.startsWith('fish-drama3')) return { label: 'Fish Audio Drama 3 (Local GPU)', short: 'Fish Drama 3' };
  if (s.startsWith('stable-audio-3')) return { label: 'Stable Audio 3 (Local GPU)', short: 'Stable Audio 3' };
  if (s.startsWith('elevenlabs')) return { label: 'ElevenLabs', short: 'ElevenLabs' };
  if (s.startsWith('local-openai-tts') || s.startsWith('local-tts')) return { label: 'Local TTS Server', short: 'Local TTS' };
  if (s === 'local-sapi' || s === 'local') return { label: 'Windows Built-in Voice', short: 'Windows Voice' };
  if (s === 'local-upload') return { label: 'Imported Audio', short: 'Imported' };
  return { label: raw || 'Audio', short: raw || 'Audio' };
}

  for (const r of db.prepare('SELECT kind, character_id AS characterId, shot_id AS shotId, label, text_or_prompt AS text, provider, voice_id AS voiceId, duration_sec AS duration, file_path AS filePath, created_at AS createdAt FROM audio_tracks').all() as Array<
    Record<string, string | number | null>
  >) {
    const what = AUDIO_KINDS[String(r.kind)] ?? 'Sound';
    const who = name(r.characterId as string | null);
    const src = audioSourceName(String(r.provider ?? ''));
    const voiceTag = r.voiceId ? ` · ${String(r.voiceId)}` : '';
    put(r.filePath as string, {
      what,
      title: r.kind === 'dialogue' && who ? `${who}: ${String(r.label)}` : String(r.label) || what,
      characterId: (r.characterId as string | null) ?? undefined,
      shotId: String(r.shotId),
      prompt: String(r.text) || undefined,
      model: src.label,
      detail: `${src.short}${voiceTag}`,
      createdAt: Number(r.createdAt),
    });
  }

  for (const r of db.prepare('SELECT shot_id AS shotId, backend, status, prompt, guide_path AS guidePath, output_path AS outputPath, resolution, duration_sec AS duration, estimated_cost_usd AS estCost, actual_cost_usd AS actCost, created_at AS createdAt FROM video_renders').all() as Array<
    Record<string, string | number | null>
  >) {
    const model = modelName(String(r.backend));
    const costUsd = r.actCost != null ? Number(r.actCost) : Number(r.estCost ?? 0);
    const priceLabel = costUsd === 0 ? '$0.00' : costUsd < 0.01 ? `$${costUsd.toFixed(4)}` : `$${costUsd.toFixed(2)}`;
    put(r.outputPath as string, {
      what: 'Anime take',
      title: `Anime take, ${model}`,
      shotId: String(r.shotId),
      prompt: String(r.prompt) || undefined,
      model,
      detail: `${String(r.resolution)}, ${Math.round(Number(r.duration))} seconds, ${priceLabel}`,
      costUsd,
      createdAt: Number(r.createdAt),
      finished: r.status === 'completed',
    });
  }
  return out;
}

/** What a file is from its name and folder, for files with no record of their own. */
function guessedOrigin(rel: string, l: Lookups): GalleryOrigin {
  const parts = rel.split('/');
  const file = parts.at(-1) ?? rel;
  const createdAt = stampIn(file);
  const shotId = parts[0] === 'exports' && parts.length > 2 ? l.shotFolders.get(parts[1]) : undefined;
  const take = /^render-(.+?)-1[6-9]\d{11}/.exec(file);
  if (parts[0] === 'exports') {
    if (parts.includes('refs')) return { what: 'Reference picture', title: 'Picture sent with a take', shotId, createdAt, working: true };
    if (/^flat-.*_first\.\w+$/.test(file)) return { what: 'Guide still', title: 'First frame of a flat-colour guide', shotId, createdAt, working: true };
    if (/^flat-/.test(file)) return { what: 'Flat guide', title: 'Flat-colour guide video', shotId, createdAt };
    if (/^guide-.*_first\.\w+$/.test(file)) return { what: 'Guide still', title: 'First frame of a guide video', shotId, createdAt, working: true };
    if (/^guide-/.test(file)) return { what: 'Guide video', title: 'Guide video of the motion', shotId, createdAt };
    if (take && /_(frame|preview)\.\w+$/.test(file)) return { what: 'Take still', title: `Still from a take, ${modelName(take[1])}`, shotId, model: modelName(take[1]), createdAt, working: true };
    if (take) return { what: 'Anime take', title: `Anime take, ${modelName(take[1])}`, shotId, model: modelName(take[1]), createdAt };
    if (/^depth/.test(file)) return { what: 'Depth pass', title: 'Depth pass', shotId, createdAt };
    if (/^mask/.test(file)) return { what: 'Character mattes', title: 'Character mattes', shotId, createdAt };
    return { what: 'Export', title: file, shotId, createdAt };
  }
  if (parts[1] === 'characters') {
    const profile = /^(.+?)_profile\.md$/i.exec(file);
    const id = profile?.[1] ?? /^(?:sheet|concept)-(.+?)-/.exec(file)?.[1] ?? /^(.+?)_sheet\./.exec(file)?.[1];
    const who = id ? l.characters.get(id)?.name : undefined;
    if (profile) return { what: 'Character profile', title: who ? `${who}’s profile` : file, characterId: id, createdAt };
    if (/sheet/.test(file)) return { what: 'Reference sheet', title: who ? `${who}’s reference sheet` : file, characterId: id, createdAt };
    return { what: 'Character art', title: who ? `${who}, art` : file, characterId: who ? id : undefined, createdAt };
  }
  if (parts[1] === 'props') {
    const categoryRaw = parts.length > 3 ? parts[2] : '';
    const category = categoryRaw
      ? categoryRaw.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
      : undefined;
    const base = file.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      what: 'Prop',
      title: base,
      detail: category ? `Prop sheet · ${category}` : 'Prop design sheet',
      createdAt,
    };
  }
  if (parts[1] === 'audio') return { what: 'Sound', title: file, createdAt };
  return { what: 'File', title: file, createdAt };
}

/** The studio's files, each with where it came from, and every note kept about any file. */
export async function galleryCatalog(db: DatabaseSync) {
  const started = Date.now();
  const { items, skipped } = await scanStudioGallery();
  const l = lookups(db);
  const recorded = recordedOrigins(db, l);
  log.info('scan.finished', { items: items.length, skipped, durationMs: Date.now() - started });
  return {
    items: items.map((item) => ({ ...item, origin: withNames(recorded.get(item.path) ?? guessedOrigin(item.path, l), l, db) })),
    skipped,
    notes: listGalleryNotes(db),
  };
}

/** For agents: the catalog filtered and sorted the way the Gallery page does it. */
export async function findInGallery(
  db: DatabaseSync,
  q: { kind?: string; minRating?: number; characterId?: string; tag?: string; text?: string; allSeries?: boolean; includeWorking?: boolean; sort?: 'newest' | 'oldest' | 'rating' | 'name'; limit?: number }
) {
  const { items, notes } = await galleryCatalog(db);
  const series = currentSeriesId(db);
  const text = q.text?.trim().toLowerCase();
  const rows = items
    .map((item) => ({ ...item, notes: notes[item.path] ?? null }))
    .filter((i) => q.allSeries || i.origin.seriesId === series)
    .filter((i) => q.includeWorking || !i.origin.working)
    .filter((i) => !q.kind || i.kind === q.kind)
    .filter((i) => !q.minRating || (i.notes?.rating ?? 0) >= q.minRating)
    .filter((i) => !q.characterId || i.origin.characterId === q.characterId)
    .filter((i) => !q.tag || i.notes?.tags.includes(q.tag.trim().toLowerCase()))
    .filter(
      (i) =>
        !text ||
        [i.path, i.origin.title, i.origin.what, i.origin.characterName, i.origin.prompt, i.origin.placeText, i.origin.sceneTitle, i.origin.episodeTitle, i.notes?.note, ...(i.notes?.tags ?? [])].some((s) => s?.toLowerCase().includes(text))
    );
  const when = (i: (typeof rows)[number]) => i.origin.createdAt ?? i.modified;
  const sort = q.sort ?? 'newest';
  rows.sort((a, b) =>
    sort === 'oldest' ? when(a) - when(b) : sort === 'rating' ? (b.notes?.rating ?? 0) - (a.notes?.rating ?? 0) || when(b) - when(a) : sort === 'name' ? a.origin.title.localeCompare(b.origin.title) : when(b) - when(a)
  );
  return {
    series,
    total: rows.length,
    items: rows.slice(0, q.limit ?? 50).map(({ url: _url, ...rest }) => rest),
  };
}
