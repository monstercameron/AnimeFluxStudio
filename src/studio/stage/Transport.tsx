import React, { useEffect, useRef } from 'react';
import { Eye, Keyboard, ListVideo, Maximize2, Minimize2, Pause, PenLine, Play, Repeat, SkipBack, SkipForward, StepBack, StepForward, Volume2, VolumeX } from 'lucide-react';
import type { PlaybackMode, RenderPassMode, ShotState } from '../../core/types';
import { createClientLogger } from '../../core/clientLog';
import { formatTimecode, Playhead, writeTimecode } from './playhead';
import { Popover, Segmented } from './Popover';
import { CutView, cutIndexAt } from './shotModel';
import { AddLine } from './AddLine';

const log = createClientLogger('stage');

interface TransportProps {
  shot: ShotState;
  cuts: CutView[];
  playhead: Playhead;
  isPlaying: boolean;
  loop: boolean;
  /** The shot's sound is silenced (it keeps its place, so unmuting picks up mid-line). */
  muted: boolean;
  onToggleMute: () => void;
  /** The end of a shot goes on into the next shot of its episode, so the whole episode plays through. */
  episode: boolean;
  onToggleEpisode: () => void;
  /** The shot being watched, for adding lines to it. */
  shotId: string;
  theater: boolean;
  editing: boolean;
  captions: boolean;
  onCaptionsChange: (on: boolean) => void;
  /** The camera angle's background reference over the picture, and how strongly (0..1). */
  plates: { on: boolean; opacity: number };
  onPlatesChange: (plates: { on: boolean; opacity: number }) => void;
  helpOpen: boolean;
  onHelpOpenChange: (open: boolean) => void;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onToggleTheater: () => void;
  onToggleEdit: () => void;
  onSeek: (time: number) => void;
  onPatchShot: (patch: Partial<ShotState>) => void;
}

const PASSES: Array<{ value: RenderPassMode; label: string; hint: string }> = [
  { value: 'guide', label: 'Cel', hint: 'Shaded preview with effects' },
  { value: 'flat', label: 'Flat', hint: 'Flat colours with ink outlines and no 3D shading' },
  { value: 'mask', label: 'Mask', hint: 'Flat colour per character, for separating them' },
  { value: 'depth', label: 'Depth', hint: 'Distance from the camera' },
  { value: 'edges', label: 'Line', hint: 'Outlines only' },
];

const MOTION: Array<{ value: PlaybackMode; label: string }> = [
  { value: 'smooth', label: 'Smooth' },
  { value: 'stepped', label: 'Stepped' },
];

const SHORTCUTS: Array<{ keys: string; does: string }> = [
  { keys: 'Space', does: 'Play or pause' },
  { keys: '← →', does: 'Step one frame' },
  { keys: 'Shift ← →', does: 'Previous or next cut' },
  { keys: ', .', does: 'Previous or next key pose' },
  { keys: 'Home End', does: 'Start or end of the shot' },
  { keys: 'C', does: 'Shot camera or free look' },
  { keys: 'L', does: 'Loop' },
  { keys: 'Shift E', does: 'Whole episode or this shot only' },
  { keys: 'M', does: 'Sound on or off' },
  { keys: 'T', does: 'Fold or open the timesheet' },
  { keys: 'F', does: 'Theater view' },
  { keys: 'E', does: 'Edit' },
  { keys: 'Ctrl Z', does: 'Undo' },
  { keys: 'Ctrl Shift Z', does: 'Redo' },
];

