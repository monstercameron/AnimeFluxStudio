import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { checkContinuity, timelineSchema, type TimelineEvent } from '../src/core/storyTimeline';
import { TRPCError } from '@trpc/server';
import { inList, scopeOf, type Scope } from './series';
import { detachScenesFromMissingEpisodes } from './scenes';
import { linkedEventIds } from '../src/core/worldBible';
import { createLogger } from './logger';

const log = createLogger('story');

const plotline = z.object({
  id: z.string().uuid(),
  title: z.string(),
  outline: z.string(),
});
const uniqueIds = z.array(z.string().min(1)).refine(ids => new Set(ids).size === ids.length);
export const episodeSchema = plotline.extend({plotlineIds:uniqueIds.optional(), characterIds:uniqueIds.optional()});
export const subplotSchema = plotline.extend({parentPlotIds:uniqueIds});

export const storySchema = z.object({
  revision: z.number().int().nonnegative(),
  title: z.string(),
  synopsis: z.string(),
  timeline: timelineSchema.optional(),
  plotlines: z.array(plotline).refine(lines => new Set(lines.map(line => line.id)).size === lines.length),
  subplots: z.array(subplotSchema).optional(),
  episodes: z.array(episodeSchema).refine(items => new Set(items.map(item => item.id)).size === items.length).optional(),
});

export type Story = z.infer<typeof storySchema> & { subplots: z.infer<typeof subplotSchema>[]; episodes: z.infer<typeof episodeSchema>[]; timeline: TimelineEvent[] };

function readSubplots(db:DatabaseSync, seriesId:string): Story['subplots'] {
  return db.prepare('SELECT id,title,outline,parent_ids FROM story_subplots WHERE series_id=? ORDER BY position').all(seriesId)
    .map(row=>({id:String(row.id),title:String(row.title),outline:String(row.outline),parentPlotIds:JSON.parse(String(row.parent_ids))}));
}

function readEpisodes(db:DatabaseSync, seriesId:string): NonNullable<z.infer<typeof storySchema>['episodes']> {
  return db.prepare(`SELECT e.id,e.title,e.outline,r.plot_ids,r.character_ids FROM story_episodes e
    LEFT JOIN story_episode_links r ON e.id=r.episode_id WHERE e.series_id=? ORDER BY e.position`).all(seriesId).map(row => ({
    id:String(row.id), title:String(row.title), outline:String(row.outline),
    plotlineIds:JSON.parse(String(row.plot_ids ?? '[]')), characterIds:JSON.parse(String(row.character_ids ?? '[]'))
  }));
}

export function timelineSubjects(db: DatabaseSync, scope: Scope = scopeOf(db)) {
  return db.prepare(`SELECT e.id, e.title, COALESCE(f.value,'') AS availableFrom FROM bible_entries e
    LEFT JOIN bible_fields f ON f.entry_id=e.id AND f.field_key='availableFrom'
    WHERE e.template_id IN ('figure','relic') AND e.series_id ${inList(scope.world)}`).all(...scope.world) as {id:string;title:string;availableFrom:string}[];
}

/** A timeline event and the series that owns it. Events are stored per series; a shared timeline is read as one. */
type OwnedEvent = TimelineEvent & { seriesId: string };

/** The world timeline of the given series, in one list: the first series' events first. */
export function readTimeline(db: DatabaseSync, seriesIds: string[]): OwnedEvent[] {
  const read = db.prepare('SELECT events FROM series_timeline WHERE series_id=?');
  return seriesIds.flatMap(seriesId => {
    const events: TimelineEvent[] = JSON.parse(String(read.get(seriesId)?.events ?? '[]'));
    return events.map(event => ({...event, seriesId}));
  });
}

/** The timeline a series sees: its own, plus its shared universe's when it shares the timeline. */
export function visibleTimeline(db: DatabaseSync, seriesId?: string): OwnedEvent[] {
  return readTimeline(db, scopeOf(db, seriesId).timeline);
}

/** Every event in every series: for checks that must hold whoever can see what. */
export function allTimelineEvents(db: DatabaseSync): OwnedEvent[] {
  return readTimeline(db, db.prepare('SELECT series_id FROM series_timeline').all().map(row => String(row.series_id)));
}

