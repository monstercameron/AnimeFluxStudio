import {useMemo,useState} from 'react';
import {timecode,type Sequence} from '../core/sequence';
import {itemKinds,matchingItems,timelineIndex,type ItemKind,type TimelineEntry} from '../core/timelineIndex';

const labels={all:'All items',clip:'Picture',audio:'Sound',marker:'Markers',layer:'Titles and overlays'};
export function TimelineSearch({seq,total,choose}:{seq:Sequence;total:number;choose:(row:TimelineEntry)=>void}){
  const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[kind,setKind]=useState<ItemKind>('all'),[page,setPage]=useState(0);
  const index=useMemo(()=>open?timelineIndex(seq):[],[seq,open]);
  const matches=useMemo(()=>query.trim()?matchingItems(index,{query,kind}):[],[index,query,kind]);
  const size=8,first=Math.min(page,Math.max(0,Math.ceil(matches.length/size)-1))*size;
  return <details className="cut-timeline-search" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Find on timeline</summary>
    <div className="cut-actions"><label>Search timeline<input type="search" value={query} placeholder="Words, cue, marker or file" onChange={e=>{setQuery(e.target.value);setPage(0);}}/></label>
      <label>Item type<select value={kind} onChange={e=>{setKind(e.target.value as ItemKind);setPage(0);}}>
        {itemKinds.map(k=><option value={k} key={k}>{labels[k]}</option>)}</select></label></div>
    {query.trim() && <><p role="status">{matches.length} {matches.length===1?'match':'matches'}</p>
      <div className="cut-search-hits">{matches.slice(first,first+size).map(row=><button className="btn" key={row.kind+row.item.id} disabled={row.startFrame>=total}
        onClick={()=>choose(row)}><time>{timecode(row.startFrame/seq.fps,seq.fps)}</time><small>{row.kind==='audio'?row.item.role:row.kind}</small>
        <span>{row.label}</span></button>)}</div>
      {matches.length>size && <div className="cut-actions"><button className="btn" disabled={!first} onClick={()=>setPage(first/size-1)}>Previous matches</button>
        <button className="btn" disabled={first+size>=matches.length} onClick={()=>setPage(first/size+1)}>Next matches</button></div>}</>}
  </details>;
}
