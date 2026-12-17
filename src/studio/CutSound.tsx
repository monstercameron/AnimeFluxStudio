import {useEffect,useRef,useState} from 'react';
import {AudioLines,FolderOpen,Plus,Trash2} from 'lucide-react';
import {captionDialogue,clipName,clipUrl,splitSound,timecode,type Sequence} from '../core/sequence';
import {audioFxSchema,automationDb,automationPan,defaultDucking,hasAudioFx,reverbPresets,samples,trimCue,crossfadeCues,crossfadeOverlap,type AudioFx,type GainPoint,type PanPoint,type ReverbPreset} from '../core/sequenceAudio';
import {busNames,busRoles,cueRoles,newCue,cueProblem,cueSchema,type AudioCue,type AudioRole,type BusRole} from '../core/sequenceAudio';
import {trpc} from '../core/sqliteClient';
import {DialoguePickupList} from './DialoguePickupList';
import {SoundVariation} from './SoundVariation';

type Props={seq:Sequence;episodeId?:string|null;frame:number;paths:string[];focusCue?:{id:string};change:(seq:Sequence)=>void;review:(from:number,to:number)=>void;
  run:(label:string,fn:()=>Promise<void>)=>Promise<void>;reload:()=>Promise<void>;report:(message:string)=>void};
