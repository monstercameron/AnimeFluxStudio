// Shot list: the whole story as the requests the video model would be sent, for review before any spend.
// Every shot is listed in story order with its passes, and each pass with its camera cuts, spoken lines,
// reference pictures, prompt and price, and plays what has been made of it: its takes, and the guide they
// were painted over. Passes with no finished take are marked and gathered at the top as the clips still
// needed. The page reads; it has no button that sends or generates anything.
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { createClientLogger } from '../../core/clientLog';
import {
  BREAKDOWN_RESOLUTIONS,
  breakdownMarkdown,
  clockTime,
  tierName,
  type BreakdownEpisode,
  type BreakdownPass,
  type BreakdownResolution,
  type BreakdownShot,
  type BreakdownTake,
} from '../../core/shotBreakdown';
import { formatUsd } from '../../core/videoPricing';
import { enterShot } from '../../core/sqliteClient';
import { Portrait } from '../Portrait';
import { href as pageHref, navigate } from '../router';
import { useShotBreakdown } from '../scenes/useScenes';
import { SeriesContext } from '../seriesContext';
import './shotList.css';

const log = createClientLogger('shotlist');

/** Which price the rows show: the size each shot is set to, or one size for every shot. */
type PriceAt = 'set' | BreakdownResolution;
const PRICE_KEY = 'anime-bones:shotlist:price';
const PRICE_CHOICES: Array<{ id: PriceAt; label: string }> = [
  { id: 'set', label: 'As set' },
  ...BREAKDOWN_RESOLUTIONS.map((r) => ({ id: r as PriceAt, label: r })),
];

function storedPrice(): PriceAt {
  try {
    const value = window.localStorage.getItem(PRICE_KEY);
    return PRICE_CHOICES.some((c) => c.id === value) ? (value as PriceAt) : 'set';
  } catch {
    return 'set';
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const shotPrice = (shot: BreakdownShot, at: PriceAt) => (at === 'set' ? shot.estimateUsd : shot.cost[at]);
const passPrice = (shot: BreakdownShot, pass: BreakdownPass, at: PriceAt) => pass.cost[at === 'set' ? shot.resolution : at];
const passName = (pass: BreakdownPass) => (pass.total > 1 ? `Pass ${pass.index} of ${pass.total}` : 'The whole shot');
const whenMade = (at: number) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** What a shot's row says about its clips: how many are still to be made, or what the takes cost. */
function clipsNote(shot: BreakdownShot): string {
  const total = shot.passes.length;
  if (shot.passesNeeded === 0) return `${plural(shot.takes, 'take', 'takes')} · ${formatUsd(shot.spentUsd)} spent`;
  if (total === 1) return 'Clip needed';
  return shot.passesNeeded === total ? `${total} clips needed` : `${shot.passesNeeded} of ${total} clips needed`;
}

/** Copies text and shows a tick for a moment. Says so if the browser refuses. */
function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), 1800);
    } catch (err) {
      log.warn('copy.failed', { key }, err);
      setCopied(null);
    }
  }, []);
  return { copied, copy };
}

