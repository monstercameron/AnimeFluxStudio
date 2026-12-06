import React, { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { HUMAN_BONE_LIMITS } from '../../core/anatomy';
import { ANIME_CAMERA_STOCKPILE } from '../../core/cameras';
import { createClientLogger } from '../../core/clientLog';
import { FX_MACRO_LIBRARY } from '../../core/fxMacros';
import { evaluateActorPose, shotFrameTime } from '../../core/playback';
import { POSE_PRESETS } from '../../core/poses';
import { BONE_LIST, BoneName, CollisionMode, EasingType, FxMacroId, ShotState } from '../../core/types';
import { formatTimecode, Playhead, useCoarseTime } from './playhead';
import { lookFromCharacter, Portrait } from '../Portrait';
import { Segmented } from './Popover';
import { actorColor, nearestKeyframe, splitActorName } from './shotModel';

const log = createClientLogger('stage-edit');

type ActorTrack = ShotState['actors'][number];

interface EditPanelProps {
  shot: ShotState;
  playhead: Playhead;
  activeActor: ActorTrack | undefined;
  selectedBone: BoneName;
  onClose: () => void;
  onSelectActor: (id: string) => void;
  onSelectBone: (bone: BoneName) => void;
  onBoneAxis: (axis: 0 | 1 | 2, deg: number) => void;
  onRootPos: (axis: 0 | 1 | 2, value: number) => void;
  onResetBone: () => void;
  onApplyPosePreset: (presetId: string) => void;
  ikHandlesOn: boolean;
  onToggleIkHandles: () => void;
  onPlantFeet: () => void;
  onTwoHandGrip: () => void;
  onAddKeyframe: () => void;
  onDeleteKeyframe: (id: string) => void;
  onUpdateKeyframe: (id: string, patch: { label?: string; easing?: EasingType }) => void;
  onStepKey: (dir: 1 | -1) => void;
  onDropFx: (macroId: FxMacroId) => void;
  onPatchShot: (patch: Partial<ShotState>) => void;
}

const EASINGS: Array<{ value: EasingType; label: string }> = [
  { value: 'easeInOut', label: 'Smooth' },
  { value: 'easeIn', label: 'Build into a strike' },
  { value: 'snapOut', label: 'Snap, then settle' },
  { value: 'overshoot', label: 'Overshoot and return' },
  { value: 'linear', label: 'Even speed' },
  { value: 'hold', label: 'Hold, then pop' },
];

const AXES = [
  { label: 'Bend', hint: 'Forward and back' },
  { label: 'Twist', hint: 'Around its length' },
  { label: 'Tilt', hint: 'Side to side' },
] as const;

const ROOT_AXES = [
  { label: 'Side', min: -3.5, max: 3.5 },
  { label: 'Height', min: -0.6, max: 2 },
  { label: 'Depth', min: -3.5, max: 3.5 },
] as const;

/** Plain names for the effects; the library's own names are written for prompts. */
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

const COLLISION_NOTES: Record<CollisionMode, string> = {
  resolve: 'Characters are kept from passing through each other, props and the ground.',
  detect: 'Overlaps are marked on the picture but not corrected.',
  off: 'Characters can pass through anything.',
};

function Slider(props: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const fill = ((props.value - props.min) / Math.max(1e-6, props.max - props.min)) * 100;
  return (
    <label className="slider" data-tip={props.hint} data-tip-side="top">
      <span className="slider-label">{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={props.value}
        aria-valuetext={props.format(props.value)}
        style={{ '--fill': `${Math.max(0, Math.min(100, fill))}%` } as React.CSSProperties}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <output>{props.format(props.value)}</output>
    </label>
  );
}

/** The basic editing controls. Everything finer is left to the agent. */
export const EditPanel: React.FC<EditPanelProps> = (p) => {
  const { shot, activeActor, selectedBone } = p;
  const [tab, setTab] = useState<'pose' | 'shot'>('pose');
  const time = useCoarseTime(p.playhead, 100);
  const frameTime = Math.round(time * shot.fps) / shot.fps;
  const at = formatTimecode(frameTime, shot.fps);

  const pose = useMemo(
    () => (activeActor ? evaluateActorPose(shot, activeActor, shotFrameTime(shot, time)) : null),
    [shot, activeActor, time]
  );
  const keyHere = activeActor ? nearestKeyframe(activeActor, time, 0.5 / shot.fps) : null;
  const limits = HUMAN_BONE_LIMITS[selectedBone];
  const actorName = activeActor ? splitActorName(activeActor.character.name).name : '';
  const collisionMode = shot.collisionMode ?? 'resolve';
  /** The key pose name when the name box was focused, so a blur logs only a real rename. */
  const labelOnFocus = useRef('');
  const actorId = activeActor?.character.id;

  return (
    <aside className="edit-panel" aria-label="Edit">
      <header className="edit-head">
        <Segmented
          label="What to edit"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'pose', label: 'Pose' },
            { value: 'shot', label: 'Shot' },
          ]}
        />
        <button className="icon-btn" onClick={p.onClose} aria-label="Close the edit panel" data-tip="Close" data-key="E">
          <X size={16} />
        </button>
      </header>

      {tab === 'pose' && (!activeActor || !pose) && (
        <div className="edit-body">
          <p className="edit-empty">
            There are no characters in this shot yet. Add one from the Cast page, or ask the agent to bring one in.
          </p>
        </div>
      )}

      {tab === 'pose' && activeActor && pose && (
        <div className="edit-body">
          <section className="edit-group">
            <h3>Character</h3>
            <div className="cast-chips">
              {shot.actors.map((a) => {
                const n = splitActorName(a.character.name);
                return (
                  <button
                    key={a.character.id}
                    className="cast-chip"
                    aria-pressed={a.character.id === activeActor.character.id}
                    onClick={() => p.onSelectActor(a.character.id)}
                  >
                    <Portrait id={a.character.id} name={n.name} size={30} ring={actorColor(a)} look={lookFromCharacter(a.character)} />
                    <span>
                      <b>{n.name}</b>
                      {n.epithet && <small>{n.epithet}</small>}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="edit-group">
            <h3>
              Key pose
              <span className="edit-step">
                <button className="icon-btn" onClick={() => p.onStepKey(-1)} aria-label="Previous key pose" data-tip="Previous key pose" data-key=",">
                  <ChevronLeft size={15} />
                </button>
                <span className="edit-at">{at}</span>
                <button className="icon-btn" onClick={() => p.onStepKey(1)} aria-label="Next key pose" data-tip="Next key pose" data-key=".">
                  <ChevronRight size={15} />
                </button>
              </span>
            </h3>
            {keyHere ? (
              <>
                <label className="field">
                  <span>Name</span>
                  <input
                    type="text"
                    value={keyHere.label}
                    placeholder="Name this pose"
                    onFocus={() => (labelOnFocus.current = keyHere.label)}
                    onBlur={() => {
                      if (labelOnFocus.current !== keyHere.label) log.info('keyframe.renamed', { shot: shot.title, actorId, keyframeId: keyHere.id });
                    }}
                    onChange={(e) => p.onUpdateKeyframe(keyHere.id, { label: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>How it moves to the next pose</span>
                  <select
                    value={keyHere.easing}
                    onChange={(e) => {
                      log.info('keyframe.easing.changed', { shot: shot.title, actorId, keyframeId: keyHere.id, easing: e.target.value });
                      p.onUpdateKeyframe(keyHere.id, { easing: e.target.value as EasingType });
                    }}
                  >
                    {EASINGS.map((e) => (
                      <option key={e.value} value={e.value}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="btn danger"
                  disabled={activeActor.keyframes.length <= 1}
                  onClick={() => {
                    log.info('keyframe.deleted', { shot: shot.title, actorId, keyframeId: keyHere.id });
                    p.onDeleteKeyframe(keyHere.id);
                  }}
                >
                  <Trash2 size={14} /> Delete this key pose
                </button>
              </>
            ) : (
              <>
                <p className="edit-note">
                  {actorName} is between key poses here. Changing the pose below adds one at this frame, or add it as it stands.
                </p>
                <button
                  className="btn"
                  onClick={() => {
                    log.info('keyframe.added', { shot: shot.title, actorId, atSec: frameTime });
                    p.onAddKeyframe();
                  }}
                >
                  <Plus size={14} /> Add a key pose
                </button>
              </>
            )}
          </section>

          <section className="edit-group">
            <h3>Pose</h3>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              <button
                type="button"
                className={`btn${p.ikHandlesOn ? ' primary' : ''}`}
                style={{ fontSize: 12, padding: '4px 9px' }}
                onClick={p.onToggleIkHandles}
                title="Show draggable cyan hand & amber foot IK handles in the 3D viewport"
              >
                IK Handles: {p.ikHandlesOn ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 9px' }}
                onClick={p.onPlantFeet}
                title="Pin both boots to the ground (y = 0) with natural knee bend"
              >
                Plant Feet
              </button>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 9px' }}
                onClick={p.onTwoHandGrip}
                title="Snap left hand onto the right-hand weapon hilt"
              >
                2-Hand Grip
              </button>
            </div>
            <label className="field">
              <span>Start from a preset</span>
              <select
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  log.info('pose.preset.applied', { shot: shot.title, actorId, presetId: e.target.value });
                  p.onApplyPosePreset(e.target.value);
                }}
              >
                <option value="" disabled>
                  Choose a pose
                </option>
                {Array.from(new Set(POSE_PRESETS.map((x) => x.category))).map((cat) => (
                  <optgroup key={cat} label={cat}>
                    {POSE_PRESETS.filter((x) => x.category === cat).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <div className="field-inline">
              <label className="field">
                <span>Joint (or click one on the character)</span>
                <select value={selectedBone} onChange={(e) => p.onSelectBone(e.target.value as BoneName)}>
                  {Array.from(new Set(BONE_LIST.map((b) => b.group))).map((group) => (
                    <optgroup key={group} label={group}>
                      {BONE_LIST.filter((b) => b.group === group).map((b) => (
                        <option key={b.name} value={b.name}>
                          {b.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <button
                className="icon-btn"
                onClick={() => {
                  log.info('bone.reset', { shot: shot.title, actorId, bone: selectedBone });
                  p.onResetBone();
                }}
                aria-label="Straighten this joint"
                data-tip="Straighten this joint"
              >
                <RotateCcw size={15} />
              </button>
            </div>
            {AXES.map((axis, i) => {
              const idx = i as 0 | 1 | 2;
              const min = shot.respectAnatomy ? limits.min[idx] : -180;
              const max = shot.respectAnatomy ? limits.max[idx] : 180;
              const value = Math.round(Math.max(min, Math.min(max, pose.bones[selectedBone][idx])));
              return (
                <Slider
                  key={axis.label}
                  label={axis.label}
                  hint={axis.hint}
                  min={min}
                  max={max}
                  value={value}
                  format={(v) => `${v}°`}
                  onChange={(v) => p.onBoneAxis(idx, v)}
                />
              );
            })}
          </section>

          <section className="edit-group">
            <h3>Position on set</h3>
            {ROOT_AXES.map((axis, i) => (
              <Slider
                key={axis.label}
                label={axis.label}
                min={axis.min}
                max={axis.max}
                step={0.05}
                value={Number(pose.rootPos[i].toFixed(2))}
                format={(v) => `${v.toFixed(2)} m`}
                onChange={(v) => p.onRootPos(i as 0 | 1 | 2, v)}
              />
            ))}
          </section>
        </div>
      )}

      {tab === 'shot' && (
        <div className="edit-body">
          <section className="edit-group">
            <h3>Timing</h3>
            <label className="field">
              <span>Length</span>
              <select
                value={shot.duration}
                onChange={(e) => {
                  log.info('shot.length.changed', { shot: shot.title, seconds: Number(e.target.value) });
                  p.onPatchShot({ duration: Number(e.target.value) });
                }}
              >
                {[4, 15, 30, 60].includes(shot.duration) ? null : <option value={shot.duration}>{shot.duration} seconds</option>}
                <option value={4}>4 seconds</option>
                <option value={15}>15 seconds</option>
                <option value={30}>30 seconds</option>
                <option value={60}>60 seconds</option>
              </select>
            </label>
            <div className="field">
              <span>Drawings per second</span>
              <Segmented
                label="Drawings per second"
                value={shot.fps}
                onChange={(fps) => {
                  log.info('shot.fps.changed', { shot: shot.title, fps });
                  p.onPatchShot({ fps, cadence: 1 });
                }}
                options={[8, 12, 15, 24].map((f) => ({ value: f, label: String(f) }))}
              />
            </div>
          </section>

          <section className="edit-group">
            <h3>Camera</h3>
            <label className="check">
              <input
                type="checkbox"
                checked={shot.useAutoCameraCuts}
                onChange={(e) => {
                  log.info('shot.camera.directed.changed', { shot: shot.title, followCuts: e.target.checked });
                  p.onPatchShot({ useAutoCameraCuts: e.target.checked });
                }}
              />
              <span>
                Follow the {shot.cameraCuts.length} directed {shot.cameraCuts.length === 1 ? 'cut' : 'cuts'}
              </span>
            </label>
            {!shot.useAutoCameraCuts && (
              <label className="field">
                <span>Hold on one camera</span>
                <select
                  value={shot.cameraPresetId}
                  onChange={(e) => {
                    log.info('shot.camera.changed', { shot: shot.title, presetId: e.target.value });
                    p.onPatchShot({ cameraPresetId: e.target.value as ShotState['cameraPresetId'] });
                  }}
                >
                  {Array.from(new Set(ANIME_CAMERA_STOCKPILE.map((c) => c.category))).map((cat) => (
                    <optgroup key={cat} label={cat}>
                      {ANIME_CAMERA_STOCKPILE.filter((c) => c.category === cat).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}, {c.lensMm}mm
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
          </section>

          <section className="edit-group">
            <h3>Collisions</h3>
            <Segmented
              label="Collisions"
              value={collisionMode}
              onChange={(mode) => {
                log.info('shot.collisions.changed', { shot: shot.title, mode });
                p.onPatchShot({ collisionMode: mode });
              }}
              options={[
                { value: 'resolve', label: 'Prevent' },
                { value: 'detect', label: 'Mark only' },
                { value: 'off', label: 'Off' },
              ]}
            />
            <p className="edit-note">{COLLISION_NOTES[collisionMode]}</p>
          </section>

          <section className="edit-group">
            <h3>
              Effects <span className="edit-at">at {at}</span>
            </h3>
            <label className="field">
              <span>Add an effect at the playhead</span>
              <select
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  log.info('effect.added', { shot: shot.title, macroId: e.target.value, atSec: frameTime });
                  p.onDropFx(e.target.value as FxMacroId);
                }}
              >
                <option value="" disabled>
                  Choose an effect
                </option>
                {FX_MACRO_LIBRARY.map((m) => (
                  <option key={m.id} value={m.id}>
                    {FX_NAMES[m.id] ?? m.name}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <details className="edit-more">
            <summary>Fine tuning</summary>
            <label className="check">
              <input
                type="checkbox"
                checked={shot.respectAnatomy}
                onChange={(e) => {
                  log.info('shot.anatomy.changed', { shot: shot.title, respectAnatomy: e.target.checked });
                  p.onPatchShot({ respectAnatomy: e.target.checked });
                }}
              />
              <span>Keep joints within human limits</span>
            </label>
            <Slider
              label="Exaggeration"
              hint="Stretches limbs and blades toward the camera and along fast moves"
              min={0}
              max={1.5}
              step={0.05}
              value={shot.hypeWarp}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(hypeWarp) => p.onPatchShot({ hypeWarp })}
            />
          </details>

          <p className="edit-note edit-aside">Props, lighting and the camera cuts themselves are set by the agent, and show up here as they change.</p>
        </div>
      )}
    </aside>
  );
};
