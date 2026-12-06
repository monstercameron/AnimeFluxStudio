import React, { useEffect, useRef, useState } from 'react';
import { plateCutsInRange } from '../../core/backgroundPlates';
import { createClientLogger } from '../../core/clientLog';
import { trpc } from '../../core/sqliteClient';
import type { ShotState } from '../../core/types';
import { Playhead } from './playhead';

const log = createClientLogger('stage');

interface Plate {
  cutId: string;
  url: string;
  painted: boolean;
}

interface BackgroundPlateProps {
  shotId: string;
  shot: ShotState;
  playhead: Playhead;
  /** 0..1 */
  opacity: number;
}

/**
 * The background reference of the camera angle on screen, laid over the picture: the painting when
 * there is one, else the plain plate. Plates are taken from the shot camera at the shot's aspect,
 * so over the framed picture they line up with the set. The playhead is read outside React and
 * only a change of cut renders.
 */
export const BackgroundPlate: React.FC<BackgroundPlateProps> = ({ shotId, shot, playhead, opacity }) => {
  const [plates, setPlates] = useState<Plate[]>([]);
  const [cutId, setCutId] = useState<string | null>(null);
  const shotRef = useRef(shot);
  shotRef.current = shot;

  // Read when the shot opens and when the window comes back (a guide render saves new plates)
  useEffect(() => {
    let alive = true;
    const load = () =>
      trpc.listBackgroundPlates
        .query({ shotId })
        .then((list) => {
          if (!alive) return;
          const next = list.map((p) => ({ cutId: p.cutId, url: `${p.bestUrl}?v=${p.updatedAt}${p.paintedUrl ? 'p' : ''}`, painted: Boolean(p.paintedUrl) }));
          setPlates((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        })
        .catch((err) => log.warn('plates.failed', { shotId }, err));
    void load();
    window.addEventListener('focus', load);
    return () => {
      alive = false;
      window.removeEventListener('focus', load);
    };
  }, [shotId]);

  useEffect(() => {
    const update = (t: number) => {
      const cut = plateCutsInRange(shotRef.current, t, t + 1e-4)[0];
      setCutId(cut ? cut.id : null);
    };
    update(playhead.time);
    return playhead.subscribe(update);
  }, [playhead]);

  const plate = plates.find((p) => p.cutId === cutId);
  if (!plate) return null;
  return (
    <img
      className="picture-plate"
      src={plate.url}
      alt=""
      aria-hidden
      draggable={false}
      style={{ opacity }}
      onError={() => log.warn('plate.missing', { shotId, cutId: plate.cutId })}
    />
  );
};
