import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import {ReviewVideo} from './ReviewVideo';
import { AudioLines, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, Film, Image as ImageIcon, NotebookPen, RefreshCw, Search, Star, X } from 'lucide-react';
import {readAudioRecipe, type AudioRecipe} from '../core/audioRecipe';
import { currentSeriesId, trpc } from '../core/sqliteClient';
import { PROP_LIBRARY } from '../core/props';
import { STAGE_PROP_KINDS } from '../core/environments';
import { formatUsd } from '../core/videoPricing';
import { Prop3DGallery } from './Prop3DGallery';
import type { AssetKind, GalleryItem, GalleryNote } from '../core/gallery';
import { importVideo } from '../core/sequence';
import { keepFolder, lastFolder, rememberedFolder, scanFiles, scanFolder, type FolderScan, type GalleryDirectory } from './galleryFolder';
import { Portrait } from './Portrait';
import { SeriesContext } from './seriesContext';
import { Workspace } from './Workspace';
import { createClientLogger } from '../core/clientLog';
import { href as pageHref, navigate } from './router';
import './gallery.css';

const log = createClientLogger('gallery');

// ---------------------------------------------------------------- words and numbers

const KINDS: Record<AssetKind, { name: string; one: string; icon: typeof ImageIcon }> = {
  image: { name: 'Pictures', one: 'Picture', icon: ImageIcon },
  video: { name: 'Video', one: 'Video', icon: Film },
  audio: { name: 'Sound', one: 'Sound', icon: AudioLines },
  text: { name: 'Text', one: 'Text', icon: FileText },
};

type Sort = 'newest' | 'oldest' | 'rating' | 'name' | 'largest';
const SORTS: { id: Sort; name: string }[] = [
  { id: 'newest', name: 'Newest first' },
  { id: 'oldest', name: 'Oldest first' },
  { id: 'rating', name: 'Best rated first' },
  { id: 'name', name: 'By name' },
  { id: 'largest', name: 'Largest first' },
];

/** 0 is any rating, -1 is only files nobody has rated. */
type RatingFilter = 0 | -1 | 3 | 4 | 5;
const RATINGS: { id: RatingFilter; name: string }[] = [
  { id: 0, name: 'Any rating' },
  { id: 5, name: 'Five stars' },
  { id: 4, name: 'Four stars and up' },
  { id: 3, name: 'Three stars and up' },
  { id: -1, name: 'Not rated yet' },
];

const fileName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const folderName = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const bytes = (n: number) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function dayName(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ---------------------------------------------------------------- one row per file, as the page uses it

interface Row {
  item: GalleryItem;
  /** Where its notes are kept: the path for studio files, and "folder:" before it for files from a folder. */
  key: string;
  title: string;
  what: string;
  when: number;
  notes: GalleryNote | null;
}

const NO_NOTES: GalleryNote = { rating: 0, note: '', tags: [], updatedAt: 0 };

function toRow(item: GalleryItem, fromFolder: boolean, notes: Record<string, GalleryNote>): Row {
  const key = fromFolder ? `folder:${item.path}` : item.path;
  return {
    item,
    key,
    title: item.origin?.title ?? fileName(item.path),
    what: item.origin?.what ?? KINDS[item.kind].one,
    when: item.origin?.createdAt ?? item.modified,
    notes: notes[key] ?? null,
  };
}

/** What a file is, unless its title already says so. */
const sayWhat = (row: Row) => (row.title.toLowerCase().startsWith(row.what.toLowerCase()) ? '' : row.what);

function useAssetUrl(item: GalleryItem) {
  const [blob, setBlob] = useState('');
  useEffect(() => {
    if (!item.file) return;
    const url = URL.createObjectURL(item.file);
    setBlob(url);
    return () => URL.revokeObjectURL(url);
  }, [item.file]);
  return item.url || blob;
}

// ---------------------------------------------------------------- preferences that outlast a visit

type KindFilter = AssetKind | 'props' | 'voices';
const KIND_ORDER: KindFilter[] = ['image', 'props', 'video', 'voices', 'audio', 'text'];
const isVoiceRow = (r: { item: GalleryItem }) => r.item.kind === 'audio' && r.item.origin?.what === 'Dialogue';
const isPropRow = (r: { item: GalleryItem }) => r.item.origin?.what === 'Prop' || r.item.path.startsWith('assets/props/');

const PREFS_KEY = 'anime-bones:gallery:v1';
interface Prefs {
  sort: Sort;
  everySeries: boolean;
  kind: KindFilter | '';
  rating: RatingFilter;
  showWorking: boolean;
}
const DEFAULT_PREFS: Prefs = { sort: 'newest', everySeries: false, kind: '', rating: 0, showWorking: false };

function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<Prefs> | null;
    if (!raw) return DEFAULT_PREFS;
    return {
      sort: SORTS.some((s) => s.id === raw.sort) ? (raw.sort as Sort) : DEFAULT_PREFS.sort,
      everySeries: raw.everySeries === true,
      kind: raw.kind && (raw.kind === 'voices' || raw.kind === 'props' || raw.kind in KINDS) ? raw.kind : '',
      rating: RATINGS.some((r) => r.id === raw.rating) ? (raw.rating as RatingFilter) : 0,
      showWorking: raw.showWorking === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

// ---------------------------------------------------------------- stars

const Stars: React.FC<{ value: number; onRate?: (stars: number) => void; size?: number; label?: string }> = ({ value, onRate, size = 14, label }) => {
  if (!onRate) {
    return (
      <span className="gallery-stars" role="img" aria-label={`${value} of 5 stars`}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Star key={n} size={size} aria-hidden="true" className={n <= value ? 'on' : ''} />
        ))}
      </span>
    );
  }
  return (
    <div className="gallery-stars gallery-stars-edit" role="radiogroup" aria-label={label ?? 'Rating'}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={n === 1 ? '1 star' : `${n} stars`}
          title={value === n ? 'Click again to clear the rating' : undefined}
          className={n <= value ? 'on' : ''}
          onClick={() => onRate(value === n ? 0 : n)}
        >
          <Star size={size} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
};

