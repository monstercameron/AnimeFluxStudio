import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { TimelineEvent } from '../src/core/storyTimeline';
import { bibleStatuses, bibleTemplates, getBibleTemplate, linkedEventIds, type BibleEntry } from '../src/core/worldBible';
import { currentSeriesId, inList, scopeOf, type Scope } from './series';
import { allTimelineEvents, visibleTimeline } from './story';
import { createLogger } from './logger';

const log = createLogger('world-bible');

const templateId = z.enum(bibleTemplates.map(t => t.id) as [string, ...string[]]);
const edits = {
  title: z.string().trim().min(1).optional(),
  status: z.enum(bibleStatuses).optional(),
  source: z.string().optional(),
  fields: z.record(z.string(), z.string()).optional().describe('Template field keys and text. Omitted fields keep their existing values.'),
  relatedIds: z.array(z.string().min(1)).optional().describe('The complete list of outgoing links to other world bible entries.'),
};
export const bibleCreateSchema = z.object({ templateId, ...edits });
export const bibleIdSchema = z.object({ id: z.string().min(1) });
export const bibleVersionSchema = bibleIdSchema.extend({ revision: z.number().int().positive() });
export const bibleUpdateSchema = bibleVersionSchema.extend(edits);
export const bibleFilterSchema = z.object({ templateId: templateId.optional(), status: z.enum(bibleStatuses).optional(), query: z.string().optional() });

export class BibleError extends Error {
  constructor(readonly code: 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT', message: string) { super(message); }
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof BibleError) log.warn('write.refused', { code: error.code }, error);
    else log.error('write.failed', error);
    throw error;
  }
}

