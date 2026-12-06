import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {clipFrames,type Sequence} from '../src/core/sequence';
import {stemRoles} from '../src/core/sequenceAudio';
import {renderRange} from './episodeRender';
import {deliverySchema,masteringSchema} from '../src/core/delivery';
import type {MasteringReport} from './episodeMastering';
import {currentSeriesId} from './series';
import type {AnimeBonesDB} from './db';

export const exportSettings=z.object({mode:z.enum(['preview','export']).default('export'),range:renderRange.optional(),encoder:z.enum(['auto','nvenc','cpu']).optional(),deliveryPreset:deliverySchema.optional(),
  mastering:masteringSchema.nullable().optional(),
  stem:z.enum(['mix',...stemRoles]).optional().describe('Write a 48 kHz float WAV. music_effects combines score and FX for dubbing, with the saved automation and ducking.')});
type Settings=z.infer<typeof exportSettings>;
const statuses=['queued','running','cancelling','cancelled','complete','failed'] as const;
type Status=typeof statuses[number];
type JobRow={id:string;series_id:string;cut_id:string|null;source_fps:number|null;source_ratio:string|null;revision:number|null;name:string;settings:string;encoded_with:string|null;mastering_report:string|null;status:Status;stage:string;frames:number;total:number;
  created_at:string;updated_at:string;pid:number|null;url:string|null;output_name:string|null;error:string|null};
const fields='id,series_id,cut_id,source_fps,source_ratio,revision,name,settings,encoded_with,mastering_report,status,stage,frames,total,created_at,updated_at,pid,url,output_name,error';
function ensureTable(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS sequence_export_jobs (
    id TEXT PRIMARY KEY,series_id TEXT NOT NULL,revision INTEGER,name TEXT NOT NULL,settings TEXT NOT NULL,
    status TEXT NOT NULL,stage TEXT NOT NULL,frames INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL,
    created_at TEXT NOT NULL,updated_at TEXT NOT NULL,pid INTEGER,url TEXT,output_name TEXT,error TEXT,snapshot TEXT
  ); CREATE INDEX IF NOT EXISTS sequence_exports_by_series ON sequence_export_jobs(series_id,created_at)`);
  const columns=new Set(db.prepare('PRAGMA table_info(sequence_export_jobs)').all().map(r=>r.name));
  for(const [name,type] of Object.entries({encoded_with:'TEXT',mastering_report:'TEXT',cut_id:'TEXT',source_ratio:'TEXT',source_fps:'REAL'})){
    if(!columns.has(name))try{db.exec('ALTER TABLE sequence_export_jobs ADD COLUMN '+name+' '+type);}catch(e){if(!String(e).includes('duplicate column'))throw e;}
  }
}
function view(row:JobRow) {
  return {jobId:row.id,seriesId:row.series_id,cutId:row.cut_id,sourceFps:row.source_fps,sourceRatio:row.source_ratio,revision:row.revision,title:row.name,settings:JSON.parse(row.settings) as Settings,
    status:row.status,stage:row.stage,encoder:row.encoded_with,completedFrames:row.frames,totalFrames:row.total,createdAt:row.created_at,updatedAt:row.updated_at,
    url:row.url,path:row.url?decodeURIComponent(row.url.slice(1)):null,name:row.output_name,error:row.error,
    masteringReport:row.mastering_report?JSON.parse(row.mastering_report) as MasteringReport:null};
}
function reconcile(db:DatabaseSync,row:JobRow) {
  if(!['queued','running','cancelling'].includes(row.status) || Date.now()-Date.parse(row.updated_at)<20000)return row;
  if(row.pid){try{process.kill(row.pid,0);return row;}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')return row;}}
  const status=row.status==='cancelling'?'cancelled':'failed',error=status==='failed'?'Export worker stopped. Start a new export from the saved cut.':null;
  const updated=new Date().toISOString();
  db.prepare('UPDATE sequence_export_jobs SET status=?,stage=?,error=?,snapshot=NULL,updated_at=? WHERE id=? AND updated_at=?')
    .run(status,status,error,updated,row.id,row.updated_at);
  return db.prepare('SELECT '+fields+' FROM sequence_export_jobs WHERE id=?').get(row.id) as JobRow;
}
export function getSequenceJob(db:DatabaseSync,id:string) {
  ensureTable(db);
  const row=db.prepare('SELECT '+fields+' FROM sequence_export_jobs WHERE series_id=? AND id=?').get(currentSeriesId(db),id) as JobRow|undefined;
  if(!row)throw Error('Export job was not found in this series.');
  return view(reconcile(db,row));
}
export function listSequenceJobs(db:DatabaseSync,limit:number,cutId?:string|null) {
  ensureTable(db);
  const filter=cutId===undefined?'':' AND source_fps IS NOT NULL AND cut_id IS ?';
  const args=cutId===undefined?[]:[cutId];
  const rows=db.prepare('SELECT '+fields+' FROM sequence_export_jobs WHERE series_id=?'+filter+' ORDER BY created_at DESC LIMIT ?').all(currentSeriesId(db),...args,limit) as JobRow[];
  return rows.map(row=>view(reconcile(db,row)));
}
export function cancelSequenceJob(db:DatabaseSync,id:string) {
  getSequenceJob(db,id);
  db.prepare("UPDATE sequence_export_jobs SET status='cancelling',updated_at=? WHERE id=? AND status IN ('queued','running')")
    .run(new Date().toISOString(),id);
  return getSequenceJob(db,id);
}
export async function startSequenceJob(db:AnimeBonesDB,seq:Sequence,revision:number|null,settings:Settings,source:'studio'|'mcp'='studio',cutId?:string) {
  const frames=seq.clips.reduce((total,c)=>total+clipFrames(c,seq.fps),0),range=settings.range;
  if(!frames || (range && range.endFrame>frames))throw Error('Choose a nonempty range within the picture timeline.');
  ensureTable(db.raw);
  settings={...settings,mastering:settings.stem && settings.stem!=='mix'?null:settings.mastering===undefined?seq.mastering:settings.mastering};
  if(!settings.stem)settings={...settings,deliveryPreset:settings.deliveryPreset ?? (settings.mode==='preview'?'mp4_h264':seq.deliveryPreset ?? 'mp4_h264')};
  const id=randomUUID(),now=new Date().toISOString(),series=currentSeriesId(db.raw);
  db.raw.prepare(`INSERT INTO sequence_export_jobs (id,series_id,cut_id,source_fps,source_ratio,revision,name,settings,status,stage,total,created_at,updated_at,snapshot)
    VALUES (?,?,?,?,?,?,?,?,'queued','queued',?,?,?,?)`).run(id,series,cutId ?? null,seq.fps,seq.ratio,revision,seq.name,JSON.stringify(settings),range?range.endFrame-range.startFrame:frames,now,now,JSON.stringify(seq));
  try {
    const req=createRequire(import.meta.url),worker=fileURLToPath(new URL('./sequenceExportWorker.ts',import.meta.url));
    const child=spawn(process.execPath,['--import',pathToFileURL(req.resolve('tsx')).href,worker,db.dbPath,id,source],
      {cwd:process.cwd(),detached:true,windowsHide:true,stdio:'ignore'});
    await new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('spawn',resolve);});
    db.raw.prepare('UPDATE sequence_export_jobs SET pid=? WHERE id=?').run(child.pid!,id);
    child.unref();
  }catch(e){
    db.raw.prepare("UPDATE sequence_export_jobs SET status='failed',stage='failed',error=?,snapshot=NULL WHERE id=?").run(String(e),id);
  }
  return getSequenceJob(db.raw,id);
}
