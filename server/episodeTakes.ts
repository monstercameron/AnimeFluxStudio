import type {AnimeBonesDB} from './db';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {attachRecordedTake,getRecordingLine} from './scenes';
import {getAudioAssetDir} from './audioEngine';
export {chooseLineRecording} from './scenes';
import {currentSeriesId} from './series';
import {audioInput,inspectAudio,probeMedia,sourcePath} from './sequenceMedia';
import {runFfmpeg} from './videoExporter';
import {newCue,automationDb,samples,sampleRate,type AudioCue} from '../src/core/sequenceAudio';

function takeRecord(db:AnimeBonesDB,id:string) {
  const row=db.getAudioTrack(id);
  if(!row || !db.raw.prepare('SELECT 1 FROM shots WHERE id=? AND series_id=?').get(row.shotId,currentSeriesId(db.raw)))throw Error('Unknown audio take in this series.');
  return row;
}

export const recordingInput=z.object({
  lineId:z.string().min(1),path:z.string().min(1),label:z.string().trim().min(1).max(140).optional(),
  selection:z.enum(['if_missing','alternate','current']).default('if_missing'),
});
export const selectRecordingInput=z.object({lineId:z.string().min(1),trackId:z.string().min(1),expectedCurrent:z.string().nullable()});
export async function importVoiceRecording(db:AnimeBonesDB,input:z.infer<typeof recordingInput>){
  const line=getRecordingLine(db.raw,input.lineId);
  const file=await sourcePath(input.path,'audio');
  const metadata=await probeMedia(file,'audio'),id=randomUUID(),name='recorded-'+id+'.wav',filePath=path.join(getAudioAssetDir(),name);
  try {
    await runFfmpeg(['-v','error','-nostdin',...audioInput,'-i',file,'-map','0:a:0','-ar','48000',
      '-ac',String(Math.min(2,metadata.channels)),'-c:a','pcm_f32le',filePath]);
    const durationSec=(await probeMedia(filePath,'audio')).duration;
    return attachRecordedTake(db,line,{id,label:input.label ?? path.parse(file).name,filePath,audioUrl:'/assets/audio/'+name,durationSec},input.selection);
  } catch(error){
    await fs.rm(filePath,{force:true});throw error;
  }
}
export function takesForLine(db:AnimeBonesDB,lineId:string){
  const line=getRecordingLine(db.raw,lineId);
  return availableTakes(db,{scriptLineId:lineId,shotTrackId:line.audioTrackId ?? undefined});
}
export async function cueFromTake(db:AnimeBonesDB,id:string,at?:number,readDuration=(p:string)=>inspectAudio(p).then(m=>m.duration)){
  const t=takeRecord(db,id),file=t.audioUrl.replace(/^\//,'');
  return newCue(file,await readDuration(file),t.kind,at ?? t.startTime,t.label,{
    gainDb:t.volume>0?Math.max(-60,Math.min(12,20*Math.log10(t.volume))):0,mute:t.volume===0,characterId:t.characterId ?? undefined,
    scriptLineId:t.scriptLineId ?? undefined,shotTrackId:t.id,text:t.kind==='dialogue'?t.textOrPrompt:undefined,
  });
}
export function availableTakes(db:AnimeBonesDB,cue:Pick<AudioCue,'shotTrackId'|'scriptLineId'|'characterId'|'text'>){
  const series=currentSeriesId(db.raw);
  const id=cue.shotTrackId,original=id?db.raw.prepare('SELECT t.shot_id FROM audio_tracks t JOIN shots s ON s.id=t.shot_id WHERE s.series_id=? AND t.id=?').get(series,id):undefined;
  if(!cue.scriptLineId && (!cue.characterId || !cue.text?.trim()))return [];
  const rows=db.raw.prepare(`SELECT t.id,t.shot_id,t.label,t.text_or_prompt,t.character_id,t.voice_id,t.provider,t.duration_sec,t.audio_url,t.created_at
    FROM audio_tracks t JOIN shots s ON s.id=t.shot_id WHERE s.series_id=? AND t.kind='dialogue'
    AND ((? IS NOT NULL AND t.script_line_id=?) OR (? IS NULL AND t.character_id=? AND trim(t.text_or_prompt)=? AND (? IS NULL OR t.shot_id=?)))
    ORDER BY t.created_at DESC LIMIT 100`)
    .all(series,cue.scriptLineId ?? null,cue.scriptLineId ?? null,cue.scriptLineId ?? null,cue.characterId ?? null,cue.text?.trim() ?? '',original?.shot_id ?? null,original?.shot_id ?? null);
  return rows.map(t=>({trackId:String(t.id),shotId:String(t.shot_id),label:String(t.label),text:String(t.text_or_prompt),characterId:t.character_id?String(t.character_id):null,
    voiceId:t.voice_id?String(t.voice_id):null,provider:String(t.provider),durationSeconds:Number(t.duration_sec),
    path:String(t.audio_url).replace(/^\//,''),createdAt:Number(t.created_at),selected:t.id===id}));
}
async function fitVoice(next:AudioCue,seconds:number){
  const target=samples(seconds),duration=target/sampleRate;
  if(target===samples(next.sourceDuration))return next;
  const tempo=next.sourceDuration/duration;
  if(tempo<.5 || tempo>2)throw Error('Fitting this recording requires a speed outside 0.5–2×. Choose recorded timing or a closer take.');
  const source=await sourcePath(next.path,'audio'),stat=await fs.stat(source);
  const key=createHash('sha256').update(JSON.stringify([source,stat.size,stat.mtimeMs,target])).digest('hex');
  const folder='assets/edit-media/voice-fits',file=folder+'/'+key+'.wav';
  if(!(await fs.stat(file).catch(()=>null))?.size){
    await fs.mkdir(folder,{recursive:true});const tmp=path.join(folder,'.'+randomUUID()+'.wav');
    try{
      await runFfmpeg(['-v','error','-nostdin',...audioInput,'-i',source,'-map','0:a:0','-af',
        'aresample=48000,atempo='+tempo+',apad,atrim=end_sample='+target,'-c:a','pcm_f32le',tmp]);
      // Publish complete samples atomically even if another client fits the same take.
      try{await fs.link(tmp,file);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    }finally{await fs.rm(tmp,{force:true});}
  }
  return {...next,path:file,sourceDuration:duration,sourceIn:0,sourceOut:duration,length:duration};
}
export async function swapDialogueTake(old:AudioCue,next:AudioCue,fitSlot=false):Promise<AudioCue>{
  if(old.role!=='dialogue' || next.role!=='dialogue')throw Error('Choose a dialogue cue and dialogue take.');
  if(old.scriptLineId && next.scriptLineId && old.scriptLineId!==next.scriptLineId)throw Error('The take belongs to a different script line.');
  if(fitSlot)next=await fitVoice(next,old.length);
  let gainPoints=old.gainPoints;
  if(gainPoints?.some(p=>p.at>next.length)){
    gainPoints=[...gainPoints.filter(p=>p.at<next.length),{at:next.length,gainDb:automationDb(gainPoints,next.length)}];
  }
  return {...next,id:old.id,at:old.at,gainPoints,scriptLineId:next.scriptLineId ?? old.scriptLineId,
    gainDb:old.gainDb,balance:old.balance,mute:old.mute,fadeWindow:old.fadeWindow,
    fadeInCurve:old.fadeInCurve,fadeOutCurve:old.fadeOutCurve,
    fadeIn:Math.min(old.fadeIn,next.length+(old.fadeWindow?.head ?? 0)+(old.fadeWindow?.tail ?? 0)),
    fadeOut:Math.min(old.fadeOut,next.length+(old.fadeWindow?.head ?? 0)+(old.fadeWindow?.tail ?? 0))};
}
