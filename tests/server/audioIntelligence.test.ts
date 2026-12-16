import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { analyzeAudio } from '../../server/audioAnalysis';
import {
  ANALYSIS_SAMPLE_RATE_HZ,
  detectAudioBeats,
  detectAudioSilences,
  extractAudioPeaks,
} from '../../server/audioIntelligence';

const exec = promisify(execFile);

const TEST_DIR_NAME = `test-audio-intel-${randomUUID()}`;
const TEST_DIR_ABS = path.resolve('assets', TEST_DIR_NAME);
const relPath = (name: string) => `assets/${TEST_DIR_NAME}/${name}`;

function decimalPlaces(value: number): number {
  const s = String(value);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

async function runFfmpeg(args: string[]): Promise<void> {
  await exec('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { windowsHide: true });
}

describe('high-resolution audio analysis and intelligence (48 kHz uniform precision)', () => {
  const toneWav = path.join(TEST_DIR_ABS, 'tone.wav');
  const halfSilenceWav = path.join(TEST_DIR_ABS, 'half-silence.wav');
  const burstsWav = path.join(TEST_DIR_ABS, 'bursts.wav');
  const trailingSilenceWav = path.join(TEST_DIR_ABS, 'trailing-silence.wav');
  const clicks120Wav = path.join(TEST_DIR_ABS, 'clicks-120bpm.wav');
  const videoNoAudioMp4 = path.join(TEST_DIR_ABS, 'silent-video.mp4');

  before(async () => {
    await fs.mkdir(TEST_DIR_ABS, { recursive: true });

    // 1. 1.5s 440 Hz tone for full-band 20 kHz / 1280px scope test
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.5',
      '-af', 'volume=0.8',
      '-c:a', 'pcm_s16le', toneWav,
    ]);

    // 2. 2.0s WAV: 1.0s silence + 1.0s 440 Hz tone (peak amplitude 0.9)
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1',
      '-f', 'lavfi', '-i', 'aevalsrc=0.9*sin(2*PI*440*t):s=48000:d=1',
      '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[out]',
      '-map', '[out]', '-c:a', 'pcm_s16le', halfSilenceWav,
    ]);

    // 3. 3.0s WAV: 3 bursts of 440 Hz tone (0.0-0.6, 1.2-1.8, 2.4-3.0) with 0.6s silences between
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.6',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=0.6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.6',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=0.6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.6',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[out]',
      '-map', '[out]', '-c:a', 'pcm_s16le', burstsWav,
    ]);

    // 3b. 2.0s WAV with trailing silence (0.0-0.8 tone, 0.8-2.0 silence)
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.8',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1.2',
      '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[out]',
      '-map', '[out]', '-c:a', 'pcm_s16le', trailingSilenceWav,
    ]);

    // 4. 10.0s synthetic 120 BPM click track (short percussive bursts every 0.500s)
    await runFfmpeg([
      '-f', 'lavfi', '-i',
      'aevalsrc=if(lt(mod(t\\,0.5)\\,0.025)\\,0.9*exp(-mod(t\\,0.5)*140)*sin(2*PI*1000*t)\\,0):s=48000:d=10',
      '-c:a', 'pcm_s16le', clicks120Wav,
    ]);

    // 5. Video-only MP4 with no audio track
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24:d=1',
      '-an', '-c:v', 'mpeg4', videoNoAudioMp4,
    ]);
  });

  after(async () => {
    await fs.rm(TEST_DIR_ABS, { recursive: true, force: true });
  });

  test('analyzeAudio produces 1280x340 full-band 20 kHz PNG with uniform precision', async () => {
    const res = await analyzeAudio(
      { path: relPath('tone.wav'), startSeconds: 0, windowSeconds: 1.5, maxFreqHz: 20000, width: 1280 },
      true,
    );

    assert.equal(res.hasAudio, true);
    assert.equal(res.sampleRateHz, ANALYSIS_SAMPLE_RATE_HZ);
    assert.equal(res.maxFreqHz, 20000);
    assert.equal(res.imageWidth, 1280);
    assert.ok(typeof res.image === 'string' && res.image.length > 100, 'expected base64 PNG image');
    assert.ok(res.peakDbfs !== null && decimalPlaces(res.peakDbfs) <= 2);
    assert.ok(res.rmsDbfs !== null && decimalPlaces(res.rmsDbfs) <= 2);
    assert.ok(decimalPlaces(res.durationSeconds) <= 4);

    const png = Buffer.from(res.image, 'base64');
    // PNG magic signature
    assert.deepEqual(
      Array.from(png.subarray(0, 8)),
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      'valid PNG signature',
    );
    assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR');
    const ihdrWidth = png.readUInt32BE(16);
    const ihdrHeight = png.readUInt32BE(20);
    assert.equal(ihdrWidth, 1280);
    assert.equal(ihdrHeight, 340); // 120 waveform + 220 spectrogram

    // Backward compatibility: omitting maxFreqHz and width uses defaults (20000 Hz, 1280px)
    const noImg = await analyzeAudio({ path: relPath('tone.wav'), startSeconds: 0, windowSeconds: 1 }, false);
    assert.equal(noImg.maxFreqHz, 20000);
    assert.equal(noImg.imageWidth, null);
    assert.equal(noImg.image, null);
    assert.equal(noImg.sampleRateHz, 48000);
  });

  test('extractAudioPeaks separates silence/tone, caches identically, and handles video without audio', async () => {
    const first = await extractAudioPeaks({ path: relPath('half-silence.wav'), bins: 80 });
    assert.equal(first.hasAudio, true);
    assert.equal(first.sampleRateHz, 48000);
    assert.equal(first.peaks.length, 80);
    assert.equal(first.rms.length, 80);
    assert.ok(first.peakMax > 0.7 && first.peakMax <= 1);
    assert.ok(decimalPlaces(first.peakMax) <= 4);
    assert.ok(decimalPlaces(first.durationSeconds) <= 4);

    // First half (0.0s..0.95s -> bins 0..37) near 0
    for (let i = 0; i < 38; i++) {
      assert.ok(first.peaks[i] < 0.05, `expected silent bin ${i} < 0.05, got ${first.peaks[i]}`);
      assert.ok(decimalPlaces(first.peaks[i]) <= 4);
      assert.ok(decimalPlaces(first.rms[i]) <= 4);
    }
    // Second half (1.05s..2.0s -> bins 42..79) > 0.7
    for (let i = 42; i < 80; i++) {
      assert.ok(first.peaks[i] > 0.7, `expected tone bin ${i} > 0.7, got ${first.peaks[i]}`);
      assert.ok(first.rms[i] > 0.5, `expected tone rms ${i} > 0.5, got ${first.rms[i]}`);
    }

    // Second call hits LRU cache and matches identically
    const second = await extractAudioPeaks({ path: relPath('half-silence.wav'), bins: 80 });
    assert.deepEqual(second, first);

    // Video with no audio track returns gracefully
    const noAudio = await extractAudioPeaks({ path: relPath('silent-video.mp4'), bins: 32 });
    assert.equal(noAudio.hasAudio, false);
    assert.equal(noAudio.sampleRateHz, 48000);
    assert.deepEqual(noAudio.peaks, []);
    assert.deepEqual(noAudio.rms, []);
  });

  test('detectAudioSilences finds interior silences, active spans, split points, and trailing silence', async () => {
    const res = await detectAudioSilences({
      path: relPath('bursts.wav'),
      noiseDb: -38,
      minDurationSec: 0.25,
    });

    assert.equal(res.hasAudio, true);
    assert.equal(res.sampleRateHz, 48000);
    assert.equal(res.noiseDb, -38);
    assert.equal(res.silences.length, 2, `expected 2 silences, got ${JSON.stringify(res.silences)}`);
    assert.equal(res.activeSpans.length, 3, `expected 3 activeSpans, got ${JSON.stringify(res.activeSpans)}`);
    assert.equal(res.splitPoints.length, 2, `expected 2 splitPoints, got ${JSON.stringify(res.splitPoints)}`);

    assert.ok(Math.abs(res.silences[0].startSeconds - 0.6) < 0.08);
    assert.ok(Math.abs(res.silences[0].endSeconds - 1.2) < 0.08);
    assert.ok(Math.abs(res.silences[1].startSeconds - 1.8) < 0.08);
    assert.ok(Math.abs(res.silences[1].endSeconds - 2.4) < 0.08);

    assert.ok(Math.abs(res.splitPoints[0] - 0.9) < 0.08, `splitPoint[0]=${res.splitPoints[0]}`);
    assert.ok(Math.abs(res.splitPoints[1] - 2.1) < 0.08, `splitPoint[1]=${res.splitPoints[1]}`);

    for (const s of [...res.silences, ...res.activeSpans]) {
      assert.ok(decimalPlaces(s.startSeconds) <= 4);
      assert.ok(decimalPlaces(s.endSeconds) <= 4);
      assert.ok(decimalPlaces(s.durationSeconds) <= 4);
    }

    // Trailing silence reaching end of file (without silence_end) is still captured
    const trailing = await detectAudioSilences({
      path: relPath('trailing-silence.wav'),
      noiseDb: -38,
      minDurationSec: 0.25,
    });
    assert.equal(trailing.silences.length, 1);
    assert.ok(Math.abs(trailing.silences[0].startSeconds - 0.8) < 0.08);
    assert.ok(Math.abs(trailing.silences[0].endSeconds - 2.0) < 0.08);
    assert.equal(trailing.activeSpans.length, 1);
    assert.equal(trailing.splitPoints.length, 0, 'trailing silence is not an interior split point');
  });

  test('detectAudioBeats detects 120 BPM click track with accurate grid timing and 24 fps frames', async () => {
    const res = await detectAudioBeats({
      path: relPath('clicks-120bpm.wav'),
      startSeconds: 0,
      windowSeconds: 10,
      minBpm: 60,
      maxBpm: 180,
      fps: 24,
    });

    assert.equal(res.hasAudio, true);
    assert.equal(res.sampleRateHz, 48000);
    assert.ok(res.bpm >= 118 && res.bpm <= 122, `expected BPM in 118..122, got ${res.bpm}`);
    assert.ok(decimalPlaces(res.bpm) <= 2);
    assert.ok(res.confidence > 0.4, `expected confidence > 0.4, got ${res.confidence}`);
    assert.ok(decimalPlaces(res.confidence) <= 4);
    assert.ok(res.beats.length >= 19 && res.beats.length <= 21, `expected 19..21 beats, got ${res.beats.length}`);
    assert.ok(res.firstBeatSeconds !== null && res.firstBeatSeconds < 0.1);
    assert.ok(res.downbeats.length >= 4);

    // Median timing error against exact 0.500s grid must be < 0.03s
    const errors = res.beats
      .map((b) => Math.abs(b.seconds - Math.round(b.seconds * 2) / 2))
      .sort((a, b) => a - b);
    const medianError = errors[Math.floor(errors.length / 2)];
    assert.ok(medianError < 0.03, `expected median grid error < 0.03s, got ${medianError}s`);

    for (const b of res.beats) {
      assert.equal(b.frame, Math.round(b.seconds * 24));
      assert.ok(decimalPlaces(b.seconds) <= 4);
      assert.ok(decimalPlaces(b.strength) <= 4);
    }
  });
});