export const ShotListPage: React.FC = () => {
  const { breakdown, error, loading, reload } = useShotBreakdown();
  const { currentId, names } = useContext(SeriesContext);
  const [priceAt, setPriceAt] = useState<PriceAt>(storedPrice);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const { copied, copy } = useCopy();

  // Blocking, lines and takes change on other pages: look again when the window is come back to
  useEffect(() => {
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  const choosePrice = (next: PriceAt) => {
    setPriceAt(next);
    try {
      window.localStorage.setItem(PRICE_KEY, next);
    } catch {
      // Private browsing: the choice still holds for this visit
    }
  };

  const shots = useMemo(() => breakdown?.episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots)) ?? [], [breakdown]);
  const allOpen = shots.length > 0 && shots.every((s) => open.has(s.shotId));
  const toggle = (shotId: string, next: boolean) =>
    setOpen((was) => {
      const now = new Set(was);
      if (next) now.add(shotId);
      else now.delete(shotId);
      return now;
    });

  // The clips the film still needs: every pass with no finished take, in story order
  const needed = useMemo(
    () =>
      (breakdown?.episodes ?? []).flatMap((e) =>
        e.scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.passes.filter((p) => p.needed).map((pass) => ({ scene, shot, pass }))))
      ),
    [breakdown]
  );
  const showShot = (shotId: string) => {
    toggle(shotId, true);
    window.requestAnimationFrame(() => document.getElementById(`shot-${shotId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };

  const totals = breakdown?.totals;
  const total = totals ? (priceAt === 'set' ? totals.estimateUsd : totals.cost[priceAt]) : 0;
  const seriesName = names[currentId] ?? 'Shot list';

  return (
    <section className="workspace shotlist" aria-label="Shot list">
      <div className="workspace-inner">
        <header className="workspace-heading">
          <div>
            <h1>Shot list</h1>
            <p className="shotlist-summary" role="status">
              {totals
                ? totals.shots === 0
                  ? 'No shots yet.'
                  : `${plural(totals.shots, 'shot', 'shots')} in ${plural(totals.passes, 'pass', 'passes')}, ${clockTime(totals.runningSec)} running time. Nothing on this page sends anything.`
                : loading
                  ? 'Reading the story'
                  : ''}
            </p>
          </div>
          {totals && totals.shots > 0 && (
            <div className="shotlist-tools">
              <div className="seg" role="radiogroup" aria-label="Price at picture size">
                {PRICE_CHOICES.map((c) => (
                  <button key={c.id} type="button" role="radio" aria-checked={priceAt === c.id} onClick={() => choosePrice(c.id)}>
                    {c.label}
                  </button>
                ))}
              </div>
              <button type="button" className="btn" onClick={() => setOpen(allOpen ? new Set() : new Set(shots.map((s) => s.shotId)))}>
                {allOpen ? 'Close all' : 'Open all'}
              </button>
              <button type="button" className="btn" onClick={() => breakdown && void copy('all', breakdownMarkdown(breakdown, seriesName))}>
                {copied === 'all' ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
                {copied === 'all' ? 'Copied' : 'Copy as text'}
              </button>
            </div>
          )}
        </header>

        {error && <p className="notice shotlist-notice" role="alert">{error}</p>}

        {totals && totals.shots === 0 && (
          <p className="voice-empty shotlist-empty">
            Nothing to list yet. Add a scene on the <a href={pageHref('scenes')}>Scenes</a> page and block its shot on the stage; the
            list then shows what each shot would ask the video model for and what it would cost.
          </p>
        )}

        {totals && totals.shots > 0 && (
          <>
            <dl className="shotlist-totals">
              <div className="shotlist-total shotlist-total-main">
                <dt>One take of everything</dt>
                <dd>{formatUsd(total)}</dd>
                <p>{priceAt === 'set' ? 'at the picture size each shot is set to' : `with every shot at ${priceAt}`}</p>
              </div>
              {BREAKDOWN_RESOLUTIONS.map((r) => (
                <div className="shotlist-total" key={r}>
                  <dt>All at {r}</dt>
                  <dd>{formatUsd(totals.cost[r])}</dd>
                </div>
              ))}
              <div className="shotlist-total">
                <dt>Spent so far</dt>
                <dd>{formatUsd(totals.spentUsd)}</dd>
                <p>
                  {plural(totals.takes, 'finished take', 'finished takes')}
                  {totals.shotsWithoutTake > 0 ? `; ${plural(totals.shotsWithoutTake, 'shot has', 'shots have')} none yet` : ''}
                </p>
              </div>
            </dl>
            <p className="shotlist-fineprint">
              Prices are estimates from the per-second rates the studio keeps for each model. A pass is paid for in whole seconds, and
              every extra take of a pass costs the same again.
            </p>

            <section className="shotlist-needed" aria-labelledby="shotlist-needed-title">
              <header>
                <h2 id="shotlist-needed-title">Clips still needed</h2>
                <p>
                  {needed.length === 0
                    ? `Every pass has a finished take: all ${totals.passes} clips are made.`
                    : `${needed.length} of ${plural(totals.passes, 'clip', 'clips')}, ${totals.neededSec} s of video, ${formatUsd(
                        needed.reduce((n, { shot, pass }) => n + passPrice(shot, pass, priceAt), 0)
                      )} for one take of each.`}
                </p>
              </header>
              {needed.length > 0 && (
                <ol>
                  {needed.map(({ scene, shot, pass }) => (
                    <li key={`${shot.shotId}:${pass.index}`}>
                      <button type="button" onClick={() => showShot(shot.shotId)}>
                        <span className="shotlist-needed-shot">
                          <strong>{shot.title}</strong>
                          <small>{scene.number !== null ? `Scene ${scene.number}: ${scene.title}` : scene.title}</small>
                        </span>
                        <span className="shotlist-needed-pass">
                          {passName(pass)}
                          <small>
                            {clockTime(pass.start)} to {clockTime(pass.end)}
                          </small>
                        </span>
                        <span className="shotlist-needed-what">
                          {pass.billedSec} s · {pass.cuts.length <= 1 ? 'one camera' : `${pass.cuts.length} camera cuts`}
                          <small>
                            {pass.lines.length === 0 ? 'no spoken lines' : plural(pass.lines.length, 'spoken line', 'spoken lines')} ·{' '}
                            {pass.guideUrl ? 'guide rendered' : 'no guide yet'}
                          </small>
                        </span>
                        <span className="shotlist-price">
                          {formatUsd(passPrice(shot, pass, priceAt))}
                          <small>a take</small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {breakdown!.episodes.map((episode, i) => (
              <Episode
                key={episode.id ?? `rest-${i}`}
                episode={episode}
                priceAt={priceAt}
                open={open}
                onToggle={toggle}
                copied={copied}
                onCopy={copy}
              />
            ))}
          </>
        )}
      </div>
    </section>
  );
};

interface RowProps {
  priceAt: PriceAt;
  open: Set<string>;
  onToggle: (shotId: string, next: boolean) => void;
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}

const Episode: React.FC<RowProps & { episode: BreakdownEpisode }> = ({ episode, ...rest }) => {
  const shots = episode.scenes.flatMap((s) => s.shots);
  const price = shots.reduce((n, s) => n + shotPrice(s, rest.priceAt), 0);
  return (
    <section className="shotlist-episode">
      <header className="shotlist-episode-head">
        <h2>
          {episode.number !== null && <span className="shotlist-count">Episode {episode.number}</span>}
          {episode.title}
        </h2>
        <p>
          {plural(shots.length, 'shot', 'shots')}, {clockTime(shots.reduce((n, s) => n + s.durationSec, 0))}, {formatUsd(price)} a take
        </p>
      </header>
      {episode.scenes.map((scene, i) => (
        <div className="shotlist-scene" key={scene.id ?? `loose-${i}`}>
          <h3>
            {scene.number !== null && <span className="shotlist-count">Scene {scene.number}</span>}
            {scene.id ? <a href={pageHref('scenes/' + encodeURIComponent(scene.id))}>{scene.title}</a> : scene.title}
          </h3>
          <ol className="shotlist-shots">
            {scene.shots.map((shot, n) => (
              <Shot key={shot.shotId} shot={shot} number={n + 1} {...rest} />
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
};

const Shot: React.FC<RowProps & { shot: BreakdownShot; number: number }> = ({ shot, number, priceAt, open, onToggle, copied, onCopy }) => {
  const isOpen = open.has(shot.shotId);
  const openOnStage = () => {
    enterShot(shot.shotId);
    navigate('stage');
  };
  return (
    <li className="shotlist-shot" id={`shot-${shot.shotId}`} data-open={isOpen || undefined}>
      <details open={isOpen} onToggle={(e) => onToggle(shot.shotId, (e.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          <ChevronRight className="shotlist-chevron" size={16} aria-hidden />
          <span className="shotlist-number">{number}</span>
          <span className="shotlist-title">
            <strong>{shot.title}</strong>
            <span>
              {clockTime(shot.durationSec)} · {tierName(shot.tier)} · set to {shot.resolution} · {plural(shot.passes.length, 'pass', 'passes')}
            </span>
          </span>
          <span className="shotlist-takes" data-needed={shot.passesNeeded > 0 || undefined}>
            {clipsNote(shot)}
          </span>
          <span className="shotlist-price">
            {formatUsd(shotPrice(shot, priceAt))}
            <small>a take</small>
          </span>
        </summary>

        {isOpen && (
          <div className="shotlist-body">
            {shot.passes.map((pass) => (
              <Pass key={pass.index} shot={shot} pass={pass} priceAt={priceAt} copied={copied} onCopy={onCopy} />
            ))}
            {shot.earlierTakes.length > 0 && <EarlierTakes shot={shot} />}
            <p className="shotlist-open-stage">
              <button type="button" className="btn" onClick={openOnStage}>
                Open this shot on the stage
              </button>
            </p>
          </div>
        )}
      </details>
    </li>
  );
};

const Pass: React.FC<{ shot: BreakdownShot; pass: BreakdownPass; priceAt: PriceAt; copied: string | null; onCopy: (key: string, text: string) => void }> = ({
  shot,
  pass,
  priceAt,
  copied,
  onCopy,
}) => {
  const key = `${shot.shotId}:${pass.index}`;
  return (
    <article className="shotlist-pass">
      <header className="shotlist-pass-head">
        <h4>{passName(pass)}</h4>
        {pass.needed && <span className="shotlist-flag">Clip needed</span>}
        <p>
          {clockTime(pass.start)} to {clockTime(pass.end)} · {pass.billedSec} s paid for
        </p>
        <p className="shotlist-pass-prices">
          {BREAKDOWN_RESOLUTIONS.map((r) => (
            <span key={r} data-current={(priceAt === 'set' ? shot.resolution : priceAt) === r || undefined}>
              {formatUsd(pass.cost[r])} <small>{r}</small>
            </span>
          ))}
        </p>
      </header>

      <Screen takes={pass.takes} guideUrl={pass.guideUrl} label={`${shot.title}, ${passName(pass).toLowerCase()}`} />

      <div className="shotlist-pass-grid">
        <div className="shotlist-col">
          <h5>Camera cuts</h5>
          {pass.cuts.length === 0 ? (
            <p className="shotlist-none">One camera for the whole pass.</p>
          ) : (
            <ol className="shotlist-cuts">
              {pass.cuts.map((c, i) => (
                <li key={i}>
                  <time>{clockTime(c.at)}</time>
                  <span>
                    {c.label || 'Cut'}
                    <small>{c.camera}</small>
                  </span>
                </li>
              ))}
            </ol>
          )}

          <h5>Spoken lines</h5>
          {pass.lines.length === 0 ? (
            <p className="shotlist-none">No one speaks in this pass.</p>
          ) : (
            <ol className="shotlist-lines">
              {pass.lines.map((l, i) => (
                <li key={i}>
                  <time>{clockTime(l.at)}</time>
                  {l.speakerId ? <Portrait id={l.speakerId} size={24} name={l.speaker} /> : <span className="shotlist-nospeaker" aria-hidden />}
                  <span>
                    <b>{l.speaker}</b> {l.text}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="shotlist-col">
          <h5>Pictures sent with it</h5>
          {pass.pictures.length === 0 ? (
            <p className="shotlist-none">No reference pictures. The model would have only the words and the guide video.</p>
          ) : (
            <ul className="shotlist-pictures">
              {pass.pictures.map((p) => (
                <li key={p.tag}>
                  <a href={p.imageUrl} target="_blank" rel="noreferrer">
                    <img src={p.imageUrl} alt="" loading="lazy" />
                  </a>
                  <span>
                    <code>{p.tag}</code>
                    {p.label}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {pass.warnings.length > 0 && (
            <>
              <h5>Notes from the compiler</h5>
              <ul className="shotlist-notes">
                {pass.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>

      <details className="shotlist-prompt">
        <summary>
          <ChevronRight className="shotlist-chevron" size={15} aria-hidden />
          Prompt <small>{pass.prompt.length.toLocaleString()} characters</small>
        </summary>
        <button type="button" className="btn shotlist-copy" onClick={() => onCopy(key, pass.prompt)}>
          {copied === key ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
          {copied === key ? 'Copied' : 'Copy prompt'}
        </button>
        <pre>{pass.prompt}</pre>
      </details>
    </article>
  );
};

/** Takes made before the shot was cut the way it is now. They fit no pass, so they are kept apart, and load only when opened. */
const EarlierTakes: React.FC<{ shot: BreakdownShot }> = ({ shot }) => {
  const [open, setOpen] = useState(false);
  return (
    <details className="shotlist-prompt shotlist-earlier" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <ChevronRight className="shotlist-chevron" size={15} aria-hidden />
        Earlier takes <small>{shot.earlierTakes.length}, made before the shot was cut the way it is now</small>
      </summary>
      {open && <Screen takes={shot.earlierTakes} guideUrl={null} label={`${shot.title}, earlier takes`} />}
    </details>
  );
};

/**
 * Plays what has been made of a pass: its newest finished take, with the other takes and the guide video
 * a click away. With no finished take it plays the guide, and says the clip is still to be made.
 */
const Screen: React.FC<{ takes: BreakdownTake[]; guideUrl: string | null; label: string }> = ({ takes, guideUrl, label }) => {
  const finished = takes.filter((t) => t.status === 'completed' && t.videoUrl);
  const [chosen, setChosen] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  // The newest finished take unless another was picked; a pick that has gone (the list was read again) falls back
  const take = chosen === 'guide' ? undefined : (finished.find((t) => t.id === chosen) ?? finished[0]);
  const src = take?.videoUrl ?? guideUrl;
  const showing = take ? take.id : src ? 'guide' : null;

  return (
    <div className="shotlist-screen">
      <div className="shotlist-frame" data-empty={!src || undefined}>
        {!src ? (
          <p>No take and no guide video yet. Render the guide from the stage to see the pass here.</p>
        ) : broken === src ? (
          <p role="alert">This video could not be played. Its file may have been moved or deleted.</p>
        ) : (
          <video key={src} src={src} controls playsInline preload="metadata" aria-label={`${take ? 'Take' : 'Guide video'} of ${label}`} onError={() => setBroken(src)} />
        )}
      </div>

      <div className="shotlist-takelist">
        <h5>{finished.length > 0 ? 'Takes' : 'No finished take'}</h5>
        {finished.length === 0 && (
          <p className="shotlist-none">
            {guideUrl ? 'This is the guide the clip would be painted over. The clip itself is still to be made.' : 'Nothing has been rendered for this pass.'}
          </p>
        )}
        {(takes.length > 0 || guideUrl) && (
          <ul role="radiogroup" aria-label={`Video shown for ${label}`}>
            {takes.map((t, i) => {
              const name = `Take ${takes.length - i}`;
              const made = `${whenMade(t.createdAt)} · ${tierName(t.tier)} · ${Math.round(t.lengthSec)} s at ${t.resolution}`;
              return t.status === 'completed' && t.videoUrl ? (
                <li key={t.id}>
                  <button type="button" role="radio" aria-checked={showing === t.id} onClick={() => setChosen(t.id)}>
                    <span>
                      {name}
                      <small>{made}</small>
                    </span>
                    <span className="shotlist-take-cost">{formatUsd(t.costUsd)}</span>
                  </button>
                </li>
              ) : (
                <li key={t.id} className="shotlist-take-off">
                  <span>
                    {name}
                    <small>{made}</small>
                  </span>
                  <span className="shotlist-take-cost">{t.status === 'running' ? 'Being made' : 'Failed'}</span>
                </li>
              );
            })}
            {guideUrl && (
              <li>
                <button type="button" role="radio" aria-checked={showing === 'guide'} onClick={() => setChosen('guide')}>
                  <span>
                    Guide
                    <small>The blocking the takes are painted over</small>
                  </span>
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
};
