import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AudioLines, Music, Pause, Play, SkipBack, Sparkles, Volume2, VolumeX, ZoomIn, ZoomOut } from 'lucide-react';
import { DEFAULT_SHOT_ID, trpc } from '../../core/sqliteClient';
import { FACTORY_DEFAULTS, SOUND_LENGTH, type StudioDefaults } from '../../core/studioSettings';
import type { CameraCut, FxMacroId, FxMacroInstance } from '../../core/types';
import { describePlace, type ScriptLine } from '../../core/scenes';
import { useShotScene } from '../sceneLive';
import { Segmented } from '../stage/Popover';
import { href as pageHref } from '../router';
import { loadBuffer, shapeOf, SoundMix, type SoundShape } from './mixer';
import {
  AudioTrackRecord,
  Busy,
  CastMember,
  CastPortrait,
  CharacterVoiceRecord,
  ErrorNote,
  errorText,
  FileButton,
  loadCast,
  PlayButton,
  PlayMeter,
  readAsDataUrl,
  ServiceStatus,
  SettingsLink,
  soundPlayer,
  useStopSoundOnLeave,
  useVoiceService,
} from './shared';

import { createClientLogger } from '../../core/clientLog';

const log = createClientLogger('sound');

type Kind = AudioTrackRecord['kind'];

const KINDS: Array<{ value: Kind; label: string }> = [
  { value: 'dialogue', label: 'Dialogue' },
  { value: 'sfx', label: 'Sound effect' },
  { value: 'music', label: 'Music' },
];

const EFFECT_IDEAS = [
  'Katana blades clashing with sparks in heavy rain',
  'A sudden dash that cracks the air like a sonic boom',
  'A heavy boot stamping on wet stone',
  'A low hum of gathering energy, slowly rising',
];

/** Plain names for the shot's visual effects, as the stage names them. */
const FX_NAMES: Record<FxMacroId, string> = {
  screenshake_heavy: 'Screen shake',
  screenshake_micro: 'Tremble',
  zoom_punch: 'Zoom punch',
  hitstop_freeze: 'Hitstop',
  impact_frame: 'Impact frame',
  slash_flash: 'Slash flash',
  speed_lines: 'Speed lines',
  chromatic_hit: 'Shockwave',
};

/** A sound effect that suits each visual effect, offered when the playhead is on one. */
const FX_SOUNDS: Record<FxMacroId, string> = {
  screenshake_heavy: 'A ground-shaking impact with rumbling debris',
  screenshake_micro: 'A low tremble, like distant thunder',
  zoom_punch: 'A fast whoosh rushing in close',
  hitstop_freeze: 'Two blades locking with a sharp metallic ring',
  impact_frame: 'A heavy hit landing with a deep thud',
  slash_flash: 'A katana slash that rings through the air',
  speed_lines: 'Rushing wind as someone dashes forward',
  chromatic_hit: 'A shockwave boom with a long ringing tail',
};

const seconds = (n: number) => `${Number(n.toFixed(1))} s`;
const clock = (sec: number) => {
  const s = Math.max(0, sec);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

/** How long an audio file really is, or null when the browser cannot tell. */
function measureLength(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = new Audio();
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    el.addEventListener('loadedmetadata', () => done(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null));
    el.addEventListener('error', () => done(null));
    el.src = url;
  });
}

interface ShotSound {
  duration: number;
  cuts: CameraCut[];
  fx: FxMacroInstance[];
}

/** A row of the timeline: one speaker's lines, the effects, or the music. */
interface Lane {
  id: string;
  title: string;
  kind: Kind;
  member: CastMember | null;
  tracks: Array<{ track: AudioTrackRecord; row: number }>;
  rows: number;
}

/** The script line a take was voiced from. Tracks carry it once the script layer is in; older ones do not. */
const scriptLineIdOf = (t: AudioTrackRecord): string | null => (t as AudioTrackRecord & { scriptLineId?: string | null }).scriptLineId ?? null;

const laneOf = (t: AudioTrackRecord) => (t.kind === 'dialogue' ? `dialogue:${t.characterId ?? 'other'}` : t.kind);

// ---------------------------------------------------------------- page

