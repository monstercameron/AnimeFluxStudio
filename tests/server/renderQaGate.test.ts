import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

// Redirect DB, settings, and logs to a throwaway folder BEFORE loading server modules.
const ENV_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'render-qa-gate-env-'));
const ENV_DATA = path.join(ENV_TMP, 'data');
fs.mkdirSync(ENV_DATA, { recursive: true });
process.env.USERPROFILE = ENV_TMP;
process.env.HOME = ENV_TMP;
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(ENV_DATA, 'studio-settings.json');
process.env.ANIMEFLUX_DB_PATH = path.join(ENV_DATA, 'animeflux.sqlite');
process.env.ANIMEFLUX_LOG_LEVEL = 'error';

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIMEFLUX_DB_PATH, source: 'server' });

const { AnimeFluxDB } = await import('../../server/db');
const { runFfmpeg } = await import('../../server/videoExporter');
const { saveMediaTranscript } = await import('../../server/transcript');
const { groupWordsIntoSegments } = await import('../../src/core/transcript');
const { registerModules } = await import('../../mcp/registry');
const { renderQaGateModule } = await import('../../mcp/tools/renderQaGate');
const {
  auditV2vTake,
  measureImageStyleFingerprint,
  scoreScriptFidelity,
  scoreStyleDrift,
} = await import('../../server/renderQaGate');

const EXPORTS_ROOT = path.resolve(process.cwd(), 'exports');
const CREATED_EXPORTS = !fs.existsSync(EXPORTS_ROOT);

const openDbs: InstanceType<typeof AnimeFluxDB>[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  // Always close SQLite handles BEFORE removing temp folders on Windows.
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

after(() => {
  if (CREATED_EXPORTS) {
    try {
      fs.rmdirSync(EXPORTS_ROOT);
    } catch {
      // Leave if non-empty
    }
  }
  if (path.basename(ENV_TMP).startsWith('render-qa-gate-env-')) {
    fs.rmSync(ENV_TMP, { recursive: true, force: true });
  }
});

function createTestDb(): InstanceType<typeof AnimeFluxDB> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-qa-gate-db-'));
  tempDirs.push(dir);
  const db = new AnimeFluxDB(path.join(dir, 'test.sqlite'));
  openDbs.push(db);
  return db;
}

