import React, { useMemo, useRef, useState } from 'react';
import { createClientLogger } from '../../core/clientLog';
import type { EpisodeBoard, SceneDetail, ScriptLine } from '../../core/scenes';
import { trpc } from '../../core/sqliteClient';
import { Portrait } from '../Portrait';
import { scenesInOrder } from '../sceneLive';
import { href as pageHref } from '../router';
import { Busy, CastMember, CastPortrait, CharacterVoiceRecord, ErrorNote, errorText, SettingsLink, VoiceServiceStatus, voiceSourceName } from './shared';

const log = createClientLogger('voices');

/** A dialogue line that has no take yet, or whose take no longer says its words. */
export const needsVoice = (line: ScriptLine) => line.kind === 'dialogue' && (!line.audioTrackId || line.voiceStale);

/** Who has how many lines, and how many of them still need voicing. */
export function countLines(details: Map<string, SceneDetail>): Map<string, { lines: number; waiting: number }> {
  const out = new Map<string, { lines: number; waiting: number }>();
  for (const scene of details.values()) {
    for (const line of scene.lines) {
      if (line.kind !== 'dialogue' || !line.characterId) continue;
      const c = out.get(line.characterId) ?? { lines: 0, waiting: 0 };
      c.lines++;
      if (needsVoice(line)) c.waiting++;
      out.set(line.characterId, c);
    }
  }
  return out;
}

