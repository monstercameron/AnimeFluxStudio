import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Download,Film,Flag,FolderOpen,Magnet,MousePointer2,Play,Plus,Redo2,Save,Scissors,SquareSplitHorizontal,Trash2,Undo2} from 'lucide-react';
import {blankSequence,clipAtFrame,clipFrames,clipName,clipUrl,editAtMarker,effects,formats,importVideo,markerFrame,rates,sequenceSchema,splitClip,timecode,type CutClip,type CutMarker,type Sequence} from '../core/sequence';
import {currentSeriesId,trpc} from '../core/sqliteClient';
import {Workspace} from './Workspace';
import './videoEditor.css';
import {CutAudioScopes} from './CutAudioScopes';
import {CutVideoScopes} from './CutVideoScopes';
import {CutTranscript} from './CutTranscript';
import {CutPacingTracker} from './CutPacingTracker';
import {auditSequenceDialogueCuts,checkEdgeAgainstTranscript,type MediaTranscript} from '../core/transcript';
import {ReviewVideo} from './ReviewVideo';
import {rippleDelete} from '../core/rippleEdit';
import {CutLayers} from './CutLayers';
import {CutSound} from './CutSound';
import {CutExports} from './CutExports';
import {TimelineMonitor,type Transport} from './TimelineMonitor';
import {OutputControls} from './OutputControls';
import {outputDimensions,outputResolutions,frameRateSchema,rateLabel} from '../core/sequence';
import {syncDialogueCaptions} from '../core/sequence';
import {deliverySchema,deliveryNames,subtitleModeNames,subtitleModeSchema,type Delivery,type SubtitleMode} from '../core/delivery';
import {TimelineOverview} from './TimelineOverview';
import {TimelineSearch} from './TimelineSearch';
import {CutReviewNotes} from './CutReviewNotes';
import {episodeReviewPath} from '../core/reviewLink';
import {PicturePlaceholder,ReplacePicture} from './CutPictureSlots';
import {stemRoles,stemNames,type StemRole} from '../core/sequenceAudio';
import {LayOutEpisode,useSceneBin,type BinClipItem,type BinVideo,type EpisodePlan} from './CutScenes';
import {transitionNames} from '../core/sequence';
import {createClientLogger} from '../core/clientLog';
import {currentRoute,href as pageHref,navigate,onRouteChange} from './router';

const log=createClientLogger('video-editor');
/** True while the cut poll is failing, so an outage is logged once. */
let syncFailing=false;

const message=(e:unknown)=>e instanceof Error?e.message:'The operation failed.';
const sourceFromRoute=()=>currentRoute().query.get('source') || '';
const seconds=(n:number)=>Number(n.toFixed(4));
const binType='application/x-anime-studio-source',clipType='application/x-anime-studio-clip';
type EditTool='select'|'razor'|'trim';
function fraction(x:number,rect:DOMRect){return Math.max(0,Math.min(1,(x-rect.left)/rect.width));}

