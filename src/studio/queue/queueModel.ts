// What the Queue page needs to say about a job in the viewer's words: its icon, how long it took,
// when it finished, where its file is, and where it sits in the story.

import { useEffect, useRef, useState } from 'react';
import { AudioLines, Cloud, Cpu, Film, Mic, Server, Sparkles, Workflow, type LucideIcon } from 'lucide-react';
import { createClientLogger } from '../../core/clientLog';
import { mediaUrl } from '../../core/demoBase';
import { assetFormat, type AssetKind } from '../../core/gallery';
import type { Job, JobService } from '../../core/jobs';
import { describePlace } from '../../core/scenes';
import { trpc } from '../../core/sqliteClient';

const log = createClientLogger('queue');

export const SERVICE_ICONS: Record<JobService, LucideIcon> = {
  elevenlabs: AudioLines,
  openai: Sparkles,
  fal: Cloud,
  comfyui: Workflow,
  'local-gpu': Cpu,
  'windows-voice': Mic,
  'local-speech': Server,
  ffmpeg: Film,
};

// ---------------------------------------------------------------- time

/** "0:42", "12:05", "1:02:03": the running clock of a job being made. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "Under a second", "12 seconds", "2 min 5 s", "1 h 3 min": how long a finished job took. */
export function tookText(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 1) return 'Under a second';
  if (total < 60) return total === 1 ? '1 second' : `${total} seconds`;
  if (total < 3600) {
    const s = total % 60;
    return s ? `${Math.floor(total / 60)} min ${s} s` : `${Math.floor(total / 60)} min`;
  }
  const m = Math.floor((total % 3600) / 60);
  return m ? `${Math.floor(total / 3600)} h ${m} min` : `${Math.floor(total / 3600)} h`;
}

export const timeOfDay = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const startOfDay = (at: number) => {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** "Today", "Yesterday", or "3 December" (with the year when it is not this one). */
export function dayName(at: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** When a finished job ended, and how long it took (from its start, or from being handed over). */
export const finishedAt = (job: Job) => job.finishedAt ?? job.updatedAt;
export const tookMs = (job: Job) => Math.max(0, finishedAt(job) - (job.startedAt ?? job.createdAt));

// ---------------------------------------------------------------- files

/**
 * The finished file, as the studio can show it. Only files inside the studio's two media folders
 * are served, so a path outside them (or of a kind the gallery does not know) gives null.
 */
export function outputFile(outputPath: string | null): { url: string; kind: AssetKind } | null {
  if (!outputPath) return null;
  const match = /(?:^|\/)(assets|exports)\/(.+)$/.exec(outputPath.replace(/\\/g, '/'));
  if (!match) return null;
  const relative = `${match[1]}/${match[2]}`;
  const format = assetFormat(match[2]);
  if (!format) return null;
  return { url: mediaUrl('/gallery-file/' + relative.split('/').map(encodeURIComponent).join('/')), kind: format.kind };
}

// ---------------------------------------------------------------- place in the story

const PLACE_TTL_MS = 60_000;
const places = new Map<string, { at: number; text: Promise<string> }>();
let placesFailing = false;

/** "Episode 1, scene 2, shot 1" for a shot, asked once per shot and remembered for a minute. Empty when the shot is in no scene. */
function placeText(shotId: string): Promise<string> {
  const known = places.get(shotId);
  if (known && Date.now() - known.at < PLACE_TTL_MS) return known.text;
  const text = trpc.scenes.placeOfShot
    .query({ shotId })
    .then((place) => {
      placesFailing = false;
      return describePlace(place);
    })
    .catch((err) => {
      if (!placesFailing) log.warn('place.failed', { shotId }, err);
      placesFailing = true;
      return '';
    });
  places.set(shotId, { at: Date.now(), text });
  return text;
}

export function usePlace(shotId: string | null): string {
  const [text, setText] = useState('');
  useEffect(() => {
    setText('');
    if (!shotId) return;
    let live = true;
    void placeText(shotId).then((t) => live && setText(t));
    return () => {
      live = false;
    };
  }, [shotId]);
  return text;
}

// ---------------------------------------------------------------- what just changed

/** The jobs whose status moved since the last look, for a moment, so a change made while you watch is seen. */
export function useJustChanged(jobs: Job[] | null): ReadonlySet<string> {
  const before = useRef<Map<string, string> | null>(null);
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!jobs) return;
    const now = new Map(jobs.map((j) => [j.id, j.status]));
    const previous = before.current;
    before.current = now;
    if (!previous) return;
    const moved = new Set<string>();
    now.forEach((status, id) => {
      if (previous.has(id) && previous.get(id) !== status) moved.add(id);
    });
    if (moved.size) setChanged(moved);
  }, [jobs]);

  useEffect(() => {
    if (!changed.size) return;
    const t = window.setTimeout(() => setChanged(new Set()), 2600);
    return () => window.clearTimeout(t);
  }, [changed]);

  return changed;
}
