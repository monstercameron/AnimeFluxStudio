import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { editorialMacrosModule } from '../../mcp/tools/editorialMacros';
import { AnimeFluxDB } from '../../server/db';
import { addSakugaImpactHit, applyJlCut } from '../../server/editorialMacros';
import { loadCut, saveCut } from '../../server/sequence';
import { saveMediaTranscript } from '../../server/transcript';
import { blankSequence, clipFrames, type CutClip, type Sequence } from '../../src/core/sequence';
import { groupWordsIntoSegments, type MediaTranscript, type TranscriptWord } from '../../src/core/transcript';

const exec = promisify(execFile);

const openDbs: AnimeFluxDB[] = [];
const cleanupDirs: string[] = [];
const cleanupFiles: string[] = [];

afterEach(async () => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.raw.close();
    } catch {
      // ignore
    }
  }
  while (cleanupFiles.length) {
    await fs.rm(cleanupFiles.pop()!, { force: true }).catch(() => {});
  }
  while (cleanupDirs.length) {
    await fs.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

async function runFfmpeg(args: string[]): Promise<void> {
  await exec('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-y', ...args], { windowsHide: true });
}

async function createSyntheticClip(absPath: string, colorHex: string, freqHz: number, durationSec = 3): Promise<void> {
  await runFfmpeg([
    '-f', 'lavfi', '-i', `color=c=${colorHex}:s=160x90:r=24:d=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freqHz}:sample_rate=48000:duration=${durationSec}`,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-ar', '48000',
    '-shortest',
    absPath,
  ]);
}

async function createSyntheticSfx(absPath: string, durationSec = 0.4): Promise<void> {
  await runFfmpeg([
    '-f', 'lavfi', '-i', `sine=frequency=140:sample_rate=48000:duration=${durationSec}`,
    '-c:a', 'pcm_s16le', '-ac', '2', '-ar', '48000',
    absPath,
  ]);
}

async function setupFixture() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anime-editorial-macros-'));
  cleanupDirs.push(tmpDir);
  const db = new AnimeFluxDB(path.join(tmpDir, 'studio.db'));
  openDbs.push(db);

  const exportSubdirName = `editorial-macro-test-${randomUUID().slice(0, 8)}`;
  const exportDirAbs = path.resolve('exports', exportSubdirName);
  await fs.mkdir(exportDirAbs, { recursive: true });
  cleanupDirs.push(exportDirAbs);

  const clip1Rel = `exports/${exportSubdirName}/clip1.mp4`;
  const clip2Rel = `exports/${exportSubdirName}/clip2.mp4`;
  const sfxRel = `exports/${exportSubdirName}/impact.wav`;

  await Promise.all([
    createSyntheticClip(path.join(exportDirAbs, 'clip1.mp4'), '0xc03030', 440, 3),
    createSyntheticClip(path.join(exportDirAbs, 'clip2.mp4'), '0x3050c0', 660, 3),
    createSyntheticSfx(path.join(exportDirAbs, 'impact.wav'), 0.4),
  ]);

  const clip1: CutClip = {
    id: randomUUID(),
    label: 'Shot 1 - Wide',
    path: clip1Rel,
    duration: 3.0,
    start: 0.0,
    end: 2.0, // 48 frames @ 24fps, leaving 1.0s tail handle for L-cut
    effect: 'none',
    twos: false,
    mute: false,
  };
  const clip2: CutClip = {
    id: randomUUID(),
    label: 'Shot 2 - Close',
    path: clip2Rel,
    duration: 3.0,
    start: 1.0, // 1.0s head handle for J-cut
    end: 2.5, // 36 frames @ 24fps
    effect: 'none',
    twos: false,
    mute: false,
  };

  const seq: Sequence = {
    ...blankSequence(),
    name: 'Editorial Macro Test Cut',
    fps: 24,
    clips: [clip1, clip2],
  };
  const { revision } = saveCut(db.raw, 0, seq);

  return { db, clip1, clip2, clip1Rel, clip2Rel, sfxRel, revision };
}

