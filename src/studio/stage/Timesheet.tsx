import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { getFxMacroDef } from '../../core/fxMacros';
import type { ShotState } from '../../core/types';
import { lookFromCharacter, Portrait } from '../Portrait';
import { formatTimecode, Playhead, useFrameValue, writeTimecode } from './playhead';
import { actorColor, ActView, CutView, cutIndexAt, ShotChange, splitActorName } from './shotModel';

interface TimesheetProps {
  shot: ShotState;
  cuts: CutView[];
  acts: ActView[];
  playhead: Playhead;
  selectedActorId: string;
  selectedKeyframeId: string | null;
  /** Full detail (numbered cuts, key poses you can pick) or the slim strip for watching. */
  detail: boolean;
  /** False while something else (editing) holds the detail open. */
  canToggleDetail: boolean;
  onToggleDetail: () => void;
  /** Things an agent just changed; they are marked until the notice goes away. */
  changed: ShotChange | null;
  onSeek: (time: number) => void;
  onSelectActor: (actorId: string) => void;
  onSelectKeyframe: (actorId: string, keyframeId: string, time: number) => void;
}

const pct = (t: number, duration: number) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;

/**
 * The shot laid out like an animator's timesheet: a ruler in seconds, acts as chapters, numbered
 * camera cuts, one row of key poses per character and the effects underneath. Click or drag
 * anywhere to scrub. While watching it folds down to a slim strip.
 */
