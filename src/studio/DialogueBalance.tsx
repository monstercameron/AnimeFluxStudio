import {useEffect,useState} from 'react';
import {trpc} from '../core/sqliteClient';
import {timecode} from '../core/sequence';

type Job=Awaited<ReturnType<typeof trpc.getSequenceExport.query>>;
type Reading=Awaited<ReturnType<typeof trpc.episodeDialogueBalance.mutate>>;
const statuses={all:'All placements',below_target:'Below target',above_target:'Meets target',silent_voice:'Below voice gate',background_silent:'Quiet background',muted:'Muted'};
export function DialogueBalance({jobs,cutId,revision,review}:{jobs:Job[];cutId?:string;revision:number;review:(a:number,b:number)=>void}){
  const [selected,setSelected]=useState(''),[margin,setMargin]=useState('6'),[filter,setFilter]=useState<keyof typeof statuses>('all');
  const [reading,setReading]=useState<Reading>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const current=jobs.filter(j=>j.status==='complete' && j.sourceFps && j.cutId===(cutId ?? null) && j.revision===revision);
  const pairs=current.filter(v=>v.settings.stem==='dialogue').flatMap(v=>{
    const b=current.find(j=>j.settings.stem==='music_effects' && j.totalFrames===v.totalFrames &&
      (j.settings.range?.startFrame ?? 0)===(v.settings.range?.startFrame ?? 0));
    return b?[{voice:v,bed:b}]:[];
  });
  const pair=pairs.find(p=>p.voice.jobId===selected) ?? pairs[0],voice=pair?.voice.jobId,bed=pair?.bed.jobId;
  const [offset,setOffset]=useState(0),[request,setRequest]=useState(0);
  useEffect(()=>{
    setReading(undefined);setError('');
    if(!voice || !bed || !request){setBusy(false);return;}
    const minimumMarginDb=Number(margin);
    if(!margin.trim() || !Number.isFinite(minimumMarginDb) || minimumMarginDb< -30 || minimumMarginDb>40){setBusy(false);return;}
    let active=true;setBusy(true);
    void trpc.episodeDialogueBalance.mutate({dialogueJobId:voice,backgroundJobId:bed,minimumMarginDb,status:filter,offset,limit:10})
      .then(r=>{if(active)setReading(r);}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[voice,bed,margin,filter,offset,request]);
  return <details><summary>Dialogue balance</summary>
    {!pair?<p>Export voice acting and music &amp; effects WAVs from the same saved cut and range to compare them.</p>:<>
      <div className="cut-actions">
        {pairs.length>1 && <label>Stem pair<select value={voice} onChange={e=>{setSelected(e.target.value);setOffset(0);setRequest(0);}}>
          {pairs.map(p=><option key={p.voice.jobId} value={p.voice.jobId}>{p.voice.settings.range?'Frames '+p.voice.settings.range.startFrame+'–'+(p.voice.settings.range.endFrame-1):'Whole cut'} · {new Date(p.voice.createdAt).toLocaleTimeString()}</option>)}</select></label>}
        <label>Target voice margin (dB)<input type="number" step=".5" min="-30" max="40" value={margin} onChange={e=>{setMargin(e.target.value);setOffset(0);setRequest(0);}}/></label>
        <label>Show<select aria-label="Dialogue balance status" value={filter} onChange={e=>{setFilter(e.target.value as keyof typeof statuses);setOffset(0);}}>
          {Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <button className="btn" disabled={busy || !margin.trim() || Number(margin)< -30 || Number(margin)>40} onClick={()=>setRequest(n=>n+1)}>Compare stems</button>
      </div>
      {busy && <p role="status">Measuring dialogue and background…</p>}
      {error && <p role="alert">{error}</p>}
      {reading && <><p>{reading.counts.below_target} below target · {reading.counts.silent_voice} below gate · {reading.counts.muted} muted</p>
        {reading.lines.map(l=><div className="cut-delivery" key={l.cueId}><span><b>{l.characterId?l.characterId+' · ':''}{l.label}</b>
          <small>{l.muted || l.marginDb===null?statuses[l.status]:Math.abs(l.marginDb)+' dB '+(l.marginDb<0?'below':'above')+' background'}{l.overlappingVoices.length?' · overlapping voices':''}</small></span>
          <button className="btn" onClick={()=>review(l.startFrame/reading.fps,l.endFrame/reading.fps)}>Review {timecode(l.startFrame/reading.fps,reading.fps)}</button></div>)}
        {reading.total>10 && <div className="cut-actions"><button className="btn" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-10))}>Previous lines</button>
          <span>{offset+1}–{offset+reading.lines.length} of {reading.total}</span><button className="btn" disabled={reading.nextOffset===null} onClick={()=>setOffset(reading.nextOffset ?? 0)}>Next lines</button></div>}</>}
    </>}
  </details>;
}