/** Everything heard in the shot, laid out in time: who speaks when, the effects, and the music. */
export const SoundPage: React.FC = () => {
  const { status } = useVoiceService();
  const [defaults, setDefaults] = useState<StudioDefaults>(FACTORY_DEFAULTS);
  const [tracks, setTracks] = useState<AudioTrackRecord[] | null>(null);
  const tracksRef = useRef<AudioTrackRecord[] | null>(null);
  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);
  const [cast, setCast] = useState<CastMember[]>([]);
  const [voices, setVoices] = useState<CharacterVoiceRecord[]>([]);
  const [shot, setShot] = useState<ShotSound>({ duration: 10, cuts: [], fx: [] });
  const [shapes, setShapes] = useState<Record<string, SoundShape>>({});
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [muted, setMuted] = useState<Set<string>>(new Set());
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [problem, setProblem] = useState('');
  const mix = useRef(new SoundMix());
  const frame = useRef(0);
  useStopSoundOnLeave();
  const { place, scene, version: sceneVersion } = useShotScene(DEFAULT_SHOT_ID);
  /** The script's lines by id, so a voiced take shows the words it was written with. */
  const lineById = useMemo(() => new Map((scene?.lines ?? []).map((l) => [l.id, l])), [scene]);
  /** Sound cues written for this shot, or for the scene as a whole. */
  const cues = useMemo(() => (scene?.lines ?? []).filter((l) => l.kind === 'sound' && (l.shotId === DEFAULT_SHOT_ID || l.shotId === null)), [scene]);

  const refreshTracks = useCallback(async () => {
    const list = await trpc.listAudioTracks.query({ shotId: DEFAULT_SHOT_ID });
    setTracks(list);
    return list;
  }, []);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const [members, assigned, , loaded] = await Promise.all([
        loadCast(),
        trpc.listCharacterVoices.query(),
        refreshTracks(),
        trpc.loadShot.query({ shotId: DEFAULT_SHOT_ID }).catch((err) => {
          log.warn('shot.load.failed', { shotId: DEFAULT_SHOT_ID }, err);
          return null;
        }),
      ]);
      setCast(members);
      setVoices(assigned);
      if (loaded) setShot({ duration: loaded.shot.duration, cuts: loaded.shot.cameraCuts, fx: loaded.shot.fxMacros });
    } catch (err) {
      log.error('load.failed', err, { shotId: DEFAULT_SHOT_ID });
      setLoadError('The sound for this shot could not be loaded. Check that the studio server is running, then try again.');
    }
  }, [refreshTracks]);

  // Voicing a scene from the Scenes tab or by an agent adds takes here; pick them up when the scenes change
  const seenVersion = useRef<number | null>(null);
  useEffect(() => {
    if (sceneVersion === null) return;
    const first = seenVersion.current === null;
    seenVersion.current = sceneVersion;
    if (!first) void refreshTracks().catch((err) => log.warn('tracks.refresh.failed', undefined, err));
  }, [sceneVersion, refreshTracks]);

  useEffect(() => {
    void load();
    trpc.studioSettings
      .query()
      .then((s) => setDefaults(s.defaults))
      .catch((err) => log.error('settings.load.failed', err));
  }, [load]);

  // Read each sound once: its waveform for the timeline, and its real length, kept when the saved one is a guess
  useEffect(() => {
    if (!tracks) return;
    let live = true;
    for (const t of tracks) {
      if (shapes[t.id]) continue;
      loadBuffer(t.audioUrl)
        .then((buffer) => {
          if (!live) return;
          const shape = shapeOf(buffer);
          setShapes((s) => ({ ...s, [t.id]: shape }));
          if (Math.abs(shape.duration - t.durationSec) > 0.05) {
            log.info('length.corrected', { trackId: t.id, from: t.durationSec, to: shape.duration });
            setTracks((list) => list?.map((x) => (x.id === t.id ? { ...x, durationSec: shape.duration } : x)) ?? list);
            void trpc.updateAudioTrack.mutate({ id: t.id, durationSec: Number(shape.duration.toFixed(3)) }).catch((err) => log.error('length.save.failed', err, { trackId: t.id }));
          }
        })
        .catch((err) => log.error('track.read.failed', err, { trackId: t.id }));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracks]);

  const castById = useMemo(() => new Map(cast.map((m) => [m.id, m])), [cast]);
  const lengthOf = useCallback((t: AudioTrackRecord) => shapes[t.id]?.duration ?? t.durationSec, [shapes]);
  const total = useMemo(() => Math.max(shot.duration, ...(tracks ?? []).map((t) => t.startTime + lengthOf(t)), 1), [shot.duration, tracks, lengthOf]);

  const lanes = useMemo<Lane[]>(() => {
    const list = tracks ?? [];
    const out: Lane[] = [];
    const speakers = [...new Set(list.filter((t) => t.kind === 'dialogue').map((t) => t.characterId ?? 'other'))];
    // Speakers in cast order, so the lanes read the same way as the cast list
    const order = (id: string) => {
      const i = cast.findIndex((m) => m.id === id);
      return i < 0 ? 999 : i;
    };
    speakers.sort((a, b) => order(a) - order(b));
    for (const id of speakers) {
      const member = castById.get(id) ?? null;
      out.push({ id: `dialogue:${id}`, title: member?.name ?? (id === 'other' ? 'Other dialogue' : id), kind: 'dialogue', member, tracks: [], rows: 1 });
    }
    if (speakers.length === 0) out.push({ id: 'dialogue:none', title: 'Dialogue', kind: 'dialogue', member: null, tracks: [], rows: 1 });
    out.push({ id: 'sfx', title: 'Effects', kind: 'sfx', member: null, tracks: [], rows: 1 });
    out.push({ id: 'music', title: 'Music', kind: 'music', member: null, tracks: [], rows: 1 });
    // Sounds that overlap in one lane stack in rows rather than hide each other
    for (const lane of out) {
      const mine = list.filter((t) => laneOf(t) === lane.id).sort((a, b) => a.startTime - b.startTime);
      const ends: number[] = [];
      for (const track of mine) {
        let row = ends.findIndex((end) => end <= track.startTime + 0.01);
        if (row < 0) row = ends.length;
        ends[row] = track.startTime + lengthOf(track);
        lane.tracks.push({ track, row });
      }
      lane.rows = Math.max(1, ends.length);
    }
    return out;
  }, [tracks, cast, castById, lengthOf]);

  // ------------------------------------------------ playing the soundtrack

  const stopMix = useCallback(() => {
    cancelAnimationFrame(frame.current);
    const at = mix.current.stop();
    log.info('play.stopped', { at: Number(at.toFixed(2)) });
    setPlaying(false);
    return at;
  }, []);

  const startMix = useCallback(
    async (from: number) => {
      soundPlayer.stop();
      cancelAnimationFrame(frame.current);
      const start = from >= total - 0.05 ? 0 : from;
      const audible = (tracks ?? []).filter((t) => !muted.has(laneOf(t))).map((t) => ({ id: t.id, url: t.audioUrl, start: t.startTime, volume: t.volume }));
      setPlaying(true);
      setPlayhead(start);
      try {
        await mix.current.play(audible, start);
      } catch (err) {
        log.error('play.failed', err, { from: start, tracks: audible.length });
        setPlaying(false);
        setProblem('The sound could not be played. Check that this browser is allowed to play audio, then try again.');
        return;
      }
      const tick = () => {
        if (!mix.current.playing) return;
        const t = mix.current.time();
        if (t >= total) {
          mix.current.stop();
          setPlaying(false);
          setPlayhead(total);
          return;
        }
        setPlayhead(t);
        frame.current = requestAnimationFrame(tick);
      };
      frame.current = requestAnimationFrame(tick);
    },
    [tracks, muted, total]
  );

  useEffect(() => () => void mix.current.stop(), []);

  // Playing one sound on its own stops the soundtrack, and the other way round
  const single = useSyncExternalStore(soundPlayer.subscribe, soundPlayer.getState);
  useEffect(() => {
    if (single.phase === 'playing' && mix.current.playing) setPlayhead(stopMix());
  }, [single.phase, stopMix]);

  const toggle = () => (playing ? setPlayhead(stopMix()) : void startMix(playhead));

  /** Moves the playhead; playback carries on from there. */
  const seek = (time: number) => {
    const t = Math.max(0, Math.min(total, time));
    if (playing) void startMix(t);
    else setPlayhead(t);
  };

  const toggleLane = (id: string) => {
    setMuted((m) => {
      const next = new Set(m);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // A lane muted while playing goes quiet at once
  useEffect(() => {
    if (mix.current.playing) void startMix(mix.current.time());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted]);

  // Space plays and pauses, unless a field has the keys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.repeat) return;
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, button, [role="slider"]')) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ------------------------------------------------ changing a sound

  const update = useCallback(async (id: string, patch: { startTime?: number; volume?: number }) => {
    const before = tracksRef.current?.find((t) => t.id === id);
    setTracks((list) => list?.map((t) => (t.id === id ? { ...t, ...patch } : t)) ?? list);
    try {
      const res = await trpc.updateAudioTrack.mutate({ id, ...patch });
      if (patch.startTime !== undefined) log.info('track.moved', { id, from: before?.startTime, to: patch.startTime });
      if (patch.volume !== undefined) log.info('track.volume', { id, from: before?.volume, to: patch.volume });
      setTracks((list) => list?.map((t) => (t.id === id ? { ...res.track, durationSec: t.durationSec } : t)) ?? list);
      setProblem('');
    } catch (err) {
      log.error('track.update.failed', err, { id, ...patch });
      setProblem(errorText(err, 'The change could not be saved. Try again.'));
      void refreshTracks();
    }
  }, [refreshTracks]);

  const remove = async (track: AudioTrackRecord) => {
    try {
      await trpc.deleteAudioTrack.mutate({ id: track.id });
      log.info('track.removed', { id: track.id, kind: track.kind });
      setSelected(null);
      await refreshTracks();
    } catch (err) {
      log.error('track.remove.failed', err, { id: track.id });
      setProblem(errorText(err, 'The sound could not be removed. Try again.'));
    }
  };

  const chosen = tracks?.find((t) => t.id === selected) ?? null;
  const fxAtPlayhead = shot.fx.find((f) => Math.abs(f.startTime - playhead) < 0.12) ?? null;

  return (
    <section className="workspace sound" aria-label="Sound">
      <div className="workspace-inner">
        <header className="workspace-heading">
          <div className="sound-title">
            <h1>Sound</h1>
            {place?.sceneId && (
              <p className="sound-place">
                <a href={pageHref(`scenes/${encodeURIComponent(place.sceneId)}`)}>{describePlace(place)}</a>
                {place.sceneTitle ? `, ${place.sceneTitle}` : ''}
              </p>
            )}
          </div>
          <ServiceStatus status={status} />
        </header>

        {loadError && (
          <div className="voice-error" role="alert">
            {loadError}
            <button type="button" className="btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}

        <section className="voice-panel sound-board" aria-label="The shot’s soundtrack">
          <div className="sound-transport">
            <button type="button" className="sound-play" aria-label={playing ? 'Pause the soundtrack' : 'Play the soundtrack'} disabled={!tracks?.length} onClick={toggle}>
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <button type="button" className="icon-btn" aria-label="Back to the start" data-tip="Back to the start" disabled={playhead === 0} onClick={() => seek(0)}>
              <SkipBack size={16} />
            </button>
            <p className="sound-clock" aria-live="off">
              <b>{clock(playhead)}</b> of {clock(total)}
            </p>
            <p className="sound-summary">
              {tracks === null
                ? ''
                : tracks.length === 0
                  ? 'Nothing is heard in this shot yet.'
                  : `${tracks.length === 1 ? '1 sound' : `${tracks.length} sounds`}. Space plays and pauses. Drag a sound to move it.`}
            </p>
          </div>

          {tracks === null && !loadError ? (
            <Busy>Loading the sound</Busy>
          ) : (
            <Timeline
              lanes={lanes}
              total={total}
              shot={shot}
              shapes={shapes}
              lengthOf={lengthOf}
              lineById={lineById}
              playhead={playhead}
              playing={playing}
              selected={selected}
              muted={muted}
              onSelect={setSelected}
              onSeek={seek}
              onMove={(id, startTime) => void update(id, { startTime })}
              onToggleLane={toggleLane}
            />
          )}
          {problem && <ErrorNote>{problem}</ErrorNote>}
        </section>

        <div className="sound-layout">
          {chosen ? (
            <Inspector
              key={chosen.id}
              track={chosen}
              line={lineById.get(scriptLineIdOf(chosen) ?? '') ?? null}
              sceneId={place?.sceneId ?? null}
              member={chosen.characterId ? (castById.get(chosen.characterId) ?? null) : null}
              length={lengthOf(chosen)}
              playhead={playhead}
              onChange={(patch) => void update(chosen.id, patch)}
              onRemove={() => void remove(chosen)}
              onClose={() => setSelected(null)}
            />
          ) : (
            <div className="voice-panel sound-inspector sound-inspector-empty">
              <AudioLines size={26} aria-hidden="true" />
              <p>{tracks?.length ? 'Choose a sound on the timeline to hear it alone, move it, change how loud it is, or remove it.' : 'Add a line of dialogue, a sound effect or music. Each one starts at a time you choose, and appears on the timeline above.'}</p>
              {shot.fx.length > 0 && (
                <p className="voice-hint">
                  The marks along the top of the timeline are the shot’s camera cuts and its visual effects. Click one to put the playhead there, then add a sound to match it.
                </p>
              )}
            </div>
          )}

          <AddSound
            cast={cast}
            voices={voices}
            status={status}
            defaults={defaults}
            playhead={playhead}
            fxAtPlayhead={fxAtPlayhead}
            cues={cues}
            sceneId={place?.sceneId ?? null}
            onAdded={async (id) => {
              await refreshTracks();
              if (id) setSelected(id);
            }}
          />
        </div>
      </div>
    </section>
  );
};

// ---------------------------------------------------------------- timeline

const LANE_ROW = 40;
const ZOOMS = [1, 2, 4, 8, 16];
const SNAP_PX = 7;

const Timeline: React.FC<{
  lanes: Lane[];
  total: number;
  shot: ShotSound;
  shapes: Record<string, SoundShape>;
  lengthOf: (t: AudioTrackRecord) => number;
  lineById: Map<string, ScriptLine>;
  playhead: number;
  playing: boolean;
  selected: string | null;
  muted: Set<string>;
  onSelect: (id: string | null) => void;
  onSeek: (time: number) => void;
  onMove: (id: string, startTime: number) => void;
  onToggleLane: (id: string) => void;
}> = ({ lanes, total, shot, shapes, lengthOf, lineById, playhead, playing, selected, muted, onSelect, onSeek, onMove, onToggleLane }) => {
  const area = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(800);
  // A long shot opens showing about half a minute; the whole shot is one step away
  const [zoom, setZoom] = useState(() => ZOOMS.find((z) => total / z <= 30) ?? ZOOMS[ZOOMS.length - 1]);
  const [drag, setDrag] = useState<{ id: string; start: number; snapped: number | null } | null>(null);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setViewport(Math.max(200, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const width = Math.max(560, viewport) * zoom;
  const pps = width / total;
  const x = (t: number) => t * pps;

  // While playing, the view follows the playhead
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const px = x(playhead);
    if (px < el.scrollLeft || px > el.scrollLeft + el.clientWidth - 48) el.scrollLeft = Math.max(0, px - 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playhead, playing]);

  /** Changes the zoom and keeps the playhead where it was on screen. */
  const zoomTo = (next: number) => {
    const el = scroller.current;
    const before = el ? x(playhead) - el.scrollLeft : 0;
    setZoom(next);
    requestAnimationFrame(() => {
      if (el) el.scrollLeft = Math.max(0, playhead * ((Math.max(560, viewport) * next) / total) - before);
    });
  };

  // Effects that land together share one mark
  const fxMarks = useMemo(() => {
    const groups: Array<{ time: number; names: string[]; id: string }> = [];
    for (const f of [...shot.fx].sort((a, b) => a.startTime - b.startTime)) {
      const last = groups.at(-1);
      if (last && f.startTime - last.time < 0.06) {
        if (!last.names.includes(FX_NAMES[f.macroId])) last.names.push(FX_NAMES[f.macroId]);
      } else groups.push({ time: f.startTime, names: [FX_NAMES[f.macroId]], id: f.id });
    }
    return groups;
  }, [shot.fx]);

  // Labelled ticks far enough apart to read; a quieter tick every second when there is room
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pps >= 56) ?? 120;
  const labels: number[] = [];
  for (let t = 0; t <= total + 0.001; t += step) labels.push(Number(t.toFixed(2)));
  const minor: number[] = [];
  if (pps >= 10) for (let t = 1; t < total; t += 1) if (Math.abs(t / step - Math.round(t / step)) > 0.001) minor.push(t);

  const cuts = shot.cuts.filter((c) => c.startTime > 0.01 && c.startTime < total);
  // Lines through the lanes only when the cuts are far enough apart to read
  const cutLines = cuts.length > 0 && (total / (cuts.length + 1)) * pps >= 36;
  const timeAt = (clientX: number) => {
    const rect = area.current!.getBoundingClientRect();
    return Math.max(0, Math.min(total, (clientX - rect.left) / pps));
  };

  /** Times a dragged sound is pulled to: the cuts, the effects, the playhead, and the edges of other sounds. */
  const magnets = (id: string) => {
    const list = [0, playhead, ...cuts.map((c) => c.startTime), ...shot.fx.map((f) => f.startTime)];
    for (const lane of lanes)
      for (const { track } of lane.tracks) {
        if (track.id === id) continue;
        list.push(track.startTime, track.startTime + lengthOf(track));
      }
    return list;
  };

  const startDrag = (e: React.PointerEvent, track: AudioTrackRecord) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.focus();
    const originX = e.clientX;
    const origin = track.startTime;
    const pulls = magnets(track.id);
    let moved = false;
    let latest = origin;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - originX;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      let t = Math.max(0, origin + dx / pps);
      let snapped: number | null = null;
      if (!ev.altKey) {
        const length = lengthOf(track);
        // Either edge of the sound may meet a mark
        for (const m of pulls) {
          if (Math.abs(x(t) - x(m)) <= SNAP_PX) {
            t = m;
            snapped = m;
            break;
          }
          if (Math.abs(x(t + length) - x(m)) <= SNAP_PX && m - length >= 0) {
            t = m - length;
            snapped = m;
            break;
          }
        }
        if (snapped === null) t = Math.round(t * 10) / 10;
      }
      latest = t;
      setDrag({ id: track.id, start: t, snapped });
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      setDrag(null);
      onSelect(track.id);
      if (moved && Math.abs(latest - origin) > 0.0005) onMove(track.id, latest);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const nudge = useRef<{ id: string; t: number; timer: number } | null>(null);
  const onClipKey = (e: React.KeyboardEvent, track: AudioTrackRecord) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const by = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1);
    const from = nudge.current?.id === track.id ? nudge.current.t : track.startTime;
    const t = Math.max(0, Math.round((from + by) * 10) / 10);
    if (nudge.current) window.clearTimeout(nudge.current.timer);
    // Held arrow keys move the sound on screen at once and save once they stop
    nudge.current = { id: track.id, t, timer: window.setTimeout(() => ((nudge.current = null), onMove(track.id, t)), 350) };
    setDrag({ id: track.id, start: t, snapped: null });
    window.setTimeout(() => setDrag((d) => (d?.id === track.id && !nudge.current ? null : d)), 400);
  };

  return (
    <div className="sound-timeline" style={{ '--sound-row': `${LANE_ROW}px` } as React.CSSProperties}>
      <div className="sound-lane-heads">
        <div className="sound-ruler-gap">
          <div className="sound-zoom" role="group" aria-label="Zoom">
            <button type="button" className="icon-btn" aria-label="Show more of the shot" data-tip="Zoom out" disabled={zoom === ZOOMS[0]} onClick={() => zoomTo(ZOOMS[ZOOMS.indexOf(zoom) - 1])}>
              <ZoomOut size={15} />
            </button>
            <span>{zoom === 1 ? 'Whole shot' : `${Math.round(total / zoom)} s`}</span>
            <button type="button" className="icon-btn" aria-label="Show less of the shot, larger" data-tip="Zoom in" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => zoomTo(ZOOMS[ZOOMS.indexOf(zoom) + 1])}>
              <ZoomIn size={15} />
            </button>
          </div>
        </div>
        {lanes.map((lane) => {
          const off = muted.has(lane.id);
          const Icon = lane.kind === 'music' ? Music : lane.kind === 'sfx' ? Sparkles : AudioLines;
          return (
            <div key={lane.id} className="sound-lane-head" data-muted={off} style={{ height: lane.rows * LANE_ROW + 8 }}>
              {lane.member ? <CastPortrait member={lane.member} size={26} /> : <Icon size={16} aria-hidden="true" className="sound-lane-icon" />}
              <span className="sound-lane-name">{lane.title}</span>
              {lane.tracks.length > 0 && (
                <button type="button" className="icon-btn sound-mute" aria-pressed={off} aria-label={off ? `Hear ${lane.title} again` : `Mute ${lane.title}`} data-tip={off ? 'Hear again' : 'Mute while listening'} onClick={() => onToggleLane(lane.id)}>
                  {off ? <VolumeX size={15} /> : <Volume2 size={15} />}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="sound-scroll" ref={scroller}>
        <div className="sound-area" ref={area} style={{ width }}>
          {/* Time, the camera cuts and the visual effects; clicking puts the playhead there */}
          <div
            className="sound-ruler"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              onSeek(timeAt(e.clientX));
            }}
          >
            {minor.map((t) => (
              <i key={`m${t}`} className="sound-tick" style={{ left: x(t) }} />
            ))}
            {labels.map((t, i) => (
              <span key={t} className={`sound-tick sound-tick-label${i === labels.length - 1 && x(t) > width - 30 ? ' last' : ''}`} style={{ left: x(t) }}>
                <b>{t}</b>
              </span>
            ))}
            {cuts.map((c, i) => (
              <button
                key={c.id}
                type="button"
                className="sound-mark sound-cut"
                style={{ left: x(c.startTime) }}
                aria-label={`Camera cut ${i + 2} at ${seconds(c.startTime)}${c.actLabel ? `, ${c.actLabel}` : ''}`}
                data-tip={`Cut ${i + 2}${c.actLabel ? `: ${c.actLabel}` : ''}`}
                onClick={() => onSeek(c.startTime)}
              />
            ))}
            {fxMarks.map((f) => (
              <button
                key={f.id}
                type="button"
                className="sound-mark sound-fx"
                style={{ left: x(f.time) }}
                aria-label={`${f.names.join(' and ')} at ${seconds(f.time)}`}
                data-tip={`${f.names.join(', ')} at ${seconds(f.time)}`}
                onClick={() => onSeek(f.time)}
              />
            ))}
          </div>

          {lanes.map((lane) => (
            <div
              key={lane.id}
              className="sound-lane"
              data-muted={muted.has(lane.id)}
              style={{ height: lane.rows * LANE_ROW + 8 }}
              onPointerDown={(e) => {
                if (e.target !== e.currentTarget) return;
                onSelect(null);
                onSeek(timeAt(e.clientX));
              }}
            >
              {lane.tracks.length === 0 && <span className="sound-lane-empty">{lane.kind === 'dialogue' ? 'No lines yet' : lane.kind === 'sfx' ? 'No effects yet' : 'No music yet'}</span>}
              {lane.tracks.map(({ track, row }) => {
                const start = drag?.id === track.id ? drag.start : track.startTime;
                const length = lengthOf(track);
                const color = lane.member?.color;
                return (
                  <button
                    key={track.id}
                    type="button"
                    className="sound-clip"
                    data-kind={track.kind}
                    data-selected={selected === track.id}
                    data-dragging={drag?.id === track.id}
                    style={{ left: x(start), width: Math.max(6, x(length)), top: 4 + row * LANE_ROW, ...(color ? ({ '--clip': color } as React.CSSProperties) : {}) }}
                    aria-label={`${clipTitle(track, lineById.get(scriptLineIdOf(track) ?? ''))}, ${seconds(start)} to ${seconds(start + length)}`}
                    aria-pressed={selected === track.id}
                    onPointerDown={(e) => startDrag(e, track)}
                    onKeyDown={(e) => onClipKey(e, track)}
                    onClick={(e) => {
                      // Keyboard activation; a pointer press is handled by the drag
                      if (e.detail === 0) onSelect(track.id);
                    }}
                  >
                    <Wave shape={shapes[track.id]} volume={track.volume} />
                    <span>{clipTitle(track, lineById.get(scriptLineIdOf(track) ?? ''))}</span>
                  </button>
                );
              })}
            </div>
          ))}

          {cutLines &&
            cuts.map((c) => (
              <i key={`l${c.id}`} className="sound-cut-line" style={{ left: x(c.startTime) }} aria-hidden="true" />
            ))}
          {drag?.snapped != null && <i className="sound-snap-line" style={{ left: x(drag.snapped) }} aria-hidden="true" />}
          <i className="sound-playhead" style={{ left: x(Math.min(playhead, total)) }} aria-hidden="true" />
        </div>
      </div>
    </div>
  );
};

function clipTitle(t: AudioTrackRecord, line?: ScriptLine | null): string {
  // A take from the script is named by the script's words, which are the ones to read against the picture
  if (line && t.kind === 'dialogue') return `“${line.text}”`;
  if (t.provider === 'local-upload') return t.label;
  return t.kind === 'dialogue' ? `“${t.textOrPrompt}”` : t.textOrPrompt;
}

/** The sound's waveform, drawn to fill its clip and scaled by its volume. */
const Wave: React.FC<{ shape?: SoundShape; volume: number }> = ({ shape, volume }) => {
  const path = useMemo(() => {
    if (!shape) return '';
    const n = shape.peaks.length;
    // A quieter sound draws smaller, never quite flat
    const gain = Math.min(1, 0.25 + 0.75 * volume);
    let top = '';
    let bottom = '';
    for (let i = 0; i < n; i++) {
      const h = Math.max(0.02, shape.peaks[i] * gain) * 46;
      top += `${i === 0 ? 'M' : 'L'}${i},${50 - h}`;
      bottom = `L${i},${50 + h}` + bottom;
    }
    return `${top}${bottom}Z`;
  }, [shape, volume]);
  if (!path) return null;
  return (
    <svg className="sound-wave" viewBox={`0 0 ${shape!.peaks.length - 1} 100`} preserveAspectRatio="none" aria-hidden="true">
      <path d={path} />
    </svg>
  );
};

// ---------------------------------------------------------------- one sound

const Inspector: React.FC<{
  track: AudioTrackRecord;
  /** The script line this take was voiced from, when it came from the script. */
  line: ScriptLine | null;
  sceneId: string | null;
  member: CastMember | null;
  length: number;
  playhead: number;
  onChange: (patch: { startTime?: number; volume?: number }) => void;
  onRemove: () => void;
  onClose: () => void;
}> = ({ track, line, sceneId, member, length, playhead, onChange, onRemove, onClose }) => {
  const [start, setStart] = useState(String(Number(track.startTime.toFixed(2))));
  const [volume, setVolume] = useState(Math.round(track.volume * 100));
  const [confirming, setConfirming] = useState(false);
  const volumeTimer = useRef(0);

  useEffect(() => setStart(String(Number(track.startTime.toFixed(2)))), [track.startTime]);
  useEffect(() => setVolume(Math.round(track.volume * 100)), [track.volume]);
  useEffect(() => () => window.clearTimeout(volumeTimer.current), []);

  const commitStart = () => {
    const n = Number(start);
    if (!Number.isFinite(n) || n < 0) return setStart(String(Number(track.startTime.toFixed(2))));
    if (Math.abs(n - track.startTime) > 0.0005) onChange({ startTime: n });
  };

  const kindName = track.kind === 'dialogue' ? 'Dialogue' : track.kind === 'sfx' ? 'Sound effect' : 'Music';
  const source = track.provider === 'local-upload' ? 'an uploaded file' : track.provider === 'elevenlabs' ? 'ElevenLabs' : track.provider.includes('sapi') || track.provider.includes('local') ? 'a voice built into this computer' : track.provider;

  return (
    <section className="voice-panel sound-inspector" aria-label="The chosen sound">
      <header className="sound-inspector-head">
        {member ? <CastPortrait member={member} size={40} /> : <span className="sound-inspector-icon">{track.kind === 'music' ? <Music size={18} /> : <Sparkles size={18} />}</span>}
        <div>
          <h2>{clipTitle(track, line)}</h2>
          <p>
            {line ? 'A line from the script' : member ? `${kindName}, spoken by ${member.name}` : kindName}
            {line && member ? `, spoken by ${member.name}` : ''}. Made with {source}.
          </p>
          {line?.voiceStale && (
            <p className="sound-stale" role="note">
              The script has changed since this was spoken.{sceneId && <> <a href={pageHref(`scenes/${encodeURIComponent(sceneId)}`)}>Open the script</a></>}
            </p>
          )}
        </div>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Done
        </button>
      </header>

      <div className="sound-inspector-play">
        <PlayButton id={`track:${track.id}`} source={track.audioUrl} what={track.label} />
        <PlayMeter id={`track:${track.id}`} lengthSec={length} />
      </div>

      <div className="sound-inspector-fields">
        <label className="field">
          <span>Starts at (seconds)</span>
          <input
            type="number"
            min={0}
            step={0.1}
            value={start}
            onChange={(e) => setStart(e.target.value)}
            onBlur={commitStart}
            onKeyDown={(e) => e.key === 'Enter' && commitStart()}
          />
        </label>
        <button type="button" className="btn" disabled={Math.abs(playhead - track.startTime) < 0.05} onClick={() => onChange({ startTime: Number(playhead.toFixed(2)) })}>
          Move to the playhead
        </button>
        <p className="sound-inspector-length">
          Ends at {seconds(track.startTime + length)}, {seconds(length)} long
        </p>
      </div>

      <label className="slider sound-volume">
        <span className="slider-label">Volume</span>
        <input
          type="range"
          min={0}
          max={150}
          step={5}
          value={volume}
          style={{ '--fill': `${(volume / 150) * 100}%` } as React.CSSProperties}
          onChange={(e) => {
            const v = Number(e.target.value);
            setVolume(v);
            window.clearTimeout(volumeTimer.current);
            volumeTimer.current = window.setTimeout(() => onChange({ volume: v / 100 }), 300);
          }}
        />
        <output>{volume === 100 ? 'As made' : `${volume}%`}</output>
      </label>

      <div className="sound-inspector-remove">
        {confirming ? (
          <div className="settings-confirm" role="group" aria-label="Remove this sound">
            <p>Remove this sound from the shot? Its audio file is deleted, and it cannot be brought back.</p>
            <div className="voice-actions">
              <button type="button" className="btn danger" onClick={onRemove}>
                Remove the sound
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn btn-quiet" onClick={() => setConfirming(true)}>
            Remove from the shot
          </button>
        )}
      </div>
    </section>
  );
};

// ---------------------------------------------------------------- adding sound

const AddSound: React.FC<{
  cast: CastMember[];
  voices: CharacterVoiceRecord[];
  status: ReturnType<typeof useVoiceService>['status'];
  defaults: StudioDefaults;
  playhead: number;
  fxAtPlayhead: FxMacroInstance | null;
  /** Sound cues the script asks for in this shot, offered as ideas before the general ones. */
  cues: ScriptLine[];
  sceneId: string | null;
  onAdded: (id: string | null) => Promise<void>;
}> = ({ cast, voices, status, defaults, playhead, fxAtPlayhead, cues, sceneId, onAdded }) => {
  const [kind, setKind] = useState<Kind>('dialogue');
  const [speakerId, setSpeakerId] = useState('');
  const [line, setLine] = useState('');
  const [effect, setEffect] = useState('');
  const [music, setMusic] = useState('');
  const [startsAt, setStartsAt] = useState(0);
  /** A length the person typed for effects or for music. Until then the length comes from Settings. */
  const [lengths, setLengths] = useState<{ sfx: number | null; music: number | null }>({ sfx: null, music: null });
  const [busy, setBusy] = useState<'generating' | 'uploading' | null>(null);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');

  // New sound starts where the playhead is, until a time is typed
  useEffect(() => setStartsAt(Number(playhead.toFixed(1))), [playhead]);
  useEffect(() => setSpeakerId((id) => (id && cast.some((m) => m.id === id) ? id : (cast[0]?.id ?? ''))), [cast]);

  const connected = Boolean(status?.connected);
  const speaker = cast.find((m) => m.id === speakerId) ?? null;
  const speakerVoice = voices.find((v) => v.characterId === speakerId) ?? null;
  const description = kind === 'sfx' ? effect : music;
  const localSfx = Boolean(status?.localSfxAvailable);
  const needsElevenLabs = (kind !== 'dialogue' && !localSfx) || speakerVoice?.provider === 'elevenlabs';
  /** Someone with no voice can still speak with a voice built into this computer, unless those are switched off. */
  const speakerCanSpeak = Boolean(speakerVoice) || status?.offlineVoices !== false;
  const length = kind === 'music' ? (lengths.music ?? defaults.musicLengthSec) : (lengths.sfx ?? defaults.effectLengthSec);
  const canGenerate = busy === null && (!needsElevenLabs || connected) && (kind === 'dialogue' ? Boolean(speaker && line.trim() && speakerCanSpeak) : description.trim().length >= 3);
  const safeStart = Math.max(0, Number.isFinite(startsAt) ? startsAt : 0);
  const ideas = fxAtPlayhead ? [FX_SOUNDS[fxAtPlayhead.macroId], ...EFFECT_IDEAS.slice(0, 3)] : EFFECT_IDEAS;

  const generate = async () => {
    if (!canGenerate) return;
    setBusy('generating');
    setError('');
    setSaid('');
    try {
      if (kind === 'dialogue' && speaker) {
        const res = await trpc.generateVoiceLine.mutate({ shotId: DEFAULT_SHOT_ID, characterId: speaker.id, text: line.trim(), label: `${speaker.name}: ${line.trim().slice(0, 60)}`, startTime: safeStart });
        setLine('');
        log.info('track.added', { kind: 'dialogue', source: 'voice', trackId: res.track.id, characterId: speaker.id, startTime: safeStart });
        setSaid(`${speaker.name}’s line was added at ${seconds(safeStart)}.`);
        await onAdded(res.track.id);
      } else if (kind !== 'dialogue') {
        const durationSec = Math.min(SOUND_LENGTH.max, Math.max(SOUND_LENGTH.min, Number.isFinite(length) ? length : kind === 'music' ? defaults.musicLengthSec : defaults.effectLengthSec));
        const res = await trpc.generateSfxOrMusic.mutate({ shotId: DEFAULT_SHOT_ID, kind, prompt: description.trim(), startTime: safeStart, durationSec });
        log.info('track.added', { kind, source: 'generated', trackId: res.track.id, startTime: safeStart, durationSec });
        setSaid(`The ${kind === 'music' ? 'music' : 'sound effect'} was added at ${seconds(safeStart)}.`);
        await onAdded(res.track.id);
      }
    } catch (err) {
      log.error('generate.failed', err, { kind, startTime: safeStart });
      setError(errorText(err, 'The sound could not be generated. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const upload = async ([file]: File[]) => {
    setBusy('uploading');
    setError('');
    setSaid('');
    try {
      const [dataUrl, measured] = await Promise.all([readAsDataUrl(file), measureLength(file)]);
      const res = await trpc.importAudioTrack.mutate({
        shotId: DEFAULT_SHOT_ID,
        kind,
        characterId: kind === 'dialogue' ? (speaker?.id ?? null) : null,
        label: file.name,
        startTime: safeStart,
        durationSec: Math.max(0.5, measured ?? (kind === 'music' ? 30 : 4)),
        volume: 1,
        dataUrl,
      });
      log.info('track.added', { kind, source: 'upload', trackId: res.track.id, size: file.size, startTime: safeStart });
      setSaid(`${file.name} was added at ${seconds(safeStart)}.`);
      await onAdded(res.track.id);
    } catch (err) {
      log.error('upload.failed', err, { kind, size: file.size });
      setError(errorText(err, 'The file could not be added. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="voice-panel sound-add"
      aria-label="Add sound"
      onSubmit={(e) => {
        e.preventDefault();
        void generate();
      }}
    >
      <header className="voice-panel-heading">
        <h2>Add sound</h2>
      </header>
      <Segmented
        label="Kind of sound"
        value={kind}
        options={KINDS}
        onChange={(k) => {
          setKind(k);
          setError('');
          setSaid('');
        }}
      />

      {kind === 'dialogue' ? (
        <>
          <label className="field">
            <span>Who speaks</span>
            <span className="sound-speaker">
              {speaker && <CastPortrait member={speaker} size={32} />}
              <select value={speakerId} disabled={busy !== null || cast.length === 0} onChange={(e) => setSpeakerId(e.target.value)}>
                {cast.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </span>
          </label>
          {speaker && !speakerVoice && (
            <p className="voice-hint">
              {speakerCanSpeak
                ? `${speaker.name} has no voice yet, so the line will be spoken by a voice built into this computer. `
                : `${speaker.name} has no voice yet, so there is nothing to speak the line with. `}
              Give {speaker.name} a voice on the <a href={pageHref('voices')}>Voices</a> page{speakerCanSpeak ? '.' : ', or upload a recording.'}
            </p>
          )}
          <label className="field">
            <span>Line</span>
            <textarea rows={3} value={line} disabled={busy !== null} placeholder={speaker ? `What ${speaker.name} says` : 'What is said'} onChange={(e) => setLine(e.target.value)} />
          </label>
        </>
      ) : (
        <>
          <label className="field">
            <span>{kind === 'sfx' ? 'Describe the sound' : 'Describe the music'}</span>
            <textarea
              rows={3}
              value={description}
              disabled={busy !== null}
              placeholder={kind === 'sfx' ? 'What happens, what it hits, and where' : 'Mood, instruments and pace'}
              onChange={(e) => (kind === 'sfx' ? setEffect(e.target.value) : setMusic(e.target.value))}
            />
          </label>
          {cues.length > 0 && (
            <div className="sound-ideas sound-cues" role="group" aria-labelledby="sound-cues-label">
              <span id="sound-cues-label">From the script</span>
              {cues.map((cue) => (
                <button
                  key={cue.id}
                  type="button"
                  className="btn btn-quiet"
                  disabled={busy !== null}
                  title={cue.direction || undefined}
                  onClick={() => {
                    // A cue is an idea for the box, not a sound yet: nothing is generated until the person asks
                    (kind === 'music' ? setMusic : setEffect)(cue.text);
                    log.info('cue.used', { lineId: cue.id, sceneId, kind });
                  }}
                >
                  {cue.text}
                </button>
              ))}
            </div>
          )}
          {kind === 'sfx' && (
            <div className="sound-ideas" role="group" aria-labelledby="sound-ideas-label">
              <span id="sound-ideas-label">{fxAtPlayhead ? `For the ${FX_NAMES[fxAtPlayhead.macroId].toLowerCase()} at ${seconds(fxAtPlayhead.startTime)}, or another idea` : 'Or start from one of these'}</span>
              {ideas.map((idea) => (
                <button key={idea} type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => setEffect(idea)}>
                  {idea}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <div className="sound-timing">
        <label className="field">
          <span>Starts at (seconds)</span>
          <input type="number" min={0} max={600} step={0.1} value={startsAt} disabled={busy !== null} onChange={(e) => setStartsAt(e.target.valueAsNumber)} />
        </label>
        {kind !== 'dialogue' && (
          <label className="field">
            <span>Length (seconds)</span>
            <input
              type="number"
              min={SOUND_LENGTH.min}
              max={SOUND_LENGTH.max}
              step={0.5}
              value={Number.isFinite(length) ? length : ''}
              disabled={busy !== null}
              onChange={(e) => {
                const typed = e.target.valueAsNumber;
                setLengths((l) => ({ ...l, [kind === 'music' ? 'music' : 'sfx']: typed }));
              }}
            />
          </label>
        )}
      </div>
      <p className="voice-hint sound-timing-hint">Click the timeline to choose a time. New sound starts at the playhead.</p>

      {needsElevenLabs && !connected && status && (
        <p className="notice">
          {kind === 'dialogue'
            ? `${speaker?.name ?? 'This cast member'} has an ElevenLabs voice, and ElevenLabs is not connected. `
            : `Generating ${kind === 'music' ? 'music' : 'a sound effect'} needs ElevenLabs, which is not connected. `}
          <SettingsLink />, or upload {kind === 'dialogue' ? 'a recording' : 'a file of your own'}.
        </p>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {said && (
        <p className="voice-said" role="status">
          {said}
        </p>
      )}

      <div className="voice-actions">
        <button type="submit" className="btn primary" disabled={!canGenerate}>
          {kind === 'dialogue' ? 'Add line' : kind === 'sfx' ? 'Generate sound effect' : 'Generate music'}
        </button>
        <FileButton accept="audio/mpeg,audio/wav,audio/ogg,.mp3,.wav,.ogg" disabled={busy !== null} onFiles={(files) => void upload(files)}>
          {kind === 'dialogue' ? 'Upload a recording' : 'Upload a file'}
        </FileButton>
        {busy === 'generating' && <Busy>{kind === 'dialogue' ? 'Generating the line' : 'Generating. This can take a little while.'}</Busy>}
        {busy === 'uploading' && <Busy>Adding the file</Busy>}
      </div>
    </form>
  );
};
