import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chooseEncoder,encoderArgs} from './episodeEncoder';
import {probeMedia,sourcePath,videoInput} from './sequenceMedia';
import {getExportsDir,runFfmpeg,runFfmpegJob} from './videoExporter';
import {bt709Filter} from './sdrColor';

const preparing=new Map<string,Promise<{url:string}>>();
const isFullRangeSdr=(media:Awaited<ReturnType<typeof probeMedia>>)=>media.range==='pc' && media.transfer!=='smpte2084' && media.transfer!=='arib-std-b67';
export async function colorReviewSource(relative:string){
  const input=await sourcePath(relative,'audio-analysis'),media=await probeMedia(input,'video');
  // Chromium may expand full-range H.264 as limited-range when painting to canvas.
  // Supply a correctly tagged preview of that source using the delivery color transform.
  return isFullRangeSdr(media)?reviewProxy(relative):{url:null};
}
export async function reviewProxy(relative:string){
  const input=await sourcePath(relative,'audio-analysis'),stat=await fs.stat(input);
  const key=createHash('sha256').update(JSON.stringify([input,stat.size,stat.mtimeMs,'review-h264-v2'])).digest('hex');
  const dir=path.join(getExportsDir(),'.cut-preview'),name='proxy-'+key+'.mp4',output=path.join(dir,name);
  const result={url:'/exports/.cut-preview/'+name};
  const cached=await fs.stat(output).catch(()=>null);
  if(cached?.size){await fs.utimes(output,new Date(),new Date());return result;}
  const existing=preparing.get(key);if(existing)return existing;
  const job=runFfmpegJob({service:'ffmpeg',kind:'export',label:'Browser preview · '+path.basename(input)},async()=>{
    const media=await probeMedia(input,'video'),normalize=isFullRangeSdr(media);
    const encoder=await chooseEncoder('auto','mp4_h264',1280,720);
    await fs.mkdir(dir,{recursive:true});
    const temporary=path.join(dir,'.'+randomUUID()+'.mp4');
    try{
      await runFfmpeg(['-v','error','-nostdin',...videoInput,'-i',input,'-map','0:v:0','-map','0:a:0?',
        '-vf',(normalize?bt709Filter(media,relative)+',':'')+"scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-fps_mode','passthrough','-pix_fmt','yuv420p',...encoderArgs(encoder,true),
        ...(normalize?['-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv']:[]),
        '-c:a','aac','-b:a','192k','-movflags','+faststart',temporary]);
      await fs.rename(temporary,output);
      return result;
    }finally{await fs.rm(temporary,{force:true});}
  });
  preparing.set(key,job);
  try{return await job;}finally{preparing.delete(key);}
}
