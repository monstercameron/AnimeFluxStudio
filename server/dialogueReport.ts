import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {clipFrames,type Sequence} from '../src/core/sequence';
import {busAudible,type AudioCue} from '../src/core/sequenceAudio';
import {currentSeriesId} from './series';
import {readSceneLines} from './scenes';

const states=['needs_recording','needs_placement','stale_words','muted','outside_picture','in_cut'] as const;
type State=typeof states[number];
export const reportFilters=z.object({episodeId:z.string().optional(),characterId:z.string().optional(),
  state:z.enum(['all',...states]).default('all'),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(40)});
export function dialogueReport(db:DatabaseSync,s:Sequence,options:z.infer<typeof reportFilters>,cutId?:string){
  const series=currentSeriesId(db);
  const episodeId=options.episodeId ?? (cutId?db.prepare('SELECT episode_id FROM episode_cuts WHERE id=? AND series_id=?').get(cutId,series)?.episode_id:null);
  if(typeof episodeId!=='string' || !db.prepare('SELECT 1 FROM story_episodes WHERE id=? AND series_id=?').get(episodeId,series)){
    throw Error('Choose a Writers’ Room episode or a cut linked to an episode in this series.');
  }
  const scenes=db.prepare('SELECT id,title FROM scenes WHERE episode_id=? AND series_id=? ORDER BY position,rowid').all(episodeId,series);
  const captions=new Set(s.layers.flatMap(l=>l.kind==='subtitle' && l.cueId?[l.cueId]:[]));
  const programEnd=s.clips.reduce((n,c)=>n+clipFrames(c,s.fps),0)/s.fps,voiceOn=busAudible(s.buses,'dialogue');
  const placements=new Map<string,AudioCue[]>();
  for(const cue of s.audioCues){
    if(cue.role!=='dialogue' || !cue.scriptLineId)continue;
    const group=placements.get(cue.scriptLineId) ?? [];group.push(cue);placements.set(cue.scriptLineId,group);
  }
  const counts:Record<State,number>={needs_recording:0,needs_placement:0,stale_words:0,muted:0,outside_picture:0,in_cut:0};
  const rows=[];
  for(const scene of scenes){
    for(const line of readSceneLines(db,String(scene.id))){
      if(line.kind!=='dialogue' || (options.characterId && options.characterId!==line.characterId))continue;
      const cues=placements.get(line.id) ?? [];
      const matching=cues.filter(c=>c.text?.trim()===line.text.trim() && c.characterId===line.characterId);
      const inside=matching.filter(c=>c.at<programEnd);
      let state:State;
      if(!cues.length)state=!line.audioTrackId || line.voiceStale?'needs_recording':'needs_placement';
      else if(!matching.length)state='stale_words';
      else if(!inside.length)state='outside_picture';
      else state=voiceOn && inside.some(c=>!c.mute)?'in_cut':'muted';
      counts[state]++;
      if(options.state!=='all' && options.state!==state)continue;
      rows.push({sceneId:String(scene.id),sceneTitle:String(scene.title),lineId:line.id,characterId:line.characterId,text:line.text,direction:line.direction,
        shotId:line.shotId,currentTakeId:line.audioTrackId,recordingOutOfDate:line.voiceStale,state,
        placements:cues.map(c=>({cueId:c.id,takeId:c.shotTrackId ?? null,startFrame:Math.floor(c.at*s.fps),
          endFrame:Math.ceil((c.at+c.length)*s.fps),hasLinkedCaption:captions.has(c.id),matchesScript:matching.includes(c),muted:!!c.mute || !voiceOn}))});
    }
  }
  return {episodeId,counts,total:rows.length,lines:rows.slice(options.offset,options.offset+options.limit),
    nextOffset:options.offset+options.limit<rows.length?options.offset+options.limit:null};
}
