import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Redirect DB, settings, and logs to a throwaway folder BEFORE loading server modules.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'shot-layers-test-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(DATA, 'studio-settings.json');
process.env.ANIMEFLUX_DB_PATH = path.join(DATA, 'animeflux.sqlite');
process.env.ANIMEFLUX_LOG_LEVEL = 'info';

const { initLogs, logsDir } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIMEFLUX_DB_PATH, source: 'server' });
const { AnimeFluxDB } = await import('../../server/db');
const { createSamuraiDuelShot } = await import('../../src/core/samuraiDuel');
const { SHOT_LAYER_NAMES } = await import('../../src/core/types');
const { renderShotPreviewFrames, resolveShotLayerVisibility } = await import('../../server/headlessViewport');
const { visualQaModule } = await import('../../mcp/tools/visualQa');

const openDbs: InstanceType<typeof AnimeFluxDB>[] = [];

after(() => {
  for (const db of openDbs) {
    try {
      db.raw.close();
    } catch {
      // ignore
    }
  }
  if (path.basename(TMP).startsWith('shot-layers-test-')) {
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch {
      // ignore if Windows holds a handle briefly
    }
  }
});

/** Creates a deterministic 2-actor + 2-foreground-prop shot with held katanas visible in frame. */
function buildTestLayerShot() {
  const shot = createSamuraiDuelShot();
  // Keep 2 clearly visible foreground stage props in frame alongside both samurai
  shot.stageProps = [
    {
      id: 'prop-pillar-left',
      kind: 'pillar',
      label: 'Stone Pillar Left',
      position: [-1.4, 0, -1.2],
      rotationYDeg: 0,
      scale: [1.2, 2.4, 1.2],
      color: '#64748b',
    },
    {
      id: 'prop-crate-right',
      kind: 'crate',
      label: 'Wooden Supply Crate',
      position: [1.5, 0, -0.8],
      rotationYDeg: 15,
      scale: [1.1, 1.1, 1.1],
      color: '#92400e',
    },
  ];
  return shot;
}

function byteDiffCount(aBase64: string, bBase64: string): number {
  const a = Buffer.from(aBase64, 'base64');
  const b = Buffer.from(bBase64, 'base64');
  const minLen = Math.min(a.length, b.length);
  let diff = Math.abs(a.length - b.length);
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
}

function decimalPlaces(n: number): number {
  const s = String(n);
  const idx = s.indexOf('.');
  return idx === -1 ? 0 : s.length - idx - 1;
}

test('hideLayers: ["actors"] hides actor meshes, updates image bytes & telemetry', async () => {
  const shot = buildTestLayerShot();
  const full = await renderShotPreviewFrames(shot, {
    shotId: 'test-hide-actors',
    times: [1.0],
    passMode: 'guide',
    width: 320,
  });
  const noActors = await renderShotPreviewFrames(shot, {
    shotId: 'test-hide-actors',
    times: [1.0],
    passMode: 'guide',
    width: 320,
    layers: { hideLayers: ['actors'] },
  });

  assert.deepEqual(full.activeLayers.hiddenLayers, []);
  assert.equal(full.activeLayers.visibleLayers.length, SHOT_LAYER_NAMES.length);
  assert.ok(noActors.activeLayers.hiddenLayers.includes('actors'));
  assert.deepEqual(noActors.activeLayers.visibleActorIds, []);
  assert.deepEqual(
    noActors.activeLayers.hiddenActorIds.sort(),
    shot.actors.map((a) => a.character.id).sort()
  );

  for (const pos of noActors.frames[0].actorScreenPositions) {
    assert.equal(pos.layerHidden, true);
    assert.equal(pos.visible, false);
  }

  assert.ok(
    byteDiffCount(full.imageBase64, noActors.imageBase64) > 200,
    'Hiding actors must measurably change rendered image bytes'
  );
});

