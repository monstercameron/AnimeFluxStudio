import {useMemo,useState} from 'react';
import {Clapperboard} from 'lucide-react';
import {formatBinClipLabel,type BinClipLabel,type BinVideoLike} from '../core/binLabel';
import {scenesInOrder,useSceneBoard} from './sceneLive';

/** What the bin needs to know about a video: where it is, and which shot made it, as the gallery records. */
export type BinVideo = BinVideoLike;

/** One video entry in the Media bin, with its formatted human-readable label. */
export interface BinClipItem extends BinClipLabel {path:string}

/** The videos that came from one scene's shots, in story order of scenes. */
export interface SceneGroup {key:string;title:string;place:string;paths:string[];items:BinClipItem[]}
/** The finished render of one shot, as the cut would use it. */
export interface ShotRender {shotId:string;path:string}
export interface EpisodePlan {id:string;title:string;renders:ShotRender[];shots:number}

const when=(v:BinVideo)=>v.origin?.createdAt ?? v.modified;

/** Builds chronological 1-based take numbering per (shotId, what) so newer takes get higher numbers. */
function indexTakes(videos:BinVideo[]) {
  const buckets=new Map<string,BinVideo[]>();
  for(const v of videos){
    const key=`${v.origin?.shotId ?? ''}\0${v.origin?.what ?? ''}`;
    buckets.set(key,[...(buckets.get(key) ?? []),v]);
  }
  const index=new Map<string,{takeIndex:number;takeCount:number}>();
  for(const list of buckets.values()){
    const sorted=[...list].sort((a,b)=>when(a)-when(b) || a.path.localeCompare(b.path));
    sorted.forEach((v,i)=>index.set(v.path,{takeIndex:i+1,takeCount:sorted.length}));
  }
  return index;
}

/**
 * Sorts the bin by scene, and works out, per episode, the latest finished render of each shot in story order.
 * A render is an "Anime take" the studio recorded as completed against a shot; guides and stills are not renders.
 */
export function useSceneBin(videos:BinVideo[]) {
  const {board}=useSceneBoard();
  return useMemo(()=>{
    const groups:SceneGroup[]=[];
    const episodes:EpisodePlan[]=[];
    const grouped=new Set<string>();
    const byPath=new Map<string,BinClipItem>();
    const makeItem=(v:BinVideo,context?:Parameters<typeof formatBinClipLabel>[1]):BinClipItem=>{
      const item={path:v.path,...formatBinClipLabel(v,context)};
      byPath.set(v.path,item);
      return item;
    };
    if(!board){
      const restItems=videos.map(v=>makeItem(v));
      return {groups,episodes,rest:videos.map(v=>v.path),restItems,byPath,ready:false};
    }
    const byShot=new Map<string,BinVideo[]>();
    for(const v of videos){
      const id=v.origin?.shotId;
      if(id)byShot.set(id,[...(byShot.get(id) ?? []),v]);
    }
    const latest=(shotId:string)=>(byShot.get(shotId) ?? []).filter(v=>v.origin?.what==='Anime take' && v.origin.finished === true).sort((a,b)=>when(b)-when(a))[0];
    const plans=new Map<string,EpisodePlan>();
    for(const {scene,episodeTitle,episodeNumber,sceneNumber} of scenesInOrder(board)){
      const mine=scene.shots.flatMap(s=>byShot.get(s.id) ?? []).sort((a,b)=>when(b)-when(a));
      if(mine.length){
        const shotIds=new Set(mine.map(v=>v.origin?.shotId).filter(Boolean));
        const multiShotGroup=shotIds.size>1;
        const takes=indexTakes(mine);
        const items=mine.map(v=>makeItem(v,{...takes.get(v.path),multiShotGroup}));
        groups.push({key:scene.id,title:scene.title||'Untitled scene',place:episodeNumber && sceneNumber?`Episode ${episodeNumber}, scene ${sceneNumber}`:episodeTitle ?? '',paths:mine.map(v=>v.path),items});
        mine.forEach(v=>grouped.add(v.path));
      }
      const owner=board.episodes.find(e=>e.scenes.some(s=>s.id===scene.id));
      if(!owner)continue;
      const plan=plans.get(owner.id) ?? {id:owner.id,title:episodeTitle ?? owner.title,renders:[],shots:0};
      for(const shot of [...scene.shots].sort((a,b)=>a.position-b.position)){
        plan.shots++;
        const found=latest(shot.id);
        if(found)plan.renders.push({shotId:shot.id,path:found.path});
      }
      plans.set(owner.id,plan);
    }
    for(const plan of plans.values())if(plan.renders.length)episodes.push(plan);
    const restVideos=videos.filter(v=>!grouped.has(v.path));
    const restItems=restVideos.map(v=>makeItem(v));
    return {groups,episodes,rest:restVideos.map(v=>v.path),restItems,byPath,ready:true};
  },[board,videos]);
}

/** One action: put each shot's latest finished render at the end of the cut, in the order of the story. */
export function LayOutEpisode({episodes,inCut,disabled,onLayOut}:{
  episodes:EpisodePlan[];inCut:Set<string>;disabled:boolean;onLayOut:(episode:EpisodePlan,paths:string[])=>void;
}) {
  const [chosen,setChosen]=useState('');
  const episode=episodes.find(e=>e.id===chosen) ?? episodes[0];
  if(!episode)return null;
  const fresh=episode.renders.filter(r=>!inCut.has(r.path));
  const parts=[
    episode.renders.length<episode.shots?`${episode.renders.length} of ${episode.shots} shots have a finished render.`:`${episode.shots} ${episode.shots===1?'shot':'shots'}, in story order.`,
    fresh.length<episode.renders.length?`${episode.renders.length-fresh.length===episode.renders.length?'Already':episode.renders.length-fresh.length+' already'} in the cut.`:'',
  ].filter(Boolean);
  return <div className="cut-layout">
    {episodes.length>1 && <label><span className="sr-only">Episode to lay out</span>
      <select value={episode.id} onChange={e=>setChosen(e.target.value)}>{episodes.map(e=><option key={e.id} value={e.id}>{e.title}</option>)}</select></label>}
    <button className="btn" disabled={disabled || !fresh.length} onClick={()=>onLayOut(episode,fresh.map(r=>r.path))}><Clapperboard size={14}/> Lay out the episode</button>
    <small>{parts.join(' ')}</small>
  </div>;
}
