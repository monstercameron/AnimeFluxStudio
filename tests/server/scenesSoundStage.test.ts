import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { AnimeFluxDB } from '../../server/db';
import { addShotToScene, createScene, getBoard, getScene } from '../../server/scenes';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-scenes-sound-'));
const opened: AnimeFluxDB[] = [];
after(() => {
  for (const db of opened) {
    try {
      db.raw.close();
    } catch {
      // ignore if already closed
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
});

function makeDb(name: string): AnimeFluxDB {
  const db = new AnimeFluxDB(path.join(TMP, `${name}.sqlite`));
  opened.push(db);
  db.raw.exec(`
    CREATE TABLE IF NOT EXISTS video_sequences (
      series_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 0,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS episode_cuts (
      id TEXT PRIMARY KEY,
      series_id TEXT NOT NULL,
      episode_id TEXT,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  return db;
}

function makeCue(role: 'dialogue' | 'sfx' | 'music', at: number, length: number, extra: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(Math.round(at * 1000)).padStart(12, '0')}`,
    role,
    label: `${role} cue`,
    path: `assets/audio/${role}.mp3`,
    sourceDuration: length,
    at,
    sourceIn: 0,
    sourceOut: length,
    length,
    loop: false,
    fadeIn: 0,
    fadeOut: 0,
    ...extra,
  };
}

test('scene sound stage stays none with no audio tracks or cut sound cues, and completes with shot audio_tracks', () => {
  const db = makeDb('tracks');
  const scene = createScene(db, { title: 'Rainy gate' });
  const shotId = scene.shots[0].id;

  assert.equal(getScene(db.raw, scene.id).status.sound.progress, 'none');

  // Dialogue audio_tracks do not satisfy Sound stage
  db.saveAudioTrack({
    id: 'dlg-1',
    shotId,
    kind: 'dialogue',
    label: 'Line 1',
    provider: 'elevenlabs',
    voiceId: 'v1',
    characterId: null,
    textOrPrompt: 'Hold still.',
    audioUrl: '/assets/audio/dlg.mp3',
    filePath: path.join(TMP, 'dlg.mp3'),
    durationSec: 2,
    startTime: 0.5,
    volume: 1,
    createdAt: Date.now(),
  });
  assert.equal(getScene(db.raw, scene.id).status.sound.progress, 'none');

  // SFX audio_tracks mark the shot sounded
  db.saveAudioTrack({
    id: 'sfx-1',
    shotId,
    kind: 'sfx',
    label: 'Rain',
    provider: 'elevenlabs',
    voiceId: null,
    characterId: null,
    textOrPrompt: 'steady rain',
    audioUrl: '/assets/audio/rain.mp3',
    filePath: path.join(TMP, 'rain.mp3'),
    durationSec: 4,
    startTime: 0,
    volume: 0.8,
    createdAt: Date.now(),
  });
  const detail = getScene(db.raw, scene.id);
  assert.equal(detail.status.sound.progress, 'done');
  assert.equal(detail.status.sound.done, 1);
  assert.equal(detail.status.sound.total, 1);
});

test('episode_cuts non-dialogue audioCues overlapping shotId clips mark only covered shots sounded', () => {
  const db = makeDb('episode-cut');
  const scene = createScene(db, { title: 'The duel' });
  addShotToScene(db, scene.id, { title: 'Second beat' });
  const refreshed = getScene(db.raw, scene.id);
  const [shotA, shotB] = refreshed.shots.map((s) => s.id);
  const seriesId = getBoard(db.raw).seriesId;

  // Clip 1 (shotA): 0..5s, Clip 2 (shotB): 5..10s
  // Cue 1: sfx 0..5s (touches 5s boundary, does NOT overlap shotB)
  // Cue 2: dialogue 5..9s (dialogue does NOT count for Sound stage)
  // Cue 3: muted music 5..10s (muted does NOT count)
  const cutData = {
    name: 'Cut 1',
    ratio: '16:9',
    fps: 24,
    fit: 'fit',
    clips: [
      { id: '11111111-1111-4111-8111-111111111111', path: 'assets/edit-media/moved/a.mp4', shotId: shotA, duration: 5, start: 0, end: 5, effect: 'none', twos: false, mute: false },
      { id: '22222222-2222-4222-8222-222222222222', path: 'assets/edit-media/moved/b.mp4', shotId: shotB, duration: 5, start: 0, end: 5, effect: 'none', twos: false, mute: false },
    ],
    markers: [],
    layers: [],
    audioCues: [
      makeCue('sfx', 0, 5),
      makeCue('dialogue', 5, 4),
      makeCue('music', 5, 5, { mute: true }),
    ],
    buses: {},
  };

  db.raw
    .prepare('INSERT INTO episode_cuts (id, series_id, episode_id, name, revision, data, updated_at) VALUES (?, ?, NULL, ?, 1, ?, ?)')
    .run('cut-1', seriesId, 'Cut 1', JSON.stringify(cutData), Date.now());

  const partial = getScene(db.raw, scene.id);
  assert.equal(partial.status.sound.progress, 'started');
  assert.equal(partial.status.sound.done, 1);
  assert.equal(partial.status.sound.total, 2);

  // Add an unmuted music cue overlapping shotB (at 6..9s)
  cutData.audioCues.push(makeCue('music', 6, 3));
  db.raw.prepare('UPDATE episode_cuts SET revision = 2, data = ? WHERE id = ?').run(JSON.stringify(cutData), 'cut-1');

  const complete = getScene(db.raw, scene.id);
  assert.equal(complete.status.sound.progress, 'done');
  assert.equal(complete.status.sound.done, 2);
  assert.equal(complete.status.sound.total, 2);
});

test('video_sequences matches clips by render path or sceneId when checking sound coverage', () => {
  const db = makeDb('sequence-path-and-scene');
  const sceneByPath = createScene(db, { title: 'Path matched' });
  const shotPathId = sceneByPath.shots[0].id;
  const sceneById = createScene(db, { title: 'SceneId matched' });
  const seriesId = getBoard(db.raw).seriesId;

  const renderRel = `exports/${shotPathId}/render-seedance-2.5-us-1796550973155.mp4`;
  db.saveVideoRender({
    id: 'vr-1',
    shotId: shotPathId,
    backend: 'seedance-2.5-us',
    status: 'completed',
    prompt: 'test',
    guideUrl: '/exports/g.mp4',
    guidePath: path.join(TMP, 'g.mp4'),
    outputUrl: `/${renderRel}`,
    outputPath: path.join(TMP, renderRel),
    workflowPath: null,
    draftId: null,
    resolution: '720p',
    durationSec: 6,
    estimatedCostUsd: 0.5,
    actualCostUsd: 0.5,
    createdAt: Date.now(),
  });

  const seqData = {
    name: 'Series cut',
    ratio: '16:9',
    fps: 24,
    fit: 'fit',
    clips: [
      // No shotId on clip: matches shotPathId via video_renders.output_path
      { id: '33333333-3333-4333-8333-333333333333', path: renderRel, duration: 6, start: 0, end: 6, effect: 'none', twos: false, mute: false },
      // No shotId on clip: matches sceneById via clip.sceneId
      { id: '44444444-4444-4444-8444-444444444444', path: 'assets/edit-media/custom-recut.mp4', sceneId: sceneById.id, duration: 4, start: 0, end: 4, effect: 'none', twos: false, mute: false },
    ],
    markers: [],
    layers: [],
    audioCues: [makeCue('music', 0, 10)],
    buses: {},
  };

  db.raw
    .prepare('INSERT INTO video_sequences (series_id, revision, data, updated_at) VALUES (?, 1, ?, ?)')
    .run(seriesId, JSON.stringify(seqData), Date.now());

  assert.equal(getScene(db.raw, sceneByPath.id).status.sound.progress, 'done');
  assert.equal(getScene(db.raw, sceneById.id).status.sound.progress, 'done');
});
