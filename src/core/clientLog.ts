import { makeLogger, type LogEntry, type Logger } from './logShape';
import { IS_DEMO } from './demoBase';

/**
 * Structured logs from the browser. Entries are scrubbed here (see logShape), batched, and sent
 * to the studio server, which writes them to the same log files as the server and MCP process
 * with source "client". Debug entries stay in the browser unless debug logging is switched on
 * for this window (localStorage 'anime-bones:log-debug' = '1').
 *
 *   const log = createClientLogger('gallery');
 *   log.info('note.saved', { path, rating });
 *   log.error('scan.failed', err);
 */

const SERIES_KEY = 'anime-bones:series:v2';
const FLUSH_MS = 2000;
const MAX_BATCH = 50;
const MAX_QUEUE = 500;

let queue: Array<Omit<LogEntry, 'source' | 'pid'>> = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let dropped = 0;

const stored = (key: string) => {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
};

const debugOn = () => stored('anime-bones:log-debug') === '1';

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushClientLogs();
  }, FLUSH_MS);
}

/** Sends what is queued. Called on a timer, when the batch is full, and when the page is hidden. */
export async function flushClientLogs(): Promise<void> {
  if (!queue.length) return;
  const entries = queue.splice(0, MAX_BATCH);
  // The static demo has no server to keep a log
  if (IS_DEMO) return;
  if (dropped) {
    entries.push({ time: new Date().toISOString(), level: 'warn', area: 'client-log', event: 'queue.dropped', data: { dropped } });
    dropped = 0;
  }
  try {
    await fetch('/trpc/clientLogs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries }),
      keepalive: true,
    });
  } catch {
    // The server is away; these entries are lost rather than retried forever
  }
  if (queue.length) schedule();
}

export function createClientLogger(area: string): Logger {
  return makeLogger(
    area,
    (partial) => {
      if (queue.length >= MAX_QUEUE) {
        dropped++;
        return;
      }
      queue.push({ ...partial, time: new Date().toISOString(), series: stored(SERIES_KEY) });
      if (partial.level === 'error' || queue.length >= MAX_BATCH) void flushClientLogs();
      else schedule();
    },
    (level) => level !== 'debug' || debugOn()
  );
}

let installed = false;

/** Logs uncaught errors and rejected promises, and sends what is queued when the page is hidden. */
export function installClientLogging() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const log = createClientLogger('window');
  window.addEventListener('error', (e) => {
    log.error('uncaught', e.error ?? e.message, { file: e.filename, line: e.lineno, column: e.colno, page: location.pathname });
  });
  window.addEventListener('unhandledrejection', (e) => {
    log.error('unhandled-rejection', e.reason, { page: location.pathname });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushClientLogs();
  });
  log.info('opened', { page: location.pathname, width: window.innerWidth, height: window.innerHeight });
}
