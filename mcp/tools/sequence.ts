import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {anchors,clipAtFrame,clipFrames,clipName,clipSchema,clipTransformSchema,editAtMarker,layerBlends,layerContent,markerFrame,markerSchema,outputDimensions,sequenceSchema,splitClip,transitionSchema,type CutClip,type CutLayer,type Sequence} from '../../src/core/sequence';
import {analyzeAudio,audioWindow} from '../../server/audioAnalysis';
import {loadCut,saveCut,inspectClip,inspectAudio,renderSequence,sourcePath,storeMedia,storeVideo,withMixWindow} from '../../server/sequence';
import {currentSeriesId,runInSeries} from '../../server/series';
import type {McpToolModule} from '../registry';
import {adjustmentFields} from '../../src/core/outputControls';
import {audioFxSchema,busRoles,busSchema,cueSchema,cueProblem,newCue,trimCue,fadeCurve,crossfadeCues,reverbPresets,stemRoles,type AudioCue} from '../../src/core/sequenceAudio';
import type {AnimeFluxDB} from '../../server/db';
import {startSequenceJob,getSequenceJob,listSequenceJobs,cancelSequenceJob,exportSettings} from '../../server/sequenceJobs';
import {loudnessTarget,loudnessWindow,measureDelivery,measureEpisodeWindow} from '../../server/episodeLoudness';
import {balanceInput,dialogueBalance} from '../../server/dialogueBalance';
import {reviewProxy} from '../../server/reviewProxy';
import {galleryAudioRecipe} from '../../server/audioRecipe';
import {reuseAudioSettings} from '../../server/reuseAudio';
import {dialogueReport,reportFilters} from '../../server/dialogueReport';
import {rippleDelete} from '../../src/core/rippleEdit';
import {listEpisodeCuts,createEpisodeCut,checkpointCut,listCheckpoints,restoreCheckpoint} from '../../server/sequence';
import {captionDialogue,syncDialogueCaptions,layerFrames,frameRateInput,exactRate,splitSound} from '../../src/core/sequence';
import {preflightEpisode} from '../../server/episodePreflight';
import {resolveLutPath,reviewFrames} from '../../server/episodeRender';
import {inspectEncoder} from '../../server/episodeEncoder';
import {deliverySchema,deliveryNames,deliveryCodec,youtubeVideoKbps,encoderMode,masteringSchema} from '../../src/core/delivery';
import {prepareEpisode,assembleEpisode,assemblyOptions} from '../../server/episodeAssembly';
import {cueFromTake,availableTakes,swapDialogueTake,recordingInput,importVoiceRecording,takesForLine,selectRecordingInput,chooseLineRecording} from '../../server/episodeTakes';
import {exportEpisodePackage,importEpisodePackage,episodeDocuments} from '../../server/episodePackage';
import {detachClipSound} from '../../server/detachSound';
import {variationInput,createSoundVariation} from '../../server/soundVariation';
import {importCaptions} from '../../src/core/captions';
import {itemKinds,matchingItems,timelineIndex} from '../../src/core/timelineIndex';
import {noteSchema,reviewAreas} from '../../src/core/sequence';
import {analyzeSequencePacing} from '../../src/core/pacing';
import {auditSequenceWithCachedTranscripts,getTranscriptsForPaths} from '../../server/transcript';
import {makeReviewNote,reviseReviewNote,reviewNotes} from '../../src/core/reviewNotes';
import {createPlaceholder,placeholderInput,replacePicture} from '../../server/picturePlaceholder';
import {episodeReviewPath} from '../../src/core/reviewLink';

const rev=z.number().int().nonnegative().describe('Saved revision returned by get_video_sequence or edit_video_sequence.');
const cutId=z.string().uuid().optional().describe('Named episode cut. Omit to use the original series timeline.');
const id=z.string().min(1).describe('Stable clip ID or an alias assigned earlier in this batch.');
const alias=z.string().regex(/^[a-z][a-z0-9_]*$/i).optional().describe('Optional temporary name for later operations in this batch.');
const before=id.optional().describe('Insert before this clip. Omit to place at the end.');
const frame=z.number().int().nonnegative().describe('Zero-based frame on the sequence timeline at its current fps.');
const markerRef=z.string().min(1).describe('Marker ID or add_marker.as alias from this batch.');
const fields=clipSchema.pick({start:true,end:true,effect:true,twos:true,mute:true,transform:true,speed:true,freezeStart:true,freezeEnd:true}).partial().extend(adjustmentFields);
const cutOutput={
  ...sequenceSchema.shape,seriesId:z.string(),revision:z.number().int(),
  clips:z.array(clipSchema.extend({timelineStartFrame:z.number().int(),timelineEndFrame:z.number().int()})),
  markers:z.array(markerSchema.extend({frame,inRange:z.boolean()})),
  totalFrames:z.number().int(),durationSeconds:z.number(),
};
const mediaOutput={path:z.string(),duration:z.number(),audio:z.boolean(),channels:z.number().int(),
  range:z.string().optional(),space:z.string().optional(),transfer:z.string().optional(),primaries:z.string().optional()};
const masterReading=z.object({integratedLufs:z.number().nullable(),truePeakDbtp:z.number().nullable(),loudnessRangeLu:z.number().nullable()});
const interval=z.object({startSeconds:z.number(),endSeconds:z.number()});
const meters={peakDbfs:z.number().nullable(),rmsDbfs:z.number().nullable()};
const audioOutput={path:z.string(),hasAudio:z.boolean(),sampleRateHz:z.number().int(),maxFreqHz:z.number(),imageWidth:z.number().int().nullable(),durationSeconds:z.number(),...interval.shape,nextStartSeconds:z.number().nullable(),
  ...meters,channelCount:z.number().int(),channelLevels:z.array(z.object(meters)),levels:z.array(interval.extend({...meters,channels:z.array(z.object(meters)),frame:z.number().int().optional()})),speechIntervals:z.array(interval),
  attacks:z.array(z.object({seconds:z.number(),frame:z.number().int().optional(),peakDbfs:z.number(),riseDb:z.number()})).describe('Abrupt increases in sound energy. Candidate cut or effect markers; speech, music and effects can all produce attacks.'),
  speechDetector:z.string(),axes:z.string()};