export function initWorldBible(db: DatabaseSync) {
  transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bible_entries (
        id TEXT PRIMARY KEY, template_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Draft',
        source TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS bible_fields (
        entry_id TEXT NOT NULL REFERENCES bible_entries(id) ON DELETE CASCADE,
        field_key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(entry_id, field_key)
      );
      CREATE TABLE IF NOT EXISTS bible_links (
        entry_id TEXT NOT NULL REFERENCES bible_entries(id) ON DELETE CASCADE,
        related_id TEXT NOT NULL REFERENCES bible_entries(id) ON DELETE RESTRICT,
        PRIMARY KEY(entry_id, related_id), CHECK(entry_id <> related_id)
      );
      CREATE INDEX IF NOT EXISTS bible_link_target ON bible_links(related_id);
      CREATE TABLE IF NOT EXISTS bible_starter_templates (template_id TEXT PRIMARY KEY);
    `);
    const mark = db.prepare('INSERT OR IGNORE INTO bible_starter_templates VALUES (?)');
    const add = db.prepare('INSERT INTO bible_entries (id, template_id, title) VALUES (?, ?, ?)');
    for (const t of bibleTemplates) {
      if (mark.run(t.id).changes) add.run('starter-' + t.id, t.id, t.name);
    }
  });
}

/** The starter entries every new series begins with: one per template. */
export function seedStarterEntries(db: DatabaseSync, seriesId: string) {
  const add = db.prepare('INSERT INTO bible_entries (id, template_id, title, series_id) VALUES (?, ?, ?, ?)');
  for (const t of bibleTemplates) add.run(randomUUID(), t.id, t.name, seriesId);
  log.info('starters.seeded', { seriesId, count: bibleTemplates.length });
}

const readEntries = `SELECT e.id, e.template_id AS templateId, e.title, e.status, e.source, e.revision, e.series_id AS seriesId,
  (SELECT json_group_object(field_key,value) FROM bible_fields WHERE entry_id=e.id) AS fields,
  (SELECT json_group_array(related_id) FROM bible_links WHERE entry_id=e.id) AS relatedIds
  FROM bible_entries e`;

function decode(row: Record<string, unknown>): BibleEntry {
  const templateId = String(row.templateId);
  const values: Record<string,string> = JSON.parse(String(row.fields));
  return { id: String(row.id), templateId, title: String(row.title), status: row.status as BibleEntry['status'],
    source: String(row.source), revision: Number(row.revision), relatedIds: JSON.parse(String(row.relatedIds)),
    seriesId: String(row.seriesId),
    fields: Object.fromEntries(getBibleTemplate(templateId).fields.map(f => [f.key, values[f.key] ?? ''])) };
}

export function listBibleEntries(db: DatabaseSync, filters: z.infer<typeof bibleFilterSchema> = {}, scope: Scope = scopeOf(db)) {
  const term = filters.query?.trim().toLowerCase();
  return db.prepare(readEntries + ` WHERE e.series_id ${inList(scope.world)} ORDER BY e.title COLLATE NOCASE, e.id`).all(...scope.world).map(decode).filter(entry =>
    (!filters.templateId || entry.templateId === filters.templateId) && (!filters.status || entry.status === filters.status) &&
    (!term || [entry.title, entry.source, ...Object.values(entry.fields)].some(v => v.toLowerCase().includes(term))));
}
export function getBibleEntry(db: DatabaseSync, id: string) {
  const row = db.prepare(readEntries + ' WHERE e.id=?').get(id);
  if (!row) throw new BibleError('NOT_FOUND', 'This world bible entry has been removed.');
  return decode(row);
}

type EntryEdits = Omit<z.infer<typeof bibleCreateSchema>, 'templateId'>;
function checkWorldEvent(db: DatabaseSync, id: string, template: string) {
  if (!['event','figure','relic','mystery'].includes(template)) return;
  const entry = getBibleEntry(db, id);
  const castId = entry.fields.castId;
  if (castId) {
    if (!db.prepare('SELECT 1 FROM character_roster WHERE id=?').get(castId))
      throw new BibleError('BAD_REQUEST','Choose an existing cast profile.');
    if (db.prepare("SELECT 1 FROM bible_fields WHERE field_key='castId' AND value=? AND entry_id<>?").get(castId,id))
      throw new BibleError('BAD_REQUEST','That cast profile already has a backstory.');
  }
  const events: TimelineEvent[] = visibleTimeline(db, entry.seriesId);
  if (template==='mystery') {
    const {clueBeat, laterClues, revealBeat} = entry.fields;
    const links = [clueBeat,...linkedEventIds(laterClues),revealBeat].filter(Boolean);
    if (links.some(id=>!events.some(event=>event.id===id)))
      throw new BibleError('BAD_REQUEST','Choose saved timeline events for the clues and reveal.');
    if (new Set(links).size !== links.length)
      throw new BibleError('BAD_REQUEST','Choose a different event for each clue and the reveal.');
    return;
  }
  if (template !== 'event') {
    const id = entry.fields.availableFrom;
    if (!id) return;
    const origin = events.find(e => e.id === id && e.status === 'Canon');
    if (!origin || origin.start === null) throw new BibleError('BAD_REQUEST', 'Choose a saved canon origin event.');
    const first = origin.start;
    const early = events.find(e => e.status === 'Canon' && e.subjects.includes(entry.id) && e.start !== null && e.start < first);
    if (early) throw new BibleError('BAD_REQUEST', 'This origin comes after an existing appearance in “' + early.title + '”.');
    return;
  }
  if (entry.status !== 'Canon') return;
  if (!events.some(event => event.id === entry.fields.worldEventId && event.status === 'Canon'))
    throw new BibleError('BAD_REQUEST', 'Choose a saved canon World Timeline event before marking this history as canon.');
}
function writeDetails(db: DatabaseSync, id: string, template: string, edits: EntryEdits) {
  const definitions = getBibleTemplate(template).fields;
  const put = db.prepare('INSERT INTO bible_fields VALUES (?, ?, ?) ON CONFLICT(entry_id,field_key) DO UPDATE SET value=excluded.value');
  for (const [key, value] of Object.entries(edits.fields ?? {})) {
    if (!definitions.some(field => field.key === key)) throw new BibleError('BAD_REQUEST', 'Unknown template field: ' + key);
    put.run(id, key, value);
  }
  if (edits.relatedIds) {
    db.prepare('DELETE FROM bible_links WHERE entry_id=?').run(id);
    const exists = db.prepare('SELECT 1 FROM bible_entries WHERE id=?');
    const link = db.prepare('INSERT INTO bible_links VALUES (?, ?)');
    for (const other of new Set(edits.relatedIds)) {
      if (other === id || !exists.get(other)) throw new BibleError('BAD_REQUEST', 'Choose an existing, different entry for each related record.');
      link.run(id, other);
    }
  }
}

export function createBibleEntry(db: DatabaseSync, input: z.infer<typeof bibleCreateSchema>) {
  const entry = transaction(db, () => {
    const id = randomUUID();
    db.prepare('INSERT INTO bible_entries (id,template_id,title,status,source,series_id) VALUES (?,?,?,?,?,?)')
      .run(id, input.templateId, input.title ?? getBibleTemplate(input.templateId).name, input.status ?? 'Draft', input.source ?? '', currentSeriesId(db));
    writeDetails(db, id, input.templateId, input);
    checkWorldEvent(db, id, input.templateId);
    return getBibleEntry(db, id);
  });
  log.info('entry.created', { entryId: entry.id, templateId: entry.templateId, seriesId: entry.seriesId, status: entry.status });
  return entry;
}
function checkRevision(db: DatabaseSync, { id, revision }: z.infer<typeof bibleVersionSchema>) {
  const entry = getBibleEntry(db, id);
  if (entry.revision !== revision) {
    log.warn('entry.conflict', { entryId: id, revision, currentRevision: entry.revision });
    throw new BibleError('CONFLICT', 'Another editor changed this entry. Load its latest revision before saving.');
  }
  return entry;
}
export function updateBibleEntry(db: DatabaseSync, input: z.infer<typeof bibleUpdateSchema>) {
  const entry = transaction(db, () => {
    const entry = checkRevision(db, input);
    db.prepare('UPDATE bible_entries SET title=?, status=?, source=?, revision=revision+1 WHERE id=?')
      .run(input.title ?? entry.title, input.status ?? entry.status, input.source ?? entry.source, entry.id);
    writeDetails(db, entry.id, entry.templateId, input);
    checkWorldEvent(db, entry.id, entry.templateId);
    return getBibleEntry(db, entry.id);
  });
  log.info('entry.updated', { entryId: entry.id, templateId: entry.templateId, revision: entry.revision, status: entry.status });
  return entry;
}
export function deleteBibleEntry(db: DatabaseSync, input: z.infer<typeof bibleVersionSchema>) {
  const result = transaction(db, () => {
    const entry = checkRevision(db, input);
    if (db.prepare('SELECT 1 FROM story_episode_links, json_each(character_ids) WHERE json_each.value=?').get(input.id))
      throw new BibleError('BAD_REQUEST','Unlink this character from their episodes before deleting the backstory.');
    const timeline: TimelineEvent[] = allTimelineEvents(db);
    if (timeline.some(e => (e.status === 'Canon' && e.subjects.includes(input.id)) || e.backstories?.includes(input.id)))
      throw new BibleError('BAD_REQUEST', 'Unlink this backstory from its World Timeline references and canon appearances before deleting it.');
    const incoming = db.prepare('SELECT e.title FROM bible_links l JOIN bible_entries e ON e.id=l.entry_id WHERE l.related_id=?').all(input.id);
    if (incoming.length) throw new BibleError('BAD_REQUEST', 'Remove incoming links first: ' + incoming.map(row => row.title).join(', '));
    db.prepare('DELETE FROM bible_entries WHERE id=?').run(input.id);
    return { deleted: input.id, templateId: entry.templateId, seriesId: entry.seriesId };
  });
  log.info('entry.deleted', { entryId: result.deleted, templateId: result.templateId, seriesId: result.seriesId });
  return { deleted: result.deleted };
}
