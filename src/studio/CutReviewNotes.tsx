import {useMemo,useState} from 'react';
import {reviewAreaNames,reviewAreas,timecode,type Sequence} from '../core/sequence';
import {makeReviewNote,reviseReviewNote,reviewNotes} from '../core/reviewNotes';

type Area=typeof reviewAreas[number];
type Props={seq:Sequence;frame:number;total:number;canMark:boolean;range?:{start:number;end:number};
  change:(s:Sequence)=>void;review:(start:number,end:number)=>void;};
export function CutReviewNotes({seq,frame,total,canMark,range,change,review}:Props){
  const [text,setText]=useState(''),[area,setArea]=useState<Area>('dialogue'),[span,setSpan]=useState(false);
  const [status,setStatus]=useState<'open'|'resolved'|'all'>('open'),[filter,setFilter]=useState<Area|'all'>('all'),[page,setPage]=useState(0);
  const [resolution,setResolution]=useState<Record<string,string>>({});
  const notes=useMemo(()=>reviewNotes(seq),[seq.markers,seq.fps]);
  const visible=notes.filter(n=>(status==='all' || n.status===status) && (filter==='all' || n.area===filter));
  const first=Math.min(page,Math.max(0,Math.ceil(visible.length/8)-1))*8;
  const rangeActive=span && !!range;
  function add(){
    const marker=makeReviewNote(seq,rangeActive?range.start:frame,rangeActive?range.end:undefined,area,text);
    change({...seq,markers:[...seq.markers,marker]});setText('');setFilter('all');setStatus('open');setPage(0);
  }
  function toggle(id:string,resolved:boolean){
    change({...seq,markers:seq.markers.map(m=>m.id===id?
      reviseReviewNote(m,{status:resolved?'open':'resolved',resolution:resolved?undefined:resolution[id]?.trim()}):m)});
    setResolution(current=>({...current,[id]:''}));
  }
  return <details className="cut-range"><summary>Review notes · {notes.filter(n=>n.status==='open').length} open</summary>
    <div className="cut-actions"><label>Department<select aria-label="Review department" value={area} onChange={e=>setArea(e.target.value as Area)}>
      {reviewAreas.map(a=><option value={a} key={a}>{reviewAreaNames[a]}</option>)}</select></label>
      <label><input type="checkbox" disabled={!range} checked={rangeActive} onChange={e=>setSpan(e.target.checked)}/> Use in and out points</label>
      <span>{timecode((rangeActive?range.start:frame)/seq.fps,seq.fps)}{rangeActive?' – '+timecode((range.end-1)/seq.fps,seq.fps):''}</span></div>
    <label>Review note<textarea rows={2} maxLength={2000} value={text} onChange={e=>setText(e.target.value)}/></label>
    <button className="btn" disabled={!text.trim() || !canMark} onClick={add}>Add review note</button>
    {!!notes.length && <><div className="cut-actions"><label>Status<select aria-label="Review note status" value={status} onChange={e=>{setStatus(e.target.value as typeof status);setPage(0);}}>
      <option value="open">Open</option><option value="resolved">Resolved</option><option value="all">All notes</option></select></label>
      <label>Filter department<select aria-label="Filter review department" value={filter} onChange={e=>{setFilter(e.target.value as typeof filter);setPage(0);}}>
        <option value="all">All departments</option>{reviewAreas.map(a=><option key={a} value={a}>{reviewAreaNames[a]}</option>)}</select></label></div>
      {visible.slice(first,first+8).map(n=><div className="cut-review-note" key={n.id}><div className="cut-actions">
        <button className="btn" disabled={n.startFrame>=total} onClick={()=>review(n.duration?n.startFrame/seq.fps:n.startFrame/seq.fps-.5,
          n.duration?n.endFrame/seq.fps:n.startFrame/seq.fps+.75)}>{timecode(n.startFrame/seq.fps,seq.fps)}{n.duration?' – '+timecode((n.endFrame-1)/seq.fps,seq.fps):''}</button>
        <small>{reviewAreaNames[n.area]} · {n.status}</small></div><p>{n.text}</p>
        {n.resolution && <p><b>Resolution</b> {n.resolution}</p>}
        <div className="cut-actions">{n.status==='open' && <label>Resolution<input maxLength={1000} value={resolution[n.id] ?? ''}
          onChange={e=>setResolution({...resolution,[n.id]:e.target.value})}/></label>}
          <button className="btn" onClick={()=>toggle(n.id,n.status==='resolved')}>{n.status==='resolved'?'Reopen note':'Resolve note'}</button></div></div>)}
      {!visible.length && <p>No matching review notes.</p>}
      {visible.length>8 && <div className="cut-actions"><button className="btn" disabled={!first} onClick={()=>setPage(first/8-1)}>Previous notes</button>
        <span>{first+1}–{Math.min(visible.length,first+8)} of {visible.length}</span><button className="btn" disabled={first+8>=visible.length} onClick={()=>setPage(first/8+1)}>Next notes</button></div>}
    </>}
  </details>;
}
