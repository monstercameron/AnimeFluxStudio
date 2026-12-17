import {useMemo,useState} from 'react';
import {Activity,AlertTriangle,CheckCircle2,Gauge,Sparkles} from 'lucide-react';
import {
  PACING_PRESETS,
  analyzeSequencePacing,
  type PacingAnalysisResult,
  type PacingPresetId,
  type PacingProfile,
} from '../core/pacing';
import {timecode,type Sequence} from '../core/sequence';
import type {MediaTranscript} from '../core/transcript';
import {trpc} from '../core/sqliteClient';

type Props={
  seq:Sequence;
  cutId?:string;
  sequenceSec:number;
  transcripts:Record<string,MediaTranscript>;
  busy:boolean;
  change:(next:Sequence)=>void;
  seekTimeline:(sec:number)=>void;
};

export function CutPacingTracker({
  seq,
  cutId,
  sequenceSec,
  transcripts,
  busy,
  change,
  seekTimeline,
}:Props) {
  const [deepAnalysis,setDeepAnalysis]=useState<PacingAnalysisResult|null>(null);
  const [scanning,setScanning]=useState(false);
  const [scanError,setScanError]=useState('');

  const liveAnalysis=useMemo(
    ()=>analyzeSequencePacing(seq,{transcriptsByPath:transcripts}),
    [seq,transcripts]
  );

  // Use deep internal-cut scan when its total frames match current sequence, otherwise instant live analysis
  const analysis=deepAnalysis && deepAnalysis.totalFrames===liveAnalysis.totalFrames && deepAnalysis.profile.presetId===liveAnalysis.profile.presetId
    ? deepAnalysis
    : liveAnalysis;

  const currentPreset=seq.pacingProfile?.presetId ?? '';

  function setPreset(value:string) {
    setDeepAnalysis(null);
    if(!value){
      change({...seq,pacingProfile:null});
      return;
    }
    const presetId=value as PacingPresetId;
    if(presetId==='custom'){
      change({...seq,pacingProfile:{presetId:'custom',minAslSec:2.5,maxAslSec:5.5,minVarianceCv:0.30}});
      return;
    }
    const spec=PACING_PRESETS[presetId];
    const nextProfile:PacingProfile={
      presetId,
      ...(spec.targetRuntimeSec?{targetRuntimeSec:spec.targetRuntimeSec}:{}),
      minAslSec:spec.minAslSec,
      maxAslSec:spec.maxAslSec,
      minVarianceCv:spec.minVarianceCv,
      maxFatigueWindowSec:spec.maxFatigueWindowSec,
      maxExpositionWallSec:spec.maxExpositionWallSec,
      ...(seq.pacingProfile?.notes?{notes:seq.pacingProfile.notes}:{}),
    };
    change({...seq,pacingProfile:nextProfile});
  }

  function patchProfile(patch:Partial<PacingProfile>) {
    setDeepAnalysis(null);
    const base:PacingProfile=seq.pacingProfile ?? {presetId:'classic_22min_anime'};
    change({...seq,pacingProfile:{...base,...patch}});
  }

  async function scanInternalCuts() {
    setScanning(true);setScanError('');
    try{
      const res=await trpc.analyzeSequencePacing.query({
        cutId,
        detectInternalCuts:true,
        presetId:seq.pacingProfile?.presetId,
        targetRuntimeSec:seq.pacingProfile?.targetRuntimeSec,
      });
      setDeepAnalysis(res.analysis);
    }catch(e){
      setScanError(e instanceof Error?e.message:'Could not scan internal video cuts.');
    }finally{
      setScanning(false);
    }
  }

  const tone=analysis.status==='on_target'?'ok':analysis.status==='off_target'?'danger':'warn';
  const buckets=analysis.tensionCurve;
  const playheadPct=analysis.totalSeconds>0?Math.max(0,Math.min(100,(sequenceSec/analysis.totalSeconds)*100)):0;

  // Build SVG polyline points (width 600 x height 64)
  const svgW=600,svgH=64;
  const linePoints=buckets.map((b,i)=>{
    const x=buckets.length>1?(i/(buckets.length-1))*svgW:0;
    const y=svgH-4-(b.tension/100)*(svgH-10);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const areaPoints=buckets.length?`0,${svgH} ${linePoints} ${svgW},${svgH}`:'';

  return <section className="cut-tools cut-pacing" aria-label="In-editor pacing tracker">
    <header>
      <h2>
        <Gauge size={16} style={{verticalAlign:'text-bottom',marginRight:6}}/>
        Pacing Tracker &amp; Tension Curve
      </h2>
      <div className="cut-actions">
        <span className={'cut-stt-pill cut-stt-'+tone}>
          {analysis.status==='on_target'
            ?<><CheckCircle2 size={13}/> On target · {analysis.overallPacingScore}/100</>
            :<><AlertTriangle size={13}/> {analysis.violations.length} pacing alert{analysis.violations.length===1?'':'s'} · {analysis.overallPacingScore}/100</>}
        </span>
        <label className="cut-pacing-select">
          <span>Profile</span>
          <select aria-label="Pacing profile" value={currentPreset} onChange={e=>setPreset(e.target.value)}>
            <option value="">Auto (Classic 22-Min Anime)</option>
            {Object.values(PACING_PRESETS).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="custom">Custom rules</option>
          </select>
        </label>
        <label className="cut-pacing-num">
          <span>Target (s)</span>
          <input
            type="number"
            min={10}
            max={7200}
            step={5}
            value={seq.pacingProfile?.targetRuntimeSec ?? ''}
            placeholder={analysis.profile.targetRuntimeSec?String(analysis.profile.targetRuntimeSec):'Auto'}
            onChange={e=>{
              const v=e.target.value.trim();
              if(!v)patchProfile({targetRuntimeSec:undefined});
              else if(Number.isFinite(Number(v)) && Number(v)>0)patchProfile({targetRuntimeSec:Number(v)});
            }}
          />
        </label>
        <button className="btn" type="button" disabled={busy || scanning || !seq.clips.length} onClick={()=>void scanInternalCuts()}>
          <Sparkles size={13}/> {scanning?'Scanning internal cuts…':'Scan internal AI cuts'}
        </button>
      </div>
    </header>

    {scanError && <p role="alert" className="story-error">{scanError}</p>}

    <div className="cut-pacing-kpis">
      <div>
        <small>ASL (Target {analysis.profile.minAslSec}–{analysis.profile.maxAslSec}s)</small>
        <strong>{analysis.metrics.aslSec.toFixed(2)}s</strong>
        <span>median {analysis.metrics.medianShotSec.toFixed(2)}s · {analysis.metrics.cutsPerMinute.toFixed(1)} CPM</span>
      </div>
      <div>
        <small>Rhythm Variance (CV ≥ {analysis.profile.minVarianceCv})</small>
        <strong>{analysis.metrics.shotLengthCv.toFixed(2)}</strong>
        <span>{analysis.metrics.shotLengthCv>=analysis.profile.minVarianceCv?'Organic 1/f flow':'Flat / metronomic'} · {analysis.shotCount} shots{analysis.usesInternalCuts?' (incl. internal cuts)':''}</span>
      </div>
      <div>
        <small>Dialogue Density (STT)</small>
        <strong>{analysis.metrics.dialogueWpm!==null?`${analysis.metrics.dialogueWpm.toFixed(0)} WPM`:'—'}</strong>
        <span>{analysis.metrics.speechCoveragePct!==null?`${analysis.metrics.speechCoveragePct.toFixed(0)}% speech coverage`:'Transcribe clips for WPM'}</span>
      </div>
      <div>
        <small>Broadcast Clock</small>
        <strong>{timecode(analysis.totalSeconds,seq.fps)}</strong>
        <span>
          {analysis.metrics.runtimeDeltaSec!==null
            ?`${analysis.metrics.runtimeDeltaSec>=0?'+':''}${analysis.metrics.runtimeDeltaSec.toFixed(1)}s vs ${timecode(analysis.profile.targetRuntimeSec!,seq.fps)}`
            :'No runtime cap set'}
        </span>
      </div>
    </div>

    {buckets.length>0 && <div className="cut-pacing-chart-wrap">
      <div className="cut-pacing-chart-head">
        <small><Activity size={12} style={{verticalAlign:'text-bottom',marginRight:4}}/>Tension &amp; Cut Energy Curve (click to jump playhead)</small>
        <small>{analysis.profile.name}</small>
      </div>
      <div
        className="cut-pacing-chart"
        role="button"
        tabIndex={0}
        aria-label="Tension curve scrubber"
        onClick={e=>{
          const rect=e.currentTarget.getBoundingClientRect();
          const frac=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));
          seekTimeline(frac*analysis.totalSeconds);
        }}
      >
        <svg viewBox={`0 0 ${svgW} ${svgH}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="pacing-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--celadon)" stopOpacity="0.45"/>
              <stop offset="100%" stopColor="var(--celadon)" stopOpacity="0.03"/>
            </linearGradient>
          </defs>
          {analysis.violations.filter(v=>v.endSec<analysis.totalSeconds || v.startSec>0).map((v,i)=>{
            const x=(v.startSec/Math.max(0.01,analysis.totalSeconds))*svgW;
            const w=Math.max(4,((v.endSec-v.startSec)/Math.max(0.01,analysis.totalSeconds))*svgW);
            return <rect key={i} x={x} y={0} width={w} height={svgH} fill={v.severity==='error'?'rgba(255,92,92,0.22)':'rgba(218,165,64,0.18)'}/>;
          })}
          {areaPoints && <polygon points={areaPoints} fill="url(#pacing-area-grad)"/>}
          {linePoints && <polyline points={linePoints} fill="none" stroke="var(--celadon)" strokeWidth="2"/>}
        </svg>
        <i className="cut-pacing-playhead" style={{left:playheadPct+'%'}}/>
      </div>
    </div>}

    {analysis.acts.length>0 && <div className="cut-pacing-acts">
      {analysis.acts.map((act,i)=><button key={i} type="button" className="cut-pacing-act" onClick={()=>seekTimeline(act.startSec)}>
        <strong>{act.title}</strong>
        <span>{act.durationSec.toFixed(1)}s · ASL {act.aslSec.toFixed(1)}s · Energy {act.avgTension.toFixed(0)}</span>
      </button>)}
    </div>}

    {analysis.violations.length>0 && <div className="cut-stt-alerts" role="region" aria-label="Pacing rule alerts">
      {analysis.violations.map((v,i)=><div key={i+'-'+v.rule} className={'cut-stt-alert cut-stt-alert-'+(v.severity==='error'?'danger':'warn')}>
        <div className="cut-stt-alert-body">
          <strong>
            {v.rule.replace(/_/g,' ').toUpperCase()}
            <em className={'cut-stt-edge-tag'+(v.severity==='warn'?' warn':'')}>{timecode(v.startSec,seq.fps)}</em>
          </strong>
          <p>{v.message}</p>
          <p style={{opacity:0.8}}>Fix: {v.fixHint}</p>
        </div>
        <button className="btn" type="button" onClick={()=>seekTimeline(v.startSec)}>Jump to {timecode(v.startSec,seq.fps)}</button>
      </div>)}
    </div>}

    <label className="cut-pacing-note">
      <span>Director pacing reminder (shared with AI editor via MCP)</span>
      <input
        type="text"
        maxLength={400}
        value={seq.pacingProfile?.notes ?? ''}
        placeholder="e.g. Hold slow dread in Act A (5–8s Ma), snap into 1.5s boxing flurries when the Breaker lunges."
        onChange={e=>patchProfile({notes:e.target.value || undefined})}
      />
    </label>
  </section>;
}
