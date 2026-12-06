import { useEffect, useRef, useState } from 'react';
import { Save, Trash2 } from 'lucide-react';
import { StoryOutlineTree, outlineNames, type OutlineGroup } from './StoryOutlineTree';
import { Workspace } from './Workspace';
import { WorldBible } from './WorldBible';
import { StoryTimeline } from './StoryTimeline';
import { EventLinks } from './StoryTimeline';
import { EpisodeLinks } from './EpisodeLinks';
import { StoryScenes } from './StoryScenes';
import { StoryGraph, type GraphNode } from './StoryGraph';
import { episodeConnections, episodePlotlines } from '../core/storyConnections';
import type { TimelineEvent } from '../core/storyTimeline';
import type { BibleEntry } from '../core/worldBible';
import { TRPCClientError } from '@trpc/client';
import type { Story } from '../../server/story';
import { trpc } from '../core/sqliteClient';
import { createClientLogger } from '../core/clientLog';
import { currentRoute, href as pageHref, navigate, onRouteChange } from './router';
import './story.css';

const log = createClientLogger('story');

export function StoryPage({ active }: { active: boolean }) {
  const [section, setSection] = useState(() => currentRoute().section.toLowerCase());
  const backstories = section === 'story/backstories';
  const devices = section === 'story/plot-devices';
  const inBible = section === 'story/world-bible' || backstories || devices;
  const [entryTarget, setEntryTarget] = useState<{id:string; device:boolean} | null>(null);
  const inTimeline = section === 'story/timeline';
  const inGraph = section === 'story/graph';
  const [focusEvent,setFocusEvent] = useState('');
  const [library, setLibrary] = useState<BibleEntry[]>([]);
  const [subjectFilter, setSubjectFilter] = useState('');
  const [plotFilter, setPlotFilter] = useState('');
  const [roster,setRoster]=useState<{id:string;name:string}[]>([]);
  const [openSubject, setOpenSubject] = useState<{ id: string } | null>(null);
  useEffect(()=>{
    if (!active) return;
    let cancelled=false;
    trpc.listRosterCharacters.query().then(rows=>{if(!cancelled)setRoster(rows);}).catch(err=>log.error('roster.load.failed',err));
    return ()=>{cancelled=true;};
  },[active]);
  useEffect(() => {
    const readAddress = () => {
      const route = currentRoute();
      const page = route.section.toLowerCase();
      setSection(page);
      const id=route.query.get('person');
      if (page==='story/backstories' && id) setOpenSubject({id});
      const entryId=route.query.get('entry');
      if (entryId && (page==='story/plot-devices' || page==='story/world-bible'))
        setEntryTarget({id:entryId,device:page==='story/plot-devices'});
    };
    readAddress();
    return onRouteChange(readAddress);
  }, []);
  const [draft, setDraft] = useState<Story | null>(null);
  const [saved, setSaved] = useState<Story | null>(null);
  const [selection, select] = useState<{ group: OutlineGroup; id: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const fetching = useRef(false);
  const dirty = draft !== saved;
  const line = selection && draft?.[selection.group].find(item => item.id === selection.id);
  const entryName = selection ? outlineNames[selection.group] : 'Main plot';
  const subplot = selection?.group==='subplots' ? draft?.subplots.find(p=>p.id===selection.id) : undefined;

  async function reload() {
    if (fetching.current) return;
    fetching.current = true;
    setLoading(true);
    setError('');
    try {
      const story = await trpc.loadStory.query();
      setDraft(story);
      setSaved(story);
      setConflict(false);
      select(previous => previous && story[previous.group].some(item => item.id === previous.id) ? previous : null);
    } catch (err) {
      log.error('story.load.failed', err);
      setError('Could not load the story. Check the studio connection and try again.');
    } finally {
      fetching.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    if (active && !dirty) void reload();
  }, [active]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    setError('');
    try {
      const { revision } = await trpc.saveStory.mutate(draft);
      log.info('story.saved', { revision, plotlines: draft.plotlines.length, subplots: draft.subplots.length, episodes: draft.episodes.length, events: draft.timeline.length });
      const next = { ...draft, revision };
      setSaved(next);
      setDraft(next);
    } catch (cause) {
      const stale = cause instanceof TRPCClientError && cause.data?.code === 'CONFLICT';
      if (stale) log.warn('story.save.conflict', { revision: draft.revision }, cause);
      else log.error('story.save.failed', cause, { revision: draft.revision });
      setConflict(stale);
      setError(stale
        ? 'Another editor saved changes. Copy any writing you want to keep before loading their version.'
        : cause instanceof TRPCClientError ? cause.message : 'Could not save. Your edits are still here. Check the studio connection and try again.');
    } finally {
      setSaving(false);
    }
  }

  function editField(field: 'title' | 'body', value: string) {
    if (!draft) return;
    setDraft(line && selection
      ? { ...draft, [selection.group]: draft[selection.group].map(item => item.id === line.id
          ? { ...item, [field === 'title' ? 'title' : 'outline']: value } : item) }
      : { ...draft, [field === 'title' ? 'title' : 'synopsis']: value });
  }

  function addEntry(group: OutlineGroup, parent?:string) {
    if (!draft) return;
    const id = crypto.randomUUID();
    const links = group==='subplots'?{parentPlotIds:parent?[parent]:[]}:parent?{plotlineIds:[parent]}:{};
    setDraft({ ...draft, [group]: [...draft[group], { id, title: '', outline: '', ...links }] });
    select({ group, id });
    titleRef.current?.focus();
  }

  function removeEntry() {
    if (!draft || !selection || !line || !window.confirm(`Remove “${line.title || entryName}” and its story links?`)) return;
    const next={...draft,[selection.group]:draft[selection.group].filter(item=>item.id!==line.id)};
    next.timeline=next.timeline.map(event=>({...event,plots:event.plots.filter(id=>id!==line.id)}));
    next.episodes=next.episodes.map(ep=>({...ep,plotlineIds:ep.plotlineIds?.filter(id=>id!==line.id)}));
    next.subplots=next.subplots.map(s=>({...s,parentPlotIds:s.parentPlotIds.filter(id=>id!==line.id)}));
    setDraft(next);
    select(null);
  }

  function openEvent(id:string) {
    setFocusEvent(id); setPlotFilter(''); setSubjectFilter(''); navigate('story/timeline');
  }
  function openPerson(id:string) {
    setOpenSubject({id}); navigate('story/backstories');
  }
  function openNode(n:GraphNode) {
    if (n.kind==='device' || n.kind==='mystery' || n.kind==='lore') {
      navigate((n.kind==='lore'?'story/world-bible':'story/plot-devices')+'?entry='+encodeURIComponent(n.id));
      return;
    }
    if (n.kind==='cast') { navigate('cast?person='+encodeURIComponent(n.id)); return; }
    if (n.kind==='event' || n.kind==='timeline') return openEvent(n.kind==='event'?n.id:'');
    if (n.kind==='figure' || n.kind==='relic') return openPerson(n.id);
    select(n.kind==='episodes' || n.kind==='plotlines' || n.kind==='subplots'?{group:n.kind,id:n.id}:null);
    navigate('story');
  }
  function backstoryLinks(entry:BibleEntry) {
    if (!draft) return null;
    const events=draft.timeline;
    const appeared=events.filter(e=>e.subjects.includes(entry.id));
    const episodes=draft.episodes.filter(ep=>episodeConnections(ep,events,new Set([entry.id])).characters.has(entry.id) && entry.templateId==='figure');
    const ids=events.filter(e=>e.backstories?.includes(entry.id)).map(e=>e.id);
    const connectedPlotIds=new Set(events.filter(e=>e.subjects.includes(entry.id) || ids.includes(e.id)).flatMap(e=>e.plots));
    const connectedPlots=[...draft.plotlines,...draft.subplots].filter(p=>connectedPlotIds.has(p.id));
    function addPersonal() {
      if (!draft) return;
      const event:TimelineEvent={id:crypto.randomUUID(),title:'Untitled backstory event',status:'Draft',start:null,end:null,year:null,
        place:'',when:'',note:'',subjects:[entry.id],plots:[],after:[],backstories:[entry.id]};
      setDraft({...draft,timeline:[...draft.timeline,event]}); openEvent(event.id);
    }
    return <fieldset className="story-relations" disabled={saving || loading}><legend>Story connections</legend>
      <EventLinks title="Reference an event or major beat" options={events.map(e=>({id:e.id,title:(e.major?'Major beat · ':'')+e.title}))}
        ids={ids} open={openEvent} change={ids=>setDraft({...draft,timeline:events.map(e=>{
          const linked=e.backstories?.includes(entry.id) ?? false;
          if(linked===ids.includes(e.id)) return e;
          return {...e,backstories:linked?e.backstories!.filter(id=>id!==entry.id):[...(e.backstories ?? []),entry.id]};
        })})}/>
      <p className="chron-help">A reference links this history to an event. Use “People and items present” on the event to record a physical appearance.</p>
      <div>Personal appearances {appeared.length?appeared.map(e=><button className="bible-link" key={e.id} onClick={()=>openEvent(e.id)}>{e.title}</button>):'· None yet'}</div>
      <button className="btn" onClick={addPersonal}>Add personal event</button>
      {!!connectedPlots.length && <div>Plots through events {connectedPlots.map(p=><button className="bible-link" key={p.id} onClick={()=>openNode({kind:'parentPlotIds' in p?'subplots':'plotlines',...p})}>{p.title}</button>)}</div>}
      {!!episodes.length && <div>Episodes {episodes.map(ep=><button className="bible-link" key={ep.id} onClick={()=>openNode({kind:'episodes',...ep})}>{ep.title}</button>)}</div>}
      {dirty && <button className="btn" onClick={save} disabled={saving||conflict}>Save story links</button>}
    </fieldset>;
  }

  return (
    <Workspace title="story" hidden={!active} actions={(!inBible || dirty) && <div className="story-actions">
            <span role="status">{loading ? 'Loading…' : saving ? 'Saving…' : dirty ? 'Unsaved changes' : saved ? 'Saved' : ''}</span>
            <button className="btn primary" disabled={!dirty || saving || loading || conflict} onClick={save}>
              <Save size={14} /> Save story
            </button>
          </div>}>
        <nav className="writers-tabs" aria-label="Writers’ Room sections">
          <a href={pageHref('story')} aria-current={!inBible && !inTimeline && !inGraph ? 'page' : undefined}>Story outline</a>
          <a href={pageHref('story/world-bible')} aria-current={inBible && !backstories && !devices ? 'page' : undefined}>World bible</a>
          <a href={pageHref('story/backstories')} aria-current={backstories ? 'page' : undefined}>Backstories</a>
          <a href={pageHref('story/plot-devices')} aria-current={devices ? 'page' : undefined}>Plot devices</a>
          <a href={pageHref('story/timeline')} aria-current={inTimeline ? 'page' : undefined}>World timeline</a>
          <a href={pageHref('story/graph')} aria-current={inGraph ? 'page' : undefined}>Story graph</a>
        </nav>
        <WorldBible active={active && inBible} refreshLibrary={active && !inBible} backstories={backstories} devices={devices} entryTarget={entryTarget} timeline={saved?.timeline ?? []} connections={backstoryLinks} roster={roster}
          onLibrary={setLibrary} openSubject={openSubject} showTimeline={id => {
            setSubjectFilter(id); setPlotFilter(''); setFocusEvent(''); navigate('story/timeline');
          }}/>
        {error && <div className="story-error" role="alert">
          {error}
          {(!draft || conflict) && <button className="btn" disabled={loading} onClick={() => {
            if (!dirty || window.confirm('Discard your unsaved changes and load the saved story?')) void reload();
          }}>{conflict ? 'Load saved version' : 'Retry'}</button>}
        </div>}
        <div hidden={inBible}>
        {draft && inGraph && <StoryGraph story={draft} library={library} roster={roster} open={openNode}/>}
        {draft && inTimeline && <StoryTimeline story={draft} library={library} disabled={saving || loading}
          initialEvent={focusEvent}
          plotFilter={plotFilter} filterPlot={setPlotFilter}
          subjectFilter={subjectFilter} setSubjectFilter={setSubjectFilter}
          onChange={timeline => setDraft({ ...draft, timeline })}
          showSubject={id => { setOpenSubject({id}); navigate('story/backstories'); }}
          showPlot={(group, id) => { select({group, id}); navigate('story'); }}/>}
        {draft && !inTimeline && !inGraph && <div className="story-layout">
          <StoryOutlineTree story={draft} selection={selection} select={select} add={addEntry} disabled={loading || saving}/>
          <div className="story-editor">
            <div className="story-editor-heading">
              <label htmlFor="story-title">{line ? entryName + ' title' : 'Production title'}</label>
              {line && <button className="btn danger" disabled={saving || loading} onClick={removeEntry}><Trash2 size={13}/> Remove {entryName.toLowerCase()}</button>}
            </div>
            <input id="story-title" ref={titleRef} value={line ? line.title : draft.title} disabled={saving || loading}
              placeholder={line ? 'Untitled ' + entryName.toLowerCase() : 'Untitled production'} onChange={event => editField('title', event.target.value)} />
            <label htmlFor="story-body">{line ? entryName + ' outline' : 'Plot synopsis'}</label>
            <textarea id="story-body" value={line ? line.outline : draft.synopsis} disabled={saving || loading}
              placeholder={selection?.group === 'episodes' ? 'Outline the cold open, turning points, and final beat.' : line ? 'Where does this thread begin, what changes, and how does it resolve?' : 'Tell the story from its opening moment to its ending.'}
              onChange={event => editField('body', event.target.value)} />
            {line && <button className="bible-link" onClick={() => {setFocusEvent(''); setPlotFilter(line.id); setSubjectFilter(''); navigate('story/timeline');}}>
              View on world timeline ({draft.timeline.filter(e => e.plots.includes(line.id)).length})
            </button>}
            {selection?.group==='episodes' && line && <StoryScenes episodeId={line.id} episodeSaved={!!saved?.episodes.some(e=>e.id===line.id)} active={active}/>}
            {selection?.group==='episodes' && line && <EpisodeLinks story={draft} episode={line} library={library}
              disabled={loading||saving} update={setDraft} openEvent={openEvent} openPerson={openPerson} openPlot={id=>select({group:draft.subplots.some(p=>p.id===id)?'subplots':'plotlines',id})}/>}
            {subplot && <fieldset className="story-relations" disabled={loading||saving}><legend>Plot connections</legend>
              <EventLinks title="Parent plots" ids={subplot.parentPlotIds} options={[{id:'main',title:'Main plot'},...draft.plotlines]}
                open={id=>select(id==='main'?null:{group:'plotlines',id})}
                change={parentPlotIds=>setDraft({...draft,subplots:draft.subplots.map(s=>s.id===subplot.id?{...s,parentPlotIds}:s)})}/>
            </fieldset>}
            {(!selection || selection.group==='plotlines') && <fieldset className="story-relations" disabled={loading||saving}><legend>Subplot connections</legend>
              <EventLinks title="Attached subplots" options={draft.subplots} ids={draft.subplots.filter(s=>s.parentPlotIds.includes(line?.id ?? 'main')).map(s=>s.id)}
                open={id=>select({group:'subplots',id})} change={ids=>{
                  const parent=line?.id ?? 'main';
                  setDraft({...draft,subplots:draft.subplots.map(s=>{
                    if (s.parentPlotIds.includes(parent)===ids.includes(s.id)) return s;
                    return {...s,parentPlotIds:ids.includes(s.id)?[...s.parentPlotIds,parent]:s.parentPlotIds.filter(id=>id!==parent)};
                  })});
                }}/>
              <button className="btn" onClick={()=>addEntry('subplots',line?.id ?? 'main')}>Create attached subplot</button>
            </fieldset>}
            {(selection?.group==='plotlines' || subplot) && line && <fieldset className="story-relations" disabled={loading||saving}><legend>Episodes advancing this {entryName.toLowerCase()}</legend>
              {draft.episodes.filter(ep=>episodePlotlines(ep,draft.timeline,new Set([line.id])).has(line.id)).map(ep=>
                <button className="bible-link" key={ep.id} onClick={()=>select({group:'episodes',id:ep.id})}>{ep.title || 'Untitled episode'}</button>)}
              <button className="btn" onClick={()=>addEntry('episodes',line.id)}>Add episode to this {entryName.toLowerCase()}</button>
            </fieldset>}
          </div>
        </div>}
        </div>
    </Workspace>
  );
}
