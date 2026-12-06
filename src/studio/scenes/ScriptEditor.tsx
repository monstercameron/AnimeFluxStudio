import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AudioLines, ChevronsUpDown, Plus, Trash2 } from 'lucide-react';
import type { SceneDetail, ScriptLine, ScriptLineKind } from '../../core/scenes';
import { trpc } from '../../core/sqliteClient';
import { createClientLogger } from '../../core/clientLog';
import { CharacterList } from '../CharacterList';
import { Popover, Segmented } from '../stage/Popover';
import { AudioTrackRecord, Busy, CastMember, CharacterVoiceRecord, errorText, PlayButton, PlayMeter } from '../voice/shared';
import { AutoText, useDraft } from './fields';
import { SpeakerFace } from './speakers';

const log = createClientLogger('scenes');

/** What happened to a line when its scene was voiced, shown on the line itself. */
export interface LineResult {
  state: 'failed' | 'skipped';
  message: string;
}

const KINDS: Array<{ value: ScriptLineKind; label: string; hint: string }> = [
  { value: 'action', label: 'Action', hint: 'What we see happen' },
  { value: 'dialogue', label: 'Dialogue', hint: 'Something a character says' },
  { value: 'sound', label: 'Sound', hint: 'A sound we hear: an effect, or music' },
];

const seconds = (n: number) => `${Number(n.toFixed(1))} s`;

interface ScriptEditorProps {
  scene: SceneDetail;
  cast: CastMember[];
  byId: Map<string, CastMember>;
  voices: CharacterVoiceRecord[];
  tracks: Map<string, AudioTrackRecord>;
  results: Record<string, LineResult>;
  voicing: boolean;
  onChanged: () => Promise<unknown>;
  onProblem: (text: string) => void;
  onVoiceOne: (lineId: string) => void;
  onClearResult: (lineId: string) => void;
}

/** The script, set like a screenplay, with a small composer after the last line. */
export const ScriptEditor: React.FC<ScriptEditorProps> = ({ scene, cast, byId, voices, tracks, results, voicing, onChanged, onProblem, onVoiceOne, onClearResult }) => {
  const lines = scene.lines;
  const shotNumber = useMemo(() => new Map([...scene.shots].sort((a, b) => a.position - b.position).map((s, i) => [s.id, i + 1])), [scene.shots]);
  /** After a move the line is back in the DOM in its new place; focus follows it. */
  const refocus = useRef<{ id: string; act: 'up' | 'down' } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  useLayoutEffect(() => {
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    const button = listRef.current?.querySelector<HTMLElement>(`[data-line="${want.id}"] [data-act="${want.act}"]:not(:disabled)`) ?? listRef.current?.querySelector<HTMLElement>(`[data-line="${want.id}"] [data-act]:not(:disabled)`);
    button?.focus();
  }, [lines]);

  /** One change to the script: do it, log it, load the script again. A failure is said, and the script is put right. */
  const run = async (event: string, data: Record<string, unknown>, work: () => Promise<unknown>) => {
    try {
      await work();
      log.info(event, { sceneId: scene.id, ...data });
      onProblem('');
      await onChanged();
      return true;
    } catch (err) {
      log.error(`${event}.failed`, err, { sceneId: scene.id, ...data });
      onProblem(errorText(err, 'That change could not be saved. Try again.'));
      await onChanged();
      return false;
    }
  };

  const update = (line: ScriptLine, patch: { text?: string; direction?: string; shotId?: string | null; characterId?: string | null }) => {
    onClearResult(line.id);
    return run('line.updated', { lineId: line.id, fields: Object.keys(patch) }, () => trpc.scenes.updateLine.mutate({ lineId: line.id, ...patch }));
  };

  const move = (line: ScriptLine, to: number, act: 'up' | 'down') => {
    if (to < 0 || to >= lines.length) return;
    refocus.current = { id: line.id, act };
    return run('line.moved', { lineId: line.id, from: line.position, to }, () => trpc.scenes.moveLine.mutate({ lineId: line.id, position: to }));
  };

  const remove = (line: ScriptLine) => run('line.deleted', { lineId: line.id, kind: line.kind, voiced: Boolean(line.audioTrackId) }, () => trpc.scenes.removeLine.mutate({ lineId: line.id }));

  const add = (input: { kind: ScriptLineKind; text: string; characterId?: string | null; direction?: string }) =>
    run('line.added', { kind: input.kind, characterId: input.characterId ?? null }, () => trpc.scenes.addLine.mutate({ sceneId: scene.id, ...input }));

  return (
    <div className="script">
      {lines.length === 0 ? (
        <p className="script-empty">The script is empty. Add the first line below: what we see, what is said, or a sound we hear.</p>
      ) : (
        <ol className="script-lines" ref={listRef} aria-label="Script">
          {lines.map((line, i) => (
            <LineRow
              key={line.id}
              line={line}
              index={i}
              count={lines.length}
              member={line.characterId ? (byId.get(line.characterId) ?? null) : null}
              cast={cast}
              byId={byId}
              voices={voices}
              track={line.audioTrackId ? (tracks.get(line.audioTrackId) ?? null) : null}
              shots={scene.shots}
              shotNumber={shotNumber}
              result={results[line.id]}
              voicing={voicing}
              onUpdate={(patch) => update(line, patch)}
              onMove={(dir) => move(line, i + dir, dir < 0 ? 'up' : 'down')}
              onRemove={() => remove(line)}
              onVoice={() => onVoiceOne(line.id)}
            />
          ))}
        </ol>
      )}
      {lines.length > 1 && <p className="script-hint">Hold Alt and press the up or down arrow in a line to move it. Press Enter to save what you typed.</p>}
      <Composer cast={cast} byId={byId} voices={voices} lines={lines} onAdd={add} />
    </div>
  );
};