function makeTranscript(mediaPath: string, words: TranscriptWord[], durationSeconds = 3): MediaTranscript {
  const segments = groupWordsIntoSegments(words);
  return {
    path: mediaPath,
    fileSize: 4096,
    fileMtimeMs: 1734400000000,
    durationSeconds,
    provider: 'fal-scribe-v2',
    language: 'eng',
    fullText: segments.map((s) => s.text).join(' '),
    words,
    segments,
    createdAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('Anime Editorial Macros (apply_jl_cut & add_sakuga_impact_hit)', () => {
  it('applies J-cut in dryRun preview and real save with sample-aligned overlap, muted original clip, and STT warnings', async () => {
    const { db, clip2, clip2Rel, revision } = await setupFixture();

    // Cache a transcript on clip2 where a word straddles sourceIn=0.4 (after 0.6s J-cut lead-in from start=1.0)
    saveMediaTranscript(
      db.raw,
      makeTranscript(clip2Rel, [
        { text: 'Strike', start: 0.2, end: 0.55, speaker: 'speaker_0', kind: 'word' },
        { text: 'now!', start: 0.58, end: 0.9, speaker: 'speaker_0', kind: 'word' },
      ])
    );

    // 1. Dry run preview: must not save or mutate DB
    const preview = await applyJlCut(db.raw, {
      revision,
      boundaryClipIndex: 1,
      kind: 'j_cut',
      overlapSec: 0.6,
      fadeSec: 0.12,
      role: 'dialogue',
      dryRun: true,
    });

    assert.equal(preview.dryRun, true);
    assert.equal(preview.saved, false);
    assert.equal(preview.revision, revision);
    assert.equal(preview.boundaryFrame, 48);
    assert.equal(preview.boundarySec, 2);
    assert.equal(preview.actualOverlapSec, 0.6);
    assert.equal(preview.cuePlacement.at, 1.4);
    assert.equal(preview.cuePlacement.sourceIn, 0.4);
    assert.equal(preview.cuePlacement.sourceOut, 2.5);
    assert.equal(preview.cuePlacement.length, 2.1);
    assert.equal(preview.cuePlacement.fadeIn, 0.12);
    assert.equal(preview.cuePlacement.fadeOut, 0.12);
    assert.equal(preview.precision.fps, 24);
    assert.equal(preview.precision.frameDurationMs, 41.6667);
    assert.equal(preview.precision.sampleRateHz, 48000);
    assert.equal(preview.precision.timeResolutionMs, 0.1);
    assert.equal(preview.dialogueSafetyPass, false);
    assert.ok(preview.dialogueCutWarnings.some((w) => w.severity === 'clipped' && w.word.includes('Strike')));

    // Verify DB untouched after dryRun
    const afterPreview = loadCut(db.raw);
    assert.equal(afterPreview.revision, revision);
    assert.equal(afterPreview.sequence.audioCues.length, 0);
    assert.equal(afterPreview.sequence.clips[1].mute, false);

    // 2. Real save
    const applied = await applyJlCut(db.raw, {
      revision,
      boundaryClipIndex: 1,
      kind: 'j_cut',
      overlapSec: 0.6,
      fadeSec: 0.12,
      role: 'dialogue',
      dryRun: false,
    });
    cleanupFiles.push(path.resolve(applied.cuePlacement.path));

    assert.equal(applied.dryRun, false);
    assert.equal(applied.saved, true);
    assert.equal(applied.revision, revision + 1);
    assert.equal(applied.boundaryFrame, 48);
    assert.equal(applied.boundarySec, 2);
    assert.equal(applied.actualOverlapSec, 0.6);
    assert.equal(applied.cuePlacement.at, 1.4);
    assert.equal(applied.cuePlacement.sourceIn, 0.4);
    assert.equal(applied.cuePlacement.sourceOut, 2.5);
    assert.equal(applied.cuePlacement.length, 2.1);
    assert.equal(applied.precision.frameDurationMs, 41.6667);
    assert.ok(applied.dialogueCutWarnings.some((w) => w.severity === 'clipped' && w.word.includes('Strike')));

    const saved = loadCut(db.raw);
    assert.equal(saved.revision, revision + 1);
    assert.equal(saved.sequence.clips[0].mute, false);
    assert.equal(saved.sequence.clips[1].mute, true);
    assert.equal(saved.sequence.audioCues.length, 1);
    const cue = saved.sequence.audioCues[0];
    assert.equal(cue.id, applied.cuePlacement.id);
    assert.equal(cue.detachedFrom, clip2.id);
    assert.equal(cue.role, 'dialogue');
    assert.equal(cue.at, 1.4);
    assert.equal(cue.sourceIn, 0.4);
    assert.equal(cue.sourceOut, 2.5);
    assert.equal(cue.length, 2.1);
    assert.equal(cue.fadeIn, 0.12);
    assert.equal(cue.fadeOut, 0.12);
  });

  it('applies L-cut in dryRun and real save, extending outgoing audio past visual boundary and clamping to clip.duration', async () => {
    const { db, clip1, revision } = await setupFixture();

    // Dry run preview with normal overlap (0.6s <= 1.0s available tail)
    const preview = await applyJlCut(db.raw, {
      revision,
      boundaryClipIndex: 1,
      kind: 'l_cut',
      overlapSec: 0.6,
      fadeSec: 0.15,
      role: 'dialogue',
      dryRun: true,
    });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.saved, false);
    assert.equal(preview.boundaryFrame, 48);
    assert.equal(preview.boundarySec, 2);
    assert.equal(preview.actualOverlapSec, 0.6);
    assert.equal(preview.cuePlacement.at, 0);
    assert.equal(preview.cuePlacement.sourceIn, 0);
    assert.equal(preview.cuePlacement.sourceOut, 2.6);
    assert.equal(preview.cuePlacement.length, 2.6);
    assert.equal(preview.cuePlacement.fadeOut, 0.15);
    assert.equal(preview.precision.frameDurationMs, 41.6667);

    // Real save requesting 2.5s overlap -> clamped to clip1.duration (3.0s => 1.0s actual overlap)
    const applied = await applyJlCut(db.raw, {
      revision,
      boundaryClipIndex: 1,
      kind: 'l_cut',
      overlapSec: 2.5,
      fadeSec: 0.12,
      role: 'dialogue',
      dryRun: false,
    });
    cleanupFiles.push(path.resolve(applied.cuePlacement.path));

    assert.equal(applied.saved, true);
    assert.equal(applied.revision, revision + 1);
    assert.equal(applied.clampedByHandle, true);
    assert.equal(applied.actualOverlapSec, 1.0);
    assert.equal(applied.cuePlacement.at, 0);
    assert.equal(applied.cuePlacement.sourceIn, 0);
    assert.equal(applied.cuePlacement.sourceOut, 3.0);
    assert.equal(applied.cuePlacement.length, 3.0);
    assert.equal(applied.cuePlacement.fadeOut, 0.12);
    assert.ok(applied.note && applied.note.includes('clamped'));

    const saved = loadCut(db.raw);
    assert.equal(saved.sequence.clips[0].mute, true);
    assert.equal(saved.sequence.clips[1].mute, false);
    assert.equal(saved.sequence.audioCues.length, 1);
    assert.equal(saved.sequence.audioCues[0].detachedFrom, clip1.id);
    assert.equal(saved.sequence.audioCues[0].sourceOut, 3.0);
    assert.equal(saved.sequence.audioCues[0].length, 3.0);
  });

  it('adds sakuga impact hit in dryRun and real save with exact frame split, impact flash, hitstop freeze, punch/tilt transform, marker, and frame-locked SFX', async () => {
    const { db, sfxRel, revision } = await setupFixture();

    // 1. Dry run preview using atSec (snapped to nearest frame: 0.501s * 24 = 12.024 -> frame 12)
    const preview = await addSakugaImpactHit(db.raw, {
      revision,
      atSec: 0.501,
      flashFrames: 2,
      hitstopFrames: 3,
      shakeZoom: 1.08,
      shakeRotateDeg: -3.5,
      sfxPath: sfxRel,
      sfxGainDb: -2.5,
      markerLabel: 'Sword Clash Hit',
      dryRun: true,
    });

    assert.equal(preview.dryRun, true);
    assert.equal(preview.saved, false);
    assert.equal(preview.revision, revision);
    assert.equal(preview.impactFrame, 12);
    assert.equal(preview.impactSec, 0.5);
    assert.equal(preview.flashFrames, 2);
    assert.equal(preview.hitstopFrames, 3);
    assert.equal(preview.hitstopSec, 0.125); // 3 / 24
    assert.deepEqual(preview.transform, {
      scale: 1.08,
      panX: 0,
      panY: 0,
      rotateDeg: -3.5,
      endScale: 1,
      endPanX: 0,
      endPanY: 0,
    });
    assert.ok(preview.sfxCueId);
    assert.equal(preview.sfxCue?.at, 0.5);
    assert.equal(preview.sfxCue?.gainDb, -2.5);
    assert.equal(preview.clipCountBefore, 2);
    assert.equal(preview.clipCountAfter, 4);
    assert.equal(preview.precision.frameDurationMs, 41.6667);

    // DB must remain unchanged after dryRun
    const afterPreview = loadCut(db.raw);
    assert.equal(afterPreview.revision, revision);
    assert.equal(afterPreview.sequence.clips.length, 2);
    assert.equal(afterPreview.sequence.markers.length, 0);
    assert.equal(afterPreview.sequence.audioCues.length, 0);

    // 2. Real save with atFrame taking precedence over atSec, flashFrames=1 -> impactFrames===1
    const applied = await addSakugaImpactHit(db.raw, {
      revision,
      atFrame: 12,
      atSec: 1.9, // ignored because atFrame takes precedence
      flashFrames: 1,
      hitstopFrames: 2,
      shakeZoom: 1.06,
      shakeRotateDeg: 2.5,
      sfxPath: sfxRel,
      sfxGainDb: 0,
      markerLabel: 'Sakuga Impact Hit',
      dryRun: false,
    });

    assert.equal(applied.dryRun, false);
    assert.equal(applied.saved, true);
    assert.equal(applied.revision, revision + 1);
    assert.equal(applied.impactFrame, 12);
    assert.equal(applied.impactSec, 0.5);
    assert.equal(applied.flashFrames, 1);
    assert.equal(applied.hitstopFrames, 2);
    assert.equal(applied.hitstopSec, 0.0833); // roundSec(2 / 24)

    const saved = loadCut(db.raw);
    assert.equal(saved.revision, revision + 1);
    assert.equal(saved.sequence.clips.length, 4);

    // Clip 0: frames 0..11 (12 frames)
    assert.equal(clipFrames(saved.sequence.clips[0], 24), 12);
    assert.equal(saved.sequence.clips[0].effect, 'none');

    // Clip 1: impact clip (1 flash frame + 2 hitstop freezeStart frames = 3 total frames)
    const impactClip = saved.sequence.clips[1];
    assert.equal(impactClip.id, applied.impactClipId);
    assert.equal(impactClip.effect, 'impact');
    assert.equal(impactClip.impactFrames, 1);
    assert.equal(impactClip.freezeStart, 0.0833);
    assert.deepEqual(impactClip.transform, {
      scale: 1.06,
      panX: 0,
      panY: 0,
      rotateDeg: 2.5,
      endScale: 1,
      endPanX: 0,
      endPanY: 0,
    });

    // Clip 2: remainder of original clip 1 (48 - 12 - 1 = 35 frames)
    assert.equal(clipFrames(saved.sequence.clips[2], 24), 35);
    assert.equal(saved.sequence.clips[2].effect, 'none');

    // Marker at exact impactSec
    assert.equal(saved.sequence.markers.length, 1);
    assert.equal(saved.sequence.markers[0].id, applied.markerId);
    assert.equal(saved.sequence.markers[0].label, 'Sakuga Impact Hit');
    assert.equal(saved.sequence.markers[0].seconds, 0.5);

    // Frame-locked SFX cue
    assert.equal(saved.sequence.audioCues.length, 1);
    assert.equal(saved.sequence.audioCues[0].id, applied.sfxCueId);
    assert.equal(saved.sequence.audioCues[0].role, 'sfx');
    assert.equal(saved.sequence.audioCues[0].path, sfxRel);
    assert.equal(saved.sequence.audioCues[0].at, 0.5);
  });

  it('rejects stale revisions with actionable currentRevision message and invalid boundary indices', async () => {
    const { db, revision } = await setupFixture();

    await assert.rejects(
      () =>
        applyJlCut(db.raw, {
          revision: revision + 99,
          boundaryClipIndex: 1,
          kind: 'j_cut',
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /currentRevision/i);
        assert.ok(msg.includes(String(revision)), `Expected current revision ${revision} in: ${msg}`);
        return true;
      }
    );

    await assert.rejects(
      () =>
        addSakugaImpactHit(db.raw, {
          revision: revision + 5,
          atFrame: 10,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /currentRevision/i);
        assert.ok(msg.includes(String(revision)), `Expected current revision ${revision} in: ${msg}`);
        return true;
      }
    );

    await assert.rejects(
      () =>
        applyJlCut(db.raw, {
          revision,
          boundaryClipIndex: 5,
          kind: 'l_cut',
        }),
      /out of range/i
    );
  });

  it('registers editorialMacrosModule on McpServer cleanly with both tools', async () => {
    const { db } = await setupFixture();
    const mcp = new McpServer({ name: 'editorial-macros-test', version: '0.0.1' });

    const registeredTools: string[] = [];
    const origRegister = mcp.registerTool.bind(mcp);
    mcp.registerTool = ((name: string, config: unknown, cb: unknown) => {
      registeredTools.push(name);
      return (origRegister as (n: string, c: unknown, f: unknown) => unknown)(name, config, cb);
    }) as typeof mcp.registerTool;

    assert.doesNotThrow(() => registerModules(mcp, { db }, [editorialMacrosModule]));
    assert.deepEqual(registeredTools.sort(), ['add_sakuga_impact_hit', 'apply_jl_cut']);
  });
});
