import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  adjustmentFields,
  hasFinishing,
  hasGrade,
} from '../../src/core/outputControls';
import {
  blankSequence,
  clipSchema,
  sequenceSchema,
  type CutClip,
  type Sequence,
} from '../../src/core/sequence';
import { AnimeFluxDB } from '../../server/db';
import { renderSequence } from '../../server/episodeRender';
import { initLogs } from '../../server/logger';
import {
  SATSUEI_LOOK_PRESETS,
  SATSUEI_LOOK_PRESET_IDS,
  applySatsueiLookToSequence,
  computeGradeMatchDelta,
  matchSequenceShotGrades,
  measureClipSignalStats,
  type ClipSignalStats,
} from '../../server/satsueiGrading';
import { insertEpisodeCut, loadCut } from '../../server/sequence';
import type { McpContext } from '../../mcp/registry';
import { satsueiModule } from '../../mcp/tools/satsuei';

const execFileAsync = promisify(execFile);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const adjustmentsSchema = z.object(adjustmentFields);

let tmpDbDir = '';
const tempPathsToClean: string[] = [];

function decimalPlaces(value: number): number {
  const s = String(value);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

async function runFfmpegCmd(args: string[]): Promise<void> {
  await execFileAsync('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-y', ...args], {
    windowsHide: true,
  });
}

async function makeTempExportsDir(): Promise<{ absDir: string; relDir: string }> {
  const name = `test-satsuei-${crypto.randomUUID()}`;
  const absDir = path.resolve(process.cwd(), 'exports', name);
  await fs.mkdir(absDir, { recursive: true });
  tempPathsToClean.push(absDir);
  return { absDir, relDir: `exports/${name}` };
}

async function createSyntheticClips(): Promise<{
  barsRel: string;
  darkRel: string;
}> {
  const { absDir, relDir } = await makeTempExportsDir();
  const barsAbs = path.join(absDir, 'bars.mp4');
  const darkAbs = path.join(absDir, 'dark.mp4');

  await Promise.all([
    runFfmpegCmd([
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=320x180:r=24:d=0.75',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      barsAbs,
    ]),
    runFfmpegCmd([
      '-f',
      'lavfi',
      '-i',
      'color=c=0x141828:s=320x180:r=24:d=0.75',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      darkAbs,
    ]),
  ]);

  return {
    barsRel: `${relDir}/bars.mp4`,
    darkRel: `${relDir}/dark.mp4`,
  };
}

function makeClip(n: number, relPath: string, duration = 0.75, extra: Partial<CutClip> = {}): CutClip {
  return {
    id: uuid(n),
    path: relPath,
    duration,
    start: 0,
    end: duration,
    effect: 'none',
    twos: false,
    mute: true,
    ...extra,
  };
}

before(async () => {
  tmpDbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'satsuei-test-'));
  initLogs({ dbPath: path.join(tmpDbDir, 'logs.sqlite'), source: 'server' });
});

afterEach(async () => {
  while (tempPathsToClean.length > 0) {
    const p = tempPathsToClean.pop()!;
    await fs.rm(p, { recursive: true, force: true }).catch(() => {});
  }
});

after(async () => {
  if (tmpDbDir) {
    await fs.rm(tmpDbDir, { recursive: true, force: true });
  }
});

describe('celSharpen outputControls schema & finishing helpers', () => {
  test('celSharpen validates [0, 1] bounds and updates hasFinishing / hasGrade', () => {
    assert.equal(hasFinishing({}), false);
    assert.equal(hasFinishing({ celSharpen: 0 }), false);
    assert.equal(hasGrade({ celSharpen: 0 }), false);

    assert.equal(hasFinishing({ celSharpen: 0.45 }), true);
    assert.equal(hasGrade({ celSharpen: 0.45 }), true);

    assert.equal(adjustmentsSchema.parse({ celSharpen: 0 }).celSharpen, 0);
    assert.equal(adjustmentsSchema.parse({ celSharpen: 0.6 }).celSharpen, 0.6);
    assert.equal(adjustmentsSchema.parse({ celSharpen: 1 }).celSharpen, 1);

    assert.throws(() => adjustmentsSchema.parse({ celSharpen: -0.01 }));
    assert.throws(() => adjustmentsSchema.parse({ celSharpen: 1.01 }));

    const seq = sequenceSchema.parse({
      ...blankSequence(),
      celSharpen: 0.5,
      clips: [makeClip(1, 'exports/fake.mp4', 1, { celSharpen: 0.35 })],
    });
    assert.equal(seq.celSharpen, 0.5);
    assert.equal(seq.clips[0].celSharpen, 0.35);
  });
});