export const Timesheet: React.FC<TimesheetProps> = ({
  shot,
  cuts,
  acts,
  playhead,
  selectedActorId,
  selectedKeyframeId,
  detail,
  canToggleDetail,
  onToggleDetail,
  changed,
  onSeek,
  onSelectActor,
  onSelectKeyframe,
}) => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const flagRef = useRef<HTMLSpanElement>(null);
  const hoverRef = useRef<HTMLDivElement>(null);
  const hoverLabelRef = useRef<HTMLSpanElement>(null);
  const [bodyWidth, setBodyWidth] = useState(1200);
  const { duration, fps } = shot;

  const activeCut = useFrameValue(
    playhead,
    (t) => cutIndexAt(cuts, t),
    (v) => v
  );
  // The index can be from the cuts before a change (a new shot) until the playhead next moves
  const activeAct = cuts[activeCut]?.act ?? null;

  // The playhead moves every display frame: write it straight to the DOM
  useEffect(() => {
    let lastCode = '';
    const place = (t: number) => {
      if (playheadRef.current) playheadRef.current.style.left = pct(t, duration);
      const code = formatTimecode(t, fps);
      if (code === lastCode) return;
      lastCode = code;
      if (flagRef.current) writeTimecode(flagRef.current, code);
      const body = bodyRef.current;
      if (body) {
        body.setAttribute('aria-valuenow', t.toFixed(2));
        const cut = cuts[cutIndexAt(cuts, t)];
        const [sec, frame] = code.split('+');
        body.setAttribute('aria-valuetext', `${sec} ${sec === '1' ? 'second' : 'seconds'}, frame ${Number(frame)}${cut ? `, cut ${cut.number}, ${cut.name}` : ''}`);
      }
    };
    place(playhead.time);
    return playhead.subscribe(place);
  }, [playhead, duration, fps, cuts]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBodyWidth(el.clientWidth));
    ro.observe(el);
    setBodyWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const timeAt = (clientX: number) => {
    const rect = bodyRef.current!.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    // Snap to the frame grid so a click always lands on a real drawing
    return Math.round(ratio * duration * fps) / fps;
  };

  const showHover = (clientX: number) => {
    const t = timeAt(clientX);
    const ratio = t / duration;
    if (hoverRef.current) {
      hoverRef.current.style.left = pct(t, duration);
      hoverRef.current.dataset.on = 'true';
      // Keep the readout inside the sheet at either end
      hoverRef.current.dataset.edge = ratio < 0.1 ? 'start' : ratio > 0.9 ? 'end' : '';
    }
    if (hoverLabelRef.current) {
      const cut = cuts[cutIndexAt(cuts, t)];
      hoverLabelRef.current.textContent = cut ? `${formatTimecode(t, fps)}  ${cut.name}` : formatTimecode(t, fps);
    }
  };

  const ruler = useMemo(() => {
    // Aim for a numeral roughly every 90px, on a round number of seconds
    const steps = [1, 2, 5, 10, 15, 30];
    const perSec = bodyWidth / Math.max(1, duration);
    const major = steps.find((s) => s * perSec >= 84) ?? 30;
    const ticks: Array<{ t: number; major: boolean }> = [];
    for (let s = 0; s <= Math.floor(duration); s++) ticks.push({ t: s, major: s % major === 0 });
    return { ticks, showMinor: perSec >= 7 };
  }, [bodyWidth, duration]);

  // Cut numbers on a regular stride, so the row reads as a scale rather than whatever happened to fit
  const numberedCuts = useMemo(() => {
    const avg = bodyWidth / Math.max(1, cuts.length);
    const stride = avg >= 30 ? 1 : avg >= 12 ? 5 : 10;
    const shown = new Set<number>();
    let lastX = -Infinity;
    for (const cut of cuts) {
      const onStride = stride === 1 || cut.number === 1 || cut.number % stride === 0;
      const x = (cut.start / duration) * bodyWidth;
      if (onStride && x - lastX >= 26) {
        shown.add(cut.number);
        lastX = x;
      }
    }
    return shown;
  }, [cuts, bodyWidth, duration]);

  const hasCuts = cuts.length > 0;
  const hasFx = shot.fxMacros.length > 0;

  return (
    <section className={`sheet${detail ? '' : ' slim'}`} aria-label="Timesheet">
      <div className="sheet-gutter">
        <button
          className="sheet-label sheet-label-ruler sheet-toggle"
          onClick={onToggleDetail}
          disabled={!canToggleDetail}
          aria-expanded={detail}
          data-tip={!canToggleDetail ? 'The timesheet stays open while editing' : detail ? 'Fold the timesheet' : 'Show cuts and key poses'}
          data-key={canToggleDetail ? 'T' : undefined}
        >
          {detail ? <ChevronsDownUp size={14} aria-hidden="true" /> : <ChevronsUpDown size={14} aria-hidden="true" />}
          <span>Timesheet</span>
        </button>
        {acts.length > 0 && <div className="sheet-label sheet-label-acts">Act</div>}
        {hasCuts && <div className="sheet-label sheet-label-cuts">{detail ? 'Camera' : ''}</div>}
        {shot.actors.map((actor) => {
          const selected = actor.character.id === selectedActorId;
          const name = splitActorName(actor.character.name).name;
          return detail ? (
            <button
              key={actor.character.id}
              className="sheet-label sheet-label-actor"
              aria-pressed={selected}
              onClick={() => onSelectActor(actor.character.id)}
              data-tip={`Select ${name}`}
            >
              <Portrait id={actor.character.id} name={name} size={18} ring={actorColor(actor)} look={lookFromCharacter(actor.character)} />
              {name}
            </button>
          ) : (
            <div key={actor.character.id} className="sheet-label sheet-label-actor">
              <i style={{ background: actorColor(actor) }} aria-hidden="true" />
              {name}
            </div>
          );
        })}
        {hasFx && <div className="sheet-label sheet-label-fx">{detail ? 'Effects' : ''}</div>}
      </div>

      <div
        ref={bodyRef}
        className="sheet-body"
        role="slider"
        tabIndex={0}
        aria-label="Position in the shot"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={0}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          onSeek(timeAt(e.clientX));
        }}
        onPointerMove={(e) => {
          if (e.pointerType !== 'touch') showHover(e.clientX);
          if (e.buttons === 1 && e.currentTarget.hasPointerCapture(e.pointerId)) onSeek(timeAt(e.clientX));
        }}
        onPointerLeave={() => {
          if (hoverRef.current) hoverRef.current.dataset.on = 'false';
        }}
        onKeyDown={(e) => {
          // Arrow keys, Home and End are handled for the whole stage; these two move by act
          if (e.key !== 'PageUp' && e.key !== 'PageDown') return;
          e.preventDefault();
          const starts = acts.map((a) => a.start);
          const t = playhead.time;
          if (e.key === 'PageDown') onSeek(starts.find((s) => s > t + 1e-3) ?? duration);
          else onSeek([...starts].reverse().find((s) => s < t - 1e-3) ?? 0);
        }}
      >
        <div className="sheet-grid" aria-hidden="true">
          {ruler.ticks
            .filter((k) => k.major)
            .map((k) => (
              <i key={k.t} style={{ left: pct(k.t, duration) }} />
            ))}
        </div>

        <div className="sheet-row sheet-ruler" aria-hidden="true">
          {ruler.ticks.map((k) =>
            k.major ? (
              <span key={k.t} className={`tick major${k.t === Math.floor(duration) ? " last" : ""}`} style={{ left: pct(k.t, duration) }}>
                <b>{k.t}</b>
              </span>
            ) : ruler.showMinor ? (
              <span key={k.t} className="tick" style={{ left: pct(k.t, duration) }} />
            ) : null
          )}
        </div>

        {acts.length > 0 && (
          <div className="sheet-row sheet-acts">
            {acts.map((act) => {
              const width = ((act.end - act.start) / duration) * bodyWidth;
              // The title is shown whole or not at all: a cut-off title reads as a mistake
              const titleFits = width > 62 + act.title.length * 8.2;
              return (
                <button
                  key={`${act.number}-${act.start}`}
                  className="act-chip"
                  aria-current={activeAct === act.number ? 'true' : undefined}
                  aria-label={`Act ${act.number}, ${act.title}. Jump to ${formatTimecode(act.start, fps)}`}
                  style={{ left: pct(act.start, duration), width: pct(act.end - act.start, duration) }}
                  data-tip={titleFits ? undefined : `Act ${act.number}: ${act.title}`}
                  tabIndex={-1}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    onSeek(act.start);
                    e.currentTarget.blur();
                  }}
                >
                  <b>{width > 46 ? `Act ${act.number}` : act.number}</b>
                  {titleFits && <span>{act.title}</span>}
                </button>
              );
            })}
          </div>
        )}

        {hasCuts && (
          <div className="sheet-row sheet-cuts" aria-hidden="true">
            {cuts.map((cut, i) => (
              <div
                key={cut.id}
                className={`cut${i === activeCut ? ' on' : ''}${changed?.cutIds.has(cut.id) ? ' changed' : ''}`}
                style={{ left: pct(cut.start, duration), width: pct(cut.end - cut.start, duration) }}
              >
                {detail &&
                  (i === activeCut ||
                    (numberedCuts.has(cut.number) &&
                      // a round number right beside the current cut's own number would run into it
                      (activeCut < 0 || (Math.abs(cut.start - cuts[activeCut].start) / duration) * bodyWidth > 24))) && <b>{cut.number}</b>}
              </div>
            ))}
          </div>
        )}

        {shot.actors.map((actor) => {
          const selected = actor.character.id === selectedActorId;
          return (
            <div
              key={actor.character.id}
              className={`sheet-row sheet-keys${selected ? ' selected' : ''}`}
              style={{ '--actor': actorColor(actor) } as React.CSSProperties}
            >
              {actor.keyframes.map((kf) =>
                detail ? (
                  <button
                    key={kf.id}
                    className={`key${changed?.keyIds.has(kf.id) ? ' changed' : ''}`}
                    aria-pressed={kf.id === selectedKeyframeId}
                    aria-label={`${actor.character.name}: ${kf.label} at ${formatTimecode(kf.time, fps)}`}
                    data-tip={`${kf.label}, ${formatTimecode(kf.time, fps)}`}
                    style={{ left: pct(kf.time, duration) }}
                    tabIndex={-1}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      onSelectKeyframe(actor.character.id, kf.id, kf.time);
                      e.currentTarget.blur();
                    }}
                  />
                ) : (
                  <i key={kf.id} className={`key${changed?.keyIds.has(kf.id) ? ' changed' : ''}`} style={{ left: pct(kf.time, duration) }} />
                )
              )}
            </div>
          );
        })}

        {hasFx && (
          <div className="sheet-row sheet-fx">
            {shot.fxMacros.map((fx) => (
              <i
                key={fx.id}
                className={changed?.fxIds.has(fx.id) ? 'changed' : undefined}
                data-tip={detail ? `${getFxMacroDef(fx.macroId).name}, ${formatTimecode(fx.startTime, fps)}` : undefined}
                style={{
                  left: pct(fx.startTime, duration),
                  width: `max(3px, ${(fx.duration / duration) * 100}%)`,
                  opacity: 0.5 + 0.4 * Math.min(1, fx.intensity),
                }}
              />
            ))}
          </div>
        )}

        <div ref={hoverRef} className="sheet-hover" data-on="false" aria-hidden="true">
          <span ref={hoverLabelRef} />
        </div>
        <div ref={playheadRef} className="sheet-playhead" aria-hidden="true">
          <span ref={flagRef} />
        </div>
      </div>
    </section>
  );
};