test('onlyActors isolates a single actor by id or case-insensitive name', async () => {
  const shot = buildTestLayerShot();
  const actor1 = shot.actors[0];
  const actor2 = shot.actors[1];

  const full = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
  });
  const soloById = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
    layers: { onlyActors: [actor1.character.id] },
  });
  const soloByName = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
    layers: { onlyActors: [actor1.character.name.toUpperCase()] },
  });

  assert.deepEqual(soloById.activeLayers.visibleActorIds, [actor1.character.id]);
  assert.deepEqual(soloById.activeLayers.hiddenActorIds, [actor2.character.id]);
  assert.deepEqual(soloByName.activeLayers.visibleActorIds, [actor1.character.id]);
  assert.deepEqual(soloByName.activeLayers.hiddenActorIds, [actor2.character.id]);
  assert.equal(soloById.imageBase64, soloByName.imageBase64);

  const pos1 = soloById.frames[0].actorScreenPositions.find((a) => a.actorId === actor1.character.id)!;
  const pos2 = soloById.frames[0].actorScreenPositions.find((a) => a.actorId === actor2.character.id)!;
  assert.equal(pos1.layerHidden, false);
  assert.equal(pos2.layerHidden, true);
  assert.equal(pos2.visible, false);

  assert.ok(
    byteDiffCount(full.imageBase64, soloById.imageBase64) > 100,
    'Isolating one actor must measurably differ from full render'
  );
});

test('onlyLayers: ["actors", "grid"] hides props, ground, and sky while rendering actors + grid', async () => {
  const shot = buildTestLayerShot();

  const full = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
  });
  const actorsAndGrid = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
    layers: { onlyLayers: ['actors', 'grid'] },
  });
  const actorsOnly = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
    layers: { onlyLayers: ['actors'] },
  });

  assert.deepEqual(actorsAndGrid.activeLayers.visibleLayers, ['actors', 'grid']);
  assert.ok(actorsAndGrid.activeLayers.hiddenLayers.includes('props'));
  assert.ok(actorsAndGrid.activeLayers.hiddenLayers.includes('ground'));
  assert.ok(actorsAndGrid.activeLayers.hiddenLayers.includes('sky'));
  assert.deepEqual(actorsAndGrid.activeLayers.visiblePropIds, []);
  assert.equal(actorsAndGrid.activeLayers.hiddenPropIds.length, 2);

  assert.ok(
    byteDiffCount(full.imageBase64, actorsAndGrid.imageBase64) > 200,
    'onlyLayers: ["actors", "grid"] must differ from full scene render'
  );
  assert.ok(
    byteDiffCount(actorsOnly.imageBase64, actorsAndGrid.imageBase64) > 50,
    'Grid lines must still render when ground is hidden and grid is visible'
  );
});

test('hideLayers: ["actorWeapons"] hides held weapons cleanly while keeping actor bodies visible', async () => {
  const shot = buildTestLayerShot();
  // Use a close-up cut where the held katana is clearly visible in frame
  shot.useAutoCameraCuts = true;
  shot.cameraCuts = [
    {
      id: 'cut-weapon-check',
      startTime: 0,
      endTime: shot.duration,
      presetId: 'cowboy_shot',
      targetActorId: shot.actors[0].character.id,
      actLabel: 'Weapon Check',
    },
  ];

  const withWeapons = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 360,
  });
  const withoutWeapons = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 360,
    layers: { hideLayers: ['actorWeapons'] },
  });
  const withoutActors = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 360,
    layers: { hideLayers: ['actors'] },
  });

  assert.ok(withoutWeapons.activeLayers.hiddenLayers.includes('actorWeapons'));
  assert.ok(withoutWeapons.activeLayers.visibleLayers.includes('actors'));
  assert.ok(
    byteDiffCount(withWeapons.imageBase64, withoutWeapons.imageBase64) > 10,
    'Hiding actorWeapons must measurably alter rendered pixels'
  );
  assert.ok(
    byteDiffCount(withoutWeapons.imageBase64, withoutActors.imageBase64) > 200,
    'Actor body limbs must remain visible when only actorWeapons is hidden'
  );
});

