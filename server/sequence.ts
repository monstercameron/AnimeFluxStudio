import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Readable} from 'node:stream';
import {assetFormat} from '../src/core/gallery';
import type {Sequence} from '../src/core/sequence';
import type {DatabaseSync} from 'node:sqlite';
import {blankSequence,sequenceSchema} from '../src/core/sequence';
import {currentSeriesId} from './series';
import {createLogger} from './logger';
import {sourcePath,probeMedia as probe} from './sequenceMedia';
export {sourcePath,inspectAudio} from './sequenceMedia';

const log=createLogger('sequence');

function cutTables(db:DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS video_sequences (series_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL)');
  db.exec(`CREATE TABLE IF NOT EXISTS episode_cuts (id TEXT PRIMARY KEY,series_id TEXT NOT NULL,episode_id TEXT,
    name TEXT NOT NULL,revision INTEGER NOT NULL,data TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS cuts_in_series ON episode_cuts(series_id,updated_at);
    CREATE TABLE IF NOT EXISTS cut_checkpoints (id TEXT PRIMARY KEY,series_id TEXT NOT NULL,cut_id TEXT NOT NULL,
    revision INTEGER NOT NULL,label TEXT NOT NULL,data TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS checkpoints_for_cut ON cut_checkpoints(series_id,cut_id,created_at)`);
}
export function loadCut(db:DatabaseSync,cutId?:string) {
  cutTables(db);
  if(cutId){
    const row=db.prepare('SELECT revision,data FROM episode_cuts WHERE id=? AND series_id=?').get(cutId,currentSeriesId(db));
    if(!row)throw Error('Episode cut was not found in this series.');
    return {revision:Number(row.revision),sequence:sequenceSchema.parse(JSON.parse(String(row.data)))};
  }
  const row=db.prepare('SELECT revision,data FROM video_sequences WHERE series_id=?').get(currentSeriesId(db));
  return row?{revision:Number(row.revision),sequence:sequenceSchema.parse(JSON.parse(String(row.data)))}:{revision:0,sequence:blankSequence()};
}
export function cutRevision(db:DatabaseSync,cutId?:string) {
  cutTables(db);
  const series=currentSeriesId(db);
  const row=cutId?db.prepare('SELECT revision FROM episode_cuts WHERE id=? AND series_id=?').get(cutId,series):
    db.prepare('SELECT revision FROM video_sequences WHERE series_id=?').get(series);
  if(cutId && !row)throw Error('Episode cut was not found in this series.');
  return Number(row?.revision ?? 0);
}
export function saveCut(db:DatabaseSync,revision:number,sequence:Sequence,cutId?:string) {
  const current=cutRevision(db,cutId);
  if(current!==revision) {log.warn('cut.conflict',{expected:revision,current});throw Error('This sequence changed in another window. Reload the saved sequence before saving again.');}
  const series=currentSeriesId(db), data=JSON.stringify(sequence);
  const result=cutId?db.prepare('UPDATE episode_cuts SET data=?,name=?,updated_at=?,revision=revision+1 WHERE id=? AND series_id=? AND revision=?')
    .run(data,sequence.name,new Date().toISOString(),cutId,series,revision):
    revision?db.prepare('UPDATE video_sequences SET data=?,revision=revision+1 WHERE series_id=? AND revision=?').run(data,series,revision):
    db.prepare('INSERT OR IGNORE INTO video_sequences VALUES (?,1,?)').run(series,data);
  if(!result.changes) {log.warn('cut.conflict',{seriesId:series,expected:revision});throw Error('The sequence changed. Reload before saving.');}
  log.info('cut.saved',{seriesId:series,revision:revision+1,clips:sequence.clips.length});
  return {revision:revision+1};
}

