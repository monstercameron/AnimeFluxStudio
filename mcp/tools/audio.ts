import { z } from 'zod';
import {
  AudioTrackError,
  deleteAudioTrack,
  updateAudioTrack,
  generateSoundEffectOrMusic,
  generateVoiceLine,
  getVoiceServiceStatus,
  listVoiceCatalog,
  lockDrama3VoiceAnchor,
} from '../../server/audioEngine';
import { getDrama3Status, synthesizeWithDrama3 } from '../../server/drama3Engine';
import { getStableAudioStatus } from '../../server/stableAudioEngine';
import { getDefaults } from '../../server/settings';
import { errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';

const audioProviderSchema = z.enum(['fish-drama3', 'elevenlabs', 'local-openai-tts', 'local-sapi']);

// The ElevenLabs key and the speech and sound defaults come from the studio's Settings (server/settings.ts),
// the same ones the studio itself uses. No tool takes, sets or returns a key, so a key never passes through a
// conversation. Designing, cloning and deleting account voices are done by a person on the Voices page,
// where they can listen and confirm their right to a voice.
export const audioModule: McpToolModule = {
  name: 'audio',
  description:
    'Cast voices (ElevenLabs, a local speech server, or the voices built into this computer), and the dialogue, sound effects and music placed in a shot',
  register(server, ctx) {
    server.registerTool(
      'voice_service_status',
      {
        title: 'Voice Service Status',
        description:
          'Report whether ElevenLabs is connected, where its API key comes from (this computer’s environment, a key typed into Settings, or a keys file) with at most the last four characters of the key, how the most recent call from this server went, and whether the offline voices of this computer are available. The key is set up by a person on the Settings page; no tool can read or change it.',
        inputSchema: {},
      },
      async () => jsonResult({ ...getVoiceServiceStatus(), fishDrama3: getDrama3Status(), stableAudio3: getStableAudioStatus() })
    );

    server.registerTool(
      'list_voice_catalog',
      {
        title: 'List Available Voices',
        description:
          'List the voices a cast member can be given: the ElevenLabs account voices when connected (with labels such as gender, accent and age, and a preview URL), plus local speech server voices and the offline voices of this computer. When ElevenLabs is not connected or cannot be reached, "connected" and "problem" say so and the offline voices are still returned.',
        inputSchema: {},
      },
      async () => jsonResult(await listVoiceCatalog())
    );

    server.registerTool(
      'list_character_voices',
      {
        title: 'List Cast Voices',
        description: 'List which voice each cast member has been given.',
        inputSchema: {},
      },
      async () => {
        const voices = ctx.db.listCharacterVoices();
        return jsonResult({ count: voices.length, voices });
      }
    );

    server.registerTool(
      'assign_character_voice',
      {
        title: 'Give a Cast Member a Voice',
        description:
          'Give a cast member a voice from list_voice_catalog. Supports provider "fish-drama3" (local Fish Audio Drama 3 CUDA engine with high-emotion acting — use voiceId like "drama3-ronin", "drama3-swordsman", or "seed:123"), "elevenlabs", "local-openai-tts", or "local-sapi".',
        inputSchema: {
          characterId: z.string().min(1),
          provider: audioProviderSchema.default('fish-drama3'),
          voiceId: z.string().min(1),
          voiceName: z.string().min(1),
          modelId: z.string().default('').describe('ElevenLabs speech model id, or the model name of a local speech server. Empty uses the model chosen in Settings'),
          stability: z.number().min(0).max(1).optional(),
          similarityBoost: z.number().min(0).max(1).optional(),
          style: z.number().min(0).max(1).default(0.25),
          speed: z.number().min(0.5).max(2.0).default(1.0),
          localBaseUrl: z.string().default('http://127.0.0.1:8880/v1').describe('Base URL of a local OpenAI-compatible speech server. Must point at this computer (localhost or 127.0.0.1)'),
        },
      },
      async (args) => {
        const defaults = getDefaults();
        const rec = {
          ...args,
          stability: args.stability ?? defaults.stability,
          similarityBoost: args.similarityBoost ?? defaults.similarity,
          updatedAt: Date.now(),
        };
        ctx.db.upsertCharacterVoice(rec);
        return jsonResult({ ok: true, voice: rec });
      }
    );

    server.registerTool(
      'audition_drama3_voice',
      {
        title: 'Audition a Custom Fish Drama 3 Voice',
        description:
          'Generate a local CUDA Fish Audio Drama 3 audition clip using a seed + sample line and save it to assets/voices/auditions/ so you can listen and lock it with lock_character_voice_anchor if you like the timbre. Supports inline emotion tags like (whispering), (angry), (calm).',
        inputSchema: {
          text: z.string().min(1).max(600).describe('Sample line to speak for the audition'),
          seed: z.number().int().min(0).max(2147483647).optional().describe('Random seed (omit for random)'),
          temperature: z.number().min(0).max(2).default(0.9),
          characterId: z.string().min(1).optional().describe('Optional character id for filename organization'),
        },
      },
      async (args) => {
        try {
          const fs = await import('node:fs');
          const path = await import('node:path');
          const { buffer, seed } = await synthesizeWithDrama3({
            text: args.text,
            seed: args.seed ?? Math.floor(Math.random() * 900000) + 1000,
            temperature: args.temperature,
            speaker: args.characterId,
          });
          const dir = path.resolve(process.cwd(), 'assets', 'voices', 'auditions');
          fs.mkdirSync(dir, { recursive: true });
          const safe = (args.characterId || 'audition').replace(/[^a-z0-9_-]+/gi, '_');
          const fileName = `${safe}_seed-${seed}_${Date.now()}.wav`;
          const filePath = path.join(dir, fileName);
          fs.writeFileSync(filePath, buffer);
          return jsonResult({
            ok: true,
            seed,
            text: args.text,
            filePath,
            bytes: buffer.length,
            nextStep: 'If this voice fits the character, call lock_character_voice_anchor with sourcePath and referenceText.',
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'lock_character_voice_anchor',
      {
        title: 'Lock Character Voice Anchor (Fish Drama 3)',
        description:
          'Permanently lock a character\'s voice style in local Fish Audio Drama 3 by saving a 5-10s reference clip (from an audition sourcePath or an existing audioTrackId) + its exact referenceText transcript. Every future generate_voice_line call for this character will automatically run native zero-shot cloning (--task clon --voice-ref) so their timbre stays consistent across all lines and emotions.',
        inputSchema: {
          characterId: z.string().min(1),
          voiceName: z.string().min(1).describe('Human-readable label, e.g. "Kuro — Locked Raspy Ronin"'),
          referenceText: z.string().max(1000).default('').describe('Exact spoken transcript of the reference clip (auto-filled if using audioTrackId)'),
          sourcePath: z.string().min(1).optional().describe('Path to a WAV, MP3, OGG, FLAC, M4A or WebM audition or reference recording. The file must be inside the studio\'s assets or exports folder (the auditions folder assets/voices/auditions qualifies)'),
          audioTrackId: z.string().min(1).optional().describe('Existing audio_tracks.id in the studio database to promote as this character\'s locked voice anchor'),
        },
      },
      async (args) => {
        try {
          const res = await lockDrama3VoiceAnchor(ctx.db, args);
          return jsonResult({ ok: true, voice: res.voice, audioUrl: res.audioUrl });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'clear_character_voice_anchor',
      {
        title: 'Clear Character Voice Anchor',
        description: 'Unlock/remove a character\'s locked Fish Drama 3 reference audio anchor so they can be recast.',
        inputSchema: { characterId: z.string().min(1) },
      },
      async ({ characterId }) => {
        const existing = ctx.db.listCharacterVoices().find((v) => v.characterId === characterId);
        if (existing) {
          ctx.db.upsertCharacterVoice({ ...existing, referenceAudioPath: null, referenceText: null, updatedAt: Date.now() });
        }
        return jsonResult({ ok: true, characterId, unlocked: Boolean(existing) });
      }
    );

    server.registerTool(
      'remove_character_voice',
      {
        title: 'Remove a Cast Member’s Voice',
        description: 'Take the voice away from a cast member. The voice itself is not deleted.',
        inputSchema: { characterId: z.string().min(1) },
      },
      async ({ characterId }) => {
        ctx.db.deleteCharacterVoice(characterId);
        return jsonResult({ ok: true, characterId });
      }
    );

    server.registerTool(
      'list_audio_tracks',
      {
        title: 'List Shot Sound',
        description: 'List the dialogue lines, sound effects and music placed in a shot.',
        inputSchema: { shotId: shotIdSchema },
      },
      async ({ shotId }) => {
        const tracks = ctx.db.listAudioTracks(shotId);
        return jsonResult({ shotId, count: tracks.length, tracks });
      }
    );

    server.registerTool(
      'generate_voice_line',
      {
        title: 'Add a Dialogue Line',
        description:
          'Speak a line with a cast member’s voice and place it in the shot at startTime. With provider "fish-drama3" (local Fish Audio Drama 3 CUDA engine), you can include inline emotion tags directly in text such as (whispering), (shouting), (angry), (laughing), (sighing), (panting), (nervous).',
        inputSchema: {
          shotId: shotIdSchema,
          characterId: z.string().min(1),
          text: z.string().min(1),
          label: z.string().optional(),
          startTime: z.number().min(0).default(0),
          volume: z.number().min(0).max(1.5).default(1.0),
          provider: audioProviderSchema.optional(),
          voiceId: z.string().optional(),
          modelId: z.string().optional(),
          stability: z.number().min(0).max(1).optional(),
          similarityBoost: z.number().min(0).max(1).optional(),
          style: z.number().min(0).max(1).optional(),
          speed: z.number().min(0.5).max(2.0).optional(),
          localBaseUrl: z.string().optional().describe('Base URL of a local speech server. Must point at this computer (localhost or 127.0.0.1)'),
        },
      },
      async (args) => {
        try {
          const track = await generateVoiceLine(ctx.db, args);
          return jsonResult({ ok: true, track });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'generate_sfx_or_music',
      {
        title: 'Add a Sound Effect or Music',
        description:
          'Generate a sound effect or music bed from a text prompt and place it in the shot at startTime. Defaults to local GPU "stable-audio-3" (Stable Audio 3 Medium, 44.1 kHz stereo WAV, free & fast on RTX GPU) when available, or "elevenlabs" when selected.',
        inputSchema: {
          shotId: shotIdSchema,
          kind: z.enum(['sfx', 'music']).default('sfx'),
          prompt: z.string().min(3),
          label: z.string().optional(),
          startTime: z.number().min(0).default(0),
          durationSec: z.number().min(0.5).max(60).optional(),
          provider: z.enum(['stable-audio-3', 'elevenlabs']).default('stable-audio-3'),
          negativePrompt: z.string().optional().describe('Optional things to avoid (Stable Audio 3)'),
          steps: z.number().int().min(4).max(50).optional().describe('Diffusion steps for Stable Audio 3 (default 8)'),
          cfgScale: z.number().min(0).max(15).optional().describe('Classifier-free guidance scale for Stable Audio 3 (default 1.0, or 3.0 with negativePrompt)'),
          seed: z.number().int().optional().describe('Random seed for Stable Audio 3 (-1 for random)'),
          promptInfluence: z.number().min(0).max(1).optional().describe('ElevenLabs prompt influence'),
          volume: z.number().min(0).max(1.5).optional(),
        },
      },
      async (args) => {
        try {
          const track = await generateSoundEffectOrMusic(ctx.db, args);
          return jsonResult({ ok: true, track });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'update_audio_track',
      {
        title: 'Move or Re-level Shot Sound',
        description:
          'Move a dialogue line, sound effect or music track to another time in the shot, change its volume (0 to 1.5, where 1 is as recorded), or rename it. The audio itself is not changed. Only the fields given change. Ids come from list_audio_tracks.',
        inputSchema: {
          id: z.string().min(1),
          startTime: z.number().min(0).max(3600).optional(),
          volume: z.number().min(0).max(1.5).optional(),
          label: z.string().min(1).max(200).optional(),
        },
      },
      async ({ id, ...patch }) => {
        try {
          return jsonResult({ ok: true, track: updateAudioTrack(ctx.db, id, patch) });
        } catch (err) {
          return errorResult(err instanceof AudioTrackError || err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'delete_audio_track',
      {
        title: 'Delete Shot Sound',
        description: 'Remove a dialogue line, sound effect or music track from a shot, along with its audio file.',
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => {
        deleteAudioTrack(ctx.db, id);
        return jsonResult({ ok: true, deletedId: id });
      }
    );
  },
};
