import {useEffect,useState} from 'react';
import {trpc} from '../core/sqliteClient';
import {stemNames} from '../core/sequenceAudio';
import {deliveryNames} from '../core/delivery';
import {DialogueBalance} from './DialogueBalance';

type Job=Awaited<ReturnType<typeof trpc.getSequenceExport.query>>;
export function CutExports({started,review,cutId,revision,reviewRange}:{started?:Job;review:(job:Job)=>void;cutId?:string;revision?:number;reviewRange:(a:number,b:number)=>void}){
  const [jobs,setJobs]=useState<Job[]>([]),[open,setOpen]=useState(false),[error,setError]=useState('');
  const [allCuts,setAllCuts]=useState(false);
  useEffect(()=>{if(started)setOpen(true);},[started]);
  useEffect(()=>{
    let active=true,pending=false;
    const read=async()=>{
      if(pending)return;pending=true;
      try{const batch=await trpc.listSequenceExports.query(allCuts?undefined:{cutId:cutId ?? null});if(active){setJobs(batch);setError('');}}
      catch(e){if(active)setError(e instanceof Error?e.message:'Could not load exports.');}
      finally{pending=false;}
    };
    void read();const timer=open?window.setInterval(read,2000):undefined;
    return ()=>{active=false;window.clearInterval(timer);};
  },[open,started,allCuts,cutId]);
  return <details className="cut-deliveries" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Export history {jobs.some(j=>j.status==='running' || j.status==='queued')?'· rendering':''}</summary>
    <label><input type="checkbox" checked={allCuts} onChange={e=>setAllCuts(e.target.checked)}/> Show all cuts in this series</label>
    {!jobs.length && !error && <p>No exports for this selection.</p>}
    {open && revision!==undefined && <DialogueBalance jobs={jobs} cutId={cutId} revision={revision} review={reviewRange}/>}
    {error && <p role="alert">{error}</p>}
    {jobs.map(j=><div key={j.jobId} className="cut-delivery"><span><b>{j.title}</b><small>{j.settings.stem?stemNames[j.settings.stem]+' WAV':j.settings.mode==='export'?'MP4':'Preview'} · {j.status}{j.settings.range?' · frames '+j.settings.range.startFrame+'–'+(j.settings.range.endFrame-1):''}{j.revision!==null?' · v'+j.revision:''}</small></span>
      {j.encoder && <small>{j.settings.deliveryPreset?deliveryNames[j.settings.deliveryPreset]+' · ':''}{j.encoder.endsWith('_nvenc')?'NVIDIA NVENC':'CPU'}</small>}
      {j.masteringReport?.after && <small>{j.masteringReport.after.integratedLufs ?? 'Below gate'} LUFS · {j.masteringReport.after.truePeakDbtp ?? '−∞'} dBTP</small>}
      {j.status==='failed' && <small role="alert">{j.error}</small>}
      {['running','queued','cancelling'].includes(j.status) && <><progress max={j.totalFrames} value={j.completedFrames} aria-label={'Render progress for '+j.title}/>
        <small>{Math.floor(100*j.completedFrames/j.totalFrames)}% · {j.stage}</small>
        {j.status!=='cancelling' && <button className="btn" onClick={()=>void trpc.cancelSequenceExport.mutate(j.jobId).then(next=>setJobs(rows=>rows.map(row=>row.jobId===j.jobId?next:row))).catch(e=>setError(e.message))}>Cancel export</button>}</>}
      {j.url && <>{!j.settings.stem && <button className="btn" onClick={()=>review(j)}>Review video</button>}
        {j.settings.stem && <audio controls preload="none" aria-label={'Audition '+stemNames[j.settings.stem]} src={j.url}/>}
        <a className="btn" href={j.url} download={j.name ?? true}>Download</a></>}
    </div>)}</details>;
}
