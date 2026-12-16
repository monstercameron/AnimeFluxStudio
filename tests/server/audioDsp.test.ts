import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { blankSequence, type CutClip, type Sequence } from '../../src/core/sequence.ts';
import { reverbPresets, sampleRate, type AudioCue, type AudioFx } from '../../src/core/sequenceAudio.ts';
import { buildAudioFxFilters, withMixWindow } from '../../server/sequenceMix.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let origCwd = '';
let tmpDir = '';

/** Write a stereo IEEE 754 float32 WAV at 48 kHz from a sample generator. */
async function writeStereoWav(file: string, seconds: number, sampleAt: (index: number, t: number) => [number, number]) {
  const frames = Math.round(seconds * sampleRate);
  const channels = 2;
  const dataBytes = frames * channels * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20); // IEEE float
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 4, 28);
  buf.writeUInt16LE(channels * 4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    const [l, r] = sampleAt(i, i / sampleRate);
    buf.writeFloatLE(l, 44 + i * 8);
    buf.writeFloatLE(r, 44 + i * 8 + 4);
  }
  await fs.writeFile(file, buf);
}

interface WavData {
  channels: number;
  rate: number;
  frames: number;
  samples: Float32Array;
}

/** Parse a pcm_f32le WAV file into interleaved Float32 samples. */
async function readFloatWav(file: string): Promise<WavData> {
  const buf = await fs.readFile(file);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  let offset = 12;
  let channels = 0;
  let rate = 0;
  let audioFormat = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      audioFormat = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataSize = size;
      break;
    }
    offset = body + size + (size % 2);
  }
  assert.equal(audioFormat, 3, 'Expected IEEE float32 WAV');
  assert.equal(bitsPerSample, 32, 'Expected 32-bit float samples');
  assert.ok(dataStart >= 0, 'Missing data chunk');
  const count = dataSize / 4;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = buf.readFloatLE(dataStart + i * 4);
  return { channels, rate, frames: count / channels, samples: out };
}

function channelRmsDbfs(wav: WavData, channel: number, startSec: number, endSec: number): number {
  const a = Math.max(0, Math.round(startSec * wav.rate));
  const b = Math.min(wav.frames, Math.round(endSec * wav.rate));
  assert.ok(b > a, `Empty measurement window [${startSec}, ${endSec})`);
  let sumSq = 0;
  for (let i = a; i < b; i++) {
    const v = wav.samples[i * wav.channels + channel];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / (b - a));
  return rms <= 1e-12 ? -240 : 20 * Math.log10(rms);
}

function makeCue(n: number, assetPath: string, length: number, extra: Partial<AudioCue> = {}): AudioCue {
  return {
    id: uuid(n),
    role: 'sfx',
    label: `cue-${n}`,
    path: assetPath,
    sourceDuration: length,
    at: 0,
    sourceIn: 0,
    sourceOut: length,
    length,
    loop: false,
    fadeIn: 0,
    fadeOut: 0,
    ...extra,
  };
}

function makeSeq(cues: AudioCue[], durationSec = 2, extra: Partial<Sequence> = {}): Sequence {
  const clip: CutClip = {
    id: uuid(99),
    path: 'assets/placeholder.mp4',
    duration: durationSec,
    start: 0,
    end: durationSec,
    effect: 'none',
    twos: false,
    mute: true,
  };
  return {
    ...blankSequence(),
    name: 'dsp-test',
    fps: 24,
    clips: [clip],
    audioCues: cues,
    ...extra,
  };
}

async function renderWindow(seq: Sequence, durationSec: number, stem?: 'production' | 'dialogue' | 'music' | 'sfx' | 'music_effects'): Promise<WavData> {
  return withMixWindow(seq, 0, durationSec, async (file) => readFloatWav(file), stem);
}

