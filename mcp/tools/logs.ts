import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { activeLogLevel, dayFileName, logsDir, setLogLevel } from '../../server/logger';
import { levelRank, LOG_LEVELS, type LogEntry, type LogLevel } from '../../src/core/logShape';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

/**
 * The studio's structured logs: the studio server, every MCP connection and the browser all write
 * one JSON line per event to `logs/YYYY-MM-DD.jsonl` beside the database. Keys and secrets are
 * scrubbed before anything is written.
 */

const DAY = 86_400_000;

/** "15m", "2h", "3d", or an ISO time. */
function parseSince(value: string | undefined, fallbackMs: number): number {
  if (!value) return Date.now() - fallbackMs;
  const rel = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/i.exec(value.trim());
  if (rel) {
    const n = Number(rel[1]);
    const unit = { s: 1000, m: 60_000, h: 3_600_000, d: DAY }[rel[2].toLowerCase() as 's' | 'm' | 'h' | 'd'];
    return Date.now() - n * unit;
  }
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new Error(`"${value}" is not a time. Use an ISO time or a span like 15m, 2h, 3d.`);
  return t;
}

/** Every entry between two times, oldest first. */
function readEntries(from: number, to: number): { entries: LogEntry[]; files: string[] } {
  const dir = logsDir();
  const files: string[] = [];
  const entries: LogEntry[] = [];
  const start = new Date(from);
  start.setHours(0, 0, 0, 0);
  for (let d = start.getTime(); d <= to; d += DAY) {
    const file = path.join(dir, dayFileName(new Date(d)));
    if (!fs.existsSync(file)) continue;
    files.push(path.basename(file));
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const e = JSON.parse(line) as LogEntry;
        const t = Date.parse(e.time);
        if (t >= from && t <= to) entries.push(e);
      } catch {
        // A line cut short by a crash is skipped
      }
    }
  }
  entries.sort((a, b) => a.time.localeCompare(b.time));
  return { entries, files };
}

const list = (v: string | undefined) =>
  v
    ? v
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : null;

