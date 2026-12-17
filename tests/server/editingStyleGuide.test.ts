import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { editingStyleGuideModule } from '../../mcp/tools/editingStyleGuide';
import { shotsModule } from '../../mcp/tools/shots';
import { scenesModule } from '../../mcp/tools/scenes';
import { registerResources } from '../../mcp/resources';
import { AnimeFluxDB } from '../../server/db';
import {
  MURCH_RULE_OF_SIX,
  VIDEO_EDITING_STRATEGIES,
  compactShotEditingGuidance,
  inferShotIntent,
  recommendShotEditingStrategies,
} from '../../server/editingStyleGuide';

const tempDirs: string[] = [];
const openDbs: AnimeFluxDB[] = [];

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.raw.close();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Human-Audience Video Editing Style Guide & 1–5 Shot Strategies', () => {
  it('encodes Walter Murch Rule of Six totaling 100% and a rich library of strategies', () => {
    const totalPct = MURCH_RULE_OF_SIX.reduce((sum, r) => sum + r.weightPct, 0);
    assert.equal(totalPct, 100);
    assert.equal(MURCH_RULE_OF_SIX[0].principle, 'Emotion');
    assert.ok(VIDEO_EDITING_STRATEGIES.length >= 10);
  });

  it('infers shot intent accurately from titles and descriptions', () => {
    assert.equal(inferShotIntent({ title: 'Boxing alley ambush against a Breaker' }), 'action_fight');
    assert.equal(inferShotIntent({ title: 'Ten summers ago at the dojo' }), 'flashback_memory');
    assert.equal(inferShotIntent({ title: 'Final goodbye at dawn' }), 'emotional_climax');
    assert.equal(inferShotIntent({ title: 'Emergency sirens in the dark hallway' }), 'suspense_thriller');
    assert.equal(inferShotIntent({ title: 'Quiet conversation', hasDialogue: true, actorCount: 2 }), 'dialogue_drama');
  });

  it('returns 1–5 ranked optimal strategies tailored to fight, dialogue, and flashback contexts', () => {
    const fight = recommendShotEditingStrategies({
      title: 'Katana Clash in the Rain',
      durationSec: 16,
      actorCount: 2,
      maxStrategies: 5,
    });
    assert.equal(fight.detectedIntent, 'action_fight');
    assert.equal(fight.strategies.length, 5);
    assert.ok(fight.strategies.some((s) => s.id === 'three-beat-anime-escalation'));
    assert.ok(fight.strategies.some((s) => s.id === 'eye-trace-and-scale-contrast'));

    const dialogue = recommendShotEditingStrategies({
      intent: 'dialogue_drama',
      hasDialogue: true,
      actorCount: 2,
      maxStrategies: 3,
    });
    assert.equal(dialogue.strategies.length, 3);
    assert.equal(dialogue.strategies[0].id, 'murch-emotion-and-reaction-first');
    assert.ok(dialogue.strategies.some((s) => s.id === 'audio-leads-picture-jl-cuts'));

    const compact = compactShotEditingGuidance({
      title: 'Dawn silence at the temple gate',
      maxStrategies: 2,
    });
    assert.equal(compact.intent, 'establishing_atmosphere');
    assert.equal(compact.strategies.length, 2);
    assert.ok(compact.strategies[0].whyForAudience.length > 20);
  });

  it('registers editingStyleGuideModule, shotsModule, scenesModule, and resources cleanly on McpServer', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-guide-test-'));
    tempDirs.push(dir);
    const db = new AnimeFluxDB(path.join(dir, 'test.sqlite'));
    openDbs.push(db);

    const mcp = new McpServer({ name: 'test', version: '0.1.0' });
    assert.doesNotThrow(() => {
      registerModules(mcp, { db }, [editingStyleGuideModule, shotsModule, scenesModule]);
      registerResources(mcp, { db });
    });
  });
});
