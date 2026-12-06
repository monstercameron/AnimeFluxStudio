import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {clipFrames,type Sequence} from '../src/core/sequence';
import {dialogueRegions,mixGains,samples,sampleRate,windowGainPoints,type AudioCue,type StemRole,type Ducking,type DuckRegion} from '../src/core/sequenceAudio';
import {audioInput,videoInput,sourcePath,probeMedia} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';

type Media={file:string;channels:number;duration:number;space?:string;transfer?:string;primaries?:string};
export type MediaCache=Map<string,Promise<Media>>;
export function mediaInfo(cache:MediaCache,relative:string,type:'audio'|'video') {
  let pending=cache.get(relative);
  if(!pending){
    pending=sourcePath(relative,type).then(async file=>({file,...await probeMedia(file,type)}));
    cache.set(relative,pending);
  }
  return pending;
}

interface Piece {
  path:string;type:'audio'|'video';source:number;read:number;length:number;delay:number;
  gains:readonly [number,number];cue?:AudioCue;elapsed:number;
  duck?:{regions:DuckRegion[];settings:Ducking;timelineSample:number};
}
function mixPieces(seq:Sequence,from:number,end:number,stem?:StemRole) {
  const pieces:Piece[]=[];
  const regions=dialogueRegions(seq.audioCues,seq.buses,seq.ducking);
  let firstFrame=0;
  for(const clip of seq.clips){
    const first=samples(firstFrame/seq.fps);
    firstFrame+=clipFrames(clip,seq.fps);
    const last=samples(firstFrame/seq.fps),a=Math.max(first,from),b=Math.min(last,end);
    const gains=mixGains(seq,seq.buses,'production',clip);
    if((!stem || stem==='production') && b>a && (gains[0] || gains[1])){
      pieces.push({path:clip.path,type:'video',source:samples(clip.start)+a-first,read:b-a,length:b-a,delay:a-from,gains,elapsed:0});
    }
  }
  for(const cue of seq.audioCues){
    if(stem==='music_effects'?cue.role==='dialogue':stem && stem!==cue.role)continue;
    const start=samples(cue.at),a=Math.max(start,from),b=Math.min(start+samples(cue.length),end);
    if(b<=a)continue;
    const gains=mixGains(seq,seq.buses,cue.role,cue);
    if(!gains[0] && !gains[1])continue;
    const period=samples(cue.sourceOut)-samples(cue.sourceIn),elapsed=a-start;
    const phase=(elapsed+samples(cue.loopOffset ?? 0))%period,tail=Math.min(b-a,period-phase);
    const duck=(start:number,stop:number)=>{
      if(cue.role!=='music' || !seq.ducking || !regions.length)return;
      const settings=seq.ducking,relevant=regions.filter(r=>samples(r.end+settings.release)>start && samples(r.start-settings.attack)<stop);
      if(relevant.length)return {regions:relevant,settings,timelineSample:start};
    };
    pieces.push({path:cue.path,type:'audio',source:samples(cue.sourceIn)+phase,read:tail,length:tail,delay:a-from,gains,cue,elapsed,duck:duck(a,a+tail)});
    const remaining=b-a-tail;
    if(remaining>0 && cue.loop)pieces.push({path:cue.path,type:'audio',source:samples(cue.sourceIn),read:Math.min(period,remaining),
      length:remaining,delay:a-from+tail,gains,cue,elapsed:elapsed+tail,duck:duck(a+tail,b)});
  }
  return pieces;
}