function audioResult(reading:Awaited<ReturnType<typeof analyzeAudio>>,extra:Record<string,unknown>={}) {
  const {image,...data}=reading;
  const maxKhz=Number((reading.maxFreqHz/1000).toFixed(2));
  const out=result({...data,...extra,speechDetector:'WebRTC VAD, aggressive, 30 ms frames',axes:`Time left to right; spectrum 0 Hz at bottom to ${maxKhz} kHz at top (${reading.sampleRateHz} Hz).`});
  if(image)out.content.push({type:'image',mimeType:'image/png',data:image});
  return out;
}
const op=z.discriminatedUnion('op',[
  z.object({op:z.literal('crossfade_audio'),outgoing:id,incoming:id,curve:fadeCurve.default('equal_power')}).strict()
    .describe('Crossfade the overlapping end and start of two sound cues. Retains both timeline positions, gains and opposite fades.'),
  z.object({op:z.literal('detach_clip_audio'),clip:id,role:cueSchema.shape.role,as:alias,label:cueSchema.shape.label.optional()}).strict()
    .describe('Move embedded audio to an editable dialogue, music or effects cue at its exact timeline position. Retains clip gain, stereo balance and mute. The new cue uses the destination bus.'),
  z.object({op:z.literal('caption_dialogue'),cues:z.array(z.string()).optional().describe('Cue IDs or aliases. Omit to caption every dialogue cue. Existing linked captions are reused.')}).strict(),
  z.object({op:z.literal('replace_voice_take'),cue:z.string(),trackId:z.string().describe('New dialogue track from this series.'),
    fitSlot:z.boolean().optional().describe('Keep the exact existing slot length using pitch-preserving time stretch, between 0.5× and 2×. Omit for the recorded length.')}).strict(),
  z.object({op:z.literal('add_audio'),...cueSchema.omit({id:true,sourceDuration:true}).partial().shape,
    path:cueSchema.shape.path,role:cueSchema.shape.role,fx:audioFxSchema.optional(),panPoints:cueSchema.shape.panPoints,as:alias,atMarker:markerRef.optional()}).strict()
    .describe(`Place a dialogue, music or sfx cue on the timeline. Supports optional per-cue DSP fx (gate, EQ, de-esser, compressor, reverb presets: ${reverbPresets.join(', ')}), gainPoints volume automation, and panPoints stereo pan keyframes (-1 left to +1 right).`),
  z.object({op:z.literal('update_audio'),cue:z.string(),...cueSchema.omit({id:true,sourceDuration:true}).partial().shape,
    fx:audioFxSchema.optional(),panPoints:cueSchema.shape.panPoints,atMarker:markerRef.optional()}).strict()
    .describe(`Update an audio cue's timing, trims, fades, mix, per-cue DSP fx (gate, EQ, de-esser, compressor, reverb presets: ${reverbPresets.join(', ')}), gainPoints volume keyframes, or panPoints stereo pan keyframes (-1 left to +1 right).`),
  z.object({op:z.literal('remove_audio'),cue:z.string()}).strict(),
  z.object({op:z.literal('split_audio'),cue:z.string(),at:z.number().nonnegative().optional().describe('Absolute timeline seconds. Use at or atMarker.'),
    atMarker:markerRef.optional(),rightAs:alias}).strict(),
  z.object({op:z.literal('trim_audio'),cue:z.string(),from:z.number().nonnegative(),to:z.number().positive()}).strict()
    .describe('Keep the cue-relative [from,to) seconds at their existing timeline position, preserving fades, volume and stereo pan automation, DSP fx and loop phase.'),
  z.object({op:z.literal('set_bus'),role:z.enum(busRoles),...busSchema.shape,fx:audioFxSchema.optional()}).strict()
    .describe(`Configure an audio bus (production, dialogue, music, sfx): gainDb, balance, mute, solo, and bus-wide DSP fx (gate, EQ, de-esser, compressor, reverb presets: ${reverbPresets.join(', ')}).`),
  z.object({op:z.literal('add_shot_audio'),trackId:z.string(),at:z.number().nonnegative().optional(),
    atMarker:markerRef.optional(),as:alias}).strict(),
  z.object({op:z.literal('add'),path:z.string(),as:alias,before, ...fields.shape}).strict(),
  z.object({op:z.literal('add_placeholder'),frames:placeholderInput.shape.frames,label:placeholderInput.shape.label,as:alias,before}).strict()
    .describe('Insert a timed black picture placeholder so voices, music, Foley and titles can be edited before animation arrives.'),
  z.object({op:z.literal('replace_clip_source'),clip:id,path:z.string(),sourceIn:z.number().nonnegative().optional()}).strict()
    .describe('Replace the picture in this slot while preserving its frame count, ID, transitions, grade and the rest of the timeline.'),
  z.object({op:z.literal('update'),clip:id,...fields.shape}).strict(),
  z.object({op:z.literal('move'),clip:id,before}).strict(),
  z.object({op:z.literal('split'),clip:id,frame:z.number().int().positive().describe('Frame offset from this clip’s in point at the current sequence fps.'),rightAs:alias}).strict(),
  z.object({op:z.literal('remove'),clip:id}).strict(),
  z.object({op:z.literal('ripple_delete'),startFrame:frame,endFrame:z.number().int().positive()}).strict()
    .describe('Remove [startFrame,endFrame) and close the gap across picture, sound, titles, overlays, captions and markers.'),
  z.object({op:z.literal('set_transition'),clip:id,transition:transitionSchema.nullable().describe('Entrance transition on this clip (dissolve, wipe, fade, dip_to_white). Null restores a hard cut.')}).strict(),
  z.object({op:z.literal('set_transform'),clip:id,transform:clipTransformSchema.nullable().describe('Clip reframe or Ken Burns camera move. Null clears transform.')}).strict(),
  z.object({op:z.literal('set_speed'),clip:id,speed:z.number().min(0.25).max(4).describe('Playback speed multiplier (0.25x to 4x; 1 is normal).'),
    freezeStart:z.number().nonnegative().max(15).optional().describe('Optional seconds to hold the first frame.'),
    freezeEnd:z.number().nonnegative().max(15).optional().describe('Optional seconds to hold the last frame.')}).strict(),
  z.object({op:z.literal('add_layer'),content:layerContent,as:alias}).strict(),
  z.object({op:z.literal('update_layer'),layer:z.string().describe('Layer ID or alias.'),
    hidden:z.boolean().optional().describe('Hide or show this layer without deleting it.'),
    start:z.number().nonnegative().optional(),end:z.number().positive().optional(),
    anchor:z.enum(anchors).optional(),fadeIn:z.number().nonnegative().max(10).optional(),fadeOut:z.number().nonnegative().max(10).optional(),
    text:z.string().trim().min(1).max(4000).optional(),color:z.string().regex(/^#[a-f\d]{6}$/i).optional(),size:z.number().min(.02).max(.18).optional(),
    path:z.string().min(1).optional(),scale:z.number().min(.02).max(1).optional(),opacity:z.number().min(0).max(1).optional(),
    blend:z.enum(layerBlends).optional(),sourceStart:z.number().nonnegative().optional(),loop:z.boolean().optional()}).strict()
    .describe('Update properties on an existing layer (including hidden visibility, timing, anchor, fades, text, or overlay styling).'),
  z.object({op:z.literal('replace_layer'),layer:z.string(),content:layerContent}).strict(),
  z.object({op:z.literal('remove_layer'),layer:z.string()}).strict(),
  z.object({op:z.literal('move_layer'),layer:z.string(),before:z.string().optional().describe('Layer ID or alias. Omit to put on top.')}).strict(),
  z.object({op:z.literal('add_marker'),frame,label:markerSchema.shape.label,as:alias}).strict(),
  z.object({op:z.literal('add_review_note'),frame,endFrame:frame.optional().describe('Exclusive end of an optional review range.'),
    as:alias,area:noteSchema.shape.area,text:noteSchema.shape.text}).strict(),
  z.object({op:z.literal('update_review_note'),marker:markerRef,area:noteSchema.shape.area.optional(),text:noteSchema.shape.text.optional(),
    status:noteSchema.shape.status.optional(),resolution:noteSchema.shape.resolution}).strict(),
  z.object({op:z.literal('update_marker'),marker:markerRef,frame:frame.optional(),label:markerSchema.shape.label.optional()}).strict(),
  z.object({op:z.literal('remove_marker'),marker:markerRef}).strict(),
  z.object({op:z.literal('cut_at_marker'),marker:markerRef}).strict(),
  z.object({op:z.literal('effect_at_marker'),marker:markerRef,effect:clipSchema.shape.effect}).strict(),
  z.object({op:z.literal('settings'),...sequenceSchema.omit({clips:true,fps:true,markers:true,layers:true,audioCues:true,buses:true}).partial().shape,
    fps:frameRateInput.optional()}).strict(),
]);

function result(data:Record<string,unknown>):CallToolResult {
  return {structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]};
}
function snapshot(seriesId:string,revision:number,seq:Sequence) {
  let totalFrames=0;
  const clips=seq.clips.map(c=>{
    const timelineStartFrame=totalFrames;
    totalFrames+=clipFrames(c,seq.fps);
    return {...c,timelineStartFrame,timelineEndFrame:totalFrames};
  });
  const markers=seq.markers.map(m=>({...m,frame:markerFrame(m,seq.fps),inRange:markerFrame(m,seq.fps)<totalFrames})).sort((a,b)=>a.frame-b.frame);
  return {seriesId,revision,...seq,clips,markers,totalFrames,durationSeconds:totalFrames/seq.fps};
}
async function edit(seq:Sequence,operations:z.infer<typeof op>[],db:AnimeFluxDB) {
  const aliases=new Map<string,string>();
  const durations=new Map<string,number>();
  async function durationOf(path:string,kind:'audio'|'video'){
    const known=durations.get(path);
    if(known!==undefined)return known;
    const {duration}=await (kind==='audio'?inspectAudio(path):inspectClip(path));
    durations.set(path,duration);return duration;
  }
  function cueIndex(ref:string) {
    const index=seq.audioCues.findIndex(c=>c.id===(aliases.get(ref) ?? ref));
    if(index<0)throw Error('Unknown audio cue: '+ref);return index;
  }
  async function takeCue(trackId:string,at?:number,marker?:string) {
    return cueFromTake(db,trackId,at===undefined && !marker?undefined:cueTime(at,marker,0),p=>durationOf(p,'audio'));
  }
  function cueTime(at:number|undefined,marker:string|undefined,fallback:number) {
    if(marker && at!==undefined)throw Error('Use at or atMarker to place a cue.');
    return marker?markerFrame(findMarker(marker),seq.fps)/seq.fps:at ?? fallback;
  }
  function locate(ref:string) {
    const index=seq.clips.findIndex(c=>c.id===(aliases.get(ref) ?? ref));
    if(index<0)throw Error('Unknown clip: '+ref+'. Read get_video_sequence for current IDs.');
    return index;
  }
  function remember(name:string|undefined,clip:{id:string}) {
    if(!name)return;
    if(aliases.has(name))throw Error('Duplicate alias: '+name);
    aliases.set(name,clip.id);
  }
  function findMarker(ref:string) {
    const marker=seq.markers.find(m=>m.id===(aliases.get(ref) ?? ref));
    if(!marker)throw Error('Unknown marker: '+ref);
    return marker;
  }
  function layerIndex(ref:string) {
    const index=seq.layers.findIndex(l=>l.id===(aliases.get(ref) ?? ref));
    if(index<0)throw Error('Unknown layer: '+ref);
    return index;
  }
  function markerSeconds(frame:number) {
    if(!clipAtFrame(seq,frame))throw Error('Marker frame must be inside the cut.');
    return frame/seq.fps;
  }
  function check(c:CutClip) {
    if(c.start>=c.end || c.end>c.duration)throw Error('Trim requires 0 ≤ start < end ≤ source duration ('+c.duration+' seconds).');
  }
  for(const [index,operation] of operations.entries()) {
    try {
      switch(operation.op) {
        case 'add_audio': {
          const {op:_,as,atMarker,at,path,role,label,...patch}=operation;
          const c=newCue(path,await durationOf(path,'audio'),role,cueTime(at,atMarker,0),label ?? path.split('/').at(-1)!,patch);
          seq.audioCues.push(c);remember(as,c);break;
        }
        case 'update_audio': {
          const {op:_,cue:ref,atMarker,at,...patch}=operation;
          const i=cueIndex(ref),old=seq.audioCues[i],c:AudioCue={...old,...patch,at:cueTime(at,atMarker,old.at)};
          if(c.path!==old.path)c.sourceDuration=await durationOf(c.path,'audio');
          const problem=cueProblem(c);if(problem)throw Error(problem);
          seq.audioCues[i]=c;break;
        }
        case 'remove_audio': seq.audioCues.splice(cueIndex(operation.cue),1);break;
        case 'ripple_delete': Object.assign(seq,rippleDelete(seq,operation.startFrame,operation.endFrame));break;
        case 'split_audio': {
          if(operation.at===undefined && !operation.atMarker)throw Error('Choose at or atMarker for the split.');
          const cue=seq.audioCues[cueIndex(operation.cue)],split=splitSound(seq,cue.id,cueTime(operation.at,operation.atMarker,0));
          seq.audioCues=split.sequence.audioCues;seq.layers=split.sequence.layers;remember(operation.rightAs,split.right);break;
        }
        case 'trim_audio': {
          const i=cueIndex(operation.cue);seq.audioCues[i]=trimCue(seq.audioCues[i],operation.from,operation.to);break;
        }
        case 'set_bus': {
          const {op:_,role,...patch}=operation;seq.buses[role]={...seq.buses[role],...patch};break;
        }
        case 'crossfade_audio': {
          const a=cueIndex(operation.outgoing),b=cueIndex(operation.incoming),cross=crossfadeCues(seq.audioCues[a],seq.audioCues[b],operation.curve);
          seq.audioCues[a]=cross.outgoing;seq.audioCues[b]=cross.incoming;break;
        }
        case 'detach_clip_audio': {
          const i=locate(operation.clip),clip=seq.clips[i],cue=await detachClipSound(seq,clip.id,operation.role,operation.label);
          seq.clips[i]={...clip,mute:true};seq.audioCues.push(cue);remember(operation.as,cue);break;
        }
        case 'add_shot_audio': {
          const c=await takeCue(operation.trackId,operation.at,operation.atMarker);
          seq.audioCues.push(c);remember(operation.as,c);break;
        }
        case 'replace_voice_take': {
          const i=cueIndex(operation.cue),old=seq.audioCues[i],next=await takeCue(operation.trackId,old.at);
          seq.audioCues[i]=await swapDialogueTake(old,next,operation.fitSlot);
          break;
        }
        case 'caption_dialogue': {
          const ids=operation.cues?.map(ref=>{const c=seq.audioCues[cueIndex(ref)];if(c.role!=='dialogue')throw Error('Choose a dialogue cue to caption.');return c.id;});
          seq.layers=captionDialogue(seq,ids?new Set(ids):undefined).layers;break;
        }
        case 'settings': {
          const {op:_,fps,...settings}=operation;
          if(settings.lutPath)await resolveLutPath(settings.lutPath);
          Object.assign(seq,settings);if(fps)seq.fps=exactRate(fps);break;
        }
        case 'set_transition': {
          const clip=seq.clips[locate(operation.clip)];
          if(operation.transition)clip.transition=operation.transition;else delete clip.transition;
          break;
        }
        case 'set_transform': {
          const clip=seq.clips[locate(operation.clip)];
          if(operation.transform)clip.transform=operation.transform;else delete clip.transform;
          break;
        }
        case 'set_speed': {
          const clip=seq.clips[locate(operation.clip)];
          if(operation.speed===1)delete clip.speed;else clip.speed=operation.speed;
          if(operation.freezeStart!==undefined){if(operation.freezeStart===0)delete clip.freezeStart;else clip.freezeStart=operation.freezeStart;}
          if(operation.freezeEnd!==undefined){if(operation.freezeEnd===0)delete clip.freezeEnd;else clip.freezeEnd=operation.freezeEnd;}
          break;
        }
        case 'update_layer': {
          const i=layerIndex(operation.layer),existing=seq.layers[i];
          const {op:_,layer:__,...patch}=operation;
          const merged:Record<string,unknown>={...existing,...patch};
          delete merged.id;
          if(merged.hidden===false)delete merged.hidden;
          const validated=layerContent.parse(merged);
          if((validated.kind==='image' || validated.kind==='video') && validated.path!==(existing.kind==='image' || existing.kind==='video'?existing.path:undefined)){
            await sourcePath(validated.path,validated.kind);
          }
          seq.layers[i]={...validated,id:existing.id};
          break;
        }
        case 'add_layer':
        case 'replace_layer': {
          if(operation.content.kind==='image' || operation.content.kind==='video')await sourcePath(operation.content.path,operation.content.kind);
          if(operation.op==='replace_layer'){
            const i=layerIndex(operation.layer);seq.layers[i]={...operation.content,id:seq.layers[i].id};
          }else{
            const layer={...operation.content,id:randomUUID()};seq.layers.push(layer);remember(operation.as,layer);
          }
          break;
        }
        case 'remove_layer': seq.layers.splice(layerIndex(operation.layer),1);break;
        case 'move_layer': {
          const i=layerIndex(operation.layer);
          if(operation.before && layerIndex(operation.before)===i)break;
          const [layer]=seq.layers.splice(i,1);
          seq.layers.splice(operation.before?layerIndex(operation.before):seq.layers.length,0,layer);
          break;
        }
        case 'add_placeholder': {
          const clip=await createPlaceholder({fps:seq.fps,frames:operation.frames,label:operation.label});
          seq.clips.splice(operation.before?locate(operation.before):seq.clips.length,0,clip);remember(operation.as,clip);break;
        }
        case 'replace_clip_source': {
          const i=locate(operation.clip);
          seq.clips[i]=await replacePicture({clip:seq.clips[i],fps:seq.fps,path:operation.path,sourceIn:operation.sourceIn});break;
        }
        case 'add': {
          const {op:_,path,as,before,...patch}=operation;
          if(patch.lutPath)await resolveLutPath(patch.lutPath);
          const duration=await durationOf(path,'video');
          const clip:CutClip={id:randomUUID(),path,duration,start:0,end:duration,effect:'none',mute:false,twos:false,...patch};
          check(clip);seq.clips.splice(before?locate(before):seq.clips.length,0,clip);remember(as,clip);break;
        }
        case 'update': {
          const {op:_,clip:ref,...patch}=operation;
          if(patch.lutPath)await resolveLutPath(patch.lutPath);
          const clip=seq.clips[locate(ref)];Object.assign(clip,patch);if(patch.effect!==undefined)delete clip.impactFrames;check(clip);break;
        }
        case 'move': {
          const from=locate(operation.clip);
          if(operation.before && from===locate(operation.before))break;
          const [clip]=seq.clips.splice(from,1);seq.clips.splice(operation.before?locate(operation.before):seq.clips.length,0,clip);break;
        }
        case 'split': {
          const i=locate(operation.clip),clip=seq.clips[i];
          const [left,right]=splitClip(clip,operation.frame,seq.fps);
          seq.clips.splice(i,1,left,right);remember(operation.rightAs,right);break;
        }
        case 'add_marker': {
          const marker={id:randomUUID(),label:operation.label,seconds:markerSeconds(operation.frame)};
          seq.markers.push(marker);remember(operation.as,marker);break;
        }
        case 'add_review_note': {
          const marker=makeReviewNote(seq,operation.frame,operation.endFrame,operation.area,operation.text);
          seq.markers.push(marker);remember(operation.as,marker);break;
        }
        case 'update_review_note': {
          const {op:_,marker:ref,...patch}=operation,marker=findMarker(ref);
          seq.markers[seq.markers.indexOf(marker)]=reviseReviewNote(marker,patch);break;
        }
        case 'update_marker': {
          const marker=findMarker(operation.marker);
          if(operation.frame!==undefined)marker.seconds=markerSeconds(operation.frame);
          if(operation.label!==undefined)marker.label=operation.label;
          break;
        }
        case 'remove_marker': seq.markers.splice(seq.markers.indexOf(findMarker(operation.marker)),1);break;
        case 'cut_at_marker':
        case 'effect_at_marker': {
          seq.clips=editAtMarker(seq,findMarker(operation.marker),operation.op==='effect_at_marker'?operation.effect:undefined).clips;break;
        }
        case 'remove': seq.clips.splice(locate(operation.clip),1);break;
      }
    }catch(e){throw Error('Operation '+(index+1)+' ('+operation.op+'): '+(e instanceof Error?e.message:String(e)));}
  }
  seq.layers=syncDialogueCaptions(seq).layers;
  return Object.fromEntries(aliases);
}

