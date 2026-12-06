import path from 'node:path';
import {Readable} from 'node:stream';
import {synthesizeWithDrama3, getDrama3Paths} from './drama3Engine';
import {generateWithStableAudio3} from './stableAudioEngine';
import {galleryAudioRecipe} from './audioRecipe';
import {synthesizeSpeech, usesElevenAudioTags, elevenPerformanceText} from './audioEngine';
import {elevenLabsTakeWav} from './elevenLabsTake';
import {storeMedia} from './sequence';

export async function reuseAudioSettings(source: string, prompt?: string, maxTokens?: number) {
  const recipe = await galleryAudioRecipe(source);
  if (!recipe) throw Error('This recording has no supported embedded generation settings.');
  let buffer: Buffer;
  if (recipe.provider === 'fish-drama3') {
    if (path.basename(getDrama3Paths().checkpoint) !== recipe.model) throw Error('Install the checkpoint named in the recording before reusing its voice.');
    // Preserve the original opening acting tags when replacing a line with plain dialogue.
    const leadingTags = recipe.prompt.match(/^(?:\([^()]+\)\s*)+/)?.[0]?.trim();
    let text = prompt?.trim() || recipe.prompt;
    if (prompt && leadingTags && !text.startsWith('(')) text = leadingTags + ' ' + text;
    ({buffer} = await synthesizeWithDrama3({...recipe, text, maxTokens: maxTokens ?? recipe.maxTokens}));
  } else if (recipe.provider === 'elevenlabs') {
    if (maxTokens !== undefined) throw Error('Token limits are only available for Drama 3.');
    const replacement = prompt?.trim();
    const text = replacement && usesElevenAudioTags(recipe.model) && recipe.prompt.includes('[') ? elevenPerformanceText(replacement, recipe.prompt) : replacement || recipe.prompt;
    const take = await synthesizeSpeech({...recipe, text, modelId:recipe.model});
    const updated = replacement ? {...recipe, scriptText:replacement.replace(/\[[^\]]+\]\s*/g, '').trim(), scriptDirection:undefined} : recipe;
    buffer = await elevenLabsTakeWav(take.buffer, {...updated, prompt:text});
  } else {
    if (maxTokens !== undefined) throw Error('Token limits apply to dialogue only.');
    if (recipe.model !== 'stabilityai/stable-audio-3-medium') throw Error('The installed sound model differs from the recording.');
    ({buffer} = await generateWithStableAudio3({...recipe, prompt: prompt?.trim() || recipe.prompt, expectedRevision: recipe.revision}));
  }
  const name = path.basename(source, path.extname(source)) + ' - new take.wav';
  return storeMedia(name, Readable.from([buffer]), 'audio');
}
