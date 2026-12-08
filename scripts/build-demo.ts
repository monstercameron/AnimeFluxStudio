// Builds the static demo in docs/ (the site GitHub Pages serves): the studio itself, reading a
// snapshot of this computer's project instead of a server.
//
//   npm run demo:build              the whole thing
//   npm run demo:build -- --data    recapture the data only (no media, no site build)
//   npm run demo:build -- --no-site data and media, without rebuilding the app
//
// What it does, in order:
//   1. Copies animeflux.sqlite to a temporary folder. The real project is only ever read.
//   2. Dresses the copy: one series, the finished cut as the series cut, the story outline from
//      scripts/demo-story.ts, and each shot's sound taken from the cut's sound cues.
//   3. Calls the real server code for everything the pages ask for and keeps the answers.
//   4. Removes this computer's paths and names, keeps only what the kept answers refer to, and
//      shrinks that media (video to 480p, sound to MP3, pictures to WebP) into docs/demo/media.
//   5. Builds the app with VITE_DEMO=1 into docs/ and writes 404.html so deep links open.
//
// Nothing is sent anywhere and nothing is generated. It needs ffmpeg on the PATH.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { DEMO_STORY } from './demo-story';
import { dbFileIn } from '../server/legacyName';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'docs');
const DEMO = path.join(OUT, 'demo');
const MEDIA = path.join(DEMO, 'media');
const THUMBS = path.join(DEMO, 'thumbs');
const SERIES = 'demo';
/** A cut kept beside the finished one, to show a cut has versions. */
const KEEP_CUT = /guide cut/i;
/** The one shot left without sound, so the demo shows a production with something still to do. */
const UNSOUNDED = /after the rain/i;
const ONLY_DATA = process.argv.includes('--data');
const NO_SITE = ONLY_DATA || process.argv.includes('--no-site');

const VIEW_SLOTS = ['main_portrait', 'front_full', 'action_pose', 'side_back', 'expressions'];

const say = (text: string) => console.log(`[demo] ${text}`);
const mb = (bytes: number) => (bytes / 1e6).toFixed(1) + ' MB';

const SOURCE_DB = dbFileIn(ROOT);
if (!fs.existsSync(SOURCE_DB)) {
  console.error('Run this from the studio folder, next to animeflux.sqlite.');
  process.exit(1);
}

