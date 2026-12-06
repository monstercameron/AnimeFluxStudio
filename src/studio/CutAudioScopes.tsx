import {useEffect,useRef,useState} from 'react';
import {trpc} from '../core/sqliteClient';
import {createClientLogger} from '../core/clientLog';
import type {Sequence} from '../core/sequence';
import {stemNames,stemRoles,type StemRole} from '../core/sequenceAudio';

const log=createClientLogger('video-editor');

type Reading=Awaited<ReturnType<typeof trpc.analyzeAudio.query>>;
const level=(value:number|null)=>value===null?'−∞':value.toFixed(1);
type ScopeProps={sequence?:Sequence;path:string;start:number;end?:number;cursor:number;muted:boolean;seek:(time:number)=>void;
  markers:{id:string;label:string;time:number}[];mark?:(time:number)=>void};
export function CutAudioScopes({sequence,path,start,end,cursor,muted,seek,markers,mark}:ScopeProps) {
  const [stem,setStem]=useState<StemRole|'mix'>('mix'),generation=useRef(0);
  const [data,setData]=useState<Reading>();
  const [loudness,setLoudness]=useState<Awaited<ReturnType<typeof trpc.episodeLoudness.mutate>>>();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{generation.current++;setData(undefined);setLoudness(undefined);setBusy(false);setError('');},[sequence,stem,path]);
  async function measure(){
    if(!sequence || !end)return;
    const startSeconds=Math.max(start,Math.min(cursor,end-1/sequence.fps)),request=++generation.current;
    setBusy(true);setError('');setLoudness(undefined);
    try{
      const next=await trpc.episodeLoudness.mutate({sequence,stem:stem==='mix'?undefined:stem,startSeconds,windowSeconds:Math.min(30,end-startSeconds)});
      if(alive.current && generation.current===request)setLoudness(next);
    }catch(e){if(alive.current && generation.current===request)setError(e instanceof Error?e.message:'Could not measure loudness.');}
    finally{if(alive.current && generation.current===request)setBusy(false);}
  }
  async function read(from:number) {
    setBusy(true);setError('');
    const request=++generation.current;
    try {
      const window={startSeconds:from,windowSeconds:Math.min(30,(end ?? Infinity)-from)};
      const result=sequence?await trpc.analyzeEpisodeMix.mutate({sequence,...window,stem:stem==='mix'?undefined:stem}):await trpc.analyzeAudio.query({path,...window});
      if(alive.current && request===generation.current)setData(result);
    }catch(e){log.error('audio.analyze.failed',e,{path,startSeconds:from});if(alive.current && request===generation.current)setError(e instanceof Error?e.message:'Could not read the audio.');}
    finally{if(alive.current && request===generation.current)setBusy(false);}
  }
  const here=data?.levels.find(l=>cursor>=l.startSeconds && cursor<l.endSeconds);
  const voice=data?.speechIntervals.some(s=>cursor>=s.startSeconds && cursor<s.endSeconds);
  const position=(db:number|null)=>Math.max(0,Math.min(100,((db ?? -60)+60)/60*100))+'%';
  return <section className="cut-tools cut-audio"><header><h2>Audio scopes</h2><div className="cut-actions">
    {sequence && <select aria-label="Scope audio bus" value={stem} onChange={e=>setStem(e.target.value as StemRole|'mix')}><option value="mix">Full episode mix</option>{stemRoles.map(r=><option key={r} value={r}>{stemNames[r]}</option>)}</select>}
    <button className="btn" disabled={busy} onClick={()=>void read(sequence?Math.max(start,Math.min(cursor,(end ?? Infinity)-1/sequence.fps)):start)}>Analyze audio</button>
    {sequence && <button className="btn" disabled={busy || !end} onClick={()=>void measure()}>Measure loudness</button>}</div></header>
    {busy && <p role="status">Measuring audio…</p>}
    {loudness && <p aria-label="Loudness reading">{loudness.startSeconds.toFixed(1)}–{loudness.endSeconds.toFixed(1)} s · {loudness.integratedLufs===null?'Below loudness gate':level(loudness.integratedLufs)+' LUFS integrated'} · {level(loudness.truePeakDbtp)} dBTP · {level(loudness.loudnessRangeLu)} LU range</p>}
    <p>{sequence?'Episode mix · from playhead':(muted?'Clip muted · ':'')+(path.startsWith('exports/sequences/') || path.startsWith('exports/.cut-preview/')?'File audio':'Source audio')+' · before monitor adjustments'}</p>
    {error && <p role="alert">{error}</p>}
    {data && (data.hasAudio?<><p>Peak <b>{level(data.peakDbfs)} dBFS</b> · RMS <b>{level(data.rmsDbfs)} dBFS</b> · {data.startSeconds.toFixed(2)}–{data.endSeconds.toFixed(2)} s</p>
      {data.channelCount===2 && <p>{data.channelLevels.map((m,i)=>(i?'Right':'Left')+' peak '+level(m.peakDbfs)+' / RMS '+level(m.rmsDbfs)+' dBFS').join(' · ')}</p>}
      <figure><figcaption>Waveform and spectrogram · 0–8 kHz{mark?' · Click a hit to mark it.':''}</figcaption>
        <button type="button" className="cut-waveform" disabled={!mark} aria-label="Mark blade hit on waveform" onClick={e=>{
          if(!mark)return;
          const rect=e.currentTarget.getBoundingClientRect();
          const t=e.detail?data.startSeconds+Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width))*(data.endSeconds-data.startSeconds):
            Math.max(data.startSeconds,Math.min(cursor,data.endSeconds));
          seek(t);mark(t);
        }}>
          <img src={'data:image/png;base64,'+data.image} alt="Channel waveforms above the frequency spectrum. Time runs left to right."/>
          {markers.filter(m=>m.time>=data.startSeconds && m.time<data.endSeconds).map(m=><span key={m.id} className="cut-marker-pin" title={m.label}
            style={{left:(100*(m.time-data.startSeconds)/(data.endSeconds-data.startSeconds))+'%'}}/>)}
        </button>
      </figure>
      {mark && data.attacks.length>0 && <details><summary>Candidate audio hits · {data.attacks.length}</summary>
        <div className="cut-actions">{data.attacks.slice().sort((a,b)=>b.riseDb-a.riseDb).slice(0,8).sort((a,b)=>a.seconds-b.seconds).map(hit=>
          <button className="btn" key={hit.seconds} title={'Mark attack · '+hit.peakDbfs+' dBFS'} onClick={()=>{seek(hit.seconds);mark(hit.seconds);}}>
            {hit.seconds.toFixed(3)} s · +{hit.riseDb} dB</button>)}</div></details>}
      <p>{here?'At playhead: '+level(here.rmsDbfs)+' dBFS RMS · '+(voice?'Likely speech':'No speech detected'):'Playhead outside this window'}</p>
      {here && <div className="cut-levels" aria-label={'Audio level: RMS '+level(here.rmsDbfs)+', peak '+level(here.peakDbfs)+' dBFS'}>
        <div><b style={{width:position(here.rmsDbfs)}}/><i style={{left:position(here.peakDbfs)}}/></div>
        <small><span>−60</span><span>−40</span><span>−20</span><span>0 dBFS</span></small>
      </div>}
      <div className="cut-actions"><strong>Likely speech</strong>
        {data.speechIntervals.length?data.speechIntervals.map(s=><button key={s.startSeconds} className="btn" onClick={()=>seek(s.startSeconds)}>{s.startSeconds.toFixed(2)}–{s.endSeconds.toFixed(2)} s</button>):<span>None detected in this window</span>}
      </div>
      <div className="cut-actions">{data.startSeconds>start && <button className="btn" disabled={busy} onClick={()=>void read(Math.max(start,data.startSeconds-30))}>Previous window</button>}
        {data.nextStartSeconds!==null && data.nextStartSeconds<(end ?? Infinity)-.0001 && <button className="btn" disabled={busy} onClick={()=>void read(data.nextStartSeconds!)}>Next window</button>}</div>
    </>:<p>This file has no audio track.</p>)}
  </section>;
}
