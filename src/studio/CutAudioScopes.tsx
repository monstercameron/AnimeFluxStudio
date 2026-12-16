import {useEffect,useRef,useState} from 'react';
import {trpc} from '../core/sqliteClient';
import {createClientLogger} from '../core/clientLog';
import type {Sequence} from '../core/sequence';
import {stemNames,stemRoles,type StemRole} from '../core/sequenceAudio';

const log=createClientLogger('video-editor');

type Reading=Awaited<ReturnType<typeof trpc.analyzeAudio.query>>;
type LoudnessReading=Awaited<ReturnType<typeof trpc.episodeLoudness.mutate>>;
type BeatReading=Awaited<ReturnType<typeof trpc.detectAudioBeats.query>>;
type SilenceReading=Awaited<ReturnType<typeof trpc.detectAudioSilences.query>>;
const level=(value:number|null)=>value===null?'−∞':value.toFixed(2);
const sec=(value:number)=>value.toFixed(3);
const khz=(hz:number)=>{const k=hz/1000;return Number.isInteger(k)?String(k):k.toFixed(1);};
type ScopeProps={sequence?:Sequence;path:string;start:number;end?:number;cursor:number;muted:boolean;seek:(time:number)=>void;
  markers:{id:string;label:string;time:number}[];mark?:(time:number)=>void};
