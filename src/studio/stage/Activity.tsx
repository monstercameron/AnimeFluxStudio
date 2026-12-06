import React, { useMemo } from 'react';
import { History, Redo2, Undo2 } from 'lucide-react';
import { createClientLogger } from '../../core/clientLog';
import { Popover } from './Popover';

const log = createClientLogger('stage');

export interface Revision {
  seq: number;
  label: string;
  source: string;
  createdAt: number;
  isCurrent: boolean;
}

export interface ShotHistory {
  canUndo: boolean;
  canRedo: boolean;
  revisions: Revision[];
}

interface ActivityProps {
  history: ShotHistory | null;
  busy: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onRestore: (seq: number) => void;
  onOpen: () => void;
  describe?: DescribeContext;
}

const SOURCE_NAMES: Record<string, string> = { mcp: 'Agent', ui: 'You', system: 'Studio' };

/** Lets a history label name a character and a moment the way the rest of the studio does. */
export interface DescribeContext {
  actorName: (id: string) => string | null;
  timecode: (seconds: number) => string;
}

const of = (who: string | null, withName: (w: string) => string, without: string) => (who ? withName(who) : without);

/** What each of the agent's tools did, in the past tense and in plain words. */
const TOOL_PHRASES: Record<string, (who: string | null) => string> = {
  add_actor: () => 'Added a character',
  update_actor: (w) => of(w, (n) => `Updated ${n}`, 'Updated a character'),
  remove_actor: (w) => of(w, (n) => `Removed ${n}`, 'Removed a character'),
  add_roster_character_to_shot: () => 'Brought a cast member into the shot',
  set_keyframe: (w) => of(w, (n) => `Set a key pose for ${n}`, 'Set a key pose'),
  copy_keyframe: (w) => of(w, (n) => `Copied a key pose for ${n}`, 'Copied a key pose'),
  delete_keyframe: (w) => of(w, (n) => `Deleted a key pose for ${n}`, 'Deleted a key pose'),
  shift_keyframes: (w) => of(w, (n) => `Shifted ${n}'s timing`, 'Shifted the timing'),
  set_easing_range: (w) => of(w, (n) => `Changed how ${n} moves between poses`, 'Changed how poses flow'),
  patch_bone: (w) => of(w, (n) => `Adjusted a joint on ${n}`, 'Adjusted a joint'),
  patch_root: (w) => of(w, (n) => `Moved ${n}`, 'Moved a character'),
  plant_feet: (w) => of(w, (n) => `Planted ${n}'s feet`, 'Planted feet on the ground'),
  solve_limb_ik: (w) => of(w, (n) => `Reached ${n}'s limb to a target`, 'Reached a limb to a target'),
  resolve_collisions: () => 'Separated overlapping bodies',
  add_camera_cut: () => 'Added a camera cut',
  update_camera_cut: () => 'Adjusted a camera cut',
  remove_camera_cut: () => 'Removed a camera cut',
  replace_camera_cuts: () => 'Re-cut the camera work',
  set_camera_preset: () => 'Changed the camera',
  add_fx_macro: () => 'Added an effect',
  update_fx_macro: () => 'Adjusted an effect',
  remove_fx_macro: () => 'Removed an effect',
  clear_fx_macros: () => 'Removed all the effects',
  add_stage_prop: () => 'Added a prop',
  update_stage_prop: () => 'Adjusted a prop',
  remove_stage_prop: () => 'Removed a prop',
  clear_stage_props: () => 'Removed all the props',
  apply_environment_preset: () => 'Changed the setting',
  update_environment: () => 'Adjusted the setting',
  update_shot_settings: () => 'Changed the shot settings',
  reset_samurai_duel: () => 'Rebuilt the whole duel: poses, camera and effects',
  restore_revision: () => 'Went back to an earlier version',
  restore_shot_from_backup: () => 'Restored the shot from a backup',
  undo: () => 'Undid a change',
  redo: () => 'Redid a change',
};

/** Older saves name the one setting they put back; say which, in the studio's words. */
const SETTING_PHRASES: Record<string, string> = {
  lockToShotCamera: 'Put the view back on the shot camera',
  camera: 'Put the camera back',
  environment: 'Put the setting back',
  fps: 'Put the frame rate back',
  duration: 'Put the shot length back',
};

/** A run of the same change reads as one line that says so, not a tally. */
const SEVERAL: Record<string, string> = {
  'Made a small edit': 'Made several small edits',
};

