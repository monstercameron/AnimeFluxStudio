import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deliveryCodec,
  deliveryNames,
  deliverySchema,
  encoderMode,
  masteringSchema,
  youtubeVideoKbps,
} from '../../src/core/delivery.ts';

test('deliverySchema accepts the five delivery presets and rejects anything else', () => {
  for (const id of ['mp4_h264', 'youtube_sdr', 'mp4_av1', 'mp4_hevc', 'mp4_evc']) {
    assert.equal(deliverySchema.safeParse(id).success, true, id);
  }
  assert.equal(deliverySchema.safeParse('mp4_vp9').success, false);
});

test('every delivery preset has a readable name', () => {
  for (const id of Object.keys(deliveryCodec)) {
    assert.ok(deliveryNames[id as keyof typeof deliveryNames]?.length > 0, id);
  }
  assert.equal(deliveryNames.youtube_sdr, 'YouTube · SDR upload');
});

test('each delivery preset is encoded with the codec its name promises', () => {
  assert.deepEqual(deliveryCodec, {
    mp4_h264: 'h264',
    youtube_sdr: 'h264',
    mp4_av1: 'av1',
    mp4_hevc: 'hevc',
    mp4_evc: 'evc',
  });
});

test('encoderMode accepts auto, nvenc and cpu only', () => {
  for (const mode of ['auto', 'nvenc', 'cpu']) assert.equal(encoderMode.safeParse(mode).success, true, mode);
  assert.equal(encoderMode.safeParse('amf').success, false);
});

test('mastering fills in the loudness range when it is left out', () => {
  const parsed = masteringSchema.parse({ targetLufs: -14, ceilingDbtp: -1 });
  assert.deepEqual(parsed, { targetLufs: -14, ceilingDbtp: -1, rangeLu: 11 });
});

test('mastering accepts its limits exactly and rejects values just beyond them', () => {
  const ok = (over: object) => masteringSchema.safeParse({ targetLufs: -14, ceilingDbtp: -1, ...over }).success;
  assert.equal(ok({ targetLufs: -70 }), true);
  assert.equal(ok({ targetLufs: -5 }), true);
  assert.equal(ok({ targetLufs: -70.1 }), false);
  assert.equal(ok({ targetLufs: -4.9 }), false);
  assert.equal(ok({ ceilingDbtp: 0 }), true);
  assert.equal(ok({ ceilingDbtp: 0.1 }), false);
  assert.equal(ok({ rangeLu: 1 }), true);
  assert.equal(ok({ rangeLu: 0 }), false);
  assert.equal(ok({ rangeLu: 50 }), true);
  assert.equal(ok({ rangeLu: 51 }), false);
});

test('mastering refuses keys it does not know about', () => {
  const result = masteringSchema.safeParse({ targetLufs: -14, ceilingDbtp: -1, gainDb: 3 });
  assert.equal(result.success, false);
});

test('the YouTube video bitrate follows the frame size tiers at 30 fps', () => {
  const tiers: Array<[number, number]> = [
    [2160, 40000],
    [1440, 16000],
    [1080, 8000],
    [720, 5000],
    [480, 2500],
    [360, 1000],
  ];
  for (const [edge, kbps] of tiers) assert.equal(youtubeVideoKbps(edge, 30), kbps, `${edge}p`);
});

test('the YouTube video bitrate steps up at each tier boundary and above 30 fps uses the higher rate', () => {
  assert.equal(youtubeVideoKbps(1079, 30), 5000);
  assert.equal(youtubeVideoKbps(1080, 30), 8000);
  assert.equal(youtubeVideoKbps(719, 30), 2500);
  assert.equal(youtubeVideoKbps(720, 30), 5000);
  assert.equal(youtubeVideoKbps(1080, 60), 12000);
  assert.equal(youtubeVideoKbps(2160, 60), 60000);
  assert.equal(youtubeVideoKbps(1080, 29.97), 8000);
});
