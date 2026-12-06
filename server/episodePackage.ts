import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {clipFrames,clipName,sequenceSchema,type Sequence} from '../src/core/sequence';
import {captionDocument} from '../src/core/captions';
import {sourcePath,probeMedia} from './sequenceMedia';
import {insertEpisodeCut} from './sequence';
import {preflightEpisode} from './episodePreflight';
import {currentSeriesId} from './series';

type MediaKind='video'|'image'|'audio';
function mediaOf(s:Sequence){
  const items=new Map<string,MediaKind>();
  s.clips.forEach(c=>items.set(c.path,'video'));
  s.audioCues.forEach(c=>items.set(c.path,'audio'));
  s.layers.forEach(l=>{if(l.kind==='image')items.set(l.path,'image');});
  return items;
}
function remap(s:Sequence,paths:Map<string,string>):Sequence{
  const media=(p:string)=>{const dest=paths.get(p);if(!dest)throw Error('Unmapped media: '+p);return dest;};
  return {...s,clips:s.clips.map(c=>({...c,path:media(c.path)})),audioCues:s.audioCues.map(c=>({...c,path:media(c.path)})),
    layers:s.layers.map(l=>l.kind==='image'?{...l,path:media(l.path)}:l)};
}
export function episodeDocuments(s:Sequence){
  const total=s.clips.reduce((n,c)=>n+clipFrames(c,s.fps),0);
  const cell=(s:unknown)=>{const text=String(s ?? '');return '"'+(/^[=+@\-\t\r]/.test(text)?"'":'')+text.replace(/"/g,'""')+'"';};
  const rows=[['Track','Label','Timeline start (s)','Duration (s)','Source in (s)','Source out (s)','File','Character','Line','Take','Dialogue'],
    ...s.audioCues.slice().sort((a,b)=>a.at-b.at).map(c=>[c.role,c.label,c.at,c.length,c.sourceIn,c.sourceOut,c.path,c.characterId,c.scriptLineId,c.shotTrackId,c.text])];
  return {srt:captionDocument(s.layers,s.fps,total,false),vtt:captionDocument(s.layers,s.fps,total,true),cueSheet:rows.map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n'};
}
const packageSchema=z.object({format:z.literal('anime-studio-episode'),version:z.literal(1),sequence:sequenceSchema});
export async function exportEpisodePackage(s:Sequence,revision:number){
  const report=await preflightEpisode(s);if(!report.ready)throw Error(report.issues.find(i=>i.severity==='error')!.message);
  const id=randomUUID(),base=path.resolve('exports','episode-packages'),work=path.join(base,'.writing-'+id);
  const folder=(s.name.replace(/[^\p{L}\p{N}_-]/gu,'-').slice(0,60) || 'Episode')+'-'+id;
  const dest=path.join(base,folder);await fs.mkdir(path.join(work,'media'),{recursive:true});
  try{
    const paths=new Map<string,string>();
    for(const [relative,kind] of mediaOf(s)){
      const safe=clipName(relative).replace(/[^\p{L}\p{N} ._-]/gu,'_').slice(-125);
      const local='media/'+String(paths.size+1).padStart(4,'0')+'-'+safe;
      await fs.copyFile(await sourcePath(relative,kind),path.join(work,local));paths.set(relative,local);
    }
    const sequence=remap(s,paths),docs=episodeDocuments(sequence);
    await fs.writeFile(path.join(work,'episode.animecut.json'),JSON.stringify({format:'anime-studio-episode',version:1,sourceRevision:revision,sequence},null,2));
    await fs.writeFile(path.join(work,'captions.srt'),docs.srt);await fs.writeFile(path.join(work,'captions.vtt'),docs.vtt);
    await fs.writeFile(path.join(work,'sound-cues.csv'),'\uFEFF'+docs.cueSheet);
    await fs.rename(work,dest);
    return {folder:dest,manifestPath:path.join(dest,'episode.animecut.json'),mediaFiles:paths.size,revision};
  }finally{await fs.rm(work,{recursive:true,force:true});}
}
export async function importEpisodePackage(db:DatabaseSync,manifestPath:string,name?:string,episodeId?:string){
  if(!path.isAbsolute(manifestPath))throw Error('Select the absolute path to the episode manifest.');
  const file=await fs.realpath(manifestPath),base=path.dirname(file),stat=await fs.stat(file);
  if(!stat.isFile() || stat.size>64*1024*1024)throw Error('Choose a readable episode manifest under 64 MiB.');
  const {sequence}=packageSchema.parse(JSON.parse(await fs.readFile(file,'utf8'))),id=randomUUID();
  const parent=path.resolve('assets','episode-media'),work=path.join(parent,'.import-'+id),final=path.join(parent,id);
  await fs.mkdir(work,{recursive:true});let moved=false,committed=false;
  try{
    const paths=new Map<string,string>(),series=currentSeriesId(db);
    for(const [relative,kind] of mediaOf(sequence)){
      if(!/^media\/[\p{L}\p{N} _.-]+$/u.test(relative))throw Error('Package media must be directly inside its media folder.');
      const source=await fs.realpath(path.join(base,relative)),within=path.relative(base,source);
      if(within==='..' || within.startsWith('..'+path.sep) || path.isAbsolute(within))throw Error('Referenced media is outside the package.');
      const basename=path.basename(relative),target=path.join(work,basename);
      await fs.copyFile(source,target);
      if(kind!=='image')await probeMedia(target,kind);
      paths.set(relative,'assets/episode-media/'+id+'/'+basename);
    }
    const next=remap(sequence,paths);next.name=name ?? next.name;
    await fs.rename(work,final);moved=true;
    const report=await preflightEpisode(next);if(!report.ready)throw Error(report.issues.find(i=>i.severity==='error')!.message);
    for(const clip of next.clips){
      if(clip.sceneId && !db.prepare('SELECT 1 FROM scenes WHERE id=? AND series_id=?').get(clip.sceneId,series))delete clip.sceneId;
      if(clip.shotId && !db.prepare('SELECT 1 FROM shots WHERE id=? AND series_id=?').get(clip.shotId,series))delete clip.shotId;
    }
    for(const c of next.audioCues){
      if(c.scriptLineId && !db.prepare('SELECT 1 FROM script_lines l JOIN scenes s ON l.scene_id=s.id WHERE l.id=? AND s.series_id=?').get(c.scriptLineId,series))delete c.scriptLineId;
      if(c.shotTrackId && !db.prepare('SELECT 1 FROM audio_tracks t JOIN shots s ON t.shot_id=s.id WHERE t.id=? AND s.series_id=?').get(c.shotTrackId,series))delete c.shotTrackId;
    }
    const cut=insertEpisodeCut(db,next,episodeId);committed=true;return {...cut,mediaFiles:paths.size};
  }finally{await fs.rm(work,{recursive:true,force:true});if(moved && !committed)await fs.rm(final,{recursive:true,force:true});}
}