// ---------------------------------------------------------------- one line

interface LineRowProps {
  line: ScriptLine;
  index: number;
  count: number;
  member: CastMember | null;
  cast: CastMember[];
  byId: Map<string, CastMember>;
  voices: CharacterVoiceRecord[];
  track: AudioTrackRecord | null;
  shots: SceneDetail['shots'];
  shotNumber: Map<string, number>;
  result?: LineResult;
  voicing: boolean;
  onUpdate: (patch: { text?: string; direction?: string; shotId?: string | null; characterId?: string | null }) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  onVoice: () => void;
}

const LineRow: React.FC<LineRowProps> = ({ line, index, count, member, cast, byId, voices, track, shots, shotNumber, result, voicing, onUpdate, onMove, onRemove, onVoice }) => {
  const [confirming, setConfirming] = useState(false);
  const words = useDraft(line.text, (text) => onUpdate({ text }));
  const direction = useDraft(line.direction, (text) => onUpdate({ direction: text }), { allowEmpty: true });
  const isDialogue = line.kind === 'dialogue';
  const voiced = isDialogue && Boolean(line.audioTrackId);
  const stale = voiced && line.voiceStale;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    // Whatever is being typed is saved before the line changes place
    (document.activeElement as HTMLElement | null)?.blur();
    onMove(e.key === 'ArrowUp' ? -1 : 1);
  };

  const wordsField = (
    <AutoText
      className="line-words"
      aria-label={line.kind === 'dialogue' ? `What ${member?.name ?? 'they'} say${member ? 's' : ''}` : line.kind === 'sound' ? 'The sound' : 'The action'}
      placeholder={line.kind === 'dialogue' ? 'What is said' : line.kind === 'sound' ? 'The sound' : 'What happens'}
      {...words.bind}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          words.revert();
          e.currentTarget.blur();
        }
      }}
    />
  );

  return (
    <li className="line" data-kind={line.kind} data-line={line.id} data-voiced={voiced || undefined} data-stale={stale || undefined} data-failed={result?.state === 'failed' || undefined} onKeyDown={onKeyDown}>
      {isDialogue && (
        <div className="line-who">
          <SpeakerPicker cast={cast} byId={byId} voices={voices} value={line.characterId} onChange={(id) => onUpdate({ characterId: id })} variant="line" />
        </div>
      )}
      {line.kind === 'sound' && (
        <span className="line-sound-mark" aria-hidden="true">
          <AudioLines size={16} />
        </span>
      )}

      <div className="line-body">
        {isDialogue && (
          <div className="line-direction" data-empty={direction.draft.trim() ? undefined : 'true'}>
            <div>
              <input
                type="text"
                aria-label="How it is said"
                placeholder="how it is said"
                maxLength={400}
                {...direction.bind}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    direction.revert();
                    e.currentTarget.blur();
                  }
                }}
              />
            </div>
          </div>
        )}
        {wordsField}

        {isDialogue && (
          <div className="line-voice">
            {voiced && track ? (
              <>
                <PlayButton id={`line:${line.id}`} source={track.audioUrl} what={`${member?.name ?? 'the'} line`} />
                <PlayMeter id={`line:${line.id}`} lengthSec={track.durationSec} />
              </>
            ) : null}
            {stale ? (
              <span className="line-state" data-state="stale">
                Words changed since it was voiced
              </span>
            ) : voiced ? (
              <span className="line-state" data-state="voiced">
                Voiced{track ? `, ${seconds(track.durationSec)}` : ''}
              </span>
            ) : (
              <span className="line-state" data-state="none">
                Not voiced yet
              </span>
            )}
            {(!voiced || stale) && (
              <button type="button" className="btn btn-quiet line-voice-btn" disabled={voicing} onClick={onVoice}>
                {stale ? 'Voice it again' : 'Voice this line'}
              </button>
            )}
          </div>
        )}

        {result && (
          <p className="line-result" data-state={result.state} role={result.state === 'failed' ? 'alert' : 'status'}>
            {result.state === 'failed' ? `Could not be voiced. ${result.message}` : result.message}
          </p>
        )}

        {confirming && (
          <div className="line-confirm" role="group" aria-label="Remove this line">
            <p>This line has been voiced. Remove it from the script?</p>
            <div className="voice-actions">
              <button type="button" className="btn danger" onClick={onRemove}>
                Remove the line
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="line-tools">
        {shots.length > 1 && (
          <label className="line-shot" data-empty={line.shotId ? undefined : 'true'}>
            <span className="scenes-sr">Shot this line plays in</span>
            <select value={line.shotId ?? ''} onChange={(e) => onUpdate({ shotId: e.target.value || null })}>
              <option value="">No shot yet</option>
              {[...shots]
                .sort((a, b) => a.position - b.position)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {`Shot ${shotNumber.get(s.id)}`}
                  </option>
                ))}
            </select>
          </label>
        )}
        <div className="line-buttons">
          <button type="button" className="icon-btn" data-act="up" aria-label="Move the line up" data-tip="Move up" data-key="Alt ↑" disabled={index === 0} onClick={() => onMove(-1)}>
            <ArrowUp size={15} />
          </button>
          <button type="button" className="icon-btn" data-act="down" aria-label="Move the line down" data-tip="Move down" data-key="Alt ↓" disabled={index === count - 1} onClick={() => onMove(1)}>
            <ArrowDown size={15} />
          </button>
          <button
            type="button"
            className="icon-btn line-delete"
            data-act="delete"
            aria-label="Remove the line"
            data-tip="Remove the line"
            onClick={() => (voiced ? setConfirming((c) => !c) : onRemove())}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
    </li>
  );
};