interface Result {
  voiced: number;
  failed: Array<{ lineId: string; message: string }>;
  skipped: number;
  /** A problem with the whole request rather than with one line. */
  problem?: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The script's dialogue that has no voice yet, scene by scene, so the person can see what will be spoken, by whom
 * and with which voice before asking for it. Nothing is voiced until the button of a scene is pressed.
 */
export const LinesWaiting: React.FC<{
  board: EpisodeBoard | null;
  details: Map<string, SceneDetail>;
  error: string;
  cast: CastMember[];
  assigned: CharacterVoiceRecord[];
  status: VoiceServiceStatus | null;
  /** Called after a scene was voiced, so the page can fetch the new takes. */
  onVoiced: () => void;
  /** Chooses a cast member on the page, to give them a voice. */
  onChoose: (characterId: string) => void;
}> = ({ board, details, error, cast, assigned, status, onVoiced, onChoose }) => {
  const [working, setWorking] = useState<{ sceneId: string; total: number } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});
  const castById = useMemo(() => new Map(cast.map((m) => [m.id, m])), [cast]);
  const voiceOf = (id: string | null) => (id ? assigned.find((a) => a.characterId === id) : undefined);
  const connected = Boolean(status?.connected);
  const offlineOk = status?.offlineVoices !== false;
  const started = useRef(0);

  // Scenes in story order that have lines waiting, or a result to show from a moment ago
  const scenes = useMemo(() => {
    if (!board) return [];
    return scenesInOrder(board)
      .map((entry) => ({ ...entry, detail: details.get(entry.scene.id) ?? null }))
      .filter((entry) => entry.detail && (entry.detail.lines.some(needsVoice) || results[entry.scene.id]));
  }, [board, details, results]);

  const totalDialogue = useMemo(() => [...details.values()].reduce((n, d) => n + d.lines.filter((l) => l.kind === 'dialogue').length, 0), [details]);

  /** Which voice will speak for someone, in the person's words. */
  const providerOf = (characterId: string | null) => {
    const v = voiceOf(characterId);
    if (v) return { text: `${v.voiceName}, ${voiceSourceName(v.provider)}`, elevenlabs: v.provider === 'elevenlabs', ready: v.provider !== 'elevenlabs' || connected, none: false };
    return {
      text: offlineOk ? 'No voice chosen yet. A voice built into this computer will speak' : 'No voice chosen yet',
      elevenlabs: false,
      ready: offlineOk,
      none: true,
    };
  };

  const voice = async (detail: SceneDetail, lines: ScriptLine[]) => {
    setConfirming(null);
    setWorking({ sceneId: detail.id, total: lines.length });
    setResults((r) => {
      const { [detail.id]: _gone, ...rest } = r;
      return rest;
    });
    started.current = Date.now();
    const providers = [...new Set(lines.map((l) => voiceOf(l.characterId)?.provider ?? 'local-sapi'))];
    log.info('voice.started', { sceneId: detail.id, lines: lines.length, providers });
    try {
      const res = await trpc.scenes.voice.mutate({ sceneId: detail.id, lineIds: lines.map((l) => l.id), redo: lines.some((l) => l.audioTrackId) });
      log.info('voice.finished', { sceneId: detail.id, voiced: res.voiced.length, failed: res.failed.length, skipped: res.skipped.length, durationMs: Date.now() - started.current });
      setResults((r) => ({ ...r, [detail.id]: { voiced: res.voiced.length, failed: res.failed, skipped: res.skipped.length } }));
    } catch (err) {
      log.error('voice.failed', err, { sceneId: detail.id, lines: lines.length, durationMs: Date.now() - started.current });
      setResults((r) => ({ ...r, [detail.id]: { voiced: 0, failed: [], skipped: 0, problem: errorText(err, 'The lines could not be voiced. Try again.') } }));
    } finally {
      setWorking(null);
      onVoiced();
    }
  };

  if (!board && !error) return null;
  if (error && !board) {
    return (
      <section className="voice-panel voice-waiting" aria-label="Lines waiting for a voice">
        <header className="voice-panel-heading">
          <h2>Lines waiting for a voice</h2>
        </header>
        <p className="voice-hint">{error}</p>
      </section>
    );
  }
  // A series with no script has nothing to say here
  if (totalDialogue === 0) return null;

  return (
    <section className="voice-panel voice-waiting" aria-label="Lines waiting for a voice">
      <header className="voice-panel-heading">
        <h2>Lines waiting for a voice</h2>
        <p>
          {scenes.length === 0
            ? `All ${plural(totalDialogue, 'line')} in the script ${totalDialogue === 1 ? 'is' : 'are'} voiced.`
            : 'Each scene is voiced when you ask, one line at a time, with the voice shown for each speaker.'}
        </p>
      </header>

      {scenes.map(({ scene, detail, episodeNumber, sceneNumber }) => {
        const d = detail!;
        const waiting = d.lines.filter(needsVoice);
        const speakers = [...new Set(waiting.map((l) => l.characterId))];
        const busyHere = working?.sceneId === d.id;
        const otherBusy = working !== null && !busyHere;
        const result = results[d.id];
        const notReady = speakers.filter((id) => !providerOf(id).ready);
        const paid = waiting.filter((l) => providerOf(l.characterId).elevenlabs);
        const place = episodeNumber && sceneNumber ? `Episode ${episodeNumber}, scene ${sceneNumber}` : '';
        const done = busyHere ? Math.max(0, working.total - waiting.length) : 0;
        return (
          <article key={d.id} className="voice-scene" aria-label={scene.title}>
            <header>
              <div>
                {place && <small>{place}</small>}
                <h3>
                  <a href={pageHref(`scenes/${encodeURIComponent(d.id)}`)}>{d.title || 'Untitled scene'}</a>
                </h3>
              </div>
              {waiting.length > 0 && <span className="voice-scene-count">{plural(waiting.length, 'line')} waiting</span>}
            </header>

            {waiting.length > 0 && (
              <>
                <ul className="voice-scene-who" aria-label="Who will speak, and with which voice">
                  {speakers.map((id) => {
                    const member = id ? castById.get(id) : undefined;
                    const how = providerOf(id);
                    return (
                      <li key={id ?? 'someone'} data-ready={how.ready}>
                        {member ? <CastPortrait member={member} size={28} /> : id ? <Portrait id={id} size={28} name={id} /> : null}
                        <span>
                          <b>{member?.name ?? 'Someone'}</b>
                          <small>{how.text}</small>
                        </span>
                        {how.none && member && (
                          <button type="button" className="btn btn-quiet" aria-label={`Choose a voice for ${member.name}`} onClick={() => onChoose(member.id)}>
                            Choose a voice
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <ol className="voice-scene-lines">
                  {waiting.map((line) => {
                    const member = line.characterId ? castById.get(line.characterId) : undefined;
                    return (
                      <li key={line.id}>
                        {member ? <CastPortrait member={member} size={32} /> : line.characterId ? <Portrait id={line.characterId} size={32} name={line.characterId} /> : <span className="voice-line-blank" aria-hidden="true" />}
                        <span>
                          <span className="voice-line-words">“{line.text}”</span>
                          <small>
                            {member?.name ?? 'Someone'}
                            {line.direction ? `, ${line.direction}` : ''}
                            {line.voiceStale ? '. The words changed after it was voiced' : ''}
                          </small>
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}

            {notReady.length > 0 && waiting.length > 0 && (
              <p className="notice">
                {notReady
                  .map((id) => castById.get(id ?? '')?.name ?? 'Someone')
                  .join(' and ')}{' '}
                {notReady.length === 1 ? 'has' : 'have'} no voice that can speak right now. {voiceOf(notReady[0]) ? <><SettingsLink />, or choose a different voice above.</> : 'Choose a voice above first.'}
              </p>
            )}

            {confirming === d.id && !busyHere ? (
              <div className="settings-confirm" role="group" aria-label={`Voice ${d.title}`}>
                <p>
                  {plural(paid.length, 'line')} will be spoken with ElevenLabs, which uses your ElevenLabs account. Voice all {plural(waiting.length, 'line')} in this scene?
                </p>
                <div className="voice-actions">
                  <button type="button" className="btn primary" onClick={() => void voice(d, waiting)}>
                    Voice the lines
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={() => setConfirming(null)}>
                    Not now
                  </button>
                </div>
              </div>
            ) : (
              waiting.length > 0 && (
                <div className="voice-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busyHere || otherBusy || notReady.length > 0}
                    onClick={() => (paid.length > 0 ? setConfirming(d.id) : void voice(d, waiting))}
                  >
                    Voice this scene’s lines
                  </button>
                  {busyHere && (
                    <Busy>
                      {done > 0 ? `${done} of ${working.total} voiced` : `Voicing ${plural(working.total, 'line')}`}
                    </Busy>
                  )}
                </div>
              )
            )}

            {result && !busyHere && (
              <div className="voice-scene-result" role="status">
                {result.problem ? (
                  <ErrorNote>{result.problem}</ErrorNote>
                ) : (
                  <>
                    <p className="voice-said">
                      {result.voiced > 0 ? `${plural(result.voiced, 'line')} voiced.` : 'Nothing was voiced.'}
                      {result.skipped > 0 ? ` ${plural(result.skipped, 'line')} skipped.` : ''}
                      {result.voiced > 0 && <> Their lengths now set the timing of the shot.</>}
                    </p>
                    {result.failed.length > 0 && (
                      <ErrorNote>
                        {plural(result.failed.length, 'line')} could not be voiced:{' '}
                        {result.failed
                          .map((f) => {
                            const line = d.lines.find((l) => l.id === f.lineId);
                            return `${line ? `“${line.text.slice(0, 40)}${line.text.length > 40 ? '…' : ''}”` : 'a line'} (${f.message})`;
                          })
                          .join('; ')}
                      </ErrorNote>
                    )}
                  </>
                )}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
};