describe('SATSUEI_LOOK_PRESETS library', () => {
  test('all 6 presets exist and validate cleanly against sequenceSchema and clipSchema', () => {
    const expectedIds = [
      'night_rain_ufotable',
      'golden_memory_shinkai',
      'kurosawa_steel_climax',
      'golden_dawn_finale',
      'bleak_thriller_concrete',
      'sakuga_high_contrast',
    ] as const;

    assert.equal(SATSUEI_LOOK_PRESET_IDS.length, 6);
    assert.deepEqual([...SATSUEI_LOOK_PRESET_IDS], [...expectedIds]);

    for (const id of expectedIds) {
      const preset = SATSUEI_LOOK_PRESETS[id];
      assert.ok(preset, `Missing preset ${id}`);
      assert.equal(preset.id, id);
      assert.ok(preset.description.length > 30, `${id}: description too short`);
      assert.ok(preset.bestFor.length > 20, `${id}: bestFor too short`);
      assert.ok(preset.targetAvgIre > 0 && preset.targetAvgIre <= 100);
      assert.ok(preset.targetSaturation > 0 && preset.targetSaturation <= 100);

      const parsedSeq = sequenceSchema.parse({
        ...blankSequence(),
        ...preset.adjustments,
      });
      assert.equal(parsedSeq.bloom, preset.adjustments.bloom);
      assert.equal(parsedSeq.celSharpen, preset.adjustments.celSharpen);
      assert.equal(parsedSeq.grain, preset.adjustments.grain);
      assert.equal(parsedSeq.vignette, preset.adjustments.vignette);

      const parsedClip = clipSchema.parse(
        makeClip(10, 'exports/sample.mp4', 2, preset.adjustments),
      );
      assert.equal(parsedClip.celSharpen, preset.adjustments.celSharpen);
    }
  });
});

