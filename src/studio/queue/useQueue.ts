// The render queue, kept current for the whole studio by ONE poller. The nav count and the Queue
// page both read from this store, so asking the server twice never happens. It asks the cheap
// version about every second and a half while the tab is visible, and fetches the list only when
// the version has moved.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { createClientLogger } from '../../core/clientLog';
import { isActive, type QueueState } from '../../core/jobs';
import { trpc } from '../../core/sqliteClient';

const log = createClientLogger('queue');

const POLL_MS = 1500;
/** A job whose process died is only noticed when the list is read, so a busy queue is re-read now and then. */
const REREAD_MS = 10_000;

interface Snapshot {
  state: QueueState | null;
  /** Said once, in plain words, while the server cannot be reached. */
  error: string;
}

/** A request that has not answered by now is given up on (a server restart can leave one hanging). */
const STUCK_MS = 6000;

let snapshot: Snapshot = { state: null, error: '' };
const listeners = new Set<() => void>();
let timer: number | undefined;
let busy = false;
let busySince = 0;
/** Each poll's number; only the newest may publish, so a late answer never overwrites a newer one. */
let seq = 0;
let lastVersion = -1;
let lastFetch = 0;
let failing = false;

function publish(next: Snapshot) {
  snapshot = next;
  listeners.forEach((l) => l());
}

function failureText(err: unknown): string {
  const message = err instanceof Error ? err.message.trim() : '';
  if (!message || /failed to fetch|networkerror|load failed/i.test(message) || message.startsWith('[') || message.startsWith('{')) {
    return 'The studio server is not answering. The queue will update as soon as it is back.';
  }
  return message;
}

async function fetchList(mine: number) {
  const state = await trpc.queue.list.query({ limit: 500 });
  if (mine !== seq) return;
  lastVersion = state.version;
  lastFetch = Date.now();
  publish({ state, error: '' });
}

async function poll(force = false) {
  if (document.hidden && !force) return;
  // One request at a time, unless the one out there has hung
  if (busy && Date.now() - busySince < STUCK_MS) return;
  if (busy) log.warn('poll.stuck', { waitedMs: Date.now() - busySince });
  const mine = ++seq;
  busy = true;
  busySince = Date.now();
  try {
    const { version } = await trpc.queue.version.query();
    if (mine !== seq) return;
    const stale = snapshot.state && snapshot.state.jobs.some(isActive) && Date.now() - lastFetch > REREAD_MS;
    if (force || version !== lastVersion || stale || !snapshot.state) await fetchList(mine);
    if (mine !== seq) return;
    if (failing) log.info('poll.recovered');
    failing = false;
  } catch (err) {
    if (mine !== seq) return;
    // Asked every second or so: say it once when it starts failing, not every time
    if (!failing) log.warn('poll.failed', undefined, err);
    failing = true;
    publish({ state: snapshot.state, error: failureText(err) });
  } finally {
    if (mine === seq) busy = false;
  }
}

const wake = () => void poll();

function start() {
  void poll(true);
  timer = window.setInterval(() => void poll(), POLL_MS);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', wake);
}

function stop() {
  window.clearInterval(timer);
  timer = undefined;
  window.removeEventListener('focus', wake);
  document.removeEventListener('visibilitychange', wake);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

/** The whole queue, live. `state` is null until the first answer. */
export function useQueue(): Snapshot & { refresh: () => Promise<void> } {
  const snap = useSyncExternalStore(subscribe, () => snapshot);
  return { ...snap, refresh: () => poll(true) };
}

/** How many jobs are queued or running, for the nav. Re-renders only when the number changes. */
export function useActiveCount(): number {
  return useSyncExternalStore(subscribe, () => {
    const c = snapshot.state?.counts;
    return c ? c.queued + c.running : 0;
  });
}

/** The time, again every second while `on`, so elapsed times tick. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}
