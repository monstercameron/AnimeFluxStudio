import {openAsBlob} from 'node:fs';
import {audioRecipeSchema, readAudioRecipe, type AudioRecipe} from '../src/core/audioRecipe';
import {sourcePath} from './sequenceMedia';

export function embedAudioRecipe(wav: Buffer, metadata: AudioRecipe) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE' || wav.readUInt32LE(4) + 8 !== wav.length) {
    throw Error('The generator returned an incomplete RIFF/WAVE file.');
  }
  const comment = Buffer.from(JSON.stringify(audioRecipeSchema.parse(metadata)) + '\0', 'utf8');
  if (comment.length > 250 * 1024) throw Error('Audio generation metadata exceeds the WAV comment limit.');
  const info = Buffer.alloc(20 + comment.length + comment.length % 2);
  info.write('LIST', 0);
  info.writeUInt32LE(info.length - 8, 4);
  info.write('INFOICMT', 8);
  info.writeUInt32LE(comment.length, 16);
  comment.copy(info, 20);
  const result = Buffer.concat([wav, info]);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}

export async function galleryAudioRecipe(relative: string) {
  const file = await sourcePath(relative, 'audio');
  return readAudioRecipe(await openAsBlob(file));
}