// ---------------------------------------------------------------- 1. a copy of the project

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-demo-'));
const dbPath = path.join(tmp, 'animeflux.sqlite');
{
  const source = new DatabaseSync(SOURCE_DB, { readOnly: true });
  source.exec(`VACUUM INTO '${dbPath.replace(/'/g, "''")}'`);
  source.close();
}
// The server reads these as it loads: its own settings file, a quiet log, and no real keys
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(tmp, 'studio-settings.json');
process.env.ANIMEFLUX_KEYS_FILE = path.join(tmp, 'no-keys.env');
process.env.ANIMEFLUX_LOG_LEVEL = 'error';
const KEY_VARS = ['ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'FAL_KEY'];
for (const name of KEY_VARS) delete process.env[name];

const { AnimeFluxDB } = await import('../server/db');
const { appRouter } = await import('../server/trpcRouter');
const { runInSeries } = await import('../server/series');
const { clipFrames } = await import('../src/core/sequence');

const db = new AnimeFluxDB(dbPath);
const raw: DatabaseSync = db.raw;
const caller = appRouter.createCaller({ db }) as any;

// ---------------------------------------------------------------- 2. dress the copy

function dressCuts() {
  const cuts = raw.prepare('SELECT id, name, data, revision FROM episode_cuts WHERE series_id = ?').all(SERIES) as any[];
  const exportsOf = raw.prepare("SELECT COUNT(*) AS n FROM sequence_export_jobs WHERE cut_id = ? AND status = 'complete'");
  const finished = cuts.map((c) => ({ ...c, n: Number((exportsOf.get(c.id) as any).n) })).sort((a, b) => b.n - a.n)[0];
  if (!finished) return say('no episode cut found: the series cut is left as it is');
  const kept = cuts.filter((c) => c.id !== finished.id && KEEP_CUT.test(c.name)).map((c) => c.id as string);
  const keepList = [finished.id, ...kept].map((id) => `'${id}'`).join(',');
  raw.exec('BEGIN');
  raw.prepare(`DELETE FROM sequence_export_jobs WHERE series_id = ? AND (cut_id IS NULL OR cut_id NOT IN (${keepList}))`).run(SERIES);
  raw.prepare(`DELETE FROM cut_checkpoints WHERE series_id = ? AND cut_id NOT IN (${keepList})`).run(SERIES);
  raw.prepare(`DELETE FROM episode_cuts WHERE series_id = ? AND id NOT IN (${kept.map((id) => `'${id}'`).join(',') || "''"})`).run(SERIES);
  raw.prepare('UPDATE video_sequences SET data = ?, revision = ? WHERE series_id = ?').run(finished.data, finished.revision, SERIES);
  raw.prepare('UPDATE sequence_export_jobs SET cut_id = NULL WHERE cut_id = ?').run(finished.id);
  // Checkpoints of the series cut are kept under an empty cut id
  raw.prepare("UPDATE cut_checkpoints SET cut_id = '' WHERE cut_id = ?").run(finished.id);
  raw.exec('COMMIT');
  say(`series cut: "${finished.name}" (revision ${finished.revision}); also kept ${kept.length} other cut(s)`);
}

async function dressStory() {
  const story = await caller.loadStory();
  if (story.synopsis.trim() && story.plotlines.length) return say('story outline already written: left as it is');
  const plotIds = new Map(DEMO_STORY.plotlines.map((p) => [p.title, randomUUID()]));
  const plotlines = DEMO_STORY.plotlines.map((p) => ({ id: plotIds.get(p.title)!, title: p.title, outline: p.outline }));
  const subplots = [
    ...story.subplots,
    ...DEMO_STORY.subplots.map((s) => ({ id: randomUUID(), title: s.title, outline: s.outline, parentPlotIds: s.parents.map((t) => plotIds.get(t)!) })),
  ];
  const everyPlot = [...plotlines.map((p) => p.id), ...subplots.map((s) => s.id)];
  const timeline = story.timeline.map((event: any) => ({
    ...event,
    plots: [...new Set([...event.plots, ...(DEMO_STORY.timelinePlots[event.title] ?? []).map((t) => plotIds.get(t)!)])],
  }));
  await caller.saveStory({
    revision: story.revision,
    title: DEMO_STORY.title,
    synopsis: DEMO_STORY.synopsis,
    plotlines,
    subplots,
    episodes: story.episodes.map((e: any) => ({ ...e, plotlineIds: [...new Set([...(e.plotlineIds ?? []), ...everyPlot])] })),
    timeline,
  });
  say(`story outline written: ${plotlines.length} plots, ${subplots.length} subplots`);
}

/** Each shot's effects and music, taken from where the finished cut plays them over that shot. */
async function dressSound() {
  const { sequence } = await caller.loadSequence();
  const spans = new Map<string, { start: number; end: number }>();
  let at = 0;
  for (const clip of sequence.clips) {
    const length = clipFrames(clip, sequence.fps) / sequence.fps;
    if (clip.shotId) {
      const span = spans.get(clip.shotId);
      if (span) span.end = at + length;
      else spans.set(clip.shotId, { start: at, end: at + length });
    }
    at += length;
  }
  const shots = (await caller.listShots()).shots as any[];
  let made = 0;
  let sounded = 0;
  for (const shot of shots) {
    const span = spans.get(shot.id);
    if (!span || UNSOUNDED.test(shot.title)) continue;
    const have = (await caller.listAudioTracks({ shotId: shot.id })) as any[];
    if (have.some((t) => t.kind !== 'dialogue')) continue;
    const length = Number(shot.duration ?? span.end - span.start);
    let n = 0;
    for (const cue of sequence.audioCues) {
      if (cue.role !== 'sfx' && cue.role !== 'music') continue;
      if (cue.at >= span.end || cue.at + cue.length <= span.start) continue;
      const startTime = Math.max(0, Math.min(cue.at - span.start, length - 0.5));
      const durationSec = Math.max(0.2, Math.min(cue.length - Math.max(0, span.start - cue.at), length - startTime));
      db.saveAudioTrack({
        id: `cut-sound-${shot.id}-${n++}`,
        shotId: shot.id,
        kind: cue.role,
        characterId: null,
        label: cue.label,
        textOrPrompt: cue.label,
        provider: 'elevenlabs-sfx',
        voiceId: null,
        startTime: Number(startTime.toFixed(3)),
        durationSec: Number(durationSec.toFixed(3)),
        volume: cue.role === 'music' ? 0.5 : 0.8,
        audioUrl: '/' + cue.path,
        filePath: path.join(ROOT, cue.path),
        createdAt: Date.now() - 86_400_000,
        scriptLineId: null,
      });
      made++;
    }
    if (n) sounded++;
  }
  say(`shot sound: ${made} effects and music cues placed on ${sounded} shots`);
}

// ---------------------------------------------------------------- 3. capture

type Entry = [input: unknown, result: unknown];
const queries: Record<string, Entry[]> = {};
const writes: Record<string, unknown> = {};
const missed: string[] = [];

function procedure(name: string): (input?: unknown) => Promise<unknown> {
  let target = caller;
  for (const part of name.split('.')) target = target[part];
  return target;
}

/** Calls a read and keeps its answer. `key` is what a page's request is matched against (default: the input). */
async function capture(name: string, input?: unknown, key: unknown = input): Promise<any> {
  try {
    const result = await procedure(name)(input);
    (queries[name] ??= []).push([key ?? null, result ?? null]);
    return result;
  } catch (err) {
    missed.push(`${name} ${JSON.stringify(key ?? null).slice(0, 80)}: ${err instanceof Error ? err.message.replace(/\s+/g, ' ').slice(0, 200) : String(err)}`);
    return undefined;
  }
}

async function captureAll() {
  // The studio as a whole
  await capture('series.list');
  await capture('series.active');
  await capture('stats');
  await capture('loadStory');
  await capture('worldBible.list');
  await capture('worldBible.versions');
  await capture('scenes.version');
  await capture('scenes.breakdown');
  await capture('listCharacterVoices');
  await capture('listVoiceCatalog');
  await capture('localH3Status');
  const board = await capture('scenes.board');
  const roster = ((await capture('listRosterCharacters')) ?? []) as any[];
  const shots = ((await capture('listShots'))?.shots ?? []) as any[];

  // Settings: shown the way a set-up studio looks, with stand-in keys that were never real
  for (const name of KEY_VARS) process.env[name] = 'not-a-real-key-demo';
  await capture('studioSettings');
  await capture('voiceServiceStatus');
  for (const service of ['openai', 'fal']) await capture('serviceKeys.status', { service });
  for (const name of KEY_VARS) delete process.env[name];

  // Each shot, and the shot a page gets when it names none
  const perShot = ['loadShot', 'shotVersion', 'scenes.placeOfShot', 'listAudioTracks', 'listCharacterProfiles', 'listCharacterSheets', 'listShotReferenceImages', 'listBackgroundPlates', 'listVideoRenders', 'videoCostSummary'];
  for (const name of perShot) if (name !== 'scenes.placeOfShot') await capture(name, name === 'loadShot' || name === 'shotVersion' ? {} : undefined, null);
  for (const shot of shots) {
    for (const name of perShot) await capture(name, { shotId: shot.id });
    await capture('shotHistory', { shotId: shot.id, limit: 25 }, { shotId: shot.id });
  }
  await capture('shotHistory', { limit: 25 }, null);

  // Scenes and their lines
  const scenes = [...(board?.episodes ?? []).flatMap((e: any) => e.scenes), ...(board?.unplaced ?? [])] as any[];
  for (const scene of scenes) {
    const detail = await capture('scenes.get', { sceneId: scene.id });
    for (const line of (detail?.lines ?? []) as any[]) if (line.kind === 'dialogue') await capture('lineVoiceTakes', { lineId: line.id });
  }

  // The cast
  for (const c of roster) {
    await capture('listCharacterConcepts', { characterId: c.id });
    await capture('getCharacterEvidenceTrail', { characterId: c.id });
    const form = {
      name: c.name,
      archetype: c.archetype || undefined,
      hairDetails: c.hairDetails ?? '',
      outfitDetails: c.outfitDetails ?? '',
      animeStyle: c.animeStyle || undefined,
      proportion: c.proportion,
      hairStyle: c.hairStyle,
      rightHandProp: c.rightHandProp,
      leftHandProp: c.leftHandProp,
      showCloak: Boolean(c.showCloak),
      palette: { skin: c.skinHex, hair: c.hairHex, outfitPrimary: c.outfitPrimaryHex, outfitSecondary: c.outfitSecondaryHex, accent: c.accentHex },
    };
    await capture('buildCharacterPrompt', form, { name: c.name });
    for (const viewSlot of VIEW_SLOTS) await capture('buildConceptViewPrompt', { ...form, viewSlot }, { name: c.name, viewSlot });
  }
  // A name the demo does not know reads as the first character's prompt for that view
  for (const viewSlot of VIEW_SLOTS) {
    const first = queries.buildConceptViewPrompt?.find(([key]) => (key as any)?.viewSlot === viewSlot);
    if (first) queries.buildConceptViewPrompt.push([{ viewSlot }, first[1]]);
  }
  // Any other name typed into the form reads as the first character's prompt
  if (queries.buildCharacterPrompt?.length) queries.buildCharacterPrompt.push([null, queries.buildCharacterPrompt[0][1]]);

  // The cuts, their exports and what the editor asks about their media
  const cuts = ((await capture('listEpisodeCuts')) ?? []) as any[];
  await capture('listSequenceExports');
  const clipPaths = new Set<string>();
  const audioPaths = new Set<string>();
  for (const cut of cuts) {
    const input = cut.cutId ? { cutId: cut.cutId } : {};
    const saved = await capture('loadSequence', input);
    await capture('sequenceRevision', input);
    const jobs = ((await capture('listSequenceExports', { cutId: cut.cutId ?? null })) ?? []) as any[];
    for (const job of jobs) await capture('getSequenceExport', job.jobId);
    const sequence = saved?.sequence;
    if (!sequence) continue;
    for (const clip of sequence.clips) clipPaths.add(clip.path);
    for (const cue of sequence.audioCues) {
      audioPaths.add(cue.path);
      if (cue.role === 'dialogue') {
        const asked = { shotTrackId: cue.shotTrackId, scriptLineId: cue.scriptLineId, characterId: cue.characterId, text: cue.text };
        await capture('episodeVoiceTakes', asked);
      }
    }
    if (!cut.cutId) {
      // The level meters under the timeline ask for a reading of the mix: keep the opening half minute
      try {
        writes.analyzeEpisodeMix = await caller.analyzeEpisodeMix({ sequence, startSeconds: 0, windowSeconds: 30 });
      } catch (err) {
        missed.push(`analyzeEpisodeMix: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
      }
    }
  }
  say(`reading ${clipPaths.size} clips and ${audioPaths.size} sounds of the cuts`);
  for (const p of clipPaths) await capture('inspectClip', { path: p });
  for (const p of audioPaths) await capture('inspectAudio', { path: p });

  // The gallery and the queue: everything on disk for now, cut down in step 4
  const gallery = await capture('scanGallery');
  for (const item of (gallery?.items ?? []) as any[]) if (item.kind === 'audio' && item.origin?.seriesId === SERIES) await capture('audioGenerationSettings', { path: item.path });
  await capture('queue.version');
  const queue = await capture('queue.list', { limit: 500 }, null);
  for (const job of (queue?.jobs ?? []) as any[]) await capture('queue.get', { jobId: job.id });
}

// ---------------------------------------------------------------- 4. clean, choose and shrink

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A folder as it may be written: either kind of slash, doubled or not. */
const folderRe = (folder: string) => folder.split(/[\\/]+/).map(escapeRe).join('[\\\\/]+');
const ROOT_RE = new RegExp(folderRe(ROOT) + '[\\\\/]+([^\\s"\'<>|?*]*)', 'gi');
const TMP_RE = new RegExp(folderRe(tmp) + '[\\\\/]*', 'gi');
const HOME_RE = new RegExp(folderRe(os.homedir()), 'gi');
const USER = os.userInfo().username;

/** This computer's folders out of a text: project files become project-relative, the rest anonymous. */
function scrub(text: string): string {
  if (!/[\\/]/.test(text)) return text;
  return text
    .replace(ROOT_RE, (_all, rest: string) => rest.replace(/\\+/g, '/'))
    .replace(TMP_RE, '')
    .replace(HOME_RE, 'C:\\Users\\you');
}

function mapStrings<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, change)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapStrings(v, change);
    return out as T;
  }
  return value;
}

const VIDEO = new Set(['mp4', 'mov', 'webm', 'mkv']);
const SOUND = new Set(['wav', 'mp3', 'flac', 'ogg', 'm4a']);
const PICTURE = new Set(['png', 'jpg', 'jpeg', 'webp']);
/** Written files that are published as they are, once checked. Job files and logs never are: they name folders. */
const WRITTEN = new Set(['md', 'srt', 'vtt', 'txt']);
const shippable = (file: string) => {
  const ext = extOf(file);
  return VIDEO.has(ext) || SOUND.has(ext) || PICTURE.has(ext) || WRITTEN.has(ext);
};
const extOf = (file: string) => file.slice(file.lastIndexOf('.') + 1).toLowerCase();

/** The name a file has in the demo: the same, with the extension of what it is shrunk to. */
function shippedName(file: string): string {
  const ext = extOf(file);
  const stem = file.slice(0, file.length - ext.length - 1);
  if (SOUND.has(ext)) return stem + '.mp3';
  if (PICTURE.has(ext)) return stem + '.webp';
  if (VIDEO.has(ext)) return stem + '.mp4';
  return file;
}

const MEDIA_RE = /(\/gallery-file\/|\/gallery-thumb\/|\/)?((?:assets|exports)\/[^\s"'<>|?*#]+?\.[A-Za-z0-9]{2,5})(?=$|[\s"'<>|?*#)\]},])/g;
const onDisk = new Map<string, boolean>();
const exists = (file: string) => {
  let known = onDisk.get(file);
  if (known === undefined) {
    known = fs.existsSync(path.join(ROOT, file)) && fs.statSync(path.join(ROOT, file)).isFile();
    onDisk.set(file, known);
  }
  return known;
};
const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};
const encoded = (file: string) => file.split('/').map(encodeURIComponent).join('/');

/** Every project file a value names. With `rename`, the names are changed to the ones the demo ships. */
function mediaIn(value: unknown, found: Set<string>, rename = false): unknown {
  return mapStrings(value, (text) => {
    if (!text.includes('assets/') && !text.includes('exports/')) return text;
    return text.replace(MEDIA_RE, (all, prefix: string | undefined, token: string) => {
      const file = prefix ? decoded(token) : token;
      if (!shippable(file) || !exists(file)) return all;
      found.add(file);
      if (!rename) return all;
      return (prefix ?? '') + (prefix && prefix !== '/' ? encoded(shippedName(file)) : prefix === '/' && token !== file ? encoded(shippedName(file)) : shippedName(file));
    });
  });
}

function curate(): Set<string> {
  // This computer's paths out of everything first, so files are named one way
  for (const name of Object.keys(queries)) queries[name] = queries[name].map(([i, r]) => [mapStrings(i, scrub), mapStrings(r, scrub)] as Entry);
  for (const name of Object.keys(writes)) writes[name] = mapStrings(writes[name], scrub);

  const one = (name: string) => queries[name]?.[0]?.[1] as any;
  // One series
  const list = one('series.list');
  if (list) {
    list.series = list.series.filter((s: any) => s.id === SERIES);
    list.active = { seriesId: SERIES, changedBy: 'ui' };
    queries['series.active'] = [[null, list.active]];
  }
  // Settings: the stand-in keys came from the environment, so the notes about a keys file do not apply
  const quiet = (status: any) => {
    if (!status) return;
    status.keyFile = null;
    if ('keyFileProblem' in status) status.keyFileProblem = null;
    if ('problem' in status) status.problem = null;
  };
  quiet(one('studioSettings')?.status);
  quiet(one('voiceServiceStatus'));
  for (const [, status] of queries['serviceKeys.status'] ?? []) quiet(status);
  // The voice list was read without a key, so it lacks the account's voices. The ones the cast
  // speaks with are put back, by the names the project already holds for them.
  const catalog = one('listVoiceCatalog');
  if (catalog) {
    const listed = new Set(catalog.voices.map((v: any) => v.voiceId));
    const cast = ((one('listCharacterVoices') ?? []) as any[]).filter((v) => v.provider === 'elevenlabs' && !listed.has(v.voiceId));
    const unique = [...new Map(cast.map((v) => [v.voiceId, v])).values()];
    catalog.voices.unshift(
      ...unique.map((v) => ({ voiceId: v.voiceId, name: v.voiceName, provider: 'elevenlabs', category: 'ElevenLabs', description: 'A voice of the cast of this production.', labels: {}, previewUrl: null }))
    );
    catalog.source = 'elevenlabs-live';
    catalog.connected = true;
    catalog.problem = null;
  }
  const stats = one('stats');
  if (stats) stats.dbPath = 'animeflux.sqlite';

  // What the pages themselves need
  const LATER = new Set(['scanGallery', 'queue.list', 'queue.get', 'listSequenceExports', 'getSequenceExport', 'audioGenerationSettings']);
  const needed = new Set<string>();
  for (const [name, entries] of Object.entries(queries)) if (!LATER.has(name)) mediaIn(entries, needed);

  // Exports: the two newest finished films of the series cut, the newest of any other cut, and the
  // newest of each that did not finish
  const keptJobs = new Set<string>();
  for (const entry of queries.listSequenceExports ?? []) {
    const jobs = (entry[1] as any[]).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const perCut = new Map<string, { done: number; other: number }>();
    entry[1] = jobs.filter((job) => {
      const count = perCut.get(String(job.cutId)) ?? { done: 0, other: 0 };
      perCut.set(String(job.cutId), count);
      const done = job.status === 'complete' && job.path && exists(job.path);
      const keep = done ? count.done++ < (job.cutId ? 1 : 2) : !job.path && count.other++ < 1;
      if (keep) keptJobs.add(job.jobId);
      return keep;
    });
    mediaIn(entry[1], needed);
  }
  queries.getSequenceExport = (queries.getSequenceExport ?? []).filter(([id]) => keptJobs.has(String(id)));

  // The gallery: the series' pictures, and whatever else the pages already show
  const gallery = one('scanGallery');
  if (gallery) {
    gallery.items = gallery.items.filter((item: any) => needed.has(item.path) || (item.kind !== 'video' && item.kind !== 'audio' && item.origin?.seriesId === SERIES));
    const paths = new Set(gallery.items.map((item: any) => item.path));
    if (Array.isArray(gallery.notes)) gallery.notes = gallery.notes.filter((n: any) => paths.has(n.path));
    else if (gallery.notes && typeof gallery.notes === 'object') for (const key of Object.keys(gallery.notes)) if (!paths.has(key)) delete gallery.notes[key];
    gallery.skipped = Array.isArray(gallery.skipped) ? [] : 0;
    for (const item of gallery.items) needed.add(item.path);
    queries.audioGenerationSettings = (queries.audioGenerationSettings ?? []).filter(([input]) => paths.has((input as any).path));
  }

  // The queue: this series' jobs whose result is still in the demo, and the ones that made nothing
  const queue = one('queue.list');
  if (queue) {
    const fileOf = (job: any) => (typeof job.outputPath === 'string' ? /(?:^|\/)((?:assets|exports)\/.+)$/.exec(job.outputPath.replace(/\\/g, '/'))?.[1] : undefined);
    queue.jobs = queue.jobs
      .filter((job: any) => job.seriesId === SERIES && (job.outputPath ? needed.has(fileOf(job) ?? '') : job.status !== 'done'))
      .slice(0, 150);
    const ids = new Set(queue.jobs.map((job: any) => job.id));
    queries['queue.get'] = (queries['queue.get'] ?? []).filter(([input]) => ids.has((input as any).jobId));
  }

  // Now every name is final: collect once more over what is left, renaming to what is shipped
  const shipped = new Set<string>();
  for (const name of Object.keys(queries)) queries[name] = mediaIn(queries[name], shipped, true) as Entry[];
  for (const name of Object.keys(writes)) writes[name] = mediaIn(writes[name], shipped, true);
  return shipped;
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // -map_metadata -1: a file's tags can name the program, the folder or the person that made it
    const out = args.pop()!;
    const child = spawn('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-y', ...args, '-map_metadata', '-1', out], { windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-2).join(' ') || `ffmpeg exited with ${code}`))));
  });
}

async function shrink(file: string): Promise<void> {
  const from = path.join(ROOT, file);
  const to = path.join(MEDIA, shippedName(file));
  if (fs.existsSync(to) && fs.statSync(to).mtimeMs >= fs.statSync(from).mtimeMs) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const ext = extOf(file);
  // A finished film keeps 720 lines; takes, guides and clips are 480 at most
  const film = file.startsWith('exports/sequences/');
  if (VIDEO.has(ext)) {
    await ffmpeg(['-i', from, '-vf', `scale=-2:'min(ih,${film ? 720 : 480})'`, '-c:v', 'libx264', '-preset', 'medium', '-crf', film ? '27' : '30', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', film ? '128k' : '64k', '-movflags', '+faststart', to]);
  } else if (SOUND.has(ext)) {
    await ffmpeg(['-i', from, '-vn', '-c:a', 'libmp3lame', '-b:a', '112k', to]);
  } else if (PICTURE.has(ext)) {
    await ffmpeg(['-i', from, '-vf', "scale='min(iw,1536)':-2", '-c:v', 'libwebp', '-q:v', '80', '-frames:v', '1', to]);
  } else {
    fs.writeFileSync(to, scrub(fs.readFileSync(from, 'utf8')));
  }
}

async function thumb(file: string): Promise<void> {
  const from = path.join(ROOT, file);
  const to = path.join(THUMBS, shippedName(file) + '.jpg');
  if (fs.existsSync(to) && fs.statSync(to).mtimeMs >= fs.statSync(from).mtimeMs) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const video = VIDEO.has(extOf(file));
  await ffmpeg([...(video ? ['-ss', '1'] : []), '-i', from, '-vf', "scale='min(iw,480)':-2", '-frames:v', '1', '-q:v', '5', to]).catch(() =>
    // A clip shorter than a second has no frame at 1 s: take its first
    ffmpeg(['-i', from, '-vf', "scale='min(iw,480)':-2", '-frames:v', '1', '-q:v', '5', to])
  );
}

async function inParallel<T>(items: T[], workers: number, work: (item: T) => Promise<void>, what: string) {
  let next = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const item = items[next++];
        try {
          await work(item);
        } catch (err) {
          failed++;
          console.warn(`[demo] ${what} failed for ${String(item)}: ${err instanceof Error ? err.message : err}`);
        }
        if (next % 50 === 0) say(`${what}: ${next} of ${items.length}`);
      }
    })
  );
  if (failed) say(`${what}: ${failed} of ${items.length} failed`);
}

function sweep(folder: string, keep: Set<string>) {
  if (!fs.existsSync(folder)) return;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    if (!keep.has(path.relative(folder, full).replace(/\\/g, '/'))) fs.rmSync(full);
  }
}

function folderSize(folder: string): number {
  if (!fs.existsSync(folder)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true })) if (entry.isFile()) total += fs.statSync(path.join(entry.parentPath, entry.name)).size;
  return total;
}

/** Reads every file of the finished demo for this computer's user name, whatever kind of file it is. */
function filesMustBeClean(folder: string) {
  const names = [Buffer.from(USER, 'latin1'), Buffer.from(USER, 'utf16le')];
  const lower = names.map((n) => Buffer.from(n.toString('latin1').toLowerCase(), 'latin1'));
  const bad: string[] = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const bytes = fs.readFileSync(full);
    const text = Buffer.from(bytes.toString('latin1').toLowerCase(), 'latin1');
    if (lower.some((n) => text.includes(n))) bad.push(path.relative(ROOT, full));
  }
  if (bad.length) {
    console.error(`[demo] These files name this computer's user (${bad.length}):\n  ` + bad.slice(0, 20).join('\n  '));
    process.exit(1);
  }
}

/** Stops the build if anything that names this computer or looks like a key is about to be published. */
function mustBeClean(text: string) {
  const checks: Array<[string, RegExp]> = [
    ['this computer\'s user name', new RegExp(`\\b${escapeRe(USER)}\\b`, 'i')],
    ['a home folder', /[A-Z]:[\\/]+Users[\\/]+(?!you\b)[^\\/"]+/i],
    ['an e-mail address', /[\w.+-]+@[\w-]+\.[a-z]{2,}/i],
    ['something shaped like a key', /\b(sk-[A-Za-z0-9_-]{20,}|sk_[a-f0-9]{30,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{20,}|Bearer\s+[A-Za-z0-9._-]{20,})/],
  ];
  const problems = checks.flatMap(([what, re]) => {
    const hit = re.exec(text);
    return hit ? [`${what} near "…${text.slice(Math.max(0, hit.index - 40), hit.index + 60).replace(/\s+/g, ' ')}…"`] : [];
  });
  if (problems.length) {
    console.error('[demo] The data still holds:\n  ' + problems.join('\n  '));
    process.exit(1);
  }
}

// ---------------------------------------------------------------- 5. the site

const PAGE_NAMES = ['story', 'cast', 'scenes', 'scene', 'voices', 'voice', 'stage', 'sound', 'audio', 'characters', 'shots', 'shotlist', 'shot-list', 'breakdown', 'editor', 'queue', 'gallery', 'settings'];

/** GitHub Pages serves this for any address it has no file for; it hands the address to the front page. */
const NOT_FOUND = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="color-scheme" content="dark" />
    <title>AnimeFlux</title>
    <script>
      // A page of the studio was asked for by its address. Find the folder the site lives in (the part
      // before the page's name), remember the page, and open the front page, which goes to it.
      (function () {
        var pages = ${JSON.stringify(PAGE_NAMES)};
        var parts = location.pathname.split('/').filter(Boolean);
        var at = -1;
        for (var i = 0; i < parts.length; i++) if (pages.indexOf(parts[i].toLowerCase()) >= 0) { at = i; break; }
        if (at < 0) at = /\\.github\\.io$/.test(location.hostname) && parts.length ? 1 : 0;
        var base = '/' + parts.slice(0, at).join('/') + (at ? '/' : '');
        var wanted = '/' + parts.slice(at).join('/') + location.search + location.hash;
        try { if (wanted !== '/') sessionStorage.setItem('animeflux:demo:deep', wanted); } catch (e) {}
        location.replace(base);
      })();
    </script>
  </head>
  <body style="background:#151311;color:#cfc8ba;font-family:sans-serif;padding:32px">
    <p>Opening the studio…</p>
    <noscript>The AnimeFlux demo needs JavaScript.</noscript>
  </body>
</html>
`;

function buildSite() {
  fs.rmSync(path.join(DEMO, 'app'), { recursive: true, force: true });
  const built = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.demo.config.ts'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, VITE_DEMO: '1' },
  });
  if (built.status !== 0) {
    console.error('[demo] The site did not build.');
    process.exit(1);
  }
  fs.writeFileSync(path.join(OUT, '404.html'), NOT_FOUND);
  // Without this GitHub Pages runs the folder through Jekyll, which skips files it does not like
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
}

// ---------------------------------------------------------------- run

await runInSeries(SERIES, async () => {
  dressCuts();
  await dressStory();
  await dressSound();
  say('capturing what the pages ask for');
  await captureAll();
});
db.close?.();

const shipped = curate();
const data = { builtAt: new Date().toISOString(), series: SERIES, queries, writes };
const json = JSON.stringify(data);
mustBeClean(json);
fs.mkdirSync(DEMO, { recursive: true });
fs.writeFileSync(path.join(DEMO, 'data.json'), json);
const answers = Object.values(queries).reduce((n, list) => n + list.length, 0);
say(`data.json: ${mb(json.length)}, ${answers} answers to ${Object.keys(queries).length} kinds of question`);
if (missed.length) say(`${missed.length} question(s) had no answer:\n  ${missed.slice(0, 12).join('\n  ')}${missed.length > 12 ? '\n  …' : ''}`);

if (!ONLY_DATA) {
  const files = [...shipped].sort();
  const sourceBytes = files.reduce((n, f) => n + fs.statSync(path.join(ROOT, f)).size, 0);
  say(`shrinking ${files.length} media files (${mb(sourceBytes)} as they are)`);
  await inParallel(files, Math.max(2, Math.min(6, os.cpus().length - 2)), shrink, 'media');
  const gallery = (queries.scanGallery?.[0]?.[1] as any)?.items ?? [];
  const thumbs = files.filter((f) => gallery.some((item: any) => item.thumbUrl && shippedName(f) === item.path));
  await inParallel(thumbs, 6, thumb, 'thumbnails');
  sweep(MEDIA, new Set(files.map(shippedName)));
  sweep(THUMBS, new Set(thumbs.map((f) => shippedName(f) + '.jpg')));
  say(`media: ${mb(folderSize(MEDIA))}, thumbnails: ${mb(folderSize(THUMBS))}`);
}
if (!NO_SITE) buildSite();
filesMustBeClean(DEMO);
fs.rmSync(tmp, { recursive: true, force: true });
say(`done: ${mb(folderSize(DEMO))} in docs/demo. Open it with: npm run demo:preview`);
process.exit(0);
