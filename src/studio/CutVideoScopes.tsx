import {useEffect,useRef,useState} from 'react';
import {trpc} from '../core/sqliteClient';
import {createClientLogger} from '../core/clientLog';

const log=createClientLogger('video-editor');

type ScopeReading=Awaited<ReturnType<typeof trpc.analyzeVideoScopes.query>>;
type CutReading=Awaited<ReturnType<typeof trpc.detectVideoCuts.query>>;

type Props={
  path:string;
  cursor:number;
  seek:(time:number)=>void;
  mark?:(time:number)=>void;
};

export function CutVideoScopes({path,cursor,seek,mark}:Props) {
  const [scope,setScope]=useState<ScopeReading>();
  const [cuts,setCuts]=useState<CutReading>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const generation=useRef(0);
  const alive=useRef(true);

  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{generation.current++;setScope(undefined);setCuts(undefined);setBusy(false);setError('');},[path]);

  async function readScopes() {
    setBusy(true);setError('');
    const request=++generation.current;
    try {
      const next=await trpc.analyzeVideoScopes.query({path,atSec:Math.max(0,cursor),width:1280});
      if(alive.current && generation.current===request)setScope(next);
    }catch(e){
      log.error('video.scopes.failed',e,{path,atSec:cursor});
      if(alive.current && generation.current===request)setError(e instanceof Error?e.message:'Could not inspect video scopes.');
    }finally{
      if(alive.current && generation.current===request)setBusy(false);
    }
  }

  async function readCuts() {
    setBusy(true);setError('');
    const request=++generation.current;
    try {
      const next=await trpc.detectVideoCuts.query({path});
      if(alive.current && generation.current===request)setCuts(next);
    }catch(e){
      log.error('video.cuts.failed',e,{path});
      if(alive.current && generation.current===request)setError(e instanceof Error?e.message:'Could not detect video cuts.');
    }finally{
      if(alive.current && generation.current===request)setBusy(false);
    }
  }

  return <section className="cut-tools cut-audio">
    <header>
      <h2>Video scopes &amp; cuts</h2>
      <div className="cut-actions">
        <button className="btn" disabled={busy} onClick={()=>void readScopes()}>Analyze video scopes</button>
        <button className="btn" disabled={busy} onClick={()=>void readCuts()}>Detect cuts &amp; freezes</button>
      </div>
    </header>
    {busy && <p role="status">Measuring video…</p>}
    {error && <p role="alert">{error}</p>}
    {scope && <>
      <p>
        {scope.width}×{scope.height} · {scope.fps.toFixed(3)} fps · frame <b>{scope.frameNumber}</b> ({scope.atSec.toFixed(4)} s)
        {' · '}Luma <b>{scope.luma.avgIre.toFixed(2)} IRE</b> ({scope.luma.minIre.toFixed(2)}–{scope.luma.maxIre.toFixed(2)})
        {' · '}Sat <b>{scope.saturation.avg.toFixed(2)}</b>
        {' · '}Clipped <b>{scope.luma.clippedWhitePct.toFixed(2)}%</b> · Crushed <b>{scope.luma.crushedBlackPct.toFixed(2)}%</b>
      </p>
      {scope.warnings.length>0 && <p role="status">Warnings: {scope.warnings.join(' · ')}</p>}
      <figure>
        <figcaption>Broadcast scopes · Luma Waveform | Vectorscope | RGB Histogram · {scope.scopeWidth}×{scope.scopeHeight}</figcaption>
        <img src={'data:'+scope.mimeType+';base64,'+scope.imageBase64} alt="Luma waveform, vectorscope, and RGB histogram for the inspected video frame."/>
      </figure>
    </>}
    {cuts && <>
      <p>
        {cuts.width}×{cuts.height} · {cuts.fps.toFixed(3)} fps · {cuts.durationSeconds.toFixed(4)} s ({cuts.frameCount} frames)
        {' · '}<b>{cuts.shots.length}</b> shots · <b>{cuts.cuts.length}</b> cuts · <b>{cuts.blackSpans.length}</b> black spans · <b>{cuts.freezeSpans.length}</b> freeze spans
      </p>
      {cuts.cuts.length>0 && <div className="cut-actions">
        <strong>Detected cuts</strong>
        {cuts.cuts.slice(0,24).map(c=><button className="btn" key={c.frame+'-'+c.timeSeconds} onClick={()=>{seek(c.timeSeconds);mark?.(c.timeSeconds);}}>
          {c.timeSeconds.toFixed(4)} s (f{c.frame} · {c.score.toFixed(2)})
        </button>)}
      </div>}
      {cuts.freezeSpans.length>0 && <div className="cut-actions">
        <strong>Frozen spans</strong>
        {cuts.freezeSpans.slice(0,12).map(s=><button className="btn" key={s.startFrame} onClick={()=>seek(s.startSeconds)}>
          {s.startSeconds.toFixed(4)}–{s.endSeconds.toFixed(4)} s ({s.durationSeconds.toFixed(2)} s)
        </button>)}
      </div>}
      {cuts.blackSpans.length>0 && <div className="cut-actions">
        <strong>Black spans</strong>
        {cuts.blackSpans.slice(0,12).map(s=><button className="btn" key={s.startFrame} onClick={()=>seek(s.startSeconds)}>
          {s.startSeconds.toFixed(4)}–{s.endSeconds.toFixed(4)} s ({s.durationSeconds.toFixed(2)} s)
        </button>)}
      </div>}
    </>}
  </section>;
}
