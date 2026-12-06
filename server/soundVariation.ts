import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sampleRate,samples} from '../src/core/sequenceAudio';
import {audioInput,probeMedia,sourcePath} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';

export const variationInput=z.object({
  path:z.string(),
  sourceIn:z.number().nonnegative().default(0),sourceOut:z.number().positive().optional(),
  semitones:z.number().min(-12).max(12).default(0),
  speed:z.number().min(.5).max(2).default(1),
  preserveFormants:z.boolean().default(false),
  highpassHz:z.number().min(20).max(20000).optional(),
  lowpassHz:z.number().min(20).max(20000).optional(),
}).strict();

/** Bake a fresh Gallery source. No timeline or input file is modified. */
export async function createSoundVariation(options:z.output<typeof variationInput>){
  const file=await sourcePath(options.path,'audio'),media=await probeMedia(file,'audio');
  const start=samples(options.sourceIn),end=samples(options.sourceOut ?? media.duration);
  if(end<=start || end>samples(media.duration)+1)throw Error('Choose a nonempty range inside the source recording.');
  if(options.highpassHz && options.lowpassHz && options.highpassHz>=options.lowpassHz)throw Error('Set the high-pass frequency below the low-pass frequency.');
  const length=Math.max(1,Math.round((end-start)/options.speed));
  const stat=await fs.stat(file),formants=options.semitones!==0 && options.preserveFormants;
  const key=createHash('sha256').update(JSON.stringify([1,file,stat.size,stat.mtimeMs,start,end,options.semitones,options.speed,formants,options.highpassHz,options.lowpassHz])).digest('hex');
  const dir='assets/edit-media/sound-design';
  const name=path.parse(file).name.slice(0,54).replace(/[^\p{L}\p{N}_-]+/gu,'-') || 'Sound';
  const relative=dir+'/'+name+'-'+key.slice(0,24)+'.wav';
  if(!(await fs.stat(relative).catch(()=>null))?.size){
    await fs.mkdir(dir,{recursive:true});
    const temp=path.join(dir,'.'+randomUUID()+'.wav');
    const seek=Math.max(0,Math.floor(start/sampleRate)-1),offset=start-samples(seek);
    const filters=['aresample='+sampleRate,'atrim=start_sample='+offset+':end_sample='+(offset+end-start),'asetpts=N/SR/TB'];
    if(options.highpassHz)filters.push('highpass=f='+options.highpassHz);
    if(options.lowpassHz)filters.push('lowpass=f='+options.lowpassHz);
    if(options.semitones || options.speed!==1){
      filters.push('rubberband=tempo='+options.speed+':pitch='+2**(options.semitones/12)+':formant='+(formants?'preserved':'shifted')+':channels=together:pitchq=quality');
    }
    filters.push('apad','atrim=end_sample='+length,'asetpts=N/SR/TB');
    try{
      await runFfmpeg(['-v','error','-nostdin',...audioInput,'-ss',String(seek),'-i',file,'-map','0:a:0','-af',filters.join(','),
        '-ac',String(Math.min(2,media.channels)),'-ar',String(sampleRate),'-c:a','pcm_f32le','-rf64','auto',temp]);
      try{await fs.link(temp,relative);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    }finally{await fs.rm(temp,{force:true});}
  }
  return {path:relative,sourcePath:options.path,duration:length/sampleRate,sampleRate,channels:Math.min(2,media.channels)};
}
