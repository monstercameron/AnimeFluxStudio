import {mediaUrl} from './demoBase';
import {z} from 'zod';
import {adjustmentFields} from './outputControls';
import {audioCuesSchema,busesSchema,duckingSchema,samples,sampleRate,trimCue} from './sequenceAudio';
import {deliverySchema,encoderMode,masteringSchema,subtitleModeSchema} from './delivery';
import {pacingProfileSchema} from './pacingSchema';

export const formats={'16:9':[1280,720],'9:16':[720,1280],'1:1':[720,720],'4:3':[960,720]} as const;
export const effects={none:'Original',cel:'Cel shading',ink:'Ink outlines',impact:'Impact flash'} as const;
const ntscRates=[24000/1001,30000/1001,60000/1001] as const;
export const rates=[12,ntscRates[0],24,25,ntscRates[1],30,48,50,ntscRates[2],60] as const;
export const frameRateSchema=z.literal(rates);
export const frameRateInput=z.union([frameRateSchema,z.literal([23.976,29.97,59.94])]);
export function exactRate(fps:number){return ntscRates.find(n=>Math.abs(n-fps)<.0001) ?? fps;}
export const rateLabel=(fps:number)=>Number.isInteger(fps)?String(fps):String(Number(fps.toFixed(3)));
export const rateFraction=(fps:number)=>Number.isInteger(fps)?String(fps):Math.round(fps*1001)+'/1001';
export const outputResolutions=[480,720,1080,1440,2160] as const;
export const transitionNames={dissolve:'Cross dissolve',wipe:'Wipe right',fade:'Fade in from black',dip_to_white:'Dip to white'} as const;
export const transitionSchema=z.object({kind:z.enum(['dissolve','wipe','fade','dip_to_white']),seconds:z.number().positive().max(10)});
export const anchors=['top-left','top','top-right','center','bottom-left','bottom','bottom-right'] as const;
export const layerBlends=['normal','screen','add','multiply'] as const;
const layerBlend=z.enum(layerBlends).optional();
const layerBase=z.object({
  start:z.number().nonnegative().describe('Absolute sequence seconds, inclusive.'),
  end:z.number().positive().describe('Absolute sequence seconds, exclusive.'),
  anchor:z.enum(anchors).optional(),
  fadeIn:z.number().nonnegative().max(10).optional().describe('Optional fade-in duration in seconds.'),
  fadeOut:z.number().nonnegative().max(10).optional().describe('Optional fade-out duration in seconds.'),
  hidden:z.boolean().optional().describe('When true, layer is hidden from preview and export without deleting it.'),
});
export const textAnimations=['none','fade','blur_in','slide_up','tracking_expand','impact_slam'] as const;
export type TextAnimation=typeof textAnimations[number];
const textFields={
  text:z.string().trim().min(1).max(4000),
  color:z.string().regex(/^#[a-f\d]{6}$/i).optional().describe('Primary fill hex color (#rrggbb).'),
  size:z.number().min(.02).max(.18).optional().describe('Font size as a fraction of the canvas height.'),
  fontFamily:z.string().trim().min(1).max(120).optional().describe('Font family name (any installed Google Font in assets/fonts/ or system font, e.g. "Shippori Mincho", "Chakra Petch", "Cinzel").'),
  bold:z.boolean().optional().describe('Override bold weight (defaults true for titles, false for subtitles).'),
  italic:z.boolean().optional().describe('Enable italic slant.'),
  letterSpacing:z.number().min(-10).max(60).optional().describe('Letter tracking in pixels (ASS \\fsp).'),
  outlineColor:z.string().regex(/^#[a-f\d]{6}$/i).optional().describe('Stroke/outline hex color (#rrggbb, default #101010).'),
  outlineWidth:z.number().min(0).max(16).optional().describe('Stroke/outline thickness in pixels.'),
  shadowDepth:z.number().min(0).max(16).optional().describe('Drop shadow offset in pixels.'),
  boxColor:z.string().regex(/^#[a-f\d]{6}$/i).optional().describe('Optional backing box hex color (#rrggbb).'),
  boxOpacity:z.number().min(0).max(1).optional().describe('Optional translucent backing box opacity (0..1); enables lower-third / chyron plate when > 0.'),
  animation:z.enum(textAnimations).optional().describe('Optional entrance motion preset: none, fade, blur_in, slide_up, tracking_expand, or impact_slam.'),
};
const subtitleLayer=layerBase.extend({kind:z.literal('subtitle'),cueId:z.string().uuid().optional(),...textFields}).strict();
const titleLayer=layerBase.extend({kind:z.literal('title'),...textFields}).strict();
const imageLayer=layerBase.extend({kind:z.literal('image'),path:z.string().min(1),scale:z.number().min(.02).max(1).optional(),
  opacity:z.number().min(0).max(1).optional(),blend:layerBlend}).strict();
const videoLayer=layerBase.extend({
  kind:z.literal('video'),
  path:z.string().min(1),
  sourceStart:z.number().nonnegative().optional(),
  loop:z.boolean().optional(),
  scale:z.number().min(.02).max(1).optional(),
  opacity:z.number().min(0).max(1).optional(),
  blend:layerBlend,
}).strict();
const validRange=(l:{start:number;end:number})=>l.end>l.start;
export const layerContent=z.discriminatedUnion('kind',[subtitleLayer,titleLayer,imageLayer,videoLayer]).refine(validRange,'Layer end must follow its start.');
export type LayerContent=z.infer<typeof layerContent>;
export type CutLayer=LayerContent & {id:string};
const layerId={id:z.string().uuid()};
const savedLayer=z.discriminatedUnion('kind',[subtitleLayer.extend(layerId),titleLayer.extend(layerId),imageLayer.extend(layerId),videoLayer.extend(layerId)]).refine(validRange,'Layer end must follow its start.');
export const layerAnchor=(layer:LayerContent)=>layer.anchor ?? (layer.kind==='subtitle'?'bottom':layer.kind==='image'?'top-right':'center');
export function layerFrames(layer:LayerContent,fps:number) {
  const start=Math.round(layer.start*fps);
  return {start,end:Math.max(start+1,Math.round(layer.end*fps))};
}
export const reviewAreas=['dialogue','music','sfx','production','picture'] as const;
export const reviewAreaNames={dialogue:'Voice acting',music:'Soundtrack',sfx:'Sound effects',production:'Clip sound',picture:'Picture'};
export const noteSchema=z.object({
  area:z.enum(reviewAreas),text:z.string().trim().min(1).max(2000),status:z.enum(['open','resolved']),
  duration:z.number().positive().optional(),resolution:z.string().trim().max(1000).optional(),
}).strict();
export const markerSchema=z.object({
  id:z.string().uuid(),label:z.string().trim().min(1).max(80),
  seconds:z.number().nonnegative().describe('Absolute time from the start of the sequence.'),
  note:noteSchema.optional(),
});
export const clipTransformSchema=z.object({
  scale:z.number().min(1).max(3).default(1),
  panX:z.number().min(-1).max(1).default(0),
  panY:z.number().min(-1).max(1).default(0),
  endScale:z.number().min(1).max(3).optional(),
  endPanX:z.number().min(-1).max(1).optional(),
  endPanY:z.number().min(-1).max(1).optional(),
  rotateDeg:z.number().min(-45).max(45).optional(),
}).strict();
export type ClipTransform=z.infer<typeof clipTransformSchema>;
export const clipSchema=z.object({
  ...adjustmentFields,
  label:z.string().trim().min(1).max(160).optional(),placeholder:z.literal(true).optional(),
  id:z.string().uuid(),path:z.string().min(1),duration:z.number().positive(),
  sceneId:z.string().optional(),shotId:z.string().optional(),
  start:z.number().nonnegative(),end:z.number().positive(),
  effect:z.enum(['none','cel','ink','impact']),twos:z.boolean(),mute:z.boolean(),
  impactFrames:z.literal(1).optional(),
  transition:transitionSchema.optional(),
  transform:clipTransformSchema.optional(),
  speed:z.number().min(0.25).max(4).optional(),
  freezeStart:z.number().nonnegative().max(15).optional(),
  freezeEnd:z.number().nonnegative().max(15).optional(),
});
export const sequenceSchema=z.object({
  ...adjustmentFields,
  encoder:encoderMode.optional().describe('Auto tests hardware at the output size and falls back to software for the same codec.'),
  deliveryPreset:deliverySchema.optional().describe('Output codec and upload settings. All presets use the MP4 container.'),
  mastering:masteringSchema.nullable().optional().describe('Optional full-program delivery loudness target, true-peak ceiling and loudness range. Null disables mastering.'),
  resolution:z.literal(outputResolutions).optional().describe('Output short edge in pixels, default 720.'),
  channelMode:z.enum(['stereo','mono','surround_5_1']).optional().describe('Output channel layout: "stereo" (default 2.0), "mono" (1.0), or "surround_5_1" (theatrical 6-channel 5.1 surround).'),
  subtitleMode:subtitleModeSchema.optional().describe('How subtitle layers export: "burn" (baked into video, default), "soft" (native toggleable MP4 mov_text track), or "both".'),
  subtitleLanguage:z.string().trim().min(2).max(3).optional().describe('ISO 639-2/B 3-letter language code for native MP4 subtitle track (default "eng").'),
  embedChapters:z.boolean().optional().describe('Embed timeline markers as native MP4 chapter markers via FFMETADATA1 (default true when markers exist).'),
  emitSidecarSrt:z.boolean().optional().describe('Write a matching sidecar .srt subtitle file alongside the exported MP4 (default false).'),
  pacingProfile:pacingProfileSchema.nullable().optional().describe('Optional persistent pacing profile & ruleset tracked live in the editor and surfaced to MCP editors.'),
  name:z.string().trim().max(120),ratio:z.enum(['16:9','9:16','1:1','4:3']),
  fps:frameRateSchema,fit:z.enum(['fit','fill']),clips:z.array(clipSchema),
  markers:z.array(markerSchema).refine(items=>new Set(items.map(m=>m.id)).size===items.length,'Duplicate marker ID').default([]),
  layers:z.array(savedLayer).refine(items=>new Set(items.map(l=>l.id)).size===items.length,'Duplicate layer ID').default([]),
  audioCues:audioCuesSchema.default([]),
  buses:busesSchema.default({}),
  ducking:duckingSchema.optional().describe('Lower the soundtrack under unmuted dialogue cue placements. Times are seconds.'),
});
export type Sequence=z.infer<typeof sequenceSchema>;
export function splitSound(seq:Sequence,cueId:string,seconds:number){
  const index=seq.audioCues.findIndex(c=>c.id===cueId);
  if(index<0)throw Error('Choose a sound cue to split.');
  const cue=seq.audioCues[index],offset=(samples(seconds)-samples(cue.at))/sampleRate;
  const left=trimCue(cue,0,offset),right={...trimCue(cue,offset,cue.length),id:crypto.randomUUID()};
  const cues=[...seq.audioCues];cues.splice(index,1,left,right);
  const layers=seq.layers.flatMap(layer=>{
    if(layer.kind!=='subtitle' || layer.cueId!==cueId)return [layer];
    return [layer,{...layer,id:crypto.randomUUID(),cueId:right.id}];
  });
  return {sequence:syncDialogueCaptions({...seq,audioCues:cues,layers}),right};
}
export function syncDialogueCaptions(seq:Sequence):Sequence {
  if(!seq.layers.some(l=>l.kind==='subtitle' && l.cueId))return seq;
  const cues=new Map(seq.audioCues.filter(c=>c.role==='dialogue').map(c=>[c.id,c]));
  const layers:CutLayer[]=[];
  for(const l of seq.layers){
    if(l.kind!=='subtitle' || !l.cueId){layers.push(l);continue;}
    const cue=cues.get(l.cueId);
    if(cue){
      const end=cue.at+cue.length,text=cue.text?.trim() || cue.label;
      layers.push(l.start===cue.at && l.end===end && l.text===text?l:{...l,start:cue.at,end,text});
    }
  }
  return layers.length===seq.layers.length && layers.every((l,i)=>l===seq.layers[i])?seq:{...seq,layers};
}
export function captionDialogue(seq:Sequence,ids?:Set<string>) {
  const existing=new Set(seq.layers.flatMap(l=>l.kind==='subtitle' && l.cueId?[l.cueId]:[]));
  const added=seq.audioCues.filter(c=>c.role==='dialogue' && !existing.has(c.id) && (!ids || ids.has(c.id)))
    .map(c=>({kind:'subtitle' as const,id:crypto.randomUUID(),cueId:c.id,text:c.text?.trim() || c.label,start:c.at,end:c.at+c.length}));
  return syncDialogueCaptions({...seq,layers:[...seq.layers,...added]});
}
export function outputDimensions(seq:Pick<Sequence,'ratio'|'resolution'>,preview=false) {
  const scale=(seq.resolution ?? 720)/720*(preview ? 0.5 : 1);
  return formats[seq.ratio].map(n=>2*Math.round(n*scale/2));
}
export type CutClip=z.infer<typeof clipSchema>;
export type CutMarker=z.infer<typeof markerSchema>;
export const blankSequence=():Sequence=>({name:'Untitled sequence',ratio:'16:9',fps:24,fit:'fit',clips:[],markers:[],layers:[],audioCues:[],buses:{}});
export const clipFrames=(clip:CutClip,fps:number)=>Math.max(1,Math.round(((clip.end-clip.start)/(clip.speed ?? 1)+(clip.freezeStart ?? 0)+(clip.freezeEnd ?? 0))*fps));
export const markerFrame=(marker:CutMarker,fps:number)=>Math.round(marker.seconds*fps);
export const markerEndFrame=(marker:CutMarker,fps:number)=>markerFrame(marker,fps)+Math.max(1,Math.round((marker.note?.duration ?? 0)*fps));
export function clipAtFrame(seq:Sequence,frame:number) {
  let first=0;
  for(const [index,clip] of seq.clips.entries()) {
    const count=clipFrames(clip,seq.fps);
    if(frame>=first && frame<first+count)return {index,clip,offset:frame-first};
    first+=count;
  }
}
// A split preserves the existing look, including any remaining frames of a flash.
export function splitClip(clip:CutClip,offset:number,fps:number) {
  if(!Number.isInteger(offset) || offset<=0 || offset>=clipFrames(clip,fps))throw Error('Split frame must be inside the clip.');
  const speed=clip.speed ?? 1,freezeStart=clip.freezeStart ?? 0,playDur=(clip.end-clip.start)/speed;
  const splitSec=offset/fps;
  if(freezeStart>0 && splitSec<=freezeStart || (clip.freezeEnd ?? 0)>0 && splitSec>=freezeStart+playDur) {
    throw Error('Split frame must be inside the playing portion of the clip.');
  }
  const at=clip.start+(splitSec-freezeStart)*speed;
  const left:CutClip={...clip,end:at};delete left.freezeEnd;
  const right:CutClip={...clip,id:crypto.randomUUID(),start:at};
  delete right.transition;delete right.freezeStart;
  if(clip.effect==='impact') {
    if(offset<(clip.impactFrames ?? 2))right.impactFrames=1;
    else {right.effect='none';delete right.impactFrames;}
  }
  return [left,right] as const;
}
export function editAtMarker(seq:Sequence,marker:CutMarker,effect?:CutClip['effect']):Sequence {
  const target=clipAtFrame(seq,markerFrame(marker,seq.fps));
  if(!target)throw Error('This marker is outside the cut.');
  const {index,clip,offset}=target;
  if(!offset && effect===undefined)return seq;
  const parts:CutClip[]=offset?[...splitClip(clip,offset,seq.fps)]:[{...clip}];
  if(effect!==undefined) {
    const right=parts[parts.length-1];
    right.effect=effect;delete right.impactFrames;
  }
  const clips=[...seq.clips];clips.splice(index,1,...parts);
  return {...seq,clips};
}
export const clipName=(path:string)=>(path.split('/').pop() || path).replace(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}-/i,'');
export const clipUrl=(path:string)=>mediaUrl('/gallery-file/'+path.split('/').map(encodeURIComponent).join('/'));
export function timecode(seconds:number,fps:number) {
  let frames=Math.round(Math.max(0,seconds)*fps);
  const nominal=Math.round(fps),drop=fps===ntscRates[1]?2:fps===ntscRates[2]?4:0;
  if(drop){
    const minute=60*nominal-drop,tenMinutes=600*nominal-9*drop;
    frames+=9*drop*Math.floor(frames/tenMinutes)+drop*Math.max(0,Math.floor((frames%tenMinutes-drop)/minute));
  }
  const pad=(n:number)=>String(n).padStart(2,'0');
  return pad(Math.floor(frames/nominal/60))+':'+pad(Math.floor(frames/nominal)%60)+(drop?';':':')+pad(frames%nominal);
}
export async function importVideo(file:File):Promise<{path:string;duration:number}> {
  const response=await fetch('/edit-import?name='+encodeURIComponent(file.name),{method:'POST',body:file});
  if (!response.ok) throw Error(await response.text() || 'Video import failed.');
  return response.json();
}
