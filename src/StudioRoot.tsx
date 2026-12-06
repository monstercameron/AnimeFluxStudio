import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App } from './App';
import { currentSeriesId, enterSeries, onShotEntered, trpc } from './core/sqliteClient';
import { resetPortraits } from './studio/Portrait';
import { SeriesMenu, type SeriesState } from './studio/SeriesMenu';
import { SeriesContext } from './studio/seriesContext';
import { createClientLogger } from './core/clientLog';
import { currentRoute } from './studio/router';

const log = createClientLogger('studio');

/**
 * Picks the series the window works in, then builds the whole studio for it. Switching series
 * builds the studio again from nothing, so no page can hold on to the last series' cast, story
 * or shot.
 */
export const StudioRoot: React.FC = () => {
  const [state, setState] = useState<SeriesState | null>(null);
  const [failed, setFailed] = useState(false);
  // Changes whenever what the pages show may differ: a switch, or a change to what is shared
  const [build, setBuild] = useState(0);

  const load = useCallback(async () => {
    const next = await trpc.series.list.query();
    setState(next);
    return next;
  }, []);

  useEffect(() => {
    let alive = true;
    load()
      .then(async (next) => {
        // This window keeps the series it was last in; a new window opens where the studio last was
        const linked = new URLSearchParams(location.search).get('series');
        const wanted = next.series.find((s) => s.id === linked) ?? next.series.find((s) => s.id === currentSeriesId()) ?? next.series.find((s) => s.id === next.active.seriesId) ?? next.series[0];
        // ...and the shot it was last working on in that series
        if (wanted) await enterSeries(wanted.id, wanted.shotId);
        if (!alive) return;
        void resetPortraits();
        setBuild((b) => b + 1);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        log.error('series.list.failed', err);
        // The server is away: open the studio as it was, it says so itself
        setFailed(true);
        setBuild((b) => b + 1);
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const rebuild = useCallback(() => {
    log.debug('studio.rebuild', { series: currentSeriesId() });
    void resetPortraits();
    setBuild((b) => b + 1);
  }, []);

  const switchTo = useCallback(
    (seriesId: string) => {
      void load().then(async (next) => {
        const target = next.series.find((s) => s.id === seriesId);
        if (!target) return;
        const url=new URL(location.href);
        if(url.searchParams.has('series'))url.searchParams.set('series',target.id);
        // A cut, frame or source belongs to the series it was picked in: on the editor page, drop them
        if(currentRoute().page==='editor')for(const name of ['cut','frame','source'])url.searchParams.delete(name);
        history.replaceState(history.state,'',url);
        await enterSeries(target.id, target.shotId);
        // A new window, or an agent that connects now, starts where the person last was
        void trpc.series.setActive.mutate({ seriesId: target.id }).catch((err: unknown) => log.warn('series.active.failed', { seriesId: target.id }, err));
        rebuild();
      });
    },
    [load, rebuild]
  );

  // Another shot of the same series: every page loads it from scratch, as after a series switch
  useEffect(() => onShotEntered(() => rebuild()), [rebuild]);

  // Another window or an agent may add a series or change what is shared: keep the menu current
  useEffect(() => {
    const onFocus = () => void load().catch((err: unknown) => log.warn('series.refresh.failed', undefined, err));
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const seriesId = currentSeriesId();
  const seriesContext = useMemo(
    () => ({ currentId: seriesId, names: Object.fromEntries((state?.series ?? []).map((s) => [s.id, s.name])) }),
    [seriesId, state]
  );

  if (build === 0) return <div className="app app-loading" aria-busy="true" />;

  const current = state?.series.find((s) => s.id === currentSeriesId());
  const menu =
    state && current && !failed ? (
      <SeriesMenu state={state} current={current} onSwitch={switchTo} onChanged={async () => void (await load())} onApply={rebuild} />
    ) : null;

  return (
    <SeriesContext.Provider value={seriesContext}>
      <App key={`${currentSeriesId()}:${build}`} seriesMenu={menu} />
    </SeriesContext.Provider>
  );
};
