import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {z} from 'zod';
import {elevenLabsRecipe} from '../src/core/audioRecipe';
import {embedAudioRecipe} from './audioRecipe';
import {runFfmpeg} from './videoExporter';

export async function elevenLabsTakeWav(mp3: Buffer, settings: z.infer<typeof elevenLabsRecipe>) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'anime-studio-dialogue-'));
  const source = path.join(folder,'speech.mp3'), wav = path.join(folder,'speech.wav');
  try {
    await fs.writeFile(source, mp3);
    await runFfmpeg(['-v','error','-nostdin','-i',source,'-map','0:a:0','-map_metadata','-1','-c:a','pcm_s16le',wav]);
    return embedAudioRecipe(await fs.readFile(wav), settings);
  } finally {
    await fs.rm(folder,{recursive:true,force:true});
  }
}
