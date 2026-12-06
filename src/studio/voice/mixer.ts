// Plays a shot's sound as one soundtrack: every line, effect and music track at its own time and
// volume, from any point in the shot. Also reads each file once to learn its real length and the
// shape of its waveform. Nothing here changes what is saved.

import { createClientLogger } from '../../core/clientLog';

const log = createClientLogger('mixer');

export interface MixTrack {
  id: string;
  url: string;
  /** Seconds into the shot. */
  start: number;
  /** 1 is as recorded. */
  volume: number;
}

export interface SoundShape {
  /** Seconds, as decoded. */
  duration: number;
  /** Loudness from 0 to 1, in even steps across the sound. */
  peaks: Float32Array;
}

let context: AudioContext | null = null;
const decoded = new Map<string, Promise<AudioBuffer>>();

function audio(): AudioContext {
  context ??= new AudioContext();
  return context;
}

/** The decoded audio of a file, read once per address. */
export function loadBuffer(url: string): Promise<AudioBuffer> {
  let p = decoded.get(url);
  if (!p) {
    p = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`The sound file could not be read (${res.status}).`);
        return res.arrayBuffer();
      })
      .then((data) => audio().decodeAudioData(data));
    p.catch((err) => {
      decoded.delete(url);
      log.error('decode.failed', err, { url });
    });
    decoded.set(url, p);
  }
  return p;
}

const PEAK_STEPS = 400;

/** How loud the sound is along its length, for drawing. */
export function shapeOf(buffer: AudioBuffer): SoundShape {
  const peaks = new Float32Array(PEAK_STEPS);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const per = Math.max(1, Math.floor(buffer.length / PEAK_STEPS));
  let top = 0;
  for (let s = 0; s < PEAK_STEPS; s++) {
    let max = 0;
    const from = s * per;
    const to = Math.min(buffer.length, from + per);
    // Every fourth sample is plenty to find the loudest point in a step
    for (let i = from; i < to; i += 4) {
      for (const ch of channels) {
        const v = Math.abs(ch[i]);
        if (v > max) max = v;
      }
    }
    peaks[s] = max;
    if (max > top) top = max;
  }
  if (top > 0) for (let s = 0; s < PEAK_STEPS; s++) peaks[s] = peaks[s] / top;
  return { duration: buffer.duration, peaks };
}

/** One playing of the soundtrack. Starting again from another time makes a new one. */
export class SoundMix {
  private sources: AudioBufferSourceNode[] = [];
  private master: GainNode | null = null;
  private startedAt = 0;
  private from = 0;
  /** Counts every start and stop, so a start that finishes reading files late knows it was overtaken. */
  private run = 0;
  playing = false;

  /** Where playback is in the shot, in seconds. */
  time(): number {
    if (!this.playing || !context) return this.from;
    return this.from + (context.currentTime - this.startedAt);
  }

  /** Plays every track that is heard at or after `from`. Tracks not yet decoded are read first. */
  async play(tracks: MixTrack[], from: number): Promise<void> {
    this.stop();
    const run = ++this.run;
    const ctx = audio();
    if (ctx.state === 'suspended') await ctx.resume();
    const buffers = await Promise.all(tracks.map((t) => loadBuffer(t.url).catch(() => null)));
    // Stopped or restarted while the files were read
    if (run !== this.run) return;
    const failedToLoad = buffers.filter((b) => !b).length;
    const master = ctx.createGain();
    master.connect(ctx.destination);
    const lead = 0.04;
    const now = ctx.currentTime + lead;
    tracks.forEach((t, i) => {
      const buffer = buffers[i];
      if (!buffer || t.volume <= 0 || t.start + buffer.duration <= from) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = t.volume;
      source.connect(gain).connect(master);
      const offset = Math.max(0, from - t.start);
      source.start(now + Math.max(0, t.start - from), offset);
      this.sources.push(source);
    });
    this.master = master;
    this.from = from;
    this.startedAt = now;
    this.playing = true;
    if (failedToLoad) log.warn('play.started', { from, tracks: tracks.length, failedToLoad });
    else log.info('play.started', { from, tracks: tracks.length });
  }

  /** Stops, and remembers where it stopped. */
  stop(): number {
    this.run++;
    const at = this.time();
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        // Already finished
      }
      s.disconnect();
    }
    this.sources = [];
    this.master?.disconnect();
    this.master = null;
    this.playing = false;
    this.from = at;
    return at;
  }
}
