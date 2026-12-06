import {z} from 'zod';

const common = {
  schema: z.literal('anime-studio/audio-generation/v1'),
  model: z.string().min(1),
  prompt: z.string().min(1),
  seed: z.number().int().nonnegative(),
};
export const elevenLabsRecipe = z.object({
  schema: common.schema, provider: z.literal('elevenlabs'), model: common.model, prompt: common.prompt,
  speaker: z.string(), voiceId: z.string().min(1), voiceName: z.string(),
  stability: z.number().min(0).max(1), similarityBoost: z.number().min(0).max(1),
  style: z.number().min(0).max(1), speed: z.number().min(.7).max(1.2), useSpeakerBoost: z.boolean(),
  scriptText: z.string().optional(),
  scriptDirection: z.string().optional(),
});
export const audioRecipeSchema = z.discriminatedUnion('provider', [
  elevenLabsRecipe,
  z.object({
    ...common, provider: z.literal('fish-drama3'), voiceId: z.string().min(1),
    speaker: z.string().optional(), direction: z.string().optional(),
    maxTokens: z.number().int().min(32).max(2048), temperature: z.number().min(0).max(2), topP: z.number().min(.05).max(1),
  }),
  z.object({
    ...common, provider: z.literal('stable-audio-3'), revision: z.string().min(1),
    negativePrompt: z.string(), durationSec: z.number().min(.5).max(60),
    steps: z.number().int().min(4).max(50), cfgScale: z.number().min(0).max(15),
  }),
]);
export type AudioRecipe = z.infer<typeof audioRecipeSchema>;
const decoder = new TextDecoder();
const limit = 256 * 1024;
function fourCC(bytes: Uint8Array, offset: number) {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}
function sizeAt(bytes: Uint8Array, offset: number) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}
// Seek past sample data so opening a long WAV only reads its headers and INFO tags.
export async function readAudioRecipe(file: Blob): Promise<AudioRecipe | null> {
  const bytes = async (start: number, size: number) => new Uint8Array(await file.slice(start, start + size).arrayBuffer());
  const header = await bytes(0, 12);
  if (fourCC(header, 0) !== 'RIFF' || fourCC(header, 8) !== 'WAVE') return null;
  const end = Math.min(file.size, 8 + sizeAt(header, 4));
  for (let pos = 12; pos + 8 <= end;) {
    const chunk = await bytes(pos, 8), size = sizeAt(chunk, 4), start = pos + 8;
    if (start + size > end) return null;
    if (fourCC(chunk, 0) === 'LIST' && size >= 4 && size <= limit && fourCC(await bytes(start, 4), 0) === 'INFO') {
      const info = await bytes(start, size);
      for (let i = 4; i + 8 <= size;) {
        const length = sizeAt(info, i + 4), offset = i + 8;
        if (offset + length > size) break;
        if (fourCC(info, i) === 'ICMT') {
          try {
            const text = decoder.decode(info.subarray(offset, offset + length)).replace(/\0+$/, '');
            const parsed = audioRecipeSchema.safeParse(JSON.parse(text));
            if (parsed.success) return parsed.data;
          } catch { /* An ordinary WAV comment can contain free text. */ }
        }
        i = offset + length + length % 2;
      }
    }
    pos = start + size + size % 2;
  }
  return null;
}