// ---------------------------------------------------------------- who speaks

/** Pick a speaker from the cast, with their portraits. The same list the Voices page uses. */
export const SpeakerPicker: React.FC<{
  cast: CastMember[];
  byId: Map<string, CastMember>;
  voices: CharacterVoiceRecord[];
  value: string | null;
  onChange: (id: string) => void;
  variant: 'line' | 'composer';
}> = ({ cast, byId, voices, value, onChange, variant }) => {
  const member = value ? (byId.get(value) ?? null) : null;
  const name = member?.name ?? (value ? 'Someone not in the cast' : 'Choose who speaks');
  return (
    <Popover
      label={`Speaker: ${name}. Change who speaks`}
      align="start"
      side={variant === 'composer' ? 'top' : 'bottom'}
      triggerClassName={`speaker-trigger speaker-trigger-${variant}`}
      trigger={
        <>
          {value ? <SpeakerFace id={value} member={member} size={variant === 'line' ? 38 : 30} /> : null}
          <span className="speaker-trigger-name">{name}</span>
          <ChevronsUpDown size={13} aria-hidden="true" />
        </>
      }
      panelClassName="speaker-panel"
    >
      {(close) => (
        <CharacterList
          heading="Who speaks"
          count={`${cast.length}`}
          searchable={cast.length > 8}
          foldAt={0}
          selectedId={value ?? ''}
          items={cast.map((m) => {
            const v = voices.find((x) => x.characterId === m.id);
            return { id: m.id, name: m.name, subtitle: v?.voiceName ?? (m.role || undefined), marked: Boolean(v), look: m.look, ringColor: m.inShot ? m.color : undefined };
          })}
          ring={(item) => item.ringColor}
          emptyText="The cast is empty. Add characters on the Cast page."
          onSelect={(id) => {
            close();
            if (id !== value) onChange(id);
          }}
        />
      )}
    </Popover>
  );
};

