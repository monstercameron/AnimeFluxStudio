import {useState} from 'react';
import {clipName,type CutClip} from '../core/sequence';

export function PicturePlaceholder({fps,add}:{fps:number;add:(frames:number,label:string)=>void}){
  const [label,setLabel]=useState(''),[seconds,setSeconds]=useState('5');
  const count=Math.round(Number(seconds)*fps);
  return <details><summary>Picture placeholder</summary><div className="cut-cue-fields">
    <label>Shot label<input maxLength={160} value={label} onChange={e=>setLabel(e.target.value)}/></label>
    <label>Hold (seconds)<input type="number" min={1/fps} step="any" value={seconds} onChange={e=>setSeconds(e.target.value)}/></label>
    <button className="btn" disabled={!label.trim() || !Number.isSafeInteger(count) || count<1}
      onClick={()=>add(count,label.trim())}>Add timed picture</button>
  </div></details>;
}
export function ReplacePicture({clip,paths,replace}:{clip:CutClip;paths:string[];replace:(path:string,sourceIn:number)=>void}){
  const [source,setSource]=useState(''),[start,setStart]=useState(String(clip.placeholder?0:clip.start));
  return <details><summary>Replace picture in this slot</summary><div className="cut-cue-fields">
    <label>Replacement take<select aria-label="Replacement picture take" value={source} onChange={e=>setSource(e.target.value)}>
      <option value="">Choose picture…</option>{paths.filter(p=>!p.startsWith('assets/edit-media/picture-holds/')).map(p=><option key={p} value={p}>{clipName(p)}</option>)}</select></label>
    <label>New source in (seconds)<input type="number" min="0" step="any" value={start} onChange={e=>setStart(e.target.value)}/></label>
    <button className="btn" disabled={!source || !start.trim() || !Number.isFinite(+start) || +start<0}
      onClick={()=>replace(source,+start)}>Replace picture, keep timing</button>
  </div></details>;
}
