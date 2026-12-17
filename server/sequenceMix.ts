import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {clipFrames,type Sequence} from '../src/core/sequence';
import {busRoles,dialogueRegions,hasAudioFx,mixGains,samples,sampleRate,windowGainPoints,windowPanPoints,type AudioCue,type AudioFx,type BusRole,type StemRole,type Ducking,type DuckRegion,type ReverbPreset} from '../src/core/sequenceAudio';
import {audioInput,videoInput,sourcePath,probeMedia} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';
import {createLogger} from './logger';

const log=createLogger('audio-mix');
const roundSec=(seconds:number)=>Number(seconds.toFixed(4));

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

const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
const fmt=(n:number,decimals=6)=>{const s=n.toFixed(decimals).replace(/\.?0+$/,'');return s==='-0' || !s?'0':s;};
type ReverbSpec={defaultDecay:number;delays:number[];decays:number[];pre?:string[];post?:string[]};
const reverbSpecs:Record<ReverbPreset,ReverbSpec>={
  room:{defaultDecay:0.6,delays:[17,31,47,67,97],decays:[0.44,0.34,0.24,0.16,0.10]},
  dojo:{defaultDecay:0.9,delays:[23,53,89,137,193],decays:[0.52,0.40,0.30,0.21,0.13]},
  courtyard:{defaultDecay:1.3,delays:[43,97,163,251,353],decays:[0.48,0.36,0.26,0.18,0.11]},
  hall:{defaultDecay:2.0,delays:[37,79,131,211,313,443],decays:[0.56,0.46,0.38,0.30,0.22,0.15]},
  dream:{defaultDecay:3.0,delays:[59,127,223,349,503,683],decays:[0.58,0.48,0.39,0.30,0.22,0.15],post:['treble=g=-2.5:f=5000:w=0.7']},
  flashback:{defaultDecay:2.4,delays:[73,157,269,409,577],decays:[0.55,0.44,0.34,0.24,0.16],pre:['highpass=f=180','lowpass=f=6000']},
};
export function buildAudioFxFilters(fx?:AudioFx):string[] {
  if(!hasAudioFx(fx) || !fx)return [];
  const steps:string[]=[];
  if(fx.declip){
    steps.push('adeclip');
  }
  if(fx.declick){
    steps.push('adeclick');
  }
  if(fx.denoise && (fx.denoise.strengthDb ?? 12)>0){
    const nr=clamp(fx.denoise.strengthDb ?? 12,0.01,30);
    const nf=clamp(fx.denoise.noiseFloorDb ?? -50,-80,-20);
    if(fx.denoise.mode==='nlmeans'){
      // Map strengthDb [0..30] to anlmdn s [0.0001..0.04]
      const s=clamp(0.0005*(nr/10),0.0001,0.04);
      steps.push(`anlmdn=s=${fmt(s,5)}:p=0.002:r=0.006`);
    }else{
      steps.push(`afftdn=nr=${fmt(nr,2)}:nf=${fmt(nf,2)}:tn=1`);
    }
  }
  if(fx.gate){
    const threshold=clamp(10**((fx.gate.thresholdDb ?? -45)/20),0.000031623,1);
    const release=fx.gate.releaseMs ?? 120;
    steps.push(`agate=threshold=${fmt(threshold,6)}:ratio=4:attack=5:release=${fmt(release,6)}:range=0.001`);
  }
  if(fx.eq){
    if(fx.eq.highpassHz!==undefined)steps.push(`highpass=f=${fmt(fx.eq.highpassHz,6)}`);
    if(fx.eq.lowpassHz!==undefined)steps.push(`lowpass=f=${fmt(fx.eq.lowpassHz,6)}`);
    if(fx.eq.lowDb)steps.push(`bass=g=${fmt(fx.eq.lowDb,6)}:f=120:w=0.7`);
    if(fx.eq.midDb)steps.push(`equalizer=f=${fmt(fx.eq.midHz ?? 1500,6)}:t=q:w=${fmt(fx.eq.midQ ?? 1,6)}:g=${fmt(fx.eq.midDb,6)}`);
    if(fx.eq.highDb)steps.push(`treble=g=${fmt(fx.eq.highDb,6)}:f=6000:w=0.7`);
  }
  if(fx.deesser && fx.deesser>0){
    steps.push(`deesser=i=${fmt(fx.deesser,6)}:m=0.5:f=0.5:s=o`);
  }
  if(fx.compressor && ((fx.compressor.ratio ?? 4)>1 || (fx.compressor.makeupDb ?? 0)!==0)){
    const threshold=clamp(10**((fx.compressor.thresholdDb ?? -18)/20),0.000976563,1);
    const ratio=fx.compressor.ratio ?? 4;
    const attack=fx.compressor.attackMs ?? 10;
    const release=fx.compressor.releaseMs ?? 100;
    const makeupDb=fx.compressor.makeupDb ?? 0;
    const makeup=makeupDb>=0?clamp(10**(makeupDb/20),1,64):1;
    steps.push(`acompressor=threshold=${fmt(threshold,6)}:ratio=${fmt(ratio,6)}:attack=${fmt(attack,6)}:release=${fmt(release,6)}:makeup=${fmt(makeup,6)}`);
    if(makeupDb<0)steps.push(`volume=${fmt(makeupDb,6)}dB`);
  }
  if(fx.stereoWidth!==undefined && fx.stereoWidth!==1){
    const slev=clamp(fx.stereoWidth,0,2);
    steps.push(`stereotools=mlev=1:slev=${fmt(slev,4)}`);
  }
  if(fx.reverb && (fx.reverb.wet ?? 0.3)>0){
    const spec=reverbSpecs[fx.reverb.preset ?? 'room'];
    const wet=fx.reverb.wet ?? 0.3;
    const ratio=(fx.reverb.decay ?? spec.defaultDecay)/spec.defaultDecay;
    const delayScale=clamp(ratio,0.25,2.5);
    const decayScale=clamp(Math.sqrt(ratio),0.35,1.4);
    const delays=spec.delays.map(d=>Math.max(10,Math.min(4000,Math.round(d*delayScale))));
    const decays=spec.decays.map(d=>clamp(d*wet*1.45*decayScale,0.02,0.92));
    const sumDecays=decays.reduce((a,b)=>a+b,0);
    const inGain=clamp(1/(1+0.45*wet),0.5,0.95);
    const outGain=clamp(1/(1+0.2*sumDecays),0.5,0.95);
    if(spec.pre)steps.push(...spec.pre);
    steps.push(`aecho=${fmt(inGain,6)}:${fmt(outGain,6)}:${delays.join('|')}:${decays.map(d=>fmt(d,6)).join('|')}`);
    if(spec.post)steps.push(...spec.post);
  }
  return steps;
}