describe('pure computeGradeMatchDelta solver', () => {
  test('bright clip gets negative brightness and dark clip gets positive brightness', () => {
    const bright: ClipSignalStats = { yAvg: 185, avgIre: 77.17, satAvg: 24, uAvg: 128, vAvg: 128 };
    const dark: ClipSignalStats = { yAvg: 30, avgIre: 6.39, satAvg: 14, uAvg: 128, vAvg: 128 };
    const target = { avgIre: 30, satAvg: 18, uAvg: 128, vAvg: 128 };

    const brightDelta = computeGradeMatchDelta(bright, target);
    const darkDelta = computeGradeMatchDelta(dark, target);

    assert.ok((brightDelta.brightness ?? 0) < -0.1, `Expected negative brightness for bright clip, got ${brightDelta.brightness}`);
    assert.ok((brightDelta.highlights ?? 0) < 0, `Expected highlight rolloff for bright clip, got ${brightDelta.highlights}`);

    assert.ok((darkDelta.brightness ?? 0) > 0.1, `Expected positive brightness for dark clip, got ${darkDelta.brightness}`);
    assert.ok((darkDelta.shadows ?? 0) > 0, `Expected shadow lift for dark clip, got ${darkDelta.shadows}`);

    adjustmentsSchema.parse(brightDelta);
    adjustmentsSchema.parse(darkDelta);
  });

  test('oversaturated clip gets lowered saturation and undersaturated clip gets boosted saturation', () => {
    const oversat: ClipSignalStats = { yAvg: 82, avgIre: 30, satAvg: 65, uAvg: 128, vAvg: 128 };
    const undersat: ClipSignalStats = { yAvg: 82, avgIre: 30, satAvg: 6, uAvg: 128, vAvg: 128 };
    const target = { avgIre: 30, satAvg: 16, uAvg: 128, vAvg: 128 };

    const oversatDelta = computeGradeMatchDelta(oversat, target);
    const undersatDelta = computeGradeMatchDelta(undersat, target);

    assert.ok((oversatDelta.saturation ?? 1) < 0.8, `Expected lowered saturation, got ${oversatDelta.saturation}`);
    assert.ok((undersatDelta.saturation ?? 1) > 1.2, `Expected boosted saturation, got ${undersatDelta.saturation}`);
  });

  test('neutral match produces neutral values and extreme inputs stay clamped to valid schema bounds with <= 4 decimals', () => {
    const neutral: ClipSignalStats = { yAvg: 82, avgIre: 30, satAvg: 16, uAvg: 128, vAvg: 128 };
    const neutralDelta = computeGradeMatchDelta(neutral, {
      avgIre: 30,
      satAvg: 16,
      uAvg: 128,
      vAvg: 128,
    });
    assert.equal(neutralDelta.brightness, 0);
    assert.equal(neutralDelta.contrast, 1);
    assert.equal(neutralDelta.saturation, 1);
    assert.equal(neutralDelta.temperature, 0);
    assert.equal(neutralDelta.tint, 0);
    assert.equal(neutralDelta.shadows, 0);
    assert.equal(neutralDelta.highlights, 0);
    assert.equal(neutralDelta.bloom, 0);
    assert.equal(neutralDelta.celSharpen, 0);

    const extremeMeasured: ClipSignalStats = {
      yAvg: 255,
      avgIre: 109,
      satAvg: 180,
      uAvg: 250,
      vAvg: 10,
    };
    const extremeTarget = { avgIre: 0, satAvg: 1, uAvg: 10, vAvg: 250 };
    const extremeDelta = computeGradeMatchDelta(extremeMeasured, extremeTarget, {
      brightness: -0.9,
      contrast: 1.9,
      saturation: 0.1,
      temperature: 0.9,
      tint: -0.9,
      shadows: -0.9,
      highlights: -0.9,
      bloom: 1.5,
      celSharpen: 1.5,
      grain: -0.5,
      vignette: 2,
    });

    const parsed = adjustmentsSchema.parse(extremeDelta);
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number') {
        assert.ok(decimalPlaces(v) <= 4, `${k}=${v} exceeded 4 decimals`);
      }
    }
  });
});

