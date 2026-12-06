// The shot's sound in the Screening room: every placed take (dialogue, effects, music) plays in step
// with the picture while it plays, and stops when it stops. Takes are scheduled on the Web Audio clock
// from the playhead; a seek or a loop back to the start is noticed and everything is placed again.

import { useEffect, useRef } from 'react';
import { createClientLogger } from '../../core/clientLog';
import { trpc } from '../../core/sqliteClient';
import { Playhead } from './playhead';

const log = createClientLogger('stage');

/** Fired on window when a shot's takes change (a line was added), so players and captions read them again. */
export const SHOT_AUDIO_CHANGED = 'anime-bones:shot-audio-changed';

interface Take {
  id: string;
  url: string;
  start: number;
  volume: number;
}

/** How far the picture may drift from the sound before the sound is placed again. */
const DRIFT_S = 0.25;

export function useShotSound(shotId: string, playhead: Playhead, isPlaying: boolean, muted: boolean): void {
  const ctxRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const takesRef = useRef<Take[]>([]);
  const buffers = useRef(new Map<string, AudioBuffer>());
  const loading = useRef(new Map<string, Promise<AudioBuffer | null>>());
  const sources = useRef<AudioBufferSourceNode[]>([]);
  /** Where the sound was started: playhead time and audio clock time. */
  const anchor = useRef<{ t: number; at: number } | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const stopAll = () => {
    for (const s of sources.current) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    sources.current = [];
    anchor.current = null;
  };

  const load = (url: string): Promise<AudioBuffer | null> => {
    const ctx = ctxRef.current;
    if (!ctx) return Promise.resolve(null);
    const have = buffers.current.get(url);
    if (have) return Promise.resolve(have);
    const pending = loading.current.get(url);
    if (pending) return pending;
    const p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.arrayBuffer();
      })
      .then((data) => ctx.decodeAudioData(data))
      .then((buf) => {
        buffers.current.set(url, buf);
        return buf;
      })
      .catch((err) => {
        log.warn('sound.load.failed', { url }, err);
        return null;
      })
      .finally(() => loading.current.delete(url));
    loading.current.set(url, p);
    return p;
  };

  /** Starts one take so that it is where it should be at playhead time `t` (audio clock `at`). */
  const startTake = (take: Take, buf: AudioBuffer, t: number, at: number) => {
    const ctx = ctxRef.current;
    const master = masterRef.current;
    if (!ctx || !master) return;
    const offset = t - take.start;
    if (offset >= buf.duration) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = take.volume;
    src.connect(gain).connect(master);
    if (offset >= 0) src.start(at, offset);
    else src.start(at - offset, 0);
    sources.current.push(src);
    src.onended = () => {
      sources.current = sources.current.filter((s) => s !== src);
      gain.disconnect();
    };
  };

  /** Places every take again from playhead time `t`. */
  const scheduleFrom = (t: number) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    stopAll();
    const at = ctx.currentTime + 0.03;
    anchor.current = { t, at };
    const mine = anchor.current;
    for (const take of takesRef.current) {
      const buf = buffers.current.get(take.url);
      if (buf) {
        startTake(take, buf, t, at);
        continue;
      }
      // Not loaded yet: start it once it is, where the picture has got to by then
      void load(take.url).then((loaded) => {
        if (!loaded || anchor.current !== mine || !ctxRef.current) return;
        const now = ctxRef.current.currentTime + 0.02;
        startTake(take, loaded, mine.t + (now - mine.at), now);
      });
    }
  };

  // Read current selections before each playback and again when the focused shot changes.
  useEffect(() => {
    let alive = true;
    let version = 0;
    const read = () => {
      const request = ++version;
      return trpc.listAudioTracks
        .query({ shotId })
        .then((tracks) => {
          if (!alive || request !== version) return;
          takesRef.current = tracks
            .filter((t) => t.audioUrl && t.durationSec > 0)
            .map((t) => ({ id: t.id, url: t.audioUrl, start: t.startTime, volume: t.volume ?? 1 }));
          if (ctxRef.current) for (const t of takesRef.current) void load(t.url);
          // Playing already: let the new takes join in
          if (isPlaying && ctxRef.current) scheduleFrom(playhead.time);
        })
        .catch((err) => log.warn('sound.list.failed', { shotId }, err));
    };
    void read();
    window.addEventListener('focus', read);
    window.addEventListener(SHOT_AUDIO_CHANGED, read);
    return () => {
      alive = false;
      window.removeEventListener('focus', read);
      window.removeEventListener(SHOT_AUDIO_CHANGED, read);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shotId, isPlaying, playhead]);

  // Play and stop with the picture; follow seeks and loops while playing
  useEffect(() => {
    if (!isPlaying) {
      stopAll();
      return;
    }
    if (!ctxRef.current) {
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = mutedRef.current ? 0 : 1;
      master.connect(ctx.destination);
      ctxRef.current = ctx;
      masterRef.current = master;
    }
    const ctx = ctxRef.current;
    void ctx.resume().catch(() => undefined);
    const unsub = playhead.subscribe((t) => {
      const a = anchor.current;
      if (!a) return;
      const expected = a.t + (ctx.currentTime - a.at);
      if (Math.abs(t - expected) > DRIFT_S) scheduleFrom(t);
    });
    return () => {
      unsub();
      stopAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, playhead, shotId]);

  // Mute without stopping, so unmuting picks up mid-line
  useEffect(() => {
    const master = masterRef.current;
    const ctx = ctxRef.current;
    if (!master || !ctx) return;
    master.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.015);
  }, [muted]);

  // A different shot starts with nothing cached from the last one
  useEffect(() => {
    return () => {
      stopAll();
      buffers.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shotId]);

  useEffect(
    () => () => {
      stopAll();
      void ctxRef.current?.close().catch(() => undefined);
      ctxRef.current = null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
}
