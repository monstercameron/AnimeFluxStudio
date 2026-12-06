import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Clapperboard, Mic, Plus, Volume2, Wand2 } from 'lucide-react';
import type { SceneDetail, SceneShot } from '../../core/scenes';
import { enterShot, trpc } from '../../core/sqliteClient';
import { createClientLogger } from '../../core/clientLog';
import { AudioTrackRecord, Busy, CastMember, CharacterVoiceRecord, errorText, SettingsLink, useStopSoundOnLeave, useVoiceService, voiceSourceName } from '../voice/shared';
import { href as pageHref, navigate } from '../router';
import { useDraft } from './fields';
import { LineResult, ScriptEditor } from './ScriptEditor';
import { StageStrip } from './StageStrip';
import { SpeakerFace, useCast } from './speakers';
import { useScene } from './useScenes';

const log = createClientLogger('scenes');

const seconds = (n: number) => `${Number(n.toFixed(1))} s`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One scene: its title and what it is about, how far along it is, and the script. */
export const SceneView: React.FC<{ sceneId: string }> = ({ sceneId }) => {
  const { scene, board, error, loading, reload } = useScene(sceneId);
  const { cast, byId } = useCast();
  const { status: service } = useVoiceService();
  const [voices, setVoices] = useState<CharacterVoiceRecord[]>([]);
  const [problem, setProblem] = useState('');
  const [results, setResults] = useState<Record<string, LineResult>>({});
  const [voicing, setVoicing] = useState(false);
  const [outcome, setOutcome] = useState('');
  useStopSoundOnLeave();

  useEffect(() => {
    trpc.listCharacterVoices
      .query()
      .then(setVoices)
      .catch((err) => log.warn('voices.failed', undefined, err));
  }, []);

  const tracks = useSceneTracks(scene);

  const place = useMemo(() => {
    if (!scene || !board) return '';
    const episode = board.episodes.find((e) => e.id === scene.episodeId);
    const n = (episode?.scenes ?? board.unplaced).findIndex((s) => s.id === scene.id) + 1;
    return episode ? `Episode ${episode.position + 1}, scene ${n}` : `Scene ${n}, not in an episode yet`;
  }, [scene, board]);

  const clearResult = useCallback((lineId: string) => {
    setResults((r) => {
      if (!r[lineId]) return r;
      const { [lineId]: _gone, ...rest } = r;
      return rest;
    });
  }, []);

  /** Speaks the lines that need it, in script order, and says what became of each. */
  const voice = useCallback(
    async (lineIds: string[] | undefined, redo: boolean) => {
      if (!scene || voicing) return;
      const targets = lineIds ?? scene.lines.filter((l) => l.kind === 'dialogue' && (!l.audioTrackId || l.voiceStale)).map((l) => l.id);
      if (targets.length === 0) return;
      setVoicing(true);
      setOutcome('');
      setProblem('');
      setResults((r) => Object.fromEntries(Object.entries(r).filter(([id]) => !targets.includes(id))));
      log.info('voice.started', { sceneId: scene.id, lines: targets.length, redo });
      try {
        const res = await trpc.scenes.voice.mutate({ sceneId: scene.id, lineIds: targets, redo: true });
        log.info('voice.finished', { sceneId: scene.id, voiced: res.voiced.length, failed: res.failed.length, skipped: res.skipped.length });
        const next: Record<string, LineResult> = {};
        for (const f of res.failed) next[f.lineId] = { state: 'failed', message: f.message };
        for (const s of res.skipped) next[s.lineId] = { state: 'skipped', message: s.reason };
        setResults((r) => ({ ...r, ...next }));
        const bits = [`Voiced ${count(res.voiced.length, 'line')}`];
        if (res.failed.length) bits.push(`${res.failed.length} could not be voiced`);
        if (res.skipped.length) bits.push(`${res.skipped.length} skipped`);
        setOutcome(`${bits.join(', ')}.`);
      } catch (err) {
        log.error('voice.failed', err, { sceneId: scene.id, lines: targets.length });
        setProblem(errorText(err, 'The lines could not be voiced. Try again.'));
      } finally {
        setVoicing(false);
        await reload();
      }
    },
    [scene, voicing, reload]
  );

  if (!scene) {
    return (
      <section className="workspace scenes" aria-label="Scene">
        <div className="workspace-inner">
          <a className="scene-back" href={pageHref('scenes')}>
            <ArrowLeft size={15} /> All scenes
          </a>
          {error ? (
            <p className="notice scenes-notice" role="status">
              {error}
            </p>
          ) : (
            loading && <Busy>Loading the scene</Busy>
          )}
        </div>
      </section>
    );
  }

  const dialogue = scene.lines.filter((l) => l.kind === 'dialogue');
  const pending = dialogue.filter((l) => !l.audioTrackId || l.voiceStale);

  return (
    <section className="workspace scenes scene-page" aria-label={`Scene: ${scene.title}`}>
      <div className="workspace-inner">
        <SceneHead scene={scene} place={place} reload={reload} onProblem={setProblem} />

        {error && (
          <p className="notice scenes-notice" role="status">
            {error}
          </p>
        )}
        {problem && (
          <p className="notice notice-error scenes-notice" role="alert">
            {problem}
          </p>
        )}

        <section className="scene-panel scene-progress" aria-label="Progress of this scene">
          <StageStrip status={scene.status} variant="full" sceneId={scene.id} />
        </section>

        <div className="scene-body">
          <div className="scene-aside">
            <ShotsPanel scene={scene} reload={reload} onProblem={setProblem} />
            <VoicePanel
              scene={scene}
              byId={byId}
              voices={voices}
              serviceConnected={Boolean(service?.connected)}
              builtInOn={service?.offlineVoices !== false}
              serviceKnown={service !== null}
              pending={pending.length}
              dialogue={dialogue.length}
              voicing={voicing}
              outcome={outcome}
              onVoice={(redo) => void voice(redo ? dialogue.map((l) => l.id) : undefined, redo)}
            />
          </div>
          <section className="scene-script" aria-label="Script">
            <h2 className="scene-section-title">Script</h2>
            <ScriptEditor
              scene={scene}
              cast={cast}
              byId={byId}
              voices={voices}
              tracks={tracks}
              results={results}
              voicing={voicing}
              onChanged={reload}
              onProblem={setProblem}
              onVoiceOne={(id) => void voice([id], true)}
              onClearResult={clearResult}
            />
          </section>
        </div>
      </div>
    </section>
  );
};

