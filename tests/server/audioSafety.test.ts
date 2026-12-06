import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Only the pure checks and the rejection paths are tested here. Every rejection happens before anything is
// written to assets/voices, so no file is created and no speech engine or network call is made.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-safety-test-'));
const savedRoots = process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS;
process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS = TMP;

const { isWavBuffer, saveCharacterVoiceAnchor } = await import('../../server/drama3Engine');
const { loopbackUrl, studioMediaPath } = await import('../../server/safePaths');

after(() => {
  if (savedRoots === undefined) delete process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS;
  else process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS = savedRoots;
  fs.rmSync(TMP, { recursive: true, force: true });
});

function minimalWav(): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  return header;
}

test('isWavBuffer accepts a minimal RIFF/WAVE header', () => {
  assert.equal(isWavBuffer(minimalWav()), true);
});

test('isWavBuffer rejects an MP3-like buffer, text and an empty buffer', () => {
  assert.equal(isWavBuffer(Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0, 0, 0])), false, 'ID3 MP3 header');
  assert.equal(isWavBuffer(Buffer.from('this is not audio at all', 'utf8')), false, 'plain text');
  assert.equal(isWavBuffer(Buffer.alloc(0)), false, 'empty');
});

test('saveCharacterVoiceAnchor rejects a non-WAV buffer passed as wav', async () => {
  await assert.rejects(
    saveCharacterVoiceAnchor({
      characterId: 'zz_safety_test',
      buffer: Buffer.from('not a wav file', 'utf8'),
      ext: 'wav',
      referenceText: 'test',
    }),
    { message: 'The reference audio is not a valid WAV file.' }
  );
});

test('saveCharacterVoiceAnchor rejects an extension outside the allow-list', async () => {
  await assert.rejects(
    saveCharacterVoiceAnchor({
      characterId: 'zz_safety_test',
      buffer: minimalWav(),
      ext: 'exe',
      referenceText: 'test',
    }),
    { message: 'Reference audio must be a WAV, MP3, OGG, FLAC, M4A or WebM file.' }
  );
});

test('loopbackUrl accepts localhost and rejects another host', () => {
  assert.equal(loopbackUrl('http://127.0.0.1:8880/v1', 'Test'), 'http://127.0.0.1:8880/v1');
  assert.throws(() => loopbackUrl('https://example.com/v1', 'Test'), /must point at this computer/);
});

test('studioMediaPath accepts a file inside an allowed root and rejects a file outside', () => {
  const inside = path.join(TMP, 'reference.wav');
  fs.writeFileSync(inside, minimalWav());
  assert.equal(studioMediaPath(inside, 'Test'), fs.realpathSync(inside));
  assert.throws(() => studioMediaPath(path.join(process.cwd(), 'package.json'), 'Test'), /must be inside the studio/);
});
