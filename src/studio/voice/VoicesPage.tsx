import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Search, Trash2, X } from 'lucide-react';
import { trpc } from '../../core/sqliteClient';
import { mediaUrl } from '../../core/demoBase';
import { CharacterList } from '../CharacterList';
import { useFromSeries } from '../seriesContext';
import { Segmented } from '../stage/Popover';
import { useSceneScripts } from '../sceneLive';
import { href as pageHref } from '../router';
import { countLines, LinesWaiting } from './LinesWaiting';
import {
  audioUrlFromBase64,
  Busy,
  CastMember,
  CastPortrait,
  CharacterVoiceRecord,
  customVoiceKind,
  describeVoice,
  ErrorNote,
  errorText,
  FileButton,
  loadCast,
  PlayButton,
  PlayMeter,
  possessive,
  readAsDataUrl,
  sampleLineFor,
  ServiceStatus,
  SettingsLink,
  Slider,
  soundPlayer,
  useStopSoundOnLeave,
  useVoiceService,
  VoiceCatalog,
  VoiceCatalogEntry,
  VoiceServiceStatus,
  voiceSourceName,
} from './shared';
import { createClientLogger } from '../../core/clientLog';

const log = createClientLogger('voices');

type Way = 'pick' | 'drama3-custom' | 'design' | 'clone';

const WAYS: Array<{ value: Way; label: string }> = [
  { value: 'pick', label: 'Pick a voice' },
  { value: 'drama3-custom', label: 'Custom voice (Local GPU)' },
  { value: 'design', label: 'Design a voice' },
  { value: 'clone', label: 'Clone a voice' },
];

const MAX_SAMPLE_BYTES = 10 * 1024 * 1024;

const voiceKey = (v: { provider: string; voiceId: string }) => `${v.provider}:${v.voiceId}`;

