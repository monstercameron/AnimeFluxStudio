import {useMemo,useState} from 'react';
import {AlertTriangle,CheckCircle2,Mic,Scissors,ShieldCheck} from 'lucide-react';
import {
  applySafeDialogueTrims,
  type ClipDialogueAudit,
  type MediaTranscript,
  type SequenceDialogueAudit,
} from '../core/transcript';
import {timecode,type CutClip,type Sequence} from '../core/sequence';

type Props={
  seq:Sequence;
  selectedClip?:CutClip;
  cursor:number;
  sequenceSec:number;
  transcripts:Record<string,MediaTranscript>;
  audit:SequenceDialogueAudit;
  busy:boolean;
  transcribeClip:(path:string,force?:boolean)=>Promise<void>;
  transcribeAll:(force?:boolean)=>Promise<void>;
  seekClip:(sourceSec:number)=>void;
  seekTimeline:(timelineSec:number)=>void;
  change:(next:Sequence)=>void;
  selectClip:(clipId:string)=>void;
};

export function CutTranscript({
  seq,
  selectedClip,
  cursor,
  sequenceSec,
  transcripts,
  audit,
  busy,
  transcribeClip,
  transcribeAll,
  seekClip,
  seekTimeline,
  change,
  selectClip,
}:Props) {
  const [showAllClips,setShowAllClips]=useState(false);

  const selectedAudit:ClipDialogueAudit|undefined=useMemo(
    ()=>selectedClip?audit.items.find(it=>it.targetKind==='clip' && it.id===selectedClip.id):undefined,
    [audit.items,selectedClip]
  );

  const clippedItems=useMemo(
    ()=>audit.items.filter(it=>it.status==='clipped' || it.status==='tight'),
    [audit.items]
  );

  const fixAll=(includeTight:boolean)=>{
    const {sequence,changedClipIds,changedCueIds}=applySafeDialogueTrims(seq,audit,{includeTight});
    if(changedClipIds.length || changedCueIds.length)change(sequence);
  };

  const fixOne=(clipId:string,includeTight=true)=>{
    const {sequence,changedClipIds,changedCueIds}=applySafeDialogueTrims(seq,audit,{includeTight,clipIds:[clipId]});
    if(changedClipIds.length || changedCueIds.length)change(sequence);
  };

  const statusTone=audit.summary.clippedItems>0?'danger':audit.summary.tightItems>0?'warn':'ok';

  return <section className="cut-tools cut-transcript" aria-label="Timed transcript and dialogue cut guard">
    <header>
      <h2>
        <Mic size={16} style={{verticalAlign:'text-bottom',marginRight:6}}/>
        Timed Transcript &amp; Dialogue Cut Guard
      </h2>
      <div className="cut-actions">
        <span className={'cut-stt-pill cut-stt-'+statusTone}>
          {audit.summary.clippedItems>0
            ?<><AlertTriangle size={13}/> {audit.summary.clippedItems} clip{audit.summary.clippedItems===1?'':'s'} cutting lines ({audit.summary.totalClippedWords} words)</>
            :audit.summary.tightItems>0
              ?<><AlertTriangle size={13}/> {audit.summary.tightItems} tight speech edge{audit.summary.tightItems===1?'':'s'}</>
              :audit.summary.transcribedItems>0
                ?<><CheckCircle2 size={13}/> All transcribed lines intact ({audit.summary.transcribedItems}/{audit.summary.totalItems})</>
                :<>Not transcribed yet ({audit.summary.untranscribedItems} clips)</>}
        </span>
        <button className="btn primary" disabled={busy || !seq.clips.length} onClick={()=>void transcribeAll(false)}>
          <Mic size={14}/> Transcribe sequence (STT)
        </button>
        {selectedClip && <button className="btn" disabled={busy} onClick={()=>void transcribeClip(selectedClip.path,Boolean(transcripts[selectedClip.path]))}>
          {transcripts[selectedClip.path]?'Re-transcribe clip':'Transcribe clip'}
        </button>}
        {audit.summary.clippedItems>0 && <button className="btn danger" disabled={busy} onClick={()=>fixAll(false)}>
          <ShieldCheck size={14}/> Auto-fix cut lines
        </button>}
        {audit.summary.clippedItems===0 && audit.summary.tightItems>0 && <button className="btn" disabled={busy} onClick={()=>fixAll(true)}>
          <ShieldCheck size={14}/> Add safe breath margin
        </button>}
      </div>
    </header>

    {clippedItems.length>0 && <div className="cut-stt-alerts" role="region" aria-label="Dialogue cut warnings">
      {clippedItems.map(item=><div key={item.targetKind+':'+item.id} className={'cut-stt-alert cut-stt-alert-'+(item.status==='clipped'?'danger':'warn')}>
        <div className="cut-stt-alert-body">
          <strong>
            {item.targetKind==='clip'?'Clip '+(item.index+1):'Voice cue'} · {item.label}
            {item.headClipped && <em className="cut-stt-edge-tag">IN CUTS LINE</em>}
            {item.tailClipped && <em className="cut-stt-edge-tag">OUT CUTS LINE</em>}
            {!item.headClipped && item.headTight && <em className="cut-stt-edge-tag warn">TIGHT IN</em>}
            {!item.tailClipped && item.tailTight && <em className="cut-stt-edge-tag warn">TIGHT OUT</em>}
          </strong>
          {item.violations.map((v,idx)=><p key={idx}>{v.message}</p>)}
        </div>
        <div className="cut-actions">
          {item.targetKind==='clip' && <button className="btn" onClick={()=>{selectClip(item.id);seekTimeline(item.timelineStart);}}>Inspect</button>}
          <button className="btn" onClick={()=>fixOne(item.id,true)}>
            <Scissors size={13}/> Snap safe ({item.safeStart.toFixed(2)}–{item.safeEnd.toFixed(2)}s)
          </button>
        </div>
      </div>)}
    </div>}

    {selectedClip && selectedAudit && <div className="cut-stt-clip">
      <div className="cut-stt-clip-head">
        <strong>Clip {selectedAudit.index+1} synced words</strong>
        <small>
          Window: {timecode(selectedClip.start,seq.fps)} – {timecode(selectedClip.end,seq.fps)}
          {selectedAudit.hasTranscript && transcripts[selectedClip.path] && <> · Provider: {transcripts[selectedClip.path].provider}</>}
          {selectedAudit.firstSpeechSec!==null && selectedAudit.lastSpeechSec!==null && <> · Speech: {selectedAudit.firstSpeechSec.toFixed(2)}s – {selectedAudit.lastSpeechSec.toFixed(2)}s</>}
        </small>
      </div>
      {!selectedAudit.hasTranscript
        ?<p className="cut-stt-empty">No STT transcript cached for this clip yet. Click <b>Transcribe clip</b> or <b>Transcribe sequence (STT)</b> to detect spoken words and guard against mid-line cuts.</p>
        :selectedAudit.words.length===0
          ?<p className="cut-stt-empty">No spoken dialogue detected in this clip (action / SFX / ambience only).</p>
          :<div className="cut-stt-words" role="list" aria-label="Word-level timed transcript">
            {selectedAudit.words.map((w,i)=>{
              const active=cursor>=w.start && cursor<=w.end;
              return <button
                key={i+'-'+w.start}
                type="button"
                role="listitem"
                className={'cut-stt-word state-'+w.state+(active?' is-active':'')}
                title={`${w.text} (${w.start.toFixed(3)}s – ${w.end.toFixed(3)}s${w.speaker?' · '+w.speaker:''}) · ${w.state.replace('_',' ')}`}
                onClick={()=>{
                  if(w.timelineStart!==null)seekTimeline(w.timelineStart);
                  else seekClip(w.start);
                }}
              >
                {w.text}
                {(w.state==='clipped_head' || w.state==='clipped_tail') && <AlertTriangle size={11}/>}
              </button>;
            })}
          </div>}
    </div>}

    {audit.timelineSpans.length>0 && <details className="cut-stt-all" open={showAllClips} onToggle={e=>setShowAllClips(e.currentTarget.open)}>
      <summary>Full synced sequence transcript ({audit.timelineSpans.length} lines)</summary>
      <div className="cut-stt-lines">
        {audit.timelineSpans.map(span=>{
          const isNow=sequenceSec>=span.timelineStart && sequenceSec<=span.timelineEnd;
          return <button
            key={span.id}
            type="button"
            className={'cut-stt-line status-'+span.status+(isNow?' is-active':'')}
            onClick={()=>{
              if(span.targetKind==='clip')selectClip(span.clipId);
              seekTimeline(span.timelineStart);
            }}
          >
            <span className="cut-stt-tc">{timecode(span.timelineStart,seq.fps)} – {timecode(span.timelineEnd,seq.fps)}</span>
            <span className="cut-stt-clip-name">{span.clipLabel}</span>
            <span className="cut-stt-line-text">{span.speaker?`[${span.speaker}] `:''}{span.text}</span>
            {span.status!=='intact' && <em className={'cut-stt-edge-tag'+(span.status==='tight'?' warn':'')}>{span.status==='clipped'?'CUT':'TIGHT'}</em>}
          </button>;
        })}
      </div>
    </details>}
  </section>;
}
