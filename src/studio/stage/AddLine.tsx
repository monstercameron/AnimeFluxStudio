import React, { useEffect, useState } from 'react';
import { Loader2, MessageSquarePlus } from 'lucide-react';
import { createClientLogger } from '../../core/clientLog';
import { trpc } from '../../core/sqliteClient';
import type { ShotState } from '../../core/types';
import { Portrait } from '../Portrait';
import { formatTimecode, Playhead } from './playhead';
import { Popover } from './Popover';
import { actorColor, splitActorName } from './shotModel';
import { SHOT_AUDIO_CHANGED } from './useShotSound';

const log = createClientLogger('stage');

interface AddLineProps {
  shotId: string;
  shot: ShotState;
  playhead: Playhead;
}

type Status = { kind: 'busy' | 'done' | 'error'; text: string } | null;

/**
 * Adds a spoken line from the Screening room: who says it, the words and how, at the playhead.
 * The line goes into the scene's script in time order and is voiced with the speaker's voice;
 * voicing carries on (and reports on the button) if the panel is closed meanwhile.
 */
export const AddLine: React.FC<AddLineProps> = ({ shotId, shot, playhead }) => {
  const actors = shot.actors;
  const [speaker, setSpeaker] = useState<string>(actors[0]?.character.id ?? '');
  const [text, setText] = useState('');
  const [direction, setDirection] = useState('');
  const [at, setAt] = useState(0);
  const [status, setStatus] = useState<Status>(null);
  const busy = status?.kind === 'busy';

  useEffect(() => {
    if (!actors.some((a) => a.character.id === speaker)) setSpeaker(actors[0]?.character.id ?? '');
  }, [actors, speaker]);

  const submit = async () => {
    const words = text.trim();
    if (!words || !speaker || busy) return;
    const who = splitActorName(actors.find((a) => a.character.id === speaker)?.character.name ?? '').name;
    const when = formatTimecode(at, shot.fps);
    setStatus({ kind: 'busy', text: `Voicing ${who} at ${when}…` });
    log.info('line.add.started', { shotId, characterId: speaker, at, chars: words.length });
    try {
      const r = await trpc.scenes.addLineAt.mutate({ shotId, characterId: speaker, text: words, direction: direction.trim() || undefined, at });
      setText('');
      setDirection('');
      setStatus({ kind: 'done', text: `${who} speaks at ${when} for ${r.durationSec.toFixed(1)} seconds.` });
      window.dispatchEvent(new Event(SHOT_AUDIO_CHANGED));
      log.info('line.add.finished', { shotId, trackId: r.trackId, lineId: r.lineId, durationSec: r.durationSec });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setStatus({ kind: 'error', text: message });
      log.warn('line.add.failed', { shotId }, err);
    }
  };

  return (
    <Popover
      label="Add a line"
      tip={busy ? status!.text : 'Add a spoken line at the playhead'}
      side="top"
      triggerClassName="btn btn-quiet"
      panelClassName="menu-panel add-line-panel"
      onOpen={() => {
        setAt(playhead.time);
        if (status && status.kind !== 'busy') setStatus(null);
      }}
      trigger={
        <>
          {busy ? <Loader2 size={15} className="spin" /> : <MessageSquarePlus size={15} />} Line
        </>
      }
    >
      <div className="menu-group">
        <div className="menu-title">Add a line at {formatTimecode(at, shot.fps)}</div>
        {actors.length === 0 ? (
          <p className="menu-note">Add a character to this shot first.</p>
        ) : (
          <div className="add-line-speakers" role="radiogroup" aria-label="Who speaks">
            {actors.map((a) => {
              const name = splitActorName(a.character.name).name;
              return (
                <button
                  key={a.character.id}
                  type="button"
                  role="radio"
                  aria-checked={speaker === a.character.id}
                  className="add-line-speaker"
                  onClick={() => setSpeaker(a.character.id)}
                >
                  <Portrait id={a.character.id} size={24} ring={actorColor(a)} name={name} />
                  <span>{name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      <label className="field">
        <span>What they say</span>
        <textarea
          rows={3}
          value={text}
          maxLength={4000}
          placeholder="Then come, brother."
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
            e.stopPropagation();
          }}
        />
      </label>
      <label className="field">
        <span>How, if it matters</span>
        <input
          type="text"
          value={direction}
          maxLength={400}
          placeholder="quietly, wounded"
          onChange={(e) => setDirection(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
            e.stopPropagation();
          }}
        />
      </label>
      <button type="button" className="btn primary" disabled={busy || !text.trim() || !speaker} onClick={() => void submit()}>
        {busy ? <Loader2 size={14} className="spin" /> : <MessageSquarePlus size={14} />} {busy ? 'Voicing…' : 'Add and voice'}
      </button>
      <p className={`menu-note${status?.kind === 'error' ? ' add-line-error' : ''}`} role="status">
        {status?.text ?? 'Spoken with the voice set on the Voices page. Local voices take a minute or two; you can keep watching.'}
      </p>
    </Popover>
  );
};
