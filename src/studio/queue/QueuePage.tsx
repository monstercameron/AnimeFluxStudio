import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Ban, Bot, Check, Pause, Play, Unplug, Volume2 } from 'lucide-react';
import { createClientLogger } from '../../core/clientLog';
import { isActive, KIND_NAMES, SERVICE_NAMES, type Job, type JobService } from '../../core/jobs';
import { currentSeriesId, enterShot, trpc } from '../../core/sqliteClient';
import { Busy, soundPlayer, usePlayback, useStopSoundOnLeave } from '../voice/shared';
import { navigate } from '../router';
import {
  clock,
  dayName,
  finishedAt,
  outputFile,
  SERVICE_ICONS,
  timeOfDay,
  tookMs,
  tookText,
  useJustChanged,
  usePlace,
} from './queueModel';
import { useNow, useQueue } from './useQueue';
import './queue.css';

const log = createClientLogger('queue');

type Scope = 'series' | 'all';
const SCOPE_KEY = 'anime-bones:queue:scope';
/** Finished jobs shown at first; the rest wait behind "Show earlier". */
const PAGE_OF_FINISHED = 40;

function storedScope(): Scope {
  try {
    return window.localStorage.getItem(SCOPE_KEY) === 'series' ? 'series' : 'all';
  } catch {
    return 'all';
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 being made, 3 waiting", or "Nothing being made right now". */
function summaryText(running: number, queued: number): string {
  if (running === 0 && queued === 0) return 'Nothing being made right now';
  const parts: string[] = [];
  if (running) parts.push(`${running} being made`);
  if (queued) parts.push(`${queued} waiting`);
  return parts.join(', ');
}

export const QueuePage: React.FC = () => {
  const { state, error, refresh } = useQueue();
  const [scope, setScope] = useState<Scope>(storedScope);
  const [service, setService] = useState<JobService | null>(null);
  const [shownFinished, setShownFinished] = useState(PAGE_OF_FINISHED);
  useStopSoundOnLeave();

  const everyJob = state?.jobs ?? null;
  const changed = useJustChanged(everyJob);
  const seriesId = currentSeriesId();

  // What the scope lets through, then what the service chip lets through
  const inScope = useMemo(() => (everyJob ?? []).filter((j) => scope === 'all' || j.seriesId === seriesId), [everyJob, scope, seriesId]);
  const serviceCounts = useMemo(() => {
    const counts = new Map<JobService, number>();
    for (const j of inScope) counts.set(j.service, (counts.get(j.service) ?? 0) + 1);
    return counts;
  }, [inScope]);
  // A chip for a service that no longer has jobs steps aside by itself
  const activeService = service && serviceCounts.has(service) ? service : null;
  const shown = useMemo(() => (activeService ? inScope.filter((j) => j.service === activeService) : inScope), [inScope, activeService]);

  const running = shown.filter((j) => j.status === 'running');
  const queued = shown.filter((j) => j.status === 'queued');
  const finished = shown.filter((j) => !isActive(j));
  const now = useNow(running.length + queued.length > 0);

  const changeScope = (next: Scope) => {
    setScope(next);
    setShownFinished(PAGE_OF_FINISHED);
    log.info('filter.changed', { scope: next, service: activeService ?? 'all' });
    try {
      window.localStorage.setItem(SCOPE_KEY, next);
    } catch {
      /* private mode: the choice just doesn't persist */
    }
  };
  const changeService = (next: JobService | null) => {
    setService(next);
    setShownFinished(PAGE_OF_FINISHED);
    log.info('filter.changed', { scope, service: next ?? 'all' });
  };

  const openInSound = (job: Job) => {
    if (!job.shotId) return;
    log.info('job.opened', { jobId: job.id, kind: job.kind, where: 'sound', shotId: job.shotId });
    enterShot(job.shotId);
    navigate('sound');
  };

  const empty = state !== null && state.jobs.length === 0;

  return (
    <section className="workspace queue" aria-label="Queue">
      <div className="workspace-inner">
        <header className="workspace-heading">
          <div>
            <h1>Queue</h1>
            <p className="queue-summary" role="status">
              {state ? summaryText(running.length, queued.length) : 'Looking at the queue'}
            </p>
          </div>
          {state && !empty && <ScopeChoice scope={scope} onScope={changeScope} />}
        </header>

        {error && (
          <p className="notice queue-notice" role="status">
            {error}
          </p>
        )}
        {!state && !error && <Busy>Loading the queue</Busy>}

        {empty && (
          <p className="voice-empty queue-empty">
            Nothing is being made right now. Voice lines, sounds, pictures and videos appear here the moment they’re handed to a service, from this window or
            from an agent.
          </p>
        )}

        {state && !empty && (
          <>
            <Filters
              counts={serviceCounts}
              total={inScope.length}
              service={activeService}
              onService={changeService}
            />

            {shown.length === 0 && (
              <p className="voice-empty queue-empty">Nothing here yet for this series. Switch to “Every series” to see work from the others.</p>
            )}

            {running.length > 0 && (
              <section className="queue-section" aria-labelledby="queue-running">
                <header className="queue-head">
                  <h2 id="queue-running">Being made now</h2>
                </header>
                <ul className="queue-cards">
                  {running.map((job) => (
                    <RunningCard key={job.id} job={job} now={now} changed={changed.has(job.id)} />
                  ))}
                </ul>
              </section>
            )}

            {queued.length > 0 && (
              <section className="queue-section" aria-labelledby="queue-waiting">
                <header className="queue-head">
                  <h2 id="queue-waiting">Waiting</h2>
                  <span>{plural(queued.length, 'job', 'jobs')}</span>
                </header>
                <ol className="queue-waiting">
                  {queued.map((job, i) => (
                    <WaitingRow key={job.id} job={job} number={i + 1} now={now} changed={changed.has(job.id)} />
                  ))}
                </ol>
              </section>
            )}

            {finished.length > 0 && (
              <FinishedSection
                jobs={finished}
                visible={shownFinished}
                onMore={() => setShownFinished((n) => n + PAGE_OF_FINISHED)}
                changed={changed}
                filtered={scope === 'series' || activeService !== null}
                everyFinished={state.jobs.filter((j) => !isActive(j)).length}
                onOpenInSound={openInSound}
                onCleared={refresh}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
};

// ---------------------------------------------------------------- filters

const ScopeChoice: React.FC<{ scope: Scope; onScope: (scope: Scope) => void }> = ({ scope, onScope }) => (
  <div className="seg queue-scope" role="radiogroup" aria-label="Which series">
    <button type="button" role="radio" aria-checked={scope === 'series'} onClick={() => onScope('series')}>
      This series
    </button>
    <button type="button" role="radio" aria-checked={scope === 'all'} onClick={() => onScope('all')}>
      Every series
    </button>
  </div>
);

const Filters: React.FC<{
  counts: Map<JobService, number>;
  total: number;
  service: JobService | null;
  onService: (service: JobService | null) => void;
}> = ({ counts, total, service, onService }) => {
  const services = [...counts.keys()].sort((a, b) => SERVICE_NAMES[a].localeCompare(SERVICE_NAMES[b]));
  if (services.length < 2) return null;
  return (
    <div className="queue-filters">
      {services.length > 1 && (
        <div className="queue-chips" role="group" aria-label="Show work from">
          <button type="button" className="queue-chip" aria-pressed={service === null} onClick={() => onService(null)}>
            Everything <b>{total}</b>
          </button>
          {services.map((s) => {
            const Icon = SERVICE_ICONS[s];
            return (
              <button key={s} type="button" className="queue-chip" aria-pressed={service === s} onClick={() => onService(service === s ? null : s)}>
                <Icon size={14} aria-hidden="true" />
                {SERVICE_NAMES[s]} <b>{counts.get(s)}</b>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------- being made

/** "Started by an agent", for work an agent handed over; nothing for work started here. */
const AgentNote: React.FC<{ job: Job }> = ({ job }) =>
  job.source === 'mcp' ? (
    <p className="queue-agent">
      <Bot size={14} aria-hidden="true" /> Started by an agent
    </p>
  ) : null;

const RunningCard: React.FC<{ job: Job; now: number; changed: boolean }> = ({ job, now, changed }) => {
  const Icon = SERVICE_ICONS[job.service];
  const place = usePlace(job.shotId);
  const known = job.progress !== null;
  const percent = known ? Math.round(Math.min(1, Math.max(0, job.progress ?? 0)) * 100) : 0;
  return (
    <li className="queue-card" data-changed={changed || undefined}>
      <div className="queue-card-top">
        <span className="queue-service">
          <Icon size={15} aria-hidden="true" />
          {SERVICE_NAMES[job.service]}
        </span>
        <span className="queue-elapsed" aria-label={`Running for ${clock(now - (job.startedAt ?? job.createdAt))}`}>
          {clock(now - (job.startedAt ?? job.createdAt))}
        </span>
      </div>
      <p className="queue-kind">{KIND_NAMES[job.kind]}</p>
      <h3 className="queue-label">{job.label}</h3>
      {place && <p className="queue-place">{place}</p>}
      <div
        className="queue-bar"
        data-known={known || undefined}
        role="progressbar"
        aria-label={`${KIND_NAMES[job.kind]}: ${job.label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ? percent : undefined}
      >
        <i style={known ? { width: `${percent}%` } : undefined} />
      </div>
      <div className="queue-detail-row">
        <p className="queue-detail">{job.detail || 'Working on it'}</p>
        {known && <span className="queue-percent">{percent}%</span>}
      </div>
      <AgentNote job={job} />
    </li>
  );
};

// ---------------------------------------------------------------- waiting

const WaitingRow: React.FC<{ job: Job; number: number; now: number; changed: boolean }> = ({ job, number, now, changed }) => {
  const Icon = SERVICE_ICONS[job.service];
  const place = usePlace(job.shotId);
  return (
    <li className="queue-wait" data-changed={changed || undefined}>
      <span className="queue-wait-no" aria-hidden="true">
        {number}
      </span>
      <div className="queue-wait-main">
        <h3 className="queue-wait-label">{job.label}</h3>
        <p className="queue-wait-sub">
          <Icon size={14} aria-hidden="true" />
          <span>{SERVICE_NAMES[job.service]}</span>
          <span>{KIND_NAMES[job.kind]}</span>
          {place && <span>{place}</span>}
        </p>
        <p className="queue-wait-detail">{job.detail || `Waiting for ${SERVICE_NAMES[job.service]}`}</p>
        <AgentNote job={job} />
      </div>
      <span className="queue-wait-time" aria-label={`Waiting for ${clock(now - job.createdAt)}`}>
        {clock(now - job.createdAt)}
      </span>
    </li>
  );
};

// ---------------------------------------------------------------- finished

const FinishedSection: React.FC<{
  jobs: Job[];
  visible: number;
  onMore: () => void;
  changed: ReadonlySet<string>;
  filtered: boolean;
  everyFinished: number;
  onOpenInSound: (job: Job) => void;
  onCleared: () => Promise<void>;
}> = ({ jobs, visible, onMore, changed, filtered, everyFinished, onOpenInSound, onCleared }) => {
  const shownJobs = jobs.slice(0, visible);
  const today = Date.now();
  const groups: Array<{ name: string; jobs: Job[] }> = [];
  for (const job of shownJobs) {
    const name = dayName(finishedAt(job), today);
    const last = groups[groups.length - 1];
    if (last && last.name === name) last.jobs.push(job);
    else groups.push({ name, jobs: [job] });
  }
  return (
    <section className="queue-section" aria-labelledby="queue-finished">
      <header className="queue-head">
        <h2 id="queue-finished">Finished</h2>
        <ClearFinished count={everyFinished} filtered={filtered} onCleared={onCleared} />
      </header>
      {groups.map((group) => (
        <div key={group.name} className="queue-day">
          <h3 className="queue-day-name">{group.name}</h3>
          <ul className="queue-done-list">
            {group.jobs.map((job) => (
              <FinishedRow key={job.id} job={job} changed={changed.has(job.id)} onOpenInSound={onOpenInSound} />
            ))}
          </ul>
        </div>
      ))}
      {jobs.length > visible && (
        <button type="button" className="btn btn-quiet queue-more" onClick={onMore}>
          Show earlier
        </button>
      )}
    </section>
  );
};

/** "Clear finished": a quiet button that asks once, right where it is. */
const ClearFinished: React.FC<{ count: number; filtered: boolean; onCleared: () => Promise<void> }> = ({ count, filtered, onCleared }) => {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAsking(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [asking]);

  const clear = async () => {
    setBusy(true);
    setProblem('');
    try {
      const { removed } = await trpc.queue.clearFinished.mutate();
      log.info('queue.cleared', { removed });
      setAsking(false);
      await onCleared();
    } catch (err) {
      log.error('queue.clear.failed', err);
      setProblem('The finished jobs could not be cleared. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!asking) {
    return (
      <button type="button" className="btn btn-quiet queue-clear" onClick={() => setAsking(true)}>
        Clear finished
      </button>
    );
  }
  return (
    <div className="queue-confirm" role="group" aria-label="Clear finished jobs">
      <p>
        {filtered
          ? `Clear all ${plural(count, 'finished job', 'finished jobs')}, from every series and service?`
          : `Clear all ${plural(count, 'finished job', 'finished jobs')} from the list?`}{' '}
        <span>The pictures, sounds and videos they made are kept.</span>
      </p>
      <div className="queue-confirm-actions">
        <button type="button" className="btn danger" onClick={() => void clear()} disabled={busy} autoFocus>
          Clear
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => setAsking(false)}>
          Keep them
        </button>
      </div>
      {problem && (
        <p className="queue-confirm-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
};

const STATUS_WORDS: Record<string, string> = {
  done: 'Finished',
  failed: 'Did not finish',
  interrupted: 'Interrupted',
  cancelled: 'Cancelled',
};

const StatusMark: React.FC<{ status: Job['status'] }> = ({ status }) => {
  const Icon = status === 'done' ? Check : status === 'failed' ? AlertTriangle : status === 'interrupted' ? Unplug : Ban;
  return (
    <span className="queue-mark" data-status={status} role="img" aria-label={STATUS_WORDS[status] ?? status}>
      <Icon size={14} aria-hidden="true" />
    </span>
  );
};

const FinishedRow: React.FC<{ job: Job; changed: boolean; onOpenInSound: (job: Job) => void }> = ({ job, changed, onOpenInSound }) => {
  const Icon = SERVICE_ICONS[job.service];
  const place = usePlace(job.shotId);
  const took = tookMs(job);
  const file = job.status === 'done' ? outputFile(job.outputPath) : null;
  const isSound = job.kind === 'voice' || job.kind === 'sound' || job.kind === 'music';
  // A shot of another series cannot be opened from here: the window works in one series at a time
  const canOpenInSound = isSound && job.status === 'done' && !!job.shotId && (!job.seriesId || job.seriesId === currentSeriesId());
  const listenable = file?.kind === 'audio';
  const openable = file !== null && (file.kind === 'image' || file.kind === 'video');

  return (
    <li className="queue-done" data-status={job.status} data-changed={changed || undefined}>
      <StatusMark status={job.status} />
      <div className="queue-done-main">
        <h4 className="queue-done-label">{job.label}</h4>
        <p className="queue-done-sub">
          <Icon size={14} aria-hidden="true" />
          <span>{SERVICE_NAMES[job.service]}</span>
          <span>{KIND_NAMES[job.kind]}</span>
          {place && <span>{place}</span>}
          {job.source === 'mcp' && (
            <span className="queue-done-agent">
              <Bot size={14} aria-hidden="true" /> Started by an agent
            </span>
          )}
        </p>
        {job.status === 'failed' && (
          <p className="queue-problem">{job.error || 'It did not finish, and the service did not say why.'}</p>
        )}
        {job.status === 'interrupted' && (
          <p className="queue-problem">Interrupted. {job.detail || 'The studio or agent that was doing this stopped before it finished.'}</p>
        )}
        {job.status === 'cancelled' && <p className="queue-problem">Cancelled before it finished.</p>}
      </div>
      <div className="queue-done-when">
        {(job.status === 'done' || job.status === 'failed') && <span>{tookText(took)}</span>}
        <time dateTime={new Date(finishedAt(job)).toISOString()}>{timeOfDay(finishedAt(job))}</time>
      </div>
      {(listenable || openable || canOpenInSound) && (
        <div className="queue-done-actions">
          {listenable && file && <ListenButton job={job} url={file.url} />}
          {openable && file && (
            <a
              className="btn btn-quiet"
              href={file.url}
              target="_blank"
              rel="noreferrer"
              onClick={() => log.info('job.opened', { jobId: job.id, kind: job.kind, where: 'file' })}
            >
              Open
            </a>
          )}
          {canOpenInSound && (
            <button type="button" className="btn btn-quiet" onClick={() => onOpenInSound(job)}>
              <Volume2 size={14} aria-hidden="true" /> Open in Sound
            </button>
          )}
        </div>
      )}
    </li>
  );
};

/** "Listen": plays the finished sound here, one at a time with every other sound in the studio. */
const ListenButton: React.FC<{ job: Job; url: string }> = ({ job, url }) => {
  const id = `queue-${job.id}`;
  const { phase } = usePlayback(id);
  const playing = phase === 'playing';
  return (
    <button
      type="button"
      className="btn btn-quiet"
      data-phase={phase}
      aria-busy={phase === 'loading'}
      onClick={() => {
        if (!playing) log.info('job.opened', { jobId: job.id, kind: job.kind, where: 'listen' });
        void soundPlayer.toggle(id, url);
      }}
    >
      {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
      {playing ? 'Pause' : phase === 'error' ? 'Could not play' : 'Listen'}
    </button>
  );
};
