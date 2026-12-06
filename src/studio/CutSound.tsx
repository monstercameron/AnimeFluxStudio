import {useEffect,useRef,useState} from 'react';
import {AudioLines,FolderOpen,Plus,Trash2} from 'lucide-react';
import {captionDialogue,clipName,clipUrl,splitSound,timecode,type Sequence} from '../core/sequence';
import {automationDb,defaultDucking,samples,trimCue,crossfadeCues,crossfadeOverlap,type GainPoint} from '../core/sequenceAudio';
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
    change({...seq,buses:{...seq.buses,[id]:{...seq.buses[id],...patch}}});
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
