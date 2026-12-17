import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { AnimeFluxDB } from '../../server/db';
import { buildAudioFxFilters } from '../../server/sequenceMix';
import { cleanAudioAsset, layerSfxDesign, masterAudioStereoOrSurround } from '../../server/audioMasteringPro';
import { createEpisodeCut, loadCut, saveCut } from '../../server/sequence';
import { audioMasteringProModule } from '../../mcp/tools/audioMasteringPro';
import { newCue } from '../../src/core/sequenceAudio';

function runExec(cmd: 'ffmpeg' | 'ffprobe', args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

describe('Broadcast Audio FX, Restoration, SFX Layering & Stereo/5.1 Mastering', () => {
  const createdFiles: string[] = [];
  const tempDirs: string[] = [];
  const openDbs: AnimeFluxDB[] = [];

  afterEach(async () => {
    for (const db of openDbs.splice(0)) {
      try {
        db.raw.close();
      } catch {
        // ignore
      }
    }
    for (const file of createdFiles.splice(0)) {
      await fs.rm(path.resolve(file), { force: true }).catch(() => {});
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('compiles declip, declick, FFT/NLMeans denoise, and stereoWidth in buildAudioFxFilters', () => {
    const fftFilters = buildAudioFxFilters({
      declip: true,
      declick: true,
      denoise: { mode: 'fft', strengthDb: 14, noiseFloorDb: -48 },
      stereoWidth: 1.35,
    });
    assert.ok(fftFilters.includes('adeclip'));
    assert.ok(fftFilters.includes('adeclick'));
    assert.ok(fftFilters.some((f) => f.startsWith('afftdn=nr=14:nf=-48')));
    assert.ok(fftFilters.includes('stereotools=mlev=1:slev=1.35'));

    const nlFilters = buildAudioFxFilters({
      denoise: { mode: 'nlmeans', strengthDb: 18 },
      stereoWidth: 1,
    });
    assert.ok(nlFilters.some((f) => f.startsWith('anlmdn=s=')));
    assert.ok(!nlFilters.some((f) => f.startsWith('stereotools=')));
  });

  it('restores and denoises a noisy synthetic WAV at 48 kHz with cleanAudioAsset', async () => {
    const srcRel = `assets/edit-media/test-noisy-${Date.now()}.wav`;
    const srcAbs = path.resolve(srcRel);
    await fs.mkdir(path.dirname(srcAbs), { recursive: true });
    createdFiles.push(srcRel);

    await runExec('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.2',
      '-f', 'lavfi', '-i', 'anoisesrc=d=1.2:c=white:r=48000:a=0.05',
      '-filter_complex', '[0:a]volume=-10dB[s];[s][1:a]amix=inputs=2:normalize=0[out]',
      '-map', '[out]',
      '-ac', '2',
      '-c:a', 'pcm_s16le',
      srcAbs,
    ]);

    const res = await cleanAudioAsset({
      path: srcRel,
      denoiseMode: 'fft',
      denoiseStrengthDb: 14,
      noiseFloorDb: -45,
      declip: true,
      declick: true,
      highpassHz: 85,
      normalizeTargetLufs: -16,
      ceilingDbtp: -1.5,
      outputName: 'test-voice-clean',
    });
    createdFiles.push(res.outputPath);

    assert.equal(res.ok, true);
    assert.equal(res.precision.sampleRateHz, 48000);
    assert.ok(res.durationSeconds >= 1.1 && res.durationSeconds <= 1.35);
    assert.ok(res.filterChain.includes('adeclip'));
    assert.ok(res.filterChain.includes('adeclick'));
    assert.ok(res.filterChain.some((f) => f.startsWith('afftdn=')));
    assert.ok(res.after.truePeakDbtp !== null && res.after.truePeakDbtp <= -1.2);
  });

  it('layers multiple SFX stems + synthesized sub-bass drop and places into a saved sequence', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-audio-pro-'));
    tempDirs.push(tmpDir);
    const db = new AnimeFluxDB(path.join(tmpDir, 'test.sqlite'));
    openDbs.push(db);

    const stemA = `assets/edit-media/test-sfx-a-${Date.now()}.wav`;
    const stemB = `assets/edit-media/test-sfx-b-${Date.now()}.wav`;
    createdFiles.push(stemA, stemB);
    await fs.mkdir(path.dirname(path.resolve(stemA)), { recursive: true });

    await Promise.all([
      runExec('ffmpeg', [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=900:sample_rate=48000:duration=0.35',
        '-ac', '2', '-c:a', 'pcm_s16le', path.resolve(stemA),
      ]),
      runExec('ffmpeg', [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=0.45',
        '-ac', '2', '-c:a', 'pcm_s16le', path.resolve(stemB),
      ]),
    ]);

    const cut = createEpisodeCut(db.raw, 'SFX Placement Cut');
    const saved = loadCut(db.raw, cut.cutId);

    const res = await layerSfxDesign(db.raw, {
      name: 'Breaker Impact Slam',
      layers: [
        { path: stemA, offsetSec: 0, gainDb: -2, pan: -0.35, pitchSemitones: 2, reverbPreset: 'hall', reverbWet: 0.25 },
        { path: stemB, offsetSec: 0.0825, gainDb: 0, pan: 0.35, pitchSemitones: -3, highpassHz: 90 },
      ],
      subDrop: { atSec: 0.05, freqHz: 56, durationSec: 0.5, gainDb: -5 },
      stereoWidth: 1.2,
      ceilingDbtp: -1.5,
      placeInSequence: { cutId: cut.cutId, revision: saved.revision, atSec: 1.25, role: 'sfx' },
    });
    createdFiles.push(res.outputPath);

    assert.equal(res.ok, true);
    assert.equal(res.layerCount, 3);
    assert.ok(res.durationSeconds >= 0.5);
    assert.ok(res.placement);
    assert.equal(res.placement.atSec, 1.25);

    const reloaded = loadCut(db.raw, cut.cutId);
    assert.equal(reloaded.sequence.audioCues.length, 1);
    assert.equal(reloaded.sequence.audioCues[0].path, res.outputPath);
  });

  it('masters an MP4 to true 6-channel 5.1 Surround (lossless video copy) AND routes a saved cutId discretely across 4 buses', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-surround-'));
    tempDirs.push(tmpDir);
    const db = new AnimeFluxDB(path.join(tmpDir, 'test.sqlite'));
    openDbs.push(db);

    const mp4Rel = `exports/sequences/test-src-${Date.now()}.mp4`;
    const mp4Abs = path.resolve(mp4Rel);
    createdFiles.push(mp4Rel);
    await fs.mkdir(path.dirname(mp4Abs), { recursive: true });

    await runExec('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x112233:s=320x180:r=24:d=1.2',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ac', '2', '-b:a', '128k',
      mp4Abs,
    ]);

    const file51 = await masterAudioStereoOrSurround(db.raw, {
      path: mp4Rel,
      layout: 'surround_5_1',
      targetLufs: -24,
      ceilingDbtp: -1.0,
      audioCodec: 'aac',
    });
    createdFiles.push(file51.outputPath);

    assert.equal(file51.ok, true);
    assert.equal(file51.layout, 'surround_5_1');
    assert.equal(file51.channels, 6);
    assert.ok(file51.channelLayout?.includes('5.1'));
    assert.equal(file51.precision.sampleRateHz, 48000);

    // Discrete 4-bus 5.1 routing from a saved cutId
    const cut = createEpisodeCut(db.raw, 'Discrete 5.1 Cut');
    const saved = loadCut(db.raw, cut.cutId);
    const dlgRel = `assets/edit-media/test-dlg-${Date.now()}.wav`;
    createdFiles.push(dlgRel);
    await fs.mkdir(path.dirname(path.resolve(dlgRel)), { recursive: true });
    await runExec('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=0.8',
      '-ac', '2', '-c:a', 'pcm_s16le', path.resolve(dlgRel),
    ]);

    saveCut(
      db.raw,
      saved.revision,
      {
        ...saved.sequence,
        fps: 24,
        clips: [
          {
            id: randomUUID(),
            path: mp4Rel,
            start: 0,
            end: 1.0,
            duration: 1.2,
            effect: 'none',
            twos: false,
            mute: false,
            gainDb: 0,
          },
        ],
        audioCues: [newCue(dlgRel, 0.8, 'dialogue', 0.1, 'Test Dialogue')],
      },
      cut.cutId
    );

    const cut51 = await masterAudioStereoOrSurround(db.raw, {
      cutId: cut.cutId,
      layout: 'surround_5_1',
      audioCodec: 'wav',
      targetLufs: -24,
    });
    createdFiles.push(cut51.outputPath);

    assert.equal(cut51.ok, true);
    assert.equal(cut51.discreteBusRouting, true);
    assert.equal(cut51.channels, 6);
    assert.ok(cut51.channelLayout?.includes('5.1'));
  });

  it('registers all 3 audio mastering & SFX tools in audioMasteringProModule', () => {
    const registered: string[] = [];
    const fakeServer = {
      registerTool(name: string) {
        registered.push(name);
      },
    };
    audioMasteringProModule.register(fakeServer as never, {} as never);
    assert.deepEqual(registered.sort(), [
      'clean_audio_asset',
      'layer_sfx_design',
      'master_audio_stereo_or_surround',
    ]);
  });
});
