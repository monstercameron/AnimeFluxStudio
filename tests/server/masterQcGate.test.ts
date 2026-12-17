import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { masterQcGateModule } from '../../mcp/tools/masterQcGate';
import { buildSrtDocument, muxContainerTracks } from '../../server/containerTracks';
import { AnimeFluxDB } from '../../server/db';
import { preflightEpisodeMaster } from '../../server/masterQcGate';
import { insertEpisodeCut } from '../../server/sequence';
import { saveMediaTranscript } from '../../server/transcript';
import { blankSequence, type Sequence } from '../../src/core/sequence';

const tempDirs: string[] = [];
const tempFiles: string[] = [];
const openDbs: AnimeFluxDB[] = [];

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.raw.close();
    } catch {
      // ignore
    }
  }
  while (tempFiles.length) {
    try {
      fs.rmSync(tempFiles.pop()!, { force: true });
    } catch {
      // ignore
    }
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createSyntheticMasterMp4(absPath: string, opts?: { amplitude?: number; color?: string }) {
  // 1 kHz mono sine at amplitude 0.24 yields ~-16.0 LUFS and ~-12.4 dBTP (well below -0.9 dBTP ceiling)
  const amplitude = opts?.amplitude ?? 0.24;
  const color = opts?.color ?? '0x6080a0'; // mid-tone slate blue (~45 IRE, 0% clipped white, 0% crushed black)
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=320x180:r=24:d=4`,
    '-f',
    'lavfi',
    '-i',
    `aevalsrc=${amplitude}*sin(2*PI*1000*t):s=48000:d=4:c=mono`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    absPath,
  ]);
}

describe('Broadcast Master QC Preflight Gate (preflight_episode_master)', () => {
  it('passes cleanly on a broadcast-ready -16 LUFS 24fps MP4 with chapters and mov_text soft subtitles', async () => {
    const fixtureDir = path.resolve('exports', `test-master-qc-${Date.now()}`);
    fs.mkdirSync(fixtureDir, { recursive: true });
    tempDirs.push(fixtureDir);

    const rawMp4 = path.join(fixtureDir, 'raw.mp4');
    const relRaw = path.relative(process.cwd(), rawMp4).replace(/\\/g, '/');
    createSyntheticMasterMp4(rawMp4);

    const srtText = buildSrtDocument([
      { startSec: 0.4, endSec: 1.8, text: 'The gate opens at dusk.' },
      { startSec: 2.1, endSec: 3.6, text: 'Hold your stance.' },
    ]);

    const muxedMp4 = path.join(fixtureDir, 'broadcast-master.mp4');
    const relMuxed = path.relative(process.cwd(), muxedMp4).replace(/\\/g, '/');
    await muxContainerTracks(null, {
      videoPath: relRaw,
      outputPath: relMuxed,
      subtitleSrtText: srtText,
      subtitleLanguage: 'eng',
      subtitleTitle: 'English',
      containerTitle: 'Episode 01 Master',
      chapters: [
        { title: 'Chapter 1 — Opening', startSec: 0 },
        { title: 'Chapter 2 — Climax', startSec: 2.0 },
      ],
      emitSidecarSrt: false,
    });

    const qc = await preflightEpisodeMaster(null, {
      path: relMuxed,
      requireChapters: true,
      requireSoftSubtitles: true,
      sampleCount: 5,
    });

    assert.equal(qc.status, 'PASS');
    assert.equal(qc.broadcastReady, true);
    assert.ok(qc.summary.startsWith('BROADCAST_READY: PASS'));
    assert.equal(qc.counts.fail, 0);
    assert.equal(qc.counts.warn, 0);

    // Container tracks verified
    assert.equal(qc.chapters.length, 2);
    assert.equal(qc.subtitleStreams.length, 1);
    assert.equal(qc.subtitleStreams[0].codec, 'mov_text');

    // Loudness near -16 LUFS and well below -0.9 dBTP
    assert.notEqual(qc.audio.integratedLufs, null);
    assert.ok(
      Math.abs((qc.audio.integratedLufs ?? 0) - -16) <= 1.5,
      `Expected loudness near -16 LUFS, got ${qc.audio.integratedLufs}`
    );
    assert.ok((qc.audio.truePeakDbtp ?? 0) <= -0.9);

    // Scopes are compact (no huge base64 PNGs) and clean
    assert.equal(qc.scopeSamples.length, 5);
    assert.equal(qc.videoScopes.maxClippedWhitePct, 0);
    assert.equal(qc.videoScopes.maxCrushedBlackPct, 0);
    for (const sample of qc.scopeSamples) {
      assert.equal('imageBase64' in sample, false);
    }

    // Exact uniform precision metadata
    assert.equal(qc.precision.fps, 24);
    assert.equal(qc.precision.frameDurationMs, 41.6667);
    assert.equal(qc.precision.sampleRateHz, 48000);
    assert.equal(qc.precision.amplitudePrecisionDb, 0.01);
    assert.equal(qc.precision.lumaIrePrecision, 0.01);
  });

  it('fails with exact check IDs when requireChapters and requireSoftSubtitles are enabled on an un-muxed MP4', async () => {
    const fixtureDir = path.resolve('exports', `test-master-qc-fail-${Date.now()}`);
    fs.mkdirSync(fixtureDir, { recursive: true });
    tempDirs.push(fixtureDir);

    const rawMp4 = path.join(fixtureDir, 'raw-unmuxed.mp4');
    const relRaw = path.relative(process.cwd(), rawMp4).replace(/\\/g, '/');
    createSyntheticMasterMp4(rawMp4);

    const qc = await preflightEpisodeMaster(null, {
      path: relRaw,
      requireChapters: true,
      requireSoftSubtitles: true,
      sampleCount: 3,
    });

    assert.equal(qc.status, 'FAIL');
    assert.equal(qc.broadcastReady, false);
    assert.ok(qc.summary.startsWith('BROADCAST_READY: FAIL'));

    const failingIds = qc.checks
      .filter((c) => c.status === 'fail')
      .map((c) => c.id)
      .sort();
    assert.deepEqual(failingIds, ['container_chapters', 'container_soft_subtitles']);
    assert.equal(qc.chapters.length, 0);
    assert.equal(qc.subtitleStreams.length, 0);
  });

  it('cross-checks cached STT dialogue cut guard when cutId is provided and supports continuity check + MCP registration', async () => {
    const fixtureDir = path.resolve('exports', `test-master-qc-cut-${Date.now()}`);
    fs.mkdirSync(fixtureDir, { recursive: true });
    tempDirs.push(fixtureDir);

    const rawMp4 = path.join(fixtureDir, 'episode.mp4');
    const relRaw = path.relative(process.cwd(), rawMp4).replace(/\\/g, '/');
    createSyntheticMasterMp4(rawMp4);

    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-qc-db-'));
    tempDirs.push(dbDir);
    const db = new AnimeFluxDB(path.join(dbDir, 'test.sqlite'));
    openDbs.push(db);

    const clipPath = 'exports/dummy-dialogue.mp4';
    saveMediaTranscript(db.raw, {
      path: clipPath,
      fileSize: 1024,
      fileMtimeMs: Date.now(),
      durationSeconds: 4,
      provider: 'fal-scribe-v2',
      language: 'en',
      fullText: 'Hold the line now.',
      words: [
        { text: 'Hold', start: 0.5, end: 0.9, kind: 'word' },
        { text: 'the', start: 0.95, end: 1.15, kind: 'word' },
        { text: 'line', start: 1.2, end: 1.7, kind: 'word' },
        { text: 'now.', start: 1.75, end: 2.3, kind: 'word' },
      ],
      segments: [
        {
          id: 'seg-1',
          text: 'Hold the line now.',
          start: 0.5,
          end: 2.3,
          words: [
            { text: 'Hold', start: 0.5, end: 0.9, kind: 'word' },
            { text: 'the', start: 0.95, end: 1.15, kind: 'word' },
            { text: 'line', start: 1.2, end: 1.7, kind: 'word' },
            { text: 'now.', start: 1.75, end: 2.3, kind: 'word' },
          ],
        },
      ],
      createdAt: new Date().toISOString(),
    });

    // Clip trims off the end of "now." at 1.9s -> dialogueSafetyPass === false
    const clippedSeq: Sequence = {
      ...blankSequence(),
      name: 'Clipped Dialogue Cut',
      fps: 24,
      clips: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          path: clipPath,
          duration: 4,
          start: 0,
          end: 1.9,
          effect: 'none',
          twos: false,
          mute: false,
        },
      ],
    };
    const { cutId } = insertEpisodeCut(db.raw, clippedSeq);

    const qc = await preflightEpisodeMaster(db.raw, {
      path: relRaw,
      cutId,
      sampleCount: 3,
      checkContinuity: true,
    });

    assert.equal(qc.status, 'FAIL');
    assert.equal(qc.broadcastReady, false);
    assert.notEqual(qc.dialogueAudit, null);
    assert.equal(qc.dialogueAudit?.dialogueSafetyPass, false);
    assert.notEqual(qc.continuity, null);

    const dlgCheck = qc.checks.find((c) => c.id === 'dialogue_cut_guard');
    assert.ok(dlgCheck);
    assert.equal(dlgCheck.status, 'fail');
    assert.equal(dlgCheck.measured, false);

    // Verify MCP tool module registers cleanly
    const mcp = new McpServer({ name: 'test-qc', version: '0.1.0' });
    assert.doesNotThrow(() => registerModules(mcp, { db }, [masterQcGateModule]));
  });
});