/** Casting: who in the cast has a voice, which one, and how it sounds on a line. */
export const VoicesPage: React.FC = () => {
  const fromSeries = useFromSeries();
  const { status, refresh: refreshStatus } = useVoiceService();
  const [cast, setCast] = useState<CastMember[] | null>(null);
  const [assigned, setAssigned] = useState<CharacterVoiceRecord[]>([]);
  const [catalog, setCatalog] = useState<VoiceCatalog | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const lines = useRef(new Map<string, string>());
  useStopSoundOnLeave();
  const script = useSceneScripts();
  /** How many script lines each cast member has, and how many of those still need voicing. */
  const lineCounts = useMemo(() => countLines(script.details), [script.details]);

  const refreshAssigned = useCallback(async () => {
    setAssigned(await trpc.listCharacterVoices.query());
  }, []);

  const refreshCatalog = useCallback(async () => {
    try {
      setCatalog(await trpc.listVoiceCatalog.query());
    } catch (err) {
      log.error('catalog.load.failed', err);
      setCatalog({ source: 'offline-only', connected: false, voices: [], truncated: false, problem: 'The voices could not be listed. Check that the studio server is running, then reload the page.' });
    }
    void refreshStatus();
  }, [refreshStatus]);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const [members] = await Promise.all([loadCast(), refreshAssigned()]);
      setCast(members);
      setSelectedId((id) => (id && members.some((m) => m.id === id) ? id : members[0]?.id ?? null));
    } catch (err) {
      log.error('cast.load.failed', err);
      setLoadError('The cast could not be loaded. Check that the studio server is running, then try again.');
    }
  }, [refreshAssigned]);

  useEffect(() => {
    void load();
    void refreshCatalog();
  }, [load, refreshCatalog]);

  const voiceOf = (id: string) => assigned.find((a) => a.characterId === id);
  const member = cast?.find((m) => m.id === selectedId) ?? null;
  const voiced = cast?.filter((m) => voiceOf(m.id)).length ?? 0;

  return (
    <section className="workspace voices" aria-label="Voices">
      <div className="workspace-inner">
        <header className="workspace-heading">
          <h1>Voices</h1>
          <ServiceStatus status={status} />
        </header>

        {loadError && (
          <div className="voice-error" role="alert">
            {loadError}
            <button type="button" className="btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}

        {cast && cast.length === 0 && (
          <p className="voice-empty">
            There is no one to cast yet. Add a character on the <a href={pageHref('cast')}>Cast</a> page, then come back to give them a voice.
          </p>
        )}

        {cast && cast.length > 0 && voiced === 0 && member && (
          <div className="voice-start">
            <h2>No one has a voice yet</h2>
            <p>
              Start with {member.name}: pick a voice from the list, design a new one from a description, or clone one from recordings. Then choose the next person
              in the cast.
            </p>
          </div>
        )}

        {cast && cast.length > 0 && (
          <div className="voice-layout">
            <CharacterList
              heading="Cast"
              count={`${voiced} of ${cast.length} have a voice`}
              items={cast.map((m) => {
                const v = voiceOf(m.id);
                // The second line is the voice once there is one, else the role, as on the Cast page
                // Someone shared in from another series says where they come from
                return { id: m.id, name: m.name, subtitle: v?.voiceName ?? fromSeries(m.seriesId) ?? (m.role || undefined), marked: Boolean(v), look: m.look, ringColor: m.inShot ? m.color : undefined };
              })}
              selectedId={selectedId ?? ''}
              onSelect={setSelectedId}
              renderMeta={(item) => {
                const n = lineCounts.get(item.id);
                if (n && n.waiting > 0)
                  return (
                    <span className="voice-lines-meta" aria-label={`${plural(n.lines, 'script line')}, ${n.waiting} still ${n.waiting === 1 ? 'needs' : 'need'} voicing`}>
                      {n.waiting} to voice
                    </span>
                  );
                if (n) return <span className="voice-lines-meta" aria-label={`${plural(n.lines, 'script line')}, all voiced`}>{plural(n.lines, 'line')}</span>;
                return item.marked ? <Check size={15} role="img" aria-label="Has a voice" /> : null;
              }}
              ring={(item) => item.ringColor}
            />

            {member && (
              <MemberPanel
                key={member.id}
                member={member}
                voice={voiceOf(member.id) ?? null}
                catalog={catalog}
                status={status}
                firstStep={voiced === 0}
                script={lineCounts.get(member.id) ?? null}
                line={lines.current.get(member.id) ?? sampleLineFor(member)}
                onLine={(text) => lines.current.set(member.id, text)}
                onAssignedChange={refreshAssigned}
                onCatalogChange={refreshCatalog}
              />
            )}
          </div>
        )}

        {cast && cast.length > 0 && (
          <LinesWaiting
            board={script.board}
            details={script.details}
            error={script.error}
            cast={cast}
            assigned={assigned}
            status={status}
            onVoiced={() => void script.reload()}
            onChoose={(id) => {
              setSelectedId(id);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}
      </div>
    </section>
  );
};

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

// ---------------------------------------------------------------- one cast member

interface MemberPanelProps {
  member: CastMember;
  voice: CharacterVoiceRecord | null;
  catalog: VoiceCatalog | null;
  status: VoiceServiceStatus | null;
  /** No one in the cast has a voice yet, and the page above says so. */
  firstStep: boolean;
  /** Their lines in the script, when they have any. */
  script: { lines: number; waiting: number } | null;
  line: string;
  onLine: (text: string) => void;
  onAssignedChange: () => Promise<void>;
  onCatalogChange: () => Promise<void>;
}

const MemberPanel: React.FC<MemberPanelProps> = ({ member, voice, catalog, status, firstStep, script, line, onLine, onAssignedChange, onCatalogChange }) => {
  const [changing, setChanging] = useState(false);
  const [way, setWay] = useState<Way>('pick');
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const [testText, setTestText] = useState(line);
  const connected = Boolean(status?.connected);
  const choosing = !voice || changing;

  useEffect(() => {
    if (!said) return;
    const t = window.setTimeout(() => setSaid(''), 6000);
    return () => window.clearTimeout(t);
  }, [said]);
  const entry = voice ? catalog?.voices.find((v) => voiceKey(v) === voiceKey(voice)) ?? null : null;

  const assign = async (v: Pick<VoiceCatalogEntry, 'provider' | 'voiceId' | 'name'>) => {
    await trpc.assignCharacterVoice.mutate({ characterId: member.id, provider: v.provider, voiceId: v.voiceId, voiceName: v.name });
    log.info('voice.assigned', { characterId: member.id, provider: v.provider, voiceId: v.voiceId });
    await onAssignedChange();
    setChanging(false);
    setError('');
    setSaid(`${v.name} is now ${possessive(member.name)} voice.`);
  };

  /** A voice was just made in the ElevenLabs account and given to this cast member by the server. */
  const adopted = async (name: string, how: string) => {
    await Promise.all([onAssignedChange(), onCatalogChange()]);
    setChanging(false);
    setError('');
    setSaid(`${name} was ${how} and is now ${possessive(member.name)} voice.`);
  };

  const remove = async () => {
    setError('');
    try {
      await trpc.removeCharacterVoice.mutate({ characterId: member.id });
      log.info('voice.removed', { characterId: member.id });
      await onAssignedChange();
      setSaid('');
      setWay('pick');
    } catch (err) {
      log.error('voice.remove.failed', err, { characterId: member.id });
      setError(errorText(err, 'The voice could not be removed. Try again.'));
    }
  };

  return (
    <div className="voice-panel">
      <header className="voice-panel-heading voice-member-heading">
        <CastPortrait member={member} size={68} />
        <div>
          <h2>{possessive(member.name)} voice</h2>
          {member.role && <p>{member.role}</p>}
          {script && (
            <p className="voice-script-note">
              {plural(script.lines, 'line')} in the script
              {script.waiting > 0 ? `, ${script.waiting} still ${script.waiting === 1 ? 'needs' : 'need'} voicing` : ', all voiced'}
            </p>
          )}
        </div>
      </header>

      {said && (
        <p className="voice-said" role="status">
          {said}
        </p>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}

      {voice && (
        <>
          <section className="voice-section voice-current" aria-label="Current voice">
            {entry?.previewUrl && <PlayButton id={`current:${voiceKey(voice)}`} source={entry.previewUrl} what={`a sample of ${voice.voiceName}`} />}
            <div className="voice-current-text">
              <b>{voice.voiceName}</b>
              <span>{(entry && describeVoice(entry)) || voiceSourceName(voice.provider)}</span>
              {entry?.description && voice.provider === 'elevenlabs' && <small>{entry.description}</small>}
            </div>
            <div className="voice-current-actions">
              {!changing && (
                <button type="button" className="btn" onClick={() => setChanging(true)}>
                  Change voice
                </button>
              )}
              <button type="button" className="btn btn-quiet" onClick={() => void remove()}>
                Remove voice
              </button>
            </div>
          </section>

          {!changing && (
            <TestLine
              member={member}
              voice={voice}
              connected={connected}
              missing={voice.provider === 'elevenlabs' && connected && Boolean(catalog) && !catalog?.problem && !catalog?.truncated && !entry}
              text={testText}
              onText={(next) => {
                setTestText(next);
                onLine(next);
              }}
              onSettingsSaved={onAssignedChange}
            />
          )}
        </>
      )}

      {choosing && (
        <section className="voice-section voice-choose" aria-label={`Choose a voice for ${member.name}`}>
          <div className="voice-choose-heading">
            <h3>{voice ? 'Choose a different voice' : firstStep ? `Choose ${possessive(member.name)} voice` : `${member.name} has no voice yet`}</h3>
            {voice && (
              <button type="button" className="btn btn-quiet" onClick={() => setChanging(false)}>
                Keep {voice.voiceName}
              </button>
            )}
          </div>
          <Segmented label="How to choose a voice" value={way} options={WAYS} onChange={setWay} />

          {way === 'pick' && (
            <VoiceBrowser
              member={member}
              catalog={catalog}
              currentKey={voice ? voiceKey(voice) : null}
              sampleLine={testText}
              onAssign={assign}
              onCatalogChange={onCatalogChange}
              onAssignedChange={onAssignedChange}
            />
          )}
          {way === 'drama3-custom' && (
            <Drama3CustomVoice
              member={member}
              voice={voice}
              ready={Boolean(status?.localDrama3Available)}
              onLocked={(name) => adopted(name, 'locked as local Fish Drama 3 voice anchor')}
              onUnlocked={async () => {
                await onAssignedChange();
              }}
            />
          )}
          {way === 'design' && <DesignVoice member={member} connected={connected} onSaved={(name) => adopted(name, 'saved to your ElevenLabs account')} />}
          {way === 'clone' && <CloneVoice member={member} connected={connected} onSaved={(name) => adopted(name, 'cloned')} />}
        </section>
      )}
    </div>
  );
};

// ---------------------------------------------------------------- test line

const TestLine: React.FC<{
  member: CastMember;
  voice: CharacterVoiceRecord;
  connected: boolean;
  /** The saved voice is no longer in the ElevenLabs account. */
  missing: boolean;
  text: string;
  onText: (text: string) => void;
  onSettingsSaved: () => Promise<void>;
}> = ({ member, voice, connected, missing, text, onText, onSettingsSaved }) => {
  const [stability, setStability] = useState(voice.stability);
  const [similarity, setSimilarity] = useState(voice.similarityBoost);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [take, setTake] = useState<{ url: string; text: string } | null>(null);
  const takeUrl = useRef<string | null>(null);
  const saveTimer = useRef(0);
  const playId = `take:${member.id}`;
  const usesElevenLabs = voice.provider === 'elevenlabs';
  const blocked = usesElevenLabs && !connected;
  /** The take on hand is this exact line, so playing it is the main thing to do. */
  const fresh = take !== null && take.text === text.trim();

  // A different voice starts from its own settings and has not spoken yet
  useEffect(() => {
    setStability(voice.stability);
    setSimilarity(voice.similarityBoost);
    setTake(null);
    setError('');
  }, [voice.provider, voice.voiceId]);

  useEffect(
    () => () => {
      window.clearTimeout(saveTimer.current);
      if (takeUrl.current) URL.revokeObjectURL(takeUrl.current);
    },
    []
  );

  const saveSettings = (next: { stability: number; similarityBoost: number }) => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void trpc.assignCharacterVoice
        .mutate({
          characterId: voice.characterId,
          provider: voice.provider,
          voiceId: voice.voiceId,
          voiceName: voice.voiceName,
          modelId: voice.modelId,
          style: voice.style,
          speed: voice.speed,
          localBaseUrl: voice.localBaseUrl,
          ...next,
        })
        .then(onSettingsSaved)
        .catch((err) => {
          log.error('voice.settings.failed', err, { characterId: voice.characterId, provider: voice.provider });
          setError(`${possessive(member.name)} voice settings could not be saved. Check that the studio server is running.`);
        });
    }, 400);
  };

  const generate = async () => {
    const spoken = text.trim();
    if (!spoken || busy) return;
    setBusy(true);
    setError('');
    soundPlayer.stop();
    try {
      const audio = await trpc.testVoiceLine.mutate({
        provider: voice.provider,
        voiceId: voice.voiceId,
        text: spoken,
        modelId: voice.modelId,
        stability,
        similarityBoost: similarity,
        style: voice.style,
        speed: voice.speed,
        localBaseUrl: voice.localBaseUrl,
        referenceAudioPath: voice.referenceAudioPath ?? null,
        referenceText: voice.referenceText ?? null,
      });
      if (takeUrl.current) URL.revokeObjectURL(takeUrl.current);
      const url = audioUrlFromBase64(audio.audioBase64, audio.mediaType);
      takeUrl.current = url;
      setTake({ url, text: spoken });
      log.info('voice.previewed', { provider: voice.provider, characterId: member.id });
      void soundPlayer.play(playId, url);
    } catch (err) {
      log.error('voice.preview.failed', err, { provider: voice.provider, characterId: member.id });
      setError(errorText(err, 'The line could not be generated. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="voice-section voice-test" aria-label="Test line">
      <label className="field">
        <span>Test line</span>
        <textarea
          rows={2}
          maxLength={600}
          value={text}
          placeholder={`Something ${member.name} would say`}
          onChange={(e) => onText(e.target.value)}
        />
      </label>

      {usesElevenLabs && (
        <div className="voice-settings">
          <Slider
            label="Steadiness"
            hint="Lower sounds more emotional and varied. Higher sounds calmer and more even."
            value={stability}
            onChange={(v) => {
              setStability(v);
              saveSettings({ stability: v, similarityBoost: similarity });
            }}
          />
          <Slider
            label="Likeness"
            hint="How closely each line keeps to the original voice."
            value={similarity}
            onChange={(v) => {
              setSimilarity(v);
              saveSettings({ stability, similarityBoost: v });
            }}
          />
        </div>
      )}

      {blocked && (
        <p className="notice">
          {voice.voiceName} is an ElevenLabs voice, and ElevenLabs is not connected. <SettingsLink /> to hear this line.
        </p>
      )}
      {missing && !blocked && (
        <p className="notice">{voice.voiceName} is no longer in the ElevenLabs account. Choose a different voice for {member.name}.</p>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="voice-test-actions">
        <button type="button" className={fresh ? 'btn' : 'btn primary'} disabled={busy || blocked || !text.trim()} onClick={() => void generate()}>
          {fresh ? 'Generate again' : 'Generate line'}
        </button>
        {busy && <Busy>Generating the line</Busy>}
        {take && !busy && (
          <div className="voice-take">
            <PlayButton id={playId} source={take.url} what="the test line" />
            <PlayMeter id={playId} />
          </div>
        )}
      </div>
    </section>
  );
};

// ---------------------------------------------------------------- pick a voice

const VoiceBrowser: React.FC<{
  member: CastMember;
  catalog: VoiceCatalog | null;
  currentKey: string | null;
  sampleLine: string;
  onAssign: (voice: VoiceCatalogEntry) => Promise<void>;
  onCatalogChange: () => Promise<void>;
  onAssignedChange: () => Promise<void>;
}> = ({ member, catalog, currentKey, sampleLine, onAssign, onCatalogChange, onAssignedChange }) => {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const offlineSamples = useRef(new Map<string, string>());

  useEffect(
    () => () => {
      for (const url of offlineSamples.current.values()) URL.revokeObjectURL(url);
    },
    []
  );

  const groups = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (v: VoiceCatalogEntry) => {
      const haystack = [v.name, v.description, customVoiceKind(v) ?? '', ...Object.values(v.labels)].join(' ').toLowerCase();
      return words.every((w) => haystack.includes(w));
    };
    const all = catalog?.voices ?? [];
    const byName = (a: VoiceCatalogEntry, b: VoiceCatalogEntry) => a.name.localeCompare(b.name);
    return {
      total: all.filter((v) => v.provider !== 'local-openai-tts').length,
      account: all.filter((v) => v.provider === 'elevenlabs'),
      elevenLabs: all.filter((v) => v.provider === 'elevenlabs' && matches(v)).sort(byName),
      offline: all.filter((v) => v.provider === 'local-sapi' && matches(v)).sort(byName),
    };
  }, [catalog, search]);

  if (!catalog) return <Busy>Loading voices</Busy>;

  const chosen = catalog.voices.find((v) => voiceKey(v) === picked) ?? null;

  /** The built-in voices have no ready-made sample, so the preview speaks the test line. */
  const offlineSample = (v: VoiceCatalogEntry) => async () => {
    const cached = offlineSamples.current.get(v.voiceId);
    if (cached) return cached;
    let audio: Awaited<ReturnType<typeof trpc.testVoiceLine.mutate>>;
    try {
      audio = await trpc.testVoiceLine.mutate({ provider: v.provider, voiceId: v.voiceId, text: sampleLine.trim() || `This is ${v.name}.` });
    } catch (err) {
      log.error('voice.sample.failed', err, { provider: v.provider, voiceId: v.voiceId });
      throw err;
    }
    const url = audioUrlFromBase64(audio.audioBase64, audio.mediaType);
    offlineSamples.current.set(v.voiceId, url);
    return url;
  };

  const assign = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    setError('');
    try {
      await onAssign(chosen);
    } catch (err) {
      log.error('voice.assign.failed', err, { characterId: member.id, provider: chosen.provider, voiceId: chosen.voiceId });
      setError(errorText(err, 'The voice could not be assigned. Try again.'));
      setBusy(false);
    }
  };

  const deleteVoice = async (v: VoiceCatalogEntry) => {
    if (!window.confirm(`Delete “${v.name}” from your ElevenLabs account? Anyone in the cast using it will be left without a voice. This cannot be undone.`)) return;
    setError('');
    try {
      await trpc.deleteAccountVoice.mutate({ voiceId: v.voiceId });
      log.info('voice.account.deleted', { provider: v.provider, voiceId: v.voiceId });
      if (picked === voiceKey(v)) setPicked(null);
      await Promise.all([onCatalogChange(), onAssignedChange()]);
    } catch (err) {
      log.error('voice.account.delete.failed', err, { provider: v.provider, voiceId: v.voiceId });
      setError(errorText(err, 'The voice could not be deleted. Try again.'));
    }
  };

  const row = (v: VoiceCatalogEntry) => {
    const key = voiceKey(v);
    const kind = customVoiceKind(v);
    const preview = v.previewUrl ?? (v.provider === 'local-sapi' ? offlineSample(v) : null);
    return (
      <li key={key} role="none" className="voice-row" data-picked={key === picked}>
        {preview ? <PlayButton id={`preview:${key}`} source={preview} what={`a sample of ${v.name}`} /> : <span className="voice-play-gap" />}
        <button type="button" role="radio" aria-checked={key === picked} className="voice-row-pick" onClick={() => setPicked(key)}>
          <b>
            {v.name}
            {kind && <em>{kind}</em>}
            {key === currentKey && <em>Current voice</em>}
          </b>
          <span>{describeVoice(v) || v.description || v.category}</span>
        </button>
        {kind && (
          <button type="button" className="icon-btn" aria-label={`Delete ${v.name} from ElevenLabs`} data-tip="Delete from ElevenLabs" data-tip-side="left" onClick={() => void deleteVoice(v)}>
            <Trash2 size={15} />
          </button>
        )}
      </li>
    );
  };

  const nothingFound = search.trim() && groups.elevenLabs.length === 0 && groups.offline.length === 0;

  return (
    <div className="voice-browser">
      {groups.total > 8 && (
        <label className="voice-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={search} aria-label="Search voices" placeholder="Search by name, accent, age or style" onChange={(e) => setSearch(e.target.value)} />
        </label>
      )}

      {!catalog.connected && (
        <p className="notice">
          ElevenLabs is not connected, so its voices are not listed. <SettingsLink />.
          {groups.offline.length > 0 || search.trim() ? ` Until then, ${member.name} can use a voice built into this computer.` : ''}
        </p>
      )}
      {catalog.problem && <ErrorNote>{catalog.problem}</ErrorNote>}
      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="voice-list" role="radiogroup" aria-label={`Voices for ${member.name}`}>
        {catalog.connected && !catalog.problem && (
          <>
            {(groups.elevenLabs.length > 0 || !search.trim()) && (
              <div className="voice-list-heading">
                <h4>ElevenLabs</h4>
                <span>{groups.elevenLabs.length}</span>
              </div>
            )}
            {groups.elevenLabs.length > 0 ? (
              <ul role="none">{groups.elevenLabs.map(row)}</ul>
            ) : (
              !search.trim() && <p className="voice-empty">This ElevenLabs account has no voices yet. Design one or clone one to get started.</p>
            )}
            {catalog.truncated && <p className="voice-hint">Showing the first {groups.account.length} voices in the account.</p>}
          </>
        )}
        {groups.offline.length > 0 && (
          <>
            <div className="voice-list-heading">
              <h4>Built into this computer</h4>
              <span>{groups.offline.length}</span>
            </div>
            <ul role="none">{groups.offline.map(row)}</ul>
          </>
        )}
        {nothingFound && <p className="voice-empty">No voice matches “{search.trim()}”. Try a different word.</p>}
      </div>

      <div className="voice-actions">
        <button type="button" className="btn primary" disabled={!chosen || busy} onClick={() => void assign()}>
          Assign voice
        </button>
        <span className="voice-hint">{chosen ? `${chosen.name} will become ${possessive(member.name)} voice.` : 'Select a voice to assign it.'}</span>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- design a voice

interface DesignPreview {
  generatedVoiceId: string;
  url: string;
  durationSec: number;
}

const DesignVoice: React.FC<{
  member: CastMember;
  connected: boolean;
  onSaved: (voiceName: string) => Promise<void>;
}> = ({ member, connected, onSaved }) => {
  const [description, setDescription] = useState('');
  const [name, setName] = useState(member.name);
  const [previews, setPreviews] = useState<DesignPreview[]>([]);
  const [sampleText, setSampleText] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<'designing' | 'saving' | null>(null);
  const [error, setError] = useState('');
  const urls = useRef<string[]>([]);
  const tooShort = description.trim().length < 20;

  const dropPreviews = () => {
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current = [];
  };
  useEffect(() => dropPreviews, []);

  const design = async () => {
    if (tooShort || busy) return;
    setBusy('designing');
    setError('');
    soundPlayer.stop();
    try {
      const res = await trpc.designVoicePreviews.mutate({ description: description.trim() });
      dropPreviews();
      const next = res.previews.map((p) => ({ generatedVoiceId: p.generatedVoiceId, url: audioUrlFromBase64(p.audioBase64, p.mediaType), durationSec: p.durationSec }));
      urls.current = next.map((p) => p.url);
      setPreviews(next);
      setSampleText(res.text);
      setPicked(null);
      log.info('voice.designed', { provider: 'elevenlabs', characterId: member.id, previews: next.length, descriptionChars: description.trim().length });
      if (next.length === 0) setError('ElevenLabs returned no previews for this description. Describe the voice differently and try again.');
    } catch (err) {
      log.error('voice.design.failed', err, { provider: 'elevenlabs', characterId: member.id });
      setError(errorText(err, 'The previews could not be generated. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!picked || !name.trim() || busy) return;
    setBusy('saving');
    setError('');
    try {
      const res = await trpc.saveDesignedVoice.mutate({
        name: name.trim(),
        description: description.trim(),
        generatedVoiceId: picked,
        characterId: member.id,
      });
      log.info('voice.saved', { provider: 'elevenlabs', characterId: member.id, generatedVoiceId: picked });
      await onSaved(res.voice.name);
    } catch (err) {
      log.error('voice.save.failed', err, { provider: 'elevenlabs', characterId: member.id });
      setError(errorText(err, 'The voice could not be saved. Try again.'));
      setBusy(null);
    }
  };

  return (
    <div className="voice-make">
      {!connected && (
        <p className="notice">
          Designing a voice needs ElevenLabs, which is not connected. <SettingsLink />.
        </p>
      )}

      <label className="field">
        <span>Describe the voice</span>
        <textarea
          rows={3}
          maxLength={1000}
          value={description}
          disabled={!connected || busy !== null}
          placeholder="A weathered swordsman in his fifties. Low, gravelly and unhurried, as if every word costs him something."
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>

      {previews.length === 0 && (
        <div className="voice-actions">
          <button type="button" className="btn primary" disabled={!connected || tooShort || busy !== null} onClick={() => void design()}>
            Generate previews
          </button>
          {busy === 'designing' ? <Busy>Designing voices. This takes a few seconds.</Busy> : <span className="voice-hint">Age, accent, pitch and manner all help. A sentence or two is enough.</span>}
        </div>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}

      {previews.length > 0 && (
        <>
          <div className="voice-list" role="radiogroup" aria-label="Voice previews">
            <div className="voice-list-heading">
              <h4>Previews</h4>
              <button type="button" className="btn btn-quiet" disabled={tooShort || busy !== null} onClick={() => void design()}>
                Generate new previews
              </button>
            </div>
            {busy === 'designing' && <Busy>Designing voices. This takes a few seconds.</Busy>}
            <ul role="none">
              {previews.map((p, i) => (
                <li key={p.generatedVoiceId} role="none" className="voice-row" data-picked={p.generatedVoiceId === picked}>
                  <PlayButton id={`design:${p.generatedVoiceId}`} source={p.url} what={`preview ${i + 1}`} />
                  <button type="button" role="radio" aria-checked={p.generatedVoiceId === picked} className="voice-row-pick" onClick={() => setPicked(p.generatedVoiceId)}>
                    <b>Preview {i + 1}</b>
                    <PlayMeter id={`design:${p.generatedVoiceId}`} lengthSec={p.durationSec} />
                  </button>
                </li>
              ))}
            </ul>
            {sampleText && <p className="voice-hint voice-sample-text">Each preview says: “{sampleText}”</p>}
          </div>

          <label className="field voice-name-field">
            <span>Voice name</span>
            <input type="text" maxLength={100} value={name} disabled={busy !== null} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="voice-actions">
            <button type="button" className="btn primary" disabled={!picked || !name.trim() || busy !== null} onClick={() => void save()}>
              Save this voice
            </button>
            {busy === 'saving' ? (
              <Busy>Saving the voice</Busy>
            ) : (
              <span className="voice-hint">
                {picked ? `Saves it to your ElevenLabs account and gives it to ${member.name}.` : 'Listen to the previews and select the one to keep.'}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
};

// ---------------------------------------------------------------- clone a voice

const CloneVoice: React.FC<{
  member: CastMember;
  connected: boolean;
  onSaved: (voiceName: string) => Promise<void>;
}> = ({ member, connected, onSaved }) => {
  const [name, setName] = useState(member.name);
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recordingsId = useId();
  const ready = connected && name.trim() !== '' && files.length > 0 && consent;

  const addFiles = (added: File[]) => {
    setError('');
    const usable: File[] = [];
    for (const f of added) {
      if (!f.type.startsWith('audio/')) setError(`“${f.name}” is not an audio file. Use MP3, WAV, M4A or OGG recordings.`);
      else if (f.size > MAX_SAMPLE_BYTES) setError(`“${f.name}” is larger than 10 MB. Trim it to the clearest minute or two and add it again.`);
      else usable.push(f);
    }
    setFiles((current) => [...current, ...usable.filter((f) => !current.some((c) => c.name === f.name && c.size === f.size))].slice(0, 10));
  };

  const clone = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const samples = await Promise.all(files.map(async (f) => ({ fileName: f.name, dataUrl: await readAsDataUrl(f) })));
      const res = await trpc.cloneVoice.mutate({ name: name.trim(), consent: true, samples, characterId: member.id });
      log.info('voice.cloned', { provider: 'elevenlabs', characterId: member.id, samples: files.length });
      await onSaved(res.voice.name);
    } catch (err) {
      log.error('voice.clone.failed', err, { provider: 'elevenlabs', characterId: member.id, samples: files.length });
      setError(errorText(err, 'The voice could not be cloned. Try again.'));
      setBusy(false);
    }
  };

  const waitingOn = !files.length ? 'Add at least one recording.' : !consent ? 'Confirm that you have the right to use this voice.' : !name.trim() ? 'Give the voice a name.' : '';

  return (
    <div className="voice-make">
      {!connected && (
        <p className="notice">
          Cloning a voice needs ElevenLabs, which is not connected. <SettingsLink />.
        </p>
      )}

      <label className="field voice-name-field">
        <span>Voice name</span>
        <input type="text" maxLength={100} value={name} disabled={!connected || busy} onChange={(e) => setName(e.target.value)} />
      </label>

      <div className="field" role="group" aria-labelledby={recordingsId}>
        <span id={recordingsId}>Recordings</span>
        {files.length > 0 && (
          <ul className="voice-files">
            {files.map((f) => (
              <li key={`${f.name}:${f.size}`}>
                <span>{f.name}</span>
                <small>{f.size >= 1024 * 1024 ? `${(f.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}</small>
                <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} disabled={busy} onClick={() => setFiles((current) => current.filter((c) => c !== f))}>
                  <X size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="voice-actions">
          <FileButton accept="audio/*" multiple disabled={!connected || busy || files.length >= 10} onFiles={addFiles}>
            {files.length ? 'Add more recordings' : 'Add recordings'}
          </FileButton>
          <span className="voice-hint">One person speaking clearly, with no music or background noise.</span>
        </div>
      </div>

      <label className="check voice-consent">
        <input type="checkbox" checked={consent} disabled={!connected || busy} onChange={(e) => setConsent(e.target.checked)} />
        <span>I have the right to use this voice, including the consent of the person it belongs to.</span>
      </label>

      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="voice-actions">
        <button type="button" className="btn primary" disabled={!ready || busy} onClick={() => void clone()}>
          Clone voice
        </button>
        {busy ? <Busy>Uploading the recordings and cloning the voice</Busy> : connected && waitingOn && <span className="voice-hint">{waitingOn}</span>}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- local Fish Audio Drama 3 custom voice & anchor locker

const Drama3CustomVoice: React.FC<{
  member: CastMember;
  voice: CharacterVoiceRecord | null | undefined;
  ready: boolean;
  onLocked: (voiceName: string) => Promise<void>;
  onUnlocked: () => Promise<void>;
}> = ({ member, voice, ready, onLocked, onUnlocked }) => {
  const [voiceName, setVoiceName] = useState(`${member.name} (Locked Drama 3)`);
  const [sampleText, setSampleText] = useState(() => sampleLineFor(member));
  const [seed, setSeed] = useState<number>(() => Math.floor(Math.random() * 90000) + 1000);
  const [audition, setAudition] = useState<{ seed: number; text: string; url: string; dataUrl: string } | null>(null);
  const [uploadedFile, setUploadedFile] = useState<{ name: string; dataUrl: string; url: string } | null>(null);
  const [busy, setBusy] = useState<'audition' | 'locking' | 'unlocking' | null>(null);
  const [error, setError] = useState('');
  const auditionBlobUrl = useRef<string | null>(null);
  const uploadBlobUrl = useRef<string | null>(null);

  useEffect(() => {
    setVoiceName(`${member.name} (Locked Drama 3)`);
    setSampleText(sampleLineFor(member));
    setAudition(null);
    setUploadedFile(null);
    setError('');
  }, [member]);

  useEffect(
    () => () => {
      if (auditionBlobUrl.current) URL.revokeObjectURL(auditionBlobUrl.current);
      if (uploadBlobUrl.current) URL.revokeObjectURL(uploadBlobUrl.current);
    },
    []
  );

  const runAudition = async (overrideSeed?: number) => {
    const text = sampleText.trim();
    if (!text || busy || !ready) return;
    const useSeed = overrideSeed ?? seed;
    setBusy('audition');
    setError('');
    soundPlayer.stop();
    try {
      const res = await trpc.auditionDrama3Voice.mutate({
        text,
        seed: useSeed,
        characterId: member.id,
      });
      if (auditionBlobUrl.current) URL.revokeObjectURL(auditionBlobUrl.current);
      const blobUrl = audioUrlFromBase64(res.audioBase64, res.mediaType);
      auditionBlobUrl.current = blobUrl;
      const dataUrl = `data:${res.mediaType};base64,${res.audioBase64}`;
      setAudition({ seed: res.seed, text: res.text, url: blobUrl, dataUrl });
      setUploadedFile(null);
      void soundPlayer.play(`drama3-audition:${member.id}`, blobUrl);
    } catch (err) {
      log.error('drama3.audition.failed', err, { characterId: member.id });
      setError(errorText(err, 'Could not generate Fish Drama 3 audition.'));
    } finally {
      setBusy(null);
    }
  };

  const handleUpload = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    if (f.size > MAX_SAMPLE_BYTES) {
      setError('Keep the reference audio clip under 10 MB (5–10 seconds works best).');
      return;
    }
    setError('');
    const dataUrl = await readAsDataUrl(f);
    if (uploadBlobUrl.current) URL.revokeObjectURL(uploadBlobUrl.current);
    const blobUrl = URL.createObjectURL(f);
    uploadBlobUrl.current = blobUrl;
    setUploadedFile({ name: f.name, dataUrl, url: blobUrl });
    setAudition(null);
  };

  const lockAnchor = async () => {
    const dataUrl = uploadedFile?.dataUrl ?? audition?.dataUrl;
    if (!dataUrl || busy) return;
    setBusy('locking');
    setError('');
    try {
      const res = await trpc.lockDrama3VoiceAnchor.mutate({
        characterId: member.id,
        voiceName: voiceName.trim() || `${member.name} (Locked Drama 3)`,
        referenceText: (audition?.text ?? sampleText).trim(),
        audioDataUrl: dataUrl,
        seed: audition?.seed,
      });
      await onLocked(res.voice.voiceName);
    } catch (err) {
      log.error('drama3.lock.failed', err, { characterId: member.id });
      setError(errorText(err, 'Could not lock this voice anchor.'));
    } finally {
      setBusy(null);
    }
  };

  const unlockAnchor = async () => {
    if (busy) return;
    setBusy('unlocking');
    setError('');
    try {
      await trpc.clearDrama3VoiceAnchor.mutate({ characterId: member.id });
      await onUnlocked();
    } catch (err) {
      setError(errorText(err, 'Could not unlock this voice anchor.'));
    } finally {
      setBusy(null);
    }
  };

  const hasLockedAnchor = Boolean(voice?.provider === 'fish-drama3' && voice?.referenceAudioPath);
  const anchorFileName = voice?.referenceAudioPath ? voice.referenceAudioPath.split(/[/\\]/).pop() : null;
  const activeClipUrl = uploadedFile?.url ?? audition?.url ?? null;

  return (
    <div className="voice-form">
      {!ready && (
        <p className="voice-banner">
          Local Fish Audio Drama 3 was not found on this machine. Install the Drama 3 CUDA engine and set ANIME_BONES_DRAMA3_ROOT to its folder.
        </p>
      )}

      {hasLockedAnchor && anchorFileName && (
        <div
          className="voice-banner"
          style={{ display: 'flex', flexDirection: 'column', gap: 8, borderColor: 'var(--ok, #22c55e)' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <strong>Locked Voice Anchor Active — {voice?.voiceName}</strong>
            <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void unlockAnchor()}>
              Unlock / Recast
            </button>
          </div>
          <p className="voice-hint" style={{ margin: 0 }}>
            Every future line for {member.name} clones this exact anchor clip via local CUDA <code>--task clon</code> ($0.00/line) while still respecting emotion tags like <code>(whispering)</code>, <code>(angry)</code>, <code>(shouting)</code>.
          </p>
          {voice?.referenceText && (
            <p className="voice-hint" style={{ margin: 0 }}>
              Anchor transcript: “{voice.referenceText}”
            </p>
          )}
          <audio controls src={mediaUrl(`/assets/voices/${encodeURIComponent(anchorFileName)}`)} style={{ width: '100%', height: 34 }} />
        </div>
      )}

      <div className="voice-field">
        <label htmlFor={`d3-name-${member.id}`}>Custom voice name</label>
        <input
          id={`d3-name-${member.id}`}
          type="text"
          value={voiceName}
          disabled={!ready || busy !== null}
          onChange={(e) => setVoiceName(e.target.value)}
          placeholder={`${member.name} — Raspy Ronin`}
        />
      </div>

      <div className="voice-field">
        <label htmlFor={`d3-text-${member.id}`}>Audition line / reference transcript (5–10 seconds works best)</label>
        <textarea
          id={`d3-text-${member.id}`}
          rows={3}
          value={sampleText}
          disabled={!ready || busy !== null}
          onChange={(e) => setSampleText(e.target.value)}
          placeholder="Speak a clear 1–2 sentence line in this character’s neutral voice. You can include tags like (calm) or (intense)."
        />
      </div>

      <div className="voice-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <span>Seed</span>
          <input
            type="number"
            min={0}
            max={2147483647}
            value={seed}
            disabled={!ready || busy !== null}
            onChange={(e) => setSeed(Math.max(0, Number(e.target.value) || 0))}
            style={{ width: 96 }}
          />
        </label>
        <button
          type="button"
          className="btn"
          disabled={!ready || busy !== null || !sampleText.trim()}
          onClick={() => {
            const next = Math.floor(Math.random() * 900000) + 1000;
            setSeed(next);
            void runAudition(next);
          }}
        >
          Randomize &amp; Audition
        </button>
        <button
          type="button"
          className="btn"
          disabled={!ready || busy !== null || !sampleText.trim()}
          onClick={() => void runAudition()}
        >
          Audition Seed {seed}
        </button>
        <FileButton accept="audio/*" disabled={!ready || busy !== null} onFiles={(f) => void handleUpload(f)}>
          {uploadedFile ? `Loaded: ${uploadedFile.name}` : 'Or upload 5–10s WAV/MP3'}
        </FileButton>
      </div>

      {busy === 'audition' && <Busy>Generating local Fish Audio Drama 3 audition on GPU…</Busy>}

      {activeClipUrl && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
          <audio controls src={activeClipUrl} style={{ width: '100%', height: 36 }} />
          <div className="voice-actions">
            <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void lockAnchor()}>
              <Check size={14} /> Lock as {possessive(member.name)} Voice Anchor
            </button>
            {busy === 'locking' && <Busy>Saving voice anchor…</Busy>}
          </div>
        </div>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
};