export function initStoryTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_story (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL, title TEXT NOT NULL, synopsis TEXT NOT NULL
    );
    INSERT OR IGNORE INTO project_story VALUES (1, 0, '', '');
    CREATE TABLE IF NOT EXISTS story_timeline (id INTEGER PRIMARY KEY CHECK(id = 1), events TEXT NOT NULL);
    INSERT OR IGNORE INTO story_timeline VALUES (1, '[]');
    CREATE TABLE IF NOT EXISTS story_plotlines (
      id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL, outline TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS story_episodes (
      id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL, outline TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS story_episode_links (
      episode_id TEXT PRIMARY KEY REFERENCES story_episodes(id) ON DELETE CASCADE,
      plot_ids TEXT NOT NULL, character_ids TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS story_subplots (
      id TEXT PRIMARY KEY, series_id TEXT NOT NULL, position INTEGER NOT NULL,
      title TEXT NOT NULL, outline TEXT NOT NULL, parent_ids TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS story_subplots_series ON story_subplots(series_id);
  `);
}

export function loadStory(db: DatabaseSync, scope: Scope = scopeOf(db)): Story {
  db.exec('BEGIN');
  try {
    const story = (db.prepare('SELECT revision, title, synopsis FROM series_story WHERE series_id = ?')
      .get(scope.seriesId) ?? { revision: 0, title: '', synopsis: '' }) as Pick<Story, 'revision' | 'title' | 'synopsis'>;
    const plotlines = db.prepare('SELECT id, title, outline FROM story_plotlines WHERE series_id = ? ORDER BY position')
      .all(scope.seriesId) as Story['plotlines'];
    const episodes = readEpisodes(db, scope.seriesId);
    const subplots = readSubplots(db, scope.seriesId);
    const timeline = readTimeline(db, scope.timeline);
    db.exec('COMMIT');
    return { ...story, plotlines, subplots, episodes, timeline };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function saveStory(db: DatabaseSync, story: z.infer<typeof storySchema>, scope: Scope = scopeOf(db)): number | null {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("INSERT OR IGNORE INTO series_story VALUES (?, 0, '', '')").run(scope.seriesId);
    const result = db.prepare(
      'UPDATE series_story SET title = ?, synopsis = ?, revision = revision + 1 WHERE series_id = ? AND revision = ?'
    ).run(story.title, story.synopsis, scope.seriesId, story.revision);
    if (!result.changes) {
      db.exec('ROLLBACK');
      log.warn('story.conflict', { seriesId: scope.seriesId, revision: story.revision });
      return null;
    }
    // An event stays with the series that made it; a new one belongs to the series saving it
    const previousTimeline = readTimeline(db, scope.timeline);
    const oldEvents = new Map(previousTimeline.map(e => [e.id,e]));
    const timeline: OwnedEvent[] = story.timeline?.map(e => ({seriesId: scope.seriesId, ...oldEvents.get(e.id), ...e})) ?? previousTimeline;
    const previousEpisodes = readEpisodes(db, scope.seriesId);
    const oldEpisodes = new Map(previousEpisodes.map(e => [e.id,e]));
    const episodes = (story.episodes ?? previousEpisodes).map(e => ({...oldEpisodes.get(e.id), ...e}));
    const plotIds = new Set(story.plotlines.map(p => p.id));
    const oldSubplots = readSubplots(db, scope.seriesId);
    const subplots = story.subplots ?? oldSubplots;
    for (const subplot of subplots) {
      if (subplot.parentPlotIds.some(id=>id!=='main' && !story.plotlines.some(p=>p.id===id)))
        throw new TRPCError({code:'BAD_REQUEST',message:'Choose an existing parent plot for “'+subplot.title+'”.'});
      if (plotIds.has(subplot.id)) throw new TRPCError({code:'BAD_REQUEST',message:'Each plot and subplot needs its own ID.'});
      plotIds.add(subplot.id);
    }
    const removedSubplots = new Set(oldSubplots.filter(s=>!plotIds.has(s.id)).map(s=>s.id));
    if (timeline.some(event=>event.plots.some(id=>removedSubplots.has(id))))
      throw new TRPCError({code:'BAD_REQUEST',message:'Detach the subplot from its timeline events before removing it.'});
    const people = new Set(db.prepare(`SELECT id FROM bible_entries WHERE template_id='figure' AND series_id ${inList(scope.world)}`)
      .all(...scope.world).map(r => String(r.id)));
    for (const e of episodes) {
      if (plotIds.has(e.id)) throw new TRPCError({code:'BAD_REQUEST',message:'Episodes and plotlines must have distinct IDs.'});
      if (e.plotlineIds?.some(id => !plotIds.has(id)) || e.characterIds?.some(id => !people.has(id)))
        throw new TRPCError({code:'BAD_REQUEST',message:'Remove missing plotline or character links from “' + e.title + '” before saving.'});
    }
    const linkedHistory = db.prepare(`SELECT e.title, f.value FROM bible_entries e JOIN bible_fields f ON f.entry_id=e.id
      WHERE f.value<>'' AND e.series_id ${inList(scope.timeline)} AND ((e.template_id='event' AND e.status='Canon' AND f.field_key='worldEventId')
        OR (e.template_id IN ('figure','relic') AND f.field_key='availableFrom'))`).all(...scope.timeline);
    for (const history of linkedHistory) {
      if (!timeline.some(e => e.id === history.value && e.status === 'Canon'))
        throw new TRPCError({code:'BAD_REQUEST', message:'“' + history.title + '” still requires its canon World Timeline event.'});
    }
    const retainedEvents = new Set(timeline.map(event => event.id));
    const removedEvents = previousTimeline.filter(event => !retainedEvents.has(event.id)).map(event => event.id);
    if (removedEvents.length) {
      const removed = new Set(removedEvents);
      const links = db.prepare(`SELECT e.title, f.value FROM bible_entries e JOIN bible_fields f ON e.id=f.entry_id
        WHERE e.template_id='mystery' AND f.field_key IN ('clueBeat','laterClues','revealBeat') AND f.value<>''`).all();
      const linked = links.find(row=>linkedEventIds(String(row.value)).some(id=>removed.has(id)));
      if (linked) throw new TRPCError({code:'BAD_REQUEST',message:'Unlink the timeline event from “'+linked.title+'” before removing it.'});
    }
    if (timeline.length) {
      const subjects = timelineSubjects(db, scope);
      const canon = timeline.filter(e => e.status === 'Canon');
      // On a shared timeline, events may hang off the other series' plotlines and episodes too
      const others = scope.timeline.slice(1);
      const shared = others.length ? db.prepare(`SELECT id, title FROM story_plotlines WHERE series_id ${inList(others)}
        UNION ALL SELECT id, title FROM story_subplots WHERE series_id ${inList(others)}
        UNION ALL SELECT id, title FROM story_episodes WHERE series_id ${inList(others)}`).all(...others, ...others, ...others) as {id:string;title:string}[] : [];
      const issues = checkContinuity(canon, [...story.plotlines, ...subplots, ...episodes, ...shared], subjects);
      if (issues.length) {
        const first = issues[0];
        throw new TRPCError({code:'BAD_REQUEST', message: (canon.find(e => e.id === first.events[0])?.title ?? 'World timeline') + ' — ' + first.message});
      }
    }
    db.prepare('DELETE FROM story_plotlines WHERE series_id = ?').run(scope.seriesId);
    if (story.timeline !== undefined) {
      const put = db.prepare('INSERT INTO series_timeline VALUES (?, ?) ON CONFLICT(series_id) DO UPDATE SET events=excluded.events');
      for (const seriesId of scope.timeline) {
        put.run(seriesId, JSON.stringify(timeline.filter(e => e.seriesId === seriesId).map(({seriesId: _owner, ...event}) => event)));
      }
    }
    const insert = db.prepare('INSERT INTO story_plotlines (id, position, title, outline, series_id) VALUES (?, ?, ?, ?, ?)');
    story.plotlines.forEach((line, position) => insert.run(line.id, position, line.title, line.outline, scope.seriesId));
    if (story.subplots) {
      db.prepare('DELETE FROM story_subplots WHERE series_id=?').run(scope.seriesId);
      const put = db.prepare('INSERT INTO story_subplots (id,series_id,position,title,outline,parent_ids) VALUES (?,?,?,?,?,?)');
      subplots.forEach((s,i)=>put.run(s.id,scope.seriesId,i,s.title,s.outline,JSON.stringify(s.parentPlotIds)));
    }
    if (story.episodes) {
      db.prepare('DELETE FROM story_episodes WHERE series_id = ?').run(scope.seriesId);
      const insertEpisode = db.prepare('INSERT INTO story_episodes (id, position, title, outline, series_id) VALUES (?, ?, ?, ?, ?)');
      const link = db.prepare('INSERT INTO story_episode_links VALUES (?,?,?)');
      episodes.forEach((item, position) => {
        insertEpisode.run(item.id, position, item.title, item.outline, scope.seriesId);
        link.run(item.id, JSON.stringify(item.plotlineIds ?? []), JSON.stringify(item.characterIds ?? []));
      });
      // Scenes of an episode that was just removed stay, in no episode
      detachScenesFromMissingEpisodes(db, scope.seriesId);
    }
    db.exec('COMMIT');
    log.info('story.saved', {
      seriesId: scope.seriesId,
      revision: story.revision + 1,
      plotlines: story.plotlines.length,
      subplots: subplots.length,
      episodes: episodes.length,
      timelineEvents: timeline.length,
    });
    return story.revision + 1;
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof TRPCError) log.warn('story.save.refused', { seriesId: scope.seriesId }, error);
    else log.error('story.save.failed', error, { seriesId: scope.seriesId });
    throw error;
  }
}