/** The opening lines of a text file, for its card. */
function useSnippet(item: GalleryItem) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (item.kind !== 'text' || !item.size) return;
    let active = true;
    (async () => {
      if (item.file) return item.file.slice(0, 600).text();
      const res = await fetch(item.url!, { headers: { Range: 'bytes=0-599' } });
      return res.ok ? res.text() : '';
    })()
      .then((t) =>
        active &&
        setText(
          t
            .replace(/^#+\s*/gm, '')
            .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
            .replace(/\s*\|\s*/g, '  ')
            .replace(/[*_`>]/g, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
        )
      )
      .catch((err: unknown) => {
        log.error('snippet.failed', err, { kind: item.kind });
      });
    return () => {
      active = false;
    };
  }, [item]);
  return text;
}

// ---------------------------------------------------------------- one card

const Card: React.FC<{ row: Row; showDay: boolean; open: () => void }> = ({ row, showDay, open }) => {
  const { item, notes } = row;
  const url = useAssetUrl(item);
  const Icon = KINDS[item.kind].icon;
  const [failed, setFailed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [length, setLength] = useState<number | null>(null);
  const snippet = useSnippet(item);
  const origin = item.origin;
  const useCachedThumb = item.kind === 'video' && Boolean(item.thumbUrl) && !thumbFailed;
  return (
    <button
      type="button"
      className="gallery-card"
      onClick={open}
      onMouseEnter={item.kind === 'video' ? () => setHovered(true) : undefined}
      onMouseLeave={item.kind === 'video' ? () => setHovered(false) : undefined}
      aria-label={`${row.title}. ${row.what}`}
    >
      <span className={`gallery-frame gallery-${item.kind}`}>
        <Icon size={30} aria-hidden="true" />
        {url && !failed && item.kind === 'image' && <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}
        {snippet && <span className="gallery-snippet">{snippet}</span>}
        {useCachedThumb && (
          <img
            src={item.thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setThumbFailed(true)}
          />
        )}
        {url && !failed && item.kind === 'video' && (useCachedThumb ? hovered : true) && (
          <video
            src={useCachedThumb ? url : `${url}#t=0.1`}
            autoPlay={useCachedThumb}
            loop={useCachedThumb}
            muted
            playsInline
            preload={useCachedThumb ? 'auto' : 'metadata'}
            onLoadedMetadata={(e) => setLength(e.currentTarget.duration)}
            onError={() => setFailed(true)}
          />
        )}
        {origin?.characterId && (
          <span className="gallery-who">
            <Portrait id={origin.characterId} name={origin.characterName} size={26} label={origin.characterName} />
          </span>
        )}
        <span className="gallery-badges">
          {length !== null && Number.isFinite(length) && <span className="gallery-badge">{clock(length)}</span>}
          {item.kind === 'audio' && origin?.model && (
            <span className="gallery-badge" title={`${origin.what === 'Dialogue' ? 'Voice' : 'Audio'} source: ${origin.model}`}>
              {origin.model.replace(/\s*\(Local GPU\)$/, '')}
            </span>
          )}
          {origin?.costUsd !== undefined && (
            <span className="gallery-badge" title="Generation cost (USD)">
              {formatUsd(origin.costUsd)}
            </span>
          )}
          {notes?.note && (
            <span className="gallery-badge" title="Has a note">
              <NotebookPen size={12} aria-label="Has a note" />
            </span>
          )}
          {!!notes?.rating && (
            <span className="gallery-badge">
              <Stars value={notes.rating} size={11} />
            </span>
          )}
        </span>
      </span>
      <strong title={row.title}>{row.title}</strong>
      <span className="gallery-meta">{[sayWhat(row), origin?.detail, showDay ? dayName(row.when) : timeOf(row.when)].filter(Boolean).join(', ')}</span>
      {origin?.placeText && (
        <span className="gallery-meta gallery-place" title={[origin.episodeTitle, origin.sceneTitle].filter(Boolean).join(', ')}>
          {origin.placeText}
        </span>
      )}
    </button>
  );
};

// ---------------------------------------------------------------- the page

export function GalleryPage() {
  const { names: seriesNames } = useContext(SeriesContext);
  const seriesId = currentSeriesId();
  const seriesName = seriesNames[seriesId] ?? 'This series';

  const [studio, setStudio] = useState<{ items: GalleryItem[]; skipped: number }>({ items: [], skipped: 0 });
  const [notes, setNotes] = useState<Record<string, GalleryNote>>({});
  const [folder, setFolder] = useState(lastFolder);
  const [handle, setHandle] = useState(lastFolder?.handle);
  const [source, setSource] = useState<'studio' | 'folder'>('studio');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [prefs, setPrefs] = useState(loadPrefs);
  const [query, setQuery] = useState('');
  const [character, setCharacter] = useState('');
  const [tag, setTag] = useState('');
  const [scene, setScene] = useState('');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const scanId = useRef(0);

  const setPref = <K extends keyof Prefs>(k: K, v: Prefs[K]) =>
    setPrefs((p) => {
      const next = { ...p, [k]: v };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // Private windows: the choice holds for this visit
      }
      return next;
    });

  useEffect(() => {
    if (!lastFolder?.handle)
      rememberedFolder()
        .then((saved) => {
          if (saved) setHandle((current) => current ?? saved);
        })
        .catch((err: unknown) => log.warn('folder.restore.failed', undefined, err));
    void refreshStudio();
    return () => {
      scanId.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runScan(work: (id: number) => Promise<void>) {
    const id = ++scanId.current;
    setBusy(true);
    setError('');
    try {
      await work(id);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) log.error('scan.failed', e, { current: id === scanId.current });
      if (id === scanId.current && !(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'The folder could not be read.');
    } finally {
      if (id === scanId.current) setBusy(false);
    }
  }

  function refreshStudio() {
    return runScan(async (id) => {
      const data = await trpc.scanGallery.query();
      if (id !== scanId.current) return;
      log.info('scan.loaded', { source: 'studio', series: currentSeriesId(), count: data.items.length, skipped: data.skipped, rated: Object.keys(data.notes).length });
      setStudio({ items: data.items, skipped: data.skipped });
      setNotes(data.notes);
      setSource('studio');
    });
  }

  function useFolder(data: FolderScan) {
    keepFolder(data);
    setFolder(data);
    setHandle(data.handle);
    setSource('folder');
    setCharacter('');
    setTag('');
  }

  function readFolder(pick: boolean) {
    const choose = (window as Window & { showDirectoryPicker?: (opts: { mode: 'read' }) => Promise<GalleryDirectory> }).showDirectoryPicker;
    if ((pick && !choose) || (!pick && !handle)) {
      picker.current?.click();
      return;
    }
    void runScan(async (id) => {
      let dir: GalleryDirectory;
      if (pick) {
        try {
          dir = await choose!.call(window, { mode: 'read' });
        } catch (e) {
          if (e instanceof DOMException && (e.name === 'SecurityError' || e.name === 'NotAllowedError')) {
            picker.current?.click();
            return;
          }
          throw e;
        }
      } else {
        dir = handle!;
        if ((await dir.requestPermission()) !== 'granted') throw Error('The studio was not allowed to read that folder. Choose it again to reconnect.');
      }
      const data = await scanFolder(dir);
      if (id !== scanId.current) return;
      log.info('folder.opened', { source: pick ? 'picker' : 'remembered', count: data.items.length, skipped: data.skipped });
      useFolder(data);
      await rememberedFolder(dir).catch((err: unknown) => log.warn('folder.remember.failed', undefined, err));
    });
  }

  // Everything in the chosen place, before the filters
  const fromFolder = source === 'folder';
  const all = useMemo(() => (fromFolder ? (folder?.items ?? []) : studio.items).map((item) => toRow(item, fromFolder, notes)), [fromFolder, folder, studio.items, notes]);
  const inScope = useMemo(() => (fromFolder || prefs.everySeries ? all : all.filter((r) => r.item.origin?.seriesId === seriesId)), [all, fromFolder, prefs.everySeries, seriesId]);
  const working = inScope.filter((r) => r.item.origin?.working).length;
  const shown = useMemo(() => (prefs.showWorking ? inScope : inScope.filter((r) => !r.item.origin?.working)), [inScope, prefs.showWorking]);

  // The choices each filter offers come from what is there
  const kindCounts = useMemo(() => {
    const c: Partial<Record<KindFilter, number>> = { props: PROP_LIBRARY.length - 1 + STAGE_PROP_KINDS.length };
    for (const r of shown) {
      c[r.item.kind] = (c[r.item.kind] ?? 0) + 1;
      if (isVoiceRow(r)) c.voices = (c.voices ?? 0) + 1;
    }
    return c;
  }, [shown]);
  const characters = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number }>();
    for (const r of shown) {
      const o = r.item.origin;
      if (!o?.characterId) continue;
      const c = m.get(o.characterId) ?? { id: o.characterId, name: o.characterName ?? o.characterId, count: 0 };
      c.count++;
      m.set(o.characterId, c);
    }
    return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [shown]);
  // The scenes the files belong to, listed by name (the story order is not sent with the files)
  const scenes = useMemo(() => {
    const m = new Map<string, { id: string; name: string; count: number }>();
    for (const r of shown) {
      const o = r.item.origin;
      if (!o?.sceneId) continue;
      const name = [o.episodeTitle, o.sceneTitle].filter(Boolean).join(', ') || o.placeText || 'A scene';
      const c = m.get(o.sceneId) ?? { id: o.sceneId, name, count: 0 };
      c.count++;
      m.set(o.sceneId, c);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [shown]);
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of shown) for (const t of r.notes?.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t, n]) => ({ tag: t, count: n }));
  }, [shown]);
  const allTags = useMemo(() => [...new Set(Object.values(notes).flatMap((n) => n.tags))].sort(), [notes]);

  const rows = useMemo(() => {
    const term = query.trim().toLowerCase();
    const list = shown.filter((r) => {
      if (
        prefs.kind === 'voices'
          ? !isVoiceRow(r)
          : prefs.kind === 'props'
            ? !isPropRow(r)
            : prefs.kind && r.item.kind !== prefs.kind
      )
        return false;
      if (character && r.item.origin?.characterId !== character) return false;
      if (tag && !r.notes?.tags.includes(tag)) return false;
      if (scene && r.item.origin?.sceneId !== scene) return false;
      const stars = r.notes?.rating ?? 0;
      if (prefs.rating === -1 ? stars > 0 : stars < prefs.rating) return false;
      if (!term) return true;
      const o = r.item.origin;
      return [r.item.path, r.title, r.what, o?.characterName, o?.shotTitle, o?.placeText, o?.sceneTitle, o?.episodeTitle, o?.prompt, o?.model, r.notes?.note, ...(r.notes?.tags ?? [])].some((s) => s?.toLowerCase().includes(term));
    });
    const by: Record<Sort, (a: Row, b: Row) => number> = {
      newest: (a, b) => b.when - a.when,
      oldest: (a, b) => a.when - b.when,
      rating: (a, b) => (b.notes?.rating ?? 0) - (a.notes?.rating ?? 0) || b.when - a.when,
      name: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }),
      largest: (a, b) => b.item.size - a.item.size,
    };
    return list.sort(by[prefs.sort]);
  }, [shown, query, prefs.kind, prefs.rating, prefs.sort, character, tag, scene]);

  // Newest and oldest read best in days
  const groups = useMemo(() => {
    if (prefs.sort !== 'newest' && prefs.sort !== 'oldest') return [{ day: '', rows }];
    const out: { day: string; rows: Row[] }[] = [];
    for (const r of rows) {
      const day = dayName(r.when);
      if (out.at(-1)?.day !== day) out.push({ day, rows: [] });
      out.at(-1)!.rows.push(r);
    }
    return out;
  }, [rows, prefs.sort]);

  const filtered = Boolean(query.trim() || prefs.kind || prefs.rating || character || tag || scene);
  const clearFilters = () => {
    setQuery('');
    setPref('kind', '');
    setPref('rating', 0);
    setCharacter('');
    setTag('');
    setScene('');
  };

  const rated = rows.filter((r) => r.notes?.rating).length;
  const visible = (r: Row) => prefs.showWorking || !r.item.origin?.working;
  const otherSeries = !fromFolder && !prefs.everySeries ? all.filter(visible).length - shown.length : 0;

  /** Keeps a change to one file's rating, note or tags, showing it at once. */
  const saveNote = useCallback(async (key: string, patch: Partial<Pick<GalleryNote, 'rating' | 'note' | 'tags'>>) => {
    let before: GalleryNote | undefined;
    setNotes((n) => {
      before = n[key];
      return { ...n, [key]: { ...(n[key] ?? NO_NOTES), ...patch, updatedAt: Date.now() } };
    });
    try {
      const saved = await trpc.galleryNote.mutate({ path: key, ...patch });
      log.info('note.saved', { path: key, field: Object.keys(patch).join(',') });
      setNotes((n) => ({ ...n, [key]: saved }));
    } catch (err) {
      log.error('note.save.failed', err, { path: key, field: Object.keys(patch).join(',') });
      setNotes((n) => {
        const next = { ...n };
        if (before) next[key] = before;
        else delete next[key];
        return next;
      });
      throw err;
    }
  }, []);

  const openIndex = openKey ? rows.findIndex((r) => r.key === openKey) : -1;
  const scopeValue = fromFolder ? 'folder' : prefs.everySeries ? 'all' : 'series';

  return (
    <Workspace
      title="gallery"
      actions={
        <div className="gallery-actions">
          <label className="gallery-scope">
            <span className="sr-only">Show files from</span>
            <select
              value={scopeValue}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value;
                setCharacter('');
                setTag('');
                if (v === 'choose') return readFolder(true);
                if (v === 'folder') return folder ? setSource('folder') : readFolder(false);
                setPref('everySeries', v === 'all');
                if (fromFolder) void refreshStudio();
              }}
            >
              <option value="series">{seriesName}</option>
              <option value="all">Every series</option>
              {(folder || handle) && <option value="folder">Folder: {folder?.name ?? handle?.name}</option>}
              <option value="choose">Open a folder on this computer…</option>
            </select>
          </label>
          <button type="button" className="icon-btn" disabled={busy} aria-label="Look for new files" title="Look for new files" onClick={() => (fromFolder ? readFolder(false) : void refreshStudio())}>
            <RefreshCw size={16} className={busy ? 'gallery-spin' : ''} />
          </button>
        </div>
      }
    >
      <input
        type="file"
        hidden
        multiple
        ref={picker}
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          if (e.target.files?.length) {
            setError('');
            useFolder(scanFiles(e.target.files));
          }
          e.target.value = '';
        }}
      />

      {(shown.length > 0 || filtered) && (
      <div className="gallery-filters">
        <div className="gallery-filter-line">
          <label className="gallery-search">
            <Search size={15} aria-hidden="true" />
            <span className="sr-only">Search</span>
            <input type="search" placeholder="Search titles, prompts, scenes, notes and tags" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="seg gallery-kinds" role="radiogroup" aria-label="Kind of file">
            <button type="button" role="radio" aria-checked={!prefs.kind} onClick={() => setPref('kind', '')}>
              All <span>{shown.length}</span>
            </button>
            {KIND_ORDER.filter((k) => kindCounts[k] || prefs.kind === k).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={prefs.kind === k}
                onClick={() => {
                  const next = prefs.kind === k ? '' : k;
                  if (next === 'props') setOpenKey(null);
                  setPref('kind', next);
                }}
              >
                {k === 'voices' ? 'Voices' : k === 'props' ? 'Props' : KINDS[k].name} <span>{kindCounts[k] ?? 0}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="gallery-filter-line">
          {characters.length > 0 && (
            <div className="gallery-people" role="radiogroup" aria-label="Character">
              {characters.map((c) => (
                <button key={c.id} type="button" role="radio" aria-checked={character === c.id} className="gallery-chip" onClick={() => setCharacter(character === c.id ? '' : c.id)}>
                  <Portrait id={c.id} name={c.name} size={22} />
                  {c.name}
                  <span>{c.count}</span>
                </button>
              ))}
            </div>
          )}
          {tags.length > 0 && (
            <div className="gallery-tags" role="radiogroup" aria-label="Tag">
              {tags.slice(0, 12).map((t) => (
                <button key={t.tag} type="button" role="radio" aria-checked={tag === t.tag} className="gallery-chip gallery-tag" onClick={() => setTag(tag === t.tag ? '' : t.tag)}>
                  {t.tag}
                  <span>{t.count}</span>
                </button>
              ))}
            </div>
          )}
          <div className="gallery-sorts">
            {(scenes.length > 1 || scene) && (
              <label>
                <span className="sr-only">Scene</span>
                <select value={scene} onChange={(e) => setScene(e.target.value)}>
                  <option value="">Every scene</option>
                  {scenes.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name} ({sc.count})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              <span className="sr-only">Rating</span>
              <select value={prefs.rating} onChange={(e) => setPref('rating', Number(e.target.value) as RatingFilter)}>
                {RATINGS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">Order</span>
              <select value={prefs.sort} onChange={(e) => setPref('sort', e.target.value as Sort)}>
                {SORTS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </div>
      )}

      {error && (
        <p role="alert" className="notice notice-error gallery-error">
          {error}
        </p>
      )}

      {prefs.kind === 'props' ? (
        <Prop3DGallery query={query} />
      ) : (
      <>
      <p className="gallery-count" role="status" hidden={!busy && rows.length === 0 && !filtered}>
        {busy ? (
          'Looking for files'
        ) : (
          <>
            {rows.length === 1 ? '1 file' : `${rows.length} files`}
            {rated > 0 && `, ${rated} rated`}.
            {working > 0 && (
              <>
                {' '}
                {prefs.showWorking ? 'Including' : 'Leaving out'} {working === 1 ? '1 still' : `${working} stills`} taken from takes and guides.{' '}
                <button type="button" className="gallery-link" onClick={() => setPref('showWorking', !prefs.showWorking)}>
                  {prefs.showWorking ? 'Leave them out' : 'Show them'}
                </button>
              </>
            )}
            {filtered && (
              <>
                {' '}
                <button type="button" className="gallery-link" onClick={clearFilters}>
                  Clear the filters
                </button>
              </>
            )}
            {(fromFolder ? folder?.skipped : studio.skipped) ? ` ${fromFolder ? folder?.skipped : studio.skipped} could not be read.` : ''}
          </>
        )}
      </p>

      {rows.length > 0 ? (
        groups.map((g) => (
          <section key={g.day || 'all'} className="gallery-group" aria-label={g.day || undefined}>
            {g.day && <h2 className="gallery-day">{g.day}</h2>}
            <div className="gallery-grid">
              {g.rows.map((r) => (
                <Card key={r.key + r.item.modified} row={r} showDay={!g.day} open={() => setOpenKey(r.key)} />
              ))}
            </div>
          </section>
        ))
      ) : !busy && !error ? (
        <div className="gallery-empty">
          {filtered ? (
            <>
              <p>Nothing matches these filters.</p>
              <button type="button" className="btn" onClick={clearFilters}>
                Clear the filters
              </button>
            </>
          ) : otherSeries > 0 ? (
            <>
              <p>
                Nothing from {seriesName} yet. Reference sheets, takes and sound made for this series appear here. {otherSeries === 1 ? '1 file belongs' : `${otherSeries} files belong`} to
                other series.
              </p>
              <button type="button" className="btn" onClick={() => setPref('everySeries', true)}>
                Show every series
              </button>
            </>
          ) : (
            <p>No pictures, video, sound or text here yet. Reference sheets, takes and sound appear here as they are made.</p>
          )}
        </div>
      ) : null}
      </>
      )}

      {openIndex >= 0 && (
        <Viewer
          row={rows[openIndex]}
          position={`${openIndex + 1} of ${rows.length}`}
          allTags={allTags}
          onPrev={openIndex > 0 ? () => setOpenKey(rows[openIndex - 1].key) : undefined}
          onNext={openIndex < rows.length - 1 ? () => setOpenKey(rows[openIndex + 1].key) : undefined}
          onSave={saveNote}
          onClose={() => setOpenKey(null)}
        />
      )}
    </Workspace>
  );
}

// ---------------------------------------------------------------- looking at one file

const Viewer: React.FC<{
  row: Row;
  position: string;
  allTags: string[];
  onPrev?: () => void;
  onNext?: () => void;
  onSave: (key: string, patch: Partial<Pick<GalleryNote, 'rating' | 'note' | 'tags'>>) => Promise<void>;
  onClose: () => void;
}> = ({ row, position, allTags, onPrev, onNext, onSave, onClose }) => {
  const { item } = row;
  const notes = row.notes ?? NO_NOTES;
  const origin = item.origin;
  const dialog = useRef<HTMLDialogElement>(null);
  const url = useAssetUrl(item);
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const [measure, setMeasure] = useState<{ w?: number; h?: number; sec?: number }>({});
  const [note, setNote] = useState(notes.note);
  const [noteState, setNoteState] = useState<'saving' | 'saved' | null>(null);
  const [tagDraft, setTagDraft] = useState('');
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState<'path' | 'prompt' | 'settings' | null>(null);
  const [importing, setImporting] = useState(false);
  const [recipe, setRecipe] = useState<AudioRecipe | null>(null);
  useEffect(() => {
    let active = true;
    setRecipe(null);
    if (item.kind === 'audio' && /\.wav$/i.test(item.path)) {
      const request = item.file ? readAudioRecipe(item.file) : trpc.audioGenerationSettings.query({path:item.path});
      request.then(value => { if (active) setRecipe(value); }).catch(err => log.warn('audio.settings.unreadable', {path:item.path}, err));
    }
    return () => { active = false; };
  }, [item.file, item.path, item.kind]);
  const noteTimer = useRef(0);
  const ids = useId();

  useEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
    return () => el.close();
  }, []);

  // A new file: start afresh
  useEffect(() => {
    setFailed(false);
    setMeasure({});
    setText('');
    setNote(row.notes?.note ?? '');
    setNoteState(null);
    setTagDraft('');
    setProblem('');
    setCopied(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.key]);

  useEffect(() => {
    if (item.kind !== 'text') return;
    let active = true;
    (async () => {
      if (item.file) return item.file.slice(0, 65536).text();
      if (!item.size) return '';
      const response = await fetch(item.url!, { headers: { Range: 'bytes=0-65535' } });
      if (!response.ok) throw Error();
      return response.text();
    })()
      .then((s) => active && setText(s))
      .catch((err: unknown) => {
        log.error('text.load.failed', err, { path: item.path });
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [item]);

  const save = (patch: Partial<Pick<GalleryNote, 'rating' | 'note' | 'tags'>>) =>
    onSave(row.key, patch).catch((err: unknown) => setProblem(err instanceof Error && err.message && !err.message.startsWith('[') ? err.message : 'The change could not be saved. Try again.'));

  const flushNote = (value = note) => {
    window.clearTimeout(noteTimer.current);
    if (value.trim() === (row.notes?.note ?? '')) return;
    setNoteState('saving');
    void save({ note: value }).then(() => setNoteState('saved'));
  };
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  const addTag = (raw: string) => {
    const t = raw.trim().toLowerCase();
    setTagDraft('');
    if (!t || notes.tags.includes(t)) return;
    void save({ tags: [...notes.tags, t] });
  };

  const copy = async (what: 'path' | 'prompt' | 'settings', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      window.setTimeout(() => setCopied(null), 1800);
    } catch (err) {
      log.warn('copy.failed', { what }, err);
      setProblem('The clipboard could not be reached. Select the text and copy it instead.');
    }
  };

  // Arrow keys move between files and number keys rate, unless a field has the keys
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    const typing = (e.target as HTMLElement).closest('input, textarea, select');
    if (typing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft' && onPrev) {
      e.preventDefault();
      flushNote();
      onPrev();
    } else if (e.key === 'ArrowRight' && onNext) {
      e.preventDefault();
      flushNote();
      onNext();
    } else if (/^[0-5]$/.test(e.key)) {
      e.preventDefault();
      void save({ rating: Number(e.key) });
    }
  };

  const close = () => {
    flushNote();
    onClose();
  };

  const facts: [string, React.ReactNode][] = [];
  if (item.kind === 'audio' && origin?.model) {
    facts.push([origin.what === 'Dialogue' ? 'Voice source' : 'Audio source', origin.model]);
  }
  if (origin?.costUsd !== undefined) {
    facts.push(['Cost', origin.costUsd === 0 ? '$0.00 (local)' : formatUsd(origin.costUsd)]);
  }
  if (origin?.characterId)
    facts.push([
      'Character',
      <span className="gallery-person" key="c">
        <Portrait id={origin.characterId} name={origin.characterName} size={22} />
        {origin.characterName ?? origin.characterId}
      </span>,
    ]);
  if (origin?.placeText) {
    const where = [origin.episodeTitle, origin.sceneTitle].filter(Boolean).join(', ');
    facts.push([
      'In the story',
      <span key="p" className="gallery-place-fact">
        {origin.sceneId ? (
          <a className="gallery-link" href={pageHref(`scenes/${encodeURIComponent(origin.sceneId)}`)} onClick={() => log.info('scene.opened', { sceneId: origin.sceneId, from: 'viewer' })}>
            {origin.placeText}
          </a>
        ) : (
          origin.placeText
        )}
        {where && <small>{where}</small>}
      </span>,
    ]);
  }
  if (origin?.shotTitle) facts.push(['Shot', origin.shotTitle]);
  if (origin?.seriesName) facts.push(['Series', origin.seriesName]);
  if (origin?.model) facts.push(['Made with', origin.model]);
  if (origin?.detail) facts.push(['Details', origin.detail]);
  facts.push(['Made', `${dayName(row.when)} at ${timeOf(row.when)}`]);
  if (measure.w && measure.h) facts.push(['Size', `${measure.w} by ${measure.h} pixels`]);
  if (measure.sec && Number.isFinite(measure.sec)) facts.push(['Length', clock(measure.sec)]);
  facts.push(['File', `${KINDS[item.kind].one}, ${bytes(item.size)}`]);

  return (
    <dialog className="gallery-viewer" ref={dialog} aria-labelledby={`${ids}-title`} onCancel={(e) => (e.preventDefault(), close())} onKeyDown={onKeyDown}>
      <div className="gallery-stage" onClick={(e) => e.target === e.currentTarget && close()}>
        {failed ? (
          <p className="gallery-stage-note">This file could not be shown. It may have moved, or it uses a format this browser cannot play.</p>
        ) : (
          <>
            {url && item.kind === 'image' && (
              <img src={url} alt={row.title} onLoad={(e) => setMeasure({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} />
            )}
            {url && item.kind === 'video' && (
              <ReviewVideo
                key={url}
                src={url}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => setMeasure({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight, sec: e.currentTarget.duration })}
                path={item.file?undefined:item.path} failed={() => setFailed(true)}
              />
            )}
            {url && item.kind === 'audio' && (
              <div className="gallery-sound">
                <AudioLines size={54} aria-hidden="true" />
                <audio key={url} src={url} controls preload="metadata" onLoadedMetadata={(e) => setMeasure({ sec: e.currentTarget.duration })} onError={() => setFailed(true)} />
              </div>
            )}
            {item.kind === 'text' && (
              <div className="gallery-text">
                <pre>{text}</pre>
                {item.size > 65536 && <small>Showing the first 64 KB.</small>}
              </div>
            )}
          </>
        )}
        {onPrev && (
          <button
            type="button"
            className="gallery-step gallery-step-prev"
            aria-label="Previous file"
            onClick={() => {
              flushNote();
              onPrev();
            }}
          >
            <ChevronLeft size={22} />
          </button>
        )}
        {onNext && (
          <button
            type="button"
            className="gallery-step gallery-step-next"
            aria-label="Next file"
            onClick={() => {
              flushNote();
              onNext();
            }}
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>

      <aside className="gallery-rail">
        <header className="gallery-rail-head">
          <div>
            <h2 id={`${ids}-title`}>{row.title}</h2>
            <p>{[sayWhat(row), position].filter(Boolean).join('. ')}</p>
          </div>
          <button type="button" className="icon-btn" autoFocus onClick={close} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="gallery-rail-block">
          <div className="gallery-rating">
            <Stars value={notes.rating} size={20} onRate={(rating) => void save({ rating })} label="Your rating" />
            <span>{notes.rating ? `${notes.rating} of 5` : 'Not rated'}</span>
          </div>

          <div className="gallery-tag-edit">
            {notes.tags.map((t) => (
              <span key={t} className="gallery-chip gallery-tag">
                {t}
                <button type="button" aria-label={`Remove the tag ${t}`} onClick={() => void save({ tags: notes.tags.filter((x) => x !== t) })}>
                  <X size={12} />
                </button>
              </span>
            ))}
            <input
              aria-label="Add a tag"
              placeholder={notes.tags.length ? 'Add a tag' : 'Add a tag, such as keeper'}
              list={`${ids}-tags`}
              value={tagDraft}
              maxLength={32}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addTag(tagDraft);
                } else if (e.key === 'Backspace' && !tagDraft && notes.tags.length) {
                  void save({ tags: notes.tags.slice(0, -1) });
                }
              }}
              onBlur={() => tagDraft && addTag(tagDraft)}
            />
            <datalist id={`${ids}-tags`}>
              {allTags
                .filter((t) => !notes.tags.includes(t))
                .map((t) => (
                  <option key={t} value={t} />
                ))}
            </datalist>
          </div>

          <label className="gallery-note">
            <span>
              Note
              <small role="status">{noteState === 'saving' ? 'Saving' : noteState === 'saved' ? 'Saved' : ''}</small>
            </span>
            <textarea
              rows={3}
              value={note}
              placeholder="What works, what to fix, what to try next"
              onChange={(e) => {
                const v = e.target.value;
                setNote(v);
                setNoteState(null);
                window.clearTimeout(noteTimer.current);
                noteTimer.current = window.setTimeout(() => flushNote(v), 800);
              }}
              onBlur={() => flushNote()}
            />
          </label>
          {problem && (
            <p className="notice notice-error" role="alert">
              {problem}
            </p>
          )}
        </div>

        <dl className="gallery-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          <div>
            <dt>Where</dt>
            <dd className="gallery-path">
              <span title={item.path}>{folderName(item.path)}/</span>
              {fileName(item.path)}
            </dd>
          </div>
        </dl>

        {recipe && (
          <details className="gallery-prompt">
            <summary>Generation settings</summary>
            <p>{recipe.prompt}</p>
            <dl className="gallery-facts">
              {Object.entries(recipe).filter(([key,value]) => key !== 'schema' && key !== 'prompt' && value !== '').map(([key,value]) => (
                <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <button type="button" className="btn btn-quiet" onClick={() => void copy('settings', JSON.stringify(recipe, null, 2))}>
              {copied === 'settings' ? 'Copied' : 'Copy generation settings'}
            </button>
          </details>
        )}
        {origin?.prompt && (
          <details className="gallery-prompt">
            <summary>{item.kind === 'audio' && origin.what === 'Dialogue' ? 'The line' : 'The prompt'}</summary>
            <p>{origin.prompt}</p>
            <button type="button" className="btn btn-quiet" onClick={() => void copy('prompt', origin.prompt!)}>
              {copied === 'prompt' ? <Check size={14} /> : <Copy size={14} />} {copied === 'prompt' ? 'Copied' : 'Copy the prompt'}
            </button>
          </details>
        )}

        <div className="gallery-rail-actions">
          {item.kind === 'video' && (
            <button
              type="button"
              className="btn primary"
              disabled={importing}
              onClick={async () => {
                setImporting(true);
                try {
                  const p = item.file ? (await importVideo(item.file)).path : item.path;
                  log.info('video.opened.editor', { path: p, fromFolder: !!item.file });
                  if (dialog.current?.open) navigate('editor?source=' + encodeURIComponent(p));
                } catch (e) {
                  log.error('video.editor.failed', e, { path: item.path, fromFolder: !!item.file });
                  setProblem(e instanceof Error ? e.message : 'The video could not be opened in the editor.');
                } finally {
                  setImporting(false);
                }
              }}
            >
              <Film size={15} /> {importing ? 'Opening' : 'Open in the video editor'}
            </button>
          )}
          {!item.file && (
            <button type="button" className="btn" onClick={() => void copy('path', item.path)}>
              {copied === 'path' ? <Check size={15} /> : <Copy size={15} />} {copied === 'path' ? 'Copied' : 'Copy where it is'}
            </button>
          )}
          {url && (
            <a className="btn btn-quiet" href={url} target="_blank" rel="noreferrer">
              <ExternalLink size={15} /> Open on its own
            </a>
          )}
        </div>

        <p className="gallery-keys">Arrow keys move between files. Number keys 1 to 5 rate, 0 clears.</p>
      </aside>
    </dialog>
  );
};
