import {clipFrames,clipName,layerFrames,markerFrame,markerEndFrame,reviewAreaNames,type Sequence} from './sequence';
import {busNames} from './sequenceAudio';

export const itemKinds=['all','clip','audio','marker','layer'] as const;
export type ItemKind=typeof itemKinds[number];
function indexEntry<K extends Exclude<ItemKind,'all'>,T extends {id:string}>(kind:K,item:T,startFrame:number,endFrame:number,label:string,terms:(string|undefined)[]){
  return {kind,item,startFrame,endFrame,label,search:[kind,label,...terms].filter(Boolean).join(' ').toLowerCase()};
}
export function timelineIndex(seq:Sequence){
  let endFrame=0;
  const clips=seq.clips.map(c=>{
    const start=endFrame;endFrame+=clipFrames(c,seq.fps);
    return indexEntry('clip',c,start,endFrame,c.label ?? clipName(c.path),[c.path,c.effect,c.sceneId,c.shotId,c.transition?.kind,c.placeholder?'placeholder':undefined]);
  });
  const cues=seq.audioCues.map(c=>indexEntry('audio',c,Math.floor(c.at*seq.fps),Math.ceil((c.at+c.length)*seq.fps),c.label,
    [c.role,busNames[c.role],c.text,c.characterId,c.scriptLineId,c.shotTrackId,c.path]));
  const markers=seq.markers.map(m=>indexEntry('marker',m,markerFrame(m,seq.fps),markerEndFrame(m,seq.fps),m.label,
    m.note?[m.note.area,reviewAreaNames[m.note.area],m.note.status,m.note.text,m.note.resolution]:[]));
  const layers=seq.layers.map(l=>{const {start,end}=layerFrames(l,seq.fps);
    return indexEntry('layer',l,start,end,l.kind==='image' || l.kind==='video'?clipName(l.path):l.text,[l.kind,l.kind==='image' || l.kind==='video'?l.path:undefined]);});
  return [...clips,...cues,...markers,...layers].sort((a,b)=>a.startFrame-b.startFrame);
}
export type TimelineEntry=ReturnType<typeof timelineIndex>[number];
export function matchingItems(index:TimelineEntry[],{query='',kind='all',startFrame=0,endFrame=Infinity}:{
  query?:string;kind?:ItemKind;startFrame?:number;endFrame?:number}){
  const needle=query.toLowerCase().trim(),terms=needle.split(/\s+/).filter(Boolean);
  const matches=index.filter(row=>(kind==='all' || kind===row.kind) && row.startFrame<endFrame && row.endFrame>startFrame &&
    ((needle.length>=8 && row.item.id.toLowerCase().startsWith(needle)) || terms.every(t=>row.search.includes(t))));
  if(!needle)return matches;
  // Imported media paths contain UUIDs. A number inside a path must not outrank a named cue.
  function rank(row:TimelineEntry){
    const label=row.label.toLowerCase();
    if(needle.length>=8 && row.item.id.toLowerCase().startsWith(needle))return 0;
    if(label===needle)return 1;
    if(label.includes(needle))return 2;
    return terms.every(t=>label.includes(t))?3:4;
  }
  const ranked=matches.map(row=>({row,rank:rank(row)}));
  return ranked.sort((a,b)=>a.rank-b.rank || a.row.startFrame-b.row.startFrame).map(hit=>hit.row);
}