/** A history label, however it was written (by a tool, by an older save), in plain words. */
export function describeRevision(label: string, ctx?: DescribeContext): string {
  if (label === 'Studio edit') return 'Made a small edit';
  if (label.startsWith('Baseline')) return 'Where the shot started';
  if (/^Refined 15fps/.test(label)) return 'Reworked the duel for a 15 frames a second feel';
  const setting = /^Restore (\w+) from /.exec(label);
  if (setting) return SETTING_PHRASES[setting[1]] ?? 'Put a shot setting back';
  if (/^Restore revision \d+/.test(label) || label === 'Restore from Studio') return 'Went back to an earlier version';
  const [first, ...rest] = label.split(' ');
  if (!/^[a-z]+(_[a-z0-9]+)+$/.test(first) && !TOOL_PHRASES[first]) return label;

  let who: string | null = null;
  let when = '';
  for (const token of rest) {
    const time = /^@([\d.]+)s$/.exec(token);
    if (time && ctx) when = ` at ${ctx.timecode(Number(time[1]))}`;
    else if (!who && ctx) who = ctx.actorName(token);
  }
  const phrase = TOOL_PHRASES[first];
  if (phrase) return phrase(who) + when;
  // A tool this list has not caught up with: at least make it read as words
  const words = first.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1) + when;
}

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? 'a minute ago' : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

interface RevisionGroup {
  /** The newest revision in the run; going back to the group goes here. */
  head: Revision;
  what: string;
  count: number;
  isCurrent: boolean;
}

/** Dragging a slider saves many times over; a run of the same change by the same hand reads as one line. */
function groupRevisions(revisions: Revision[], ctx?: DescribeContext): RevisionGroup[] {
  const groups: RevisionGroup[] = [];
  for (const r of revisions) {
    const what = describeRevision(r.label, ctx);
    const last = groups[groups.length - 1];
    if (last && last.head.source === r.source && last.what === what && !r.isCurrent) {
      last.count += 1;
    } else {
      groups.push({ head: r, what, count: 1, isCurrent: r.isCurrent });
    }
  }
  return groups;
}

/** Undo, redo, and the list of recent changes to the shot, whoever made them. */
export const Activity: React.FC<ActivityProps> = ({ history, busy, onUndo, onRedo, onRestore, onOpen, describe }) => {
  const groups = useMemo(() => groupRevisions(history?.revisions ?? [], describe), [history, describe]);
  const undo = () => {
    log.info('history.undo');
    onUndo();
  };
  const redo = () => {
    log.info('history.redo');
    onRedo();
  };

  return (
    <div className="activity">
      <button className="icon-btn" onClick={undo} disabled={busy || !history?.canUndo} aria-label="Undo" data-tip="Undo" data-key="Ctrl Z">
        <Undo2 size={16} />
      </button>
      <button className="icon-btn" onClick={redo} disabled={busy || !history?.canRedo} aria-label="Redo" data-tip="Redo" data-key="Ctrl Shift Z">
        <Redo2 size={16} />
      </button>
      <Popover
        label="Recent changes"
        tip="Recent changes"
        triggerClassName="icon-btn"
        trigger={<History size={16} />}
        panelClassName="activity-panel"
        onOpen={onOpen}
      >
        {(close) => (
          <>
            <div className="activity-head">
              <div className="menu-title">Recent changes</div>
              <button className="btn btn-quiet" onClick={undo} disabled={busy || !history?.canUndo}>
                <Undo2 size={14} /> Undo
              </button>
              <button className="btn btn-quiet" onClick={redo} disabled={busy || !history?.canRedo}>
                <Redo2 size={14} /> Redo
              </button>
            </div>
            {!history ? (
              <p className="menu-note">Change history isn’t available. Check that the studio server is running.</p>
            ) : groups.length === 0 ? (
              <p className="menu-note">No changes yet. Edits made here or by an agent are listed as they happen, and any of them can be undone.</p>
            ) : (
              <ol className="activity-list">
                {groups.map((g) => (
                  <li key={g.head.seq} aria-current={g.isCurrent ? 'true' : undefined}>
                    <span className={`activity-who who-${g.head.source}`}>{SOURCE_NAMES[g.head.source] ?? g.head.source}</span>
                    <span className="activity-what">
                      {g.count > 1 ? (SEVERAL[g.what] ?? g.what) : g.what}
                      {g.count > 1 && !SEVERAL[g.what] && <small>{g.count} times</small>}
                    </span>
                    <span className="activity-when">{g.isCurrent ? 'Now showing' : timeAgo(g.head.createdAt)}</span>
                    {!g.isCurrent && (
                      <button
                        className="activity-restore"
                        disabled={busy}
                        onClick={() => {
                          log.info('history.restored', { seq: g.head.seq });
                          onRestore(g.head.seq);
                          close();
                        }}
                      >
                        Go back to this
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </Popover>
    </div>
  );
};
