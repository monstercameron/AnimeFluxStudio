import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getCameraPreset } from '../../core/cameras';
import { evaluateFxMacrosAtTime } from '../../core/fxMacros';
import { shotFrameTime } from '../../core/playback';
import type { ShotState } from '../../core/types';
import type { CameraHudMetrics } from '../../renderer/ViewportEngine';
import { FxOverlay } from '../FxOverlay';
import { Playhead, useFrameValue } from './playhead';
import { ActView, CutView, cutIndexAt } from './shotModel';

/** 2D screen effects (impact frames, speed lines, flashes), evaluated on every displayed frame. */
export const LiveFx: React.FC<{ shot: ShotState; playhead: Playhead }> = ({ shot, playhead }) => {
  const fx = useFrameValue(
    playhead,
    (t) => evaluateFxMacrosAtTime(shot.fxMacros, shotFrameTime(shot, t)),
    (v) =>
      v.activeLabels.length === 0
        ? 'idle'
        : [v.impactFrameStrength, v.slashFlashProgress, v.speedLinesStrength, v.chromaticStrength].map((n) => n.toFixed(3)).join('|')
  );
  return <FxOverlay fx={fx} enabled={shot.passMode === 'guide'} />;
};

interface SlateProps {
  shot: ShotState;
  cuts: CutView[];
  playhead: Playhead;
  hud: CameraHudMetrics;
}

/** What you are looking at: cut number and name, and the lens it is shot on. */
export const Slate: React.FC<SlateProps> = ({ shot, cuts, playhead, hud }) => {
  const index = useFrameValue(
    playhead,
    (t) => cutIndexAt(cuts, t),
    (v) => v
  );
  const directed = shot.useAutoCameraCuts && cuts.length > 0;
  const cut = directed && index >= 0 ? cuts[index] : null;
  const camera = getCameraPreset(hud.activePresetId);

  if (!shot.lockToShotCamera) {
    return (
      <div className="slate">
        <span className="slate-cut">Free look</span>
        <span className="slate-name">Drag to turn, scroll to zoom</span>
      </div>
    );
  }
  return (
    <div className="slate">
      {cut && (
        <span className="slate-cut">
          Cut {cut.number}
          <i>of {cuts.length}</i>
        </span>
      )}
      <span className="slate-name">{cut ? cut.name : camera.name}</span>
      <span className="slate-lens">
        {cut ? `${camera.name}, ` : ''}
        {hud.lensMm}mm
      </span>
    </div>
  );
};

interface ActCardProps {
  cuts: CutView[];
  acts: ActView[];
  playhead: Playhead;
  isPlaying: boolean;
}

/**
 * The one piece of unprompted motion in the studio: when playback crosses into a new act, its
 * title holds on screen for a moment, like an episode title card. Never shown while scrubbing.
 */
export const ActCard: React.FC<ActCardProps> = ({ cuts, acts, playhead, isPlaying }) => {
  const actNumber = useFrameValue(
    playhead,
    (t) => {
      const i = cutIndexAt(cuts, t);
      return i >= 0 ? cuts[i].act : null;
    },
    (v) => v ?? -1
  );
  const [shown, setShown] = useState<ActView | null>(null);
  const lastAct = useRef<number | null>(actNumber);
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;

  useEffect(() => {
    const changed = actNumber !== lastAct.current;
    lastAct.current = actNumber;
    if (!changed || !playingRef.current || actNumber === null) return;
    const act = acts.find((a) => a.number === actNumber) ?? null;
    setShown(act);
    const t = window.setTimeout(() => setShown(null), 2200);
    return () => window.clearTimeout(t);
  }, [actNumber, acts]);

  // Scrubbing or pausing dismisses the card
  useEffect(() => {
    if (!isPlaying) setShown(null);
  }, [isPlaying]);

  if (!shown) return null;
  return (
    <div className="act-card" key={shown.number} role="status">
      <span className="act-card-number">Act {shown.number}</span>
      <span className="act-card-title">{shown.title}</span>
    </div>
  );
};

export interface ChangeNoticeData {
  /** "Agent" or "Someone else" */
  who: string;
  /** What they did, in plain words. */
  what: string;
  /** How much changed: "12 key poses changed". */
  detail: string;
  /** Where the change starts, if it has a place in time. */
  time: number | null;
}

/**
 * Shown over the picture when the shot changes from outside (the agent, usually), because that
 * is the moment this studio exists for: says who did what, and offers to go and look.
 */
export const ChangeNotice: React.FC<{ notice: ChangeNoticeData | null; onShow: () => void; onDismiss: () => void }> = ({
  notice,
  onShow,
  onDismiss,
}) => {
  if (!notice) return null;
  return (
    <div className="change-notice" role="status">
      <p>
        <b>{notice.who}</b>
        {notice.what}
        <small>{notice.detail}</small>
      </p>
      {notice.time !== null && (
        <button className="btn" onClick={onShow}>
          Show me
        </button>
      )}
      <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss">
        <X size={15} />
      </button>
    </div>
  );
};
