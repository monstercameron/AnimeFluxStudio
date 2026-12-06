import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';
import type { VoiceCatalog, VoiceCatalogEntry, VoiceServiceStatus } from '../../../server/audioEngine';
import type { AudioTrackRecord, CharacterVoiceRecord } from '../../../server/db';
import { DEFAULT_SHOT_ID, trpc } from '../../core/sqliteClient';
import { lookFromCharacter, Portrait, PortraitLook } from '../Portrait';
import { splitActorName } from '../stage/shotModel';
import { href as pageHref } from '../router';
import '../voice.css';
import { createClientLogger } from '../../core/clientLog';

const log = createClientLogger('voices');

export type { AudioTrackRecord, CharacterVoiceRecord, VoiceCatalog, VoiceCatalogEntry, VoiceServiceStatus };

// ---------------------------------------------------------------- cast

export interface CastMember {
  id: string;
  /** The name people call them: "Kuro", not "Kuro (Crimson Ronin)". */
  name: string;
  /** What they are in the story, when the cast page says. */
  role: string;
  /** Their strongest costume colour, as used on the timesheet. */
  color: string;
  inShot: boolean;
  /** Free text about how they behave, used to pick a fitting sample line. */
  traits: string;
  /** Colours for the portrait of an actor who is in the shot but not on the cast page. */
  look?: PortraitLook;
  /** The series the character belongs to, when they come from the cast page. */
  seriesId?: string;
}

/**
 * The character's picture, the same one used everywhere else in the studio. Someone in the shot is ringed
 * in their timesheet colour; the rest of the cast has no ring.
 */
export const CastPortrait: React.FC<{ member: CastMember; size: number }> = ({ member, size }) => (
  <Portrait id={member.id} size={size} ring={member.inShot ? member.color : undefined} look={member.look} name={member.name} />
);

/** Everyone who can be given a voice: the actors in the shot first, then the rest of the cast page's roster. */
export async function loadCast(): Promise<CastMember[]> {
  const [roster, loaded] = await Promise.all([
    trpc.listRosterCharacters.query(),
    trpc.loadShot.query({ shotId: DEFAULT_SHOT_ID }).catch((err) => {
      log.warn('shot.load.failed', { shotId: DEFAULT_SHOT_ID }, err);
      return null;
    }),
  ]);
  const members = new Map<string, CastMember>();
  for (const actor of loaded?.shot.actors ?? []) {
    const { name, epithet } = splitActorName(actor.character.name);
    members.set(actor.character.id, {
      id: actor.character.id,
      name,
      role: epithet,
      color: actor.character.palette.accent || actor.character.palette.outfitPrimary,
      inShot: true,
      traits: epithet,
      look: lookFromCharacter(actor.character),
    });
  }
  for (const r of roster) {
    const { name, epithet } = splitActorName(r.name);
    const onStage = members.get(r.id);
    members.set(r.id, {
      id: r.id,
      name,
      role: r.archetype || epithet,
      color: onStage?.color ?? (r.accentHex || r.outfitPrimaryHex),
      inShot: Boolean(onStage),
      traits: `${r.archetype} ${r.personality}`,
      seriesId: r.seriesId,
    });
  }
  return [...members.values()].sort((a, b) => Number(b.inShot) - Number(a.inShot));
}

export function possessive(name: string): string {
  return `${name}’s`;
}

const SAMPLE_LINES: Array<{ when: RegExp; line: string }> = [
  { when: /stoic|brooding|speaks rarely|ronin/i, line: 'Your blade is already too slow.' },
  { when: /composed|elegan|aristocrat|precision|duelist/i, line: 'You fight well. It will not be enough.' },
  { when: /shy|gentle|hesitan/i, line: 'I did not want this fight. I am still going to finish it.' },
  { when: /dry humou?r|sparingly|counts/i, line: 'Three. Two. One. Mind your head.' },
  { when: /grappl|wrestl|bare-handed/i, line: 'Come closer. I only need one hand on you.' },
  { when: /lead|boxer|dream|protagonist/i, line: 'I am not done. Not while I can still stand.' },
];

/** A short line that suits the cast member, to try a voice with. */
export function sampleLineFor(member: CastMember): string {
  return SAMPLE_LINES.find((s) => s.when.test(member.traits))?.line ?? `I am ${member.name}. Stand aside, or stand ready.`;
}

// ---------------------------------------------------------------- voices

const LABEL_ORDER = ['gender', 'age', 'accent', 'language', 'descriptive', 'description', 'use_case'];

let languageNames: Intl.DisplayNames | null = null;

/** "en" as "English". Anything that is not a language code is left as it is. */
function languageName(value: string): string {
  if (!/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(value)) return value;
  try {
    languageNames ??= new Intl.DisplayNames(['en'], { type: 'language' });
    return languageNames.of(value) ?? value;
  } catch {
    return value;
  }
}

