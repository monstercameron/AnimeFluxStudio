// The demo: the studio as a static site (GitHub Pages), reading a snapshot of a real production
// instead of talking to a server. Built by `npm run demo:build` into docs/.
//
// Three things differ from the studio itself, and all three live here:
//   1. Reads are answered from docs/demo/data.json, which the build captured from the real server code.
//   2. Writes are not sent anywhere. A few (saving a pose, a cut, the story) are kept for the visit so
//      the page behaves; the rest say plainly that this is a demo.
//   3. The site may be served from a folder (https://name.github.io/repo/), so every address and every
//      media file is resolved against that folder.
import { TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import type { AnyRouter } from '@trpc/server';

import { BASE, DEMO_NOTICE, IS_DEMO, mediaUrl, withBase } from './demoBase';

export { BASE, DEMO_NOTICE, IS_DEMO, mediaUrl, stripBase, withBase } from './demoBase';

function localize<T>(value: T): T {
  if (typeof value === 'string') return mediaUrl(value) as unknown as T;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = localize(value[i]);
    return value;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = localize(record[key]);
  }
  return value;
}

// ---------------------------------------------------------------- the snapshot

type Entry = [input: unknown, result: unknown];
interface Snapshot {
  builtAt: string;
  queries: Record<string, Entry[]>;
  /** Answers to the few requests that are sent as writes but only read (a level reading of the mix). */
  writes?: Record<string, unknown>;
}

let loading: Promise<Snapshot> | null = null;

function snapshot(): Promise<Snapshot> {
  loading ??= fetch(BASE + 'demo/data.json')
    .then((res) => {
      if (!res.ok) throw new Error(`The demo's data did not load (${res.status}).`);
      return res.json() as Promise<Snapshot>;
    })
    .then((data) => {
      for (const entries of Object.values(data.queries)) for (const entry of entries) entry[1] = localize(entry[1]);
      if (data.writes) localize(data.writes);
      return data;
    });
  return loading;
}

