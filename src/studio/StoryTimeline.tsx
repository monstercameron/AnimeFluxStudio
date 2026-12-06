import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Story } from '../../server/story';
import type { BibleEntry } from '../core/worldBible';
import { checkContinuity, type TimelineEvent } from '../core/storyTimeline';
import './timeline.css';
import { touchesBackstory } from '../core/storyConnections';

type Named = { id: string; title: string };
type Props = {
  story: Story; library: BibleEntry[]; disabled: boolean; subjectFilter: string;
  plotFilter: string; filterPlot: (id: string) => void;
  initialEvent: string;
  setSubjectFilter: (id: string) => void; onChange: (events: TimelineEvent[]) => void;
  showSubject: (id: string) => void; showPlot: (group: 'plotlines' | 'subplots' | 'episodes', id: string) => void;
};

export function EventLinks({ title, options, ids, change, open }: {
  title: string; options: Named[]; ids: string[]; change: (ids: string[]) => void; open: (id: string) => void;
}) {
  return <div className="chron-links">
    <label>{title}<select value="" onChange={e => { if (e.target.value) change([...ids, e.target.value]); }}>
      <option value="">Add link…</option>
      {options.filter(item => !ids.includes(item.id)).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select></label>
    {ids.map(id => {
      const target = options.find(item => item.id === id);
      return <div key={id}><button className="bible-link" disabled={!target} onClick={() => open(id)}>{target?.title || 'Missing reference'}</button>
        <button className="btn" aria-label={'Unlink ' + (target?.title || 'missing reference')} onClick={() => change(ids.filter(v => v !== id))}><X size={13}/></button></div>;
    })}
  </div>;
}

function beatLabel(e: TimelineEvent) {
  if (e.start === null) return 'Unplaced';
  return e.end !== null && e.end !== e.start ? 'Beats ' + e.start + '–' + e.end : 'Beat ' + e.start;
}

export function StoryTimeline({ story, library, disabled, subjectFilter, setSubjectFilter, onChange, showSubject, showPlot, plotFilter, filterPlot, initialEvent }: Props) {
  const [selected, select] = useState(initialEvent);
  const [onlyIssues, showIssues] = useState(false);
  const plots = [...story.plotlines, ...story.subplots, ...story.episodes];
  const subjects = library.filter(e => ['figure','relic'].includes(e.templateId));
  const events = story.timeline;
  const issues = checkContinuity(events, plots, subjects.map(e => ({...e, availableFrom:e.fields.availableFrom})));
  const visible = events.filter(e => (!plotFilter || e.plots.includes(plotFilter)) && (!subjectFilter || touchesBackstory(e,subjectFilter))
    && (!onlyIssues || issues.some(issue => issue.events.includes(e.id))))
    .sort((a,b) => (a.start ?? Infinity) - (b.start ?? Infinity) || a.title.localeCompare(b.title));
  const event = visible.find(e => e.id === selected) ?? visible[0];
  function edit(changes: Partial<TimelineEvent>) {
    if (event) onChange(events.map(e => e.id === event.id ? { ...e, ...changes } : e));
  }
  function openEvent(id: string) {
    setSubjectFilter(''); filterPlot(''); showIssues(false); select(id);
  }
  function add() {
    const id = crypto.randomUUID();
    onChange([...events, {id, title:'Untitled event', status:'Draft', note:'', start:null, end:null, year:null,
      when:'', place:'', plots:plotFilter ? [plotFilter] : [], subjects:subjectFilter ? [subjectFilter] : [], after:[]}]);
    showIssues(false); select(id);
  }
  return <section className="chron">
    <div className="bible-bar"><div><h2>World timeline</h2><span>{events.length} events</span></div>
      <button className="btn" disabled={disabled} onClick={add}><Plus size={14}/> Add event</button></div>
    <div className="chron-filters">
      <label>Plot or episode<select value={plotFilter} onChange={e => filterPlot(e.target.value)}>
        <option value="">All plots and episodes</option>{plots.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      <label>Person or item<select value={subjectFilter} onChange={e => setSubjectFilter(e.target.value)}>
        <option value="">All people and items</option>{subjects.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
      <label className="chron-toggle"><input type="checkbox" checked={onlyIssues} onChange={e => showIssues(e.target.checked)}/>
        Continuity issues ({issues.length})</label>
    </div>
    <div className="chron-layout">
      <nav className="chron-index" aria-label="World timeline events">{visible.map(e => {
        const linked = plots.filter(p => e.plots.includes(p.id));
        return <button key={e.id} aria-current={e.id === event?.id ? 'page' : undefined} onClick={() => select(e.id)}>
          <small>{e.major && 'Major beat · '}{beatLabel(e)}{e.year !== null && ' · ' + e.year}{e.when && ' · ' + e.when}</small>
          <strong>{e.title || 'Untitled event'}</strong>
          <span>{[e.status, ...linked.map(p => p.title)].join(' · ')}</span>
          {issues.some(i => i.events.includes(e.id)) && <em>Continuity issue</em>}
        </button>;
      })}{!visible.length && <p>{events.length ? 'No events match these filters.' : 'Add the first event to establish the world chronology.'}</p>}</nav>
      {event && <fieldset className="department-panel chron-sheet" disabled={disabled}>
        <label>Event title<input value={event.title} onChange={e => edit({title:e.target.value})}/></label>
        <label className="chron-toggle"><input type="checkbox" checked={!!event.major} onChange={e => edit({major:e.target.checked})}/> Major story beat</label>
        <div className="chron-row">
          <label>Canon status<select value={event.status} onChange={e => edit({status:e.target.value as TimelineEvent['status']})}>
            <option>Draft</option><option>Canon</option></select></label>
          <label>Start beat<input type="number" step="1" value={event.start ?? ''} onChange={e => edit({start:e.target.value === '' ? null : Number(e.target.value)})}/></label>
          <label>End beat<input type="number" step="1" value={event.end ?? ''} onChange={e => edit({end:e.target.value === '' ? null : Number(e.target.value)})}/></label>
        </div>
        <p className="chron-help">Beats order events across every plot. Use the same beat for simultaneous scenes. A single scene needs only a start beat.</p>
        <div className="chron-row"><label>World year<input type="number" step="1" value={event.year ?? ''} onChange={e => edit({year:e.target.value === '' ? null : Number(e.target.value)})}/></label>
          <label>Time detail<input value={event.when} onChange={e => edit({when:e.target.value})} placeholder="Season, day or time"/></label>
          <label>Location<input list="chron-places" value={event.place} onChange={e => edit({place:e.target.value})}/></label>
          <datalist id="chron-places">{[...new Set([...events.map(e => e.place), ...library.filter(e => e.templateId === 'location').map(e => e.title)].filter(Boolean))].map(v => <option key={v}>{v}</option>)}</datalist>
        </div>
        <label>What happens<textarea rows={4} value={event.note} onChange={e => edit({note:e.target.value})}/></label>
        <EventLinks title="Linked plots and episodes" ids={event.plots} options={plots} change={plots => edit({plots})}
          open={id => showPlot(story.subplots.some(p=>p.id===id)?'subplots':story.plotlines.some(p => p.id === id) ? 'plotlines' : 'episodes', id)}/>
        <EventLinks title="People and items present" ids={event.subjects} options={subjects} change={subjects => edit({subjects})} open={showSubject}/>
        <EventLinks title="Referenced by backstories" ids={event.backstories ?? []} options={subjects} change={backstories => edit({backstories})} open={showSubject}/>
        <EventLinks title="Must happen after" ids={event.after} options={events.filter(e => e.id !== event.id)} change={after => edit({after})} open={openEvent}/>
        {issues.filter(i => i.events.includes(event.id)).map((i,index) => <div key={index} className="story-error" role="status">
          {i.message} {i.events.filter(id => id !== event.id).map(id => <button className="bible-link" key={id} onClick={() => openEvent(id)}>{events.find(e => e.id === id)?.title}</button>)}
        </div>)}
        <footer><button className="btn danger" onClick={() => {
          if (window.confirm('Remove “' + event.title + '” from the timeline?')) onChange(events.filter(e => e.id !== event.id));
        }}>Remove event</button></footer>
      </fieldset>}
    </div>
  </section>;
}