export const sequenceModule:McpToolModule={
  name:'sequence-editor',
  register(server,{db}) {
    const read={readOnlyHint:true};
    server.registerTool('review_episode_dialogue_balance',{description:'Compare actual dialogue and music_effects WAV exports from the same saved cut revision and frame range. Reports each dialogue placement’s active voice and background RMS, margin in dB and seconds below target, measured in 20 ms bins. Overlapping voices share the dialogue bus reading. Use results to choose passages to audition.',inputSchema:balanceInput.shape,annotations:read},
      async input=>result(await dialogueBalance(db.raw,input)));
    server.registerTool('import_episode_captions',{description:'Import SRT or WebVTT timing and plain text into subtitle layers. Supply content or an absolute local filePath. Times snap to sequence frames. Matching captions are skipped. replace_unlinked replaces standalone captions and keeps subtitles linked to voice cues.',
      inputSchema:{cutId,revision:rev,content:z.string().max(2*1024*1024).optional(),filePath:z.string().optional(),
        mode:z.enum(['append','replace_unlinked']).default('append'),offsetSeconds:z.number().default(0)}},async({cutId,revision,content,filePath,mode,offsetSeconds})=>{
      if((content===undefined)===(filePath===undefined))throw Error('Provide exactly one caption document or file path.');
      if(filePath!==undefined){
        if(!path.isAbsolute(filePath) || !/\.(srt|vtt)$/i.test(filePath))throw Error('Choose an absolute .srt or .vtt file path.');
        const stat=await fs.stat(filePath);
        if(!stat.isFile() || stat.size>2*1024*1024)throw Error('Choose a caption file under 2 MiB.');
        content=await fs.readFile(filePath,'utf8');
      }
      const saved=loadCut(db.raw,cutId);
      if(saved.revision!==revision)throw Error('Stale revision. Read the cut before importing captions.');
      const seq=saved.sequence,total=seq.clips.reduce((n,c)=>n+clipFrames(c,seq.fps),0);
      const {layers,...summary}=importCaptions(seq.layers,seq.fps,total,content!,mode,offsetSeconds);
      const next=summary.added || summary.removed?saveCut(db.raw,revision,{...seq,layers},cutId):{revision};
      return result({cutId:cutId ?? null,...next,...summary});
    });
    server.registerTool('import_episode_voice_take',{description:'Attach actor audio from a Gallery path to a dialogue script line. Stores a separate 48 kHz recording and returns a trackId for placement in a cut. By default the first take becomes current, and later recordings become alternates. Choose current explicitly to replace the production selection.',inputSchema:recordingInput.shape},
      async input=>result(await importVoiceRecording(db,input)));
    server.registerTool('list_line_voice_takes',{description:'Audition recordings for a script line before placing it in any cut. selected marks the current production take. Returns managed audio paths, labels, speaker, provider, duration and track IDs.',inputSchema:{lineId:z.string().min(1)},annotations:read},
      async({lineId})=>result({takes:takesForLine(db,lineId)}));
    server.registerTool('select_line_voice_take',{description:'Choose the production take for a script line and future episode assemblies. Pass the previously selected trackId as expectedCurrent, or null if there was none. Existing cuts retain their chosen performance.',inputSchema:selectRecordingInput.shape},
      async p=>result({...chooseLineRecording(db,p.lineId,p.trackId,p.expectedCurrent)}));
    server.registerTool('get_episode_voice_report',{description:'Read a script-to-cut dialogue pickup list for a Writers’ Room episode. Returns each speaker, direction, line and shot ID, selected recording, audible placements, caption coverage and counts. Filter to missing recordings, missing placements, changed words, muted dialogue or cues outside picture.',
      inputSchema:{cutId,revision:rev,...reportFilters.shape},annotations:read},async({cutId,revision,...options})=>{
        const saved=loadCut(db.raw,cutId);if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        return result({revision,...dialogueReport(db.raw,saved.sequence,options,cutId)});
      });
    server.registerTool('list_episode_voice_takes',{description:'Find alternative voice recordings for this dialogue placement. Searches the linked script line, or matches speaker and words for a scratch line.',
      inputSchema:{cutId,revision:rev,cueId:z.string().uuid()},annotations:read},async({cutId,revision,cueId})=>{
        const saved=loadCut(db.raw,cutId);if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        const cue=saved.sequence.audioCues.find(c=>c.id===cueId && c.role==='dialogue');if(!cue)throw Error('Unknown dialogue cue in this cut.');
        return result({revision,cueId,takes:availableTakes(db,cue)});});
    server.registerTool('plan_episode_assembly',{description:'Inspect story-order shots, latest finished picture, current voice takes, score and effects. Reports missing shots, stale takes and cue trims without saving a cut.',
      inputSchema:assemblyOptions.shape,annotations:read},async options=>result((await prepareEpisode(db,options)).report));
    server.registerTool('assemble_episode_cut',{description:'Create a separate named rough cut from the Writers’ Room episode. Includes scene markers, current dialogue, timed captions, soundtrack and effects. Plan first to check coverage.',
      inputSchema:assemblyOptions.shape},async options=>result(await assembleEpisode(db,options)));
    server.registerTool('list_delivery_presets',{description:'List film delivery presets, MP4 codecs and YouTube SDR video and audio bitrate targets for this cut.',inputSchema:{cutId},annotations:read},async({cutId})=>{
      const {sequence:s}=loadCut(db.raw,cutId),[w,h]=outputDimensions(s);
      return result({presets:deliverySchema.options.map(key=>({key,label:deliveryNames[key],codec:deliveryCodec[key],container:'mp4'})),
        youtube:{videoKbps:youtubeVideoKbps(Math.min(w,h),s.fps),audioKbps:s.channelMode==='mono'?128:384,sampleRate:48000,colorspace:'bt709',fps:s.fps}});});
    server.registerTool('check_video_encoder',{description:'Open a real encoding session at the selected output size. For a hardware-only capability check use encoder=nvenc. MPEG-5 EVC uses CPU.',
      inputSchema:{cutId,preview:z.boolean().default(false),encoder:encoderMode.default('nvenc'),deliveryPreset:deliverySchema.optional()},annotations:read},async({cutId,preview,encoder,deliveryPreset})=>{
        const {sequence}=loadCut(db.raw,cutId),[width,height]=outputDimensions(sequence,preview);
        return result({width,height,...await inspectEncoder(encoder,deliveryPreset ?? sequence.deliveryPreset ?? 'mp4_h264',width,height,true)});});
    server.registerTool('export_episode_package',{description:'Make a self-contained editable episode folder in exports/episode-packages with all referenced media, a versioned manifest, subtitles and a sound cue sheet.',
      inputSchema:{cutId,revision:rev}},async({cutId,revision})=>{
        const saved=loadCut(db.raw,cutId);if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        return result(await exportEpisodePackage(saved.sequence,revision));});
    server.registerTool('import_episode_package',{description:'Copy an editable episode package into the local library and open it as a new named cut. Keeps other cuts intact.',
      inputSchema:{manifestPath:z.string(),name:z.string().trim().min(1).max(120).optional(),episodeId:z.string().optional()}},
      async({manifestPath,name,episodeId})=>result(await importEpisodePackage(db.raw,manifestPath,name,episodeId)));
    server.registerTool('get_episode_sidecar',{description:'Get timed subtitles or the sound cue sheet for a saved cut. Captions use output-frame boundaries.',
      inputSchema:{cutId,revision:rev,format:z.enum(['srt','vtt','cueSheet'])},annotations:read},async({cutId,revision,format})=>{
        const saved=loadCut(db.raw,cutId);if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        return result({format,revision,text:episodeDocuments(saved.sequence)[format]});});
    server.registerTool('preflight_episode_cut',{description:'Check picture and audio files, source trims, captions, markers and cues against the end of picture before export.',
      inputSchema:{cutId,revision:rev},annotations:read},async({cutId,revision})=>{
        const saved=loadCut(db.raw,cutId);if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        return result({revision,...await preflightEpisode(saved.sequence)});
      });
    server.registerTool('review_episode_frames',{description:'Inspect actual composed episode frames without exporting the entire film. Returns a JPEG contact sheet in request order, with frame numbers, clip IDs, active graphics and audible cue placements.',
      inputSchema:{cutId,revision:rev,frames:z.array(frame).min(1).max(12)},annotations:read},async({cutId,revision,frames})=>{
        const saved=loadCut(db.raw,cutId),s=saved.sequence;if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        const {image,...grid}=await reviewFrames(s,frames);
        const out=result({revision,...grid,frames:frames.map(frame=>({frame,seconds:frame/s.fps,clipId:clipAtFrame(s,frame)?.clip.id,
          layerIds:s.layers.filter(l=>{if(l.hidden)return false;const range=layerFrames(l,s.fps);return range.start<=frame && frame<range.end;}).map(l=>l.id),
          cueIds:s.audioCues.filter(c=>frame/s.fps>=c.at && frame/s.fps<c.at+c.length).map(c=>c.id)}))});
        out.content.push({type:'image',mimeType:'image/jpeg',data:image});return out;
      });
    server.registerTool('list_episode_review_notes',{
      description:'Read timecoded review notes for an episode, including audio department, resolution and optional frame ranges. Resolve or reopen using update_review_note in edit_episode_timeline.',
      inputSchema:{cutId,revision:rev.optional(),status:z.enum(['open','resolved','all']).default('open'),area:z.enum(reviewAreas).optional(),
        offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(25)},annotations:read,
    },async({cutId,revision,status,area,offset,limit})=>{
      const saved=loadCut(db.raw,cutId);
      if(revision!==undefined && revision!==saved.revision)throw Error('Stale revision. Refresh the review notes.');
      const notes=reviewNotes(saved.sequence).filter(n=>(status==='all' || n.status===status) && (!area || n.area===area));
      return result({cutId:cutId ?? null,revision:saved.revision,fps:saved.sequence.fps,total:notes.length,
        notes:notes.slice(offset,offset+limit),nextOffset:offset+limit<notes.length?offset+limit:null});
    });
    server.registerTool('get_episode_overview',{
      description:'Compact episode summary with frame count, picture and audio counts, bus settings, and marker count. Use get_episode_range for individual items.',
      inputSchema:{cutId},annotations:read,
    },async({cutId})=>{const {sequence:s,revision}=loadCut(db.raw,cutId),totalFrames=s.clips.reduce((n,c)=>n+clipFrames(c,s.fps),0);
      return result({cutId:cutId ?? null,name:s.name,revision,reviewPath:episodeReviewPath(currentSeriesId(db.raw),cutId),fps:s.fps,totalFrames,durationSeconds:totalFrames/s.fps,
        dimensions:outputDimensions(s),channels:s.channelMode ?? 'stereo',clips:s.clips.length,markers:s.markers.length,layers:s.layers.length,
        audioCues:Object.fromEntries(busRoles.filter(r=>r!=='production').map(r=>[r,s.audioCues.filter(c=>c.role===r).length])),buses:s.buses,ducking:s.ducking});});
    server.registerTool('get_episode_range',{
      description:'Read overlapping clips, sound cues, markers and layers in episode frames [startFrame,endFrame). Results sort by start. Set the revision when paging to detect edits.',
      inputSchema:{cutId,revision:rev.optional(),startFrame:frame,endFrame:z.number().int().positive(),kind:z.enum(itemKinds).default('all'),
        offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(200).default(40)},annotations:read,
    },async({cutId,revision,startFrame,endFrame,kind,offset,limit})=>{
      const saved=loadCut(db.raw,cutId),s=saved.sequence;
      if(revision!==undefined && revision!==saved.revision)throw Error('Stale revision. Restart this range read.');
      if(endFrame<=startFrame)throw Error('endFrame must follow startFrame.');
      const items=matchingItems(timelineIndex(s),{kind,startFrame,endFrame});
      return result({revision:saved.revision,startFrame,endFrame,total:items.length,
        items:items.slice(offset,offset+limit).map(({kind,startFrame,endFrame,item})=>({kind,startFrame,endFrame,item})),nextOffset:offset+limit<items.length?offset+limit:null});
    });
    server.registerTool('search_episode_timeline',{description:'Locate dialogue words, speakers, sound cue labels, markers, titles, captions, effects, asset names or IDs anywhere in a cut. Every query word must match. Returns bounded results with stable IDs and episode frame intervals.',
      inputSchema:{cutId,revision:rev.optional(),query:z.string().trim().min(1).max(500),kind:z.enum(itemKinds).default('all'),
        startFrame:frame.optional(),endFrame:z.number().int().positive().optional(),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(20)},annotations:read},
      async({cutId,revision,offset,limit,...filters})=>{
        const saved=loadCut(db.raw,cutId);
        if(revision!==undefined && saved.revision!==revision)throw Error('Stale revision. Restart this timeline search.');
        if(filters.endFrame!==undefined && filters.endFrame<=(filters.startFrame ?? 0))throw Error('endFrame must follow startFrame.');
        const rows=matchingItems(timelineIndex(saved.sequence),filters);
        return result({cutId:cutId ?? null,revision:saved.revision,total:rows.length,nextOffset:offset+limit<rows.length?offset+limit:null,
          items:rows.slice(offset,offset+limit).map(r=>({id:r.item.id,kind:r.kind,label:r.label.slice(0,250),startFrame:r.startFrame,endFrame:r.endFrame,
            ...(r.kind==='audio'?{role:r.item.role,characterId:r.item.characterId,text:r.item.text?.slice(0,250)}:{})}))});
      });
    server.registerTool('list_episode_cuts',{description:'List independent episode timelines in this series. A null cutId is the original series timeline.',inputSchema:{},annotations:read},
      async()=>result({cuts:listEpisodeCuts(db.raw)}));
    server.registerTool('create_episode_cut',{description:'Create a named empty cut or copy a saved cut. Optional episodeId links the timeline to a Writers’ Room episode.',
      inputSchema:{name:z.string().trim().min(1).max(120),episodeId:z.string().optional(),from:z.object({cutId,revision:rev}).optional()}},
      async({name,episodeId,from})=>result(createEpisodeCut(db.raw,name,episodeId,from)));
    server.registerTool('checkpoint_episode_cut',{description:'Save a named recovery point for the current revision.',inputSchema:{cutId,revision:rev,label:z.string().trim().min(1).max(120)}},
      async({cutId,revision,label})=>result(checkpointCut(db.raw,revision,label,cutId)));
    server.registerTool('list_episode_checkpoints',{description:'List the saved recovery points for one cut.',inputSchema:{cutId},annotations:read},
      async({cutId})=>result({checkpoints:listCheckpoints(db.raw,cutId)}));
    server.registerTool('restore_episode_checkpoint',{description:'Restore an entire saved snapshot as a new revision, including sound, markers and visuals.',inputSchema:{cutId,revision:rev,checkpointId:z.string().uuid()}},
      async({cutId,revision,checkpointId})=>result(restoreCheckpoint(db.raw,checkpointId,revision,cutId)));
    server.registerTool('get_video_sequence',{
      description:'Read the active series’ saved cut, revision, clips and named timeline markers with stable IDs, seconds, nearest frame, and inRange. Clip start/end are source seconds; timelineStartFrame is inclusive and timelineEndFrame exclusive.',
      inputSchema:{cutId},outputSchema:cutOutput,annotations:read,
    },async({cutId})=>{const {sequence,revision}=loadCut(db.raw,cutId);return result(snapshot(currentSeriesId(db.raw),revision,sequence));});
    server.registerTool('prepare_video_review',{description:'Create or reuse a browser-compatible H.264 viewing copy of a video source or delivery, including MPEG-5 EVC, HEVC and AV1. Use the returned URL for human review. The timeline and original file retain their source codec.',
      inputSchema:{path:z.string()}},async({path})=>result(await reviewProxy(path)));
    server.registerTool('inspect_video_source',{
      description:'Get duration in seconds and audio-track presence before choosing source trim points.',
      inputSchema:{path:z.string().describe('Relative path returned by list_gallery or import_video_source.')},outputSchema:mediaOutput,annotations:read,
    },async({path})=>result({path,...await inspectClip(path)}));
    server.registerTool('get_audio_generation_settings', {
      description:'Read the generation settings embedded in a Gallery WAV. Untagged recordings return null.',
      inputSchema:{path:z.string()},annotations:read,
    }, async ({path}) => result({settings:await galleryAudioRecipe(path)}));
    server.registerTool('reuse_audio_generation_settings', {
      description:'Generate a separate Gallery take using a WAV’s saved model, voice and style settings. An ElevenLabs source uses the configured ElevenLabs account and consumes credits. Omit prompt to repeat, or pass new dialogue or a new sound prompt. Leading acting tags carry over onto plain dialogue. Override maxTokens for a longer line.',
      inputSchema:{path:z.string(),prompt:z.string().trim().min(1).optional(),maxTokens:z.number().int().min(32).max(2048).optional()},
    }, async ({path,prompt,maxTokens}) => result(await reuseAudioSettings(path,prompt,maxTokens)));
    server.registerTool('inspect_audio_source',{
      description:'Inspect a Gallery audio asset before placing a voice take, music bed or sound effect. Duration is in seconds.',
      inputSchema:{path:z.string()},outputSchema:{...mediaOutput,channels:z.number().int()},annotations:read,
    },async({path})=>result({path,...await inspectAudio(path)}));
    server.registerTool('create_sound_variation',{
      description:'Make a reusable 48 kHz floating-point WAV from a trimmed Gallery recording. Set pitch in semitones, speed independently (2 is twice as fast), optional vocal formant preservation and high/low-pass frequencies. Place the returned path with add_audio.',
      inputSchema:variationInput.shape,
      outputSchema:{path:z.string(),sourcePath:z.string(),duration:z.number(),sampleRate:z.number(),channels:z.number()},
    },async options=>result(await createSoundVariation(options)));
    server.registerTool('import_audio_source',{
      description:'Copy a local WAV, MP3, OGG, M4A, FLAC or AAC into the editing library. Place its returned path with add_audio.',
      inputSchema:{filePath:z.string()},outputSchema:{...mediaOutput,channels:z.number().int()},
    },async({filePath})=>{
      if(!path.isAbsolute(filePath))throw Error('Provide an absolute local audio file path.');
      const handle=await fs.open(filePath);
      try{if(!(await handle.stat()).isFile())throw Error('Choose an audio file.');
        return result(await storeMedia(path.basename(filePath),handle.createReadStream({autoClose:false}),'audio'));
      }finally{await handle.close();}
    });
    server.registerTool('import_video_source',{
      description:'Copy a local MP4, MOV, M4V or WebM into the media bin. Returns its Gallery path for add operations.',
      inputSchema:{filePath:z.string().describe('Absolute local path on the machine running the MCP server.')},outputSchema:mediaOutput,
    },async({filePath})=>{
      if(!path.isAbsolute(filePath))throw Error('Provide an absolute local video path.');
      const handle=await fs.open(filePath);
      try {if(!(await handle.stat()).isFile())throw Error('Choose a video file.');
        return result(await storeVideo(path.basename(filePath),handle.createReadStream({autoClose:false})));
      }finally{await handle.close();}
    });
    const applyEdits=async(target:string|undefined,revision:number,operations:z.infer<typeof op>[],compact:boolean)=>{
      const seriesId=currentSeriesId(db.raw);
      return runInSeries(seriesId,async()=>{
        const saved=loadCut(db.raw,target);
        if(saved.revision!==revision)throw Error('Stale revision. Read the current episode overview before reapplying edits.');
        const aliases=await edit(saved.sequence,operations,db),next=saveCut(db.raw,revision,saved.sequence,target);
        const dialogueCutWarnings=compact
          ? auditSequenceWithCachedTranscripts(db.raw,saved.sequence).audit.items
              .filter(it=>it.status==='clipped')
              .flatMap(it=>it.violations.filter(v=>v.severity==='clipped').map(v=>({clipId:it.id,label:it.label,edge:v.edge,clippedWords:v.word,clippedMs:v.clippedMs,recommendedEdge:v.recommendedEdge,message:v.message})))
          : [];
        const pacingReminder=compact && saved.sequence.pacingProfile
          ? analyzeSequencePacing(saved.sequence,{transcriptsByPath:getTranscriptsForPaths(db.raw,saved.sequence.clips.map(c=>c.path))}).modelReminder
          : undefined;
        return result(compact?{cutId:target ?? null,revision:next.revision,aliases,operationsApplied:operations.length,...(dialogueCutWarnings.length?{dialogueCutWarnings}:{}),...(pacingReminder?{pacingReminder}:{})}:
          {...snapshot(seriesId,next.revision,saved.sequence),aliases});
      });
    };
    const layerKindEnum=z.enum(['title','subtitle','image','video']);
    const layerLabel=(l:CutLayer)=>l.kind==='image' || l.kind==='video'?clipName(l.path):l.text.slice(0,160);
    const layerVisibilityReport=(sequenceId:string|undefined,revision:number,seq:Sequence)=>{
      const layers=seq.layers.map(l=>({
        id:l.id,kind:l.kind,label:layerLabel(l),
        startSeconds:Number(l.start.toFixed(4)),endSeconds:Number(l.end.toFixed(4)),
        hidden:!!l.hidden,
      }));
      const hiddenCount=layers.filter(l=>l.hidden).length;
      return {sequenceId:sequenceId ?? null,revision,totalLayers:layers.length,visibleCount:layers.length-hiddenCount,hiddenCount,layers};
    };
    server.registerTool('list_sequence_layers',{
      description:'List all title, subtitle, image, and video overlay layers in a sequence with their visibility (hidden), kind, label, and 4-decimal start/end timestamps.',
      inputSchema:{sequenceId:z.string().uuid().optional().describe('Named episode cut ID. Omit to inspect the original series timeline.')},
      annotations:read,
    },async({sequenceId})=>{
      const saved=loadCut(db.raw,sequenceId);
      return result(layerVisibilityReport(sequenceId,saved.revision,saved.sequence));
    });
    server.registerTool('set_sequence_layer_visibility',{
      description:'Non-destructively hide, show, solo, or reset visibility on sequence layers (titles, subtitles, image overlays, video overlays) without deleting them. Hidden layers are skipped during live monitor playback and FFmpeg preview/export renders.',
      inputSchema:{
        sequenceId:z.string().uuid().optional().describe('Named episode cut ID. Omit to update the original series timeline.'),
        revision:rev.optional().describe('Optional saved revision guard.'),
        hideLayerIds:z.array(z.string().min(1)).optional().describe('Layer IDs to hide.'),
        showLayerIds:z.array(z.string().min(1)).optional().describe('Layer IDs to show.'),
        onlyLayerIds:z.array(z.string().min(1)).optional().describe('Solo these layer IDs (show matching, hide all others).'),
        hideKinds:z.array(layerKindEnum).optional().describe('Layer kinds to hide (title, subtitle, image, video).'),
        showKinds:z.array(layerKindEnum).optional().describe('Layer kinds to show (title, subtitle, image, video).'),
        onlyKinds:z.array(layerKindEnum).optional().describe('Solo these layer kinds (show matching, hide all others).'),
        reset:z.boolean().optional().describe('When true, unhide all layers before applying any other visibility filters.'),
      },
    },async({sequenceId,revision,hideLayerIds,showLayerIds,onlyLayerIds,hideKinds,showKinds,onlyKinds,reset})=>{
      const seriesId=currentSeriesId(db.raw);
      return runInSeries(seriesId,async()=>{
        const saved=loadCut(db.raw,sequenceId);
        if(revision!==undefined && saved.revision!==revision)throw Error('Stale revision. Read list_sequence_layers before updating visibility.');
        const seq=saved.sequence;
        const knownIds=new Set(seq.layers.map(l=>l.id));
        for(const ref of [...(onlyLayerIds ?? []),...(hideLayerIds ?? []),...(showLayerIds ?? [])]){
          if(!knownIds.has(ref))throw Error('Unknown layer: '+ref);
        }
        const onlyIdSet=onlyLayerIds?new Set(onlyLayerIds):null;
        const onlyKindSet=onlyKinds?new Set(onlyKinds):null;
        const hideKindSet=hideKinds?new Set(hideKinds):null;
        const showKindSet=showKinds?new Set(showKinds):null;
        const hideIdSet=hideLayerIds?new Set(hideLayerIds):null;
        const showIdSet=showLayerIds?new Set(showLayerIds):null;
        const soloActive=onlyIdSet!==null || onlyKindSet!==null;
        let changed=false;
        const layers=seq.layers.map(l=>{
          let nextHidden=!!l.hidden;
          if(reset)nextHidden=false;
          if(soloActive)nextHidden=!((onlyIdSet?.has(l.id) ?? false) || (onlyKindSet?.has(l.kind) ?? false));
          if(hideKindSet?.has(l.kind))nextHidden=true;
          if(showKindSet?.has(l.kind))nextHidden=false;
          if(hideIdSet?.has(l.id))nextHidden=true;
          if(showIdSet?.has(l.id))nextHidden=false;
          if(nextHidden!==!!l.hidden)changed=true;
          if(nextHidden)return l.hidden?l:{...l,hidden:true};
          if(!l.hidden)return l;
          const copy={...l};
          delete copy.hidden;
          return copy;
        });
        const nextSeq=changed?{...seq,layers}:seq;
        const next=changed?saveCut(db.raw,saved.revision,nextSeq,sequenceId):{revision:saved.revision};
        return result(layerVisibilityReport(sequenceId,next.revision,nextSeq));
      });
    });
    server.registerTool('edit_episode_timeline',{description:`Apply an atomic batch to an episode. Returns only revision, count and alias IDs. Use get_episode_range to review. Supports add_audio, update_audio (with per-cue DSP fx: gate, EQ, de-esser, compressor, reverb presets [${reverbPresets.join(', ')}], gainPoints and panPoints stereo pan automation), add_shot_audio, replace_voice_take, caption_dialogue, set_bus (with per-bus DSP fx), ducking under settings, update_layer (including hidden visibility), and all picture editing operations.`,
      inputSchema:{cutId,revision:rev,operations:z.array(op).min(1)}},async({cutId,revision,operations})=>applyEdits(cutId,revision,operations,true));
    server.registerTool('edit_video_sequence',{
      description:`Apply ordered edits atomically using IDs or batch aliases. Use settings for master brightness, contrast, saturation, gainDb, balance, resolution or channelMode. Use update for clip grading and audio, add_audio/update_audio for cues with per-cue DSP fx (gate, EQ, de-esser, compressor, reverb presets: ${reverbPresets.join(', ')}) and gainPoints/panPoints automation, and set_bus for per-bus mix and DSP fx. Clip trims use source seconds; layers use sequence seconds [start,end), bottom to top. Supports transitions, markers, cuts and effects. Read the latest revision on conflict.`,
      inputSchema:{cutId,revision:rev,operations:z.array(op).min(1)},outputSchema:{...cutOutput,aliases:z.record(z.string(),z.string())},
    },async({cutId,revision,operations})=>applyEdits(cutId,revision,operations,false));
    server.registerTool('start_sequence_export',{
      description:'Start a durable background export of a frozen saved revision. Poll get_sequence_export after reconnecting. Optional frame range is [startFrame,endFrame). Set stem for a 48 kHz WAV.',
      inputSchema:{cutId,revision:rev,...exportSettings.shape},
    },async({cutId,revision,...settings})=>{
      const saved=loadCut(db.raw,cutId);
      if(revision!==saved.revision)throw Error('Stale revision. Read the saved cut before exporting.');
      return result(await startSequenceJob(db,saved.sequence,revision,settings,'mcp',cutId));
    });
    server.registerTool('get_sequence_export',{description:'Get export status, progress in frames, and the output Gallery path or error.',inputSchema:{jobId:z.string().uuid()},annotations:read},
      async({jobId})=>result(getSequenceJob(db.raw,jobId)));
    server.registerTool('list_sequence_exports',{description:'Find recent deliveries and active jobs. Omit cutId for all series history, including legacy exports, or pass null for the series cut. Results identify source fps, aspect ratio, revision and any frame range.',inputSchema:{limit:z.number().int().min(1).max(100).default(20),cutId:z.string().uuid().nullable().optional()},annotations:read},
      async({limit,cutId})=>result({jobs:listSequenceJobs(db.raw,limit,cutId)}));
    server.registerTool('cancel_sequence_export',{description:'Cancel one active render and discard its partial output.',inputSchema:{jobId:z.string().uuid()}},
      async({jobId})=>result(cancelSequenceJob(db.raw,jobId)));
    server.registerTool('render_video_sequence',{
      description:'Render the specified saved revision using the editor’s MP4 renderer. preview produces a temporary half-resolution MP4; export writes a full-resolution MP4 to the Gallery. The returned path can be analyzed with analyze_audio.',
      inputSchema:{cutId,revision:rev,mode:z.enum(['preview','export']),encoder:encoderMode.optional(),deliveryPreset:deliverySchema.optional()},
      outputSchema:{url:z.string(),path:z.string(),name:z.string(),seriesId:z.string(),revision:z.number().int(),
        mode:z.enum(['preview','export']),width:z.number().int(),height:z.number().int(),fps:z.number(),encoder:z.string().nullable(),
        deliveryPreset:deliverySchema.nullable(),masteringReport:z.object({settings:masteringSchema,before:masterReading,after:masterReading.optional(),method:z.string(),peakTrimDb:z.number(),gainDb:z.number().optional(),correctionDb:z.number().optional(),passes:z.number().optional(),targetMet:z.boolean().optional(),limiterMarginDb:z.number().optional()}).nullable().optional()},
    },async({cutId,revision,mode,encoder,deliveryPreset})=>{
      const saved=loadCut(db.raw,cutId),seriesId=currentSeriesId(db.raw);
      if(saved.revision!==revision)throw Error('Stale revision. Read get_video_sequence before rendering.');
      const rendered=await renderSequence(saved.sequence,mode==='preview',{encoder,deliveryPreset});
      const [width,height]=outputDimensions(saved.sequence,mode==='preview');
      return result({...rendered,path:decodeURIComponent(rendered.url.slice(1)),seriesId,revision,mode,width,height,fps:saved.sequence.fps});
    });
    server.registerTool('analyze_audio',{
      description:'Inspect audio levels and likely speech in a Gallery audio/video file or rendered cut. Returns peak and RMS dBFS per quarter-second, source-relative speech intervals, and a PNG with channel waveforms above a 0–8 kHz spectrogram. Null levels mean silence when hasAudio is true. Music and effects may trigger the voice detector.',
      inputSchema:{...audioWindow.shape,includeImage:z.boolean().default(true),
        frameRate:frameRateInput.optional().describe('Return one level per video frame, indexed from the start of the file. Use the sequence fps on a rendered cut to obtain frames for add_marker.')},annotations:read,
      outputSchema:audioOutput,
    },async({includeImage,frameRate,...window})=>audioResult(await analyzeAudio(window,includeImage,frameRate && exactRate(frameRate))));
    server.registerTool('measure_episode_loudness',{description:'Measure integrated LUFS, loudness range and true peak for a saved episode window or isolated bus. For the entire program use measure_delivery_loudness with a completed mix WAV or video job. Optional targets return peak-limited gain advice without changing the cut.',
      inputSchema:{cutId,revision:rev,...loudnessWindow.shape},annotations:read},async({cutId,revision,...window})=>{
        const saved=loadCut(db.raw,cutId);if(saved.revision!==revision)throw Error('Stale revision. Read the episode overview.');
        return result({revision,...await measureEpisodeWindow(saved.sequence,window)});
      });
    server.registerTool('measure_delivery_loudness',{description:'Measure the complete audio program in a finished export or stem using EBU R128. Returns LUFS, LU range and dBTP. Null integrated loudness means the material is too short or below the gate.',
      inputSchema:{jobId:z.string().uuid(),target:loudnessTarget.optional()},annotations:read},async({jobId,target})=>{
        const job=getSequenceJob(db.raw,jobId);
        if(job.status!=='complete' || !job.path)throw Error('Choose a completed export or stem.');
        return result({jobId,revision:job.revision,stem:job.settings.stem ?? 'mix',...await measureDelivery(job.path,target)});
      });
    server.registerTool('analyze_sequence_audio',{
      description:'Measure the saved sequence mix directly over a timeline window, including trims, mutes, clip and master gain, balance, per-cue and per-bus DSP fx, stereo pan automation, and mono/stereo output. Returns per-channel peak and RMS dBFS for each sequence frame, likely speech, and an optional waveform/spectrogram. Stereo arrays are ordered left, right. No video export is needed.',
      inputSchema:{cutId,revision:rev,...audioWindow.omit({path:true}).shape,stem:z.enum(stemRoles).optional().describe('Measure one bus or the music_effects dub bed. Saved mute, solo, ducking and gain apply.'),includeImage:z.boolean().default(true)},annotations:read,
      outputSchema:{...audioOutput,revision:z.number().int(),seriesId:z.string()},
    },async({cutId,revision,startSeconds,windowSeconds,maxFreqHz,width,includeImage,stem})=>{
      const saved=loadCut(db.raw,cutId),seriesId=currentSeriesId(db.raw);
      if(saved.revision!==revision)throw Error('Stale revision. Read get_video_sequence before analyzing.');
      return withMixWindow(saved.sequence,startSeconds,windowSeconds,async(file,duration)=>{
        const data=await analyzeAudio({path:'sequence:'+seriesId,startSeconds,windowSeconds,maxFreqHz,width},includeImage,saved.sequence.fps,{file,duration});
        return audioResult(data,{revision,seriesId});
      },stem);
    });
  },
};
