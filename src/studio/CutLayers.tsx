import {useEffect,useRef,useState} from 'react';
import {Eye,EyeOff,Play,Plus} from 'lucide-react';
import {anchors,clipName,layerContent,textAnimations,timecode,type CutLayer,type LayerContent,type TextAnimation} from '../core/sequence';
import {trpc} from '../core/sqliteClient';
import {captionDocument,importCaptions,type CaptionImportMode} from '../core/captions';

function setLayerHidden(layer:CutLayer,hidden:boolean):CutLayer {
  if(hidden)return {...layer,hidden:true};
  const copy={...layer};
  delete copy.hidden;
  return copy;
}

type Props={layers:CutLayer[];images:string[];fps:number;total:number;frame:number;
  change:(layers:CutLayer[])=>void;review:(start:number,end:number)=>void};
function CaptionFiles({layers,fps,total,change}:Pick<Props,'layers'|'fps'|'total'|'change'>){
  const picker=useRef<HTMLInputElement>(null),current=useRef({layers,fps,total});
  current.current={layers,fps,total};
  const [mode,setMode]=useState<CaptionImportMode>('append'),[offset,setOffset]=useState(0);
  const [status,setStatus]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function load(file:File){
    setStatus('');setError('');setBusy(true);
    try{
      if(file.size>2*1024*1024)throw Error('Choose a caption file under 2 MiB.');
      const content=await file.text(),now=current.current;
      if(now.layers!==layers || now.total!==total || now.fps!==fps)throw Error('The timeline changed while reading captions. Import the file again.');
      const result=importCaptions(layers,fps,total,content,mode,offset);
      if(result.added || result.removed)change(result.layers);
      setStatus(result.added+' imported · '+result.duplicates+' already present'+(result.removed?' · '+result.removed+' replaced':'')+
        (result.outsidePicture?' · '+result.outsidePicture+' extend beyond picture':'')+(result.skippedBeforeZero?' · '+result.skippedBeforeZero+' before start':''));
    }catch(e){setError(e instanceof Error?e.message:'Could not read captions.');}
    finally{setBusy(false);}
  }
  function download(vtt:boolean){
    const url=URL.createObjectURL(new Blob([captionDocument(layers,fps,total,vtt)],{type:vtt?'text/vtt;charset=utf-8':'application/x-subrip;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download=vtt?'captions.vtt':'captions.srt';link.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const hasCaptions=layers.some(l=>l.kind==='subtitle');
  return <details className="cut-caption-files"><summary>Caption files</summary><div className="cut-actions">
    <label>Import mode<select value={mode} onChange={e=>setMode(e.target.value as CaptionImportMode)}>
      <option value="append">Add new captions</option><option value="replace_unlinked">Replace standalone captions</option></select></label>
    <label>Offset (seconds)<input type="number" step="any" defaultValue={0} onChange={e=>setOffset(e.target.valueAsNumber)}/></label>
    <button className="btn" disabled={busy || !Number.isFinite(offset)} onClick={()=>picker.current?.click()}>Import SRT or VTT</button>
    <input ref={picker} type="file" hidden accept=".srt,.vtt" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void load(f);}}/>
    <button className="btn" disabled={!hasCaptions} onClick={()=>download(false)}>Download SRT</button>
    <button className="btn" disabled={!hasCaptions} onClick={()=>download(true)}>Download VTT</button>
  </div>{status && <p role="status">{status}</p>}{error && <p role="alert">{error}</p>}</details>;
}
export function CutLayers({layers,images,fps,total,frame,change,review}:Props) {
  const [editing,setEditing]=useState<string|null>(null);
  const [query,setQuery]=useState(''),[page,setPage]=useState(0);
  const search=query.trim().toLowerCase();
  const filtered=search?layers.filter(l=>(l.kind+' '+(l.kind==='image' || l.kind==='video'?clipName(l.path):l.text)).toLowerCase().includes(search)):layers;
  const size=12,first=Math.min(page,Math.max(0,Math.ceil(filtered.length/size)-1))*size;
  const selected=layers.find(l=>l.id===editing);
  const anyHidden=layers.some(l=>l.hidden);
  const anyVisible=layers.some(l=>!l.hidden);
  return <section className="cut-tools cut-layers"><header><h2>Titles, subtitles &amp; overlays</h2>
    <div className="cut-actions">
      {layers.length>0 && anyVisible && <button className="btn" type="button" onClick={()=>change(layers.map(l=>setLayerHidden(l,true)))}><EyeOff size={13}/> Hide all</button>}
      {layers.length>0 && anyHidden && <button className="btn" type="button" onClick={()=>change(layers.map(l=>setLayerHidden(l,false)))}><Eye size={13}/> Show all</button>}
      <button className="btn" disabled={!total} onClick={()=>setEditing('new')}><Plus size={14}/> Add layer</button>
    </div></header>
    <CaptionFiles layers={layers} fps={fps} total={total} change={change}/>
    {(layers.length>size || query) && <label>Find layer<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/></label>}
    {filtered.slice(first,first+size).map(l=>{
      const label=l.kind==='image' || l.kind==='video'?clipName(l.path):l.text;
      return <div className="cut-layer-row" key={l.id} style={l.hidden?{opacity:0.5}:undefined}>
        <button className="btn" type="button" aria-pressed={!!l.hidden} aria-label={(l.hidden?'Show ':'Hide ')+label} title={l.hidden?'Show layer':'Hide layer'}
          onClick={()=>change(layers.map(row=>row.id===l.id?setLayerHidden(row,!l.hidden):row))}>{l.hidden?<EyeOff size={13}/>:<Eye size={13}/>}</button>
        <small>{l.kind==='image'?'Image overlay':l.kind==='video'?'Video overlay':l.kind==='title'?'Title':'Subtitle'}</small>
        <strong>{label}</strong>
        {l.hidden && <small>Hidden</small>}
        <span>{timecode(l.start,fps)} – {timecode(l.end,fps)}</span>
        <button className="btn" disabled={Math.round(l.start*fps)>=total} onClick={()=>review(l.start,l.end)}><Play size={13}/> Review</button>
        <button className="btn" onClick={()=>setEditing(l.id)}>Edit</button>
        {editing===l.id && <button className="btn danger" onClick={()=>{change(layers.filter(row=>row.id!==l.id));setEditing(null);}}>Remove layer</button>}
      </div>;
    })}
    {!filtered.length && query && <p>No matching layers.</p>}
    {filtered.length>size && <div className="cut-actions"><button className="btn" disabled={!first} onClick={()=>setPage(first/size-1)}>Previous layers</button>
      <span>{first+1}–{Math.min(first+size,filtered.length)} of {filtered.length}</span>
      <button className="btn" disabled={first+size>=filtered.length} onClick={()=>setPage(first/size+1)}>Next layers</button></div>}
    {(editing==='new' || selected) && <LayerForm key={selected?JSON.stringify(selected):'new'} layer={selected} images={images} fps={fps} total={total} frame={frame}
      cancel={()=>setEditing(null)} save={content=>{
        const layer={...content,id:selected?.id ?? crypto.randomUUID()};
        change(selected?layers.map(l=>l.id===selected.id?layer:l):[...layers,layer]);setEditing(null);
      }}/>}
  </section>;
}

function LayerForm({layer,images,frame,fps,total,save,cancel}:{layer?:CutLayer;images:string[];frame:number;fps:number;total:number;
  save:(content:LayerContent)=>void;cancel:()=>void}) {
  const [kind,setKind]=useState<LayerContent['kind']>(layer?.kind ?? 'title');
  const startFrame=Math.min(Math.max(0,total-1),frame);
  const [start,setStart]=useState(String(layer?.start ?? startFrame/fps));
  const [end,setEnd]=useState(String(layer?.end ?? Math.min(total,startFrame+2*fps)/fps));
  const [text,setText]=useState(layer && (layer.kind==='title' || layer.kind==='subtitle')?layer.text:'');
  const [image,setImage]=useState(layer && (layer.kind==='image' || layer.kind==='video')?layer.path:images[0] ?? '');
  const isText=layer?.kind==='title' || layer?.kind==='subtitle';
  const [anchor,setAnchor]=useState<LayerContent['anchor']>(layer?.anchor);
  const [fontFamily,setFontFamily]=useState(isText?(layer.fontFamily ?? ''):'');
  const [color,setColor]=useState(isText?(layer.color ?? '#f5f2eb'):'#f5f2eb');
  const [letterSpacing,setLetterSpacing]=useState(isText && layer.letterSpacing!==undefined?String(layer.letterSpacing):'');
  const [boxOpacity,setBoxOpacity]=useState(isText && layer.boxOpacity!==undefined?String(layer.boxOpacity):'');
  const [animation,setAnimation]=useState<TextAnimation>(isText?(layer.animation ?? 'fade'):'fade');
  const [installedFonts,setInstalledFonts]=useState<string[]>([]);
  const [fontInstallBusy,setFontInstallBusy]=useState(false);
  const [linked,setLinked]=useState(!!(layer?.kind==='subtitle' && layer.cueId));
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    trpc.listInstalledFonts.query().then(rows=>{if(active)setInstalledFonts(rows.map(r=>r.family));}).catch(()=>{});
    return ()=>{active=false;};
  },[]);
  async function installNamedFont() {
    const clean=fontFamily.trim();
    if(!clean)return;
    setFontInstallBusy(true);setError('');
    try {
      const res=await trpc.installGoogleFont.mutate({family:clean});
      setFontFamily(res.installed.family);
      setInstalledFonts(prev=>prev.includes(res.installed.family)?prev:[...prev,res.installed.family].sort());
    }catch(e){setError(e instanceof Error?e.message:'Could not install Google Font.');}
    finally{setFontInstallBusy(false);}
  }
  function submit(e:React.FormEvent) {
    e.preventDefault();
    const base={start:Number(start),end:Number(end),anchor,fadeIn:layer?.fadeIn,fadeOut:layer?.fadeOut,...(layer?.hidden?{hidden:true}:{})};
    const sp=letterSpacing.trim()===''?undefined:Number(letterSpacing);
    const bo=boxOpacity.trim()===''?undefined:Number(boxOpacity);
    const value=kind==='image'?{...(layer?.kind==='image'?{scale:layer.scale,opacity:layer.opacity,blend:layer.blend}:{}),...base,kind,path:image}:
      kind==='video'?{...(layer?.kind==='video'?{scale:layer.scale,opacity:layer.opacity,blend:layer.blend,sourceStart:layer.sourceStart,loop:layer.loop}:{}),...base,kind,path:image}:
      {...(isText?{size:layer.size,bold:layer.bold,italic:layer.italic,outlineColor:layer.outlineColor,outlineWidth:layer.outlineWidth,shadowDepth:layer.shadowDepth,boxColor:layer.boxColor}:{}),
        ...base,kind,text,color,
        ...(fontFamily.trim()?{fontFamily:fontFamily.trim()}:{}),
        ...(sp!==undefined && Number.isFinite(sp)?{letterSpacing:sp}:{}),
        ...(bo!==undefined && Number.isFinite(bo)?{boxOpacity:bo}:{}),
        ...(animation && animation!=='fade'?{animation}:{}),
        ...(linked && kind==='subtitle' && layer?.kind==='subtitle'?{cueId:layer.cueId}:{})};
    const result=layerContent.safeParse(value);
    if(!result.success){setError(result.error.issues[0].message);return;}
    save(result.data);
  }
  return <form className="cut-layer-form" onSubmit={submit}>
    {layer?.kind==='subtitle' && layer.cueId && <label><input type="checkbox" checked={linked} onChange={e=>setLinked(e.target.checked)}/> Follow voice cue timing and words</label>}
    <label>Layer type<select disabled={linked} value={kind} onChange={e=>{setKind(e.target.value as typeof kind);setAnchor(undefined);}}>
      <option value="title">Title</option><option value="subtitle">Subtitle</option><option value="image">Image overlay</option><option value="video">Video overlay</option></select></label>
    {kind==='image'?<label>Gallery image<select required value={image} onChange={e=>setImage(e.target.value)}>
      {!images.length && <option value="">No images in Gallery</option>}
      {(image && !images.includes(image)?[image,...images]:images).map(p=><option key={p} value={p}>{p}</option>)}</select></label>:
      kind==='video'?<label>Video path<input required value={image} onChange={e=>setImage(e.target.value)} placeholder="assets/edit-media/..."/></label>:
      <>
        <label>On-screen text<textarea disabled={linked} required rows={2} maxLength={4000} value={text} onChange={e=>setText(e.target.value)}/></label>
        <label>Font family (Google Fonts)<input list="studio-installed-fonts" value={fontFamily} onChange={e=>setFontFamily(e.target.value)} placeholder="Shippori Mincho, Chakra Petch…"/>
          <datalist id="studio-installed-fonts">{installedFonts.map(f=><option key={f} value={f}/>)}</datalist></label>
        <button className="btn" type="button" disabled={fontInstallBusy || !fontFamily.trim()} onClick={()=>void installNamedFont()}>{fontInstallBusy?'Installing…':'Install from Google Fonts'}</button>
        <label>Color<input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label>
        <label>Motion<select value={animation} onChange={e=>setAnimation(e.target.value as TextAnimation)}>
          {textAnimations.map(a=><option key={a} value={a}>{a.replace('_',' ')}</option>)}</select></label>
        <label>Tracking (px)<input type="number" step="0.5" min="-10" max="60" value={letterSpacing} onChange={e=>setLetterSpacing(e.target.value)} placeholder="0"/></label>
        <label>Box opacity (0–1)<input type="number" step="0.05" min="0" max="1" value={boxOpacity} onChange={e=>setBoxOpacity(e.target.value)} placeholder="0"/></label>
      </>}
    <label>Start (seconds)<input disabled={linked} required type="number" step="any" min="0" value={start} onChange={e=>setStart(e.target.value)}/></label>
    <label>End (seconds)<input disabled={linked} required type="number" step="any" min="0" value={end} onChange={e=>setEnd(e.target.value)}/></label>
    <label>Position<select value={anchor ?? ''} onChange={e=>setAnchor(e.target.value as typeof anchor || undefined)}>
      <option value="">Default</option>{anchors.map(a=><option key={a}>{a}</option>)}</select></label>
    <button className="btn primary" type="submit">Apply layer</button><button className="btn" type="button" onClick={cancel}>Cancel</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
