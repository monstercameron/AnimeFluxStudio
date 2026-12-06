import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {availableParallelism,freemem} from 'node:os';
import {z} from 'zod';
import {clipFrames,layerFrames,outputDimensions,rateFraction,type CutClip,type Sequence} from '../src/core/sequence';
import {sampleRate,samples,type StemRole} from '../src/core/sequenceAudio';
import {hasGrade,type Adjustments} from '../src/core/outputControls';
import {composeLayers} from './sequenceLayers';
import {sourcePath,videoInput} from './sequenceMedia';
import {bt709Filter} from './sdrColor';
import {mediaInfo,writeMixWindow,type MediaCache} from './sequenceMix';
import {getExportsDir,runFfmpeg,runFfmpegJob} from './videoExporter';
import {createLogger} from './logger';
import {chooseEncoder,encoderArgs,type VideoEncoder} from './episodeEncoder';
import type {Delivery,Mastering} from '../src/core/delivery';
import {masterEpisodeAudio,type MasteringReport} from './episodeMastering';
import {measureLoudnessFile} from './episodeLoudness';

const log=createLogger('sequence');
async function expirePreviews(dir:string) {
  const cutoff=Date.now()-24*60*60*1000;
  for(const item of await fs.readdir(dir,{withFileTypes:true})){
    if(!item.isFile() || item.name.startsWith('.') || !/\.(?:mp4|wav)$/i.test(item.name))continue;
    const file=path.join(dir,item.name);
    try{if((await fs.stat(file)).mtimeMs<cutoff)await fs.unlink(file);}
    catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')log.warn('preview.cleanup.failed',{name:item.name},e);}
  }
}
export const renderRange=z.object({startFrame:z.number().int().nonnegative(),endFrame:z.number().int().positive()})
  .refine(r=>r.endFrame>r.startFrame,'Range end must follow its start.');
export type RenderRange=z.infer<typeof renderRange>;
export type RenderOptions={range?:RenderRange;stem?:StemRole|'mix';encoder?:Sequence['encoder'];deliveryPreset?:Delivery;signal?:AbortSignal;
  mastering?:Mastering|null;
  progress?:(frames:number,total:number,stage:string)=>void};
type Span={clip:CutClip;first:number;end:number;index:number};