interface Piece {
  path:string;type:'audio'|'video';source:number;read:number;length:number;delay:number;
  gains:readonly [number,number];cue?:AudioCue;elapsed:number;bus:BusRole;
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
      pieces.push({path:clip.path,type:'video',source:samples(clip.start)+a-first,read:b-a,length:b-a,delay:a-from,gains,elapsed:0,bus:'production'});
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
    pieces.push({path:cue.path,type:'audio',source:samples(cue.sourceIn)+phase,read:tail,length:tail,delay:a-from,gains,cue,elapsed,bus:cue.role,duck:duck(a,a+tail)});
    const remaining=b-a-tail;
    if(remaining>0 && cue.loop)pieces.push({path:cue.path,type:'audio',source:samples(cue.sourceIn),read:Math.min(period,remaining),
      length:remaining,delay:a-from+tail,gains,cue,elapsed:elapsed+tail,bus:cue.role,duck:duck(a+tail,b)});
  }
  return pieces;
}

async function writeGroup(pieces:Piece[],cache:MediaCache,length:number,file:string,script:string,mono:boolean,signal?:AbortSignal) {
  const cueFxCount=pieces.filter(p=>hasAudioFx(p.cue?.fx)).length;
  const panAutomatedCount=pieces.filter(p=>!!p.cue?.panPoints?.length).length;
  await log.span('mix.group',{
    durationSeconds:roundSec(length/sampleRate),
    sampleRateHz:sampleRate,
    pieceCount:pieces.length,
    cueFxCount,
    panAutomatedCount,
    mono,
  },async()=>{
    const args=['-hide_banner','-v','error','-nostdin','-filter_complex_threads','2'],filters:string[]=[],labels=['[silence]'];
    filters.push('anullsrc=r=48000:cl=stereo,atrim=end_sample='+length+'[silence]');
    for(const p of pieces){
      const media=await mediaInfo(cache,p.path,p.type);
      if(!media.channels){log.warn('mix.piece.no_audio',{path:p.path,bus:p.bus,type:p.type});continue;}
      if(p.cue && samples(p.cue.sourceOut)>samples(media.duration)+1){
        log.warn('mix.piece.source_short',{path:p.path,bus:p.bus,label:p.cue.label,sourceOutSeconds:roundSec(p.cue.sourceOut),mediaDurationSeconds:roundSec(media.duration)});
        throw Error('Source is shorter than its saved cue: '+p.cue.label);
      }
      const i=labels.length-1,seek=Math.max(0,Math.floor(p.source/sampleRate)-1);
      const offset=p.source-samples(seek);
      args.push(...(p.type==='audio'?audioInput:videoInput),'-ss',String(seek),'-t',String((offset+p.read)/sampleRate+.1),'-i',media.file);
      const stereo=media.channels===1?'pan=stereo|c0=c0|c1=c0,':'';
      const chain=[`[${i}:a:0]aresample=48000,${stereo}aformat=sample_fmts=fltp:channel_layouts=stereo`,
        'atrim=start_sample='+offset,'apad','atrim=end_sample='+p.read,'asetpts=N/SR/TB'];
      if(p.read<p.length)chain.push('aloop=loop=-1:size='+p.read,'atrim=end_sample='+p.length,'asetpts=N/SR/TB');
      if(hasAudioFx(p.cue?.fx))chain.push(...buildAudioFxFilters(p.cue!.fx));
      const [l,r]=p.gains;
      if(l!==1 || r!==1)chain.push('pan=stereo|c0='+l+'*c0|c1='+r+'*c1');
      const panPoints=windowPanPoints(p.cue?.panPoints,p.elapsed/sampleRate,(p.elapsed+p.length)/sampleRate);
      if(panPoints && panPoints.some(pt=>pt.pan!==0)){
        const panTerms=[String(panPoints[0].pan)];
        for(let k=1;k<panPoints.length;k++){
          const prior=panPoints[k-1],next=panPoints[k],delta=next.pan-prior.pan;
          const start=samples(prior.at),span=samples(next.at)-start;
          if(delta && span>0)panTerms.push('('+delta+')*clip((n-'+start+')/'+span+',0,1)');
        }
        const panExpr='clip('+panTerms.join('+')+',-1,1)';
        chain.push("aeval=exprs='val(0)*min(1,1-("+panExpr+"))|val(1)*min(1,1+("+panExpr+"))':c=stereo");
      }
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
  });
}
export function sequenceSamples(seq:Sequence) {
  return samples(seq.clips.reduce((n,c)=>n+clipFrames(c,seq.fps),0)/seq.fps);
}
async function writePieces(pieces:Piece[],cache:MediaCache,length:number,file:string,scratch:string,prefix:string,mono:boolean,signal?:AbortSignal) {
  // Limit open decoders and Windows command length even for dense action scenes.
  const groupSize=12,script=path.join(scratch,prefix+'-filters.txt');
  if(pieces.length<=groupSize){await writeGroup(pieces,cache,length,file,script,mono,signal);return;}
  let previous='';
  for(let i=0;i<pieces.length;i+=groupSize){
    const group=path.join(scratch,prefix+'-group-'+i+'.wav');
    await writeGroup(pieces.slice(i,i+groupSize),cache,length,group,script,false,signal);
    const last=i+groupSize>=pieces.length,next=last?file:path.join(scratch,prefix+'-sum-'+i+'.wav');
    if(!previous){previous=group;continue;}
    await runFfmpeg(['-v','error','-nostdin','-i',previous,'-i',group,'-filter_complex',
      '[0:a][1:a]amix=inputs=2:normalize=0'+(last && mono?',pan=mono|c0=0.5*c0+0.5*c1':'')+'[mix]',
      '-map','[mix]','-c:a','pcm_f32le',next],signal);
    await fs.unlink(previous);await fs.unlink(group);previous=next;
  }
}
export async function writeMixWindow(seq:Sequence,from:number,length:number,file:string,scratch:string,cache:MediaCache,
  stem?:StemRole,signal?:AbortSignal) {
  const total=sequenceSamples(seq);
  if(from<0 || length<1 || from+length>total){
    log.warn('mix.window.rejected',{
      stem:stem ?? 'mix',
      startSeconds:roundSec(from/sampleRate),
      durationSeconds:roundSec(length/sampleRate),
      sequenceDurationSeconds:roundSec(total/sampleRate),
      sampleRateHz:sampleRate,
    });
    throw Error('Choose a mix window inside the cut.');
  }
  const pieces=mixPieces(seq,from,from+length,stem);
  const mono=seq.channelMode==='mono';
  const busFxRoles=busRoles.filter(role=>hasAudioFx(seq.buses[role]?.fx) && pieces.some(p=>p.bus===role));
  const cueFxCount=pieces.filter(p=>hasAudioFx(p.cue?.fx)).length;
  const panAutomatedCount=pieces.filter(p=>!!p.cue?.panPoints?.length).length;
  const summary={
    stem:stem ?? 'mix',
    startSeconds:roundSec(from/sampleRate),
    durationSeconds:roundSec(length/sampleRate),
    sampleRateHz:sampleRate,
    pieceCount:pieces.length,
    busFxRoles,
    cueFxCount,
    panAutomatedCount,
    mono,
  };
  const done=log.time('mix.window',summary);
  if(!busFxRoles.length){
    await writePieces(pieces,cache,length,file,scratch,'audio',mono,signal);
    done();
    return;
  }
  const renderedBuses:string[]=[];
  try{
    for(const role of busRoles){
      const busPieces=pieces.filter(p=>p.bus===role);
      if(!busPieces.length)continue;
      const rawBus=path.join(scratch,'bus-'+role+'-raw.wav');
      await writePieces(busPieces,cache,length,rawBus,scratch,'bus-'+role,false,signal);
      const busFx=seq.buses[role]?.fx;
      if(hasAudioFx(busFx)){
        const busOut=path.join(scratch,'bus-'+role+'.wav');
        const fxScript=path.join(scratch,'bus-'+role+'-fx.txt');
        const filterSteps=buildAudioFxFilters(busFx);
        const fxChain=['[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo',...filterSteps,'atrim=end_sample='+length];
        await log.span('mix.bus.dsp',{
          bus:role,
          stem:stem ?? 'mix',
          startSeconds:roundSec(from/sampleRate),
          durationSeconds:roundSec(length/sampleRate),
          sampleRateHz:sampleRate,
          pieceCount:busPieces.length,
          filterCount:filterSteps.length,
        },async()=>{
          await fs.writeFile(fxScript,fxChain.join(',')+'[out]');
          await runFfmpeg(['-hide_banner','-v','error','-nostdin','-i',rawBus,'-/filter_complex',fxScript,'-map','[out]','-c:a','pcm_f32le',busOut],signal);
        });
        await fs.unlink(rawBus);
        renderedBuses.push(busOut);
      }else{
        renderedBuses.push(rawBus);
      }
    }
    if(!renderedBuses.length){
      await writeGroup([],cache,length,file,path.join(scratch,'audio-filters.txt'),mono,signal);
      done();
      return;
    }
    if(renderedBuses.length===1){
      if(mono){
        await runFfmpeg(['-hide_banner','-v','error','-nostdin','-i',renderedBuses[0],'-filter_complex','[0:a]pan=mono|c0=0.5*c0+0.5*c1[mix]','-map','[mix]','-c:a','pcm_f32le',file],signal);
      }else{
        await fs.copyFile(renderedBuses[0],file);
      }
      done();
      return;
    }
    const sumArgs=['-hide_banner','-v','error','-nostdin'];
    const labels:string[]=[];
    for(let i=0;i<renderedBuses.length;i++){sumArgs.push('-i',renderedBuses[i]);labels.push('['+i+':a]');}
    const mixFilter=labels.join('')+'amix=inputs='+renderedBuses.length+':duration=first:normalize=0'+(mono?',pan=mono|c0=0.5*c0+0.5*c1':'')+'[mix]';
    await runFfmpeg([...sumArgs,'-filter_complex',mixFilter,'-map','[mix]','-c:a','pcm_f32le',file],signal);
    done();
  }finally{
    for(const busFile of renderedBuses)await fs.unlink(busFile).catch(()=>{});
  }
}
export async function withMixWindow<T>(seq:Sequence,start:number,seconds:number,read:(file:string,duration:number)=>Promise<T>,stem?:StemRole) {
  const total=sequenceSamples(seq),from=samples(start),length=Math.min(samples(seconds),total-from);
  if(length<1){
    log.warn('mix.window.rejected',{
      stem:stem ?? 'mix',
      startSeconds:roundSec(start),
      requestedSeconds:roundSec(seconds),
      sequenceDurationSeconds:roundSec(total/sampleRate),
      sampleRateHz:sampleRate,
    });
    throw Error('Choose a window inside the saved sequence.');
  }
  const dir=await fs.mkdtemp(path.join(tmpdir(),'anime-mix-')),file=path.join(dir,'mix.wav');
  try{
    await writeMixWindow(seq,from,length,file,dir,new Map(),stem);
    return await read(file,roundSec(total/sampleRate));
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
