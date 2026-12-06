import React, { useEffect, useRef, useState } from 'react';
import { trpc } from '../../core/sqliteClient';
import { DEFAULT_SHEET_CROP, Portrait, PortraitCrop, PortraitLook, refreshPortraits, usePortraits } from '../Portrait';
import { StatusLine } from './parts';
import { createClientLogger } from '../../core/clientLog';

const log = createClientLogger('cast');

const WIDER = DEFAULT_SHEET_CROP.size;
const CLOSER = 0.085;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

interface SheetFaceProps {
  characterId: string;
  name: string;
  sheetUrl: string | null;
  /** Colours for the stand-in bust while the cast list has no record of this character. */
  look: PortraitLook;
  /** Shown under the sheet. */
  caption: string;
  /** Shown in place of the sheet when there is none. */
  empty: string;
}

/**
 * The reference sheet, and the portrait the rest of the app shows for this character. When the
 * portrait is cut from the sheet, "Choose the face" lets a click (or the arrow keys and Enter)
 * say where the face is.
 */
export const SheetFace: React.FC<SheetFaceProps> = (props) => {
  const { characterId, sheetUrl } = props;
  const record = usePortraits().get(characterId);
  const saved = record?.crop ?? null;
  const fromPicture = Boolean(record?.portraitUrl);
  const canChoose = Boolean(sheetUrl) && !fromPicture;

  const [choosing, setChoosing] = useState(false);
  const [frame, setFrame] = useState<PortraitCrop>(saved ?? DEFAULT_SHEET_CROP);
  const [working, setWorking] = useState(false);
  // What the last change did, said in the same line that names where the portrait comes from
  const [note, setNote] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const targetRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const wasChoosing = useRef(false);

  // Another character, or a sheet replaced: put the frame back where their portrait is cut now
  useEffect(() => {
    setChoosing(false);
    setFrame(saved ?? DEFAULT_SHEET_CROP);
    setNote(null);
    setFailure(null);
  }, [characterId, sheetUrl]);

  // Once a ticked portrait picture takes over (or stops), what was said about the sheet cut is stale
  useEffect(() => setNote(null), [fromPicture]);

  useEffect(() => {
    if (choosing) targetRef.current?.focus();
    else if (wasChoosing.current) openerRef.current?.focus();
    wasChoosing.current = choosing;
  }, [choosing]);

  const begin = () => {
    setFrame(saved ?? DEFAULT_SHEET_CROP);
    setChoosing(true);
  };

  const save = async (crop: PortraitCrop | null) => {
    setWorking(true);
    setFailure(null);
    try {
      await trpc.setCharacterPortraitCrop.mutate({ characterId, crop });
      await refreshPortraits();
      setChoosing(false);
      setNote(
        crop
          ? 'Portrait updated. This is the face shown for them across the app.'
          : 'Portrait back to the usual place on the sheet.'
      );
    } catch (err) {
      log.error('portrait.crop.failed', err, { characterId, cropped: crop !== null });
      const reason = (err instanceof Error ? err.message : String(err)).trim().replace(/[.!\s]+$/, '');
      setFailure(`The portrait could not be changed: ${reason || 'no reason was given'}. Try again in a moment.`);
    } finally {
      setWorking(false);
    }
  };

  const pointAt = (e: React.MouseEvent<HTMLElement>): PortraitCrop => {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: clamp01((e.clientX - box.left) / box.width),
      y: clamp01((e.clientY - box.top) / box.height),
      size: frame.size,
    };
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setChoosing(false);
      return;
    }
    const step = e.shiftKey ? 0.05 : 0.01;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const by = move[e.key];
    if (!by) return;
    e.preventDefault();
    setFrame((f) => ({ ...f, x: clamp01(f.x + by[0]), y: clamp01(f.y + by[1]) }));
  };

  const source = fromPicture
    ? 'Their portrait across the app is the ticked portrait picture from step 3.'
    : sheetUrl
      ? 'Their portrait across the app is cut from this sheet.'
      : 'Their portrait across the app is a plain bust in their colours, until there is a ticked portrait picture or a reference sheet.';

  return (
    <>
      {sheetUrl ? (
        <figure className="cast-sheet">
          <div className="cast-sheet-well">
            <div className="cast-sheet-frame">
              <img src={sheetUrl} alt={`Reference sheet for ${props.name}`} />
              {choosing && (
                <>
                  <span
                    className="cast-face-frame"
                    style={{ left: `${frame.x * 100}%`, top: `${frame.y * 100}%`, width: `${frame.size * 100}%` }}
                  />
                  <button
                    ref={targetRef}
                    type="button"
                    className="cast-face-target"
                    disabled={working}
                    aria-label="Set the face here. Arrow keys move the frame, Enter sets it, Escape cancels."
                    onMouseMove={(e) => setFrame(pointAt(e))}
                    onKeyDown={onKeyDown}
                    // A click from the keyboard has no position: it sets the frame where the arrow keys left it
                    onClick={(e) => void save(e.detail === 0 ? frame : pointAt(e))}
                  />
                </>
              )}
            </div>
          </div>
          <figcaption>{props.caption}</figcaption>
        </figure>
      ) : (
        <p className="cast-empty">{props.empty}</p>
      )}

      <div className="cast-face">
        <Portrait id={characterId} size={48} look={props.look} />
        {choosing ? (
          <>
            <p>Click the face on the sheet, or move the frame with the arrow keys and press Enter.</p>
            <div className="seg" role="radiogroup" aria-label="How much to show">
              {(
                [
                  [CLOSER, 'Closer'],
                  [WIDER, 'Wider'],
                ] as const
              ).map(([size, label]) => {
                const on = size === CLOSER ? frame.size < 0.1 : frame.size >= 0.1;
                return (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className={on ? 'active' : ''}
                    onClick={() => {
                      setFrame((f) => ({ ...f, size }));
                      targetRef.current?.focus();
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <button type="button" className="btn" disabled={working} onClick={() => setChoosing(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <p role="status">{note ?? source}</p>
            {canChoose && (
              <button ref={openerRef} type="button" className="btn" disabled={working} onClick={begin}>
                Choose the face
              </button>
            )}
            {canChoose && saved && (
              <button
                type="button"
                className="btn btn-quiet"
                disabled={working}
                data-tip="Cut the portrait from the usual place on the sheet"
                data-tip-align="end"
                onClick={() => void save(null)}
              >
                Reset
              </button>
            )}
          </>
        )}
      </div>
      {failure && <StatusLine busy={false} message={null} error={failure} onDismiss={() => setFailure(null)} />}
    </>
  );
};