export function listEpisodeCuts(db:DatabaseSync) {
  const main=loadCut(db);
  const rows=db.prepare('SELECT id,name,episode_id,revision,updated_at FROM episode_cuts WHERE series_id=? ORDER BY updated_at DESC').all(currentSeriesId(db));
  return [{cutId:null as string|null,name:main.sequence.name,episodeId:null as string|null,revision:main.revision,updatedAt:null as string|null},
    ...rows.map(row=>({cutId:String(row.id),name:String(row.name),episodeId:row.episode_id?String(row.episode_id):null,revision:Number(row.revision),updatedAt:String(row.updated_at)}))];
}
export function createEpisodeCut(db:DatabaseSync,name:string,episodeId?:string,from?:{cutId?:string;revision:number}) {
  cutTables(db);
  const seed=from?loadCut(db,from.cutId):{sequence:blankSequence(),revision:0};
  if(from && from.revision!==seed.revision)throw Error('The source cut revision changed. Read it again before making a copy.');
  if(!episodeId && from?.cutId){
    const parent=db.prepare('SELECT episode_id FROM episode_cuts WHERE id=? AND series_id=?').get(from.cutId,currentSeriesId(db))?.episode_id;
    if(typeof parent==='string' && db.prepare('SELECT 1 FROM story_episodes WHERE id=? AND series_id=?').get(parent,currentSeriesId(db)))episodeId=parent;
  }
  return insertEpisodeCut(db,{...seed.sequence,name},episodeId);
}
export function insertEpisodeCut(db:DatabaseSync,sequence:Sequence,episodeId?:string) {
  cutTables(db);
  const series=currentSeriesId(db),cutId=randomUUID(),name=sequence.name;
  if(episodeId && !db.prepare('SELECT 1 FROM story_episodes WHERE id=? AND series_id=?').get(episodeId,series))throw Error('Unknown story episode in this series.');
  db.prepare('INSERT INTO episode_cuts(id,series_id,episode_id,name,revision,data,updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(cutId,series,episodeId ?? null,name,JSON.stringify(sequence),new Date().toISOString());
  return {cutId,name,episodeId:episodeId ?? null,revision:1};
}
export function checkpointCut(db:DatabaseSync,revision:number,label:string,cutId?:string) {
  const saved=loadCut(db,cutId);
  if(saved.revision!==revision)throw Error('Stale revision. Read the current cut before saving a checkpoint.');
  const id=randomUUID(),createdAt=new Date().toISOString();
  db.prepare('INSERT INTO cut_checkpoints VALUES(?,?,?,?,?,?,?)').run(id,currentSeriesId(db),cutId ?? '',revision,label,JSON.stringify(saved.sequence),createdAt);
  return {checkpointId:id,cutId:cutId ?? null,revision,label,createdAt};
}
export function listCheckpoints(db:DatabaseSync,cutId?:string) {
  cutTables(db);
  return db.prepare('SELECT id,revision,label,created_at FROM cut_checkpoints WHERE series_id=? AND cut_id=? ORDER BY created_at DESC')
    .all(currentSeriesId(db),cutId ?? '').map(r=>({checkpointId:String(r.id),revision:Number(r.revision),label:String(r.label),createdAt:String(r.created_at)}));
}
export function restoreCheckpoint(db:DatabaseSync,id:string,revision:number,cutId?:string) {
  cutTables(db);
  const row=db.prepare('SELECT data FROM cut_checkpoints WHERE id=? AND series_id=? AND cut_id=?').get(id,currentSeriesId(db),cutId ?? '');
  if(!row)throw Error('Checkpoint was not found for this cut.');
  return saveCut(db,revision,sequenceSchema.parse(JSON.parse(String(row.data))),cutId);
}

export async function inspectClip(relative:string) {
  const startedAt=Date.now();
  try {const media=await probe(await sourcePath(relative));log.info('clip.inspected',{path:relative,duration:media.duration,audio:media.audio,durationMs:Date.now()-startedAt});return media;}
  catch(err) {log.warn('clip.inspect_failed',{path:relative},err);throw err;}
}

export async function storeMedia(name:string,input:Readable,kind:'video'|'audio') {
  if(assetFormat(name)?.kind!==kind)throw Error('Choose a supported '+kind+' file.');
  const id=randomUUID(), dir=path.resolve('assets','edit-media'), safe=path.basename(name).replace(/[^\p{L}\p{N} ._-]/gu,'_').slice(-140);
  const tmp=path.join(dir,'.'+id+path.extname(safe));
  try {
    await fs.mkdir(dir,{recursive:true});
    const handle=await fs.open(tmp,'wx');
    await pipeline(input,handle.createWriteStream());
    const media=await probe(tmp,kind);
    await fs.rename(tmp,path.join(dir,id+'-'+safe));
    const bytes=await fs.stat(path.join(dir,id+'-'+safe)).then(s=>s.size,()=>0);
    log.info('clip.imported',{file:safe,bytes,duration:media.duration,audio:media.audio});
    return {path:'assets/edit-media/'+id+'-'+safe,...media};
  }
  finally {await fs.rm(tmp,{force:true}).catch((err)=>log.warn('clip.temp_cleanup_failed',{file:tmp},err));}
}
export const storeVideo=(name:string,input:Readable)=>storeMedia(name,input,'video');
export async function importClip(req:IncomingMessage,res:ServerResponse) {
  if(req.method!=='POST'){res.writeHead(405,{Allow:'POST'}).end();return;}
  const origin=req.headers.origin;
  // An unreadable Origin (a sandboxed frame sends "null") is refused like any other foreign page
  let originHost:string|null=null;
  if(origin){try{originHost=new URL(origin).host;}catch{originHost='';}}
  if (origin && originHost!==req.headers.host){log.warn('clip.import_refused',{reason:'cross-origin request'});res.writeHead(403).end();return;}
  const params=new URL(req.url || '/', 'http://localhost').searchParams,name=params.get('name') || '';
  const kind=params.get('kind')==='audio'?'audio':'video';
  try {const stored=await storeMedia(name,req,kind);res.writeHead(201,{'Content-Type':'application/json'}).end(JSON.stringify(stored));}
  catch (err) {log.error('clip.import_failed',err,{file:name});res.writeHead(400).end('Could not import this '+kind+' file. Check its format and available disk space.');}
}

export {renderSequence} from './episodeRender';
export {withMixWindow} from './sequenceMix';
