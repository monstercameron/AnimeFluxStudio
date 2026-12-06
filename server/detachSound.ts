import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {clipFrames,clipName,type Sequence} from '../src/core/sequence';
import {newCue,sampleRate,samples,type AudioRole} from '../src/core/sequenceAudio';
import {sourcePath,videoInput,probeMedia} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';

/** Freeze the embedded track over this edit's actual picture frames, including a short silent tail. */
export async function detachClipSound(seq:Sequence,clipId:string,role:AudioRole,label?:string){
  const index=seq.clips.findIndex(c=>c.id===clipId);
  if(index<0)throw Error('Choose a picture clip in this cut.');
  const clip=seq.clips[index];
  if(clip.mute && seq.audioCues.some(c=>c.detachedFrom===clipId))throw Error('This clip already has detached audio.');
  const file=await sourcePath(clip.path);
  const media=await probeMedia(file);
  if(!media.channels)throw Error('This video has no embedded audio to detach.');
  const firstFrame=seq.clips.slice(0,index).reduce((n,c)=>n+clipFrames(c,seq.fps),0);
  const start=samples(clip.start),at=firstFrame/seq.fps;
  const length=samples((firstFrame+clipFrames(clip,seq.fps))/seq.fps)-samples(at);
  const stat=await fs.stat(file);
  const key=createHash('sha256').update(JSON.stringify([file,stat.size,stat.mtimeMs,start,length])).digest('hex');
  const folder='assets/edit-media/clip-audio',relative=folder+'/'+key+'.wav';
  if(!(await fs.stat(relative).catch(()=>null))?.size){
    await fs.mkdir(folder,{recursive:true});
    const tmp=path.join(folder,'.'+randomUUID()+'.wav'),seek=Math.max(0,Math.floor(start/sampleRate)-1),offset=start-samples(seek);
    try{
      const pan=media.channels===1?'pan=stereo|c0=c0|c1=c0,':'';
      await runFfmpeg(['-v','error','-nostdin',...videoInput,'-ss',String(seek),'-t',String((offset+length)/sampleRate+.1),
        '-i',file,'-map','0:a:0','-af','aresample=48000,'+pan+'aformat=sample_fmts=fltp:channel_layouts=stereo,'+
        'atrim=start_sample='+offset+',apad,atrim=end_sample='+length+',asetpts=N/SR/TB','-c:a','pcm_f32le','-rf64','auto',tmp]);
      try{await fs.link(tmp,relative);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    }finally{await fs.rm(tmp,{force:true});}
  }
  return newCue(relative,length/sampleRate,role,at,label ?? clipName(clip.path).slice(0,160),{
    detachedFrom:clipId,gainDb:clip.gainDb,balance:clip.balance,mute:clip.mute,
  });
}