/** Play controls, timecode and the few viewing options, between the picture and the timesheet. */
export const Transport: React.FC<TransportProps> = ({
  shot,
  cuts,
  playhead,
  isPlaying,
  loop,
  muted,
  onToggleMute,
  episode,
  onToggleEpisode,
  shotId,
  theater,
  editing,
  captions,
  onCaptionsChange,
  plates,
  onPlatesChange,
  helpOpen,
  onHelpOpenChange,
  onTogglePlay,
  onToggleLoop,
  onToggleTheater,
  onToggleEdit,
  onSeek,
  onPatchShot,
}) => {
  const codeRef = useRef<HTMLSpanElement>(null);
  const { fps, duration } = shot;

  useEffect(() => {
    let last = '';
    const write = (t: number) => {
      const code = formatTimecode(t, fps);
      if (code === last || !codeRef.current) return;
      last = code;
      writeTimecode(codeRef.current, code);
    };
    write(playhead.time);
    return playhead.subscribe(write);
  }, [playhead, fps]);

  const seekBy = (how: string, t: number) => {
    log.debug('seek', { how, to: formatTimecode(t, fps) });
    onSeek(t);
  };

  const stepFrame = (dir: 1 | -1) => {
    const frame = Math.round(playhead.time * fps) + dir;
    seekBy('frame', Math.max(0, Math.min(duration, frame / fps)));
  };

  const jumpCut = (dir: 1 | -1) => {
    if (cuts.length === 0) return seekBy('cut', dir < 0 ? 0 : duration);
    const i = cutIndexAt(cuts, playhead.time);
    if (dir > 0) return seekBy('cut', i + 1 < cuts.length ? cuts[i + 1].start : duration);
    // Back: to the start of this cut, or the previous one when already at its start
    const atStart = i >= 0 && playhead.time - cuts[i].start < 0.2;
    seekBy('cut', i <= 0 ? 0 : cuts[atStart ? i - 1 : i].start);
  };

  /** Changes the shot's viewing settings; logs which settings, not their values on every change. */
  const patchShot = (patch: Partial<ShotState>) => {
    log.info('shot.view.changed', { shot: shot.title, fields: Object.keys(patch) });
    onPatchShot(patch);
  };

  const motion = shot.playbackMode ?? 'smooth';

  return (
    <div className="transport" role="toolbar" aria-label="Playback">
      <div className="transport-time" data-tip="Seconds + frames" data-tip-side="top">
        <span ref={codeRef} className="timecode" role="timer" aria-live="off" />
        <span className="timecode-total">of {formatTimecode(duration, fps)}</span>
      </div>

      <div className="transport-keys">
        <button className="icon-btn" onClick={() => jumpCut(-1)} aria-label="Previous cut" data-tip="Previous cut" data-key="Shift ←">
          <SkipBack size={16} />
        </button>
        <button className="icon-btn" onClick={() => stepFrame(-1)} aria-label="Back one frame" data-tip="Back one frame" data-key="←">
          <StepBack size={16} />
        </button>
        <button
          className="play-btn"
          onClick={() => {
            log.debug('play.toggled', { playing: !isPlaying });
            onTogglePlay();
          }}
          aria-label={isPlaying ? 'Pause' : 'Play'} data-tip={isPlaying ? 'Pause' : 'Play'} data-key="Space">
          {isPlaying ? <Pause size={18} fill="currentColor" strokeWidth={0} /> : <Play size={18} fill="currentColor" strokeWidth={0} />}
        </button>
        <button className="icon-btn" onClick={() => stepFrame(1)} aria-label="Forward one frame" data-tip="Forward one frame" data-key="→">
          <StepForward size={16} />
        </button>
        <button className="icon-btn" onClick={() => jumpCut(1)} aria-label="Next cut" data-tip="Next cut" data-key="Shift →">
          <SkipForward size={16} />
        </button>
        <button className="icon-btn" onClick={onToggleLoop} aria-label="Loop" aria-pressed={loop} data-tip={loop ? 'Loop is on' : 'Loop is off'} data-key="L">
          <Repeat size={15} />
        </button>
        <button
          className="icon-btn"
          onClick={onToggleEpisode}
          aria-label="Play the whole episode"
          aria-pressed={episode}
          data-tip={episode ? 'Playing the whole episode' : 'Playing this shot only'}
          data-key="Shift E"
        >
          <ListVideo size={16} />
        </button>
        <button
          className="icon-btn"
          onClick={onToggleMute}
          aria-label={muted ? 'Sound off' : 'Sound on'}
          aria-pressed={!muted}
          data-tip={muted ? 'Sound is off' : 'Sound is on'}
          data-key="M"
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>

      <div className="transport-options">
        <Segmented
          label="Camera"
          value={shot.lockToShotCamera ? 'shot' : 'free'}
          onChange={(v) => patchShot({ lockToShotCamera: v === 'shot' })}
          options={[
            { value: 'shot', label: 'Shot camera', hint: 'Watch through the directed camera', hintKey: 'C' },
            { value: 'free', label: 'Free look', hint: 'Look around the set yourself', hintKey: 'C' },
          ]}
        />
        <AddLine shotId={shotId} shot={shot} playhead={playhead} />
        <Popover
          label="View options"
          side="top"
          triggerClassName="btn btn-quiet"
          trigger={
            <>
              <Eye size={15} /> View
            </>
          }
          panelClassName="menu-panel"
        >
          <div className="menu-group">
            <div className="menu-title">Look</div>
            <Segmented label="Render look" value={shot.passMode} options={PASSES.map(({ value, label }) => ({ value, label }))} onChange={(passMode) => patchShot({ passMode })} />
            <p className="menu-note">{PASSES.find((p) => p.value === shot.passMode)?.hint}.</p>
          </div>
          <div className="menu-group">
            <div className="menu-title">Shadows</div>
            <Segmented
              label="Shadows"
              value={(shot.shadows ?? true) ? 'on' : 'off'}
              options={[
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' },
              ]}
              onChange={(v) => patchShot({ shadows: v === 'on' })}
            />
            <p className="menu-note">
              {(shot.shadows ?? true) ? 'Cast ground shadows in the shaded preview.' : 'No cast shadows in the viewport or exported guide.'}
            </p>
          </div>
          <div className="menu-group">
            <div className="menu-title">Captions</div>
            <Segmented
              label="Captions"
              value={captions ? 'on' : 'off'}
              options={[
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' },
              ]}
              onChange={(v) => onCaptionsChange(v === 'on')}
            />
            <p className="menu-note">{captions ? 'The dialogue is shown at the bottom of the picture while it is spoken.' : 'The dialogue is not shown on the picture.'}</p>
          </div>
          <div className="menu-group">
            <div className="menu-title">Backgrounds</div>
            <Segmented
              label="Camera backgrounds"
              value={plates.on ? 'on' : 'off'}
              options={[
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' },
              ]}
              onChange={(v) => onPlatesChange({ ...plates, on: v === 'on' })}
            />
            {plates.on && (
              <label className="menu-range">
                <input
                  type="range"
                  aria-label="Background opacity"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(plates.opacity * 100)}
                  style={{ '--fill': `${Math.round(plates.opacity * 100)}%` } as React.CSSProperties}
                  onChange={(e) => onPlatesChange({ ...plates, opacity: Number(e.target.value) / 100 })}
                />
                <output>{Math.round(plates.opacity * 100)}%</output>
              </label>
            )}
            <p className="menu-note">
              {!plates.on
                ? 'Each camera angle has a background picture for the video model. Turn this on to see it over the picture.'
                : shot.lockToShotCamera
                  ? 'The background saved for the camera angle on screen. Rendering a guide video saves new ones.'
                  : 'Backgrounds line up with the shot camera only. Switch to Shot camera to see them.'}
            </p>
          </div>
          <div className="menu-group">
            <div className="menu-title">Motion</div>
            <Segmented label="Motion" value={motion} options={MOTION} onChange={(playbackMode) => patchShot({ playbackMode })} />
            <p className="menu-note">
              {motion === 'smooth'
                ? 'Continuous motion at your display rate.'
                : `Each drawing holds for 1/${shot.fps} of a second, like hand-drawn animation.`}
            </p>
          </div>
        </Popover>
        <Popover
          label="Keyboard shortcuts"
          tip="Keyboard shortcuts"
          tipKey="?"
          side="top"
          triggerClassName="icon-btn"
          trigger={<Keyboard size={16} />}
          panelClassName="keys-panel"
          open={helpOpen}
          onOpenChange={onHelpOpenChange}
        >
          <div className="menu-title">Keyboard shortcuts</div>
          <dl className="keys-list">
            {SHORTCUTS.map((s) => (
              <React.Fragment key={s.keys}>
                <dt>
                  {s.keys.split(' ').map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </dt>
                <dd>{s.does}</dd>
              </React.Fragment>
            ))}
          </dl>
        </Popover>
        <button
          className="icon-btn"
          onClick={onToggleTheater}
          aria-label={theater ? 'Leave theater view' : 'Theater view'}
          aria-pressed={theater}
          data-tip={theater ? 'Leave theater view' : 'Theater view'}
          data-key="F"
        >
          {theater ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button className={`btn${editing ? ' primary' : ''}`} onClick={onToggleEdit} aria-pressed={editing} data-tip={editing ? 'Close the edit panel' : 'Pose a character or change the shot'} data-key="E">
          <PenLine size={14} /> Edit
        </button>
      </div>
    </div>
  );
};
