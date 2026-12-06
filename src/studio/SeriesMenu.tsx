import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronsUpDown, Plus } from 'lucide-react';
import { trpc } from '../core/sqliteClient';
import { Popover } from './stage/Popover';
import { createClientLogger } from '../core/clientLog';

const log = createClientLogger('series');

export type SeriesState = Awaited<ReturnType<typeof trpc.series.list.query>>;
export type SeriesInfo = SeriesState['series'][number];
type ShareKind = keyof SeriesInfo['share'];

interface SeriesMenuProps {
  state: SeriesState;
  current: SeriesInfo;
  /** Go to another series. */
  onSwitch: (seriesId: string) => void;
  /** The list of series changed (a new one, a name, what is shared): load it again. */
  onChanged: () => Promise<void>;
  /** The menu closed after a change that alters what the pages show. */
  onApply: () => void;
}

const SHARES: Array<{ kind: ShareKind; label: string; what: string }> = [
  { kind: 'cast', label: 'Cast', what: 'Characters, their art and their voices' },
  { kind: 'world', label: 'World bible', what: 'Places, powers, history and backstories' },
  { kind: 'timeline', label: 'World timeline', what: 'The events both stories hang from' },
];

const ALONE = '';
const NEW_UNIVERSE = '+new';

const message = (err: unknown) => (err instanceof Error ? err.message : 'That did not work. Try again.');

/** The series this window is in, and the way to another one. Sits beside the studio's name. */
export const SeriesMenu: React.FC<SeriesMenuProps> = ({ state, current, onSwitch, onChanged, onApply }) => (
  <Popover
    label={`Series: ${current.name}. Switch series`}
    tip="Switch series"
    align="start"
    triggerClassName="series-trigger"
    trigger={
      <>
        <span>{current.name}</span>
        <ChevronsUpDown size={14} aria-hidden="true" />
      </>
    }
    panelClassName="series-panel"
  >
    {(close) => <SeriesPanel state={state} current={current} onSwitch={onSwitch} onChanged={onChanged} onApply={onApply} close={close} />}
  </Popover>
);