test('hideProps toggles an individual stage prop cleanly without hiding other props', async () => {
  const shot = buildTestLayerShot();
  const prop1 = shot.stageProps![0];
  const prop2 = shot.stageProps![1];

  const full = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
  });
  const hiddenProp1 = await renderShotPreviewFrames(shot, {
    times: [1.0],
    passMode: 'guide',
    width: 320,
    layers: { hideProps: [prop1.id] },
  });

  assert.deepEqual(hiddenProp1.activeLayers.hiddenPropIds, [prop1.id]);
  assert.deepEqual(hiddenProp1.activeLayers.visiblePropIds, [prop2.id]);
  assert.ok(
    byteDiffCount(full.imageBase64, hiddenProp1.imageBase64) > 50,
    'Hiding a foreground stage prop must measurably change rendered image bytes'
  );
});

test('resolveShotLayerVisibility precedence, reset behavior, uniform telemetry precision, and MCP tools', async () => {
  const shot = buildTestLayerShot();
  const actor1 = shot.actors[0];
  const actor2 = shot.actors[1];
  const prop1 = shot.stageProps![0];
  const prop2 = shot.stageProps![1];

  // Persisted hidden layers + actors + props
  shot.layerVisibility = {
    hiddenLayers: ['sky', 'grid'],
    hiddenActorIds: [actor2.character.id],
    hiddenPropIds: [prop1.id],
  };

  const persistedOnly = resolveShotLayerVisibility(shot);
  assert.deepEqual(persistedOnly.hiddenLayers, ['sky', 'grid']);
  assert.deepEqual(persistedOnly.visibleActorIds, [actor1.character.id]);
  assert.deepEqual(persistedOnly.hiddenActorIds, [actor2.character.id]);
  assert.deepEqual(persistedOnly.visiblePropIds, [prop2.id]);
  assert.deepEqual(persistedOnly.hiddenPropIds, [prop1.id]);

  // Override precedence: onlyLayers overrides persisted hiddenLayers without mutating shot
  const isolated = resolveShotLayerVisibility(shot, {
    onlyLayers: ['sky', 'actors'],
    onlyActors: [actor2.character.name],
    onlyProps: [prop1.label],
  });
  assert.deepEqual(isolated.visibleLayers, ['actors', 'sky']);
  assert.ok(isolated.hiddenLayers.includes('ground'));
  assert.deepEqual(isolated.visibleActorIds, [actor2.character.id]);
  assert.deepEqual(isolated.hiddenActorIds, [actor1.character.id]);
  // props layer is hidden by onlyLayers, so all props are effectively hidden
  assert.deepEqual(isolated.visiblePropIds, []);
  // Ensure shot.layerVisibility was NOT mutated
  assert.deepEqual(shot.layerVisibility.hiddenLayers, ['sky', 'grid']);
  assert.deepEqual(shot.layerVisibility.hiddenActorIds, [actor2.character.id]);

  // Uniform 4-decimal precision on time & actorScreenPositions + 2-decimal on lens/roll
  const preview = await renderShotPreviewFrames(shot, {
    shotId: 'precision-shot',
    times: [1.123456789],
    passMode: 'guide',
    width: 240,
  });
  const frame = preview.frames[0];
  assert.equal(frame.time, 1.1235);
  assert.ok(decimalPlaces(frame.time) <= 4);
  assert.ok(decimalPlaces(frame.cameraLensMm) <= 2);
  assert.ok(decimalPlaces(frame.cameraRollDeg) <= 2);

  for (const pos of frame.actorScreenPositions) {
    for (const pt of [pos.head, pos.hips, pos.leftHand, pos.rightHand]) {
      assert.ok(decimalPlaces(pt.x) <= 4, `x precision > 4: ${pt.x}`);
      assert.ok(decimalPlaces(pt.y) <= 4, `y precision > 4: ${pt.y}`);
      assert.ok(decimalPlaces(pt.depth) <= 4, `depth precision > 4: ${pt.depth}`);
    }
    if (pos.bounds) {
      assert.ok(decimalPlaces(pos.bounds.minX) <= 4);
      assert.ok(decimalPlaces(pos.bounds.minY) <= 4);
      assert.ok(decimalPlaces(pos.bounds.maxX) <= 4);
      assert.ok(decimalPlaces(pos.bounds.maxY) <= 4);
    }
  }

  // Verify structured log recorded viewport.preview
  const logFiles = fs.readdirSync(logsDir()).filter((f) => f.endsWith('.jsonl'));
  assert.ok(logFiles.length > 0, 'Expected structured log jsonl file');
  const logLines = fs
    .readFileSync(path.join(logsDir(), logFiles[logFiles.length - 1]), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown>; durationMs?: number });
  const previewLog = logLines.find((e) => e.event === 'viewport.preview' && e.data?.shotId === 'precision-shot');
  assert.ok(previewLog, 'Expected viewport.preview log entry');
  assert.equal(typeof previewLog.durationMs, 'number');
  assert.equal(previewLog.data?.frameCount, 1);
  assert.equal(previewLog.data?.hiddenActorCount, 1);
  assert.equal(previewLog.data?.hiddenPropCount, 1);

  // Verify MCP tools get_shot_layers and set_shot_layer_visibility + reset persistence
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }> }>>();
  const fakeServer = {
    registerTool(name: string, _cfg: unknown, handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }> }>) {
      tools.set(name, handler);
    },
  };
  const db = new AnimeFluxDB(process.env.ANIMEFLUX_DB_PATH!);
  openDbs.push(db);
  visualQaModule.register(fakeServer as never, { db });

  assert.ok(tools.has('get_shot_layers'));
  assert.ok(tools.has('set_shot_layer_visibility'));

  const shotId = `layer-mcp-${crypto.randomBytes(4).toString('hex')}`;
  db.saveShot(shotId, buildTestLayerShot());

  const initialRes = await tools.get('get_shot_layers')!({ shotId });
  const initialJson = JSON.parse(initialRes.content[0].text!);
  assert.deepEqual(initialJson.hiddenLayers, []);
  assert.equal(initialJson.actors.length, 2);
  assert.equal(initialJson.props.length, 2);

  const setRes = await tools.get('set_shot_layer_visibility')!({
    shotId,
    hideLayers: ['sky', 'grid'],
    onlyActors: [actor1.character.id],
    hideProps: [prop1.id],
  });
  const setJson = JSON.parse(setRes.content[0].text!);
  assert.equal(setJson.ok, true);
  assert.deepEqual(setJson.hiddenLayers, ['sky', 'grid']);
  assert.equal(setJson.actors.find((a: { id: string }) => a.id === actor1.character.id).visible, true);
  assert.equal(setJson.actors.find((a: { id: string }) => a.id === actor2.character.id).visible, false);
  assert.equal(setJson.props.find((p: { id: string }) => p.id === prop1.id).visible, false);
  assert.equal(setJson.props.find((p: { id: string }) => p.id === prop2.id).visible, true);

  // Verify reset restores everything cleanly in SQLite
  const resetRes = await tools.get('set_shot_layer_visibility')!({
    shotId,
    reset: true,
  });
  const resetJson = JSON.parse(resetRes.content[0].text!);
  assert.equal(resetJson.ok, true);
  assert.deepEqual(resetJson.hiddenLayers, []);
  assert.equal(resetJson.visibleLayers.length, SHOT_LAYER_NAMES.length);
  assert.equal(db.loadShot(shotId)!.layerVisibility, undefined);
});
