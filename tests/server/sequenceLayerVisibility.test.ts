import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  blankSequence,
  layerContent,
  sequenceSchema,
  type CutLayer,
  type Sequence,
} from '../../src/core/sequence';
import { composeLayers } from '../../server/sequenceLayers';
import { AnimeFluxDB } from '../../server/db';
import { initLogs } from '../../server/logger';
import { insertEpisodeCut, loadCut } from '../../server/sequence';
import { sequenceModule } from '../../mcp/tools/sequence';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let tmpDir = '';

before(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anime-layer-vis-'));
  initLogs({ dbPath: path.join(tmpDir, 'test.sqlite'), source: 'server' });
});

after(async () => {
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

function makeSequence(layers: CutLayer[]): Sequence {
  return {
    ...blankSequence(),
    name: 'visibility-test',
    fps: 24,
    layers,
  };
}

test('layerContent and sequenceSchema parse hidden: true, hidden: false, and omitted hidden', () => {
  const cases = [
    { kind: 'title' as const, start: 0, end: 2, text: 'Episode 1', hidden: true },
    { kind: 'subtitle' as const, start: 0.5, end: 2.5, text: 'Hello world', hidden: false },
    { kind: 'image' as const, start: 1, end: 3, path: 'assets/logo.png' },
    { kind: 'video' as const, start: 1.5, end: 4, path: 'assets/fx.mp4', hidden: true },
  ];

  const parsedContents = cases.map((c) => layerContent.parse(c));
  assert.equal(parsedContents[0].hidden, true);
  assert.equal(parsedContents[1].hidden, false);
  assert.equal(parsedContents[2].hidden, undefined);
  assert.equal(parsedContents[3].hidden, true);

  const seq = sequenceSchema.parse({
    ...blankSequence(),
    layers: parsedContents.map((c, idx) => ({ ...c, id: uuid(idx + 1) })),
  });
  assert.equal(seq.layers.length, 4);
  assert.equal(seq.layers[0].hidden, true);
  assert.equal(seq.layers[1].hidden, false);
  assert.equal(seq.layers[2].hidden, undefined);
  assert.equal(seq.layers[3].hidden, true);
});

test('composeLayers skips all hidden layers and returns v unchanged with zero filters or media resolves', async () => {
  const workDir = path.join(tmpDir, 'all-hidden');
  await fs.mkdir(workDir, { recursive: true });

  const seq = makeSequence([
    { id: uuid(1), kind: 'title', start: 0, end: 2, text: 'Hidden Title', hidden: true },
    { id: uuid(2), kind: 'subtitle', start: 0.5, end: 2.5, text: 'Hidden Subtitle', hidden: true },
    { id: uuid(3), kind: 'image', start: 0, end: 3, path: 'assets/hidden-logo.png', hidden: true },
    { id: uuid(4), kind: 'video', start: 0, end: 3, path: 'assets/hidden-fx.mp4', hidden: true },
  ]);

  const args: string[] = [];
  const filters: string[] = [];
  const resolved: string[] = [];

  const outLabel = await composeLayers(
    seq,
    1280,
    720,
    workDir,
    args,
    filters,
    async (p) => {
      resolved.push(p);
      return path.join(workDir, p);
    },
    1,
  );

  assert.equal(outLabel, 'v');
  assert.equal(filters.length, 0);
  assert.equal(args.length, 0);
  assert.equal(resolved.length, 0);
  const writtenFiles = await fs.readdir(workDir);
  assert.equal(writtenFiles.length, 0);
});

test('composeLayers composes only visible layers and skips hidden title, subtitle, image, and video layers', async () => {
  const workDir = path.join(tmpDir, 'mixed');
  await fs.mkdir(workDir, { recursive: true });

  const seq = makeSequence([
    { id: uuid(10), kind: 'title', start: 0, end: 2, text: 'Visible Title' },
    { id: uuid(11), kind: 'title', start: 0, end: 2, text: 'Secret Hidden Title', hidden: true },
    { id: uuid(12), kind: 'subtitle', start: 1, end: 3, text: 'Visible Sub', hidden: false },
    { id: uuid(13), kind: 'subtitle', start: 1, end: 3, text: 'Secret Hidden Sub', hidden: true },
    { id: uuid(14), kind: 'image', start: 0.5, end: 2.5, path: 'assets/hidden-badge.png', hidden: true },
    { id: uuid(15), kind: 'image', start: 0.5, end: 2.5, path: 'assets/visible-badge.png' },
    { id: uuid(16), kind: 'video', start: 0.5, end: 2.5, path: 'assets/hidden-overlay.mp4', hidden: true },
  ]);

  const args: string[] = [];
  const filters: string[] = [];
  const resolved: Array<{ path: string; kind: 'image' | 'video' }> = [];

  const outLabel = await composeLayers(
    seq,
    1280,
    720,
    workDir,
    args,
    filters,
    async (p, kind) => {
      resolved.push({ path: p, kind });
      return path.join(workDir, path.basename(p));
    },
    1,
  );

  assert.notEqual(outLabel, 'v');
  // Only the visible image should have been resolved
  assert.deepEqual(resolved, [{ path: 'assets/visible-badge.png', kind: 'image' }]);
  assert.equal(args.filter((a) => a === '-i').length, 1);

  // Should have one ASS filter (for the two visible text layers) and one overlay filter (for the visible image)
  const assFilters = filters.filter((f) => f.includes('ass=filename='));
  const overlayFilters = filters.filter((f) => f.includes('overlay='));
  assert.equal(assFilters.length, 1);
  assert.equal(overlayFilters.length, 1);

  // Check ASS content contains visible text and excludes hidden text
  const assFiles = (await fs.readdir(workDir)).filter((f) => f.endsWith('.ass'));
  assert.equal(assFiles.length, 1);
  const assContent = await fs.readFile(path.join(workDir, assFiles[0]), 'utf8');
  assert.ok(assContent.includes('Visible Title'));
  assert.ok(assContent.includes('Visible Sub'));
  assert.ok(!assContent.includes('Secret Hidden Title'));
  assert.ok(!assContent.includes('Secret Hidden Sub'));
});

test('MCP list_sequence_layers, set_sequence_layer_visibility, and update_layer manage visibility non-destructively', async () => {
  const dbPath = path.join(tmpDir, 'mcp-vis.sqlite');
  const db = new AnimeFluxDB(dbPath);
  try {
    const tools = new Map<string, (input: Record<string, unknown>) => Promise<CallToolResult>>();
    const fakeServer = {
      registerTool(name: string, _config: unknown, cb: (input: Record<string, unknown>) => Promise<CallToolResult>) {
        tools.set(name, cb);
      },
    } as unknown as McpServer;

    sequenceModule.register(fakeServer, { db });

    const listLayers = tools.get('list_sequence_layers');
    const setVisibility = tools.get('set_sequence_layer_visibility');
    const editTimeline = tools.get('edit_episode_timeline');
    assert.ok(listLayers, 'list_sequence_layers should be registered');
    assert.ok(setVisibility, 'set_sequence_layer_visibility should be registered');
    assert.ok(editTimeline, 'edit_episode_timeline should be registered');

    const titleId = uuid(101);
    const subId = uuid(102);
    const imgId = uuid(103);
    const vidId = uuid(104);

    const initialSeq = makeSequence([
      { id: titleId, kind: 'title', start: 0.12345, end: 2.5, text: 'Opening Title' },
      { id: subId, kind: 'subtitle', start: 1.0, end: 3.33333, text: 'Line one' },
      { id: imgId, kind: 'image', start: 0.5, end: 4.0, path: 'assets/badge.png' },
      { id: vidId, kind: 'video', start: 2.0, end: 5.0, path: 'assets/sparks.mp4' },
    ]);

    const { cutId } = insertEpisodeCut(db.raw, initialSeq);

    // 1. list_sequence_layers initial state
    const listed = (await listLayers({ sequenceId: cutId })).structuredContent as Record<string, unknown>;
    assert.equal(listed.sequenceId, cutId);
    assert.equal(listed.revision, 1);
    assert.equal(listed.totalLayers, 4);
    assert.equal(listed.visibleCount, 4);
    assert.equal(listed.hiddenCount, 0);
    const listedLayers = listed.layers as Array<Record<string, unknown>>;
    assert.equal(listedLayers[0].startSeconds, 0.1235);
    assert.equal(listedLayers[1].endSeconds, 3.3333);
    assert.equal(listedLayers[2].label, 'badge.png');
    assert.equal(listedLayers[3].label, 'sparks.mp4');

    // 2. hideKinds: hide image and video overlays
    const afterHideKinds = (await setVisibility({
      sequenceId: cutId,
      hideKinds: ['image', 'video'],
    })).structuredContent as Record<string, unknown>;
    assert.equal(afterHideKinds.revision, 2);
    assert.equal(afterHideKinds.visibleCount, 2);
    assert.equal(afterHideKinds.hiddenCount, 2);

    // 3. onlyLayerIds: solo just the subtitle layer
    const afterSoloId = (await setVisibility({
      sequenceId: cutId,
      onlyLayerIds: [subId],
    })).structuredContent as Record<string, unknown>;
    assert.equal(afterSoloId.revision, 3);
    assert.equal(afterSoloId.visibleCount, 1);
    assert.equal(afterSoloId.hiddenCount, 3);
    const soloRows = afterSoloId.layers as Array<{ id: string; hidden: boolean }>;
    assert.equal(soloRows.find((r) => r.id === subId)?.hidden, false);
    assert.equal(soloRows.find((r) => r.id === titleId)?.hidden, true);
    assert.equal(soloRows.find((r) => r.id === imgId)?.hidden, true);
    assert.equal(soloRows.find((r) => r.id === vidId)?.hidden, true);

    // 4. onlyKinds: solo titles
    const afterSoloKind = (await setVisibility({
      sequenceId: cutId,
      onlyKinds: ['title'],
    })).structuredContent as Record<string, unknown>;
    assert.equal(afterSoloKind.revision, 4);
    assert.equal(afterSoloKind.visibleCount, 1);
    assert.equal(afterSoloKind.hiddenCount, 3);
    const soloKindRows = afterSoloKind.layers as Array<{ id: string; hidden: boolean }>;
    assert.equal(soloKindRows.find((r) => r.id === titleId)?.hidden, false);
    assert.equal(soloKindRows.find((r) => r.id === subId)?.hidden, true);

    // 5. reset: true unhides all layers cleanly
    const afterReset = (await setVisibility({
      sequenceId: cutId,
      reset: true,
    })).structuredContent as Record<string, unknown>;
    assert.equal(afterReset.revision, 5);
    assert.equal(afterReset.totalLayers, 4);
    assert.equal(afterReset.visibleCount, 4);
    assert.equal(afterReset.hiddenCount, 0);

    // Verify clean JSON persisted in DB (no stale hidden: false keys)
    const savedAfterReset = loadCut(db.raw, cutId);
    assert.equal(savedAfterReset.sequence.layers.length, 4);
    for (const l of savedAfterReset.sequence.layers) {
      assert.equal('hidden' in l, false);
    }

    // 6. edit_episode_timeline update_layer supports hidden boolean
    const editHide = (await editTimeline({
      cutId,
      revision: 5,
      operations: [{ op: 'update_layer', layer: titleId, hidden: true }],
    })).structuredContent as Record<string, unknown>;
    assert.equal(editHide.revision, 6);
    assert.equal(loadCut(db.raw, cutId).sequence.layers.find((l) => l.id === titleId)?.hidden, true);

    const editShow = (await editTimeline({
      cutId,
      revision: 6,
      operations: [{ op: 'update_layer', layer: titleId, hidden: false }],
    })).structuredContent as Record<string, unknown>;
    assert.equal(editShow.revision, 7);
    const restoredTitle = loadCut(db.raw, cutId).sequence.layers.find((l) => l.id === titleId);
    assert.ok(restoredTitle);
    assert.equal('hidden' in restoredTitle, false);
  } finally {
    db.close();
  }
});
