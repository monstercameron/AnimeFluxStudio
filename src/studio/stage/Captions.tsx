import React, { useEffect, useRef, useState } from 'react';
import { trpc } from '../../core/sqliteClient';
import { createClientLogger } from '../../core/clientLog';
import type { ShotState } from '../../core/types';
import { Playhead } from './playhead';
import { splitActorName } from './shotModel';
import { SHOT_AUDIO_CHANGED } from './useShotSound';

const log = createClientLogger('stage');

interface CaptionLine {
  id: string;
  start: number;
  end: number;
  text: string;
  speakerId: string | null;
}

interface Voice {
  name: string;
  color: string | null;
}

interface CaptionsProps {
  shotId: string;
  actors: ShotState['actors'];
  playhead: Playhead;
  isPlaying: boolean;
}

/**
 * The shot's dialogue as subtitles at the bottom of the picture, with who says it. The lines come
 * from the shot's voiced takes: each shows from when it starts to when it ends. The playhead is
 * read as the other overlays read it, outside React, and only a change of line renders.
 */
export const Captions: React.FC<CaptionsProps> = ({ shotId, actors, playhead, isPlaying }) => {
  const [lines, setLines] = useState<CaptionLine[]>([]);
  const [roster, setRoster] = useState<Map<string, Voice>>(new Map());
  const [shown, setShown] = useState<CaptionLine[]>([]);
  const lastKey = useRef('');
  const rosterAsked = useRef(false);

  // The takes are read when the shot opens, when the window comes back, and when playing starts
  useEffect(() => {
    let alive = true;
    const load = () =>
      trpc.listAudioTracks
        .query({ shotId })
        .then((tracks) => {
          if (!alive) return;
          const next = tracks
            .filter((t) => t.kind === 'dialogue' && t.provider !== 'local-upload' && t.textOrPrompt.trim())
            .map((t) => ({ id: t.id, start: t.startTime, end: t.startTime + t.durationSec, text: t.textOrPrompt.trim(), speakerId: t.characterId }))
            .sort((a, b) => a.start - b.start);
          setLines((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        })
        .catch((err) => log.warn('captions.failed', { shotId }, err));
    void load();
    window.addEventListener('focus', load);
    window.addEventListener(SHOT_AUDIO_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener('focus', load);
      window.removeEventListener(SHOT_AUDIO_CHANGED, load);
    };
  }, [shotId, isPlaying]);

  // Someone who speaks but is not in the shot is named from the cast list, once
  useEffect(() => {
    if (rosterAsked.current || !lines.some((l) => l.speakerId && !actors.some((a) => a.character.id === l.speakerId))) return;
    rosterAsked.current = true;
    trpc.listRosterCharacters
      .query()
      .then((list) => setRoster(new Map(list.map((r) => [r.id, { name: splitActorName(r.name).name, color: r.accentHex || r.outfitPrimaryHex || null }]))))
      .catch((err) => log.warn('captions.cast.failed', undefined, err));
  }, [lines, actors]);

  useEffect(() => {
    const update = (t: number) => {
      const next = lines.filter((l) => t >= l.start && t < l.end);
      const key = next.map((l) => l.id).join('|');
      if (key === lastKey.current) return;
      lastKey.current = key;
      setShown(next);
    };
    lastKey.current = '\0';
    update(playhead.time);
    return playhead.subscribe(update);
  }, [lines, playhead]);

  if (shown.length === 0) return null;

  const who = (id: string | null): Voice | null => {
    if (!id) return null;
    const actor = actors.find((a) => a.character.id === id);
    if (actor) return { name: splitActorName(actor.character.name).name, color: actor.character.palette.accent || actor.character.palette.outfitPrimary };
    return roster.get(id) ?? null;
  };

  return (
    <div className="captions">
      {shown.map((l) => {
        const speaker = who(l.speakerId);
        return (
          <p key={l.id} className="caption" style={speaker?.color ? ({ '--speaker': speaker.color } as React.CSSProperties) : undefined}>
            {speaker && <b>{speaker.name}</b>}
            <span>{l.text}</span>
          </p>
        );
      })}
    </div>
  );
};
