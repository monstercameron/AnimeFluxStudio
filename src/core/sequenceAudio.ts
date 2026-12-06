import {z} from 'zod';
import {adjustmentFields,stereoGains,type Adjustments} from './outputControls';

export const cueRoles=['dialogue','music','sfx'] as const;
export const busRoles=['production',...cueRoles] as const;
export type AudioRole=typeof cueRoles[number];
export type BusRole=typeof busRoles[number];
export const busNames:Record<BusRole,string>={production:'Clip sound',dialogue:'Voice acting',music:'Soundtrack',sfx:'Sound effects'};
export const stemRoles=[...busRoles,'music_effects'] as const;
export type StemRole=typeof stemRoles[number];
export const stemNames:Record<StemRole|'mix',string>={...busNames,mix:'Full mix',music_effects:'Music & effects'};
const mixFields={gainDb:adjustmentFields.gainDb,balance:adjustmentFields.balance,mute:z.boolean().optional()};
export const busSchema=z.object({...mixFields,solo:z.boolean().optional()}).strict();
export const busesSchema=z.object({
  production:busSchema.optional(),dialogue:busSchema.optional(),music:busSchema.optional(),sfx:busSchema.optional(),
}).strict();
export type AudioBuses=z.infer<typeof busesSchema>;
const gainPoint=z.object({at:z.number().nonnegative(),gainDb:z.number().min(-60).max(12)}).strict();
export type GainPoint=z.infer<typeof gainPoint>;
export const fadeCurve=z.enum(['linear','equal_power']);
export const cueSchema=z.object({
  id:z.string().uuid(),role:z.enum(cueRoles),label:z.string().trim().min(1).max(160),
  path:z.string().min(1),sourceDuration:z.number().positive(),
  at:z.number().nonnegative().describe('Start on the episode timeline, in seconds.'),
  sourceIn:z.number().nonnegative(),sourceOut:z.number().positive(),
  length:z.number().positive().describe('Audible duration on the timeline, in seconds.'),
  loop:z.boolean(),fadeIn:z.number().nonnegative(),fadeOut:z.number().nonnegative(),
  fadeInCurve:fadeCurve.optional(),fadeOutCurve:fadeCurve.optional(),
  loopOffset:z.number().nonnegative().optional().describe('Offset into the first loop cycle in seconds.'),
  fadeWindow:z.object({head:z.number().nonnegative(),tail:z.number().nonnegative(),originalLength:z.number().positive().optional()}).strict().optional()
    .describe('Seconds removed from each end of the original fade envelope by a trim.'),
  characterId:z.string().min(1).optional(),scriptLineId:z.string().min(1).optional(),shotTrackId:z.string().min(1).optional(),
  detachedFrom:z.string().uuid().optional().describe('Original picture clip ID for detached embedded sound.'),
  text:z.string().max(4000).optional(),...mixFields,
  gainPoints:z.array(gainPoint).max(256).optional().describe('Cue-relative seconds and gain offsets in dB. Interpolates linearly in dB and holds the first and last values.'),
}).strict();
export type AudioCue=z.infer<typeof cueSchema>;
export const duckingSchema=z.object({
  enabled:z.boolean(),reductionDb:z.number().min(0).max(36).default(9),
  attack:z.number().min(0).max(5).default(.18),release:z.number().min(0).max(10).default(.65),
}).strict();
export type Ducking=z.infer<typeof duckingSchema>;
export const defaultDucking:Ducking={enabled:false,reductionDb:9,attack:.18,release:.65};
export type DuckRegion={start:number;end:number};
export function dialogueRegions(cues:AudioCue[],buses:AudioBuses,settings?:Ducking):DuckRegion[] {
  if(!settings?.enabled || !settings.reductionDb || !busAudible(buses,'dialogue'))return [];
  const regions:DuckRegion[]=[];
  for(const cue of cues.filter(c=>c.role==='dialogue' && !c.mute).sort((a,b)=>a.at-b.at)){
    const prev=regions.at(-1);
    if(prev && cue.at-prev.end<=settings.attack+settings.release)prev.end=Math.max(prev.end,cue.at+cue.length);
    else regions.push({start:cue.at,end:cue.at+cue.length});
  }
  return regions;
}
export function duckGain(time:number,regions:DuckRegion[],settings?:Ducking){
  if(!settings || !regions.length)return 1;
  const r=regions.find(r=>time>=r.start-settings.attack && time<r.end+settings.release);
  if(!r)return 1;
  const depth=1-10**(-settings.reductionDb/20);
  if(time<r.start)return 1-depth*(1-(r.start-time)/settings.attack);
  if(time>=r.end)return 1-depth*(1-(time-r.end)/settings.release);
  return 1-depth;
}
export function newCue(path:string,sourceDuration:number,role:AudioRole,at:number,label:string,patch:Partial<AudioCue>={}):AudioCue {
  const sourceIn=patch.sourceIn ?? 0,sourceOut=patch.sourceOut ?? sourceDuration;
  const cue=cueSchema.parse({id:crypto.randomUUID(),role,at,label,sourceIn,sourceOut,length:sourceOut-sourceIn,
    loop:false,fadeIn:0,fadeOut:0,...patch,path,sourceDuration});
  const problem=cueProblem(cue);if(problem)throw Error(problem);
  return cue;
}
export const sampleRate=48000;
export const samples=(seconds:number)=>Math.round(seconds*sampleRate);
export function cueProblem(c:AudioCue):string|undefined {
  const span=samples(c.sourceOut)-samples(c.sourceIn),length=samples(c.length);
  if(span<1 || length<1 || samples(c.sourceOut)>samples(c.sourceDuration))return 'The source range must contain audio and end within the media file.';
  if(!c.loop && length>span)return 'A cue longer than its source range must loop.';
  if(c.loopOffset && (!c.loop || samples(c.loopOffset)>=span))return 'Loop offset must be inside a looping source range.';
  const envelopeLength=Math.max(samples(c.fadeWindow?.originalLength ?? 0),length+samples(c.fadeWindow?.head ?? 0)+samples(c.fadeWindow?.tail ?? 0));
  if(samples(c.fadeIn)>envelopeLength || samples(c.fadeOut)>envelopeLength)return 'Each fade must fit within the cue envelope.';
  let previous=-1;
  for(const point of c.gainPoints ?? []){
    const sample=samples(point.at);
    if(sample<=previous || sample>length)return 'Volume keyframes must be in increasing order within the cue.';
    previous=sample;
  }
}
export const audioCuesSchema=z.array(cueSchema).superRefine((cues,ctx)=>{
  const ids=new Set<string>();
  for(const [i,c] of cues.entries()){
    const issue=cueProblem(c) ?? (ids.has(c.id)?'Duplicate audio cue ID.':undefined);
    if(issue)ctx.addIssue({code:'custom',path:[i],message:issue});
    ids.add(c.id);
  }
});
export function busAudible(buses:AudioBuses,role:BusRole) {
  return !buses[role]?.mute && (!busRoles.some(r=>buses[r]?.solo) || !!buses[role]?.solo);
}
export function mixGains(master:Adjustments,buses:AudioBuses,role:BusRole,source:Adjustments & {mute?:boolean}) {
  if(source.mute || !busAudible(buses,role))return [0,0] as const;
  const [l,r]=stereoGains(source,buses[role] ?? {}),[ml,mr]=stereoGains({},master);
  return [l*ml,r*mr] as const;
}
export function cueEnvelope(c:AudioCue,elapsed:number) {
  if(elapsed<0 || elapsed>=c.length)return 0;
  const attack=elapsed+(c.fadeWindow?.head ?? 0),release=c.length-elapsed+(c.fadeWindow?.tail ?? 0);
  const rise=c.fadeIn?Math.min(1,attack/c.fadeIn):1,fall=c.fadeOut?Math.min(1,release/c.fadeOut):1;
  return (c.fadeInCurve==='equal_power'?Math.sin(Math.PI*.5*rise):rise)*
    (c.fadeOutCurve==='equal_power'?Math.sin(Math.PI*.5*fall):fall)*10**(automationDb(c.gainPoints,elapsed)/20);
}
export function crossfadeOverlap(outgoing:AudioCue,incoming:AudioCue){
  const first=samples(outgoing.at),second=samples(incoming.at),end=first+samples(outgoing.length);
  return outgoing.id===incoming.id || second<first || second+samples(incoming.length)<end?0:Math.max(0,end-second)/sampleRate;
}
export function crossfadeCues(outgoing:AudioCue,incoming:AudioCue,curve:z.infer<typeof fadeCurve>='equal_power'){
  const seconds=crossfadeOverlap(outgoing,incoming);
  if(!seconds)throw Error('Overlap the end of the outgoing cue with the start of the incoming cue.');
  // A trimmed cue may retain only part of a longer fade on its opposite edge.
  const reset=(cue:AudioCue,edge:'head'|'tail')=>{
    const w=cue.fadeWindow;if(!w || !w[edge])return w;
    return {...w,originalLength:Math.max(w.originalLength ?? 0,cue.length+w.head+w.tail),[edge]:0};
  };
  return {outgoing:{...outgoing,fadeOut:seconds,fadeOutCurve:curve,fadeWindow:reset(outgoing,'tail')},
    incoming:{...incoming,fadeIn:seconds,fadeInCurve:curve,fadeWindow:reset(incoming,'head')},seconds};
}
export function cueSourceAt(c:AudioCue,elapsed:number){
  const span=samples(c.sourceOut)-samples(c.sourceIn),offset=samples(elapsed)+samples(c.loopOffset ?? 0);
  return (samples(c.sourceIn)+(c.loop?offset%span:offset))/sampleRate;
}
export function trimCue(c:AudioCue,from:number,to:number):AudioCue{
  const a=samples(from),b=samples(to),length=samples(c.length);
  if(!Number.isFinite(a) || !Number.isFinite(b) || a<0 || b<=a || b>length)throw Error('Keep a nonempty time range inside the sound cue.');
  if(a===0 && b===length)return {...c};
  const head=samples(c.fadeWindow?.head ?? 0)+a,tail=samples(c.fadeWindow?.tail ?? 0)+length-b;
  const next={...c,at:(samples(c.at)+a)/sampleRate,length:(b-a)/sampleRate};
  if(c.loop)next.loopOffset=((samples(c.loopOffset ?? 0)+a)%(samples(c.sourceOut)-samples(c.sourceIn)))/sampleRate;
  else {next.sourceIn=(samples(c.sourceIn)+a)/sampleRate;next.sourceOut=(samples(c.sourceIn)+b)/sampleRate;}
  next.fadeWindow=c.fadeIn || c.fadeOut?{...c.fadeWindow,head:head/sampleRate,tail:tail/sampleRate}:undefined;
  next.gainPoints=windowGainPoints(c.gainPoints,a/sampleRate,b/sampleRate);
  return next;
}
export function automationDb(points:GainPoint[]|undefined,time:number){
  if(!points?.length)return 0;
  let previous=points[0];
  for(const next of points){
    if(time<=next.at){
      if(previous===next)return next.gainDb;
      return previous.gainDb+(next.gainDb-previous.gainDb)*(time-previous.at)/(next.at-previous.at);
    }
    previous=next;
  }
  return previous.gainDb;
}
export function windowGainPoints(points:GainPoint[]|undefined,from:number,to:number):GainPoint[]|undefined{
  if(!points?.length)return;
  // Endpoints beyond the original curve already hold the nearest value.
  const kept=points.filter(p=>p.at>=from && p.at<=to).map(p=>({...p,at:p.at-from}));
  if(!kept.length || (points[0].at<from && kept[0].at>0))kept.unshift({at:0,gainDb:automationDb(points,from)});
  if(points.at(-1)!.at>to && kept.at(-1)!.at<to-from)kept.push({at:to-from,gainDb:automationDb(points,to)});
  return kept;
}