before(async () => {
  origCwd = process.cwd();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anime-audio-dsp-'));
  await fs.mkdir(path.join(tmpDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'exports'), { recursive: true });

  const ampMinus6 = 10 ** (-6 / 20);
  const ampMinus50 = 10 ** (-50 / 20);
  const ampMinus3 = 10 ** (-3 / 20);

  // 80 Hz and 2 kHz pure sine tones at -6 dBFS
  await writeStereoWav(path.join(tmpDir, 'assets', 'sine80.wav'), 1.0, (_, t) => {
    const s = ampMinus6 * Math.sin(2 * Math.PI * 80 * t);
    return [s, s];
  });
  await writeStereoWav(path.join(tmpDir, 'assets', 'sine2k.wav'), 1.0, (_, t) => {
    const s = ampMinus6 * Math.sin(2 * Math.PI * 2000 * t);
    return [s, s];
  });

  // Gate test: 0..0.5s -6 dBFS 1 kHz tone, 0.5..1.0s -50 dBFS 1 kHz noise floor
  await writeStereoWav(path.join(tmpDir, 'assets', 'gate-test.wav'), 1.0, (_, t) => {
    const amp = t < 0.5 ? ampMinus6 : ampMinus50;
    const s = amp * Math.sin(2 * Math.PI * 1000 * t);
    return [s, s];
  });

  // Sibilance test: 7 kHz tone at -6 dBFS
  await writeStereoWav(path.join(tmpDir, 'assets', 'sibilance7k.wav'), 1.0, (_, t) => {
    const s = ampMinus6 * Math.sin(2 * Math.PI * 7000 * t);
    return [s, s];
  });

  // Impulse test: 0..0.08s 1 kHz burst at -3 dBFS followed by pure digital silence until 1.2s
  await writeStereoWav(path.join(tmpDir, 'assets', 'impulse.wav'), 1.2, (_, t) => {
    if (t >= 0.08) return [0, 0];
    const s = ampMinus3 * Math.sin(2 * Math.PI * 1000 * t);
    return [s, s];
  });

  process.chdir(tmpDir);
});

