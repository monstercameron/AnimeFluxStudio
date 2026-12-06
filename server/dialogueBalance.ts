import fs from 'node:fs/promises';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {samples,sampleRate,busAudible} from '../src/core/sequenceAudio';
import {loadCut} from './sequence';
import {getSequenceJob} from './sequenceJobs';
import {sourcePath,audioInput} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';

const binSamples=960;
const statuses=['below_target','above_target','silent_voice','background_silent','muted'] as const;
type Status=typeof statuses[number];
export const balanceInput=z.object({
  dialogueJobId:z.string().uuid(),backgroundJobId:z.string().uuid(),
  minimumMarginDb:z.number().min(-30).max(40).default(6),voiceGateDbfs:z.number().min(-100).max(-10).default(-50),
  status:z.enum(['all',...statuses]).default('all'),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(25),
});
type Options=z.infer<typeof balanceInput>;
const cache=new Map<string,Promise<Float64Array>>();
async function measureBins(file:string,length:number){
  const bins=new Float64Array(Math.ceil(length/binSamples));
  const filter='asetnsamples=n=960:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,'+
    'ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-';
  // Keep FFmpeg output bounded even when reviewing a feature-length recording.
  const chunk=600*sampleRate;
  for(let start=0;start<length;start+=chunk){
    const count=Math.min(chunk,length-start);
    const output=await runFfmpeg(['-v','error','-nostdin',...audioInput,'-ss',String(start/sampleRate),'-t',String(count/sampleRate),
      '-i',file,'-map','0:a:0','-af',filter,'-f','null','-']);
    let i=0;
    for(const row of output.matchAll(/^lavfi\.astats\.Overall\.RMS_level=([^\s]+)\s*$/gm)){
      const db=row[1]==='-inf'?-Infinity:Number(row[1]);
      if(Number.isNaN(db) || db===Infinity)throw Error('Invalid sample energy in the exported stem.');
      bins[start/binSamples+i++]=10**(db/10);
    }
    if(i!==Math.ceil(count/binSamples))throw Error('The stem sample count does not match its exported frame range.');
  }
  return bins;
}
async function energies(relative:string,length:number){
  const file=await sourcePath(relative,'audio'),stat=await fs.stat(file),key=JSON.stringify([file,length,stat.size,stat.mtimeMs]);
  const ready=cache.get(key);
  if(ready){cache.delete(key);cache.set(key,ready);return ready;}
  const pending=measureBins(file,length);
  cache.set(key,pending);
  if(cache.size>4)cache.delete(cache.keys().next().value!);
  try{return await pending;}catch(error){if(cache.get(key)===pending)cache.delete(key);throw error;}
}
const dbValue=(power:number)=>power>0?Math.round(100*Math.log10(power))/10:null;
export async function dialogueBalance(db:DatabaseSync,options:Options){
  const voice=getSequenceJob(db,options.dialogueJobId),bed=getSequenceJob(db,options.backgroundJobId);
  if(voice.settings.stem!=='dialogue' || bed.settings.stem!=='music_effects' || voice.status!=='complete' || bed.status!=='complete' || !voice.path || !bed.path){
    throw Error('Choose completed dialogue and music_effects WAV exports.');
  }
  const fps=voice.sourceFps,startFrame=voice.settings.range?.startFrame ?? 0;
  if(!fps || fps!==bed.sourceFps || voice.cutId!==bed.cutId || voice.revision===null || voice.revision!==bed.revision ||
    voice.totalFrames!==bed.totalFrames || startFrame!==(bed.settings.range?.startFrame ?? 0)){
    throw Error('Both stems must come from the same saved cut, revision and frame range.');
  }
  const {revision,sequence}=loadCut(db,voice.cutId ?? undefined);
  if(revision!==voice.revision)throw Error('The cut changed after these stems were rendered. Export its current dialogue and music_effects stems.');
  const first=samples(startFrame/fps),length=samples((startFrame+voice.totalFrames)/fps)-first;
  const [dialogue,background]=await Promise.all([energies(voice.path,length),energies(bed.path,length)]);
  const gate=10**(options.voiceGateDbfs/10),target=10**(options.minimumMarginDb/10);
  const cues=sequence.audioCues.filter(c=>c.role==='dialogue' && samples(c.at)<first+length && samples(c.at)+samples(c.length)>first).sort((a,b)=>a.at-b.at);
  const counts:Record<Status,number>={below_target:0,above_target:0,silent_voice:0,background_silent:0,muted:0};
  const voiceBusOn=busAudible(sequence.buses,'dialogue');
  const lines=cues.map(c=>{
    const start=Math.max(0,samples(c.at)-first),end=Math.min(length,samples(c.at)+samples(c.length)-first);
    let active=0,below=0,voiceEnergy=0,bedEnergy=0;
    for(let i=Math.floor(start/binSamples);i*binSamples<end;i++){
      if(dialogue[i]<gate)continue;
      const n=Math.min(end,(i+1)*binSamples)-Math.max(start,i*binSamples);
      voiceEnergy+=dialogue[i]*n;bedEnergy+=background[i]*n;active+=n;
      if(dialogue[i]<background[i]*target)below+=n;
    }
    const margin=bedEnergy>0?dbValue(voiceEnergy/bedEnergy):null;
    const muted=!!c.mute || !voiceBusOn;
    const status:Status=muted?'muted':!active?'silent_voice':margin===null?'background_silent':margin<options.minimumMarginDb?'below_target':'above_target';
    counts[status]++;
    const overlappingVoices=cues.filter(other=>other.id!==c.id && !other.mute && samples(other.at)<first+end &&
      samples(other.at)+samples(other.length)>first+start).map(other=>other.id);
    return {cueId:c.id,label:c.label,text:c.text,characterId:c.characterId,status,muted,
      startFrame:Math.max(startFrame,Math.floor((first+start)*fps/sampleRate)),endFrame:Math.min(startFrame+voice.totalFrames,Math.ceil((first+end)*fps/sampleRate)),
      voiceRmsDbfs:active?dbValue(voiceEnergy/active):null,backgroundRmsDbfs:active?dbValue(bedEnergy/active):null,marginDb:margin,
      voiceActiveSeconds:active/sampleRate,belowMarginSeconds:below/sampleRate,overlappingVoices};
  }).filter(l=>options.status==='all' || l.status===options.status);
  return {cutId:voice.cutId,revision,fps,startFrame,endFrame:startFrame+voice.totalFrames,binMs:20,minimumMarginDb:options.minimumMarginDb,
    voiceGateDbfs:options.voiceGateDbfs,counts,total:lines.length,lines:lines.slice(options.offset,options.offset+options.limit),
    nextOffset:options.offset+options.limit<lines.length?options.offset+options.limit:null};
}