// ---------------------------------------------------------------- adding a line

const Composer: React.FC<{
  cast: CastMember[];
  byId: Map<string, CastMember>;
  voices: CharacterVoiceRecord[];
  lines: ScriptLine[];
  onAdd: (input: { kind: ScriptLineKind; text: string; characterId?: string | null; direction?: string }) => Promise<boolean>;
}> = ({ cast, byId, voices, lines, onAdd }) => {
  const [kind, setKind] = useState<ScriptLineKind>('action');
  const [speakerId, setSpeakerId] = useState('');
  const [text, setText] = useState('');
  const [direction, setDirection] = useState('');
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // The last speaker is the likeliest next one; until someone has spoken, the first of the cast
  const lastSpeaker = [...lines].reverse().find((l) => l.kind === 'dialogue' && l.characterId)?.characterId ?? '';
  const speaker = speakerId && byId.has(speakerId) ? speakerId : lastSpeaker && byId.has(lastSpeaker) ? lastSpeaker : (cast[0]?.id ?? '');
  const canAdd = !busy && text.trim().length > 0 && (kind !== 'dialogue' || Boolean(speaker));

  const submit = async () => {
    if (!canAdd) return;
    setBusy(true);
    const ok = await onAdd({
      kind,
      text: text.trim(),
      ...(kind === 'dialogue' ? { characterId: speaker, direction: direction.trim() } : {}),
    });
    setBusy(false);
    if (ok) {
      setText('');
      setDirection('');
      if (kind === 'dialogue') setSpeakerId(speaker);
    }
    textRef.current?.focus();
  };

  return (
    <form
      className="composer"
      aria-label="Add a line"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="composer-top">
        <Segmented label="Kind of line" value={kind} options={KINDS} onChange={setKind} />
        {kind === 'dialogue' && <SpeakerPicker cast={cast} byId={byId} voices={voices} value={speaker || null} onChange={setSpeakerId} variant="composer" />}
      </div>
      {kind === 'dialogue' && (
        <label className="field composer-direction">
          <span>How it is said (optional)</span>
          <input type="text" value={direction} maxLength={400} placeholder="quietly, not looking at him" onChange={(e) => setDirection(e.target.value)} />
        </label>
      )}
      <div className="composer-line">
        <label className="field">
          <span className="scenes-sr">{kind === 'dialogue' ? 'What is said' : kind === 'sound' ? 'The sound' : 'What happens'}</span>
          <textarea
            ref={textRef}
            rows={2}
            value={text}
            maxLength={4000}
            placeholder={kind === 'dialogue' ? (speaker && byId.get(speaker) ? `What ${byId.get(speaker)!.name} says` : 'What is said') : kind === 'sound' ? 'The rain hammers the roof tiles' : 'Kuro steps out onto the rooftop'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </label>
        <button type="submit" className="btn primary" disabled={!canAdd}>
          <Plus size={14} /> Add line
        </button>
      </div>
      {busy && <Busy>Adding the line</Busy>}
    </form>
  );
};