/** The same text for the same value, whatever order its keys were written in. Undefined and null are one. */
export function stableKey(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (Array.isArray(value)) return '[' + value.map(stableKey).join(',') + ']';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .filter((k) => record[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stableKey(record[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * The captured answer for a read. An exact match on what was asked comes first. Otherwise the capture
 * whose input agrees with the request on the most fields answers (a request for 25 revisions of a shot
 * is answered by the capture for that shot), and a capture made with no input answers anything.
 */
export function findAnswer(entries: Entry[] | undefined, input: unknown): { found: boolean; result?: unknown } {
  if (!entries?.length) return { found: false };
  const wanted = stableKey(input);
  const exact = entries.find(([have]) => stableKey(have) === wanted);
  if (exact) return { found: true, result: exact[1] };
  let best: Entry | null = null;
  let bestScore = -1;
  for (const entry of entries) {
    const have = entry[0];
    let score: number;
    if (have === null || have === undefined) score = 0;
    else if (isRecord(have) && isRecord(input)) {
      const keys = Object.keys(have).filter((k) => have[k] !== undefined);
      if (!keys.every((k) => stableKey(have[k]) === stableKey(input[k]))) continue;
      score = keys.length;
    } else continue;
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best ? { found: true, result: best[1] } : { found: false };
}

// ---------------------------------------------------------------- writes

/** Changes made during this visit: later reads of the same thing see them. Lost on reload. */
const kept = new Map<string, unknown>();
const keep = (path: string, input: unknown, result: unknown) => kept.set(path + ' ' + stableKey(input), result);

type Write = (input: any, data: Snapshot) => unknown;

/**
 * The writes the pages make on their own (autosave, a remembered choice). They answer the way the
 * server would so the page carries on, and the change lasts until the page is reloaded.
 */
const QUIET_WRITES: Record<string, Write> = {
  clientLogs: () => ({ ok: true }),
  saveShot: (input: { shotId?: string; shot?: unknown }, data) => {
    const updatedAt = Date.now();
    if (input.shotId && input.shot) {
      keep('loadShot', { shotId: input.shotId }, input.shot);
      keep('shotVersion', { shotId: input.shotId }, { updatedAt });
    }
    return { ok: true, stats: findAnswer(data.queries.stats, undefined).result, updatedAt };
  },
  saveSequence: (input: { cutId?: string; revision: number; sequence: unknown }) => {
    const revision = input.revision + 1;
    keep('loadSequence', { cutId: input.cutId }, { revision, sequence: input.sequence });
    keep('sequenceRevision', { cutId: input.cutId }, revision);
    return { revision, sequence: input.sequence };
  },
  'series.setActive': (input: { seriesId: string }) => ({ seriesId: input.seriesId, changedBy: 'ui' }),
  // The Sound page writes back the length it measured, and moves or fades a sound as it is dragged
  updateAudioTrack: (input: { id: string } & Record<string, unknown>, data) => {
    const { id, ...patch } = input;
    for (const [, tracks] of data.queries.listAudioTracks ?? []) {
      const track = (tracks as Array<{ id: string }>).find((t) => t.id === id);
      if (track) return { ok: true, track: Object.assign(track, patch) };
    }
    throw new Error('That sound is not in the demo.');
  },
  // The editor asks whether a clip needs a colour-corrected copy to preview; the demo's clips do not
  colorReviewSource: () => ({ url: null }),
  // Settings checks its connections as it opens: they read as they were when the demo was made
  checkVoiceService: (_input, data) => ({ status: findAnswer(data.queries.voiceServiceStatus, undefined).result, account: null, accountProblem: null }),
  'serviceKeys.check': (input: { service: string }, data) => findAnswer(data.queries['serviceKeys.status'], input).result,
};

function answer(data: Snapshot, type: string, path: string, input: unknown): unknown {
  if (type === 'query') {
    const mine = kept.get(path + ' ' + stableKey(input));
    if (mine !== undefined) return mine;
    const hit = findAnswer(data.queries[path], input);
    if (hit.found) return hit.result;
    console.warn('[demo] no captured answer for', path, input);
    throw new Error('This part of the studio is not in the demo.');
  }
  const quiet = QUIET_WRITES[path];
  if (quiet) return quiet(input, data);
  if (data.writes && path in data.writes) return data.writes[path];
  console.info('[demo] not sent:', path);
  throw new Error(DEMO_NOTICE);
}

/** A tRPC link that never touches the network: reads come from the snapshot, writes stay in the page. */
export function demoLink<TRouter extends AnyRouter>(): TRPCLink<TRouter> {
  return () =>
    ({ op }) =>
      observable((observer) => {
        let live = true;
        snapshot()
          .then((data) => {
            // A copy, so a page that changes what it was given cannot change the snapshot
            const result = answer(data, op.type, op.path, op.input);
            return result === undefined ? result : (JSON.parse(JSON.stringify(result)) as unknown);
          })
          .then(
            (data) => {
              if (!live) return;
              observer.next({ result: { type: 'data', data } });
              observer.complete();
            },
            (err: unknown) => {
              if (live) observer.error(TRPCClientError.from(err instanceof Error ? err : new Error(String(err))));
            }
          );
        return () => {
          live = false;
        };
      });
}

/** When the snapshot was captured, for the note in the page. Null outside the demo or before it loads. */
export async function demoBuiltAt(): Promise<string | null> {
  if (!IS_DEMO) return null;
  try {
    return (await snapshot()).builtAt;
  } catch {
    return null;
  }
}

/**
 * A deep link to a static site lands on 404.html, which stores the page that was asked for and sends
 * the browser to the front page. This puts the address back before the first render.
 */
export function restoreDeepLink(): void {
  if (!IS_DEMO) return;
  try {
    const wanted = sessionStorage.getItem('anime-bones:demo:deep');
    if (!wanted) return;
    sessionStorage.removeItem('anime-bones:demo:deep');
    if (wanted.startsWith('/') && !wanted.startsWith('//')) history.replaceState(null, '', withBase(wanted));
  } catch {
    // private windows may refuse storage; the front page opens instead
  }
}