export function CutAudioScopes({sequence,path,start,end,cursor,muted,seek,markers,mark}:ScopeProps) {
  const [stem,setStem]=useState<StemRole|'mix'>('mix'),generation=useRef(0);
  const [maxFreqHz,setMaxFreqHz]=useState<20000|8000>(20000);
  const [data,setData]=useState<Reading>();
  const [loudness,setLoudness]=useState<LoudnessReading>();
  const [beats,setBeats]=useState<BeatReading>();
  const [silences,setSilences]=useState<SilenceReading>();
  const [busyLabel,setBusyLabel]=useState(''),[error,setError]=useState('');
  const busy=busyLabel!=='';
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{generation.current++;setData(undefined);setLoudness(undefined);setBeats(undefined);setSilences(undefined);setBusyLabel('');setError('');},[sequence,stem,path]);
  const windowStart=()=>sequence?Math.max(start,Math.min(cursor,(end ?? Infinity)-1/sequence.fps)):start;
  async function measure(){
    if(!sequence || !end)return;
    const startSeconds=windowStart(),request=++generation.current;
    setBusyLabel('Measuring loudness…');setError('');setLoudness(undefined);
    try{
      const next=await trpc.episodeLoudness.mutate({sequence,stem:stem==='mix'?undefined:stem,startSeconds,windowSeconds:Math.min(30,end-startSeconds)});
      if(alive.current && generation.current===request)setLoudness(next);
    }catch(e){if(alive.current && generation.current===request)setError(e instanceof Error?e.message:'Could not measure loudness.');}
    finally{if(alive.current && generation.current===request)setBusyLabel('');}
  }
  async function read(from:number) {
    if(sequence && !end)return;
    setBusyLabel('Measuring audio…');setError('');
    const request=++generation.current;
    try {
      const window={startSeconds:from,windowSeconds:Math.min(30,Math.max(0.05,(end ?? Infinity)-from)),maxFreqHz,width:1280};
      const result=sequence?await trpc.analyzeEpisodeMix.mutate({sequence,...window,stem:stem==='mix'?undefined:stem}):await trpc.analyzeAudio.query({path,...window});
      if(alive.current && request===generation.current)setData(result);
    }catch(e){log.error('audio.analyze.failed',e,{path,startSeconds:from,maxFreqHz});if(alive.current && request===generation.current)setError(e instanceof Error?e.message:'Could not read the audio.');}
    finally{if(alive.current && request===generation.current)setBusyLabel('');}
  }
  async function detectBeats() {
    if(sequence && !end)return;
    const startSeconds=windowStart(),request=++generation.current;
    const windowSeconds=Math.min(60,Math.max(0.05,(end ?? Infinity)-startSeconds));
    setBusyLabel('Detecting beats…');setError('');setBeats(undefined);
    try {
      const result=sequence
        ?await trpc.detectEpisodeAudioBeats.mutate({sequence,stem:stem==='mix'?undefined:stem,startSeconds,windowSeconds,fps:sequence.fps})
        :await trpc.detectAudioBeats.query({path,startSeconds,windowSeconds});
      if(alive.current && request===generation.current)setBeats(result);
    }catch(e){log.error('audio.beats.failed',e,{path,startSeconds});if(alive.current && request===generation.current)setError(e instanceof Error?e.message:'Could not detect beats.');}
    finally{if(alive.current && request===generation.current)setBusyLabel('');}
  }
  async function detectSilences() {
    if(sequence && !end)return;
    const startSeconds=windowStart(),request=++generation.current;
    const windowSeconds=Math.min(120,Math.max(0.05,(end ?? Infinity)-startSeconds));
    setBusyLabel('Detecting silences…');setError('');setSilences(undefined);
    try {
      const result=sequence
        ?await trpc.detectEpisodeAudioSilences.mutate({sequence,stem:stem==='mix'?undefined:stem,startSeconds,windowSeconds})
        :await trpc.detectAudioSilences.query({path,startSeconds,windowSeconds});
      if(alive.current && request===generation.current)setSilences(result);
    }catch(e){log.error('audio.silences.failed',e,{path,startSeconds});if(alive.current && request===generation.current)setError(e instanceof Error?e.message:'Could not detect silences.');}
    finally{if(alive.current && request===generation.current)setBusyLabel('');}
  }
  const here=data?.levels.find(l=>cursor>=l.startSeconds && cursor<l.endSeconds);
  const voice=data?.speechIntervals.some(s=>cursor>=s.startSeconds && cursor<s.endSeconds);
  const position=(db:number|null)=>Math.max(0,Math.min(100,((db ?? -60)+60)/60*100))+'%';
  const noSequenceRange=!!sequence && !end;
  return <section className="cut-tools cut-audio"><header><h2>Audio scopes</h2><div className="cut-actions">
    {sequence && <select aria-label="Scope audio bus" value={stem} onChange={e=>setStem(e.target.value as StemRole|'mix')}><option value="mix">Full episode mix</option>{stemRoles.map(r=><option key={r} value={r}>{stemNames[r]}</option>)}</select>}
    <select aria-label="Spectrogram range" value={maxFreqHz} onChange={e=>setMaxFreqHz(Number(e.target.value) as 20000|8000)}>
      <option value={20000}>Full band 0–20 kHz</option>
      <option value={8000}>Voice focus 0–8 kHz</option>
    </select>
    <button type="button" className="btn" disabled={busy || noSequenceRange} onClick={()=>void read(windowStart())}>Analyze audio</button>
    {sequence && <button type="button" className="btn" disabled={busy || !end} onClick={()=>void measure()}>Measure loudness</button>}
    <button type="button" className="btn" disabled={busy || noSequenceRange} onClick={()=>void detectBeats()}>Detect beats (BPM)</button>
    <button type="button" className="btn" disabled={busy || noSequenceRange} onClick={()=>void detectSilences()}>Detect silences</button>
  </div></header>
    {busy && <p role="status">{busyLabel}</p>}
    {loudness && <p aria-label="Loudness reading">{sec(loudness.startSeconds)}–{sec(loudness.endSeconds)} s · {loudness.integratedLufs===null?'Below loudness gate':level(loudness.integratedLufs)+' LUFS integrated'} · {level(loudness.truePeakDbtp)} dBTP · {level(loudness.loudnessRangeLu)} LU range</p>}
    <p>{sequence?'Episode mix · from playhead':(muted?'Clip muted · ':'')+(path.startsWith('exports/sequences/') || path.startsWith('exports/.cut-preview/')?'File audio':'Source audio')+' · before monitor adjustments'}</p>
    {error && <p role="alert">{error}</p>}
    {beats && (beats.hasAudio?(beats.bpm>0 && beats.beats.length>0?<div className="cut-beats">
      <p aria-label="Beat detection">Tempo <b>{beats.bpm.toFixed(2)} BPM</b> · Confidence <b>{(beats.confidence*100).toFixed(1)}%</b> · {beats.beats.length} beats ({beats.downbeats.length} downbeats) · {sec(beats.startSeconds)}–{sec(beats.endSeconds)} s · {khz(beats.sampleRateHz)} kHz</p>
      <details open><summary>Detected beats · {beats.beats.length}{mark?' (click to seek & mark)':' (click to seek)'}</summary>
        <div className="cut-actions">{beats.beats.slice(0,64).map((b,i)=>
          <button type="button" className="btn" key={`${b.seconds}-${i}`}
            title={(b.isDownbeat?'Downbeat':'Beat')+' · '+sec(b.seconds)+' s'+(b.frame!==undefined?' · f'+b.frame:'')+(mark?' · Click to seek & mark':' · Click to seek')}
            onClick={()=>{seek(b.seconds);mark?.(b.seconds);}}>
            {b.isDownbeat?<strong>★ {sec(b.seconds)} s</strong>:`${sec(b.seconds)} s`}
          </button>)}
          {beats.beats.length>64 && <small>+{beats.beats.length-64} more</small>}
        </div>
      </details>
    </div>:<p aria-label="Beat detection">No clear tempo detected · {sec(beats.startSeconds)}–{sec(beats.endSeconds)} s · {khz(beats.sampleRateHz)} kHz</p>):<p>This file has no audio track for beat detection.</p>)}
    {silences && (silences.hasAudio?<div className="cut-silences">
      <p aria-label="Silence detection">Silences <b>{silences.silences.length}</b> · Active spans <b>{silences.activeSpans.length}</b> · Split points <b>{silences.splitPoints.length}</b> · ≤ {level(silences.noiseDb)} dBFS (≥ {sec(silences.minDurationSec)} s) · {sec(silences.startSeconds)}–{sec(silences.endSeconds)} s · {khz(silences.sampleRateHz)} kHz</p>
      <div className="cut-actions"><strong>Split points</strong>
        {silences.splitPoints.length?<>
          {silences.splitPoints.slice(0,48).map((t,i)=>
            <button type="button" className="btn" key={`${t}-${i}`} title={'Seek to split point · '+sec(t)+' s'} onClick={()=>seek(t)}>
              {sec(t)} s
            </button>)}
          {silences.splitPoints.length>48 && <small>+{silences.splitPoints.length-48} more</small>}
        </>:<span>No interior split points detected in this window</span>}
      </div>
      {silences.activeSpans.length>0 && <details><summary>Active spans · {silences.activeSpans.length}</summary>
        <div className="cut-actions">{silences.activeSpans.slice(0,48).map((s,i)=>
          <button type="button" className="btn" key={`${s.startSeconds}-${i}`} onClick={()=>seek(s.startSeconds)}>
            {sec(s.startSeconds)}–{sec(s.endSeconds)} s
          </button>)}
          {silences.activeSpans.length>48 && <small>+{silences.activeSpans.length-48} more</small>}
        </div>
      </details>}
    </div>:<p>This file has no audio track for silence detection.</p>)}
    {data && (data.hasAudio?<><p>Peak <b>{level(data.peakDbfs)} dBFS</b> · RMS <b>{level(data.rmsDbfs)} dBFS</b> · {sec(data.startSeconds)}–{sec(data.endSeconds)} s · {khz(data.sampleRateHz)} kHz</p>
      {data.channelCount===2 && <p>{data.channelLevels.map((m,i)=>(i?'Right':'Left')+' peak '+level(m.peakDbfs)+' / RMS '+level(m.rmsDbfs)+' dBFS').join(' · ')}</p>}
      <figure><figcaption>Waveform and spectrogram · 0–{khz(data.maxFreqHz)} kHz · {khz(data.sampleRateHz)} kHz{mark?' · Click a hit to mark it.':''}</figcaption>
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
          <button type="button" className="btn" key={hit.seconds} title={'Mark attack · '+hit.peakDbfs.toFixed(2)+' dBFS'} onClick={()=>{seek(hit.seconds);mark(hit.seconds);}}>
            {sec(hit.seconds)} s · +{hit.riseDb.toFixed(2)} dB</button>)}</div></details>}
      <p>{here?'At playhead: '+level(here.rmsDbfs)+' dBFS RMS · '+(voice?'Likely speech':'No speech detected'):'Playhead outside this window'}</p>
      {here && <div className="cut-levels" aria-label={'Audio level: RMS '+level(here.rmsDbfs)+', peak '+level(here.peakDbfs)+' dBFS'}>
        <div><b style={{width:position(here.rmsDbfs)}}/><i style={{left:position(here.peakDbfs)}}/></div>
        <small><span>−60</span><span>−40</span><span>−20</span><span>0 dBFS</span></small>
      </div>}
      <div className="cut-actions"><strong>Likely speech</strong>
        {data.speechIntervals.length?data.speechIntervals.map(s=><button type="button" key={s.startSeconds} className="btn" onClick={()=>seek(s.startSeconds)}>{sec(s.startSeconds)}–{sec(s.endSeconds)} s</button>):<span>None detected in this window</span>}
      </div>
      <div className="cut-actions">{data.startSeconds>start && <button type="button" className="btn" disabled={busy} onClick={()=>void read(Math.max(start,data.startSeconds-30))}>Previous window</button>}
        {data.nextStartSeconds!==null && data.nextStartSeconds<(end ?? Infinity)-.0001 && <button type="button" className="btn" disabled={busy} onClick={()=>void read(data.nextStartSeconds!)}>Next window</button>}</div>
    </>:<p>This file has no audio track.</p>)}
  </section>;
}
