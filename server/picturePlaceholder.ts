import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {clipFrames,clipSchema,frameRateSchema,rateFraction,type CutClip} from '../src/core/sequence';
import {probeMedia,sourcePath} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';

export const placeholderInput=z.object({fps:frameRateSchema,frames:z.number().int().positive(),label:z.string().trim().min(1).max(160)});
export async function createPlaceholder({fps,frames,label}:z.infer<typeof placeholderInput>):Promise<CutClip>{
  const dir='assets/edit-media/picture-holds',relative=dir+'/'+rateFraction(fps).replace('/','-')+'-'+frames+'.mp4';
  if(!(await fs.stat(relative).catch(()=>null))?.size){
    await fs.mkdir(dir,{recursive:true});const temporary=path.join(dir,'.'+randomUUID()+'.mp4');
    try{
      await runFfmpeg(['-v','error','-nostdin','-f','lavfi','-i','color=c=black:s=16x16:r='+rateFraction(fps),'-frames:v',String(frames),
        '-an','-c:v','libx264','-threads','1','-preset','ultrafast','-pix_fmt','yuv420p','-color_range','tv',
        '-colorspace','bt709','-color_trc','bt709','-color_primaries','bt709','-movflags','+faststart',temporary]);
      try{await fs.link(temporary,relative);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    }finally{await fs.rm(temporary,{force:true});}
  }
  return {id:randomUUID(),path:relative,label,placeholder:true,duration:frames/fps,start:0,end:frames/fps,effect:'none',twos:false,mute:false};
}
export const replacePictureInput=z.object({clip:clipSchema,fps:frameRateSchema,path:z.string(),sourceIn:z.number().nonnegative().optional()});
export async function replacePicture({clip,fps,path,sourceIn}:z.infer<typeof replacePictureInput>):Promise<CutClip>{
  const {duration}=await probeMedia(await sourcePath(path,'video'));
  const count=clipFrames(clip,fps),start=sourceIn ?? (clip.placeholder?0:clip.start);
  const end=Math.min(duration,start+count/fps),next={...clip,path,duration,start,end};
  if(end<=start || clipFrames(next,fps)!==count)throw Error('This take is too short for the selected picture slot at that source in point.');
  delete next.placeholder;return next;
}