export const logsModule: McpToolModule = {
  name: 'logs',
  register(server) {
    server.registerTool(
      'read_logs',
      {
        title: 'Read Logs',
        description:
          'Read the studio’s structured logs, newest first by default. Each entry has time, level (debug, info, warn, error), source (server, mcp, client = the browser), area (e.g. trpc, mcp-tool, audio, gallery, video), event, data, durationMs, error {name, message, stack}, requestId (shared by everything one request or tool call logged) and series. Keys and secrets are already scrubbed. Use log_summary first to see where problems are.',
        inputSchema: {
          since: z.string().optional().describe('ISO time or a span back from now: 15m, 2h, 3d. Default 1h'),
          until: z.string().optional().describe('ISO time or span; default now'),
          minLevel: z.enum(['debug', 'info', 'warn', 'error']).optional().describe('Default debug (everything kept)'),
          source: z.enum(['server', 'mcp', 'client']).optional(),
          area: z.string().optional().describe('One area or a comma list'),
          event: z.string().optional().describe('Matched against the start of the event name, e.g. "saveShot" or "tts"'),
          text: z.string().optional().describe('Matched anywhere in the entry, case-insensitive'),
          requestId: z.string().optional(),
          series: z.string().optional(),
          order: z.enum(['newest', 'oldest']).optional(),
          limit: z.number().int().min(1).max(1000).optional().describe('Default 100'),
        },
      },
      async (args) => {
        try {
          const from = parseSince(args.since, 3_600_000);
          const to = args.until ? parseSince(args.until, 0) : Date.now();
          const { entries, files } = readEntries(from, to);
          const areas = list(args.area);
          const text = args.text?.toLowerCase();
          const min = levelRank(args.minLevel ?? 'debug');
          let matched = entries.filter(
            (e) =>
              levelRank(e.level) >= min &&
              (!args.source || e.source === args.source) &&
              (!areas || areas.includes(e.area.toLowerCase())) &&
              (!args.event || e.event.toLowerCase().startsWith(args.event.toLowerCase())) &&
              (!args.requestId || e.requestId === args.requestId) &&
              (!args.series || e.series === args.series) &&
              (!text || JSON.stringify(e).toLowerCase().includes(text))
          );
          const total = matched.length;
          if ((args.order ?? 'newest') === 'newest') matched = matched.reverse();
          const limit = args.limit ?? 100;
          return jsonResult({
            matched: total,
            shown: Math.min(total, limit),
            from: new Date(from).toISOString(),
            to: new Date(to).toISOString(),
            keptLevel: activeLogLevel(),
            files,
            entries: matched.slice(0, limit),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'log_summary',
      {
        title: 'Summarize Logs',
        description:
          'An overview of the studio’s logs over a span (default the last 24 hours): counts by level, source and area; the warnings and errors that happened, grouped by event with how often, when last, and the last message; and the slowest timed events. Start here, then use read_logs with the area, event or requestId you want.',
        inputSchema: {
          since: z.string().optional().describe('ISO time or span back from now: 30m, 6h, 2d. Default 24h'),
          source: z.enum(['server', 'mcp', 'client']).optional(),
        },
      },
      async (args) => {
        try {
          const from = parseSince(args.since, DAY);
          const { entries, files } = readEntries(from, Date.now());
          const rows = args.source ? entries.filter((e) => e.source === args.source) : entries;
          const byLevel: Record<string, number> = Object.fromEntries(LOG_LEVELS.map((l) => [l, 0]));
          const bySource: Record<string, number> = {};
          const byArea: Record<string, Partial<Record<LogLevel, number>>> = {};
          const problems = new Map<
            string,
            { level: LogLevel; area: string; event: string; source: string; count: number; last: string; lastMessage?: string; lastRequestId?: string }
          >();
          for (const e of rows) {
            byLevel[e.level] = (byLevel[e.level] ?? 0) + 1;
            bySource[e.source] = (bySource[e.source] ?? 0) + 1;
            const a = (byArea[e.area] ??= {});
            a[e.level] = (a[e.level] ?? 0) + 1;
            if (e.level === 'warn' || e.level === 'error') {
              const key = `${e.level}|${e.source}|${e.area}|${e.event}`;
              const p = problems.get(key) ?? { level: e.level, area: e.area, event: e.event, source: e.source, count: 0, last: e.time };
              p.count++;
              p.last = e.time;
              p.lastMessage = e.error?.message ?? (typeof e.data?.message === 'string' ? e.data.message : undefined) ?? e.message;
              p.lastRequestId = e.requestId;
              problems.set(key, p);
            }
          }
          const slowest = rows
            .filter((e) => typeof e.durationMs === 'number' || typeof e.data?.ms === 'number')
            .map((e) => ({ time: e.time, source: e.source, area: e.area, event: e.event, ms: e.durationMs ?? (e.data?.ms as number), requestId: e.requestId }))
            .sort((a, b) => b.ms - a.ms)
            .slice(0, 10);
          return jsonResult({
            from: new Date(from).toISOString(),
            entries: rows.length,
            keptLevel: activeLogLevel(),
            logDir: logsDir(),
            files,
            byLevel,
            bySource,
            byArea,
            problems: [...problems.values()].sort((a, b) => (a.level === b.level ? b.count - a.count : a.level === 'error' ? -1 : 1)).slice(0, 40),
            slowest,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'set_log_level',
      {
        title: 'Set Log Level',
        description:
          'Choose the lowest level the studio keeps in its logs, for every process (studio server, all MCP connections, browser relay) within about 5 seconds. "debug" also keeps every read the studio makes, which is a lot; set it back to "info" when done.',
        inputSchema: { level: z.enum(['debug', 'info', 'warn', 'error']) },
      },
      async ({ level }) => {
        setLogLevel(level);
        return jsonResult({ ok: true, level, logDir: logsDir() });
      }
    );
  },
};
