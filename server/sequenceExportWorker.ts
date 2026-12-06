import {DatabaseSync} from 'node:sqlite';
import {unlink} from 'node:fs/promises';
import {sequenceSchema} from '../src/core/sequence';
import {exportSettings} from './sequenceJobs';
import {renderSequenceWork} from './episodeRender';
import {runInSeries} from './series';
import {setJobSource,startJob,updateJob,useJobsDb} from './jobs';

async function work() {
  const [database,id,source]=process.argv.slice(2);
  const db=new DatabaseSync(database),controller=new AbortController();
  db.exec('PRAGMA busy_timeout=10000');
  useJobsDb(db);setJobSource(source==='mcp'?'mcp':'studio');
  let queueId='';
  const now=()=>new Date().toISOString();
  const status=()=>db.prepare('SELECT status FROM sequence_export_jobs WHERE id=?').get(id)?.status;
  const beat=()=>{if(status()==='cancelling')controller.abort();else db.prepare("UPDATE sequence_export_jobs SET updated_at=? WHERE id=? AND status='running'").run(now(),id);};
  const timer=setInterval(beat,750);
  try{
    const row=db.prepare('SELECT snapshot,settings,series_id FROM sequence_export_jobs WHERE id=?').get(id);
    if(!row)return;
    const claiming=db.prepare("UPDATE sequence_export_jobs SET status='running',pid=?,updated_at=? WHERE id=? AND status='queued'").run(process.pid,now(),id);
    if(!claiming.changes){if(status()==='cancelling')throw Error('Cancelled before start');return;}
    const seq=sequenceSchema.parse(JSON.parse(String(row.snapshot))),settings=exportSettings.parse(JSON.parse(String(row.settings)));
    queueId=runInSeries(String(row.series_id),()=>startJob({service:'ffmpeg',kind:'export',label:seq.name+(settings.stem?' · '+settings.stem+' WAV':' · MP4'),refId:id}));
    const update=db.prepare("UPDATE sequence_export_jobs SET stage=?,frames=?,updated_at=? WHERE id=? AND status='running'");
    const rendered=await renderSequenceWork(seq,settings.mode==='preview',{...settings,signal:controller.signal,
      progress:(frame,total,stage)=>{if(controller.signal.aborted)return;update.run(stage,frame,now(),id);
        updateJob(queueId,{progress:Math.min(.99,frame/total),detail:stage+' · '+frame+' / '+total+' frames'});}});
    const done=db.prepare("UPDATE sequence_export_jobs SET status='complete',stage='complete',frames=total,url=?,output_name=?,encoded_with=?,mastering_report=?,updated_at=?,snapshot=NULL WHERE id=? AND status='running'")
      .run(rendered.url,rendered.name,rendered.encoder,rendered.masteringReport?JSON.stringify(rendered.masteringReport):null,now(),id);
    if(!done.changes){await unlink(decodeURIComponent(rendered.url.slice(1)));throw Error('Cancelled during delivery');}
    updateJob(queueId,{status:'done',outputPath:decodeURIComponent(rendered.url.slice(1)),detail:''});
  }catch(e){
    const cancelled=status()==='cancelling',final=cancelled?'cancelled':'failed';
    if(queueId)updateJob(queueId,{status:final,error:cancelled?null:e instanceof Error?e.message:String(e)});
    db.prepare('UPDATE sequence_export_jobs SET status=?,stage=?,updated_at=?,snapshot=NULL,error=? WHERE id=?')
      .run(final,final,now(),cancelled?null:e instanceof Error?e.message:String(e),id);
  }finally{clearInterval(timer);db.close();}
}
// A failure before the job's own error handling (for example the database cannot be opened) must not vanish
work().catch((e) => {
  process.stderr.write(`sequence export worker failed: ${e instanceof Error ? e.message : String(e)}
`);
  process.exitCode = 1;
});
