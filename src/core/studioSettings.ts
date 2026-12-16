// What the Settings page can change about speech, sound, images and video, and the choices it offers. Shared by the
// studio server, the MCP server and the page, so all three agree. No secrets live here.
//
// Every id below is listed in the ElevenLabs documentation (read 2026-12-05):
//   Speech, sound and voice-design models   https://elevenlabs.io/docs/overview/models
//   Audio formats (output_format)           https://elevenlabs.io/docs/api-reference/text-to-speech/convert
//   Sound length and prompt influence       https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert

export interface Choice {
  id: string;
  /** What the person sees in the list. */
  name: string;
}

export const SPEECH_MODELS: Choice[] = [
  { id: 'eleven_multilingual_v2', name: 'Multilingual v2: steady and lifelike, 29 languages' },
  { id: 'eleven_v3', name: 'Eleven v3: natural and expressive, 70+ languages' },
  { id: 'eleven_v4', name: 'Eleven v4: highest quality and most expressive, 90+ languages' },
  { id: 'eleven_v4_turbo', name: 'Eleven v4 Turbo: expressive and quick, 90+ languages' },
  { id: 'eleven_flash_v2_5', name: 'Flash v2.5: fastest and lowest cost, 32 languages' },
  { id: 'eleven_flash_v2', name: 'Flash v2: fast, English only' },
];

/** MP3 only: every saved line and sound in the studio is an MP3 file. */
export const AUDIO_FORMATS: Choice[] = [
  { id: 'mp3_44100_64', name: 'Smaller files (64 kbps)' },
  { id: 'mp3_44100_96', name: 'Balanced (96 kbps)' },
  { id: 'mp3_44100_128', name: 'Standard (128 kbps)' },
  { id: 'mp3_44100_192', name: 'Best (192 kbps, needs the Creator plan or above)' },
];

export const VOICE_DESIGN_MODELS: Choice[] = [
  { id: 'eleven_multilingual_ttv_v2', name: 'Multilingual v2: matches the Multilingual v2 speech model' },
  { id: 'eleven_ttv_v3', name: 'Eleven v3: more expressive, 70+ languages' },
];

export const SOUND_MODELS: Choice[] = [
  { id: 'eleven_text_to_sound_v3', name: 'Sound v3: current, follows several instructions at once' },
  { id: 'eleven_text_to_sound_v2', name: 'Sound v2: older, being retired on 1 March 2027' },
];

/** Limits the ElevenLabs sound endpoint documents for the length of one sound. */
export const SOUND_LENGTH = { min: 0.5, max: 30 } as const;

// ---------------------------------------------------------------- images (OpenAI / ChatGPT)

/** How character art is made: pasted in from the ChatGPT app, or made through the OpenAI API. */
export const IMAGE_METHODS: Choice[] = [
  { id: 'desktop', name: 'ChatGPT app: the studio writes the prompt, you paste the picture back' },
  { id: 'api', name: 'OpenAI API: the studio makes the picture itself, billed to the key' },
];

/** The image models the Cast page offered before Settings existed. Another model can be named by hand. */
export const IMAGE_MODELS: Choice[] = [
  { id: 'gpt-image-2.6-sunburst', name: 'gpt-image-2.6 Sunburst, the newest, for detailed work' },
  { id: 'gpt-image-2.6-flare', name: 'gpt-image-2.6 Flare, faster' },
  { id: 'gpt-image-2', name: 'gpt-image-2' },
];

export const IMAGE_QUALITIES: Choice[] = [
  { id: 'high', name: 'High' },
  { id: 'medium', name: 'Medium' },
  { id: 'low', name: 'Low, for quick tries' },
];

export const SHEET_SIZES: Choice[] = [
  { id: '1536x1024', name: 'Wide, 1536 by 1024' },
  { id: '1024x1024', name: 'Square, 1024 by 1024' },
  { id: '1024x1536', name: 'Tall, 1024 by 1536' },
];

// ---------------------------------------------------------------- video (fal.ai and this computer)

export const VIDEO_MODELS: Choice[] = [
  { id: 'minimax-h3-local', name: 'MiniMax H3, on this computer' },
  { id: 'kling-4.5-i2v', name: 'Kling 4.5 Preview (Image to Video), on fal.ai' },
  { id: 'kling-4.5-t2v', name: 'Kling 4.5 Preview (Text to Video), on fal.ai' },
  { id: 'kling-4.0-r2v', name: 'Kling 4.0 Reference to Video (V2V), on fal.ai' },
  { id: 'kling-4.0-flash-r2v', name: 'Kling 4.0 Flash Reference to Video (V2V), on fal.ai' },
  { id: 'seedance-2.5-us', name: 'Seedance 2.5, on fal.ai' },
  { id: 'seedance-2.5-flash', name: 'Seedance 2.5 Flash, for drafts, on fal.ai' },
  { id: 'seedance-2.0', name: 'Seedance 2.0, on fal.ai' },
  { id: 'seedance-2.0-fast', name: 'Seedance 2.0 Fast, on fal.ai' },
];