const SeriesPanel: React.FC<SeriesMenuProps & { close: () => void }> = ({ state, current, onSwitch, onChanged, onApply, close }) => {
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [name, setName] = useState(current.name);
  const [namingUniverse, setNamingUniverse] = useState(false);
  const [universeName, setUniverseName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changedRef = useRef(false);
  const applyRef = useRef(onApply);
  applyRef.current = onApply;

  // What the pages show may have changed: rebuild them once the menu is out of the way
  useEffect(
    () => () => {
      if (changedRef.current) applyRef.current();
    },
    []
  );

  useEffect(() => setName(current.name), [current.name]);

  const switchTo = (seriesId: string) => {
    log.info('series.switched', { from: current.id, to: seriesId });
    onSwitch(seriesId);
  };

  /** Runs one change, then reloads the list. `shows` marks changes that alter what the pages show. */
  const run = async (event: string, data: Record<string, unknown>, work: () => Promise<unknown>, shows = false) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      log.info(event, data);
      if (shows) changedRef.current = true;
      await onChanged();
      return true;
    } catch (err) {
      log.error(event + '.failed', err, data);
      setError(message(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const made = await trpc.series.create.mutate({ name: newName });
      log.info('series.created', { seriesId: made.id, from: current.id });
      await onChanged();
      close();
      switchTo(made.id);
    } catch (err) {
      log.error('series.create.failed', err, { from: current.id });
      setError(message(err));
      setBusy(false);
    }
  };

  const rename = () => {
    const next = name.trim();
    if (!next || next === current.name) {
      setName(current.name);
      return;
    }
    void run('series.renamed', { seriesId: current.id }, () => trpc.series.rename.mutate({ seriesId: current.id, name: next })).then((ok) => {
      if (!ok) setName(current.name);
    });
  };

  const chooseUniverse = (value: string) => {
    if (value === NEW_UNIVERSE) {
      setNamingUniverse(true);
      return;
    }
    setNamingUniverse(false);
    void run('series.universe.changed', { seriesId: current.id, universeId: value === ALONE ? null : value }, () => trpc.series.setUniverse.mutate({ seriesId: current.id, universe: value === ALONE ? null : { id: value } }), true);
  };

  const createUniverse = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await run('series.universe.created', { seriesId: current.id }, () => trpc.series.setUniverse.mutate({ seriesId: current.id, universe: { name: universeName } }), true);
    if (ok) {
      setNamingUniverse(false);
      setUniverseName('');
    }
  };

  const others = state.series.filter((s) => s.universeId && s.universeId === current.universeId && s.id !== current.id);

  return (
    <div className="series-menu">
      <div className="menu-title">Series</div>
      <ul className="series-list" aria-label="Series">
        {state.series.map((s) => {
          const here = s.id === current.id;
          return (
            <li key={s.id}>
              <button
                className="series-item"
                aria-current={here ? 'true' : undefined}
                disabled={busy}
                onClick={() => {
                  close();
                  if (!here) switchTo(s.id);
                }}
              >
                <span className="series-item-name">{s.name}</span>
                <small>{s.universeName ? `In ${s.universeName}` : 'On its own'}</small>
                {here && <Check size={15} aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>

      {adding ? (
        <form className="series-add" onSubmit={create}>
          <label className="field">
            <span>Name of the new series</span>
            <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus maxLength={80} />
          </label>
          <div className="series-add-actions">
            <button type="submit" className="btn primary" disabled={busy || !newName.trim()}>
              Create series
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
          <p className="menu-note">It starts empty: its own cast, world bible, story and stage. Nothing carries over.</p>
        </form>
      ) : (
        <button className="btn btn-quiet series-new" onClick={() => setAdding(true)}>
          <Plus size={14} /> New series
        </button>
      )}

      <div className="series-settings">
        <div className="menu-title">This series</div>
        <label className="field">
          <span>Name</span>
          <input
            type="text"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </label>

        <label className="field">
          <span>Shared universe</span>
          <select value={namingUniverse ? NEW_UNIVERSE : (current.universeId ?? ALONE)} disabled={busy} onChange={(e) => chooseUniverse(e.target.value)}>
            <option value={ALONE}>None, this series stands alone</option>
            {state.universes.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
            <option value={NEW_UNIVERSE}>New shared universe…</option>
          </select>
        </label>

        {namingUniverse && (
          <form className="series-add" onSubmit={createUniverse}>
            <label className="field">
              <span>Name of the shared universe</span>
              <input type="text" value={universeName} onChange={(e) => setUniverseName(e.target.value)} autoFocus maxLength={80} />
            </label>
            <div className="series-add-actions">
              <button type="submit" className="btn primary" disabled={busy || !universeName.trim()}>
                Create and join
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setNamingUniverse(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {current.universeId && !namingUniverse ? (
          <fieldset className="series-shares" disabled={busy}>
            <legend>
              {others.length
                ? `Share with ${others.map((o) => o.name).join(', ')}`
                : `No other series is in ${current.universeName} yet. What is switched on here is shared as soon as one joins.`}
            </legend>
            {SHARES.map(({ kind, label, what }) => (
              <label key={kind} className="series-share">
                <input
                  type="checkbox"
                  checked={current.share[kind]}
                  onChange={(e) => void run('series.sharing.changed', { seriesId: current.id, kind, on: e.target.checked }, () => trpc.series.setSharing.mutate({ seriesId: current.id, [kind]: e.target.checked }), true)}
                />
                <span>
                  {label}
                  <small>
                    {current.share[kind] && others.length > 0 && current.sharedWith[kind].length === 0
                      ? 'On here, but switched off in the other series'
                      : what}
                  </small>
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          !namingUniverse && (
            <p className="menu-note">
              Nothing in this series is seen by any other. Put two series in the same shared universe to let them share a cast, a world bible or a timeline.
            </p>
          )
        )}
      </div>

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
