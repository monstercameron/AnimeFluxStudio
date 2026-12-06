import { useEffect, useState } from 'react';
import { BookOpen, CalendarDays, Clapperboard, GitBranch, UserRound, Box, ArrowRight, ArrowLeft, ArrowLeftRight, Fingerprint, Drama, Library, Clock3, ContactRound } from 'lucide-react';
import type { Story } from '../../server/story';
import type { BibleEntry } from '../core/worldBible';
import { storyGraph, labels, type GraphNode, type Kind } from '../core/storyGraph';
export type { GraphNode } from '../core/storyGraph';
import { GitMerge } from 'lucide-react';
import { currentRoute, href as pageHref, navigate, onRouteChange } from './router';
const icons = {series:BookOpen,timeline:CalendarDays,plotlines:GitBranch,subplots:GitMerge,episodes:Clapperboard,event:Clock3,figure:UserRound,relic:Box,cast:ContactRound,device:Drama,lore:Library,mystery:Fingerprint};
const graphUrl=(key:string)=>'story/graph?node='+encodeURIComponent(key);
const readFocus=()=>currentRoute().query.get('node') || 'series/main';
export function StoryGraph({story,library,roster,open}:{story:Story;library:BibleEntry[];roster:{id:string;name:string}[];open:(node:GraphNode)=>void}) {
  const [focus,setFocus]=useState(readFocus);
  useEffect(()=>onRouteChange(()=>setFocus(readFocus())),[]);
  const {nodes,edges}=storyGraph(story,library,roster);
  const migrated=focus.replace(/^plotlines\//,'subplots/');
  const key=nodes.has(focus)?focus:nodes.has(migrated)?migrated:'series/main';
  const node=nodes.get(key)!;
  const groups=new Map<string,{id:string;direction:'in'|'out'|'both'}[]>();
  for (const e of edges) {
    if (e.from!==key && e.to!==key) continue;
    const label=e.from===key?e.forward:e.reverse;
    const target=e.from===key?e.to:e.from;
    const list=groups.get(label) ?? [];
    list.push({id:target,direction:e.forward===e.reverse?'both':e.from===key?'out':'in'});
    groups.set(label,list);
  }
  const Icon=icons[node.kind];
  return <section className="story-graph"><div className="bible-bar"><h2>Story graph</h2><label>Explore a record <select value={key} onChange={e=>{navigate(graphUrl(e.target.value));}}>
    {(Object.keys(labels) as Kind[]).map(kind=><optgroup key={kind} label={labels[kind]}>{[...nodes].filter(([,n])=>n.kind===kind).map(([id,n])=><option key={id} value={id}>{n.title}</option>)}</optgroup>)}
  </select></label></div>
    <div className="graph-layout"><div className="graph-focus"><small><Icon size={18} aria-hidden="true"/> {labels[node.kind]}</small><h3>{node.title}</h3>
      <button className="bible-link" onClick={()=>open(node)}>Open {labels[node.kind].toLowerCase()}</button></div>
      <div className="graph-edges">{[...groups].map(([label,ids])=><section key={label}><h4>{label}</h4>
        {ids.map(({id,direction})=>{const target=nodes.get(id)!;const Glyph=icons[target.kind];
          const Direction=direction==='out'?ArrowRight:direction==='in'?ArrowLeft:ArrowLeftRight;
          return <a key={id} href={pageHref(graphUrl(id))} className="story-item graph-node-link">
            <Direction className="graph-direction" size={15} aria-hidden="true"/><Glyph size={17} aria-hidden="true"/>
            <span>{target.title}</span><small>{labels[target.kind]}</small></a>;})}</section>)}
        {!groups.size && <p>No connections yet. Open this record to add its story links.</p>}</div></div>
  </section>;
}