/** The descriptive labels of a voice as one readable line: "Female, young, American, calm". */
export function describeVoice(voice: Pick<VoiceCatalogEntry, 'labels'>): string {
  const keys = [...LABEL_ORDER.filter((k) => voice.labels[k]), ...Object.keys(voice.labels).filter((k) => !LABEL_ORDER.includes(k))];
  const words = keys
    .map((k) => {
      const value = String(voice.labels[k] ?? '').replace(/_/g, ' ').trim();
      if (k === 'language') return languageName(value).replace(/^\p{L}/u, (c) => c.toUpperCase());
      return k === 'accent' ? value.replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : value.toLowerCase();
    })
    .filter(Boolean);
  const line = [...new Set(words)].join(', ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Voices made in this account, which can also be deleted from it. */
export function customVoiceKind(voice: Pick<VoiceCatalogEntry, 'provider' | 'category'>): 'Designed' | 'Cloned' | null {
  if (voice.provider !== 'elevenlabs') return null;
  if (voice.category === 'generated') return 'Designed';
  if (voice.category === 'cloned' || voice.category === 'professional') return 'Cloned';
  return null;
}

/** Where a saved voice comes from, in the person's words. */
export function voiceSourceName(provider: CharacterVoiceRecord['provider']): string {
  if (provider === 'fish-drama3') return 'Fish Audio Drama 3 (Local GPU)';
  if (provider === 'elevenlabs') return 'ElevenLabs voice';
  if (provider === 'local-sapi') return 'Built into this computer';
  return 'Local speech server';
}

// ---------------------------------------------------------------- messages

/** A failure as a sentence the person can act on. Server messages are already written that way. */
export function errorText(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : '';
  if (!message || message.startsWith('[') || message.startsWith('{')) return fallback;
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return 'The studio server is not answering. Check that it is running, then try again.';
  }
  return message;
}

export const ErrorNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="voice-error" role="alert">
    {children}
  </p>
);

export const Busy: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="voice-busy" role="status">
    <i aria-hidden="true" />
    {children}
  </span>
);

// ---------------------------------------------------------------- ElevenLabs connection

export function useVoiceService() {
  const [status, setStatus] = useState<VoiceServiceStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await trpc.voiceServiceStatus.query());
    } catch (err) {
      log.warn('service.status.failed', undefined, err);
      setStatus(null);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { status, setStatus, refresh };
}

/** Says whether ElevenLabs is connected. The key and everything about it are managed in one place: Settings. */
export const ServiceStatus: React.FC<{ status: VoiceServiceStatus | null }> = ({ status }) => {
  if (!status) return null;
  const refused = status.connected && status.lastCall === 'rejected';
  const state = refused ? 'refused' : status.connected ? 'on' : 'off';
  return (
    <p className="voice-service" data-state={state} role="status">
      <i aria-hidden="true" />
      {refused ? (
        <span>
          ElevenLabs did not accept the key. <a href={pageHref('settings')}>Check it in Settings</a>
        </span>
      ) : status.connected ? (
        <span>ElevenLabs connected</span>
      ) : (
        <span>
          ElevenLabs not connected. <a href={pageHref('settings')}>Set it up in Settings</a>
        </span>
      )}
    </p>
  );
};

/** The link the "not connected" notes end with. */
export const SettingsLink: React.FC = () => <a href={pageHref('settings')}>Set it up in Settings</a>;

// ---------------------------------------------------------------- playback

type Phase = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

interface Playback {
  id: string | null;
  phase: Phase;
  /** Seconds played and total length, once known. */
  time: number;
  duration: number;
}

const IDLE: Playback = { id: null, phase: 'idle', time: 0, duration: 0 };

/** One sound at a time across the page: starting a second stops the first. */
class SoundPlayer {
  private audio: HTMLAudioElement | null = null;
  private state: Playback = IDLE;
  private listeners = new Set<() => void>();
  /** Lengths learned by playing, so a sound still shows how long it is after it stops. */
  readonly lengths = new Map<string, number>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = () => this.state;

