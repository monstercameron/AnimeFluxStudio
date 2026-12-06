import { useEffect, useRef, useState } from 'react';
import type {ReactNode} from 'react';
import { BookOpen, Fingerprint, Link2, Plus, Save, Search, Trash2, X } from 'lucide-react';
import { loreKind } from '../core/storyGraph';
import { bibleStatuses, bibleTemplates, getBibleTemplate, linkedEventIds, type BibleEntry, type BibleStatus } from '../core/worldBible';
import { trpc } from '../core/sqliteClient';
import './worldBible.css';
import type { TimelineEvent } from '../core/storyTimeline';
import { createClientLogger } from '../core/clientLog';
import { href as pageHref, navigate } from './router';

const log = createClientLogger('world-bible');

const groups = [...new Set(bibleTemplates.map(t => t.group))];
const templateById = new Map(bibleTemplates.map(t => [t.id, t]));
function versionKey(entries: { id: string; revision: number }[]) {
  return JSON.stringify(entries.map(e => e.id + ':' + e.revision).sort());
}

type BibleProps = {
  active: boolean; refreshLibrary: boolean; backstories: boolean;
  devices:boolean; entryTarget:{id:string;device:boolean} | null;
  onLibrary: (records: BibleEntry[]) => void; openSubject: {id: string} | null;
  showTimeline: (id: string) => void;
  timeline: TimelineEvent[];
  connections: (entry:BibleEntry)=>ReactNode;
  roster: {id:string;name:string}[];
};
const isSubject = (entry: BibleEntry) => entry.templateId === 'figure' || entry.templateId === 'relic';
export function WorldBible({ active, refreshLibrary, backstories, devices, entryTarget, onLibrary, openSubject, showTimeline, timeline, connections, roster }: BibleProps) {
  const [entries, setEntries] = useState<BibleEntry[]>([]);
  const [drafts, setDrafts] = useState<Record<string, BibleEntry>>({});
  const [bibleId, selectBible] = useState('starter-world_brief');
  const [subjectId, selectSubject] = useState('starter-figure');
  const [deviceId,selectDevice] = useState('starter-plot_device');
  const selected = devices ? deviceId : backstories ? subjectId : bibleId;
  const select = devices ? selectDevice : backstories ? selectSubject : selectBible;
  const inSection = (item:BibleEntry) => devices ? ['plot_device','mystery'].includes(item.templateId) : !backstories || isSubject(item);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [newType, setNewType] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [readError, setReadError] = useState('');
  const [retry, setRetry] = useState(0);
  const lastVersion = useRef('');
  const generation = useRef(0);
  // The list is polled, so a failing read is logged once until it recovers
  const readFailing = useRef(false);
  const dirty = Object.keys(drafts).length > 0;
  const saved = entries.find(item => item.id === selected);
  const entry = drafts[selected] ?? saved;
  const template = entry && getBibleTemplate(entry.templateId);
  const stale = !!drafts[selected] && saved?.revision !== entry.revision;

  useEffect(() => {
    if (!active && !refreshLibrary) return;
    let cancelled = false;
    let reading = false;
    async function refresh() {
      if (reading) return;
      reading = true;
      const start = generation.current;
      try {
        const versions = await trpc.worldBible.versions.query();
        if (cancelled || start !== generation.current) return;
        if (versionKey(versions) !== lastVersion.current) {
          const records = await trpc.worldBible.list.query();
          if (cancelled || start !== generation.current) return;
          lastVersion.current = versionKey(records);
          setEntries(records);
        }
        setReadError('');
        setLoaded(true);
        readFailing.current = false;
      } catch (err) {
        if (!readFailing.current) log.error('read.failed', err);
        readFailing.current = true;
        if (!cancelled) setReadError('Could not refresh the world bible. Check the studio connection.');
      } finally { reading = false; }
    }
    void refresh();
    const interval = window.setInterval(refresh, 1800);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [active, refreshLibrary, retry]);
  useEffect(() => { if (loaded) onLibrary(entries); }, [loaded, entries, onLibrary]);
  useEffect(() => { if (openSubject) selectSubject(openSubject.id); }, [openSubject]);
  useEffect(() => { if (entryTarget) (entryTarget.device ? selectDevice : selectBible)(entryTarget.id); }, [entryTarget]);
  useEffect(() => { setGroup(''); setQuery(''); setNewType(''); setProblem(''); }, [backstories,devices]);

  useEffect(() => {
    if (!dirty && !newTitle) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, newTitle]);

  function edit(changes: Partial<BibleEntry>) {
    if (entry) setDrafts(previous => ({ ...previous, [selected]: { ...entry, ...changes } }));
  }
  function discard(id: string) {
    setDrafts(previous => { const next = { ...previous }; delete next[id]; return next; });
  }
  function pick(id: string) {
    if (!entries.some(e => e.id === id && inSection(e))) {
      selectBible(id); navigate('story/world-bible');
    } else select(id);
    setProblem(''); setNewType('');
  }
  async function write(action: string, operation: () => Promise<void>) {
    setBusy(true); setProblem('');
    try { await operation(); generation.current++; lastVersion.current = ''; }
    catch (err) {
      log.error(action + '.failed', err);
      setProblem(err instanceof Error ? err.message : 'The change could not be saved.');
      setRetry(n => n + 1);
    } finally { setBusy(false); }
  }
  function remember(record: BibleEntry) {
    setEntries(previous => [...previous.filter(item => item.id !== record.id), record]);
    discard(record.id);
  }
  function save() {
    if (!entry) return;
    void write('entry.update', async () => {
      const record = await trpc.worldBible.update.mutate({ id: entry.id, revision: entry.revision, title: entry.title,
        status: entry.status, source: entry.source, fields: entry.fields, relatedIds: entry.relatedIds });
      log.info('entry.updated', { id: record.id, templateId: record.templateId, revision: record.revision });
      remember(record);
    });
  }
  function create() {
    void write('entry.create', async () => {
      const record = await trpc.worldBible.create.mutate({ templateId: newType, title: newTitle.trim() || undefined });
      log.info('entry.created', { id: record.id, templateId: record.templateId });
      remember(record); select(record.id); setNewType(''); setNewTitle(''); setQuery(''); setGroup('');
    });
  }
  function remove() {
    if (!entry || !window.confirm('Delete “' + entry.title + '” from the world bible?')) return;
    void write('entry.delete', async () => {
      await trpc.worldBible.remove.mutate({ id: entry.id, revision: entry.revision });
      log.info('entry.deleted', { id: entry.id, templateId: entry.templateId });
      discard(entry.id); setEntries(items => items.filter(item => item.id !== entry.id));
      select(entries.find(item => item.id !== entry.id && inSection(item))?.id ?? '');
    });
  }

  const library = [...entries.filter(item => !drafts[item.id]), ...Object.values(drafts)];
  const needle = query.trim().toLowerCase();
  const visible = library.filter(item => {
    const type = templateById.get(item.templateId)!;
    if (!inSection(item)) return false;
    return (!group || type.group === group) && (!needle || [item.title, type.name, item.status, item.source, ...Object.values(item.fields)]
      .some(text => text.toLowerCase().includes(needle)));
  }).sort((a,b) => a.title.localeCompare(b.title));
  const incoming = entry ? entries.filter(item => item.relatedIds.includes(entry.id)) : [];

  const kinds = devices ? bibleTemplates.filter(t=>['plot_device','mystery'].includes(t.id)) : backstories ? bibleTemplates.filter(t => ['figure','relic'].includes(t.id)) : bibleTemplates;
  const heading = devices ? 'Plot devices' : backstories ? 'Backstories' : 'World bible';
  const searchLabel = devices ? 'Search plot devices' : 'Search world bible';
  return <div hidden={!active && !(refreshLibrary && readError)} className="bible">
    {readError && <p className="story-error" role="alert">{readError} <button className="btn" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
    <div hidden={!active}>
    <div className="bible-bar"><div><h2>{heading}</h2><span>{loaded ? entries.filter(inSection).length + (devices ? ' devices' : ' entries') : 'Loading…'}</span></div>
      <button className="btn" disabled={!loaded || busy} onClick={() => { setNewType(devices ? 'plot_device' : entry?.templateId ?? (backstories ? 'figure' : 'world_brief')); setProblem(''); }}><Plus size={14}/> {devices ? 'New device' : backstories ? 'New backstory' : 'New entry'}</button>
    </div>
    {newType && <form className="bible-new" onSubmit={e => { e.preventDefault(); create(); }}>
      <label>Template<select aria-label="Template" value={newType} disabled={busy} onChange={e => setNewType(e.target.value)}>
        {kinds.map(t => <option key={t.id} value={t.id}>{backstories ? (t.id === 'figure' ? 'Person' : 'Item') : t.name}</option>)}
      </select></label>
      <label>New entry title<input type="text" value={newTitle} disabled={busy} placeholder={getBibleTemplate(newType).name} onChange={e => setNewTitle(e.target.value)}/></label>
      <button className="btn primary" disabled={busy}>{newType==='mystery' ? 'Create mystery' : devices ? 'Create device' : 'Create entry'}</button>
      <button type="button" className="btn" disabled={busy} onClick={() => { setNewType(''); setNewTitle(''); }}>Cancel</button>
    </form>}
    {problem && <p role="alert" className="story-error">{problem}</p>}
    <div className="story-layout bible-layout">
      <aside className="story-index bible-index" aria-label="World bible index">
        <label className="bible-search"><Search size={14}/><input aria-label={searchLabel} value={query} onChange={e => setQuery(e.target.value)} placeholder={searchLabel}/></label>
        {!backstories && !devices && <select aria-label="World bible section" value={group} onChange={e => setGroup(e.target.value)}>
          <option value="">All sections</option>{groups.map(name => <option key={name}>{name}</option>)}
        </select>}
        <nav aria-label={devices ? 'Plot device list' : backstories ? 'Backstory entries' : 'World bible entries'}>{(devices ? ['Mysteries','Canon','Draft','Superseded'] : backstories ? ['People', 'Items'] : groups).map(name => {
          const items = visible.filter(item => devices ? (item.templateId==='mystery' ? name==='Mysteries' : item.status===name) : backstories ? item.templateId === (name === 'People' ? 'figure' : 'relic') : templateById.get(item.templateId)?.group === name);
          if (!items.length) return null;
          return <div key={name}><h3>{name}</h3>{items.map(item => <button key={item.id} className="story-item" disabled={busy}
            aria-current={selected === item.id ? 'page' : undefined} onClick={() => pick(item.id)}>
            {item.templateId==='mystery' && <Fingerprint size={15} aria-hidden="true"/>}<span>{item.title || 'Untitled entry'}</span>{drafts[item.id] && <i aria-label="Unsaved changes">•</i>}
          </button>)}</div>;
        })}</nav>
        {loaded && !visible.length && <p>No matching entries.</p>}
      </aside>
      {entry && template ? <article className="department-panel bible-sheet" aria-label="Lore entry">
        <header><div><span className="bible-type"><BookOpen size={14}/>{template.name}</span>
          <label className="bible-title"><span>Entry title</span><input type="text" value={entry.title} disabled={busy} onChange={e => edit({ title: e.target.value })}/></label></div>
          <div className="bible-save">
            <span role="status">{busy ? 'Saving…' : drafts[selected] ? 'Unsaved changes' : 'Saved'}</span>
            <button className="btn primary" disabled={busy || !drafts[selected] || stale || !entry.title.trim()} onClick={save}><Save size={14}/> Save entry</button>
          </div>
        </header>
        {stale && <div className="story-error" role="alert">{saved ? 'This entry has a newer revision.' : 'This entry was deleted elsewhere.'} Your draft is still here.
          <button className="btn" disabled={busy} onClick={() => {
            if (window.confirm('Discard this draft and use the saved version?')) { discard(selected); setProblem(''); if (!saved) select(entries[0]?.id ?? ''); }
          }}>{saved ? 'Load saved version' : 'Discard draft'}</button></div>}
        <div className="bible-meta"><label>Canon status<select aria-label="Canon status" value={entry.status} disabled={busy} onChange={e => edit({ status: e.target.value as BibleStatus })}>
          {bibleStatuses.map(status => <option key={status}>{status}</option>)}</select></label></div>
        {isSubject(entry) && <button className="bible-link" onClick={() => showTimeline(entry.id)}>View events on world timeline</button>}
        {template.fields.map(field => field.key === 'castId' ? <div key={field.key}><label className="form-field">Cast profile
          <select value={entry.fields.castId} disabled={busy} onChange={e=>edit({fields:{...entry.fields,castId:e.target.value}})}>
            <option value="">No cast profile linked</option>
            {roster.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>{entry.fields.castId && <a className="bible-link" href={pageHref('cast?person='+encodeURIComponent(entry.fields.castId))}>Open cast profile</a>}</div> :
          field.key === 'laterClues' ? <div className="bible-links" key={field.key}><h3>{field.label}</h3>
            {linkedEventIds(entry.fields.laterClues).map(id => <div key={id}>
              <a className="bible-link" href={pageHref('story/graph?node='+encodeURIComponent('event/'+id))}>{timeline.find(e=>e.id===id)?.title ?? id}</a>
              <button className="btn" disabled={busy} aria-label={'Remove clue '+(timeline.find(e=>e.id===id)?.title ?? id)}
                onClick={()=>edit({fields:{...entry.fields,laterClues:linkedEventIds(entry.fields.laterClues).filter(other=>other!==id).join('\n')}})}><X size={12}/></button></div>)}
            <select aria-label="Add a later clue" value="" disabled={busy} onChange={e=>edit({fields:{...entry.fields,laterClues:[...linkedEventIds(entry.fields.laterClues),e.target.value].join('\n')}})}>
              <option value="">Add a clue event…</option>
              {timeline.filter(e=>![entry.fields.clueBeat,entry.fields.revealBeat,...linkedEventIds(entry.fields.laterClues)].includes(e.id))
                .map(e=><option key={e.id} value={e.id}>{e.title}</option>)}
            </select></div> :
          ['worldEventId','availableFrom','clueBeat','revealBeat'].includes(field.key) ? <label className="form-field" key={field.key}>{field.label}
          <select value={entry.fields[field.key]} disabled={busy} onChange={e => edit({fields:{...entry.fields,[field.key]:e.target.value}})}>
            <option value="">{field.key === 'availableFrom' ? 'Origin unspecified' : 'Choose the event on the world timeline…'}</option>
            {timeline.filter(e => field.key !== 'availableFrom' || e.status === 'Canon').map(e => <option key={e.id} value={e.id}>{e.title} · {e.status}</option>)}
          </select></label> : <label key={field.key} className="form-field">{field.label}
          <textarea aria-label={field.label} rows={field.key === 'backstory' ? 7 : 3} value={entry.fields[field.key] ?? ''} disabled={busy} placeholder={field.prompt}
            onChange={e => edit({ fields: { ...entry.fields, [field.key]: e.target.value } })}/></label>)}
        {isSubject(entry) && connections(entry)}
        <label className="form-field">Sources and first appearances<textarea aria-label="Sources and first appearances" rows={2} value={entry.source} disabled={busy}
          placeholder="Episode, scene, design sheet, or another source that establishes this lore." onChange={e => edit({ source: e.target.value })}/></label>
        <div className="bible-links"><h3><Link2 size={15}/> Related entries</h3>
          {(entry.relatedIds.length>0 || incoming.length>0 || entry.templateId==='mystery') && <a className="bible-link" href={pageHref('story/graph?node='+encodeURIComponent(loreKind(entry)+'/'+entry.id))}>View connections in Story Graph</a>}
          {entry.relatedIds.map(id => <div key={id}><button className="bible-link" disabled={busy} onClick={() => pick(id)}>{library.find(item => item.id === id)?.title ?? id}</button>
            <button className="btn" aria-label={'Unlink ' + (library.find(item => item.id === id)?.title ?? id)} disabled={busy}
              onClick={() => edit({ relatedIds: entry.relatedIds.filter(other => other !== id) })}><X size={12}/></button></div>)}
          <select aria-label="Link a related entry" disabled={busy} value="" onChange={e => edit({ relatedIds: [...entry.relatedIds, e.target.value] })}>
            <option value="">Link an entry…</option>{entries.filter(item => item.id !== entry.id && !entry.relatedIds.includes(item.id)).map(item =>
              <option key={item.id} value={item.id}>{item.title}</option>)}</select>
          {incoming.length > 0 && <p>Referenced by {incoming.map(item => <button key={item.id} className="bible-link" disabled={busy} onClick={() => pick(item.id)}>{item.title}</button>)}</p>}
        </div>
        <footer><button className="btn danger" disabled={busy || stale} onClick={remove}><Trash2 size={13}/> Delete entry</button></footer>
      </article> : <div className="department-panel">{loaded ? 'Select an entry from the index or create one from a template.' : 'Loading entries…'}</div>}
    </div></div>
  </div>;
}