export function VideoEditor() {
  const readCut=()=>currentRoute().query.get('cut') || undefined;
  const [cutId,setCutId]=useState(readCut);
  useEffect(()=>onRouteChange(()=>setCutId(readCut())),[]);
  return <EpisodeEditor key={cutId ?? 'original'} cutId={cutId}/>;
}
function EpisodeEditor({cutId}:{cutId?:string}) {
  const [cuts,setCuts]=useState<Awaited<ReturnType<typeof trpc.listEpisodeCuts.query>>>([]);
  const [startedExport,setStartedExport]=useState<Awaited<ReturnType<typeof trpc.getSequenceExport.query>>>();
  const [seq,setSeq]=useState<Sequence>(blankSequence);
  const [revision,setRevision]=useState(0);
  const [dirty,setDirty]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [newer,setNewer]=useState(false);
  const [paths,setPaths]=useState<string[]>([]);
  const [images,setImages]=useState<string[]>([]);
  const [audioPaths,setAudioPaths]=useState<string[]>([]);
  const [focusCue,setFocusCue]=useState<{id:string}>();
  const [detachRole,setDetachRole]=useState<'dialogue'|'music'|'sfx'>('sfx');
  const [videos,setVideos]=useState<BinVideo[]>([]);
  const [source,setSource]=useState(sourceFromRoute);
  const [copied,setCopied]=useState(false),linkedHref=useRef<string>();
  useEffect(()=>{if(copied){const timer=window.setTimeout(()=>setCopied(false),1800);return ()=>clearTimeout(timer);}},[copied]);
  const [selected,setSelected]=useState('');
  const [cursor,setCursor]=useState(0);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [transcripts,setTranscripts]=useState<Record<string,MediaTranscript>>({});
  const [output,setOutput]=useState<{url:string;name:string;preview:boolean;linked:boolean;startFrame:number;frames:number;fps:number|null;ratio:string|null}|null>(null);
  const [stem,setStem]=useState<StemRole|'mix'>('mix');
  const submitted=useRef<{jobId:string;sequence:Sequence}>();
  const [tool,setTool]=useState<EditTool>('select');
  const [snap,setSnap]=useState(true),[markerId,setMarkerId]=useState('');
  const [markerLook,setMarkerLook]=useState<CutClip['effect']>('impact');
  const [insertAt,setInsertAt]=useState<number|null>(null);
  const [blade,setBlade]=useState<{id:string;frame:number}|null>(null);
  const [edgeDrag,setEdgeDrag]=useState<{id:string;edge:'start'|'end';x:number;width:number;value:number}|null>(null);
  const history=useRef<{past:Sequence[];future:Sequence[]}>({past:[],future:[]});
  const pendingSeek=useRef<number|null>(null);
  const [sourceOnly,setSourceOnly]=useState(()=>!!sourceFromRoute());
  const [transport,setTransport]=useState<Transport>({frame:0,playing:false});
  const [liveFrame,setLiveFrame]=useState(0);
  const [rangeIn,setRangeIn]=useState<number>(),[rangeOut,setRangeOut]=useState<number>();
  const frameRef=useRef(0);
  const [programTime,setProgramTime]=useState(0);
  const player=useRef<HTMLVideoElement>(null),importer=useRef<HTMLInputElement>(null);
  const cache='anime-studio:cut-draft:'+currentSeriesId()+(cutId?':'+cutId:'');
  const clip=seq.clips.find(c=>c.id===selected), index=seq.clips.findIndex(c=>c.id===selected);
  const previewPath=clip?.path || source;
  const frames=useMemo(()=>seq.clips.map(c=>clipFrames(c,seq.fps)),[seq.clips,seq.fps]);
  const boundaries=useMemo(()=>{const ends=[0];for(const n of frames)ends.push(ends[ends.length-1]+n);return ends;},[frames]);
  const total=boundaries[boundaries.length-1];
  const time=(sec:number)=>timecode(sec,seq.fps);
  const bin=useSceneBin(videos);
  const firstFrame=(i:number)=>boundaries[i] ?? 0;
  const markers=seq.markers.map(m=>({...m,frame:markerFrame(m,seq.fps)})).sort((a,b)=>a.frame-b.frame);
  const activeMarker=markers.find(m=>m.id===markerId) ?? markers[0];
  const live=total>0 && !output && !sourceOnly;
  const canMark=total>0 && (output?output.linked:!!(clip || live));
  const transcriptPathKey=useMemo(()=>{
    const set=new Set<string>();
    for(const c of seq.clips)set.add(c.path);
    for(const cue of seq.audioCues)if(cue.role==='dialogue')set.add(cue.path);
    return Array.from(set).sort().join('\n');
  },[seq.clips,seq.audioCues]);
  useEffect(()=>{
    if(!transcriptPathKey){setTranscripts({});return;}
    let active=true;
    trpc.getMediaTranscripts.query({paths:transcriptPathKey.split('\n')})
      .then(map=>{if(active)setTranscripts(map);})
      .catch(e=>log.warn('transcript.load.failed',undefined,e));
    return ()=>{active=false;};
  },[transcriptPathKey]);
  const dialogueAudit=useMemo(()=>auditSequenceDialogueCuts(seq,transcripts),[seq,transcripts]);
  const clipAuditById=useMemo(()=>new Map(dialogueAudit.items.filter(it=>it.targetKind==='clip').map(it=>[it.id,it])),[dialogueAudit]);
  async function transcribeOne(mediaPath:string,force=false) {
    setBusy('Transcribing speech (STT)…');setError('');
    try{
      const res=await trpc.transcribeMedia.mutate({path:mediaPath,force});
      setTranscripts(prev=>({...prev,[res.transcript.path]:res.transcript}));
    }catch(e){setError(message(e));}
    finally{setBusy('');}
  }
  async function transcribeAllClips(force=false) {
    setBusy('Transcribing sequence dialogue (STT)…');setError('');
    try{
      const res=await trpc.transcribeSequence.mutate({sequence:seq,force});
      setTranscripts(prev=>({...prev,...res.transcripts}));
      if(res.errors.length)setError(`Transcribed with ${res.errors.length} error(s): ${res.errors[0].error}`);
    }catch(e){setError(message(e));}
    finally{setBusy('');}
  }
  function showTimeline(frame:number,playing=false,until?:number) {
    player.current?.pause();pendingSeek.current=null;setOutput(null);setSourceOnly(false);
    setTransport({frame,playing,until});
  }
  useEffect(()=>{
    if(!loaded || !total)return;
    function openFrame(){
      const route=currentRoute(),p=route.query,raw=p.get('frame');
      if(route.href===linkedHref.current)return;
      if((p.get('cut') || undefined)!==cutId)return;
      linkedHref.current=route.href;setCopied(false);
      if(raw!==null && /^\d+$/.test(raw) && Number.isSafeInteger(+raw))showTimeline(Math.min(total-1,+raw));
    }
    openFrame();return onRouteChange(openFrame);
  },[cutId,loaded,total]);
  function followFrame(frame:number) {
    frameRef.current=frame;setLiveFrame(frame);
    const hit=clipAtFrame(seq,frame);
    if(hit){setSelected(hit.clip.id);setCursor(hit.clip.start+hit.offset/seq.fps);}
  }

  async function reloadBin() {
    const data=await trpc.scanGallery.query();
    const found=data.items.filter(i=>i.kind==='video');
    const videos=found.map(i=>i.path);
    setImages(data.items.filter(i=>i.kind==='image').map(i=>i.path));
    setAudioPaths(data.items.filter(i=>i.kind==='audio').map(i=>i.path));
    setVideos(found.map(i=>({path:i.path,modified:i.modified,origin:i.origin})));
    setPaths(videos);setSource(old=>videos.includes(old)?old:videos[0] || '');
  }
  useEffect(()=>{
    let active=true;
    trpc.listEpisodeCuts.query().then(rows=>{if(active)setCuts(rows);}).catch(e=>{if(active)setError(message(e));});
    trpc.loadSequence.query({cutId}).then(saved=>{
      if(!active)return;
      let initial=saved.sequence, restored=false, base=saved.revision;
      try {
        const draft=JSON.parse(localStorage.getItem(cache) || 'null');
        if(Number.isInteger(draft?.revision) && draft.revision>=0) {initial=sequenceSchema.parse(draft.sequence);restored=true;base=draft.revision;}
      }catch(e){ log.warn('draft.restore.failed',undefined,e); /* Another browser session may have removed its draft. */ }
      setSeq(initial);setRevision(base);setDirty(restored);setNewer(base!==saved.revision);setLoaded(true);
      if(!sourceFromRoute()) setSelected(initial.clips[0]?.id || '');
    }).catch(e=>{log.error('cut.load.failed',e);if(active)setError(message(e));});
    reloadBin().catch(e=>{log.error('bin.load.failed',e);if(active)setError(message(e));});
    return ()=>{active=false;};
  },[cache]);
  useEffect(()=>{
    if (!loaded || !dirty)return;
    try {localStorage.setItem(cache,JSON.stringify({revision,sequence:seq}));}
    catch(e){log.warn('draft.save.failed',undefined,e);setError('Local draft storage is unavailable. Use Save cut to keep your changes.');}
  },[seq,revision,dirty,loaded,cache]);
  function adopt(saved:{sequence:Sequence;revision:number}) {
    log.info('cut.loaded',{revision:saved.revision,clips:saved.sequence.clips.length});
    setSeq(saved.sequence);setRevision(saved.revision);setDirty(false);setNewer(false);setOutput(null);setError('');
    setSelected(id=>saved.sequence.clips.some(c=>c.id===id)?id:saved.sequence.clips[0]?.id ?? '');
    history.current={past:[],future:[]};
  }
  useEffect(()=>{
    if(!loaded || busy)return;
    let active=true,pending=false;
    async function sync() {
      if(document.hidden || pending)return;
      pending=true;
      try {
        const latest=await trpc.sequenceRevision.query({cutId});
        if(syncFailing){log.info('sync.recovered');syncFailing=false;}
        if(!active || latest<=revision)return;
        if(dirty){log.warn('cut.conflict',{revision:latest,localRevision:revision});setNewer(true);return;}
        const saved=await trpc.loadSequence.query({cutId});
        if(!active)return;
        adopt(saved);void reloadBin().catch(e=>log.warn('bin.reload.failed',undefined,e));
      }catch(e){ if(!syncFailing)log.warn('sync.failed',undefined,e); syncFailing=true; /* Keep the current cut while disconnected; say so once. */ }
      finally{pending=false;}
    }
    const timer=setInterval(sync,2500);window.addEventListener('focus',sync);
    return ()=>{active=false;clearInterval(timer);window.removeEventListener('focus',sync);};
  },[loaded,busy,dirty,revision]);
  function apply(next:Sequence) {
    next=syncDialogueCaptions(next);
    if(next.clips!==seq.clips || next.layers!==seq.layers || next.audioCues!==seq.audioCues || next.buses!==seq.buses || next.ducking!==seq.ducking || next.fps!==seq.fps || next.ratio!==seq.ratio || next.fit!==seq.fit ||
      next.resolution!==seq.resolution || next.channelMode!==seq.channelMode || next.brightness!==seq.brightness ||
      next.contrast!==seq.contrast || next.saturation!==seq.saturation || next.gainDb!==seq.gainDb || next.balance!==seq.balance || next.mastering!==seq.mastering)setOutput(null);
    setSeq(next);setDirty(true);setError('');
  }
  function change(next:Sequence) {
    history.current.past=[...history.current.past.slice(-79),seq];
    history.current.future=[];apply(next);
  }
  function travel(undo:boolean) {
    const {past,future}=history.current;
    const next=(undo?past:future).pop();
    if(!next)return;
    log.info(undo?'edit.undone':'edit.redone',{clips:next.clips.length});
    (undo?future:past).push(seq);apply(next);
    if(!next.clips.some(c=>c.id===selected))setSelected(next.clips[0]?.id ?? '');
  }
  function patchClip(patch:Partial<CutClip>) {
    log.info('clip.changed',{clip:selected,fields:Object.keys(patch)});
    change({...seq,clips:seq.clips.map(c=>c.id===selected?{...c,...patch}:c)});
  }
  const currentCut=useRef(seq);currentCut.current=seq;
  function detachAudio(){
    if(!clip)return;
    void run('Detaching sound…',async()=>{
      const cue=await trpc.detachClipSound.mutate({sequence:seq,clipId:clip.id,role:detachRole});
      if(currentCut.current!==seq)throw Error('The cut changed while extracting audio. Choose the clip again.');
      change({...seq,clips:seq.clips.map(c=>c.id===clip.id?{...c,mute:true}:c),audioCues:[...seq.audioCues,cue]});
      setFocusCue({id:cue.id});
    });
  }
  async function run(label:string,fn:()=>Promise<void>) {
    setBusy(label);setError('');
    try {await fn();}catch(e){log.error('action.failed',e,{action:label});setError(message(e));}finally{setBusy('');}
  }
  function append(media:{path:string;duration:number}[],position=seq.clips.length) {
    const clips=media.map(m=>({...m,id:crypto.randomUUID(),start:0,end:m.duration,effect:'none' as const,twos:false,mute:false}));
    if(!clips.length)return;
    const sequenceClips=[...seq.clips];sequenceClips.splice(position,0,...clips);
    log.info('clips.added',{count:clips.length,position,clips:sequenceClips.length});
    change({...seq,clips:sequenceClips});setSelected(clips[0].id);setCursor(0);
    showTimeline(firstFrame(position));
  }
  function add(path:string,position=seq.clips.length) {
    void run('Loading clip…',async()=>append([{path,...await trpc.inspectClip.query({path})}],position));
  }
  /** Puts the finished render of each shot of an episode at the end of the cut, in story order. */
  function layOut(episode:EpisodePlan,renders:string[]) {
    void run('Laying out the episode…',async()=>{
      const media=await Promise.all(renders.map(async path=>({path,...await trpc.inspectClip.query({path})})));
      log.info('episode.laidOut',{episodeId:episode.id,clips:media.length,shots:episode.shots});
      append(media);
    });
  }
  function importAt(files:File[],position=seq.clips.length) {
    if(!files.length)return;
    void run('Importing videos…',async()=>{
      const added:{path:string;duration:number}[]=[];
      try {for(const file of files)added.push(await importVideo(file));}
      catch(e){log.error('clips.import.failed',e,{files:files.length,imported:added.length});throw e;}
      finally {append(added,position);await reloadBin();}
    });
  }
  function dropPosition(e:React.DragEvent<HTMLDivElement>) {
    const block=(e.target as HTMLElement).closest<HTMLElement>('[data-cut-index]');
    if(!block)return seq.clips.length;
    return Number(block.dataset.cutIndex)+(fraction(e.clientX,block.getBoundingClientRect())>=0.5?1:0);
  }
  function accepts(data:DataTransfer) {return [binType,clipType,'Files'].some(t=>data.types.includes(t));}
  function drop(e:React.DragEvent<HTMLDivElement>) {
    e.preventDefault();setInsertAt(null);
    if(locked)return;
    const pos=dropPosition(e), item=e.dataTransfer.getData(clipType), sourcePath=e.dataTransfer.getData(binType);
    if(item) {
      const from=seq.clips.findIndex(c=>c.id===item);reorder(from,from<pos?pos-1:pos);
    }else if(paths.includes(sourcePath))add(sourcePath,pos);
    else importAt(Array.from(e.dataTransfer.files),pos);
  }
  function reorder(from:number,to:number) {
    if(from<0 || to<0 || from===to || to>=seq.clips.length)return;
    const clips=[...seq.clips];clips.splice(to,0,...clips.splice(from,1));
    log.info('clip.moved',{from,to});
    change({...seq,clips});
  }
  function selectClip(c:CutClip) {setSelected(c.id);setCursor(c.start);showTimeline(firstFrame(seq.clips.indexOf(c)));}
  function trim(edge:'start'|'end',n:number) {
    if(!clip)return;
    if(!Number.isFinite(n) || n<0 || n>clip.duration+0.0001 || (edge==='start'?n>=clip.end:n<=clip.start)){
      log.warn('trim.refused',{clip:clip.id,edge,seconds:n});
      setError('The in point must precede the out point, within the source duration.');return false;
    }
    patchClip({[edge]:Math.min(n,clip.duration)});
    if(edge==='start' && cursor<n || edge==='end' && cursor>n) seek(n);
    return true;
  }
  function splitAt(c:CutClip,frame:number) {
    if(frame<=0 || frame>=clipFrames(c,seq.fps))return;
    const [left,tail]=splitClip(c,frame,seq.fps);
    log.info('clip.split',{clip:c.id,frame,into:[left.id,tail.id]});
    const clips=[...seq.clips];clips.splice(clips.findIndex(item=>item.id===c.id),1,left,tail);
    change({...seq,clips});setSelected(tail.id);setCursor(tail.start);
    showTimeline(firstFrame(seq.clips.indexOf(c))+frame);
  }
  function snappedOffset(i:number,offset:number) {
    if(!snap)return offset;
    const start=firstFrame(i),end=start+frames[i],frame=start+offset;
    const nearest=markers.filter(m=>m.frame>=start && m.frame<=end && Math.abs(m.frame-frame)<=2)
      .sort((a,b)=>Math.abs(a.frame-frame)-Math.abs(b.frame-frame))[0];
    return nearest?nearest.frame-start:offset;
  }
  function addMarker(frame:number) {
    if(!canMark)return;
    const at=Math.max(0,Math.min(total-1,frame));
    const existing=markers.find(m=>m.frame===at);
    if(existing){setMarkerId(existing.id);return;}
    const marker={id:crypto.randomUUID(),label:'Blade hit',seconds:at/seq.fps};
    log.info('marker.added',{marker:marker.id,frame:at});
    change({...seq,markers:[...seq.markers,marker]});setMarkerId(marker.id);
  }
  function updateMarker(marker:CutMarker,patch:Partial<Pick<CutMarker,'label'|'seconds'>>) {
    log.info('marker.updated',{marker:marker.id,fields:Object.keys(patch)});
    change({...seq,markers:seq.markers.map(m=>m.id===marker.id?{...m,...patch}:m)});
  }
  function useMarker(effect?:CutClip['effect']) {
    if(!activeMarker || activeMarker.frame>=total)return;
    const next=editAtMarker(seq,activeMarker,effect);
    if(next===seq){seekSequence(activeMarker.frame);return;}
    const target=clipAtFrame(next,activeMarker.frame)!;
    showTimeline(activeMarker.frame);
    change(next);setSelected(target.clip.id);setCursor(target.clip.start);
  }
  function toolMode(next:EditTool){setTool(next);setBlade(null);setEdgeDrag(null);}
  function edgeValue(c:CutClip,x:number) {
    if(!edgeDrag)return c.start;
    const offset=Math.round((x-edgeDrag.x)/edgeDrag.width*clipFrames(c,seq.fps))/seq.fps;
    const step=Math.min(1/seq.fps,c.end-c.start);
    return edgeDrag.edge==='start'?Math.max(0,Math.min(c.end-step,c.start+offset)):
      Math.min(c.duration,Math.max(c.start+step,c.end+offset));
  }
  function render(preview:boolean,range?:{startFrame:number;endFrame:number},audioStem?:typeof stem) {
    setTransport({frame:liveFrame,playing:false});
    player.current?.pause();
    void run(preview?'Rendering preview…':'Starting export…',async()=>{
      log.info('render.started',{preview,clips:seq.clips.length,fps:seq.fps,ratio:seq.ratio});
      if(!preview){
        const job=await trpc.startSequenceExport.mutate({cutId,sequence:seq,mode:'export',range,stem:audioStem});
        submitted.current={jobId:job.jobId,sequence:seq};setStartedExport(job);return;
      }
      const done=log.time('render',{preview,clips:seq.clips.length});
      const result=await trpc.renderSequence.mutate({sequence:seq,preview});
      done({preview});
      setProgramTime(0);
      setOutput({...result,preview,linked:true,startFrame:0,frames:total,fps:seq.fps,ratio:seq.ratio});
    });
  }
  function reviewMarker() {
    if(!activeMarker || activeMarker.frame>=total)return;
    const t=activeMarker.frame/seq.fps;
    reviewRange(t-.5,t+.75);
  }
  function reviewRange(start:number,end:number) {
    const first=Math.min(total-1,Math.max(0,Math.round(start*seq.fps)));
    showTimeline(first,true,Math.max(first+1,Math.round(end*seq.fps)));
  }
  function seek(n:number) {
    if(live && clip){showTimeline(firstFrame(index)+Math.max(0,Math.min(frames[index]-1,Math.round((n-clip.start)*seq.fps))));return;}
    if(player.current){player.current.pause();player.current.currentTime=n;}setCursor(n);
  }
  function seekSequence(frame:number) {
    if(output?.linked && player.current && frame>=output.startFrame && frame<output.startFrame+output.frames){
      const seconds=(frame-output.startFrame)/seq.fps;player.current.pause();player.current.currentTime=seconds;setProgramTime(seconds);return;
    }
    showTimeline(frame);
  }
  function outputFrame(seconds:number){
    if(!output?.linked)return liveFrame;
    return output.startFrame+Math.min(output.frames-1,Math.max(0,Math.round(seconds*seq.fps)));
  }
  const sequenceFrame=live?liveFrame:output?outputFrame(programTime):index<0?0:
    frames.slice(0,index).reduce((a,b)=>a+b,0)+Math.min(frames[index]-1,Math.max(0,Math.round((cursor-clip!.start)*seq.fps)));
  const locked=!!busy || !loaded;
  const hasRange=rangeIn!==undefined && rangeOut!==undefined && rangeIn<rangeOut && rangeOut<=total;
  function deleteRange(){
    if(!hasRange)return;
    change(rippleDelete(seq,rangeIn,rangeOut));
    setRangeIn(undefined);setRangeOut(undefined);
    showTimeline(Math.max(0,Math.min(rangeIn,total-(rangeOut-rangeIn)-1)));
  }
  const cursorFrame=clip?snappedOffset(index,Math.round((cursor-clip.start)*seq.fps)):0;
  const canSplit=clip && !output && cursorFrame>0 && cursorFrame<clipFrames(clip,seq.fps);
  useEffect(()=>{
    function shortcut(e:KeyboardEvent){
      if(locked || e.defaultPrevented || e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('input,textarea,select,[role="dialog"]')))return;
      const key=e.key.toLowerCase();
      if((e.ctrlKey || e.metaKey) && key==='z'){e.preventDefault();travel(!e.shiftKey);return;}
      if(e.ctrlKey || e.metaKey || e.altKey)return;
      if(key==='v' || key==='escape')toolMode('select');
      if(key==='c')toolMode('razor');
      if(key==='t')toolMode('trim');
      if(total && key==='i'){e.preventDefault();setRangeIn(Math.min(total-1,sequenceFrame));}
      if(total && key==='o'){e.preventDefault();setRangeOut(Math.min(total,sequenceFrame+1));}
      if(key==='m' && !e.repeat && canMark){e.preventDefault();addMarker(sequenceFrame);}
    }
    window.addEventListener('keydown',shortcut);return ()=>window.removeEventListener('keydown',shortcut);
  },[locked,seq,selected,sequenceFrame,canMark,total]);
  const sourceRow=(item:BinClipItem)=>{
    const p=item.path;
    const addLabel=item.badge?`${item.label} ${item.badge}`:item.label;
    return <div key={p} className={p===previewPath?'active':''}>
      <button className="cut-source" draggable={!locked} onDragStart={e=>{e.dataTransfer.setData(binType,p);e.dataTransfer.effectAllowed='copy';}} onDragEnd={()=>setInsertAt(null)}
        title={`${item.summary} · Drag to the timeline · ${p}`} onClick={()=>{setSourceOnly(true);setTransport({frame:liveFrame,playing:false});setSelected('');setSource(p);setOutput(null);setCursor(0);}}>
        <Film size={16}/>
        <span className="cut-source-body">
          <span className="cut-source-head">
            <span className="cut-source-name">{item.label}</span>
            {item.badge && <em className="cut-source-badge">{item.badge}</em>}
          </span>
          {item.meta && <small className="cut-source-meta">{item.meta}</small>}
        </span>
      </button>
      <button className="cut-plus" aria-label={'Add '+addLabel+' to timeline'} onClick={()=>add(p)}><Plus size={15}/></button>
    </div>;
  };
  return <Workspace title="editor" actions={<div className="cut-actions">
    <select aria-label="Episode cut" value={cutId ?? ''} disabled={locked} onFocus={()=>void trpc.listEpisodeCuts.query().then(setCuts).catch(e=>setError(message(e)))}
      onChange={e=>{const id=e.target.value;navigate(id?'editor?cut='+encodeURIComponent(id):'editor');}}>
      {cuts.length?cuts.map(c=><option key={c.cutId ?? ''} value={c.cutId ?? ''}>{c.cutId?c.name:'Series cut · '+c.name}</option>):<option value={cutId ?? ''}>{seq.name}</option>}
    </select>
    <button className="btn" disabled={locked} onClick={()=>{const name=window.prompt('New episode cut name');if(name?.trim())void run('Creating cut…',async()=>{
      const created=await trpc.createEpisodeCut.mutate({name:name.trim()});navigate('editor?cut='+created.cutId);
    });}}><Plus size={14}/> New cut</button>
    <small role="status">{busy || (dirty?'Unsaved cut':loaded?'Saved':'Loading…')}</small>
    <button className="btn" disabled={!loaded || dirty || newer} onClick={async()=>{
      const url=new URL(pageHref(episodeReviewPath(currentSeriesId(),cutId,sequenceFrame)),location.href).href;
      try{await navigator.clipboard.writeText(url);setCopied(true);}catch{window.prompt('Copy review link',url);}
    }}>{copied?'Review link copied':'Copy review link'}</button>
    <button className="btn" disabled={locked || !dirty || newer} onClick={()=>void run('Saving…',async()=>{
      const saved=await trpc.saveSequence.mutate({cutId,revision,sequence:seq});
      log.info('cut.saved',{revision:saved.revision,clips:seq.clips.length});
      setRevision(saved.revision);setDirty(false);
      try{localStorage.removeItem(cache);}catch{}
    })}><Save size={15}/> Save cut</button>
    <button className="btn primary" disabled={locked || !total} onClick={()=>render(false)}><Download size={15}/> Export MP4</button>
  </div>}>
    <CutExports cutId={cutId} revision={dirty?undefined:revision} reviewRange={reviewRange} started={startedExport} review={j=>{if(j.url && j.name){
      const linked=j.sourceFps===seq.fps && j.cutId===(cutId ?? null) && ((!dirty && j.revision===revision) || (submitted.current?.jobId===j.jobId && submitted.current.sequence===seq));
      setTransport({frame:liveFrame,playing:false});setProgramTime(0);
      setOutput({url:j.url,name:j.name,preview:j.settings.mode==='preview',linked,startFrame:j.settings.range?.startFrame ?? 0,frames:j.totalFrames,fps:j.sourceFps,ratio:j.sourceRatio});
    }}}/>
    {error && <p role="alert" className="story-error">{error}</p>}
    {newer && <div className="story-error" role="status">A newer cut was saved. Your local edits are still here.
      <button className="btn" disabled={locked} onClick={()=>{if(window.confirm('Discard your local draft and open the latest saved cut?'))void run('Loading…',async()=>{
        const saved=await trpc.loadSequence.query({cutId});adopt(saved);try{localStorage.removeItem(cache);}catch{}
      });}}>Load saved cut</button></div>}
    <fieldset className="cut-workspace" disabled={locked}>
      <div className="cut-top">
        <section className="cut-bin"><header><h2>Media bin</h2><button className="btn" aria-label="Import videos" title="Import videos" onClick={()=>importer.current?.click()}><FolderOpen size={15}/></button></header>
          <input type="file" multiple hidden ref={importer} accept=".mp4,.m4v,.mov,.webm" onChange={e=>{
            const files=Array.from(e.target.files || []);e.target.value='';importAt(files);
          }}/>
          <div className="cut-sources">{bin.groups.map(g=><div key={g.key} className="cut-scene-group" role="group" aria-label={g.title}>
              <h3>{g.title}{g.place && <small>{g.place}</small>}</h3>{g.items.map(sourceRow)}</div>)}
            {bin.groups.length>0 && bin.restItems.length>0 && <h3 className="cut-scene-other">Other media</h3>}
            {bin.restItems.map(sourceRow)}</div>
          <LayOutEpisode episodes={bin.episodes} inCut={new Set(seq.clips.map(c=>c.path))} disabled={locked} onLayOut={layOut}/>
          <PicturePlaceholder fps={seq.fps} add={(frames,label)=>void run('Preparing timed picture…',async()=>{
            const hold=await trpc.createPicturePlaceholder.mutate({fps:seq.fps,frames,label});
            change({...seq,clips:[...seq.clips,hold]});setSelected(hold.id);setCursor(0);showTimeline(total);
          })}/>
          {!paths.length && <p>Import a video or add a timed picture to start your cut.</p>}
          <a className="bible-link" href={pageHref('gallery')}>Open Gallery</a>
        </section>
        <section className="cut-monitor"><header><h2>{live?'Timeline preview':output?(output.preview?'Rendered preview':'Exported sequence'):'Source monitor'}</h2>
          <small>{output?(output.fps?output.ratio+' · '+rateLabel(output.fps)+' fps':output.name):live?seq.ratio+' · '+rateLabel(seq.fps)+' fps':previewPath?(bin.byPath.get(previewPath)?.summary ?? clipName(previewPath)):''}</small></header>
          <div className={live?'cut-live-monitor':'cut-screen'}>
            {live?<TimelineMonitor seq={seq} transport={transport} onFrame={followFrame} onStop={()=>setTransport({frame:frameRef.current,playing:false})} onError={setError}/>:
            output?<ReviewVideo key={output.url} ref={player} src={output.url} path={decodeURIComponent(output.url.slice(1))} failed={setError} controls playsInline onTimeUpdate={e=>setProgramTime(e.currentTarget.currentTime)}/>:previewPath?
              <ReviewVideo key={(clip?.id ?? '')+previewPath} ref={player} src={clipUrl(previewPath)} path={previewPath} controls playsInline muted={clip?.mute}
                onLoadedMetadata={e=>{const start=pendingSeek.current ?? clip?.start ?? 0;pendingSeek.current=null;e.currentTarget.currentTime=start;setCursor(start);}}
                onPlay={e=>{const v=e.currentTarget;if(clip && (v.currentTime<clip.start || v.currentTime>=clip.end-0.002))v.currentTime=clip.start;}}
                onTimeUpdate={e=>{const v=e.currentTarget;if(clip && !v.paused && v.currentTime>=clip.end){v.pause();v.currentTime=clip.end;}setCursor(v.currentTime);}}
                failed={setError}/>:<Film size={40}/>}
          </div>
          <footer><span>{output?(output.fps?timecode(programTime,output.fps)+' / '+timecode(output.frames/output.fps,output.fps):programTime.toFixed(2)+' s'):time(live?liveFrame/seq.fps:cursor)}{live && ' / '+time(total/seq.fps)}</span>
            {live?<button className="btn primary" onClick={()=>showTimeline(!transport.playing && liveFrame===total-1?0:liveFrame,!transport.playing)}>{transport.playing?'Pause timeline':'Play timeline'}</button>:
              total>0 && <button className="btn" onClick={()=>showTimeline(output?outputFrame(programTime):liveFrame)}>Back to timeline</button>}
            {output && !output.preview && <a className="btn" href={output.url} download={output.name}>Download MP4</a>}
            {error && total>0 && <button className="btn" onClick={()=>render(true)}>Render preview</button>}
          </footer>
        </section>
        <section className="cut-inspector"><h2>Sequence settings</h2>
          <label>Sequence title<input value={seq.name} maxLength={120} onChange={e=>change({...seq,name:e.target.value})}/></label>
          <label>Aspect ratio<select aria-label="Aspect ratio" value={seq.ratio} onChange={e=>change({...seq,ratio:e.target.value as Sequence['ratio']})}>
            {Object.keys(formats).map(r=><option key={r} value={r}>{r}</option>)}</select></label>
          <label>Frame rate<select aria-label="Frame rate" value={seq.fps} onChange={e=>change({...seq,fps:frameRateSchema.parse(Number(e.target.value))})}>{rates.map(n=><option key={n} value={n}>{rateLabel(n)} fps</option>)}</select></label>
          <label>Framing<select aria-label="Framing" value={seq.fit} onChange={e=>change({...seq,fit:e.target.value as Sequence['fit']})}><option value="fit">Fit with bars</option><option value="fill">Fill and crop</option></select></label>
          <label>Output resolution<select value={seq.resolution ?? 720} onChange={e=>change({...seq,resolution:Number(e.target.value) as Sequence['resolution']})}>
            {outputResolutions.map(resolution=><option key={resolution} value={resolution}>{outputDimensions({...seq,resolution}).join(' × ')}</option>)}</select></label>
          <label>Delivery preset<select value={seq.deliveryPreset ?? 'mp4_h264'} onChange={e=>{const preset=e.target.value as Delivery;change({...seq,deliveryPreset:preset,encoder:preset==='mp4_evc' && seq.encoder==='nvenc'?'auto':seq.encoder});}}>
            {deliverySchema.options.map(key=><option key={key} value={key}>{deliveryNames[key]}</option>)}</select></label>
          <label>Video encoder<select value={seq.encoder ?? 'auto'} onChange={e=>change({...seq,encoder:e.target.value as Sequence['encoder']})}>
            <option value="auto">Automatic</option><option value="nvenc" disabled={seq.deliveryPreset==='mp4_evc'}>NVIDIA NVENC</option><option value="cpu">CPU</option></select></label>
          <label>Audio output<select value={seq.channelMode ?? 'stereo'} onChange={e=>change({...seq,channelMode:e.target.value as Sequence['channelMode']})}>
            <option value="stereo">Stereo (2.0)</option><option value="surround_5_1">5.1 Surround (6ch)</option><option value="mono">Mono mixdown</option></select></label>
          <label>Subtitles in MP4<select value={seq.subtitleMode ?? 'burn'} onChange={e=>change({...seq,subtitleMode:e.target.value as SubtitleMode})}>
            {subtitleModeSchema.options.map(mode=><option key={mode} value={mode}>{subtitleModeNames[mode]}</option>)}</select></label>
          <label className="cut-check"><input type="checkbox" checked={seq.embedChapters!==false} onChange={e=>change({...seq,embedChapters:e.target.checked})}/> Embed marker chapters in MP4</label>
          <label className="cut-check"><input type="checkbox" checked={!!seq.emitSidecarSrt} onChange={e=>change({...seq,emitSidecarSrt:e.target.checked})}/> Also save sidecar .srt file</label>
          <OutputControls scope="Master" values={seq} change={patch=>change({...seq,...patch})}/>
          <details><summary>Audio delivery</summary><label>WAV tracks<select value={stem} onChange={e=>setStem(e.target.value as typeof stem)}>
            <option value="mix">Full mix</option>{stemRoles.map(r=><option key={r} value={r}>{stemNames[r]}</option>)}
          </select></label><div className="cut-actions"><button className="btn" disabled={!total} onClick={()=>render(false,undefined,stem)}>Export WAV</button>
            {hasRange && <button className="btn" onClick={()=>render(false,{startFrame:rangeIn,endFrame:rangeOut},stem)}>Export range WAV</button>}</div></details>
          <details className="cut-mastering"><summary>Delivery loudness</summary>
            <label><input type="checkbox" checked={!!seq.mastering} onChange={e=>change({...seq,mastering:e.target.checked?{targetLufs:-18,ceilingDbtp:-1.5,rangeLu:11}:null})}/> Master the delivered mix</label>
            {seq.mastering && <><p>Render preview to hear the master. Export history shows measured loudness and true peak.</p>
              {([['targetLufs','Integrated loudness (LUFS)',-70,-5],['ceilingDbtp','True-peak ceiling (dBTP)',-9,0],['rangeLu','Loudness range (LU)',1,50]] as const).map(([key,label,min,max])=>
                <label key={key}>{label}<input key={seq.mastering![key]} type="number" min={min} max={max} step=".1" defaultValue={seq.mastering![key]}
                  onBlur={e=>{const value=e.target.valueAsNumber;if(Number.isFinite(value) && e.target.validity.valid){if(value!==seq.mastering![key])change({...seq,mastering:{...seq.mastering!,[key]:value}});}else e.target.value=String(seq.mastering![key]);}}/></label>)}</>}
          </details>
        </section>
      </div>
      <section className="cut-timeline"><header><h2>Timeline</h2><div className="cut-actions">
        <span>{seq.clips.length} clips · {time(total/seq.fps)}</span>
        <button className="btn" aria-label="Undo edit" title="Undo edit" disabled={!history.current.past.length} onClick={()=>travel(true)}><Undo2 size={14}/></button>
        <button className="btn" aria-label="Redo edit" title="Redo edit" disabled={!history.current.future.length} onClick={()=>travel(false)}><Redo2 size={14}/></button>
      </div></header>
        {total>0 && <TimelineSearch seq={seq} total={total} choose={row=>{
          if(row.kind==='audio')setFocusCue({id:row.item.id});
          if(row.kind==='marker')setMarkerId(row.item.id);
          showTimeline(row.startFrame);
        }}/>}
        {total>0 && <CutReviewNotes seq={seq} frame={sequenceFrame} total={total} canMark={canMark} range={hasRange?{start:rangeIn,end:rangeOut}:undefined} change={change} review={reviewRange}/>}
        {total>0 && <details className="cut-range"><summary>In and out points{hasRange?' · '+(rangeOut-rangeIn)+' frames':''}</summary>
          <div className="cut-actions">
            <button className="btn" aria-keyshortcuts="I" onClick={()=>setRangeIn(Math.min(total-1,sequenceFrame))}>Mark in <kbd>I</kbd></button>
            <output aria-label="Range in">{rangeIn===undefined?'—':time(rangeIn/seq.fps)}</output>
            <button className="btn" aria-keyshortcuts="O" onClick={()=>setRangeOut(Math.min(total,sequenceFrame+1))}>Mark out <kbd>O</kbd></button>
            <output aria-label="Range out">{rangeOut===undefined?'—':time((rangeOut-1)/seq.fps)}</output>
            <button className="btn" disabled={!hasRange} onClick={()=>hasRange && showTimeline(rangeIn,true,rangeOut)}>Play range</button>
            <button className="btn" disabled={!hasRange} onClick={()=>hasRange && render(false,{startFrame:rangeIn,endFrame:rangeOut})}>Export range MP4</button>
            <button className="btn danger" disabled={!hasRange} onClick={deleteRange}>Ripple delete range</button>
            <button className="btn" disabled={rangeIn===undefined && rangeOut===undefined} onClick={()=>{setRangeIn(undefined);setRangeOut(undefined);}}>Clear points</button>
          </div></details>}
        <div className="cut-toolstrip" role="group" aria-label="Timeline tools">
          <button className="btn" aria-pressed={tool==='select'} aria-keyshortcuts="V" onClick={()=>toolMode('select')}><MousePointer2 size={14}/> Select <kbd>V</kbd></button>
          <button className="btn" aria-pressed={tool==='razor'} aria-keyshortcuts="C" onClick={()=>toolMode('razor')}><Scissors size={14}/> Razor <kbd>C</kbd></button>
          <button className="btn" aria-pressed={tool==='trim'} aria-keyshortcuts="T" onClick={()=>toolMode('trim')}><SquareSplitHorizontal size={14}/> Trim <kbd>T</kbd></button>
          <button className="btn" aria-pressed={snap} title="Snap cuts within two frames of a marker" onClick={()=>setSnap(!snap)}><Magnet size={14}/> Snap to markers</button>
          <button className="btn" disabled={!canMark} aria-keyshortcuts="M" onClick={()=>addMarker(sequenceFrame)}><Flag size={14}/> Add marker <kbd>M</kbd></button>
          <small>{tool==='razor'?'Click a frame to split the clip.':tool==='trim'?'Drag a clip edge to change its in or out point.':'Drag media here or move a clip to reorder.'}</small>
        </div>
        {total>0 && <label className="cut-scrub">Sequence playhead<input aria-label="Sequence playhead" type="range" min="0" max={total-1} step="1" value={Math.min(total-1,sequenceFrame)} onChange={e=>seekSequence(Number(e.target.value))}/><span>{time(sequenceFrame/seq.fps)}</span></label>}
        {total>0 && <TimelineOverview seq={seq} total={total} frame={sequenceFrame} snap={snap} seek={frame=>showTimeline(frame)}
          speechSpans={dialogueAudit.timelineSpans}
          pick={id=>setFocusCue({id})} move={(id,frame,role)=>{
            change({...seq,audioCues:seq.audioCues.map(c=>c.id===id?{...c,role,at:frame/seq.fps}:c)});setFocusCue({id});showTimeline(frame);
          }}/>}
        <div className={'cut-strip mode-'+tool+(insertAt===0 && !total?' drop-empty':'')} onDrop={drop}
          onDragOver={e=>{if(!locked && accepts(e.dataTransfer)){e.preventDefault();e.dataTransfer.dropEffect=e.dataTransfer.types.includes(clipType)?'move':'copy';setInsertAt(dropPosition(e));}}}
          onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setInsertAt(null);}}>
          {seq.clips.map((c,i)=>{
            const cAudit=clipAuditById.get(c.id);
            const dragWarn=edgeDrag?.id===c.id?checkEdgeAgainstTranscript(c,edgeDrag.edge,edgeDrag.value,transcripts[c.path]):null;
            const cutHead=cAudit?.headClipped || (dragWarn?.edge==='start' && dragWarn.severity==='clipped');
            const cutTail=cAudit?.tailClipped || (dragWarn?.edge==='end' && dragWarn.severity==='clipped');
            const clipSpan=Math.max(0.01,c.end-c.start);
            return <button key={c.id} data-cut-index={i}
            className={'cut-block'+(insertAt===i?' insert-before':'')+(insertAt===seq.clips.length && i===insertAt-1?' insert-after':'')+(cutHead?' cut-speech-head':'')+(cutTail?' cut-speech-tail':'')+(cAudit?.status==='clipped'?' has-cut-dialogue':cAudit?.status==='tight'?' has-tight-dialogue':'')}
            aria-pressed={c.id===selected} draggable={tool==='select' && !locked} style={{flexGrow:Math.max(1,frames[i]/seq.fps)}}
            onDragStart={e=>{e.dataTransfer.setData(clipType,c.id);e.dataTransfer.effectAllowed='move';selectClip(c);}} onDragEnd={()=>setInsertAt(null)}
            onPointerDown={e=>{if(tool!=='trim' || e.button!==0)return;
              const rect=e.currentTarget.getBoundingClientRect(),edge=fraction(e.clientX,rect)<0.5?'start':'end';
              selectClip(c);e.currentTarget.setPointerCapture(e.pointerId);setEdgeDrag({id:c.id,edge,x:e.clientX,width:rect.width,value:c[edge]});}}
            onPointerMove={e=>{if(tool==='razor')setBlade({id:c.id,frame:snappedOffset(i,Math.round(fraction(e.clientX,e.currentTarget.getBoundingClientRect())*frames[i]))});
              if(edgeDrag?.id===c.id)setEdgeDrag({...edgeDrag,value:edgeValue(c,e.clientX)});}}
            onPointerLeave={()=>setBlade(null)} onPointerCancel={()=>setEdgeDrag(null)}
            onPointerUp={e=>{if(edgeDrag?.id!==c.id)return;const value=edgeValue(c,e.clientX);
              if(value!==c[edgeDrag.edge])trim(edgeDrag.edge,value);setEdgeDrag(null);}}
            onClick={e=>{if(tool==='razor' && e.detail)splitAt(c,snappedOffset(i,Math.round(fraction(e.clientX,e.currentTarget.getBoundingClientRect())*frames[i])));
              else if(tool!=='trim' || !e.detail)selectClip(c);}}>
            <small>{String(i+1).padStart(2,'0')} · {time(frames[i]/seq.fps)}{cAudit?.status==='clipped' && <em className="cut-block-stt-badge">⚠ CUT LINE</em>}{cAudit?.status==='tight' && <em className="cut-block-stt-badge warn">⚠ TIGHT</em>}</small><strong>{c.label ?? clipName(c.path)}</strong>
            <span>{edgeDrag?.id===c.id
              ?(dragWarn?`⚠ ${dragWarn.severity==='clipped'?'CUTS':'Tight'} "${dragWarn.word}" (${time(edgeDrag.value)})`:(edgeDrag.edge==='start'?'In ':'Out ')+time(edgeDrag.value))
              :[effects[c.effect],c.twos?'On twos':'',c.transition?transitionNames[c.transition.kind]:''].filter(Boolean).join(' · ')}</span>
            {cAudit && cAudit.words.length>0 && <div className="cut-block-speech-bar" aria-hidden="true">
              {cAudit.words.filter(w=>w.end>c.start && w.start<c.end).map((w,wi)=>{
                const left=Math.max(0,Math.min(100,100*(Math.max(c.start,w.start)-c.start)/clipSpan));
                const width=Math.max(1.2,Math.min(100-left,100*(Math.min(c.end,w.end)-Math.max(c.start,w.start))/clipSpan));
                return <b key={wi} className={'speech-w state-'+w.state} style={{left:left+'%',width:width+'%'}}/>;
              })}
            </div>}
            {markers.filter(m=>m.frame>=firstFrame(i) && m.frame<firstFrame(i)+frames[i]).map(m=><i key={m.id} className="cut-marker-pin" title={m.label} style={{left:(100*(m.frame-firstFrame(i))/frames[i])+'%'}}/>)}
            {blade?.id===c.id && <i className="cut-blade" style={{left:(100*blade.frame/frames[i])+'%'}}/>}</button>;
          })}
          {!total && <p>Drop videos here from the media bin or a folder.</p>}</div>
        {activeMarker && <div className="cut-marker-editor">
          <label>Timeline markers<select aria-label="Timeline markers" value={activeMarker.id} onChange={e=>{
            const m=markers.find(m=>m.id===e.target.value)!;setMarkerId(m.id);if(m.frame<total)seekSequence(m.frame);
          }}>{markers.map(m=><option key={m.id} value={m.id}>{time(m.frame/seq.fps)} · {m.label}{m.frame>=total?' (outside cut)':''}</option>)}</select></label>
          <button className="btn" disabled={activeMarker.frame>=total} onClick={reviewMarker}><Play size={14}/> Review hit</button>
          <button className="btn" disabled={activeMarker.frame>=total} onClick={()=>seekSequence(activeMarker.frame)}>Go to marker</button>
          <details><summary>Marker edits</summary><div className="cut-marker-controls">
          <label>Marker name<input key={activeMarker.id+activeMarker.label} defaultValue={activeMarker.label} maxLength={80} onBlur={e=>{
            const label=e.target.value.trim() || activeMarker.label;e.target.value=label;
            if(label!==activeMarker.label)updateMarker(activeMarker,{label});
          }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>
          <button className="btn" disabled={!canMark} onClick={()=>updateMarker(activeMarker,{seconds:Math.min(total-1,sequenceFrame)/seq.fps})}>Move to playhead</button>
          <button className="btn" aria-label="Delete marker" onClick={()=>{log.info('marker.deleted',{marker:activeMarker.id});change({...seq,markers:seq.markers.filter(m=>m.id!==activeMarker.id)});}}><Trash2 size={14}/></button>
          <div className="cut-actions"><button className="btn" disabled={activeMarker.frame>=total} onClick={()=>useMarker()}><Scissors size={14}/> Cut at marker</button>
          <select aria-label="Effect at marker" value={markerLook} onChange={e=>setMarkerLook(e.target.value as CutClip['effect'])}>{Object.entries(effects).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
          <button className="btn" disabled={activeMarker.frame>=total} onClick={()=>useMarker(markerLook)}>Start effect at marker</button></div></div></details>
        </div>}
      </section>
      {clip && <section className="cut-tools"><header><h2>Clip {index+1}</h2><span>{clip.label ?? clipName(clip.path)}</span></header>
        <ReplacePicture key={clip.id+clip.path+clip.start} clip={clip} paths={paths} replace={(path,sourceIn)=>void run('Replacing picture…',async()=>{
          const next=await trpc.replaceClipSource.mutate({clip,fps:seq.fps,path,sourceIn});
          change({...seq,clips:seq.clips.map(c=>c.id===clip.id?next:c)});setCursor(next.start);showTimeline(firstFrame(index));
        })}/>
        <div className="cut-trims">{(['start','end'] as const).map(edge=><label key={clip.id+edge+clip[edge]}>{edge==='start'?'In (seconds)':'Out (seconds)'}
          <input type="number" step="any" min="0" max={clip.duration} defaultValue={seconds(clip[edge])} onBlur={e=>{
            if(e.target.value!==String(seconds(clip[edge])) && !trim(edge,e.target.valueAsNumber))e.target.value=String(seconds(clip[edge]));
          }} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>)}
          <label>Anime effect<select aria-label="Anime effect" value={clip.effect} onChange={e=>patchClip({effect:e.target.value as CutClip['effect'],impactFrames:undefined})}>{Object.entries(effects).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label>
          <label className="cut-check"><input type="checkbox" checked={clip.twos} onChange={e=>patchClip({twos:e.target.checked})}/> Animate on twos</label>
          <label className="cut-check"><input type="checkbox" checked={clip.mute} onChange={e=>patchClip({mute:e.target.checked})}/> Mute audio</label>
          <label>Entrance transition<select value={clip.transition?.kind ?? ''} onChange={e=>{
            const kind=e.target.value as keyof typeof transitionNames;
            patchClip({transition:kind?{kind,seconds:clip.transition?.seconds ?? .5}:undefined});
          }}><option value="">Hard cut</option>{Object.entries(transitionNames).map(([key,name])=><option key={key} value={key} disabled={!index && key!=='fade'}>{name}</option>)}</select></label>
          {clip.transition && <><label>Transition (seconds)<input key={clip.id+clip.transition.seconds} type="number" min={1/seq.fps} max="10" step="any" defaultValue={clip.transition.seconds}
            onBlur={e=>{const n=e.target.valueAsNumber;if(n>0 && n<=10){if(n!==clip.transition!.seconds)patchClip({transition:{...clip.transition!,seconds:n}});}else e.target.value=String(clip.transition!.seconds);}}/></label>
            <button className="btn" onClick={()=>reviewRange(firstFrame(index)/seq.fps-.3,firstFrame(index)/seq.fps+Math.min(frames[index]/seq.fps,clip.transition!.seconds)+.3)}>Review transition</button></>}
        </div>
        <OutputControls key={clip.id} scope="Clip" values={clip} change={patchClip}/>
        <details><summary>Embedded sound</summary><div className="cut-actions"><label>Move audio to<select value={detachRole} onChange={e=>setDetachRole(e.target.value as typeof detachRole)}>
          <option value="dialogue">Voice acting</option><option value="music">Soundtrack</option><option value="sfx">Sound effects</option></select></label>
          <button className="btn" disabled={clip.mute && seq.audioCues.some(c=>c.detachedFrom===clip.id)} onClick={detachAudio}>Detach clip audio</button></div></details>
        {!output && <label className="cut-scrub">Clip playhead<input aria-label="Clip playhead" type="range" min={clip.start} max={clip.end} step={1/seq.fps} value={Math.min(clip.end,Math.max(clip.start,cursor))} onChange={e=>seek(Number(e.target.value))}/><span>{time(cursor)}</span></label>}
        <div className="cut-actions"><button className="btn" disabled={index===0} onClick={()=>reorder(index,index-1)}><ArrowLeft size={14}/> Earlier</button>
          <button className="btn" disabled={index===seq.clips.length-1} onClick={()=>reorder(index,index+1)}>Later <ArrowRight size={14}/></button>
          <button className="btn" disabled={!canSplit} onClick={()=>splitAt(clip,cursorFrame)}><Scissors size={14}/> Split at playhead</button>
          <button className="btn danger" onClick={()=>{const clips=seq.clips.filter(c=>c.id!==clip.id);log.info('clip.removed',{clip:clip.id,clips:clips.length});change({...seq,clips});setSelected(clips[Math.min(index,clips.length-1)]?.id ?? '');}}><Trash2 size={14}/> Remove clip</button>
        </div>
      </section>}
      <CutLayers layers={seq.layers} images={images} fps={seq.fps} total={total} frame={sequenceFrame} change={layers=>change({...seq,layers})} review={reviewRange}/>
      {seq.clips.length>0 && <CutPacingTracker
        seq={seq}
        cutId={cutId}
        sequenceSec={sequenceFrame/seq.fps}
        transcripts={transcripts}
        busy={locked}
        change={change}
        seekTimeline={sec=>seekSequence(Math.min(Math.max(0,total-1),Math.round(sec*seq.fps)))}
      />}
      {seq.clips.length>0 && <CutTranscript
        seq={seq}
        selectedClip={clip}
        cursor={cursor}
        sequenceSec={sequenceFrame/seq.fps}
        transcripts={transcripts}
        audit={dialogueAudit}
        busy={locked}
        transcribeClip={transcribeOne}
        transcribeAll={transcribeAllClips}
        seekClip={seek}
        seekTimeline={sec=>seekSequence(Math.min(Math.max(0,total-1),Math.round(sec*seq.fps)))}
        change={change}
        selectClip={id=>{const hit=seq.clips.find(c=>c.id===id);if(hit)selectClip(hit);}}
      />}
      <CutSound seq={seq} episodeId={cuts.find(c=>c.cutId===(cutId ?? null))?.episodeId} paths={audioPaths} frame={sequenceFrame} focusCue={focusCue} change={change} review={reviewRange} run={run} reload={reloadBin} report={setError}/>
      {live?<CutAudioScopes sequence={seq} path="episode mix" start={0} end={total/seq.fps} cursor={sequenceFrame/seq.fps} muted={false}
        seek={t=>seekSequence(Math.round(t*seq.fps))} mark={t=>addMarker(Math.round(t*seq.fps))}
        markers={markers.map(m=>({id:m.id,label:m.label,time:m.seconds}))}/>:(output || previewPath) && <CutAudioScopes key={output?.url ?? [previewPath,clip?.start,clip?.end].join('|')} path={output?decodeURIComponent(output.url.slice(1)):previewPath}
        start={output?0:clip?.start ?? 0} end={output?undefined:clip?.end} cursor={output?programTime:cursor} muted={!output && !!clip?.mute}
        markers={markers.filter(m=>output?output.linked && m.frame>=output.startFrame && m.frame<output.startFrame+output.frames:clip && m.frame>=firstFrame(index) && m.frame<firstFrame(index)+frames[index]).map(m=>({
          id:m.id,label:m.label,time:output?(m.frame-output.startFrame)/seq.fps:clip!.start+(m.frame-firstFrame(index))/seq.fps
        }))}
        mark={canMark?n=>addMarker(output?outputFrame(n):firstFrame(index)+Math.min(frames[index]-1,Math.max(0,Math.round((n-clip!.start)*seq.fps)))):undefined}
        seek={n=>{if(output && player.current){player.current.pause();player.current.currentTime=n;setProgramTime(n);}else seek(n);}}/>}
      {(output || previewPath) && <CutVideoScopes key={'vs:'+(output?.url ?? previewPath)} path={output?decodeURIComponent(output.url.slice(1)):previewPath}
        cursor={output?programTime:cursor}
        mark={canMark?n=>addMarker(output?outputFrame(n):firstFrame(index)+Math.min(frames[index]-1,Math.max(0,Math.round((n-clip!.start)*seq.fps)))):undefined}
        seek={n=>{if(output && player.current){player.current.pause();player.current.currentTime=n;setProgramTime(n);}else seek(n);}}/>}
    </fieldset>
  </Workspace>;
}
