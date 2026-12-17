import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { pacingModule } from '../../mcp/tools/pacing';
import { AnimeFluxDB } from '../../server/db';
import {
  PACING_PRESETS,
  analyzePacingFromShots,
  analyzeSequencePacing,
  type PacingShotSpan,
} from '../../src/core/pacing';
import {
  analyzeSavedSequencePacing,
  listPacingPresets,
  setSequencePacingProfile,
} from '../../server/pacing';
import { saveCut } from '../../server/sequence';
import { blankSequence, type Sequence } from '../../src/core/sequence';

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

function shotsFromDurations(durs: number[], fps = 24): { shots: PacingShotSpan[]; totalSeconds: number } {
  let t = 0;
  const shots: PacingShotSpan[] = durs.map((d, i) => {
    const startSec = t;
    const endSec = t + d;
    t = endSec;
    return {
      index: i,
      startSec,
      endSec,
      durationSec: d,
      startFrame: Math.round(startSec * fps),
      endFrame: Math.round(endSec * fps),
      label: `Shot ${i + 1}`,
      source: 'clip',
    };
  });
  return { shots, totalSeconds: t };
}

describe('Quantitative Pacing Tracker & Pacing Rules Engine', () => {
  it('exposes 5 research-backed pacing presets with valid ASL & variance ranges', () => {
    const res = listPacingPresets();
    assert.equal(res.count, 5);
    assert.ok(PACING_PRESETS.thriller_dread.minVarianceCv >= 0.35);
    assert.ok(PACING_PRESETS.sakuga_action.maxAslSec <= 3.0);
    assert.equal(PACING_PRESETS.classic_22min_anime.targetRuntimeSec, 1320);
  });

  it('scores an organic elastic thriller sequence on_target with high variance and rising climax', () => {
    // Long dread holds (7-9s) contrasted with rapid ambush bursts (1.1-1.8s) escalating in final third
    const { shots, totalSeconds } = shotsFromDurations([
      8.5, 6.2, 4.8, 5.5, 3.2, 7.0, 2.4, 1.8, 4.2, 6.5, 2.0, 1.5, 1.2, 1.4, 2.6, 1.1, 1.3, 1.5, 4.5,
    ]);
    const analysis = analyzePacingFromShots({
      shots,
      totalSeconds,
      fps: 24,
      profile: { presetId: 'thriller_dread', targetRuntimeSec: Math.round(totalSeconds) },
    });
    assert.equal(analysis.status, 'on_target');
    assert.ok(analysis.overallPacingScore >= 85);
    assert.ok(analysis.metrics.shotLengthCv >= 0.4);
    assert.ok(analysis.tensionCurve.length >= 20);
  });

  it('detects metronome monotony, fatigue zones, dead sags, and exposition walls', () => {
    // 1. Robotic uniform 5s-5s-5s-5s-5s-5s metronome sequence
    const mono = shotsFromDurations([5.0, 5.05, 4.95, 5.0, 5.02, 4.98]);
    const monoRes = analyzePacingFromShots({
      ...mono,
      fps: 24,
      profile: { presetId: 'thriller_dread', targetRuntimeSec: 30 },
    });
    assert.ok(monoRes.violations.some((v) => v.rule === 'metronome_monotony'));
    assert.ok(monoRes.violations.some((v) => v.rule === 'low_rhythm_variance'));

    // 2. Nonstop sub-1.5s cognitive fatigue zone (>30s without Ma)
    const fatigue = shotsFromDurations(Array.from({ length: 24 }, () => 1.4));
    const fatigueRes = analyzePacingFromShots({
      ...fatigue,
      fps: 24,
      profile: { presetId: 'thriller_dread', targetRuntimeSec: 34 },
    });
    assert.ok(fatigueRes.violations.some((v) => v.rule === 'fatigue_zone'));

    // 3. Dead sag (22s silent interior shot) + Exposition wall (50s nonstop talking in 1 shot)
    const sag = shotsFromDurations([3.0, 22.0, 52.0, 3.0]);
    const speechSpans = Array.from({ length: 12 }, (_, i) => ({
      startSec: 25.5 + i * 4.2,
      endSec: 25.5 + i * 4.2 + 3.8,
      wordCount: 12,
    }));
    const sagRes = analyzePacingFromShots({
      ...sag,
      fps: 24,
      speechSpans,
      profile: { presetId: 'short_film_showcase', targetRuntimeSec: 80 },
    });
    assert.ok(sagRes.violations.some((v) => v.rule === 'dead_sag'));
    assert.ok(sagRes.violations.some((v) => v.rule === 'exposition_wall'));
  });

  it('persists pacingProfile on sequences in SQLite, computes modelReminder, and registers pacingModule MCP tools', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-pacing-test-'));
    tempDirs.push(dir);
    const db = new AnimeFluxDB(path.join(dir, 'test.sqlite'));
    openDbs.push(db);

    const seq: Sequence = {
      ...blankSequence(),
      fps: 24,
      clips: [
        { id: '11111111-1111-4111-8111-111111111111', path: 'exports/a.mp4', duration: 8, start: 0, end: 8, effect: 'none', twos: false, mute: false },
        { id: '22222222-2222-4222-8222-222222222222', path: 'exports/b.mp4', duration: 2, start: 0, end: 2, effect: 'none', twos: false, mute: false },
        { id: '33333333-3333-4333-8333-333333333333', path: 'exports/c.mp4', duration: 5, start: 0, end: 5, effect: 'none', twos: false, mute: false },
      ],
    };
    saveCut(db.raw, 0, seq);

    const updated = setSequencePacingProfile(db.raw, {
      revision: 1,
      profile: {
        presetId: 'thriller_dread',
        targetRuntimeSec: 15,
        notes: 'Keep Act A slow and claustrophobic.',
      },
    });
    assert.equal(updated.revision, 2);
    assert.equal(updated.pacingProfile?.presetId, 'thriller_dread');
    assert.equal(updated.precision.frameDurationMs, 41.6667);

    const savedAnalysis = await analyzeSavedSequencePacing(db.raw, {});
    assert.equal(savedAnalysis.analysis.profile.presetId, 'thriller_dread');
    assert.equal(savedAnalysis.analysis.modelReminder.status, 'on_target');
    assert.equal(savedAnalysis.analysis.profile.notes, 'Keep Act A slow and claustrophobic.');

    const pureCheck = analyzeSequencePacing({ ...seq, pacingProfile: updated.pacingProfile });
    assert.equal(pureCheck.metrics.aslSec, 5);

    const mcp = new McpServer({ name: 'test', version: '0.1.0' });
    assert.doesNotThrow(() => registerModules(mcp, { db }, [pacingModule]));
  });
});
