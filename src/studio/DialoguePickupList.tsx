import {useEffect,useRef,useState,type MutableRefObject} from 'react';
import {VoiceRecorder} from './VoiceRecorder';
import {clipUrl,type Sequence} from '../core/sequence';
import {trpc} from '../core/sqliteClient';

const states={all:'All lines',needs_recording:'Needs recording',needs_placement:'Ready to place',stale_words:'Script changed',muted:'Muted',outside_picture:'Outside picture',in_cut:'In cut'} as const;
type Report=Awaited<ReturnType<typeof trpc.episodeDialogueReport.mutate>>;
type VoiceTake=Awaited<ReturnType<typeof trpc.lineVoiceTakes.query>>[number];
function LineRecordings({lineId,listOpen,owner,onImport,place}:{lineId:string;listOpen:boolean;owner:MutableRefObject<AbortController|null>;onImport:()=>void;place:(trackId:string)=>void}){
  const [open,setOpen]=useState(false),[takes,setTakes]=useState<VoiceTake[]>([]),[error,setError]=useState('');
  const [loading,setLoading]=useState(false),[importing,setImporting]=useState(false),[version,setVersion]=useState(0);
  const fileInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!open)return;
    let active=true;setLoading(true);setError('');
    void trpc.lineVoiceTakes.query({lineId}).then(rows=>{if(active)setTakes(rows);})
      .catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[open,lineId,version]);
  async function importFile(file:File){
    setError('');setImporting(true);
    try {
      const res=await fetch('/edit-import?kind=audio&name='+encodeURIComponent(file.name),{method:'POST',body:file});
      if(!res.ok)throw Error(await res.text());
      const media=await res.json();
      await trpc.importVoiceRecording.mutate({lineId,path:media.path,label:file.name.slice(0,140)});
      setVersion(n=>n+1);onImport();return true;
    } catch(e){setError(e instanceof Error?e.message:'Could not import recording.');return false;}
    finally{setImporting(false);}
  }
  async function chooseTake(trackId:string){
    setError('');setImporting(true);
    try{
      await trpc.chooseLineRecording.mutate({lineId,trackId,expectedCurrent:takes.find(t=>t.selected)?.trackId ?? null});
      onImport();
    }catch(e){setError(e instanceof Error?e.message:'Could not select this recording.');}
    finally{setImporting(false);setVersion(n=>n+1);}
  }
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>Line recordings</summary>
    <VoiceRecorder open={open && listOpen} owner={owner} save={importFile}/>
    <button className="btn" disabled={importing} onClick={()=>fileInput.current?.click()}>{importing?'Importing…':'Import recorded take'}</button>
    <input ref={fileInput} type="file" hidden accept="audio/*,.flac,.m4a" onChange={e=>{
      const file=e.target.files?.[0];e.target.value='';if(file)void importFile(file);}}/>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">Loading recordings…</p>}
    {!loading && !takes.length && !error && <p>No takes recorded.</p>}
    {takes.map(t=><div className="cut-take" key={t.trackId}><span><strong>{t.label}</strong>
      <small>{t.selected?'Current take':'Alternate'} · {t.durationSeconds.toFixed(2)} s</small></span>
      <audio controls preload="none" aria-label={'Audition '+t.label} src={clipUrl(t.path)}/>
      {!t.selected && <button className="btn" disabled={importing} onClick={()=>void chooseTake(t.trackId)}>Make current</button>}
      <button className="btn" onClick={()=>place(t.trackId)}>Place at playhead</button></div>)}
  </details>;
}
export function DialoguePickupList({seq,episodeId,review,place}:{seq:Sequence;episodeId:string;review:(from:number,to:number)=>void;place:(trackId:string)=>void}){
  const micOwner=useRef<AbortController|null>(null);
  const [open,setOpen]=useState(false),[state,setState]=useState<keyof typeof states>('all'),[offset,setOffset]=useState(0);
  const [report,setReport]=useState<Report>(),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
  useEffect(()=>{
    if(!open)return;
    let active=true;setError('');
    void trpc.episodeDialogueReport.mutate({episodeId,sequence:seq,state,offset,limit:12}).then(result=>{
      if(!active)return;
      if(offset && !result.lines.length){setOffset(0);return;}
      setReport(result);
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[open,seq,episodeId,state,offset,refresh]);
  return <details className="cut-pickups" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Dialogue pickup list</summary>
    <div className="cut-actions"><label>Show<select value={state} onChange={e=>{setState(e.target.value as keyof typeof states);setOffset(0);}}>
      {Object.entries(states).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <button className="btn" onClick={()=>setRefresh(n=>n+1)}>Refresh script</button></div>
    {error && <p role="alert">{error}</p>}
    {report && <>{!report.total && <p>No matching dialogue lines.</p>}
      {report.lines.map(l=><div key={l.lineId} className="cut-pickup"><div><strong>{l.sceneTitle}</strong><small>{states[l.state]}</small></div>
        <p>{l.characterId && <b>{l.characterId} · </b>}{l.text}</p>{l.direction && <small>{l.direction}</small>}
        {l.characterId && l.text.trim() && <LineRecordings lineId={l.lineId} listOpen={open} owner={micOwner} onImport={()=>setRefresh(n=>n+1)} place={place}/>}
        {l.placements.map(p=><button className="btn" key={p.cueId} onClick={()=>review(p.startFrame/seq.fps,p.endFrame/seq.fps)}>Play at {(p.startFrame/seq.fps).toFixed(2)} s</button>)}</div>)}
      {report.total>12 && <div className="cut-actions"><button className="btn" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-12))}>Previous</button>
        <span>{offset+1}–{offset+report.lines.length} of {report.total}</span>
        <button className="btn" disabled={report.nextOffset===null} onClick={()=>setOffset(report.nextOffset ?? 0)}>Next</button></div>}</>}
  </details>;
}