function createExportsFixtureDir(): string {
  const dir = path.join(EXPORTS_ROOT, `test-render-qa-gate-${crypto.randomUUID()}`);
  fs.mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

function toRelPosix(absPath: string): string {
  return path.relative(process.cwd(), absPath).split(path.sep).join('/');
}

describe('Render QA Gate (audit_v2v_take)', () => {
  it('scoreScriptFidelity handles empty lines, exact match, minor typo warning, and major garbled failure', () => {
    const unchecked = scoreScriptFidelity([], 'Some random speech');
    assert.equal(unchecked.status, 'not_checked');
    assert.equal(unchecked.expectedWordCount, 0);

    const exact = scoreScriptFidelity(
      ['Your stance is too low!', "Don't wait too long."],
      'your stance is too low dont wait too long'
    );
    assert.equal(exact.status, 'pass');
    assert.equal(exact.wordRecall, 1);
    assert.equal(exact.orderedMatchRatio, 1);
    assert.equal(exact.fidelityScore, 1);
    assert.deepEqual(exact.missingWords, []);

    // 1 of 5 words garbled -> 0.80 recall / 0.80 LCS -> warn (0.65..0.85)
    const warn = scoreScriptFidelity(
      ['Your stance is too low.'],
      'Your dance is too low.'
    );
    assert.equal(warn.status, 'warn');
    assert.equal(warn.wordRecall, 0.8);
    assert.equal(warn.orderedMatchRatio, 0.8);
    assert.deepEqual(warn.missingWords, ['stance']);

    // Heavily garbled / truncated -> < 0.65 -> fail
    const fail = scoreScriptFidelity(
      ['Your stance is too low and you wait too long!'],
      'stance wait'
    );
    assert.equal(fail.status, 'fail');
    assert.ok(fail.wordRecall < 0.65);
    assert.ok(fail.fidelityScore < 0.65);
    assert.ok(fail.missingWords.includes('your'));
    assert.ok(fail.missingWords.includes('long'));
  });

  it('scoreStyleDrift passes matched 2D cel stats and rejects severe exposure + 3D CG smoothness drift', () => {
    const master2d = {
      avgIre: 48.0,
      satAvg: 42.5,
      uAvg: 126.0,
      vAvg: 131.0,
      edgeDensity: 18.4,
    };

    const matchedTake = {
      avgIre: 49.5,
      satAvg: 41.0,
      uAvg: 127.0,
      vAvg: 130.0,
      edgeDensity: 17.6,
    };
    const passRes = scoreStyleDrift(matchedTake, master2d);
    assert.equal(passRes.status, 'pass');
    assert.ok(passRes.driftScore <= 35, `Expected driftScore <= 35, got ${passRes.driftScore}`);
    assert.equal(passRes.reasons.length, 0);

    const drifted3dTake = {
      avgIre: 68.4, // +20.4 IRE brighter
      satAvg: 24.0, // -18.5 washed out
      uAvg: 139.0, // strong color shift
      vAvg: 120.0,
      edgeDensity: 8.6, // 0.47x edge crispness -> 3D CG smoothness
    };
    const failRes = scoreStyleDrift(drifted3dTake, master2d);
    assert.equal(failRes.status, 'fail');
    assert.ok(failRes.driftScore > 60, `Expected driftScore > 60, got ${failRes.driftScore}`);
    assert.ok(failRes.ireDelta > 18);
    assert.ok(failRes.edgeRatio < 0.5);
    assert.ok(
      failRes.reasons.some((r) => r.includes('IRE brighter')),
      `Expected exposure reason, got ${JSON.stringify(failRes.reasons)}`
    );
    assert.ok(
      failRes.reasons.some((r) => r.includes('3D CG shading drift')),
      `Expected 3D CG edge drift reason, got ${JSON.stringify(failRes.reasons)}`
    );
  });

  it('auditV2vTake passes a clean synthetic MP4 with matching Master Style Keyframe, healthy loudness, and cached STT transcript', async () => {
    const db = createTestDb();
    const fixtureDir = createExportsFixtureDir();
    const videoAbs = path.join(fixtureDir, 'clean_take.mp4');
    const refAbs = path.join(fixtureDir, 'master_style_keyframe.png');

    // 2.0s 24fps moving testsrc2 (no black, no freeze, no internal cuts) + healthy ~-18 LUFS 440Hz tone
    await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=24:d=2.0',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2.0',
      '-filter_complex',
      '[1:a]volume=3dB[aout]',
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-shortest',
      videoAbs,
    ]);

    // Extract midpoint frame as Master Style Keyframe PNG
    await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-nostdin',
      '-ss',
      '1.0',
      '-i',
      videoAbs,
      '-frames:v',
      '1',
      refAbs,
    ]);

    const videoRel = toRelPosix(videoAbs);
    const refRel = toRelPosix(refAbs);
    const stat = fs.statSync(videoAbs);

    const words = [
      { text: 'Your', start: 0.25, end: 0.45, speaker: 'speaker_0', kind: 'word' as const },
      { text: 'stance', start: 0.48, end: 0.85, speaker: 'speaker_0', kind: 'word' as const },
      { text: 'is', start: 0.88, end: 1.02, speaker: 'speaker_0', kind: 'word' as const },
      { text: 'too', start: 1.05, end: 1.25, speaker: 'speaker_0', kind: 'word' as const },
      { text: 'low.', start: 1.28, end: 1.65, speaker: 'speaker_0', kind: 'word' as const },
    ];
    saveMediaTranscript(db.raw, {
      path: videoRel,
      fileSize: stat.size,
      fileMtimeMs: Math.floor(stat.mtimeMs),
      durationSeconds: 2.0,
      provider: 'fal-scribe-v2',
      language: 'en',
      fullText: 'Your stance is too low.',
      words,
      segments: groupWordsIntoSegments(words),
      createdAt: new Date().toISOString(),
    });

    const fp = await measureImageStyleFingerprint(refRel);
    assert.ok(fp.avgIre >= 0 && fp.avgIre <= 109);
    assert.ok(fp.edgeDensity > 0);

    const report = await auditV2vTake(db.raw, {
      path: videoRel,
      expectedDialogue: ['Your stance is too low!'],
      masterStyleKeyframePath: refRel,
    });

    assert.equal(report.verdict, 'pass', `Expected pass, got issues: ${JSON.stringify(report.issues)}`);
    assert.ok(report.overallScore >= 85, `Expected overallScore >= 85, got ${report.overallScore}`);
    assert.equal(report.issues.length, 0);

    // Loudness verification
    assert.equal(report.loudness.hasAudio, true);
    assert.ok(
      report.loudness.integratedLufs !== null && report.loudness.integratedLufs > -28,
      `Expected healthy LUFS > -28, got ${report.loudness.integratedLufs}`
    );
    assert.ok(
      report.loudness.truePeakDbtp !== null && report.loudness.truePeakDbtp <= -0.5,
      `Expected true peak <= -0.5 dBTP, got ${report.loudness.truePeakDbtp}`
    );

    // Video cuts verification
    assert.equal(report.videoCuts.fps, 24);
    assert.ok(report.videoCuts.frameCount >= 46 && report.videoCuts.frameCount <= 52);
    assert.equal(report.videoCuts.blackSpans.length, 0);
    assert.equal(report.videoCuts.trailingFreezeTailSec, 0);

    // Style drift verification (midpoint vs same-frame PNG should be near 0 drift)
    assert.ok(report.styleDrift !== null);
    assert.equal(report.styleDrift.status, 'pass');
    assert.ok(
      report.styleDrift.driftScore <= 15,
      `Expected near-zero style drift, got ${report.styleDrift.driftScore}`
    );

    // Script fidelity verification
    assert.equal(report.scriptFidelity.transcriptAvailable, true);
    assert.equal(report.scriptFidelity.transcriptCached, true);
    assert.equal(report.scriptFidelity.status, 'pass');
    assert.equal(report.scriptFidelity.wordRecall, 1);

    // Precision metadata verification
    assert.equal(report.precision.timeDecimals, 4);
    assert.equal(report.precision.frameDurationMs, 41.6667);
    assert.equal(report.precision.lumaIrePrecision, 0.01);
    assert.equal(report.precision.amplitudePrecisionDb, 0.01);
    assert.equal(report.precision.sampleRateHz, 48000);
  });

  it('auditV2vTake rejects a take with dead freeze tail, loudness plunge, and script mismatch while protecting speech in safeTrimSuggestion', async () => {
    const db = createTestDb();
    const fixtureDir = createExportsFixtureDir();
    const videoAbs = path.join(fixtureDir, 'broken_take.mp4');
    const refAbs = path.join(fixtureDir, 'dark_sharp_master.png');

    // 3.0s 24fps MP4: 0..1.0s moving pattern, 1.0..3.0s dead frozen bright gray tail (2.0s freeze) + quiet -48dB tone
    await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=24:d=1.0',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xDCDCDC:s=320x180:r=24:d=2.0',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3.0',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[vout];[2:a]volume=-48dB[aout]',
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-shortest',
      videoAbs,
    ]);

    // High-contrast crisp dark reference PNG (drastically different exposure & edge density vs flat 0xDCDCDC midpoint!)
    await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'smptebars=s=320x180:d=0.1,eq=brightness=-0.25',
      '-frames:v',
      '1',
      refAbs,
    ]);

    const videoRel = toRelPosix(videoAbs);
    const refRel = toRelPosix(refAbs);
    const stat = fs.statSync(videoAbs);

    // Speech runs 0.2s..1.45s (into the start of the freeze tail) and diverges from expected dialogue
    const words = [
      { text: 'Wait', start: 0.2, end: 0.7, speaker: 'speaker_0', kind: 'word' as const },
      { text: 'here.', start: 0.8, end: 1.45, speaker: 'speaker_0', kind: 'word' as const },
    ];
    saveMediaTranscript(db.raw, {
      path: videoRel,
      fileSize: stat.size,
      fileMtimeMs: Math.floor(stat.mtimeMs),
      durationSeconds: 3.0,
      provider: 'fal-scribe-v2',
      language: 'en',
      fullText: 'Wait here.',
      words,
      segments: groupWordsIntoSegments(words),
      createdAt: new Date().toISOString(),
    });

    const report = await auditV2vTake(db.raw, {
      path: videoRel,
      expectedDialogue: ['Draw your blade right now before the moon sets!'],
      masterStyleKeyframePath: refRel,
      minLufs: -28,
      maxFreezeTailSec: 1.2,
    });

    assert.equal(report.verdict, 'reject');
    assert.ok(report.overallScore < 60, `Expected low overallScore < 60, got ${report.overallScore}`);

    // Should flag loudness plunge, trailing freeze tail, style drift, and script mismatch
    assert.ok(report.loudness.integratedLufs === null || report.loudness.integratedLufs < -28);
    assert.ok(
      report.issues.some((i) => i.category === 'loudness' && i.severity === 'error'),
      `Expected loudness error, got ${JSON.stringify(report.issues)}`
    );
    assert.ok(
      report.videoCuts.trailingFreezeTailSec > 1.2,
      `Expected trailingFreezeTailSec > 1.2, got ${report.videoCuts.trailingFreezeTailSec}`
    );
    assert.ok(
      report.issues.some((i) => i.category === 'continuity'),
      `Expected continuity issue, got ${JSON.stringify(report.issues)}`
    );
    assert.equal(report.scriptFidelity.status, 'fail');
    assert.ok(
      report.issues.some((i) => i.category === 'script' && i.severity === 'error'),
      `Expected script error, got ${JSON.stringify(report.issues)}`
    );
    assert.ok(report.styleDrift !== null && report.styleDrift.status === 'fail');

    // safeTrimSuggestion must trim the trailing dead freeze tail while respecting speech end (1.45 + 0.15 = 1.60s)
    assert.equal(report.safeTrimSuggestion.speechProtected, true);
    assert.ok(
      report.safeTrimSuggestion.end >= 1.59 && report.safeTrimSuggestion.end < 2.9,
      `Expected speech-protected trim end in [1.59, 2.9), got ${JSON.stringify(report.safeTrimSuggestion)}`
    );
  });

  it('registers audit_v2v_take via renderQaGateModule on an MCP server', () => {
    const db = createTestDb();
    const mcp = new McpServer({ name: 'test-render-qa-gate', version: '0.0.1' });
    assert.doesNotThrow(() => registerModules(mcp, { db }, [renderQaGateModule]));
    assert.equal(renderQaGateModule.name, 'render-qa-gate');
  });
});