const numberFields=[
  ['at','Timeline start',0],['sourceIn','Source in',0],['sourceOut','Source out',0],['length','Duration',0],
  ['fadeIn','Fade in',0],['fadeOut','Fade out',0],['gainDb','Gain (dB)',-60],['balance','Balance',-1],
] as const;
type Take=Awaited<ReturnType<typeof trpc.episodeVoiceTakes.query>>[number];
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
const formatDb=(db:number)=>(db>0?'+':'')+db.toFixed(1)+' dB';
function formatPan(pan:number){
  const v=Math.abs(pan)<0.005?0:pan;
  if(v===0)return 'C';
  return (v<0?'L ':'R ')+Math.abs(v).toFixed(2);
}
function cleanAudioFx(raw?:AudioFx):AudioFx|undefined{
  if(!raw)return undefined;
  const next:AudioFx={};
  if(raw.eq){
    const eq:NonNullable<AudioFx['eq']>={};
    if(typeof raw.eq.highpassHz==='number' && Number.isFinite(raw.eq.highpassHz))eq.highpassHz=clamp(raw.eq.highpassHz,20,4000);
    if(typeof raw.eq.lowpassHz==='number' && Number.isFinite(raw.eq.lowpassHz))eq.lowpassHz=clamp(raw.eq.lowpassHz,400,22000);
    if(typeof raw.eq.lowDb==='number' && Number.isFinite(raw.eq.lowDb) && raw.eq.lowDb!==0)eq.lowDb=clamp(raw.eq.lowDb,-24,24);
    if(typeof raw.eq.midDb==='number' && Number.isFinite(raw.eq.midDb) && raw.eq.midDb!==0)eq.midDb=clamp(raw.eq.midDb,-24,24);
    if(typeof raw.eq.highDb==='number' && Number.isFinite(raw.eq.highDb) && raw.eq.highDb!==0)eq.highDb=clamp(raw.eq.highDb,-24,24);
    if(eq.midDb!==undefined){
      if(typeof raw.eq.midHz==='number' && Number.isFinite(raw.eq.midHz) && raw.eq.midHz!==1500)eq.midHz=clamp(raw.eq.midHz,200,8000);
      if(typeof raw.eq.midQ==='number' && Number.isFinite(raw.eq.midQ) && raw.eq.midQ!==1)eq.midQ=clamp(raw.eq.midQ,0.2,10);
    }
    if(Object.keys(eq).length)next.eq=eq;
  }
  if(raw.compressor){
    const ratio=typeof raw.compressor.ratio==='number' && Number.isFinite(raw.compressor.ratio)?clamp(raw.compressor.ratio,1,20):undefined;
    const makeupDb=typeof raw.compressor.makeupDb==='number' && Number.isFinite(raw.compressor.makeupDb)?clamp(raw.compressor.makeupDb,-12,24):undefined;
    if((ratio ?? 4)>1 || (makeupDb ?? 0)!==0){
      const comp:NonNullable<AudioFx['compressor']>={};
      if(typeof raw.compressor.thresholdDb==='number' && Number.isFinite(raw.compressor.thresholdDb))comp.thresholdDb=clamp(raw.compressor.thresholdDb,-60,0);
      if(ratio!==undefined)comp.ratio=ratio;
      if(typeof raw.compressor.attackMs==='number' && Number.isFinite(raw.compressor.attackMs))comp.attackMs=clamp(raw.compressor.attackMs,0.1,500);
      if(typeof raw.compressor.releaseMs==='number' && Number.isFinite(raw.compressor.releaseMs))comp.releaseMs=clamp(raw.compressor.releaseMs,5,2000);
      if(makeupDb!==undefined && makeupDb!==0)comp.makeupDb=makeupDb;
      next.compressor=comp;
    }
  }
  if(typeof raw.deesser==='number' && Number.isFinite(raw.deesser) && raw.deesser>0){
    next.deesser=clamp(Number(raw.deesser.toFixed(2)),0,1);
  }
  if(raw.gate){
    const gate:NonNullable<AudioFx['gate']>={};
    if(typeof raw.gate.thresholdDb==='number' && Number.isFinite(raw.gate.thresholdDb))gate.thresholdDb=clamp(raw.gate.thresholdDb,-90,0);
    if(typeof raw.gate.releaseMs==='number' && Number.isFinite(raw.gate.releaseMs))gate.releaseMs=clamp(raw.gate.releaseMs,5,2000);
    if(Object.keys(gate).length)next.gate=gate;
  }
  if(raw.reverb){
    const wet=typeof raw.reverb.wet==='number' && Number.isFinite(raw.reverb.wet)?clamp(Number(raw.reverb.wet.toFixed(2)),0,1):undefined;
    if((wet ?? 0.3)>0){
      const rev:NonNullable<AudioFx['reverb']>={};
      if(raw.reverb.preset && reverbPresets.includes(raw.reverb.preset))rev.preset=raw.reverb.preset;
      if(wet!==undefined)rev.wet=wet;
      if(typeof raw.reverb.decay==='number' && Number.isFinite(raw.reverb.decay))rev.decay=clamp(Number(raw.reverb.decay.toFixed(1)),0.1,6);
      if(Object.keys(rev).length)next.reverb=rev;
    }
  }
  if(raw.denoise){
    const strengthDb=typeof raw.denoise.strengthDb==='number' && Number.isFinite(raw.denoise.strengthDb)?clamp(Number(raw.denoise.strengthDb.toFixed(1)),0,30):undefined;
    if((strengthDb ?? 0)>0){
      const dn:NonNullable<AudioFx['denoise']>={strengthDb};
      if(typeof raw.denoise.noiseFloorDb==='number' && Number.isFinite(raw.denoise.noiseFloorDb))dn.noiseFloorDb=clamp(Math.round(raw.denoise.noiseFloorDb),-80,-20);
      if(raw.denoise.mode==='fft' || raw.denoise.mode==='nlmeans')dn.mode=raw.denoise.mode;
      next.denoise=dn;
    }
  }
  if(raw.declick)next.declick=true;
  if(raw.declip)next.declip=true;
  if(typeof raw.stereoWidth==='number' && Number.isFinite(raw.stereoWidth) && Math.abs(raw.stereoWidth-1)>0.005){
    next.stereoWidth=clamp(Number(raw.stereoWidth.toFixed(2)),0,2);
  }
  if(!hasAudioFx(next))return undefined;
  const parsed=audioFxSchema.safeParse(next);
  return parsed.success?parsed.data:undefined;
}
function AudioFxRack({fx,label,onChange}:{fx?:AudioFx;label:string;onChange:(fx:AudioFx|undefined)=>void}){
  const [midHzPref,setMidHzPref]=useState(fx?.eq?.midHz ?? 1500);
  useEffect(()=>{if(fx?.eq?.midHz!==undefined)setMidHzPref(fx.eq.midHz);},[fx?.eq?.midHz]);
  const active=hasAudioFx(fx);
  const emit=(draft:AudioFx)=>onChange(cleanAudioFx(draft));
  const commitOptionalNumber=(input:HTMLInputElement,min:number,max:number,prev:number|undefined,apply:(value:number|undefined)=>void)=>{
    const raw=input.value.trim();
    if(!raw){if(prev!==undefined)apply(undefined);return;}
    if(Number.isFinite(input.valueAsNumber)){
      const v=clamp(Math.round(input.valueAsNumber),min,max);
      input.value=String(v);
      if(v!==prev)apply(v);
      return;
    }
    input.value=prev!==undefined?String(prev):'';
  };
  const reverbOn=!!fx?.reverb && (fx.reverb.wet ?? 0.3)>0;
  const reverbPreset=reverbOn?(fx.reverb?.preset ?? 'room'):'';
  const reverbWet=reverbOn?(fx.reverb?.wet ?? 0.3):0;
  const reverbDecay=fx?.reverb?.decay ?? 1.5;
  const lowDb=fx?.eq?.lowDb ?? 0;
  const midHz=fx?.eq?.midHz ?? midHzPref;
  const midDb=fx?.eq?.midDb ?? 0;
  const highDb=fx?.eq?.highDb ?? 0;
  const compActive=!!fx?.compressor && ((fx.compressor.ratio ?? 4)>1 || (fx.compressor.makeupDb ?? 0)!==0);
  const compThreshold=fx?.compressor?.thresholdDb ?? -18;
  const compRatio=compActive?(fx?.compressor?.ratio ?? 4):1;
  const compMakeup=fx?.compressor?.makeupDb ?? 0;
  const deesser=fx?.deesser ?? 0;
  const denoiseDb=fx?.denoise?.strengthDb ?? 0;
  const denoiseMode=fx?.denoise?.mode ?? 'fft';
  const declip=!!fx?.declip;
  const declick=!!fx?.declick;
  const stereoWidth=fx?.stereoWidth ?? 1;
  return <details className="cut-fx-rack" data-active={active || undefined}>
    <summary>DSP effects{active?' · active':''}</summary>
    <div className="cut-fx-grid">
      <div className="cut-fx-group">
        <h4>Reverb / Space</h4>
        <label className="cut-fx-field"><span>Preset</span>
          <select aria-label={label+' reverb preset'} value={reverbPreset} onChange={e=>{
            const v=e.target.value;
            if(!v)emit({...fx,reverb:undefined});
            else emit({...fx,reverb:{...fx?.reverb,preset:v as ReverbPreset,wet:fx?.reverb?.wet ?? 0.3}});
          }}>
            <option value="">None</option>
            {reverbPresets.map(p=><option key={p} value={p}>{p[0].toUpperCase()+p.slice(1)}</option>)}
          </select>
        </label>
        <label className="cut-fx-slider"><span>Wet</span><output>{Math.round(reverbWet*100)}%</output>
          <input type="range" aria-label={label+' reverb wet'} min="0" max="1" step="0.05" value={reverbWet} onChange={e=>{
            const wet=Number(e.target.value);
            if(wet<=0)emit({...fx,reverb:undefined});
            else emit({...fx,reverb:{...fx?.reverb,preset:fx?.reverb?.preset ?? 'room',wet}});
          }}/>
        </label>
        <label className="cut-fx-slider"><span>Decay</span><output>{reverbOn?reverbDecay.toFixed(1)+' s':'—'}</output>
          <input type="range" aria-label={label+' reverb decay'} min="0.1" max="6" step="0.1" value={reverbDecay} onChange={e=>{
            const decay=Number(e.target.value);
            emit({...fx,reverb:{...fx?.reverb,preset:fx?.reverb?.preset ?? 'room',wet:fx?.reverb?.wet ?? 0.3,decay}});
          }}/>
        </label>
      </div>
      <div className="cut-fx-group">
        <h4>EQ</h4>
        <div className="cut-fx-pair">
          <label className="cut-fx-field"><span>High-pass Hz</span>
            <input type="number" aria-label={label+' high-pass Hz'} min="20" max="4000" step="10" placeholder="Off"
              key={'hp-'+(fx?.eq?.highpassHz ?? '')} defaultValue={fx?.eq?.highpassHz ?? ''}
              onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}
              onBlur={e=>commitOptionalNumber(e.currentTarget,20,4000,fx?.eq?.highpassHz,highpassHz=>emit({...fx,eq:{...fx?.eq,highpassHz}}))}/>
          </label>
          <label className="cut-fx-field"><span>Low-pass Hz</span>
            <input type="number" aria-label={label+' low-pass Hz'} min="400" max="22000" step="50" placeholder="Off"
              key={'lp-'+(fx?.eq?.lowpassHz ?? '')} defaultValue={fx?.eq?.lowpassHz ?? ''}
              onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}
              onBlur={e=>commitOptionalNumber(e.currentTarget,400,22000,fx?.eq?.lowpassHz,lowpassHz=>emit({...fx,eq:{...fx?.eq,lowpassHz}}))}/>
          </label>
        </div>
        <label className="cut-fx-slider"><span>Low</span><output>{formatDb(lowDb)}</output>
          <input type="range" aria-label={label+' EQ low dB'} min="-24" max="24" step="0.5" value={lowDb}
            onChange={e=>emit({...fx,eq:{...fx?.eq,lowDb:Number(e.target.value)}})}/>
        </label>
        <label className="cut-fx-slider"><span>Mid freq</span><output>{Math.round(midHz)} Hz</output>
          <input type="range" aria-label={label+' EQ mid Hz'} min="200" max="8000" step="50" value={midHz} onChange={e=>{
            const v=Number(e.target.value);setMidHzPref(v);
            if((fx?.eq?.midDb ?? 0)!==0)emit({...fx,eq:{...fx?.eq,midHz:v}});
          }}/>
        </label>
        <label className="cut-fx-slider"><span>Mid</span><output>{formatDb(midDb)}</output>
          <input type="range" aria-label={label+' EQ mid dB'} min="-24" max="24" step="0.5" value={midDb} onChange={e=>{
            const v=Number(e.target.value);
            emit({...fx,eq:{...fx?.eq,midDb:v,...(v!==0 && midHzPref!==1500?{midHz:fx?.eq?.midHz ?? midHzPref}:{})}});
          }}/>
        </label>
        <label className="cut-fx-slider"><span>High</span><output>{formatDb(highDb)}</output>
          <input type="range" aria-label={label+' EQ high dB'} min="-24" max="24" step="0.5" value={highDb}
            onChange={e=>emit({...fx,eq:{...fx?.eq,highDb:Number(e.target.value)}})}/>
        </label>
      </div>
      <div className="cut-fx-group">
        <h4>Dynamics</h4>
        <label className="cut-fx-toggle">
          <input type="checkbox" aria-label={label+' compressor'} checked={compActive}
            onChange={e=>emit({...fx,compressor:e.target.checked?{thresholdDb:-18,ratio:4,makeupDb:0}:undefined})}/>
          <span>Compressor</span>
        </label>
        <label className="cut-fx-slider"><span>Threshold</span><output>{compThreshold.toFixed(0)} dB</output>
          <input type="range" aria-label={label+' compressor threshold dB'} min="-60" max="0" step="1" value={compThreshold}
            onChange={e=>emit({...fx,compressor:{...fx?.compressor,thresholdDb:Number(e.target.value),ratio:fx?.compressor?.ratio ?? 4}})}/>
        </label>
        <label className="cut-fx-slider"><span>Ratio</span><output>{compRatio.toFixed(1)}:1</output>
          <input type="range" aria-label={label+' compressor ratio'} min="1" max="20" step="0.5" value={compRatio}
            onChange={e=>emit({...fx,compressor:{...fx?.compressor,thresholdDb:fx?.compressor?.thresholdDb ?? -18,ratio:Number(e.target.value)}})}/>
        </label>
        <label className="cut-fx-slider"><span>Makeup</span><output>{formatDb(compMakeup)}</output>
          <input type="range" aria-label={label+' compressor makeup dB'} min="-12" max="24" step="0.5" value={compMakeup} onChange={e=>{
            const makeupDb=Number(e.target.value);
            emit({...fx,compressor:{...fx?.compressor,thresholdDb:fx?.compressor?.thresholdDb ?? -18,ratio:fx?.compressor?.ratio ?? (makeupDb!==0?1:4),makeupDb}});
          }}/>
        </label>
        <label className="cut-fx-slider"><span>De-esser</span><output>{Math.round(deesser*100)}%</output>
          <input type="range" aria-label={label+' de-esser'} min="0" max="1" step="0.05" value={deesser} onChange={e=>{
            const v=Number(e.target.value);emit({...fx,deesser:v>0?v:undefined});
          }}/>
        </label>
        <label className="cut-fx-field"><span>Noise gate dB</span>
          <input type="number" aria-label={label+' noise gate threshold dB'} min="-90" max="0" step="1" placeholder="Off"
            key={'gate-'+(fx?.gate?.thresholdDb ?? '')} defaultValue={fx?.gate?.thresholdDb ?? ''}
            onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}
            onBlur={e=>commitOptionalNumber(e.currentTarget,-90,0,fx?.gate?.thresholdDb,thresholdDb=>emit({...fx,gate:thresholdDb===undefined?undefined:{...fx?.gate,thresholdDb}}))}/>
        </label>
      </div>
      <div className="cut-fx-group">
        <h4>Restoration &amp; Stereo</h4>
        <label className="cut-fx-field"><span>Denoise engine</span>
          <select aria-label={label+' denoise engine'} value={denoiseMode} onChange={e=>{
            const mode=e.target.value as 'fft'|'nlmeans';
            if(denoiseDb>0)emit({...fx,denoise:{...fx?.denoise,mode,strengthDb:denoiseDb}});
          }}>
            <option value="fft">FFT Spectral (afftdn)</option>
            <option value="nlmeans">Broadband (anlmdn)</option>
          </select>
        </label>
        <label className="cut-fx-slider"><span>Noise reduction</span><output>{denoiseDb>0?`-${denoiseDb.toFixed(0)} dB`:'Off'}</output>
          <input type="range" aria-label={label+' noise reduction dB'} min="0" max="30" step="1" value={denoiseDb} onChange={e=>{
            const strengthDb=Number(e.target.value);
            emit({...fx,denoise:strengthDb>0?{...fx?.denoise,mode:denoiseMode,strengthDb}:undefined});
          }}/>
        </label>
        <label className="cut-fx-toggle">
          <input type="checkbox" aria-label={label+' declip'} checked={declip}
            onChange={e=>emit({...fx,declip:e.target.checked || undefined})}/>
          <span>Declip peaks</span>
        </label>
        <label className="cut-fx-toggle">
          <input type="checkbox" aria-label={label+' declick'} checked={declick}
            onChange={e=>emit({...fx,declick:e.target.checked || undefined})}/>
          <span>Declick pops</span>
        </label>
        <label className="cut-fx-slider"><span>Stereo width</span><output>{Math.round(stereoWidth*100)}%</output>
          <input type="range" aria-label={label+' stereo width'} min="0" max="2" step="0.05" value={stereoWidth} onChange={e=>{
            const v=Number(e.target.value);
            emit({...fx,stereoWidth:Math.abs(v-1)>0.005?v:undefined});
          }}/>
        </label>
      </div>
    </div>
    {active && <div className="cut-fx-footer">
      <button type="button" className="btn" aria-label={'Reset DSP effects for '+label} onClick={()=>{setMidHzPref(1500);onChange(undefined);}}>Reset FX</button>
    </div>}
  </details>;
}
function CueVolume({cue,at,fps,update}:{cue:AudioCue;at:number;fps:number;update:(points:GainPoint[])=>void}){
  const points=cue.gainPoints ?? [],elapsed=at-cue.at;
  const inside=elapsed>=0 && elapsed<=cue.length;
  const here=points.find(p=>samples(p.at)===samples(elapsed));
  return <details><summary>Volume keyframes{points.length?' · '+points.length:''}</summary>
    <button className="btn" disabled={!inside || !!here || points.length>=256} onClick={()=>update([...points,{at:elapsed,gainDb:automationDb(points,elapsed)}].sort((a,b)=>a.at-b.at))}>Add at playhead</button>
    {points.map(p=><div className="cut-actions" key={p.at}><label>{timecode(cue.at+p.at,fps)}
      <input aria-label={'Volume offset at '+timecode(cue.at+p.at,fps)} type="number" min="-60" max="12" step=".5" key={p.gainDb} defaultValue={p.gainDb}
        onBlur={e=>{if(e.currentTarget.validity.valid && Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber!==p.gainDb)update(points.map(q=>q===p?{...q,gainDb:e.target.valueAsNumber}:q));}}/> dB</label>
      <button className="btn" onClick={()=>update(points.filter(q=>q!==p))} aria-label={'Remove volume keyframe at '+timecode(cue.at+p.at,fps)}><Trash2 size={14}/></button></div>)}
  </details>;
}
function CuePan({cue,at,fps,update}:{cue:AudioCue;at:number;fps:number;update:(points:PanPoint[])=>void}){
  const points=cue.panPoints ?? [],elapsed=at-cue.at;
  const inside=elapsed>=0 && elapsed<=cue.length;
  const here=points.find(p=>samples(p.at)===samples(elapsed));
  return <details><summary>Stereo pan keyframes{points.length?' · '+points.length:''}</summary>
    <button type="button" className="btn" disabled={!inside || !!here || points.length>=256}
      onClick={()=>update([...points,{at:clamp(Number(elapsed.toFixed(4)),0,cue.length),pan:Number(automationPan(points,elapsed).toFixed(2))}].sort((a,b)=>a.at-b.at))}>Add at playhead</button>
    {points.map(p=><div className="cut-actions cut-pan-row" key={p.at}><label><span>{timecode(cue.at+p.at,fps)}</span>
      <input aria-label={'Stereo pan at '+timecode(cue.at+p.at,fps)} type="range" min="-1" max="1" step="0.05" value={p.pan}
        onChange={e=>{const v=Number(e.target.value);if(Number.isFinite(v) && v!==p.pan)update(points.map(q=>q===p?{...q,pan:Number(v.toFixed(2))}:q));}}/>
      <output className="cut-pan-value">{formatPan(p.pan)}</output></label>
      <button type="button" className="btn" onClick={()=>update(points.filter(q=>q!==p))} aria-label={'Remove pan keyframe at '+timecode(cue.at+p.at,fps)}><Trash2 size={14}/></button></div>)}
  </details>;
}
function DialogueTakes({cue,replace}:{cue:AudioCue;replace:(id:string,fitSlot:boolean)=>void}){
  const [open,setOpen]=useState(false),[takes,setTakes]=useState<Take[]>([]),[error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [fitSlot,setFitSlot]=useState(false);
  const {shotTrackId,scriptLineId,characterId,text}=cue;
  useEffect(()=>{
    if(!open)return;
    let active=true;
    setLoading(true);setError('');setTakes([]);
    void trpc.episodeVoiceTakes.query({shotTrackId,scriptLineId,characterId,text}).then(rows=>{
      if(active)setTakes(rows);
    }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[open,shotTrackId,scriptLineId,characterId,text]);
  if(!scriptLineId && !(characterId && text))return null;
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>Voice takes</summary>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">Loading recordings…</p>}
    {!loading && !error && !takes.length && <p>No recordings found for this line.</p>}
    {takes.length>1 && <label><input type="checkbox" checked={fitSlot} onChange={e=>setFitSlot(e.target.checked)}/> Fit replacement to existing duration</label>}
    {takes.map(t=><div className="cut-take" key={t.trackId}><span><strong>{t.label}</strong>
      <small>{[t.voiceId,t.provider,t.durationSeconds.toFixed(1)+' s'].filter(Boolean).join(' · ')}</small></span>
      <audio aria-label={'Audition '+t.label} controls preload="none" src={clipUrl(t.path)}/>
      <button className="btn" disabled={t.selected} onClick={()=>replace(t.trackId,fitSlot)}>{t.selected?'In cut':'Use take'}</button></div>)}
  </details>;
}
export function CutSound({seq,episodeId,frame,paths,focusCue,change,review,run,reload,report}:Props){
  const [role,setRole]=useState<AudioRole>('dialogue'),[path,setPath]=useState(''),[selected,select]=useState(''),[search,setSearch]=useState('');
  const upload=useRef<HTMLInputElement>(null);
  const [crossId,setCrossId]=useState(''),[curve,setCurve]=useState<'equal_power'|'linear'>('equal_power');
  useEffect(()=>{const c=seq.audioCues.find(c=>c.id===focusCue?.id);if(c){select(c.id);setRole(c.role);setSearch('');}},[focusCue]);
  const cues=seq.audioCues.filter(c=>c.role===role && (c.label+' '+(c.text ?? '')).toLowerCase().includes(search.toLowerCase())).sort((a,b)=>a.at-b.at);
  const cue=cues.find(c=>c.id===selected) ?? cues[0],at=frame/seq.fps;
  const canCut=cue && samples(at)>samples(cue.at) && samples(at)<samples(cue.at)+samples(cue.length);
  const overlaps=cue?seq.audioCues.filter(other=>other.role===cue.role && crossfadeOverlap(cue,other)>0):[];
  const crossTarget=overlaps.find(other=>other.id===crossId) ?? overlaps[0];
  function trimAtPlayhead(edge:'start'|'end'){
    const offset=at-cue.at;
    const trimmed=trimCue(cue,edge==='start'?offset:0,edge==='end'?offset:cue.length);
    change({...seq,audioCues:seq.audioCues.map(c=>c.id===cue.id?trimmed:c)});
  }
  const current=useRef(seq);current.current=seq;
  function placeRecording(trackId:string){
    void run('Placing recording…',async()=>{
      const recording=await trpc.cueFromVoiceTake.mutate({trackId,at});
      if(current.current!==seq)throw Error('The timeline changed while loading this recording. Place it again.');
      change({...seq,audioCues:[...seq.audioCues,recording]});
      select(recording.id);setRole('dialogue');setSearch('');
    });
  }
  function replaceTake(trackId:string,fitSlot:boolean){
    void run('Replacing take…',async()=>{
      const next=await trpc.replaceEpisodeTake.mutate({cue,trackId,fitSlot});
      if(current.current!==seq)throw Error('The timeline changed while loading this take. Choose the take again.');
      change({...seq,audioCues:seq.audioCues.map(c=>c.id===cue.id?next:c)});
    });
  }
  function busChange(id:BusRole,patch:Partial<NonNullable<Sequence['buses'][BusRole]>>){
    const nextBus={...seq.buses[id],...patch};
    if(nextBus.fx===undefined)delete nextBus.fx;
    change({...seq,buses:{...seq.buses,[id]:nextBus}});
  }
  function update(patch:Partial<AudioCue>){
    if(!cue)return;
    const next=cueSchema.safeParse({...cue,...patch});
    const problem=next.success?cueProblem(next.data):next.error.issues[0].message;
    if(problem || !next.success){report(problem || 'Invalid sound cue.');return;}
    change({...seq,audioCues:seq.audioCues.map(c=>c.id===cue.id?next.data:c)});
  }
  function add(files:File[],libraryPath?:string){
    void run('Placing sound…',async()=>{
      const made:AudioCue[]=[];let offset=at;
      if(libraryPath){const m=await trpc.inspectAudio.query({path:libraryPath});made.push(newCue(libraryPath,m.duration,role,at,clipName(libraryPath)));}
      for(const file of files){
        const res=await fetch('/edit-import?kind=audio&name='+encodeURIComponent(file.name),{method:'POST',body:file});
        if(!res.ok)throw Error(await res.text());
        const media=await res.json();made.push(newCue(media.path,media.duration,role,offset,file.name));offset+=media.duration;
      }
      if(made.length){change({...seq,audioCues:[...seq.audioCues,...made]});select(made[0].id);setSearch('');}
      if(files.length)await reload();
    });
  }
  return <section className="cut-sound" aria-label="Episode sound"><header><AudioLines size={18}/><h2>Episode sound</h2></header>
    {episodeId && <DialoguePickupList seq={seq} episodeId={episodeId} review={review} place={placeRecording}/>}
    <div className="cut-buses">{busRoles.map(id=>{
      const bus=seq.buses[id] ?? {};
      return <div className={'cut-bus sound-'+id} key={id}><strong>{busNames[id]}</strong>
        <div><button type="button" aria-label={'Mute '+busNames[id]} aria-pressed={!!bus.mute} onClick={()=>busChange(id,{mute:!bus.mute})}>M</button>
        <button type="button" aria-label={'Solo '+busNames[id]} aria-pressed={!!bus.solo} onClick={()=>busChange(id,{solo:!bus.solo})}>S</button>
        <output>{bus.gainDb ?? 0} dB</output></div>
        <input type="range" aria-label={busNames[id]+' gain'} min="-60" max="12" step=".5" value={bus.gainDb ?? 0} onChange={e=>busChange(id,{gainDb:Number(e.target.value)})}/>
        <label>Balance<input type="range" aria-label={busNames[id]+' balance'} min="-1" max="1" step=".05" value={bus.balance ?? 0} onChange={e=>busChange(id,{balance:Number(e.target.value)})}/></label>
        <AudioFxRack fx={bus.fx} label={busNames[id]} onChange={fx=>busChange(id,{fx})}/>
      </div>;})}</div>
    <div className="cut-duck"><label><input type="checkbox" checked={!!seq.ducking?.enabled}
      onChange={e=>change({...seq,ducking:{...defaultDucking,...seq.ducking,enabled:e.target.checked}})}/> Duck soundtrack under dialogue</label>
      {seq.ducking?.enabled && <label>Reduction <input aria-label="Soundtrack ducking amount" type="range" min="0" max="36" step=".5" value={seq.ducking.reductionDb}
        onChange={e=>change({...seq,ducking:{...seq.ducking!,reductionDb:Number(e.target.value)}})}/> {seq.ducking.reductionDb} dB</label>}</div>
    <div className="cut-cue-desk" onDragOver={e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();}}
      onDrop={e=>{const files=Array.from(e.dataTransfer.files);if(files.length){e.preventDefault();add(files);}}}>
      <div className="cut-actions" role="group" aria-label="Sound cues by track">{cueRoles.map(id=><button className="btn" key={id} aria-pressed={role===id}
        onClick={()=>{setRole(id);setSearch('');}}>{busNames[id]} <small>{seq.audioCues.filter(c=>c.role===id).length}</small></button>)}</div>
      <div className="cut-actions"><label>Library sound<select aria-label="Library sound" value={path} onChange={e=>setPath(e.target.value)}>
        <option value="">Choose audio…</option>{paths.map(p=><option key={p} value={p}>{clipName(p)}</option>)}</select></label>
        <button className="btn" disabled={!path} onClick={()=>add([],path)}><Plus size={15}/> Add at playhead</button>
        <button className="btn" onClick={()=>upload.current?.click()}><FolderOpen size={15}/> Import audio</button>
        <input ref={upload} type="file" hidden multiple accept="audio/*,.flac,.m4a" onChange={e=>{add(Array.from(e.target.files ?? []));e.target.value='';}}/></div>
      {seq.audioCues.some(c=>c.role===role) && <div className="cut-actions"><label>Find cue<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
        <label>Selected cue<select aria-label="Selected sound cue" value={cue?.id ?? ''} onChange={e=>select(e.target.value)}>
          {!cues.length && <option value="">No matching cues</option>}{cues.map(c=><option key={c.id} value={c.id}>{timecode(c.at,seq.fps)} · {c.label}</option>)}</select></label></div>}
      {cue && <div className="cut-cue" key={cue.id}><div className="cut-actions">
        <button className="btn" onClick={()=>review(cue.at,cue.at+cue.length)}>Play cue in mix</button>
        <button className="btn" onClick={()=>update({at})}>Move to playhead</button>
        {cue.role==='dialogue' && !seq.layers.some(l=>l.kind==='subtitle' && l.cueId===cue.id) && <button className="btn" onClick={()=>change(captionDialogue(seq,new Set([cue.id])))}>Caption dialogue</button>}
        <button className="btn" aria-pressed={!!cue.mute} onClick={()=>update({mute:!cue.mute})}>Mute cue</button></div>
        {cue.text && <blockquote>{cue.text}</blockquote>}
        {cue.role==='dialogue' && <DialogueTakes cue={cue} replace={replaceTake}/>}
        <CueVolume cue={cue} at={at} fps={seq.fps} update={gainPoints=>update({gainPoints})}/>
        <CuePan cue={cue} at={at} fps={seq.fps} update={panPoints=>update({panPoints:panPoints.length?panPoints:undefined})}/>
        <AudioFxRack fx={cue.fx} label={cue.label} onChange={fx=>update({fx})}/>
        <SoundVariation cue={cue} refresh={reload} place={asset=>{
          const variation=newCue(asset.path,asset.duration,cue.role,at,(cue.label.slice(0,148)+' variation'),
            {text:cue.text,characterId:cue.characterId});
          change({...seq,audioCues:[...seq.audioCues,variation]});select(variation.id);setSearch('');
        }}/>
        {crossTarget && <details><summary>Crossfade</summary><div className="cut-actions">
          <label>Incoming cue<select value={crossTarget.id} onChange={e=>setCrossId(e.target.value)}>
            {overlaps.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
          <label>Fade curve<select value={curve} onChange={e=>setCurve(e.target.value as typeof curve)}>
            <option value="equal_power">Equal power</option><option value="linear">Linear</option></select></label>
          <button className="btn" onClick={()=>{const cross=crossfadeCues(cue,crossTarget,curve);
            change({...seq,audioCues:seq.audioCues.map(c=>c.id===cue.id?cross.outgoing:c.id===crossTarget.id?cross.incoming:c)});}}>
            Crossfade {crossfadeOverlap(cue,crossTarget).toFixed(2)} s</button></div></details>}
        <details><summary>Edit sound cue</summary><div className="cut-cue-fields">
          <div className="cut-actions">
            <button className="btn" disabled={!canCut} onClick={()=>{const split=splitSound(seq,cue.id,at);change(split.sequence);select(split.right.id);}}>Split at playhead</button>
            <button className="btn" disabled={!canCut} onClick={()=>trimAtPlayhead('start')}>Trim start to playhead</button>
            <button className="btn" disabled={!canCut} onClick={()=>trimAtPlayhead('end')}>Trim end to playhead</button>
          </div>
          <label>Label<input key={cue.label} defaultValue={cue.label} maxLength={160} onBlur={e=>{if(e.target.value!==cue.label)update({label:e.target.value});}}/></label>
          {numberFields.map(([key,label,min])=><label key={key}>{label}<input key={String(cue[key])} type="number" min={min} step="any" defaultValue={cue[key] ?? 0}
            onBlur={e=>{if(e.target.valueAsNumber!==(cue[key] ?? 0)){update({[key]:e.target.valueAsNumber});e.target.value=String(cue[key] ?? 0);}}}/></label>)}
          <label><input type="checkbox" checked={cue.loop} onChange={e=>update({loop:e.target.checked})}/> Loop source range</label>
          <button className="btn danger" onClick={()=>change({...seq,audioCues:seq.audioCues.filter(c=>c.id!==cue.id)})}><Trash2 size={14}/> Remove cue</button>
        </div></details></div>}
    </div></section>;
}
