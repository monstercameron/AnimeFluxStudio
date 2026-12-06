import type { Story } from '../../server/story';
import type { BibleEntry } from '../core/worldBible';
import { episodeConnections, episodePlotlines } from '../core/storyConnections';
import { EventLinks } from './StoryTimeline';

type Props = {
  story:Story; episode:Story['episodes'][number]; library:BibleEntry[]; disabled:boolean;
  update:(story:Story)=>void; openPlot:(id:string)=>void; openEvent:(id:string)=>void; openPerson:(id:string)=>void;
};
export function EpisodeLinks({story,episode,library,disabled,update,openPlot,openEvent,openPerson}:Props) {
  const people=library.filter(e=>e.templateId==='figure');
  const links=episodeConnections(episode,story.timeline,new Set(people.map(e=>e.id)));
  const allPlots=[...story.plotlines,...story.subplots];
  const plots=episodePlotlines(episode,story.timeline,new Set(allPlots.map(p=>p.id)));
  function change(patch:Partial<typeof episode>) {
    update({...story,episodes:story.episodes.map(e=>e.id===episode.id?{...e,...patch}:e)});
  }
  const viaPlots=allPlots.filter(p=>plots.has(p.id) && !episode.plotlineIds?.includes(p.id));
  const viaPeople=people.filter(p=>links.characters.has(p.id) && !episode.characterIds?.includes(p.id));
  const position=story.episodes.findIndex(e=>e.id===episode.id);
  function move(offset:number) {
    const episodes=[...story.episodes];
    const other=position+offset;
    if (other<0 || other>=episodes.length) return;
    [episodes[position],episodes[other]]=[episodes[other],episodes[position]];
    update({...story,episodes});
  }
  return <fieldset className="story-relations" disabled={disabled}><legend>Episode connections</legend>
    {story.episodes.length>1 && <div>Episode {position+1} of {story.episodes.length} <button className="btn" disabled={position===0} onClick={()=>move(-1)}>Move earlier</button>
      <button className="btn" disabled={position===story.episodes.length-1} onClick={()=>move(1)}>Move later</button></div>}
    {(['plotlines','subplots'] as const).map(group=>{
      const candidates = new Set(story[group].map(p=>p.id));
      const assigned = episode.plotlineIds ?? [];
      return <EventLinks key={group} title={group==='subplots'?'Subplots advanced':'Plotlines advanced'}
        ids={assigned.filter(id=>candidates.has(id))} options={story[group]} open={openPlot}
        change={ids=>change({plotlineIds:[...assigned.filter(id=>!candidates.has(id)),...ids]})}/>;
    })}
    {!!viaPlots.length && <div>Through linked events {viaPlots.map(p=><button className="bible-link" key={p.id} onClick={()=>openPlot(p.id)}>{p.title}</button>)}</div>}
    <EventLinks title="World events depicted" ids={links.events.map(e=>e.id)} options={story.timeline} open={openEvent}
      change={ids=>update({...story,timeline:story.timeline.map(e=>{
        const linked=e.plots.includes(episode.id);
        if (linked===ids.includes(e.id)) return e;
        return {...e,plots:linked?e.plots.filter(id=>id!==episode.id):[...e.plots,episode.id]};
      })})}/>
    <EventLinks title="Assigned characters" ids={episode.characterIds ?? []} options={people} open={openPerson} change={characterIds=>change({characterIds})}/>
    {!!viaPeople.length && <div>Appearing in linked events {viaPeople.map(p=><button className="bible-link" key={p.id} onClick={()=>openPerson(p.id)}>{p.title}</button>)}</div>}
  </fieldset>;
}
