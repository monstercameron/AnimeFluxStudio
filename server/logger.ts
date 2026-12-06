import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  addLogSecret as addLogSecretAsWritten,
  levelRank,
  LOG_LEVELS,
  makeLogger,
  type LogEntry,
  type Logger,
  type LogLevel,
  type LogSource,
} from '../src/core/logShape';

/**
 * Structured logs for the studio server, the MCP process and (relayed) the browser.
 *
 * Every entry is one JSON line in `<db folder>/logs/YYYY-MM-DD.jsonl`. Both processes append to
 * the same day file; a line is written in one call, so lines never interleave. Entries are
 * scrubbed of keys and secrets before writing (see logShape). Warnings and errors are also
 * mirrored to stderr. Nothing is ever written to stdout: in the MCP process stdout is the protocol.
 *
 * Which levels are kept comes from `logs/config.json` ({"level": "debug" | "info" | ...}),
 * re-read every few seconds so the MCP `set_log_level` tool reaches every process, else the
 * ANIME_BONES_LOG_LEVEL environment variable, else "info".
 */

export type { LogEntry, Logger, LogLevel };

/**
 * Registers a secret so it is redacted from every log line. It is registered in the forms it can take
 * once it is put into a URL query string (percent-encoded) or a JSON string (escaped), as well as written.
 * Values under 8 characters are ignored, as in logShape, so a short value never blanks out ordinary text.
 */
export function addLogSecret(value: string | null | undefined) {
  if (!value || value.length < 8) return;
  addLogSecretAsWritten(value);
  const percentEncoded = encodeURIComponent(value);
  addLogSecretAsWritten(percentEncoded);
  addLogSecretAsWritten(JSON.stringify(value).slice(1, -1));
}

const KEEP_DAYS = 14;
const MAX_DAY_BYTES = 50 * 1024 * 1024;

let dir = path.resolve(process.cwd(), 'logs');
let source: LogSource = 'server';
let configLevel: LogLevel | null = null;
let configCheckedAt = 0;
let dayFile = '';
let dayBytes = 0;

interface LogContext {
  requestId?: string;
  series?: string;
}
const context = new AsyncLocalStorage<LogContext>();

/** Where logs go and who is writing them. Call once at startup; safe to call again. */
export function initLogs(options: { dbPath?: string; source: LogSource }) {
  source = options.source;
  if (options.dbPath) dir = path.join(path.dirname(options.dbPath), 'logs');
  try {
    fs.mkdirSync(dir, { recursive: true });
    pruneOldLogs();
  } catch {
    // A missing log folder must not stop the studio
  }
}

export const logsDir = () => dir;

/** Runs `work` with a request id (and series) that every log entry inside it carries. */
export function withLogContext<T>(ctx: LogContext, work: () => T): T {
  return context.run({ requestId: ctx.requestId ?? randomUUID().slice(0, 8), series: ctx.series }, work);
}

export const currentRequestId = () => context.getStore()?.requestId;

function envLevel(): LogLevel {
  const v = process.env.ANIME_BONES_LOG_LEVEL as LogLevel | undefined;
  return v && LOG_LEVELS.includes(v) ? v : 'info';
}

/** The lowest level currently kept. */
export function activeLogLevel(): LogLevel {
  const now = Date.now();
  if (now - configCheckedAt > 5000) {
    configCheckedAt = now;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { level?: LogLevel };
      configLevel = raw.level && LOG_LEVELS.includes(raw.level) ? raw.level : null;
    } catch {
      configLevel = null;
    }
  }
  return configLevel ?? envLevel();
}

/** Sets the kept level for every process sharing this log folder (within ~5 s). */
export function setLogLevel(level: LogLevel) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ level }, null, 2));
  configLevel = level;
  configCheckedAt = Date.now();
}

export function dayFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`;
}

function pruneOldLogs() {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  for (const f of fs.readdirSync(dir)) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) continue;
    const full = path.join(dir, f);
    if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
  }
}

/** Writes a finished entry. Used by the loggers here and by the browser relay. */
export function writeEntry(entry: LogEntry) {
  if (levelRank(entry.level) < levelRank(activeLogLevel())) return;
  const line = `${JSON.stringify(entry)}\n`;
  try {
    const file = path.join(dir, dayFileName());
    if (file !== dayFile) {
      dayFile = file;
      dayBytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
    }
    // A runaway loop must not fill the disk: past the cap only warnings and errors are kept
    if (dayBytes > MAX_DAY_BYTES && levelRank(entry.level) < levelRank('warn')) return;
    fs.appendFileSync(file, line);
    dayBytes += Buffer.byteLength(line);
  } catch {
    // Logging must never break the thing being logged
  }
  if (entry.level === 'warn' || entry.level === 'error') {
    const where = entry.error ? `: ${entry.error.message}` : '';
    process.stderr.write(`[anime-bones ${entry.source}] ${entry.level} ${entry.area} ${entry.event}${where}\n`);
  }
}

/**
 * A logger for one part of the studio. Use dot.case event names that say what happened:
 *
 *   const log = createLogger('audio');
 *   log.info('track.saved', { trackId, kind });
 *   log.error('tts.failed', err, { provider });
 *   await log.span('render', { shotId }, () => render(shotId));
 */
export function createLogger(area: string): Logger {
  return makeLogger(area, (partial) => {
    const ctx = context.getStore();
    writeEntry({
      time: new Date().toISOString(),
      source,
      ...partial,
      requestId: ctx?.requestId,
      series: ctx?.series,
      pid: process.pid,
    });
  }, (level) => levelRank(level) >= levelRank(activeLogLevel()));
}
