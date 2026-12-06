import type { Story } from '../../server/story';
import { linkedEventIds, type BibleEntry } from './worldBible';
import { episodeConnections, episodePlotlines } from './storyConnections';

export type Kind = 'series'|'timeline'|'plotlines'|'subplots'|'episodes'|'event'|'figure'|'relic'|'cast'|'device'|'lore'|'mystery';
export const labels = {series:'Main plot', timeline:'World timeline', plotlines:'Plotline', subplots:'Subplot', episodes:'Episode',event:'Event', figure:'Character',relic:'Item',cast:'Cast profile',device:'Plot device',lore:'Lore entry',mystery:'Mystery'};
export type GraphNode = {kind:Kind; id:string; title:string};
type Edge = {from:string; to:string; forward:string; reverse:string};
export function loreKind(entry:BibleEntry):Kind {
  if (entry.templateId==='plot_device') return 'device';
  if (entry.templateId==='mystery' || entry.templateId==='figure' || entry.templateId==='relic') return entry.templateId;
  return 'lore';
}
export function storyGraph(s:Story, library:BibleEntry[], roster:{id:string;name:string}[]=[]) {
  const nodes = new Map<string,GraphNode>();
  const edges: Edge[] = [];
  function add(kind:Kind,id:string,title:string) { nodes.set(kind+'/'+id,{kind,id,title:title || 'Untitled '+labels[kind].toLowerCase()}); }
  function edge(from:string,to:string,forward:string,reverse:string) {
    if (nodes.has(from) && nodes.has(to)) edges.push({from,to,forward,reverse});
  }
  add('series','main',s.title || 'Main plot'); add('timeline','world','World timeline');
  for (const p of s.plotlines) add('plotlines',p.id,p.title);
  for (const p of s.subplots) {
    add('subplots',p.id,p.title);
    for (const parent of p.parentPlotIds)
      edge(parent==='main'?'series/main':'plotlines/'+parent,'subplots/'+p.id,'Attached subplots','Attached to plots');
  }
  for (const e of s.episodes) add('episodes',e.id,e.title);
  for (const e of s.timeline) add('event',e.id,e.title);
  const subjects = library.filter(e => e.templateId==='figure' || e.templateId==='relic');
  const people = new Set(subjects.filter(x=>x.templateId==='figure').map(x=>x.id));
  const subjectKey = (id:string) => (people.has(id)?'figure/':'relic/')+id;
  const byId = new Map(library.map(entry=>[entry.id,entry]));
  const referenced = new Set(library.flatMap(entry=>entry.relatedIds));
  for (const entry of library) {
    const kind=loreKind(entry);
    if (kind!=='lore' || entry.relatedIds.length || referenced.has(entry.id) || Object.values(entry.fields).some(Boolean))
      add(kind,entry.id,entry.title);
  }
  for (const entry of library) {
    const kind=loreKind(entry);
    const key=kind+'/'+entry.id;
    if (kind==='device' || kind==='mystery') edge('series/main',key,kind==='mystery'?'Mysteries':'Plot devices','Series');
    for (const id of entry.relatedIds) {
      const target=byId.get(id);
      if (!target) continue;
      const to=loreKind(target)+'/'+id;
      if (kind==='device') edge(key,to,'Draws on','Used by plot devices');
      else if (kind==='mystery') edge(key,to,'Evidence and lore','Referenced by mysteries');
      else if (loreKind(target)!=='device' && loreKind(target)!=='mystery' && target.relatedIds.includes(entry.id)) {
        if (entry.id<id) edge(key,to,'Cross-references','Cross-references');
      } else edge(key,to,'References','Referenced by');
    }
    if (kind==='mystery') {
      const {clueBeat, laterClues, revealBeat} = entry.fields;
      if (clueBeat) edge(key,'event/'+clueBeat,'First clue appears in','Plants the first clue for');
      const later = linkedEventIds(laterClues);
      for (const id of later) edge(key,'event/'+id,'Later clues','Develops the mystery');
      if (revealBeat) {
        const reveal = 'event/'+revealBeat;
        edge(key,reveal,'Revealed in','Resolves the mystery');
        for (const id of [clueBeat,...later].filter(Boolean)) {
          const clue = 'event/'+id;
          if (!edges.some(e=>e.from===clue && e.to===reveal && e.forward==='Pays off in'))
            edge(clue,reveal,'Pays off in','Pays off clues');
        }
      }
    }
    if (entry.templateId==='event' && entry.fields.worldEventId)
      edge(key,'event/'+entry.fields.worldEventId,'Recorded on timeline','Historical account');
  }
  for (const r of roster) add('cast',r.id,r.name);
  for (const x of subjects) if (x.fields.castId)
    edge(subjectKey(x.id),'cast/'+x.fields.castId,'Production cast profile','Character backstory');
  const subplotIds = new Set(s.subplots.map(p=>p.id));
  const plotIds = new Set([...s.plotlines.map(p=>p.id),...subplotIds]);
  const plotKey = (id:string)=>(subplotIds.has(id)?'subplots/':'plotlines/')+id;
  edge('series/main','timeline/world','Uses chronology','Chronology for');
  for (const p of s.plotlines) edge('series/main','plotlines/'+p.id,'Plotlines','Part of');
  for (const ep of s.episodes) {
    const key='episodes/'+ep.id;
    edge('series/main',key,'Episode order','Episode of');
    for (const id of episodePlotlines(ep,s.timeline,plotIds)) {
      const direct=ep.plotlineIds?.includes(id);
      const advances = subplotIds.has(id)?'Advances subplots':'Advances plotlines';
      edge(plotKey(id),key,direct?'Advances in episodes':'Advances in episodes via events',direct?advances:advances+' via events');
    }
    for (const id of episodeConnections(ep,s.timeline,people).characters) {
      const direct=ep.characterIds?.includes(id);
      edge(key,subjectKey(id),direct?'Assigned characters':'Characters appearing in events',direct?'Assigned episodes':'Episodes featuring an appearance');
    }
  }
  const chronological = [...s.timeline].sort((a,b)=>(a.start ?? Infinity)-(b.start ?? Infinity));
  for (const e of chronological) {
    const key='event/'+e.id;
    edge('timeline/world',key,e.major?'Major beats':'Other events','On timeline');
    for (const id of e.plots) {
      if (plotIds.has(id)) edge(plotKey(id),key,'Advances through events',subplotIds.has(id)?'Advances subplots':'Advances plotlines');
      else edge('episodes/'+id,key,'Depicts events','Depicted in episodes');
    }
    for (const id of e.subjects) edge(key,subjectKey(id),'Present at the event','Present at events');
    for (const id of e.backstories ?? []) edge(subjectKey(id),key,'Backstory references','Referenced by backstories');
    for (const id of e.after) edge('event/'+id,key,'Must precede','Must follow');
  }
  for (const x of subjects) if (x.fields.availableFrom)
    edge(subjectKey(x.id),'event/'+x.fields.availableFrom,'Exists from','Establishes the origin of');
  return {nodes,edges};
}

