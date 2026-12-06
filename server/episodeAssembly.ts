import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {blankSequence,captionDialogue,clipFrames,frameRateInput,exactRate,type Sequence} from '../src/core/sequence';
import {newCue} from '../src/core/sequenceAudio';
import type {AnimeBonesDB} from './db';
import {getBoard,getScene} from './scenes';
import {galleryCatalog} from './galleryCatalog';
import {mediaInfo,type MediaCache} from './sequenceMix';
import {insertEpisodeCut} from './sequence';

export const assemblyOptions=z.object({
  episodeId:z.string().min(1),name:z.string().trim().min(1).max(120).optional(),
  fps:frameRateInput.default(24),
  missingPicture:z.enum(['report_and_skip','require_all']).default('require_all'),
  sound:z.enum(['shot_tracks','picture_sound','both']).default('shot_tracks')
    .describe('shot_tracks replaces embedded sound when separate shot tracks are placed. picture_sound keeps embedded audio only. both mixes both sources.'),
  captions:z.boolean().default(true),sceneMarkers:z.boolean().default(true),
});
export type AssemblyOptions=z.infer<typeof assemblyOptions>;
export async function prepareEpisode(db:AnimeBonesDB,options:AssemblyOptions) {
  const fps=exactRate(options.fps);
  const board=getBoard(db.raw),episode=board.episodes.find(e=>e.id===options.episodeId);
  if(!episode)throw Error('No Writers’ Room episode with this ID exists in the current series.');
  const library=await galleryCatalog(db.raw),latest=new Map<string,{path:string;time:number}>();
  for(const item of library.items){
    const origin=item.origin;
    if(item.kind!=='video' || !origin?.shotId || origin.what!=='Anime take' || !origin.finished)continue;
    const time=origin.createdAt ?? item.modified,prior=latest.get(origin.shotId);
    if(!prior || time>prior.time)latest.set(origin.shotId,{path:item.path,time});
  }
  const sequence:Sequence={...blankSequence(),fps,name:options.name ?? episode.title};
  const cache:MediaCache=new Map(),omitted:{shotId:string;reason:string}[]=[],soundNotes:{trackId:string;reason:string}[]=[];
  const placements:{sceneId:string;shotId:string;clipId:string;path:string;startFrame:number;endFrame:number}[]=[];
  let atFrame=0;
  for(const summary of episode.scenes){
    const scene=getScene(db.raw,summary.id),sceneStart=atFrame;
    const approved=new Map(scene.lines.map(line=>[line.id,line]));
    for(const shot of scene.shots){
      const source=latest.get(shot.id);
      if(!source){omitted.push({shotId:shot.id,reason:'No finished anime take.'});continue;}
      const media=await mediaInfo(cache,source.path,'video');
      const clip={id:randomUUID(),path:source.path,duration:media.duration,start:0,end:media.duration,sceneId:scene.id,shotId:shot.id,
        effect:'none' as const,twos:false,mute:false};
      const frames=clipFrames(clip,fps),first=atFrame/fps,shotEnd=frames/fps;
      if(options.sound!=='picture_sound'){
        for(const track of db.listAudioTracks(shot.id)){
          if(track.scriptLineId){
            const line=approved.get(track.scriptLineId);
            if(!line || line.voiceStale || line.audioTrackId!==track.id){
              soundNotes.push({trackId:track.id,reason:'Superseded take, changed script, or unlinked line.'});continue;
            }
          }
          if(track.startTime>=shotEnd){soundNotes.push({trackId:track.id,reason:'Cue starts after the picture take ends.'});continue;}
          const path=track.audioUrl.replace(/^\//,''),audio=await mediaInfo(cache,path,'audio'),length=Math.min(audio.duration,shotEnd-track.startTime);
          const cue=newCue(path,audio.duration,track.kind,first+track.startTime,track.label,{
            length,sourceOut:length,gainDb:track.volume>0?Math.max(-60,Math.min(12,20*Math.log10(track.volume))):0,mute:track.volume===0,
            characterId:track.characterId ?? undefined,scriptLineId:track.scriptLineId ?? undefined,shotTrackId:track.id,
            text:track.kind==='dialogue'?track.textOrPrompt:undefined,
          });
          sequence.audioCues.push(cue);if(!cue.mute && options.sound==='shot_tracks')clip.mute=true;
          if(length<audio.duration-.001)soundNotes.push({trackId:track.id,reason:'Trimmed the cue to the shot end.'});
        }
      }
      sequence.clips.push(clip);
      placements.push({sceneId:scene.id,shotId:shot.id,clipId:clip.id,path:clip.path,startFrame:atFrame,endFrame:atFrame+frames});atFrame+=frames;
    }
    if(options.sceneMarkers && sceneStart<atFrame)sequence.markers.push({id:randomUUID(),seconds:sceneStart/fps,label:scene.title.slice(0,80) || 'Scene'});
  }
  const result=options.captions?captionDialogue(sequence):sequence;
  return {sequence:result,report:{episodeId:episode.id,title:episode.title,totalFrames:atFrame,framesPerSecond:fps,placements,
    omitted,soundNotes,audioCues:result.audioCues.length,captions:result.layers.length,
    ready:placements.length>0 && (options.missingPicture==='report_and_skip' || !omitted.length)}};
}
export async function assembleEpisode(db:AnimeBonesDB,options:AssemblyOptions){
  const {sequence,report}=await prepareEpisode(db,options);
  if(!report.ready)throw Error('Episode is missing finished picture. Read plan_episode_assembly for the shot IDs, or choose report_and_skip for a partial rough cut.');
  return {...insertEpisodeCut(db.raw,sequence,options.episodeId),...report};
}