describe('FFmpeg measureClipSignalStats, matchSequenceShotGrades, and celSharpen render', () => {
  test('measureClipSignalStats measures synthetic color-bars vs dark clip at 0.01 precision', async () => {
    const { barsRel, darkRel } = await createSyntheticClips();

    const barsStats = await measureClipSignalStats(barsRel, 0, 0.75);
    const darkStats = await measureClipSignalStats(darkRel, 0, 0.75);

    assert.ok(barsStats.yAvg > darkStats.yAvg + 50, `Expected bars yAvg (${barsStats.yAvg}) >> dark (${darkStats.yAvg})`);
    assert.ok(barsStats.avgIre > darkStats.avgIre + 25, `Expected bars avgIre (${barsStats.avgIre}) >> dark (${darkStats.avgIre})`);
    assert.ok(barsStats.satAvg > darkStats.satAvg + 10, `Expected bars satAvg (${barsStats.satAvg}) >> dark (${darkStats.satAvg})`);

    for (const stat of [barsStats, darkStats]) {
      for (const val of Object.values(stat)) {
        assert.ok(Number.isFinite(val));
        assert.ok(decimalPlaces(val) <= 2, `Expected <= 2 decimals, got ${val}`);
      }
    }
  });

  test('matchSequenceShotGrades balances bright and dark clips to look preset and reference clip', async () => {
    const { barsRel, darkRel } = await createSyntheticClips();
    const seq: Sequence = {
      ...blankSequence(),
      name: 'satsuei-match-test',
      fps: 24,
      resolution: 480,
      clips: [
        makeClip(1, barsRel, 0.75, { label: 'Bright Bars' }),
        makeClip(2, darkRel, 0.75, { label: 'Dark Navy' }),
      ],
    };

    // Dry run against bleak_thriller_concrete
    const dryRes = await matchSequenceShotGrades(seq, {
      lookPresetId: 'bleak_thriller_concrete',
      applyOpticalFinish: true,
      dryRun: true,
    });
    assert.equal(dryRes.dryRun, true);
    assert.equal(dryRes.mode, 'look_preset');
    assert.equal(dryRes.updatedCount, 2);
    assert.equal(dryRes.sequence.clips[0].brightness, undefined);
    assert.equal(dryRes.precision.lumaIrePrecision, 0.01);
    assert.equal(dryRes.precision.fps, 24);

    // Apply against bleak_thriller_concrete
    const appliedRes = await matchSequenceShotGrades(seq, {
      lookPresetId: 'bleak_thriller_concrete',
      applyOpticalFinish: true,
      dryRun: false,
    });
    const [barsReport, darkReport] = appliedRes.clips;
    assert.ok((barsReport.appliedAdjustments.brightness ?? 0) < 0, 'Bright clip should get negative brightness');
    assert.ok((barsReport.appliedAdjustments.saturation ?? 1) < 1, 'High-sat color bars should be desaturated');
    assert.ok((darkReport.appliedAdjustments.brightness ?? 0) > 0, 'Dark clip should get positive brightness');
    assert.equal(appliedRes.sequence.clips[0].celSharpen, 0.5);
    assert.equal(appliedRes.sequence.clips[1].bloom, 0.18);
    assert.equal(appliedRes.sequence.clips[1].grain, 0.32);
    assert.equal(appliedRes.sequence.clips[1].vignette, 0.38);
    sequenceSchema.parse(appliedRes.sequence);

    // Reference clip mode: match bars clip to dark reference clip without optical finish
    const refRes = await matchSequenceShotGrades(seq, {
      referenceClipId: uuid(2),
      applyOpticalFinish: false,
      dryRun: false,
    });
    assert.equal(refRes.mode, 'reference_clip');
    assert.equal(refRes.referenceClipId, uuid(2));
    assert.ok((refRes.sequence.clips[0].brightness ?? 0) < -0.1);
    assert.equal(refRes.sequence.clips[1].brightness, 0);
    assert.equal(refRes.sequence.clips[0].celSharpen, 0);
  });

  test('episodeRender applyGrade renders celSharpen unsharp filter cleanly via FFmpeg', async () => {
    const { barsRel } = await createSyntheticClips();
    const seq: Sequence = sequenceSchema.parse({
      ...blankSequence(),
      name: 'cel-sharpen-render',
      fps: 24,
      resolution: 480,
      fit: 'fill',
      ...SATSUEI_LOOK_PRESETS.sakuga_high_contrast.adjustments,
      clips: [makeClip(1, barsRel, 0.5, { start: 0, end: 0.25 })],
    });

    const rendered = await renderSequence(seq, true);
    const renderedFile = path.resolve(process.cwd(), decodeURIComponent(rendered.url.replace(/^\//, '')));
    tempPathsToClean.push(renderedFile);

    const stat = await fs.stat(renderedFile);
    assert.ok(stat.size > 500, `Expected non-empty rendered MP4 with celSharpen, got ${stat.size} bytes`);
  });
});

describe('satsueiModule MCP tool registration & execution', () => {
  test('registers list_satsuei_looks, apply_satsuei_look, and match_sequence_shot_grades with metadata and revision safety', async () => {
    const { barsRel, darkRel } = await createSyntheticClips();

    const dbPath = path.join(tmpDbDir, `mcp-${crypto.randomUUID()}.sqlite`);
    const db = new AnimeFluxDB(dbPath);
    const ctx: McpContext = { db };

    type RegisteredTool = {
      config: {
        title?: string;
        description?: string;
        inputSchema?: Record<string, z.ZodTypeAny>;
        annotations?: Record<string, unknown>;
      };
      handler: (args: Record<string, unknown>) => Promise<CallToolResult>;
    };

    const tools = new Map<string, RegisteredTool>();
    const fakeServer = {
      registerTool(
        name: string,
        config: RegisteredTool['config'],
        handler: RegisteredTool['handler'],
      ) {
        tools.set(name, { config, handler });
      },
    } as unknown as McpServer;

    satsueiModule.register(fakeServer, ctx);

    assert.deepEqual(
      [...tools.keys()].sort(),
      ['apply_satsuei_look', 'list_satsuei_looks', 'match_sequence_shot_grades'],
    );

    // Every registered tool must have title, description, annotations, and described schema fields
    for (const [name, tool] of tools.entries()) {
      assert.ok(tool.config.title && tool.config.title.length > 5, `${name}: missing title`);
      assert.ok(
        tool.config.description && tool.config.description.length > 20,
        `${name}: missing description`,
      );
      assert.ok(tool.config.annotations, `${name}: missing annotations`);
      for (const [field, schema] of Object.entries(tool.config.inputSchema ?? {})) {
        assert.ok(
          schema.description && schema.description.length > 5,
          `${name}.${field}: missing .describe(...)`,
        );
      }
    }

    // 1. list_satsuei_looks
    const listRes = await tools.get('list_satsuei_looks')!.handler({});
    assert.ok(!listRes.isError);
    const listData = JSON.parse((listRes.content[0] as { text: string }).text) as {
      count: number;
      presets: Array<{ id: string }>;
      precision: { lumaIrePrecision: number };
    };
    assert.equal(listData.count, 6);
    assert.equal(listData.precision.lumaIrePrecision, 0.01);

    // Seed an episode cut with 2 real synthetic clips
    const cut = insertEpisodeCut(db.raw, {
      ...blankSequence(),
      name: 'MCP Satsuei Cut',
      fps: 24,
      clips: [makeClip(1, barsRel, 0.75), makeClip(2, darkRel, 0.75)],
    });

    // 2. apply_satsuei_look (dryRun -> real save -> stale revision rejection)
    const dryApply = await tools.get('apply_satsuei_look')!.handler({
      cutId: cut.cutId,
      revision: cut.revision,
      lookPresetId: 'night_rain_ufotable',
      dryRun: true,
    });
    assert.ok(!dryApply.isError);
    const dryApplyData = JSON.parse((dryApply.content[0] as { text: string }).text) as {
      dryRun: boolean;
      revision: number;
      precision: { fps: number };
    };
    assert.equal(dryApplyData.dryRun, true);
    assert.equal(dryApplyData.revision, cut.revision);
    assert.equal(dryApplyData.precision.fps, 24);

    const savedApply = await tools.get('apply_satsuei_look')!.handler({
      cutId: cut.cutId,
      revision: cut.revision,
      lookPresetId: 'night_rain_ufotable',
      celSharpen: 0.52,
      dryRun: false,
    });
    assert.ok(!savedApply.isError);
    const savedApplyData = JSON.parse((savedApply.content[0] as { text: string }).text) as {
      revision: number;
      appliedAdjustments: { celSharpen: number; bloom: number };
    };
    assert.equal(savedApplyData.revision, cut.revision + 1);
    assert.equal(savedApplyData.appliedAdjustments.celSharpen, 0.52);
    assert.equal(savedApplyData.appliedAdjustments.bloom, 0.28);

    const staleApply = await tools.get('apply_satsuei_look')!.handler({
      cutId: cut.cutId,
      revision: cut.revision,
      lookPresetId: 'golden_dawn_finale',
      dryRun: false,
    });
    assert.equal(staleApply.isError, true);

    // 3. match_sequence_shot_grades (real save + verify DB persisted)
    const matchRes = await tools.get('match_sequence_shot_grades')!.handler({
      cutId: cut.cutId,
      revision: savedApplyData.revision,
      lookPresetId: 'bleak_thriller_concrete',
      applyOpticalFinish: true,
      dryRun: false,
    });
    assert.ok(!matchRes.isError);
    const matchData = JSON.parse((matchRes.content[0] as { text: string }).text) as {
      revision: number;
      updatedCount: number;
      precision: { lumaIrePrecision: number };
      clips: Array<{ clipId: string; beforeAvgIre: number; targetAvgIre: number }>;
    };
    assert.equal(matchData.revision, savedApplyData.revision + 1);
    assert.equal(matchData.updatedCount, 2);
    assert.equal(matchData.precision.lumaIrePrecision, 0.01);

    const reloaded = loadCut(db.raw, cut.cutId);
    assert.equal(reloaded.revision, matchData.revision);
    assert.ok((reloaded.sequence.clips[0].brightness ?? 0) < 0);
    assert.ok((reloaded.sequence.clips[1].brightness ?? 0) > 0);
    assert.equal(reloaded.sequence.clips[0].celSharpen, 0.5);

    // Also verify pure helper applySatsueiLookToSequence rejects empty adjustments
    assert.throws(() => applySatsueiLookToSequence(reloaded.sequence, {}));

    db.close();
  });
});