after(async () => {
  process.chdir(origCwd);
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

test('buildAudioFxFilters emits filters in studio signal order with exact makeup handling', () => {
  assert.deepEqual(buildAudioFxFilters(undefined), []);
  assert.deepEqual(buildAudioFxFilters({}), []);
  assert.deepEqual(buildAudioFxFilters({ eq: { lowDb: 0, midDb: 0, highDb: 0 }, deesser: 0, reverb: { preset: 'room', wet: 0 } }), []);

  const full: AudioFx = {
    gate: { thresholdDb: -90, releaseMs: 100 },
    eq: { highpassHz: 100, lowpassHz: 12000, lowDb: 2, midHz: 2000, midDb: -3, midQ: 1.5, highDb: 1.5 },
    deesser: 0.4,
    compressor: { thresholdDb: -60, ratio: 4, attackMs: 5, releaseMs: 80, makeupDb: -4 },
    reverb: { preset: 'hall', wet: 0.35, decay: 2.0 },
  };
  const steps = buildAudioFxFilters(full);
  assert.ok(steps[0].startsWith('agate=threshold=0.000032:'));
  assert.equal(steps[1], 'highpass=f=100');
  assert.equal(steps[2], 'lowpass=f=12000');
  assert.equal(steps[3], 'bass=g=2:f=120:w=0.7');
  assert.equal(steps[4], 'equalizer=f=2000:t=q:w=1.5:g=-3');
  assert.equal(steps[5], 'treble=g=1.5:f=6000:w=0.7');
  assert.equal(steps[6], 'deesser=i=0.4:m=0.5:f=0.5:s=o');
  assert.ok(steps[7].startsWith('acompressor=threshold=0.001:ratio=4:attack=5:release=80:makeup=1'));
  assert.equal(steps[8], 'volume=-4dB');
  assert.ok(steps[9].startsWith('aecho='));

  // Positive makeupDb uses acompressor makeup directly with no extra volume step
  const posComp = buildAudioFxFilters({ compressor: { thresholdDb: -18, ratio: 3, makeupDb: 6 } });
  assert.equal(posComp.length, 1);
  assert.ok(posComp[0].includes(':makeup=1.995262'));
});

test('EQ highpass at 1000 Hz attenuates 80 Hz by >15 dB while preserving 2 kHz', async () => {
  const hpFx: AudioFx = { eq: { highpassHz: 1000 } };

  const dry80 = await renderWindow(makeSeq([makeCue(1, 'assets/sine80.wav', 1.0)], 1.0), 1.0);
  const wet80 = await renderWindow(makeSeq([makeCue(1, 'assets/sine80.wav', 1.0, { fx: hpFx })], 1.0), 1.0);
  const drop80Db = channelRmsDbfs(dry80, 0, 0.15, 0.9) - channelRmsDbfs(wet80, 0, 0.15, 0.9);
  assert.ok(drop80Db > 35, `Expected 80 Hz attenuation > 35 dB, got ${drop80Db.toFixed(3)} dB`);

  const dry2k = await renderWindow(makeSeq([makeCue(2, 'assets/sine2k.wav', 1.0)], 1.0), 1.0);
  const wet2k = await renderWindow(makeSeq([makeCue(2, 'assets/sine2k.wav', 1.0, { fx: hpFx })], 1.0), 1.0);
  const drop2kDb = Math.abs(channelRmsDbfs(dry2k, 0, 0.15, 0.9) - channelRmsDbfs(wet2k, 0, 0.15, 0.9));
  assert.ok(drop2kDb < 1.5, `Expected 2 kHz preserved (< 1.5 dB change), got ${drop2kDb.toFixed(3)} dB`);
});

test('noise gate silences -50 dB noise floor while passing -6 dB tone', async () => {
  const gateFx: AudioFx = { gate: { thresholdDb: -25, releaseMs: 40 } };

  const dry = await renderWindow(makeSeq([makeCue(1, 'assets/gate-test.wav', 1.0)], 1.0), 1.0);
  const gated = await renderWindow(makeSeq([makeCue(1, 'assets/gate-test.wav', 1.0, { fx: gateFx })], 1.0), 1.0);

  const dryTone = channelRmsDbfs(dry, 0, 0.1, 0.45);
  const gatedTone = channelRmsDbfs(gated, 0, 0.1, 0.45);
  assert.ok(Math.abs(dryTone - gatedTone) < 1.0, `Expected -6 dB tone preserved within 1 dB (dry=${dryTone.toFixed(3)}, gated=${gatedTone.toFixed(3)})`);

  const dryNoise = channelRmsDbfs(dry, 0, 0.65, 0.95);
  const gatedNoise = channelRmsDbfs(gated, 0, 0.65, 0.95);
  const noiseDropDb = dryNoise - gatedNoise;
  assert.ok(noiseDropDb > 20, `Expected -50 dB noise floor attenuated > 20 dB (dry=${dryNoise.toFixed(3)}, gated=${gatedNoise.toFixed(3)}, drop=${noiseDropDb.toFixed(3)} dB)`);
});

test('compressor and de-esser execute cleanly and measurably shape dynamics and sibilance', async () => {
  const dry2k = await renderWindow(makeSeq([makeCue(1, 'assets/sine2k.wav', 1.0)], 1.0), 1.0);
  const comp = await renderWindow(
    makeSeq([makeCue(1, 'assets/sine2k.wav', 1.0, { fx: { compressor: { thresholdDb: -24, ratio: 8, attackMs: 5, releaseMs: 50, makeupDb: 0 } } })], 1.0),
    1.0,
  );
  const compNegMakeup = await renderWindow(
    makeSeq([makeCue(1, 'assets/sine2k.wav', 1.0, { fx: { compressor: { thresholdDb: -24, ratio: 8, attackMs: 5, releaseMs: 50, makeupDb: -6 } } })], 1.0),
    1.0,
  );

  const dryRms = channelRmsDbfs(dry2k, 0, 0.2, 0.9);
  const compRms = channelRmsDbfs(comp, 0, 0.2, 0.9);
  const negRms = channelRmsDbfs(compNegMakeup, 0, 0.2, 0.9);
  const compReductionDb = dryRms - compRms;
  assert.ok(compReductionDb > 8, `Expected compressor reduction > 8 dB, got ${compReductionDb.toFixed(3)} dB`);
  const makeupDeltaDb = compRms - negRms;
  assert.ok(Math.abs(makeupDeltaDb - 6) < 0.25, `Expected -6 dB negative makeup delta, got ${makeupDeltaDb.toFixed(3)} dB`);

  const drySib = await renderWindow(makeSeq([makeCue(2, 'assets/sibilance7k.wav', 1.0)], 1.0), 1.0);
  const deessed = await renderWindow(
    makeSeq([makeCue(2, 'assets/sibilance7k.wav', 1.0, { fx: { deesser: 0.8 } })], 1.0),
    1.0,
  );
  const sibDropDb = channelRmsDbfs(drySib, 0, 0.15, 0.9) - channelRmsDbfs(deessed, 0, 0.15, 0.9);
  assert.ok(sibDropDb > 1.5, `Expected de-esser to attenuate 7 kHz sibilance by > 1.5 dB, got ${sibDropDb.toFixed(3)} dB`);
});

test('all 6 reverb presets execute cleanly and create measurable reverberant tail after impulse stops', async () => {
  const dry = await renderWindow(makeSeq([makeCue(1, 'assets/impulse.wav', 1.2)], 1.2), 1.2);
  const dryTailDb = channelRmsDbfs(dry, 0, 0.1, 1.1);
  assert.ok(dryTailDb < -120, `Expected silent dry tail, got ${dryTailDb.toFixed(3)} dBFS`);

  const tailByPreset = new Map<string, number>();
  const lateTailByPreset = new Map<string, number>();

  for (const preset of reverbPresets) {
    const wet = await renderWindow(
      makeSeq([makeCue(1, 'assets/impulse.wav', 1.2, { fx: { reverb: { preset, wet: 0.45 } } })], 1.2),
      1.2,
    );
    const tailDb = channelRmsDbfs(wet, 0, 0.1, 1.1);
    const lateDb = channelRmsDbfs(wet, 0, 0.3, 1.1);
    tailByPreset.set(preset, tailDb);
    lateTailByPreset.set(preset, lateDb);
    assert.ok(tailDb > -50, `Expected measurable tail (> -50 dBFS) for preset "${preset}", got ${tailDb.toFixed(3)} dBFS`);
  }

  // Larger spaces (hall, dream) sustain much more late tail energy after 0.3 s than intimate room
  assert.ok(
    lateTailByPreset.get('hall')! > lateTailByPreset.get('room')! + 20,
    `Expected hall late tail (${lateTailByPreset.get('hall')!.toFixed(2)} dBFS) > room (${lateTailByPreset.get('room')!.toFixed(2)} dBFS) + 20 dB`,
  );
  assert.ok(
    lateTailByPreset.get('dream')! > lateTailByPreset.get('room')! + 20,
    `Expected dream late tail (${lateTailByPreset.get('dream')!.toFixed(2)} dBFS) > room (${lateTailByPreset.get('room')!.toFixed(2)} dBFS) + 20 dB`,
  );
});

test('bus-level DSP applies selectively to its target bus and preserves stereo/mono mix summing', async () => {
  const cues: AudioCue[] = [
    makeCue(1, 'assets/sine80.wav', 1.0, { role: 'dialogue' }),
    makeCue(2, 'assets/sine2k.wav', 1.0, { role: 'sfx' }),
  ];
  const drySeq = makeSeq(cues, 1.0);
  const busFxSeq = makeSeq(cues, 1.0, {
    buses: { dialogue: { fx: { eq: { highpassHz: 1000 } } } },
  });

  // Dialogue stem drops > 35 dB due to bus highpass
  const dryDial = await renderWindow(drySeq, 1.0, 'dialogue');
  const wetDial = await renderWindow(busFxSeq, 1.0, 'dialogue');
  const dialDropDb = channelRmsDbfs(dryDial, 0, 0.15, 0.9) - channelRmsDbfs(wetDial, 0, 0.15, 0.9);
  assert.ok(dialDropDb > 35, `Expected dialogue bus highpass drop > 35 dB, got ${dialDropDb.toFixed(3)} dB`);

  // SFX stem is completely untouched by dialogue bus FX
  const drySfx = await renderWindow(drySeq, 1.0, 'sfx');
  const wetSfx = await renderWindow(busFxSeq, 1.0, 'sfx');
  const sfxDiffDb = Math.abs(channelRmsDbfs(drySfx, 0, 0.15, 0.9) - channelRmsDbfs(wetSfx, 0, 0.15, 0.9));
  assert.ok(sfxDiffDb < 0.01, `Expected SFX bus unchanged (< 0.01 dB), got ${sfxDiffDb.toFixed(5)} dB`);

  // Full stereo mix with bus FX has ~3 dB less total energy than dry dual-tone mix (only 2 kHz survives)
  const dryMix = await renderWindow(drySeq, 1.0);
  const wetMix = await renderWindow(busFxSeq, 1.0);
  assert.equal(wetMix.channels, 2);
  const sfxOnlyRms = channelRmsDbfs(drySfx, 0, 0.15, 0.9);
  const wetMixRms = channelRmsDbfs(wetMix, 0, 0.15, 0.9);
  assert.ok(Math.abs(wetMixRms - sfxOnlyRms) < 0.1, `Expected full mix (${wetMixRms.toFixed(3)} dBFS) to match unattenuated SFX (${sfxOnlyRms.toFixed(3)} dBFS)`);
  assert.ok(channelRmsDbfs(dryMix, 0, 0.15, 0.9) - wetMixRms > 2.5, 'Dry dual-tone mix should be ~3 dB hotter than highpassed mix');

  // Mono downmix with bus DSP outputs 1 channel with matching level
  const monoMix = await renderWindow({ ...busFxSeq, channelMode: 'mono' }, 1.0);
  assert.equal(monoMix.channels, 1);
  assert.ok(Math.abs(channelRmsDbfs(monoMix, 0, 0.15, 0.9) - sfxOnlyRms) < 0.1);
});

test('stereo panPoints smoothly shifts balance from left-dominant to centered to right-dominant', async () => {
  const dry = await renderWindow(makeSeq([makeCue(1, 'assets/sine2k.wav', 1.0)], 1.0), 1.0);
  const panned = await renderWindow(
    makeSeq([
      makeCue(1, 'assets/sine2k.wav', 1.0, {
        panPoints: [{ at: 0, pan: -1 }, { at: 1, pan: 1 }],
      }),
    ], 1.0),
    1.0,
  );

  const dryRms = channelRmsDbfs(dry, 0, 0, 0.25);

  // First 0.25 s: pan moves -1 -> -0.5, so Left stays at full 1.0 while Right averages ~0.25 (-12 dB)
  const startL = channelRmsDbfs(panned, 0, 0, 0.25);
  const startR = channelRmsDbfs(panned, 1, 0, 0.25);
  assert.ok(Math.abs(startL - dryRms) < 0.1, `Expected full Left in [0, 0.25] (L=${startL.toFixed(3)}, dry=${dryRms.toFixed(3)})`);
  assert.ok(startL - startR > 10, `Expected Left-dominant in [0, 0.25] (L=${startL.toFixed(3)}, R=${startR.toFixed(3)})`);

  // Center [0.45, 0.55]: pan crosses 0, Left and Right should be balanced
  const midL = channelRmsDbfs(panned, 0, 0.45, 0.55);
  const midR = channelRmsDbfs(panned, 1, 0.45, 0.55);
  assert.ok(Math.abs(midL - midR) < 0.2, `Expected balanced stereo around 0.5 s (L=${midL.toFixed(3)}, R=${midR.toFixed(3)})`);

  // Last 0.25 s: pan moves +0.5 -> +1, so Right stays at full 1.0 while Left averages ~0.25 (-12 dB)
  const endL = channelRmsDbfs(panned, 0, 0.75, 1.0);
  const endR = channelRmsDbfs(panned, 1, 0.75, 1.0);
  assert.ok(Math.abs(endR - dryRms) < 0.1, `Expected full Right in [0.75, 1.0] (R=${endR.toFixed(3)}, dry=${dryRms.toFixed(3)})`);
  assert.ok(endR - endL > 10, `Expected Right-dominant in [0.75, 1.0] (L=${endL.toFixed(3)}, R=${endR.toFixed(3)})`);
});
