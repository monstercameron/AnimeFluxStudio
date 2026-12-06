import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_FORMATS,
  FACTORY_DEFAULTS,
  IMAGE_METHODS,
  IMAGE_MODELS,
  IMAGE_QUALITIES,
  SHEET_SIZES,
  SOUND_LENGTH,
  SOUND_MODELS,
  SPEECH_MODELS,
  VIDEO_MODELS,
  VIDEO_RESOLUTIONS,
  VOICE_DESIGN_MODELS,
  cleanDefaults,
  type StudioDefaults,
} from '../../src/core/studioSettings.ts';

const choiceLists = {
  SPEECH_MODELS,
  AUDIO_FORMATS,
  VOICE_DESIGN_MODELS,
  SOUND_MODELS,
  IMAGE_METHODS,
  IMAGE_MODELS,
  IMAGE_QUALITIES,
  SHEET_SIZES,
  VIDEO_MODELS,
  VIDEO_RESOLUTIONS,
};

test('cleanDefaults gives the factory defaults when nothing was saved', () => {
  assert.deepEqual(cleanDefaults(null), FACTORY_DEFAULTS);
  assert.deepEqual(cleanDefaults(undefined), FACTORY_DEFAULTS);
  assert.deepEqual(cleanDefaults({}), FACTORY_DEFAULTS);
});

test('the factory defaults are already valid, so cleaning them changes nothing', () => {
  assert.deepEqual(cleanDefaults(FACTORY_DEFAULTS), FACTORY_DEFAULTS);
});

test('every choice list has unique ids, and every factory default is one of its own list', () => {
  for (const [name, list] of Object.entries(choiceLists)) {
    const ids = list.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `${name} has a duplicate id`);
  }
  assert.ok(SPEECH_MODELS.some((c) => c.id === FACTORY_DEFAULTS.speechModel));
  assert.ok(AUDIO_FORMATS.some((c) => c.id === FACTORY_DEFAULTS.audioFormat));
  assert.ok(VOICE_DESIGN_MODELS.some((c) => c.id === FACTORY_DEFAULTS.voiceDesignModel));
  assert.ok(SOUND_MODELS.some((c) => c.id === FACTORY_DEFAULTS.soundModel));
  assert.ok(IMAGE_MODELS.some((c) => c.id === FACTORY_DEFAULTS.imageModel));
  assert.ok(VIDEO_MODELS.some((c) => c.id === FACTORY_DEFAULTS.videoModel));
  assert.ok(VIDEO_RESOLUTIONS.some((c) => c.id === FACTORY_DEFAULTS.videoResolution));
  assert.ok(SHEET_SIZES.some((c) => c.id === FACTORY_DEFAULTS.sheetSize));
});

test('every audio format is an MP3, because every saved sound is one', () => {
  for (const f of AUDIO_FORMATS) assert.ok(f.id.startsWith('mp3_'), f.id);
});

test('an unknown choice falls back to the base value, and the base can be other than the factory one', () => {
  assert.equal(cleanDefaults({ speechModel: 'eleven_v9' }).speechModel, FACTORY_DEFAULTS.speechModel);
  const base: StudioDefaults = { ...FACTORY_DEFAULTS, speechModel: 'eleven_v3' };
  assert.equal(cleanDefaults({ speechModel: 'nope' }, base).speechModel, 'eleven_v3');
  assert.equal(cleanDefaults({ imageMethod: 'ftp' as never }).imageMethod, 'desktop');
  assert.equal(cleanDefaults({ imageMethod: 'api' }).imageMethod, 'api');
});

test('numbers outside their range are clamped to the nearest limit', () => {
  const c = cleanDefaults({ stability: 1.7, similarity: -3, promptInfluence: 2 });
  assert.equal(c.stability, 1);
  assert.equal(c.similarity, 0);
  assert.equal(c.promptInfluence, 1);
});

test('sound lengths are clamped to the documented 0.5 to 30 second range', () => {
  assert.equal(SOUND_LENGTH.min, 0.5);
  assert.equal(SOUND_LENGTH.max, 30);
  const c = cleanDefaults({ effectLengthSec: 0, musicLengthSec: 100 });
  assert.equal(c.effectLengthSec, 0.5);
  assert.equal(c.musicLengthSec, 30);
});

test('a number that is not finite, or not a number at all, falls back to the base value', () => {
  for (const bad of ['high', Number.NaN, Number.POSITIVE_INFINITY, null]) {
    assert.equal(cleanDefaults({ stability: bad as never }).stability, FACTORY_DEFAULTS.stability, String(bad));
  }
});

test('builtInVoices keeps only a real boolean', () => {
  assert.equal(cleanDefaults({ builtInVoices: false }).builtInVoices, false);
  assert.equal(cleanDefaults({ builtInVoices: 'false' as never }).builtInVoices, true);
});

test('an OpenAI address is trimmed and loses trailing slashes', () => {
  assert.equal(cleanDefaults({ openaiBaseUrl: ' https://api.example.com/v1/// ' }).openaiBaseUrl, 'https://api.example.com/v1');
  assert.equal(cleanDefaults({ openaiBaseUrl: 'http://localhost:9000' }).openaiBaseUrl, 'http://localhost:9000');
});

test('an empty OpenAI address means OpenAI itself, while a non-web or unreadable address falls back', () => {
  assert.equal(cleanDefaults({ openaiBaseUrl: '   ' }, { ...FACTORY_DEFAULTS, openaiBaseUrl: 'http://localhost:9000' }).openaiBaseUrl, '');
  const base = { ...FACTORY_DEFAULTS, openaiBaseUrl: 'http://localhost:9000' };
  for (const bad of ['javascript:alert(1)', 'ftp://files.example', 'not a url', 'https://exa mple.com']) {
    assert.equal(cleanDefaults({ openaiBaseUrl: bad }, base).openaiBaseUrl, 'http://localhost:9000', bad);
  }
});

test('a hand-typed image model is kept when it is a plain model name, and refused otherwise', () => {
  assert.equal(cleanDefaults({ imageModel: '  gpt-image-1  ' }).imageModel, 'gpt-image-1');
  assert.equal(cleanDefaults({ imageModel: 'a'.repeat(80) }).imageModel, 'a'.repeat(80));
  assert.equal(cleanDefaults({ imageModel: 'a'.repeat(81) }).imageModel, FACTORY_DEFAULTS.imageModel);
  assert.equal(cleanDefaults({ imageModel: 'gpt image' }).imageModel, FACTORY_DEFAULTS.imageModel);
  assert.equal(cleanDefaults({ imageModel: '-gpt' }).imageModel, FACTORY_DEFAULTS.imageModel);
});