async function writeGroup(pieces:Piece[],cache:MediaCache,length:number,file:string,script:string,mono:boolean,signal?:AbortSignal) {
  const args=['-hide_banner','-v','error','-nostdin','-filter_complex_threads','2'],filters:string[]=[],labels=['[silence]'];
  filters.push('anullsrc=r=48000:cl=stereo,atrim=end_sample='+length+'[silence]');
  for(const p of pieces){
    const media=await mediaInfo(cache,p.path,p.type);
    if(!media.channels)continue;
    if(p.cue && samples(p.cue.sourceOut)>samples(media.duration)+1)throw Error('Source is shorter than its saved cue: '+p.cue.label);
    const i=labels.length-1,seek=Math.max(0,Math.floor(p.source/sampleRate)-1);
    const offset=p.source-samples(seek);
    args.push(...(p.type==='audio'?audioInput:videoInput),'-ss',String(seek),'-t',String((offset+p.read)/sampleRate+.1),'-i',media.file);
    const stereo=media.channels===1?'pan=stereo|c0=c0|c1=c0,':'';
    const chain=[`[${i}:a:0]aresample=48000,${stereo}aformat=sample_fmts=fltp:channel_layouts=stereo`,
      'atrim=start_sample='+offset,'apad','atrim=end_sample='+p.read,'asetpts=N/SR/TB'];
    if(p.read<p.length)chain.push('aloop=loop=-1:size='+p.read,'atrim=end_sample='+p.length,'asetpts=N/SR/TB');
    const [l,r]=p.gains;
    if(l!==1 || r!==1)chain.push('pan=stereo|c0='+l+'*c0|c1='+r+'*c1');
    const points=windowGainPoints(p.cue?.gainPoints,p.elapsed/sampleRate,(p.elapsed+p.length)/sampleRate);
    if(points){
      const terms=[String(points[0].gainDb)];
      for(let k=1;k<points.length;k++){
        const prior=points[k-1],next=points[k],delta=next.gainDb-prior.gainDb;
        const start=samples(prior.at),span=samples(next.at)-start;
        if(delta && span>0)terms.push('('+delta+')*clip((n-'+start+')/'+span+',0,1)');
      }
      chain.push("aeval=exprs='val(ch)*pow(10,("+terms.join('+')+")/20)':c=stereo");
    }
    if(p.cue && (p.cue.fadeIn || p.cue.fadeOut)){
      const ramp:string[]=[];
      const head=samples(p.cue.fadeWindow?.head ?? 0),tail=samples(p.cue.fadeWindow?.tail ?? 0);
      const curve=(expr:string,shape?:AudioCue['fadeInCurve'])=>shape==='equal_power'?'sin(PI/2*'+expr+')':expr;
      if(samples(p.cue.fadeIn)>0)ramp.push(curve('min(1,(n+'+(p.elapsed+head)+')/'+samples(p.cue.fadeIn)+')',p.cue.fadeInCurve));
      if(samples(p.cue.fadeOut)>0)ramp.push(curve('min(1,('+ (samples(p.cue.length)+tail-p.elapsed)+'-n)/'+samples(p.cue.fadeOut)+')',p.cue.fadeOutCurve));
      if(ramp.length)chain.push("aeval=exprs='val(ch)*"+ramp.join('*')+"':c=stereo");
    }
    if(p.duck){
      const {regions,settings,timelineSample}=p.duck,depth=1-10**(-settings.reductionDb/20);
      const envelopes=regions.map(r=>{
        const start=samples(r.start)-timelineSample,end=samples(r.end)-timelineSample,attack=samples(settings.attack),release=samples(settings.release);
        const rise=attack?'clip((n-('+ (start-attack)+'))/'+attack+',0,1)':'gte(n,'+start+')';
        const fall=release?'clip(('+ (end+release)+'-n)/'+release+',0,1)':'lt(n,'+end+')';
        return '(1-'+depth+'*'+rise+'*'+fall+')';
      });
      chain.push("aeval=exprs='val(ch)*"+envelopes.join('*')+"':c=stereo");
    }
    if(p.delay)chain.push('adelay=delays='+p.delay+'S:all=1');
    const label='[piece'+i+']';filters.push(chain.join(',')+label);labels.push(label);
  }
  filters.push(labels.join('')+'amix=inputs='+labels.length+':duration=first:normalize=0'+(mono?',pan=mono|c0=0.5*c0+0.5*c1':'')+'[out]');
  await fs.writeFile(script,filters.join(';'));
  await runFfmpeg([...args,'-/filter_complex',script,'-map','[out]','-c:a','pcm_f32le',file],signal);
}
export function sequenceSamples(seq:Sequence) {
  return samples(seq.clips.reduce((n,c)=>n+clipFrames(c,seq.fps),0)/seq.fps);
}
export async function writeMixWindow(seq:Sequence,from:number,length:number,file:string,scratch:string,cache:MediaCache,
  stem?:StemRole,signal?:AbortSignal) {
  if(from<0 || length<1 || from+length>sequenceSamples(seq))throw Error('Choose a mix window inside the cut.');
  const pieces=mixPieces(seq,from,from+length,stem);
  // Limit open decoders and Windows command length even for dense action scenes.
  const groupSize=12,mono=seq.channelMode==='mono',script=path.join(scratch,'audio-filters.txt');
  if(pieces.length<=groupSize){await writeGroup(pieces,cache,length,file,script,mono,signal);return;}
  let previous='';
  for(let i=0;i<pieces.length;i+=groupSize){
    const group=path.join(scratch,'group-'+i+'.wav');
    await writeGroup(pieces.slice(i,i+groupSize),cache,length,group,script,false,signal);
    const last=i+groupSize>=pieces.length,next=last?file:path.join(scratch,'sum-'+i+'.wav');
    if(!previous){previous=group;continue;}
    await runFfmpeg(['-v','error','-nostdin','-i',previous,'-i',group,'-filter_complex',
      '[0:a][1:a]amix=inputs=2:normalize=0'+(last && mono?',pan=mono|c0=0.5*c0+0.5*c1':'')+'[mix]',
      '-map','[mix]','-c:a','pcm_f32le',next],signal);
    await fs.unlink(previous);await fs.unlink(group);previous=next;
  }
}
export async function withMixWindow<T>(seq:Sequence,start:number,seconds:number,read:(file:string,duration:number)=>Promise<T>,stem?:StemRole) {
  const total=sequenceSamples(seq),from=samples(start),length=Math.min(samples(seconds),total-from);
  if(length<1)throw Error('Choose a window inside the saved sequence.');
  const dir=await fs.mkdtemp(path.join(tmpdir(),'anime-mix-')),file=path.join(dir,'mix.wav');
  try{
    await writeMixWindow(seq,from,length,file,dir,new Map(),stem);
    return await read(file,total/sampleRate);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