export const VIDEO_RESOLUTIONS: Choice[] = [
  { id: '480p', name: '480p, for drafts' },
  { id: '720p', name: '720p' },
  { id: '1080p', name: '1080p' },
];

/** A model name typed by hand: letters, digits and the punctuation model names use. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;

export interface StudioDefaults {
  speechModel: string;
  /** 0 to 1. Starting value for a newly cast voice; each cast member can then have their own. */
  stability: number;
  /** 0 to 1. Starting value for a newly cast voice; each cast member can then have their own. */
  similarity: number;
  audioFormat: string;
  voiceDesignModel: string;
  soundModel: string;
  effectLengthSec: number;
  musicLengthSec: number;
  /** 0 to 1. How closely a generated sound keeps to its description. */
  promptInfluence: number;
  /** Offer the voices built into this computer, and let a cast member with no voice speak with one. */
  builtInVoices: boolean;
  /** How the Cast page makes character art unless told otherwise. */
  imageMethod: 'desktop' | 'api';
  /** One of IMAGE_MODELS, or another OpenAI image model named by hand. */
  imageModel: string;
  imageQuality: 'high' | 'medium' | 'low';
  sheetSize: '1536x1024' | '1024x1024' | '1024x1536';
  /** Empty: OpenAI itself. Otherwise the address of a service that speaks the OpenAI images API. */
  openaiBaseUrl: string;
  /** The video model the Export dialog starts on. */
  videoModel: string;
  videoResolution: '480p' | '720p' | '1080p';
}

export const FACTORY_DEFAULTS: StudioDefaults = {
  speechModel: 'eleven_multilingual_v2',
  stability: 0.5,
  similarity: 0.75,
  audioFormat: 'mp3_44100_128',
  voiceDesignModel: 'eleven_multilingual_ttv_v2',
  soundModel: 'eleven_text_to_sound_v3',
  effectLengthSec: 3.5,
  musicLengthSec: 15,
  promptInfluence: 0.35,
  builtInVoices: true,
  imageMethod: 'desktop',
  imageModel: 'gpt-image-2.6-sunburst',
  imageQuality: 'high',
  sheetSize: '1536x1024',
  openaiBaseUrl: '',
  videoModel: 'seedance-2.5-us',
  videoResolution: '480p',
};

/** An http or https address with no spaces, else the fallback. Empty means "the service itself". */
function cleanAddress(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim().replace(/\/+$/, '');
  if (!v) return '';
  try {
    const url = new URL(v);
    return url.protocol === 'https:' || url.protocol === 'http:' ? v : fallback;
  } catch {
    return fallback;
  }
}

const clamp = (n: unknown, min: number, max: number, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;

const oneOf = (value: unknown, choices: Choice[], fallback: string) =>
  typeof value === 'string' && choices.some((c) => c.id === value) ? value : fallback;

/** Any saved or submitted values, brought back inside what the lists and limits above allow. */
export function cleanDefaults(raw: Partial<Record<keyof StudioDefaults, unknown>> | null | undefined, base: StudioDefaults = FACTORY_DEFAULTS): StudioDefaults {
  const r = raw ?? {};
  return {
    speechModel: oneOf(r.speechModel, SPEECH_MODELS, base.speechModel),
    stability: clamp(r.stability, 0, 1, base.stability),
    similarity: clamp(r.similarity, 0, 1, base.similarity),
    audioFormat: oneOf(r.audioFormat, AUDIO_FORMATS, base.audioFormat),
    voiceDesignModel: oneOf(r.voiceDesignModel, VOICE_DESIGN_MODELS, base.voiceDesignModel),
    soundModel: oneOf(r.soundModel, SOUND_MODELS, base.soundModel),
    effectLengthSec: clamp(r.effectLengthSec, SOUND_LENGTH.min, SOUND_LENGTH.max, base.effectLengthSec),
    musicLengthSec: clamp(r.musicLengthSec, SOUND_LENGTH.min, SOUND_LENGTH.max, base.musicLengthSec),
    promptInfluence: clamp(r.promptInfluence, 0, 1, base.promptInfluence),
    builtInVoices: typeof r.builtInVoices === 'boolean' ? r.builtInVoices : base.builtInVoices,
    imageMethod: oneOf(r.imageMethod, IMAGE_METHODS, base.imageMethod) as StudioDefaults['imageMethod'],
    imageModel: typeof r.imageModel === 'string' && MODEL_NAME.test(r.imageModel.trim()) ? r.imageModel.trim() : base.imageModel,
    imageQuality: oneOf(r.imageQuality, IMAGE_QUALITIES, base.imageQuality) as StudioDefaults['imageQuality'],
    sheetSize: oneOf(r.sheetSize, SHEET_SIZES, base.sheetSize) as StudioDefaults['sheetSize'],
    openaiBaseUrl: cleanAddress(r.openaiBaseUrl, base.openaiBaseUrl),
    videoModel: oneOf(r.videoModel, VIDEO_MODELS, base.videoModel),
    videoResolution: oneOf(r.videoResolution, VIDEO_RESOLUTIONS, base.videoResolution) as StudioDefaults['videoResolution'],
  };
}
