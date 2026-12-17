import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {availableParallelism,freemem} from 'node:os';
import {z} from 'zod';
import {clipFrames,outputDimensions,rateFraction,type CutClip,type Sequence} from '../src/core/sequence';
import {sampleRate,samples,type StemRole} from '../src/core/sequenceAudio';
import {hasBasicGrade,hasGrade,type Adjustments} from '../src/core/outputControls';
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
import {buildFfmetadataChapters,buildSequenceRangeSrt,chaptersFromSequenceMarkers} from './containerTracks';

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

function escapeFfmpegPath(filePath:string) {
  return filePath.replace(/\\/g,'/').replace(/:/g,'\\:').replace(/'/g,"\\'");
}
export async function resolveLutPath(relative:string) {
  const trimmed=relative.trim();
  const [root,...parts]=trimmed.split('/');
  if(!['assets','exports'].includes(root) || !parts.length || !/\.cube$/i.test(parts[parts.length-1]) ||
    parts.some(p=>!p || p.startsWith('.') || /[\\:\0]/.test(p))) {
    throw Error('Choose a .cube LUT file inside assets/ or exports/.');
  }
  const base=path.resolve(root);
  const real=await fs.realpath(path.join(base,...parts)).catch(()=>{throw Error('Missing LUT file: '+relative);});
  const within=path.relative(base,real);
  if(within==='..' || within.startsWith('..'+path.sep) || path.isAbsolute(within))throw Error('LUT file is outside the studio library.');
  if(!(await fs.stat(real)).isFile())throw Error('LUT path must be a file.');
  return real;
}
async function applyGrade(inputLabel:string,a:Adjustments,filters:string[],uid:()=>string) {
  if(!hasGrade(a))return inputLabel;
  let cur=inputLabel;
  const rgbSteps:string[]=[];
  if(hasBasicGrade(a)) {
    // Clip and master grades can be stacked. Keep intermediate RGB precision through both operations.
    const contrast=a.contrast ?? 1,brightness=65535*(a.brightness ?? 0),s=a.saturation ?? 1;
    const value="'(val-32767.5)*"+contrast+"+32767.5+("+brightness+")'";
    const rgb=['r','g','b'],weights=[.2126,.7152,.0722];
    const matrix=rgb.flatMap((out,i)=>rgb.map((input,j)=>out+input+'='+((1-s)*weights[j]+(i===j?s:0)).toFixed(8)));
    rgbSteps.push('lutrgb=r='+value+':g='+value+':b='+value,'colorchannelmixer='+matrix.join(':'));
  }
  const temp=a.temperature ?? 0,tint=a.tint ?? 0,shadows=a.shadows ?? 0,highlights=a.highlights ?? 0;
  if(temp!==0 || tint!==0 || shadows!==0 || highlights!==0) {
    const clamp=(v:number)=>Math.max(-1,Math.min(1,v)).toFixed(4);
    const sh=shadows*0.35,hi=highlights*0.35;
    rgbSteps.push('colorbalance='+[
      'rs='+clamp(sh+temp*0.1),'gs='+clamp(sh-tint*0.1),'bs='+clamp(sh-temp*0.1),
      'rm='+clamp(temp*0.25),'gm='+clamp(-tint*0.2),'bm='+clamp(-temp*0.25),
      'rh='+clamp(hi+temp*0.15),'gh='+clamp(hi-tint*0.1),'bh='+clamp(hi-temp*0.15),'pl=0',
    ].join(':'));
  }
  if(a.lutPath?.trim()) {
    const lutFile=await resolveLutPath(a.lutPath);
    rgbSteps.push("lut3d=file='"+escapeFfmpegPath(lutFile)+"':interp=tetrahedral");
  }
  if(rgbSteps.length) {
    const next='g'+uid();
    filters.push('['+cur+']format=gbrp16le,'+rgbSteps.join(',')+',format=yuv420p['+next+']');
    cur=next;
  }
  const bloom=a.bloom ?? 0;
  if(bloom>0) {
    const id=uid(),base='bb'+id,glow='bg'+id,blur='bl'+id,next='bo'+id;
    const sigma=(4+bloom*18).toFixed(2),opacity=(bloom*0.75).toFixed(4);
    filters.push('['+cur+']format=rgb24,split['+base+']['+glow+']');
    filters.push('['+glow+"]lutrgb=r='clip((val-150)*2.4,0,255)':g='clip((val-150)*2.4,0,255)':b='clip((val-150)*2.4,0,255)',gblur=sigma="+sigma+'['+blur+']');
    filters.push('['+base+']['+blur+']blend=all_mode=screen:all_opacity='+opacity+',format=yuv420p['+next+']');
    cur=next;
  }
  const postSteps:string[]=[];
  const celSharpen=a.celSharpen ?? 0;
  if(celSharpen>0) {
    postSteps.push('unsharp=5:5:'+(celSharpen*0.9).toFixed(3)+':5:5:0.0');
  }
  const vignette=a.vignette ?? 0;
  if(vignette>0) {
    postSteps.push('vignette=angle='+(0.15+vignette*0.95).toFixed(4)+':mode=forward');
  }
  const grain=a.grain ?? 0;
  if(grain>0) {
    const luma=Math.max(1,Math.round(grain*18)),chroma=Math.round(grain*5);
    postSteps.push('noise=c0s='+luma+':c0f=t+u:c1s='+chroma+':c1f=t+u:c2s='+chroma+':c2f=t+u');
  }
  if(postSteps.length) {
    const next='g'+uid();
    filters.push('['+cur+']format=yuv420p,'+postSteps.join(',')+',format=yuv420p['+next+']');
    cur=next;
  }
  return cur;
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
  let inputs=0,serial=0;
  const uid=()=>String(serial++);
  const fitScale=(tw:number,th:number)=>seq.fit==='fill'?`scale=${tw}:${th}:force_original_aspect_ratio=increase:force_divisible_by=2,crop=${tw}:${th}`:
    `scale=${tw}:${th}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2`;
  function transformChain(clip:CutClip,readFrom:number) {
    const tr=clip.transform;
    if(!tr)return `${fitScale(w,h)},setsar=1`;
    const s0=tr.scale ?? 1,px0=tr.panX ?? 0,py0=tr.panY ?? 0;
    const s1=tr.endScale ?? s0,px1=tr.endPanX ?? px0,py1=tr.endPanY ?? py0;
    const rot=tr.rotateDeg ?? 0;
    const hasMotion=s1!==s0 || px1!==px0 || py1!==py0;
    if(!hasMotion && s0===1 && px0===0 && py0===0 && rot===0)return `${fitScale(w,h)},setsar=1`;
    if(!hasMotion) {
      const sw=2*Math.ceil((w*s0)/2),sh=2*Math.ceil((h*s0)/2);
      const rotFilter=rot?`,rotate=${(rot*Math.PI/180).toFixed(6)}:ow=${sw}:oh=${sh}:c=black:bilinear=1`:'';
      const cx=Math.max(0,Math.min(sw-w,Math.round((sw-w)*(0.5+0.5*px0))));
      const cy=Math.max(0,Math.min(sh-h,Math.round((sh-h)*(0.5+0.5*py0))));
      return `${fitScale(sw,sh)},setsar=1${rotFilter},crop=${w}:${h}:${cx}:${cy},setsar=1`;
    }
    const sw=w*2,sh=h*2;
    const rotFilter=rot?`,rotate=${(rot*Math.PI/180).toFixed(6)}:ow=${sw}:oh=${sh}:c=black:bilinear=1`:'';
    // Clamp progress to [0,1] using clip-relative frame index so moves never pop back during dissolves.
    const denom=Math.max(1,clipFrames(clip,fps)-1);
    const prog=`min(max((on+${readFrom})/${denom},0),1)`;
    const lerp=(a:number,b:number)=>a===b?a.toFixed(6):`${a.toFixed(6)}+(${(b-a).toFixed(6)})*${prog}`;
    const zExpr=lerp(s0,s1),pxExpr=lerp(px0,px1),pyExpr=lerp(py0,py1);
    const xExpr=`(iw-iw/zoom)*(0.5+0.5*(${pxExpr}))`;
    const yExpr=`(ih-ih/zoom)*(0.5+0.5*(${pyExpr}))`;
    return `${fitScale(sw,sh)},setsar=1${rotFilter},zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=1:s=${w}x${h}:fps=${rate},setsar=1`;
  }
  async function decode(clip:CutClip,offset:number,count:number) {
    const media=await mediaInfo(cache,clip.path,'video');
    const color=preset==='youtube_sdr'?bt709Filter(media,clip.path)+',':'';
    if(clip.end<=clip.start || clip.start>=media.duration || clip.end>media.duration+.002)throw Error('Invalid trim for '+clip.path);
    const skip=clip.twos?offset%2:0,readFrom=offset-skip,needed=count+skip;
    const speed=clip.speed ?? 1,freezeStart=clip.freezeStart ?? 0,freezeEnd=clip.freezeEnd ?? 0;
    const n=inputs++;
    const pts=speed===1?'setpts=PTS-STARTPTS':`setpts=(PTS-STARTPTS)/${speed}`;
    let timed:string;
    if(freezeStart===0 && freezeEnd===0) {
      const wantedSrc=clip.start+(readFrom/fps)*speed,neededSrc=(needed/fps)*speed;
      const seek=Math.max(0,Math.floor(Math.min(wantedSrc,media.duration))-1);
      const first=Math.round(((clip.start-seek)/speed)*fps)+readFrom;
      const tailOut=Math.max(1,(wantedSrc+neededSrc-media.duration+1)/speed);
      args.push(...videoInput,'-threads','2','-ss',String(seek),'-t',String(wantedSrc-seek+neededSrc+Math.max(1,(2*speed)/fps)),'-i',media.file);
      timed=`[${n}:v:0]${pts},tpad=stop_mode=clone:stop_duration=${tailOut},fps=${rate},trim=start_frame=${first}:end_frame=${first+needed},setpts=PTS-STARTPTS`;
    }else{
      const playDur=(clip.end-clip.start)/speed,playFrames=Math.max(1,Math.round(playDur*fps));
      const seek=Math.max(0,Math.floor(Math.min(clip.start,media.duration))-1);
      const firstPlay=Math.round(((clip.start-seek)/speed)*fps);
      const tailPlay=Math.max(1,(clip.end-media.duration+1)/speed);
      const stopDur=Math.max(freezeEnd,(readFrom+needed)/fps-freezeStart-playFrames/fps)+1;
      args.push(...videoInput,'-threads','2','-ss',String(seek),'-t',String((clip.end-seek)+Math.max(1,(4*speed)/fps)),'-i',media.file);
      timed=`[${n}:v:0]${pts},tpad=stop_mode=clone:stop_duration=${tailPlay},fps=${rate},trim=start_frame=${firstPlay}:end_frame=${firstPlay+playFrames},setpts=N/(${fps}*TB),tpad=start_mode=clone:start_duration=${freezeStart.toFixed(6)}:stop_mode=clone:stop_duration=${stopDur.toFixed(6)},fps=${rate},trim=start_frame=${readFrom}:end_frame=${readFrom+needed},setpts=PTS-STARTPTS`;
    }
    const looks={none:'',cel:',eq=saturation=1.3:contrast=1.08,lutrgb=r=floor(val/32)*32:g=floor(val/32)*32:b=floor(val/32)*32',
      ink:',edgedetect=mode=wires:low=0.06:high=0.2,negate,format=gray',impact:readFrom<(clip.impactFrames ?? 2)?`,negate=enable='lt(n,${(clip.impactFrames ?? 2)-readFrom})'`:''};
    const cadence=clip.twos?`,framestep=2,setpts=N/(${fps}/2*TB),tpad=stop_mode=clone:stop_duration=1,fps=${rate},trim=start_frame=${skip}:end_frame=${needed}`:'';
    const raw='raw'+n;
    filters.push(`${timed},${color}${transformChain(clip,readFrom)}${looks[clip.effect]},format=yuv420p[${raw}]`);
    const graded=await applyGrade(raw,clip,filters,uid);
    const label='src'+n;
    filters.push(`[${graded}]format=yuv420p${cadence},setpts=N/(${fps}*TB)[${label}]`);
    return `[${label}]`;
  }
  for(const s of spans){
    const first=Math.max(s.first,range.startFrame),end=Math.min(s.end,range.endFrame);
    if(end<=first)continue;
    const offset=first-s.first,count=end-first,base=await decode(s.clip,offset,count);
    const tr=s.clip.transition,entrance=tr?Math.min(s.end-s.first,Math.max(1,Math.round(tr.seconds*fps))):0;
    if(!tr || offset>=entrance || (!s.index && tr.kind!=='fade' && tr.kind!=='dip_to_white')){pieces.push(base);continue;}
    const length=Math.min(entrance-offset,count),out='[part'+pieces.length+']';
    const p=`min((T*${fps}+${offset})/${entrance},1)`;
    if(tr.kind==='dip_to_white' && s.index>0){
      const prev=spans[s.index-1],other=await decode(prev.clip,prev.end-prev.first+offset,length);
      const yExpr=`if(lt(${p},0.5),B*(1-2*${p})+235*(2*${p}),A*(2*${p}-1)+235*(2-2*${p}))`;
      const uvExpr=`if(lt(${p},0.5),B*(1-2*${p})+128*(2*${p}),A*(2*${p}-1)+128*(2-2*${p}))`;
      filters.push(`${base}${other}blend=c0_expr='${yExpr}':c1_expr='${uvExpr}':c2_expr='${uvExpr}':eof_action=pass${out}`);
      pieces.push(out);continue;
    }
    let other:string;
    if(tr.kind==='fade' || tr.kind==='dip_to_white'){
      const solid=tr.kind==='dip_to_white'?'white':'black';
      other='['+solid+pieces.length+']';
      filters.push(`color=${solid}:s=${w}x${h}:r=${rate},format=yuv420p,trim=end_frame=${length},setsar=1${other}`);
    }else{
      const prev=spans[s.index-1];other=await decode(prev.clip,prev.end-prev.first+offset,length);
    }
    const mix=tr.kind==='wipe'?`if(lt(X,W*${p}),A,B)`:`A*${p}+B*(1-${p})`;
    filters.push(`${base}${other}blend=all_expr='${mix}':eof_action=pass${out}`);pieces.push(out);
  }
  filters.push(pieces.join('')+'concat=n='+pieces.length+':v=1:a=0[v]');
  let video=await composeLayers(seq,w,h,work,args,filters,(p,kind)=>sourcePath(p,kind),inputs,range,{skipSubtitles:(seq.subtitleMode ?? 'burn')==='soft'});
  video=await applyGrade(video,seq,filters,uid);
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
    let srtOutput='';
    let chaptersCount=0;
    let softSubsEmbedded=false;
    if(options.stem)args.push('-map','0:a:0','-c:a','pcm_f32le');
    else {
      let extraInput=2;
      let subInputIdx:number|null=null;
      let metaInputIdx:number|null=null;
      const subMode=seq.subtitleMode ?? 'burn';
      const wantSoftSub=subMode==='soft' || subMode==='both';
      const builtSrt=wantSoftSub || (!preview && seq.emitSidecarSrt)?buildSequenceRangeSrt(seq,range):{srt:'',cueCount:0};
      if(builtSrt.cueCount>0)srtOutput=builtSrt.srt;
      if(wantSoftSub && builtSrt.cueCount>0){
        const srtFile=work+'/subtitles.srt';
        await fs.writeFile(srtFile,builtSrt.srt,'utf8');
        args.push('-sub_charenc','UTF-8','-i',srtFile);
        subInputIdx=extraInput++;
        softSubsEmbedded=true;
      }
      const chapters=seq.embedChapters!==false?chaptersFromSequenceMarkers(seq,range):[];
      if(chapters.length>0){
        const metaFile=work+'/chapters.ffmeta';
        await fs.writeFile(metaFile,buildFfmetadataChapters(chapters,seq.name || undefined),'utf8');
        args.push('-f','ffmetadata','-i',metaFile);
        metaInputIdx=extraInput++;
        chaptersCount=chapters.length;
      }
      args.push('-map','0:v:0','-map','1:a:0');
      if(subInputIdx!==null)args.push('-map',`${subInputIdx}:s:0`);
      if(metaInputIdx!==null)args.push('-map_metadata',String(metaInputIdx),'-map_chapters',String(metaInputIdx));
      args.push('-c:v','copy','-c:a','aac','-profile:a','aac_low','-ar','48000');
      if(subInputIdx!==null){
        const lang=(seq.subtitleLanguage ?? 'eng').toLowerCase();
        args.push('-c:s','mov_text','-metadata:s:s:0',`language=${lang}`,'-disposition:s:0','default');
      }
      const isSurround=seq.channelMode==='surround_5_1';
      if(preset==='youtube_sdr'){
        // Omit the AAC encoder's negative preroll packet so picture and sound start at zero without MP4 edit lists.
        args.push('-b:a',isSurround?'512k':seq.channelMode==='mono'?'128k':'384k','-bsf:a',"noise=drop='lt(pts,0)'",'-use_editlist','0','-movie_timescale','1000','-movflags','+faststart+negative_cts_offsets');
      }else args.push('-b:a',isSurround?'384k':'192k','-movie_timescale','1000','-movflags','+faststart');
      if(preset==='mp4_hevc')args.push('-tag:v','hvc1');
    }
    let trimDb=0;
    const surroundFilter=!options.stem && seq.channelMode==='surround_5_1'?',surround=chl_out=5.1:lfe_low=90:lfe_high=120':'';
    for(let attempt=0;attempt<3;attempt++){
      await runFfmpeg([...args,'-af','asetpts=N/SR/TB'+(trimDb?',volume='+trimDb+'dB':'')+surroundFilter,'-y',temp],options.signal);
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
    await fs.rename(temp,path.join(dir,name));
    let sidecarSrtUrl:string|null=null;
    if(!options.stem && !preview && seq.emitSidecarSrt && srtOutput){
      const srtName=name.replace(/\.mp4$/i,'.srt');
      await fs.writeFile(path.join(dir,srtName),srtOutput,'utf8');
      sidecarSrtUrl='/exports/'+folder+'/'+encodeURIComponent(srtName);
    }
    log.info('render.saved',{name,frames:total,sections:plan.length,stem:options.stem,chaptersCount,softSubsEmbedded,sidecarSrtUrl});
    return {url:'/exports/'+folder+'/'+encodeURIComponent(name),name,encoder,deliveryPreset:options.stem?null:preset,masteringReport,chaptersCount,softSubsEmbedded,sidecarSrtUrl};
  }finally{await fs.rm(temp,{force:true});await fs.rm(work,{recursive:true,force:true});}
}