  private set(patch: Partial<Playback>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  private element(): HTMLAudioElement {
    if (this.audio) return this.audio;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.addEventListener('timeupdate', () => this.set({ time: audio.currentTime }));
    audio.addEventListener('durationchange', () => {
      const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (duration > 0 && this.state.id) this.lengths.set(this.state.id, duration);
      this.set({ duration });
    });
    audio.addEventListener('playing', () => this.set({ phase: 'playing' }));
    audio.addEventListener('pause', () => {
      if (!audio.ended && this.state.phase === 'playing') this.set({ phase: 'paused' });
    });
    audio.addEventListener('ended', () => this.set({ phase: 'idle', time: 0 }));
    audio.addEventListener('error', () => {
      log.error('audio.failed', undefined, { id: this.state.id });
      if (this.state.id) this.set({ phase: 'error' });
    });
    this.audio = audio;
    return audio;
  }

  /** Starts a sound from the beginning. `source` is a URL, or a function that makes one. */
  async play(id: string, source: string | (() => Promise<string>)) {
    const audio = this.element();
    audio.pause();
    this.set({ id, phase: 'loading', time: 0, duration: 0 });
    try {
      const url = typeof source === 'string' ? source : await source();
      if (this.state.id !== id) return;
      audio.src = url;
      audio.currentTime = 0;
      await audio.play();
    } catch (err) {
      log.error('play.failed', err, { id });
      if (this.state.id === id) this.set({ phase: 'error' });
    }
  }

  async toggle(id: string, source: string | (() => Promise<string>)) {
    const audio = this.element();
    if (this.state.id === id && this.state.phase === 'playing') return audio.pause();
    if (this.state.id === id && this.state.phase === 'paused') {
      await audio.play().catch((err) => {
        log.error('resume.failed', err, { id });
        this.set({ phase: 'error' });
      });
      return;
    }
    if (this.state.id === id && this.state.phase === 'loading') return;
    await this.play(id, source);
  }

  stop() {
    this.audio?.pause();
    this.state = IDLE;
    this.listeners.forEach((l) => l());
  }
}

export const soundPlayer = new SoundPlayer();

export function usePlayback(id: string): Playback {
  const state = useSyncExternalStore(soundPlayer.subscribe, soundPlayer.getState);
  return state.id === id ? state : IDLE;
}

/** Stops whatever is playing when the page that started it goes away. */
export function useStopSoundOnLeave() {
  useEffect(() => () => soundPlayer.stop(), []);
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Play and pause for one sound. `what` names it for screen readers: "Rachel", "the test line". */
export const PlayButton: React.FC<{
  id: string;
  source: string | (() => Promise<string>);
  what: string;
  disabled?: boolean;
}> = ({ id, source, what, disabled }) => {
  const { phase } = usePlayback(id);
  const playing = phase === 'playing';
  return (
    <button
      type="button"
      className="voice-play"
      data-phase={phase}
      disabled={disabled}
      aria-label={phase === 'error' ? `Could not play ${what}. Try again` : `${playing ? 'Pause' : 'Play'} ${what}`}
      aria-busy={phase === 'loading'}
      onClick={() => void soundPlayer.toggle(id, source)}
    >
      {playing ? <Pause size={14} /> : <Play size={14} />}
    </button>
  );
};

/** How far through a sound playback is, with the time alongside. */
export const PlayMeter: React.FC<{ id: string; lengthSec?: number }> = ({ id, lengthSec }) => {
  const { phase, time, duration } = usePlayback(id);
  const total = duration || soundPlayer.lengths.get(id) || lengthSec || 0;
  const active = phase === 'playing' || phase === 'paused';
  const fill = active && total > 0 ? Math.min(100, (time / total) * 100) : 0;
  return (
    <span className="voice-meter">
      <span className="voice-meter-track" aria-hidden="true">
        <i style={{ width: `${fill}%` }} />
      </span>
      <span className="voice-meter-time">
        {phase === 'error' ? 'Could not play' : active ? `${clock(time)} of ${clock(total)}` : total > 0 ? clock(total) : ''}
      </span>
    </span>
  );
};

// ---------------------------------------------------------------- small controls

export const Slider: React.FC<{
  label: string;
  hint: string;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}> = ({ label, hint, value, disabled, onChange }) => (
  <label className="slider" title={hint}>
    <span className="slider-label">{label}</span>
    <input
      type="range"
      min={0}
      max={100}
      step={5}
      value={Math.round(value * 100)}
      disabled={disabled}
      style={{ '--fill': `${Math.round(value * 100)}%` } as React.CSSProperties}
      onChange={(e) => onChange(Number(e.target.value) / 100)}
    />
    <output>{Math.round(value * 100)}%</output>
  </label>
);

/** A button that opens the file picker. The input itself stays out of the tab order. */
export const FileButton: React.FC<{
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  className?: string;
  onFiles: (files: File[]) => void;
  children: React.ReactNode;
}> = ({ accept, multiple, disabled, className = 'btn', onFiles, children }) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => input.current?.click()}>
        {children}
      </button>
      <input
        ref={input}
        className="voice-file-input"
        type="file"
        accept={accept}
        multiple={multiple}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
};

export function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`“${file.name}” could not be read. Choose the file again.`));
    reader.readAsDataURL(file);
  });
}

export function audioUrlFromBase64(base64: string, mediaType: string): string {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: mediaType }));
}