/** The audio files of the voiced lines, by track id, so a line can be played where it is read. */
function useSceneTracks(scene: SceneDetail | null) {
  const [tracks, setTracks] = useState<Map<string, AudioTrackRecord>>(new Map());
  const key = scene ? `${scene.shots.map((s) => s.id).join(',')}|${scene.lines.map((l) => l.audioTrackId ?? '').join(',')}` : '';
  useEffect(() => {
    if (!scene || !scene.lines.some((l) => l.audioTrackId)) {
      setTracks(new Map());
      return;
    }
    let alive = true;
    Promise.all(scene.shots.map((s) => trpc.listAudioTracks.query({ shotId: s.id })))
      .then((lists) => alive && setTracks(new Map(lists.flat().map((t) => [t.id, t]))))
      .catch((err) => log.warn('tracks.failed', { sceneId: scene.id }, err));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return tracks;
}

// ---------------------------------------------------------------- title, place, summary

const SceneHead: React.FC<{ scene: SceneDetail; place: string; reload: () => Promise<unknown>; onProblem: (t: string) => void }> = ({ scene, place, reload, onProblem }) => {
  const [saved, setSaved] = useState('');

  const save = (field: 'title' | 'location' | 'summary') => async (value: string) => {
    setSaved('Saving');
    try {
      await trpc.scenes.update.mutate({ sceneId: scene.id, [field]: value });
      log.info('scene.updated', { sceneId: scene.id, field });
      onProblem('');
      setSaved('Saved');
      await reload();
    } catch (err) {
      log.error('scene.update.failed', err, { sceneId: scene.id, field });
      onProblem(errorText(err, 'The change could not be saved. Try again.'));
      setSaved('');
      await reload();
    }
  };

  useEffect(() => {
    if (saved !== 'Saved') return;
    const t = window.setTimeout(() => setSaved(''), 1800);
    return () => window.clearTimeout(t);
  }, [saved]);

  const title = useDraft(scene.title, save('title'), { delay: 900 });
  const location = useDraft(scene.location, save('location'), { delay: 900, allowEmpty: true });
  const summary = useDraft(scene.summary, save('summary'), { delay: 900, allowEmpty: true });

  return (
    <header className="scene-head">
      <div className="scene-head-top">
        <a className="scene-back" href={pageHref('scenes')}>
          <ArrowLeft size={15} /> All scenes
        </a>
        <span className="scene-saved" role="status">
          {saved}
        </span>
      </div>
      {place && <p className="scene-place">{place}</p>}
      <input className="scene-title-input" type="text" aria-label="Title of the scene" maxLength={200} {...title.bind} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <input className="scene-where-input" type="text" aria-label="Where it happens" placeholder="Where it happens" maxLength={200} {...location.bind} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      <textarea className="scene-summary-input" aria-label="What happens" placeholder="What happens, in a sentence or two" rows={2} maxLength={4000} {...summary.bind} />
    </header>
  );
};

// ---------------------------------------------------------------- voicing

/** What will speak for a character, in the person's words. */
function voiceFor(id: string, voices: CharacterVoiceRecord[], builtInOn: boolean, serviceKnown: boolean, connected: boolean) {
  const v = voices.find((x) => x.characterId === id);
  if (!v) {
    return builtInOn
      ? { text: 'No voice yet, so a voice built into this computer will speak', warn: false }
      : { text: 'No voice yet, and the built-in voices are switched off', warn: true };
  }
  if (v.provider === 'elevenlabs' && serviceKnown && !connected) return { text: `${v.voiceName}, an ElevenLabs voice, but ElevenLabs is not connected`, warn: true };
  return { text: `${v.voiceName}, ${voiceSourceName(v.provider).toLowerCase()}`, warn: false };
}

const VoicePanel: React.FC<{
  scene: SceneDetail;
  byId: Map<string, CastMember>;
  voices: CharacterVoiceRecord[];
  serviceConnected: boolean;
  serviceKnown: boolean;
  builtInOn: boolean;
  pending: number;
  dialogue: number;
  voicing: boolean;
  outcome: string;
  onVoice: (redo: boolean) => void;
}> = ({ scene, byId, voices, serviceConnected, serviceKnown, builtInOn, pending, dialogue, voicing, outcome, onVoice }) => {
  const [again, setAgain] = useState(false);
  const speakers = useMemo(() => {
    const rows = new Map<string, number>();
    for (const l of scene.lines) if (l.kind === 'dialogue' && l.characterId && (!l.audioTrackId || l.voiceStale)) rows.set(l.characterId, (rows.get(l.characterId) ?? 0) + 1);
    return [...rows.entries()];
  }, [scene.lines]);
  const done = dialogue - pending;
  const needsElevenLabs = speakers.some(([id]) => voices.find((v) => v.characterId === id)?.provider === 'elevenlabs');

  return (
    <section className="scene-panel scene-voice" aria-label="Voice the lines">
      <header className="scene-panel-head">
        <h2>
          <Mic size={16} aria-hidden="true" /> Voice
        </h2>
        <span>{dialogue === 0 ? 'No dialogue' : `${done} of ${dialogue} voiced`}</span>
      </header>

      {dialogue === 0 ? (
        <p className="voice-hint">Add dialogue to the script, then voice it here. The real lengths of the takes set the timing of the shot.</p>
      ) : (
        <>
          {speakers.length > 0 && (
            <ul className="voice-speakers" aria-label="Who will speak the lines">
              {speakers.map(([id, n]) => {
                const info = voiceFor(id, voices, builtInOn, serviceKnown, serviceConnected);
                return (
                  <li key={id} data-warn={info.warn || undefined}>
                    <SpeakerFace id={id} member={byId.get(id)} size={30} />
                    <span>
                      <b>{byId.get(id)?.name ?? 'Someone not in the cast'}</b>
                      <small>{info.text}</small>
                    </span>
                    <em>{count(n, 'line')}</em>
                  </li>
                );
              })}
            </ul>
          )}
          {needsElevenLabs && serviceKnown && !serviceConnected && (
            <p className="notice">
              ElevenLabs is not connected. <SettingsLink />.
            </p>
          )}
          {voicing && (
            <div className="voicing" role="status">
              <Busy>Voicing the lines. Each one appears in the script as it is ready.</Busy>
              <div className="voicing-bar" aria-hidden="true">
                <i style={{ width: `${dialogue ? (done / dialogue) * 100 : 0}%` }} />
              </div>
            </div>
          )}
          <div className="voice-actions">
            <button type="button" className="btn primary" disabled={voicing || pending === 0} onClick={() => onVoice(false)}>
              <Mic size={14} /> {pending === 0 ? 'Every line is voiced' : `Voice the ${pending === 1 ? 'line' : `${pending} lines`}`}
            </button>
            {pending === 0 && !voicing && !again && (
              <button type="button" className="btn btn-quiet" onClick={() => setAgain(true)}>
                Voice them again
              </button>
            )}
          </div>
          {again && !voicing && (
            <div className="line-confirm" role="group" aria-label="Voice every line again">
              <p>Every take is made again and replaces the one before. If a voice comes from ElevenLabs, that uses its credits again.</p>
              <div className="voice-actions">
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => {
                    setAgain(false);
                    onVoice(true);
                  }}
                >
                  Voice them again
                </button>
                <button type="button" className="btn btn-quiet" onClick={() => setAgain(false)}>
                  Keep the takes
                </button>
              </div>
            </div>
          )}
          {outcome && !voicing && (
            <p className="voice-said" role="status">
              {outcome}
            </p>
          )}
        </>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- shots

interface Blocking {
  keyPoses: number;
  cuts: number;
}

/** How far each shot is blocked, read from the shots themselves and refreshed when one changes. */
function useBlocking(ids: string[]): Record<string, Blocking> {
  const [map, setMap] = useState<Record<string, Blocking>>({});
  const key = ids.join('|');
  useEffect(() => {
    let alive = true;
    const seen: Record<string, number | null> = {};
    const tick = async () => {
      for (const shotId of key ? key.split('|') : []) {
        try {
          const { updatedAt } = await trpc.shotVersion.query({ shotId });
          if (!alive || (shotId in seen && updatedAt === seen[shotId])) continue;
          seen[shotId] = updatedAt;
          const loaded = await trpc.loadShot.query({ shotId });
          if (!alive) return;
          const blocking = { keyPoses: loaded.shot.actors.reduce((n, a) => n + a.keyframes.length, 0), cuts: loaded.shot.cameraCuts.length };
          setMap((m) => ({ ...m, [shotId]: blocking }));
        } catch {
          /* the shot is not there to read; its card just says nothing about blocking */
        }
      }
    };
    void tick();
    const timer = window.setInterval(() => !document.hidden && void tick(), 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [key]);
  return map;
}

const ShotsPanel: React.FC<{ scene: SceneDetail; reload: () => Promise<unknown>; onProblem: (t: string) => void }> = ({ scene, reload, onProblem }) => {
  const shots = useMemo(() => [...scene.shots].sort((a, b) => a.position - b.position), [scene.shots]);
  const blocking = useBlocking(useMemo(() => shots.map((s) => s.id), [shots]));
  const [fitted, setFitted] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  const open = (shot: SceneShot, where: 'stage' | 'sound') => {
    log.info('shot.opened', { shotId: shot.id, sceneId: scene.id, where });
    // The page is named first so the rebuilt studio opens on it
    navigate(where);
    enterShot(shot.id);
  };

  const fit = async (shot: SceneShot) => {
    setBusy(shot.id);
    onProblem('');
    try {
      const res = await trpc.scenes.fitShot.mutate({ shotId: shot.id });
      log.info('shot.fitted', { shotId: shot.id, sceneId: scene.id, from: res.previous, to: res.duration });
      setFitted((f) => ({ ...f, [shot.id]: Math.abs(res.duration - res.previous) < 0.05 ? 'Already fits the dialogue.' : `Now ${seconds(res.duration)}, was ${seconds(res.previous)}.` }));
      await reload();
    } catch (err) {
      log.error('shot.fit.failed', err, { shotId: shot.id, sceneId: scene.id });
      onProblem(errorText(err, 'The shot could not be fitted to the dialogue. Try again.'));
    } finally {
      setBusy('');
    }
  };

  const addShot = async () => {
    setBusy('add');
    onProblem('');
    try {
      const made = await trpc.scenes.addShot.mutate({ sceneId: scene.id });
      log.info('shot.added', { sceneId: scene.id, shotId: made.id });
      await reload();
    } catch (err) {
      log.error('shot.add.failed', err, { sceneId: scene.id });
      onProblem(errorText(err, 'The shot could not be added. Try again.'));
    } finally {
      setBusy('');
    }
  };

  /** A voiced line plays in its own shot, or in the first one when it has none. */
  const hasVoice = (shot: SceneShot, i: number) => scene.lines.some((l) => l.audioTrackId && (l.shotId === shot.id || (!l.shotId && i === 0)));

  return (
    <section className="scene-panel scene-shots" aria-label="Shots of this scene">
      <header className="scene-panel-head">
        <h2>
          <Clapperboard size={16} aria-hidden="true" /> Shots
        </h2>
        <span>{shots.length === 0 ? 'None yet' : count(shots.length, 'shot')}</span>
      </header>
      {shots.length === 0 && <p className="voice-hint">This scene has no shots yet. Add one to start blocking it on the stage.</p>}
      <ol className="shot-cards">
        {shots.map((shot, i) => {
          const b = blocking[shot.id];
          return (
            <li key={shot.id} className="shot-card">
              <div className="shot-card-head">
                <b>Shot {i + 1}</b>
                <span>{seconds(shot.duration)}</span>
              </div>
              <p className="shot-card-state" data-blocked={b ? String(b.keyPoses > 0) : undefined}>
                {b === undefined ? 'Reading the shot' : b.keyPoses === 0 ? 'Not blocked yet' : `Blocked: ${count(b.keyPoses, 'key pose')}, ${count(b.cuts, 'camera cut')}`}
              </p>
              <div className="shot-card-actions">
                <button type="button" className="btn" onClick={() => open(shot, 'stage')}>
                  <Clapperboard size={14} /> Open in Screening
                </button>
                <button type="button" className="btn btn-quiet" onClick={() => open(shot, 'sound')}>
                  <Volume2 size={14} /> Open in Sound
                </button>
                {hasVoice(shot, i) && (
                  <button type="button" className="btn btn-quiet" disabled={busy === shot.id} onClick={() => void fit(shot)} data-tip="Set the length of the shot to end just after its last spoken line">
                    <Wand2 size={14} /> Fit to the dialogue
                  </button>
                )}
              </div>
              {fitted[shot.id] && (
                <p className="shot-card-fitted" role="status">
                  {fitted[shot.id]}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      <button type="button" className="btn btn-quiet shot-add" disabled={busy === 'add'} onClick={() => void addShot()}>
        <Plus size={14} /> Add shot
      </button>
    </section>
  );
};
