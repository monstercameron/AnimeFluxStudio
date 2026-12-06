// The shape of one structured log entry, and the scrubbing every entry goes through before it is
// written anywhere. Shared by the server, the MCP process and the browser, so a log line means the
// same thing wherever it was made. No Node or browser imports here.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSource = 'server' | 'mcp' | 'client';

export const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];
export const levelRank = (level: LogLevel) => LOG_LEVELS.indexOf(level);

/** Plain JSON-able details. Values are scrubbed and trimmed before writing. */
export type LogData = Record<string, unknown>;

export interface LogError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
}

export interface LogEntry {
  /** ISO time. */
  time: string;
  level: LogLevel;
  source: LogSource;
  /** The part of the studio, e.g. 'audio', 'trpc', 'mcp', 'gallery'. */
  area: string;
  /** What happened, as dot.case words, e.g. 'track.saved', 'tts.failed'. */
  event: string;
  message?: string;
  data?: LogData;
  durationMs?: number;
  error?: LogError;
  /** Ties together everything one request or tool call logged. */
  requestId?: string;
  series?: string;
  pid?: number;
}

export interface Logger {
  debug(event: string, data?: LogData): void;
  info(event: string, data?: LogData): void;
  warn(event: string, data?: LogData, error?: unknown): void;
  error(event: string, error?: unknown, data?: LogData): void;
  /** Starts a timer; call the returned function to log `event` with its duration. */
  time(event: string, data?: LogData): (extra?: LogData, level?: LogLevel) => void;
  /** Runs `work`, logging `event` with its duration, or `<event>.failed` with the error (then rethrows). */
  span<T>(event: string, data: LogData | undefined, work: () => T | Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------- scrubbing

const SECRET_FIELD = /(api[-_]?key|apikey|secret|token|passw|authori[sz]ation|cookie|credential|bearer|private[-_]?key)/i;
const SECRET_SHAPES: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}/g, // OpenAI
  /\bsk_[A-Za-z0-9]{12,}/g, // ElevenLabs
  /\bxi[-_][A-Za-z0-9_-]{12,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b[a-f0-9]{32,}\b/gi, // long hex runs (fal and older ElevenLabs keys)
  /\b[A-Za-z0-9]{40,}\b/g, // long unbroken tokens
];
const known = new Set<string>();

/** A value that must never appear in a log, in any field, in any form. Keys register themselves when loaded. */
export function addLogSecret(value: string | null | undefined) {
  if (value && value.length >= 8) known.add(value);
}

export function scrubText(text: string): string {
  let out = text;
  for (const secret of known) if (out.includes(secret)) out = out.split(secret).join('[redacted]');
  for (const re of SECRET_SHAPES) out = out.replace(re, '[redacted]');
  if (/^data:[^;,]+;base64,/.test(out)) return `[data url, ${out.length} chars]`;
  return out.length > 2000 ? `${out.slice(0, 2000)}… (${out.length} chars)` : out;
}

/** A copy that is safe to write: secrets gone, long strings and lists trimmed, no cycles. */
export function scrub(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value == null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Error) return errorShape(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[circular]';
  if (depth >= 5) return '[nested]';
  seen.add(value);
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[binary, ${(value as ArrayBuffer).byteLength} bytes]`;
  if (Array.isArray(value)) {
    const items = value.slice(0, 50).map((v) => scrub(v, depth + 1, seen));
    if (value.length > 50) items.push(`… ${value.length - 50} more`);
    return items;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    // A field's name is scrubbed too: a secret used as a map key must not reach the log either
    const name = scrubText(k);
    if (SECRET_FIELD.test(k)) {
      // Whether a key exists is useful; the key never is
      out[name] = v == null || v === '' ? v : typeof v === 'boolean' ? v : '[redacted]';
      continue;
    }
    const s = scrub(v, depth + 1, seen);
    if (s !== undefined) out[name] = s;
  }
  return out;
}

export function errorShape(err: unknown): LogError {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return {
      name: err.name,
      message: scrubText(err.message),
      stack: err.stack ? scrubText(err.stack.split('\n').slice(1, 9).join('\n')) : undefined,
      code: typeof code === 'string' || typeof code === 'number' ? String(code) : undefined,
    };
  }
  return { name: 'NonError', message: scrubText(typeof err === 'string' ? err : JSON.stringify(scrub(err)) ?? String(err)) };
}

/**
 * Builds a Logger over any writer. `write` receives entries that still need `time`, `source`
 * and context filled in by the host.
 */
export function makeLogger(
  area: string,
  write: (entry: Omit<LogEntry, 'time' | 'source'>) => void,
  /** Skips the scrubbing work for levels that would not be kept. */
  enabled: (level: LogLevel) => boolean = () => true
): Logger {
  const emit = (level: LogLevel, event: string, data?: LogData, error?: unknown, durationMs?: number) => {
    try {
      if (!enabled(level)) return;
      write({
        level,
        area,
        event,
        data: data && Object.keys(data).length ? (scrub(data) as LogData) : undefined,
        error: error === undefined ? undefined : errorShape(error),
        durationMs: durationMs === undefined ? undefined : Math.round(durationMs),
      });
    } catch {
      // Logging must never break the thing being logged
    }
  };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  return {
    debug: (event, data) => emit('debug', event, data),
    info: (event, data) => emit('info', event, data),
    warn: (event, data, error) => emit('warn', event, data, error),
    error: (event, error, data) => emit('error', event, data, error),
    time(event, data) {
      const start = now();
      return (extra, level = 'info') => emit(level, event, { ...data, ...extra }, undefined, now() - start);
    },
    async span(event, data, work) {
      const start = now();
      try {
        const result = await work();
        emit('info', event, data, undefined, now() - start);
        return result;
      } catch (err) {
        emit('error', `${event}.failed`, data, err, now() - start);
        throw err;
      }
    },
  };
}