function gradeFilter(a:Adjustments) {
  if(!hasGrade(a))return '';
  // Clip and master grades can be stacked. Keep intermediate RGB precision through both operations.
  const contrast=a.contrast ?? 1,brightness=65535*(a.brightness ?? 0),s=a.saturation ?? 1;
  const value="'(val-32767.5)*"+contrast+"+32767.5+("+brightness+")'";
  const rgb=['r','g','b'],weights=[.2126,.7152,.0722];
  const matrix=rgb.flatMap((out,i)=>rgb.map((input,j)=>out+input+'='+((1-s)*weights[j]+(i===j?s:0)).toFixed(8)));
  return ',format=gbrp16le,lutrgb=r='+value+':g='+value+':b='+value+',colorchannelmixer='+matrix.join(':')+',format=yuv420p';
}
function pictureSpans(seq:Sequence) {
  let end=0;
  return seq.clips.map((clip,index)=>{const first=end;end+=clipFrames(clip,seq.fps);return {clip,first,end,index};});
}
function sections(spans:Span[],range:RenderRange,fps:number) {
  const result:RenderRange[]=[];
  for(let first=range.startFrame;first<range.endFrame;){
    const i=spans.findIndex(s=>s.end>first);
    const end=Math.min(range.endFrame,first+Math.floor(30*fps),spans[Math.min(i+9,spans.length-1)].end);
    result.push({startFrame:first,endFrame:end});first=end;
  }
  return result;
}
async function renderPicture(seq:Sequence,spans:Span[],range:RenderRange,preview:boolean,work:string,file:string,cache:MediaCache,signal?:AbortSignal,encoder:VideoEncoder='libx264',preset:Delivery='mp4_h264',onFrame?:(frame:number)=>void) {
  const fps=seq.fps,[w,h]=outputDimensions(seq,preview),args=['-v','error','-nostdin','-filter_complex_threads','2'];
  const rate=rateFraction(fps),timescale=Number.isInteger(fps)?90000:Math.round(fps*1001);
  const filters:string[]=[],pieces:string[]=[];
  let inputs=0;
  const scale=seq.fit==='fill'?`scale=${w}:${h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${w}:${h}`:
    `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  async function decode(clip:CutClip,offset:number,count:number) {
    const media=await mediaInfo(cache,clip.path,'video');
    const color=preset==='youtube_sdr'?bt709Filter(media,clip.path)+',':'';
    if(clip.end<=clip.start || clip.start>=media.duration || clip.end>media.duration+.002)throw Error('Invalid trim for '+clip.path);
    const skip=clip.twos?offset%2:0,readFrom=offset-skip,needed=count+skip;
    const wanted=clip.start+readFrom/fps,seek=Math.max(0,Math.floor(Math.min(wanted,media.duration))-1);
    const first=Math.round((clip.start-seek)*fps)+readFrom,tail=Math.max(1,wanted+needed/fps-media.duration+1);
    const n=inputs++;
    args.push(...videoInput,'-threads','2','-ss',String(seek),'-t',String(wanted-seek+(needed+2)/fps),'-i',media.file);
    const looks={none:'',cel:',eq=saturation=1.3:contrast=1.08,lutrgb=r=floor(val/32)*32:g=floor(val/32)*32:b=floor(val/32)*32',
      ink:',edgedetect=mode=wires:low=0.06:high=0.2,negate,format=gray',impact:readFrom<(clip.impactFrames ?? 2)?`,negate=enable='lt(n,${(clip.impactFrames ?? 2)-readFrom})'`:''};
    const cadence=clip.twos?`,framestep=2,setpts=N/(${fps}/2*TB),tpad=stop_mode=clone:stop_duration=1,fps=${rate},trim=start_frame=${skip}:end_frame=${needed}`:'';
    const label='[src'+n+']';
    filters.push(`[${n}:v:0]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${tail},fps=${rate},trim=start_frame=${first}:end_frame=${first+needed},setpts=PTS-STARTPTS,${color}${scale},setsar=1${looks[clip.effect]}${gradeFilter(clip)},format=yuv420p${cadence},setpts=N/(${fps}*TB)${label}`);
    return label;
  }
  for(const s of spans){
    const first=Math.max(s.first,range.startFrame),end=Math.min(s.end,range.endFrame);
    if(end<=first)continue;
    const offset=first-s.first,count=end-first,base=await decode(s.clip,offset,count);
    const tr=s.clip.transition,entrance=tr?Math.min(s.end-s.first,Math.max(1,Math.round(tr.seconds*fps))):0;
    if(!tr || offset>=entrance || (!s.index && tr.kind!=='fade')){pieces.push(base);continue;}
    const length=Math.min(entrance-offset,count),out='[part'+pieces.length+']';
    let other:string;
    if(tr.kind==='fade'){
      other='[black'+pieces.length+']';
      filters.push(`color=black:s=${w}x${h}:r=${rate},trim=end_frame=${length},setsar=1${other}`);
    }else{
      const prev=spans[s.index-1];other=await decode(prev.clip,prev.end-prev.first+offset,length);
    }
    const p=`min((T*${fps}+${offset})/${entrance},1)`;
    const mix=tr.kind==='wipe'?`if(lt(X,W*${p}),A,B)`:`A*${p}+B*(1-${p})`;
    filters.push(`${base}${other}blend=all_expr='${mix}':eof_action=pass${out}`);pieces.push(out);
  }
  filters.push(pieces.join('')+'concat=n='+pieces.length+':v=1:a=0[v]');
  const layers=seq.layers.flatMap(layer=>{
    const f=layerFrames(layer,fps),first=Math.max(range.startFrame,f.start),end=Math.min(range.endFrame,f.end);
    return end>first?[{...layer,start:(first-range.startFrame)/fps,end:(end-range.startFrame)/fps}]:[];
  });
  let video=await composeLayers({...seq,layers},w,h,work,args,filters,p=>sourcePath(p,'image'),inputs);
  if(hasGrade(seq)){filters.push('['+video+']'+gradeFilter(seq).slice(1)+'[graded]');video='graded';}
  const graph=work+'/picture.txt';await fs.writeFile(graph,filters.join(';'));
  let pending='',reported=0;
  const countFrames=(chunk:string)=>{
    const lines=(pending+chunk).split('\n');
    pending=lines.pop() ?? '';
    for(const line of lines){
      const match=/^frame=(\d+)\s*$/.exec(line);
      if(!match || signal?.aborted)continue;
      const frame=Math.min(Number(match[1]),range.endFrame-range.startFrame);
      if(frame>reported){reported=frame;onFrame?.(frame);}
    }
  };
  if(onFrame)args.push('-stats_period','1','-progress','pipe:2');
  await runFfmpeg([...args,'-/filter_complex',graph,'-map','['+video+']','-an','-r',rate,'-pix_fmt','yuv420p',
    ...encoderArgs(encoder,preview,preset,fps,Math.min(w,h)),'-video_track_timescale',String(timescale),file],signal,onFrame?countFrames:undefined);
}

export async function reviewFrames(seq:Sequence,frames:number[]) {
  const spans=pictureSpans(seq),total=spans.at(-1)?.end ?? 0;
  if(!frames.length || frames.length>12 || frames.some(f=>!Number.isInteger(f) || f<0 || f>=total))throw Error('Choose 1–12 frame numbers within the episode.');
  getExportsDir();
  const work='exports/.review-'+randomUUID(),cache:MediaCache=new Map();
  const [w,h]=outputDimensions(seq,true),width=2*Math.round(Math.min(320,320*w/h)/2),height=2*Math.round(width*h/w/2);
  const columns=Math.min(3,frames.length),rows=Math.ceil(frames.length/columns);
  await fs.mkdir(work);
  try{
    for(const [i,frame] of frames.entries()){
      const file=work+'/frame-'+i+'.mp4';
      await renderPicture(seq,spans,{startFrame:frame,endFrame:frame+1},true,work,file,cache);
      await runFfmpeg(['-v','error','-nostdin','-i',file,'-frames:v','1','-vf','scale='+width+':'+height,'-q:v','3',work+'/tile-'+i+'.jpg']);
    }
    const sheet=work+'/sheet.jpg';
    await runFfmpeg(['-v','error','-nostdin','-framerate','1','-i',work+'/tile-%d.jpg','-vf','tile='+columns+'x'+rows+':padding=2:color=black',
      '-frames:v','1','-q:v','3',sheet]);
    return {image:(await fs.readFile(sheet)).toString('base64'),columns,rows,cellWidth:width,cellHeight:height};
  }finally{await fs.rm(work,{recursive:true,force:true});}
}

// Render queue: the cut export shows in the queue as an ffmpeg export, preview or final, with the frame
// progress fed through at most every 500 ms. The work and its errors are unchanged.
export function renderSequence(seq:Sequence,preview:boolean,options:RenderOptions={}) {
  const stages:Record<string,string>={picture:'Drawing the picture',audio:'Mixing the sound',muxing:'Putting it together'};
  let last=0;
  const label=(seq.name || 'Sequence')+', '+(preview?'preview':'final')+(options.stem?', '+options.stem+' sound only':'');
  return runFfmpegJob({service:'ffmpeg',kind:'export',label},job=>renderSequenceWork(seq,preview,{...options,
    progress:(frames,total,stage)=>{
      options.progress?.(frames,total,stage);
      if(Date.now()-last<500 || total<=0)return;
      last=Date.now();job.progress(Math.min(.99,frames/total),stages[stage] ?? stage);
    }}),
  result=>({outputPath:path.join(getExportsDir(),decodeURIComponent(result.url.replace(/^\/exports\//,'')))}));
}
export async function renderSequenceWork(seq:Sequence,preview:boolean,options:RenderOptions={}) {
  const spans=pictureSpans(seq),duration=spans.at(-1)?.end ?? 0;
  if(!duration)throw Error('Add picture to the timeline before rendering.');
  const range=options.range?renderRange.parse(options.range):{startFrame:0,endFrame:duration};
  if(range.endFrame>duration)throw Error('Render range extends past the last picture frame.');
  const total=range.endFrame-range.startFrame,plan=sections(spans,range,seq.fps);
  const [width,height]=outputDimensions(seq,preview);
  const preset=options.deliveryPreset ?? (preview?'mp4_h264':seq.deliveryPreset ?? 'mp4_h264');
  const encoder=options.stem?null:await chooseEncoder(options.encoder ?? seq.encoder,preset,width,height);
  const id=randomUUID(),title=(seq.name || 'Sequence').replace(/[^\p{L}\p{N}_-]/gu,'-').slice(0,64);
  const folder=preview?'.cut-preview':'sequences',dir=path.join(getExportsDir(),folder),work='exports/.compose-'+id;
  const name=title+(options.stem?'-'+options.stem:'')+'-'+id+(options.stem?'.wav':'.mp4'),cache:MediaCache=new Map();
  await fs.mkdir(dir,{recursive:true});await fs.mkdir(work);
  const temp=path.join(dir,'.'+name);
  try{
    if(preview)await expirePreviews(dir);
    const videos=['ffconcat version 1.0'],audio=['ffconcat version 1.0'];
    // EVC is software-only. Independent sections can encode concurrently while
    // the final mux still follows the original frame order.
    const memorySlots=Math.floor(freemem()/(1.5*1024**3*Math.max(1,width*height/(1280*720))));
    const workers=encoder==='libxeve'?Math.max(1,Math.min(plan.length,6,Math.floor(availableParallelism()/3),memorySlots)):1;
    const controller=new AbortController(),signal=options.signal?AbortSignal.any([options.signal,controller.signal]):controller.signal;
    const counts=plan.map(()=>0);
    let cursor=0,completeFrames=0;
    function progress(index:number,frames:number,stage:string){
      completeFrames+=frames-counts[index];counts[index]=frames;
      options.progress?.(completeFrames,total,stage);
    }
    async function nextSection(slot:number){
      const scratch=work+'/worker-'+slot;
      await fs.mkdir(scratch);
      while(cursor<plan.length){
        signal.throwIfAborted();
        const i=cursor++,part=plan[i],length=part.endFrame-part.startFrame;
        if(!options.stem){
          progress(i,0,'picture');
          await renderPicture(seq,spans,part,preview,scratch,work+'/video-'+i+'.mp4',cache,signal,encoder!,preset,
            options.progress?frame=>progress(i,frame,'picture'):undefined);
        }
        progress(i,options.stem?0:length,'audio');
        await writeMixWindow(seq,samples(part.startFrame/seq.fps),samples(part.endFrame/seq.fps)-samples(part.startFrame/seq.fps),
          work+'/sound-'+i+'.wav',scratch,cache,options.stem==='mix'?undefined:options.stem,signal);
        progress(i,length,'audio');
      }
    }
    const tasks=Array.from({length:workers},(_,slot)=>nextSection(slot));
    try{await Promise.all(tasks);}catch(error){controller.abort();await Promise.allSettled(tasks);throw error;}
    for(const [i,part] of plan.entries()){
      const firstUs=Math.round((part.startFrame-range.startFrame)*1e6/seq.fps);
      const endUs=Math.round((part.endFrame-range.startFrame)*1e6/seq.fps);
      const duration='duration '+((endUs-firstUs)/1e6).toFixed(6);
      if(!options.stem)videos.push("file 'video-"+i+".mp4'",duration);
      audio.push("file 'sound-"+i+".wav'",duration);
    }
    options.progress?.(total,total,'muxing');options.signal?.throwIfAborted();
    await fs.writeFile(work+'/sound.ffconcat',audio.join('\n')+'\n');
    const args=['-v','error','-nostdin'];
    if(!options.stem){
      await fs.writeFile(work+'/video.ffconcat',videos.join('\n')+'\n');
      args.push('-f','concat','-safe','1','-i',work+'/video.ffconcat');
    }
    const settings=options.mastering===undefined?seq.mastering:options.mastering;
    let masteringReport:MasteringReport|null=null;
    // Masters again with the limiter set lower: used when the encoded file still peaks over the ceiling
    let remaster:((marginDb:number)=>Promise<MasteringReport>)|null=null;
    if(settings && (!options.stem || options.stem==='mix')){
      options.progress?.(total,total,'mastering');
      const wav=work+'/master.wav',length=samples(range.endFrame/seq.fps)-samples(range.startFrame/seq.fps);
      remaster=marginDb=>masterEpisodeAudio(work+'/sound.ffconcat',wav,length,settings,options.signal,marginDb);
      masteringReport=await masterEpisodeAudio(work+'/sound.ffconcat',wav,length,settings,options.signal);
      args.push('-i',wav);
    }else args.push('-f','concat','-safe','1','-i',work+'/sound.ffconcat');
    if(options.stem)args.push('-map','0:a:0','-c:a','pcm_f32le');
    else {
      args.push('-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-profile:a','aac_low','-ar','48000');
      if(preset==='youtube_sdr'){
        // Omit the AAC encoder's negative preroll packet so picture and sound start at zero without MP4 edit lists.
        args.push('-b:a',seq.channelMode==='mono'?'128k':'384k','-bsf:a',"noise=drop='lt(pts,0)'",'-use_editlist','0','-movflags','+faststart+negative_cts_offsets');
      }else args.push('-b:a','192k','-movflags','+faststart');
      if(preset==='mp4_hevc')args.push('-tag:v','hvc1');
    }
    let trimDb=0;
    for(let attempt=0;attempt<3;attempt++){
      await runFfmpeg([...args,'-af','asetpts=N/SR/TB'+(trimDb?',volume='+trimDb+'dB':''),'-y',temp],options.signal);
      if(!masteringReport)break;
      options.progress?.(total,total,'checking loudness');
      const {integratedLufs,truePeakDbtp,loudnessRangeLu}=await measureLoudnessFile(temp,undefined,options.signal);
      masteringReport.after={integratedLufs,truePeakDbtp,loudnessRangeLu};masteringReport.peakTrimDb=trimDb;
      if(truePeakDbtp===null || truePeakDbtp<=masteringReport.settings.ceilingDbtp)break;
      if(attempt===2)throw Error('Encoded audio still exceeds the chosen true-peak ceiling. Lower the ceiling and export again.');
      const over=truePeakDbtp-masteringReport.settings.ceilingDbtp+.2;
      // Turning the whole film down to fix one peak costs loudness (a 0.4 s sound once cost 1.5 LU), so the
      // limiter is set lower by the overshoot and the gain is found again. A plain trim is the fallback.
      if(remaster && masteringReport.method==='gain_limiter'){
        options.progress?.(total,total,'mastering');
        masteringReport=await remaster(masteringReport.limiterMarginDb+over);
      }else trimDb-=over;
    }
    options.signal?.throwIfAborted();
    await fs.rename(temp,path.join(dir,name));log.info('render.saved',{name,frames:total,sections:plan.length,stem:options.stem});
    return {url:'/exports/'+folder+'/'+encodeURIComponent(name),name,encoder,deliveryPreset:options.stem?null:preset,masteringReport};
  }finally{await fs.rm(temp,{force:true});await fs.rm(work,{recursive:true,force:true});}
}
