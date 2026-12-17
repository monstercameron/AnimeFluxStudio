import {clipFrames,clipName,layerFrames,markerFrame,timecode,transitionNames,type Sequence} from '../core/sequence';
import {busNames,cueRoles} from '../core/sequenceAudio';
import {useMemo,useState} from 'react';
import type {AudioRole} from '../core/sequenceAudio';
import {InlineWaveform} from './InlineWaveform';
import type {TimelineTranscriptSpan} from '../core/transcript';

type Span={start:number;end:number;name:string;transition?:number;cueId?:string;hidden?:boolean;speechStatus?:'intact'|'tight'|'clipped'};
type Props={seq:Sequence;total:number;frame:number;seek:(frame:number)=>void;snap:boolean;pick:(id:string)=>void;
  move:(id:string,frame:number,role:AudioRole)=>void;speechSpans?:TimelineTranscriptSpan[]};
const cueMime='application/x-anime-episode-cue';
function buildRows(seq:Sequence,total:number,speechSpans?:TimelineTranscriptSpan[]) {
  const rows:{label:string;spans:Span[];role?:AudioRole}[]=[];
  let at=0;
  rows.push({label:'Picture',spans:seq.clips.map((clip,i)=>{
    const start=at;at+=clipFrames(clip,seq.fps);
    const tr=clip.transition && (i>0 || clip.transition.kind==='fade')?clip.transition:undefined;
    return {start,end:at,name:(clip.label ?? clipName(clip.path))+(tr?' · '+transitionNames[tr.kind]:''),
      transition:tr?Math.min(at-start,Math.max(1,Math.round(tr.seconds*seq.fps))):0};
  })});
  if(speechSpans && speechSpans.length){
    const lanes:Span[][]=[];
    for(const sp of speechSpans){
      const start=Math.max(0,Math.round(sp.timelineStart*seq.fps));
      if(start>=total)continue;
      const end=Math.min(total,Math.max(start+1,Math.round(sp.timelineEnd*seq.fps)));
      const prefix=sp.status==='clipped'?'⚠ CUT: ':sp.status==='tight'?'⚠ ': '';
      const span:Span={start,end,name:prefix+(sp.speaker?`[${sp.speaker}] `:'')+sp.text,speechStatus:sp.status};
      const lane=lanes.find(l=>l[l.length-1].end<=start);
      if(lane)lane.push(span);else lanes.push([span]);
    }
    lanes.forEach(spans=>rows.push({label:'Speech',spans}));
  }
  for(const [kind,label] of [['video','Overlays'],['image','Images'],['title','Titles'],['subtitle','Subtitles']] as const){
    const lanes:Span[][]=[];
    const spans=seq.layers.filter(l=>l.kind===kind).map(l=>({...layerFrames(l,seq.fps),name:l.kind==='image' || l.kind==='video'?clipName(l.path):l.text,hidden:l.hidden})).sort((a,b)=>a.start-b.start);
    for(const span of spans){
      if(span.start>=total)continue;
      const lane=lanes.find(items=>items[items.length-1].end<=span.start);
      if(lane)lane.push(span);else lanes.push([span]);
    }
    lanes.forEach(spans=>rows.push({label,spans}));
  }
  for(const role of cueRoles){
    const lanes:Span[][]=[];
    for(const cue of seq.audioCues.filter(c=>c.role===role).sort((a,b)=>a.at-b.at)){
      const start=Math.round(cue.at*seq.fps);
      if(start>=total)continue;
      const span={start,end:Math.max(start+1,Math.round((cue.at+cue.length)*seq.fps)),name:cue.label,cueId:cue.id};
      const lane=lanes.find(l=>l[l.length-1].end<=start);
      if(lane)lane.push(span);else lanes.push([span]);
    }
    if(!lanes.length)lanes.push([]);
    lanes.forEach(spans=>rows.push({label:busNames[role],role,spans}));
  }
  return rows;
}
export function TimelineOverview({seq,total,frame,seek,pick,move,snap,speechSpans}:Props) {
  const rows=useMemo(()=>buildRows(seq,total,speechSpans),[seq.clips,seq.layers,seq.audioCues,seq.fps,total,speechSpans]);
  const cueById=useMemo(()=>new Map(seq.audioCues.map(c=>[c.id,c])),[seq.audioCues]);
  const [zoom,setZoom]=useState(1),[windowStart,setWindowStart]=useState(0);
  const width=Math.max(1,Math.ceil(total/zoom)),first=Math.max(0,Math.min(total-width,windowStart)),last=Math.min(total,first+width);
  const markers=useMemo(()=>seq.markers.map(m=>({...m,frame:markerFrame(m,seq.fps)})).filter(m=>m.frame>=first && m.frame<last),[seq.markers,seq.fps,first,last]);
  const pos=(x:number,box:DOMRect)=>Math.max(first,Math.min(last-1,first+Math.floor((x-box.left)*width/box.width)));
  const center=(z:number)=>{setZoom(z);setWindowStart(Math.max(0,Math.round(frame-total/z/2)));};
  return <><div className="cut-zoom"><label>Timeline scale <select value={zoom} onChange={e=>center(Number(e.target.value))}>{[1,4,16,64].map(z=><option value={z} key={z}>{z===1?'Fit episode':z+'×'}</option>)}</select></label>
    {zoom>1 && <><button className="btn" aria-label="Previous timeline window" disabled={!first} onClick={()=>setWindowStart(first-width)}>‹</button>
    <button className="btn" onClick={()=>center(zoom)}>Center playhead</button><button className="btn" aria-label="Next timeline window" disabled={last>=total} onClick={()=>setWindowStart(first+width)}>›</button></>}</div>
    <div className="cut-overview" aria-label="Entire edited timeline">
    <div className="cut-track-ruler"><span>{timecode(first/seq.fps,seq.fps)}</span><span>{timecode(last/seq.fps,seq.fps)}</span></div>
    {rows.map(({label,spans,role},i)=><div className="cut-track-row" key={i} data-track={label}><small>{label}</small>
      <div className="cut-track" aria-label={label+' track'} onClick={e=>seek(pos(e.clientX,e.currentTarget.getBoundingClientRect()))}
        onDragOver={e=>{if(role && e.dataTransfer.types.includes(cueMime))e.preventDefault();}}
        onDrop={e=>{if(!role || !e.dataTransfer.types.includes(cueMime))return;e.preventDefault();
          const [id,offset]=e.dataTransfer.getData(cueMime).split(' ');if(!seq.audioCues.some(c=>c.id===id) || !Number.isFinite(Number(offset)))return;
          const box=e.currentTarget.getBoundingClientRect();let at=Math.max(0,pos(e.clientX,box)-Number(offset));
          if(snap){const tolerance=Math.min(seq.fps*.25,Math.max(1,6*width/box.width));
            const near=markers.filter(m=>Math.abs(m.frame-at)<=tolerance).sort((a,b)=>Math.abs(a.frame-at)-Math.abs(b.frame-at))[0];if(near)at=near.frame;}
          move(id,at,role);}}>
        {spans.filter(s=>s.start<last && s.end>first).map((s,j)=>{
          const cue=s.cueId?cueById.get(s.cueId):undefined;
          const hiddenTag=s.hidden?' (hidden)':'';
          return <button type="button" key={s.cueId ?? j} title={s.name+hiddenTag} aria-label={label+' at '+timecode(s.start/seq.fps,seq.fps)+' · '+s.name+hiddenTag}
            className={s.speechStatus?'cut-speech-span cut-speech-'+s.speechStatus:undefined}
            draggable={!!s.cueId} onDragStart={e=>{if(s.cueId){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(cueMime,s.cueId+' '+Math.max(0,pos(e.clientX,e.currentTarget.parentElement!.getBoundingClientRect())-s.start));}}}
            onClick={e=>{if(s.cueId){e.stopPropagation();pick(s.cueId);seek(s.start);}else if(s.speechStatus || !e.detail){e.stopPropagation();seek(s.start);}}}
            style={{left:(100*(Math.max(s.start,first)-first)/width)+'%',width:(100*(Math.min(last,s.end)-Math.max(s.start,first))/width)+'%',...(s.hidden?{opacity:0.35,borderStyle:'dashed',borderWidth:'1px',borderColor:'var(--line-strong)',boxSizing:'border-box' as const}:{})}}>
            {cue && <InlineWaveform path={cue.path} sourceIn={cue.sourceIn} sourceOut={cue.sourceOut} length={cue.length} loop={cue.loop} loopOffset={cue.loopOffset}/>}
            {!!s.transition && s.start+s.transition>first && <i style={{width:(100*Math.min(s.transition,s.end-s.start)/(s.end-s.start))+'%'}}/>}
            {cue?<span className="cut-track-label" style={{position:'relative',zIndex:1}}>{s.name}</span>:s.name}
          </button>;
        })}
        {markers.map(m=><i key={m.id} className="cut-track-marker" title={m.label} style={{left:(100*(m.frame-first)/width)+'%'}}/>)}
        {frame>=first && frame<last && <i className="cut-track-head" style={{left:(100*(frame-first)/width)+'%'}}/>}
      </div></div>)}
  </div></>;
}
