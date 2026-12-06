import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, GitBranch, GitMerge, Plus, Search, X } from 'lucide-react';
import type { Story } from '../../server/story';
import { episodePlotlines } from '../core/storyConnections';

export type OutlineGroup = 'plotlines' | 'subplots' | 'episodes';
type Selection = {group:OutlineGroup; id:string} | null;
export const outlineNames = {plotlines:'Plotline', subplots:'Subplot', episodes:'Episode'};

type Row = {
  id:string; title:string; text:string; selection:Selection; children:Row[];
  section?:OutlineGroup; episode?:number;
};

function outlineRows(story:Story):Row[] {
  function record(group:OutlineGroup, item:{id:string;title:string;outline:string}, episode?:number):Row {
    return {id:item.id,title:item.title.trim() || 'Untitled '+outlineNames[group].toLowerCase(),text:item.outline,
      selection:{group,id:item.id},children:[],episode};
  }
  const plots=new Set([...story.plotlines,...story.subplots].map(p=>p.id));
  const episodes=story.episodes.map((ep,i)=>record('episodes',ep,i+1));
  const byPlot=new Map<string,Row[]>();
  const unassigned:Row[]=[];
  story.episodes.forEach((ep,i)=>{
    const parents=[...episodePlotlines(ep,story.timeline,plots)].filter(id=>plots.has(id));
    if (!parents.length) unassigned.push(episodes[i]);
    for (const id of parents) {
      if (!byPlot.has(id)) byPlot.set(id,[]);
      byPlot.get(id)!.push(episodes[i]);
    }
  });
  const rows:Row[]=[{id:'main',title:'Main plot',text:story.title+' '+story.synopsis,selection:null,children:[]}];
  for (const section of ['plotlines','subplots'] as const) {
    rows.push({id:section,title:section==='plotlines'?'Plots':'Subplots',text:outlineNames[section],section,selection:null,
      children:story[section].map(p=>({...record(section,p),children:byPlot.get(p.id) ?? []}))});
  }
  if (unassigned.length) rows.push({id:'episodes',section:'episodes',title:'Unassigned episodes',text:'',selection:null,children:unassigned});
  return rows;
}

function filterRows(rows:Row[], query:string):Row[] {
  if (!query) return rows;
  return rows.flatMap(row=>{
    const matches=(row.title+' '+row.text+(row.episode?' Ep. '+row.episode:'')).toLowerCase().includes(query);
    if (matches) return [row];
    const children=filterRows(row.children,query);
    return children.length ? [{...row,children}] : [];
  });
}

export function StoryOutlineTree({story,selection,select,add,disabled}:{
  story:Story; selection:Selection; select:(target:Selection)=>void; add:(group:OutlineGroup,parent?:string)=>void; disabled:boolean;
}) {
  const [search,setSearch]=useState('');
  const [expanded,setExpanded]=useState<Record<string,boolean>>({plotlines:true});
  const [searchExpanded,setSearchExpanded]=useState<Record<string,boolean>>({});
  const nav=useRef<HTMLElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const rows=useMemo(()=>outlineRows(story),[story]);
  const query=search.trim().toLowerCase();
  const visible=filterRows(rows,query);
  function changeSearch(value:string) {setSearch(value);setSearchExpanded({});}

  // Links in the editor and graph can select a record inside a closed section.
  useEffect(()=>{
    if (!selection || nav.current?.querySelector('[aria-current="page"]')) return;
    for (const section of rows) {
      const parent=section.children.find(p=>p.id===selection.id || p.children.some(ep=>ep.id===selection.id));
      if (parent) {
        setExpanded(old=>({...old,[section.id]:true,[section.id+'/'+parent.id]:true}));
        break;
      }
    }
    changeSearch('');
  },[selection,rows]);

  function render(row:Row,path:string) {
    const hasBranch=!!row.section || row.children.length>0;
    const open=query?(searchExpanded[path] ?? true):!!expanded[path];
    const current=!row.section && (row.selection?row.selection.id===selection?.id:!selection);
    const Chevron=open?ChevronDown:ChevronRight;
    const toggle=()=>{
      const update=query?setSearchExpanded:setExpanded;
      update(old=>({...old,[path]:!open}));
    };
    const Icon=row.selection?.group==='subplots'?GitMerge:row.selection?GitBranch:BookOpen;
    return <li key={path}>
      <div className={'outline-row'+(row.section?' outline-section':'')}>
        {row.section ? <>
          <button type="button" className="outline-heading" aria-expanded={open} onClick={toggle}>
            <Chevron size={15}/><span>{row.title}</span><small>{row.children.length}</small>
          </button>
          {row.section!=='episodes' && <button type="button" className="outline-tool" aria-label={'Add '+outlineNames[row.section].toLowerCase()}
            title={'Add '+outlineNames[row.section].toLowerCase()} disabled={disabled} onClick={()=>{
              const group=row.section!;
              changeSearch('');setExpanded(old=>({...old,[group]:true}));add(group);
            }}><Plus size={15}/></button>}
        </> : <>
          {hasBranch ? <button type="button" className="outline-toggle" aria-expanded={open}
            aria-label={(open?'Collapse ':'Expand ')+row.title} onClick={toggle}><Chevron size={14}/></button> : <span className="outline-spacer"/>}
          <button type="button" className="story-item" aria-current={current?'page':undefined} onClick={()=>select(row.selection)}>
            {row.episode?<small>Ep. {row.episode}</small>:<Icon size={15}/>}<span>{row.title}</span>
          </button>
          {row.selection && row.selection.group!=='episodes' && <button type="button" className="outline-tool" disabled={disabled}
            aria-label={'Add episode to '+row.title} title={'Add episode to '+row.title}
            onClick={()=>{changeSearch('');setExpanded(old=>({...old,[row.selection!.group]:true,[path]:true}));add('episodes',row.id);}}>
            <Plus size={14}/></button>}
        </>}
      </div>
      {hasBranch && open && (row.children.length
        ? <ul>{row.children.map(child=>render(child,path+'/'+child.id))}</ul>
        : <p className="outline-empty">No {row.title.toLowerCase()} yet.</p>)}
    </li>;
  }
  return <nav className="story-index outline-tree" aria-label="Story outline">
    <div className="outline-search"><Search size={15}/>
      <input ref={input} aria-label="Search story outline" placeholder="Search outline…" value={search}
        onChange={e=>changeSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')changeSearch('');}}/>
      {search && <button type="button" className="outline-tool" aria-label="Clear outline search" onClick={()=>{changeSearch('');input.current?.focus();}}><X size={14}/></button>}
    </div>
    {visible.length?<ul>{visible.map(row=>render(row,row.id))}</ul>:<p role="status" className="outline-empty">No outline entries match “{search}”.</p>}
    <button type="button" className="btn outline-add" disabled={disabled} onClick={()=>{changeSearch('');setExpanded(old=>({...old,episodes:true}));add('episodes');}}>
      <Plus size={14}/> Add episode
    </button>
  </nav>;
}
