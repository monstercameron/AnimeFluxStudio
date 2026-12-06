import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { VoiceAccount, VoiceServiceStatus } from '../../../server/audioEngine';
import type { KeyedService, ServiceKeyStatus } from '../../../server/serviceKeys';
import { trpc } from '../../core/sqliteClient';
import {
  AUDIO_FORMATS,
  type Choice,
  IMAGE_METHODS,
  IMAGE_MODELS,
  IMAGE_QUALITIES,
  SHEET_SIZES,
  SOUND_LENGTH,
  SOUND_MODELS,
  SPEECH_MODELS,
  type StudioDefaults,
  VIDEO_MODELS,
  VIDEO_RESOLUTIONS,
  VOICE_DESIGN_MODELS,
} from '../../core/studioSettings';
import { Busy, ErrorNote, errorText } from '../voice/shared';
import { Workspace } from '../Workspace';
import { href as pageHref } from '../router';
import { createClientLogger } from '../../core/clientLog';
import '../settings.css';

const log = createClientLogger('settings');

/** Logs one change to a key setup by service and action. The key itself is never passed in, so it never reaches the log. */
async function keyChange<T extends { connected: boolean; hasTypedKey: boolean }>(service: string, action: 'saved' | 'file-linked' | 'file-stopped' | 'forgotten', work: () => Promise<T>): Promise<T> {
  try {
    const next = await work();
    log.info(`key.${action}`, { service, hasKey: next.connected, hasTypedKey: next.hasTypedKey });
    return next;
  } catch (err) {
    log.error('key.change.failed', err, { service, action });
    throw err;
  }
}

// ---------------------------------------------------------------- words

const PLAN_NAMES: Record<string, string> = {
  free: 'Free',
  payg: 'Pay as you go',
  starter: 'Starter',
  creator: 'Creator',
  pro: 'Pro',
  scale: 'Scale',
  business: 'Business',
  enterprise: 'Enterprise',
};

function planName(plan: string): string {
  const known = PLAN_NAMES[plan.toLowerCase()];
  if (known) return known;
  const words = plan.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Unnamed';
}

const count = (n: number) => Math.round(n).toLocaleString('en');

/** One service's key, as every connection on this page shows it. The key itself is never part of it. */
interface KeyView {
  connected: boolean;
  source: ServiceKeyStatus['source'];
  keyEnding: string | null;
  hasTypedKey: boolean;
  keyFile: ServiceKeyStatus['keyFile'];
  /** Why the keys file gives no key, when that is the case. */
  problem: string | null;
  /** The usual name of the key in a keys file. */
  variable: string;
  lastCheck: { result: 'accepted' | 'rejected' | 'unreachable'; message: string; at: number } | null;
}

function voiceView(status: VoiceServiceStatus): KeyView {
  const lastCheck =
    status.lastCall && status.lastCallAt
      ? {
          result: status.lastCall === 'failed' ? ('unreachable' as const) : status.lastCall,
          message:
            status.lastCall === 'accepted' ? 'ElevenLabs accepted the key.' : status.lastCall === 'rejected' ? 'ElevenLabs did not accept the key.' : (status.lastProblem ?? 'ElevenLabs could not be reached.'),
          at: status.lastCallAt,
        }
      : null;
  return {
    connected: status.connected,
    source: status.keySource,
    keyEnding: status.keyEnding,
    hasTypedKey: status.hasTypedKey,
    keyFile: status.keyFile,
    problem: status.keyFileProblem,
    variable: 'ELEVENLABS_API_KEY',
    lastCheck,
  };
}

const serviceView = (status: ServiceKeyStatus): KeyView => ({
  connected: status.connected,
  source: status.source,
  keyEnding: status.keyEnding,
  hasTypedKey: status.hasTypedKey,
  keyFile: status.keyFile,
  problem: status.problem,
  variable: status.variable,
  lastCheck: status.lastCheck,
});

/** Where the key in use comes from, and at most its last four characters. */
function keyLine(view: KeyView): string {
  const from =
    view.source === 'environment'
      ? 'From this computer’s environment'
      : view.source === 'typed'
        ? 'Typed in here'
        : view.source === 'key-file'
          ? view.keyFile?.onDesktop
            ? 'From your keys file on the desktop'
            : 'From your keys file'
          : '';
  if (!from) return view.problem ? `No key yet. ${view.problem}` : 'No key yet. Add one here, or point the studio at a file that holds it.';
  return view.keyEnding ? `${from}, ends in ••••${view.keyEnding}` : from;
}

function whenChecked(at: number, now: number): string {
  const ago = Math.max(0, now - at);
  if (ago < 60_000) return 'Just now';
  if (ago < 3_600_000) {
    const minutes = Math.floor(ago / 60_000);
    return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  }
  const then = new Date(at);
  const time = then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return then.toDateString() === new Date(now).toDateString() ? `Today at ${time}` : `${then.toLocaleDateString([], { day: 'numeric', month: 'long' })} at ${time}`;
}

function accountLine(account: VoiceAccount): string {
  const left = Math.max(0, account.charactersLimit - account.charactersUsed);
  const resets = account.resetsAt ? ` The count starts again on ${new Date(account.resetsAt).toLocaleDateString([], { day: 'numeric', month: 'long' })}.` : '';
  return `${planName(account.plan)} plan. ${count(account.charactersUsed)} of ${count(account.charactersLimit)} characters used this period, ${count(left)} left.${resets}`;
}

/** What each service is for, and the words its key forms use. */
interface ServiceWords {
  name: string;
  /** The label of the key field. */
  keyLabel: string;
  about: React.ReactNode;
  /** Under the key field. */
  keyHint: string;
  /** Shown once a typed key is kept. */
  keySaved: string;
  /** Shown while the service is asked about a typed key; none when it is not asked. */
  asking?: string;
  /** Where the last check would be, for a service that is never asked ahead of time. */
  neverChecked?: string;
  /** What happens to the work when the key goes. */
  withoutKey: string;
}

const WORDS: Record<'elevenLabs' | KeyedService, ServiceWords> = {
  elevenLabs: {
    name: 'ElevenLabs',
    keyLabel: 'ElevenLabs key',
    about: 'The cast’s voices, generated speech, sound effects and music.',
    keyHint: 'Copy it from your ElevenLabs account. ElevenLabs is asked to accept the key before it is kept.',
    keySaved: 'ElevenLabs accepted the key, and the studio now uses it.',
    asking: 'Asking ElevenLabs to accept the key',
    withoutKey: 'ElevenLabs stays disconnected until you add a key again.',
  },
  openai: {
    name: 'ChatGPT and OpenAI',
    keyLabel: 'OpenAI key',
    about: (
      <>
        Character sheets and concept art on the <a href={pageHref('cast')}>Cast</a> page. Without a key, the studio writes the prompt for the ChatGPT app and you paste the picture back.
      </>
    ),
    keyHint: 'Copy it from your OpenAI account. OpenAI is asked to accept the key before it is kept, which costs nothing.',
    keySaved: 'OpenAI accepted the key, and the studio now uses it.',
    asking: 'Asking OpenAI to accept the key',
    withoutKey: 'Pictures are made in the ChatGPT app until you add a key again.',
  },
  fal: {
    name: 'fal.ai',
    keyLabel: 'fal.ai key',
    about: 'Videos made with Seedance when you export a shot. MiniMax H3 runs on this computer and needs no key.',
    keyHint: 'Copy it from your fal.ai dashboard. fal.ai is first asked about the key when a video is made, since asking costs a render.',
    keySaved: 'The studio now uses this key. fal.ai is first asked about it when a video is made.',
    neverChecked: 'fal.ai is first asked about the key when a video is made.',
    withoutKey: 'Videos are made on this computer until you add a key again.',
  },
};

// ---------------------------------------------------------------- page

/** One place for the keys of the outside services, and for what the studio uses when nothing else is chosen. */
export const SettingsPage: React.FC = () => {
  const [status, setStatus] = useState<VoiceServiceStatus | null>(null);
  const [services, setServices] = useState<Partial<Record<KeyedService, ServiceKeyStatus>>>({});
  const [defaults, setDefaults] = useState<StudioDefaults | null>(null);
  const [account, setAccount] = useState<VoiceAccount | null>(null);
  const [accountProblem, setAccountProblem] = useState('');
  const [checking, setChecking] = useState<Partial<Record<'elevenLabs' | KeyedService, boolean>>>({});
  const [loadError, setLoadError] = useState('');

  const checkVoices = useCallback(async () => {
    setChecking((c) => ({ ...c, elevenLabs: true }));
    try {
      const res = await trpc.checkVoiceService.mutate();
      log.info('connection.checked', { service: 'elevenLabs', ok: res.status.lastCall === 'accepted', result: res.status.lastCall, hasKey: res.status.connected });
      setStatus(res.status);
      setAccount(res.account);
      setAccountProblem(res.accountProblem ?? '');
    } catch (err) {
      log.error('connection.check.failed', err, { service: 'elevenLabs' });
      setAccountProblem('The studio server is not answering. Check that it is running, then try again.');
    } finally {
      setChecking((c) => ({ ...c, elevenLabs: false }));
    }
  }, []);

  /** Read-only: only OpenAI is asked, by listing the models the key can use. */
  const checkService = useCallback(async (service: KeyedService) => {
    setChecking((c) => ({ ...c, [service]: true }));
    try {
      const next = await trpc.serviceKeys.check.mutate({ service });
      log.info('connection.checked', { service, ok: next.lastCheck?.result === 'accepted', result: next.lastCheck?.result });
      setServices((s) => ({ ...s, [service]: next }));
    } catch (err) {
      // The status keeps its last answer; the state line still says what is known.
      log.error('connection.check.failed', err, { service });
    } finally {
      setChecking((c) => ({ ...c, [service]: false }));
    }
  }, []);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const [res, openai, fal] = await Promise.all([
        trpc.studioSettings.query(),
        trpc.serviceKeys.status.query({ service: 'openai' }),
        trpc.serviceKeys.status.query({ service: 'fal' }),
      ]);
      setStatus(res.status);
      setDefaults(res.defaults);
      setServices({ openai, fal });
      if (res.status.connected) void checkVoices();
      if (openai.connected && openai.canCheck && !openai.lastCheck) void checkService('openai');
    } catch (err) {
      log.error('settings.load.failed', err);
      setLoadError('The settings could not be loaded. Check that the studio server is running, then try again.');
    }
  }, [checkVoices, checkService]);

  useEffect(() => {
    void load();
  }, [load]);

  /** The ElevenLabs key setup changed: show it, forget what was known about the old key, and ask ElevenLabs again. */
  const voiceKeyChanged = (next: VoiceServiceStatus) => {
    setStatus(next);
    setAccount(null);
    setAccountProblem('');
    if (next.connected) void checkVoices();
  };

  const serviceChanged = (next: ServiceKeyStatus) => {
    setServices((s) => ({ ...s, [next.service]: next }));
    if (next.connected && next.canCheck && !next.lastCheck) void checkService(next.service);
  };

  const keyed = (service: KeyedService) => {
    const s = services[service];
    if (!s) return null;
    return (
      <Connection
        words={WORDS[service]}
        view={serviceView(s)}
        checking={Boolean(checking[service])}
        onCheck={s.canCheck ? () => checkService(service) : undefined}
        actions={{
          saveKey: async (apiKey) => serviceChanged(await keyChange(service, 'saved', () => trpc.serviceKeys.replaceKey.mutate({ service, apiKey }))),
          useFile: async (path, variable) => serviceChanged(await keyChange(service, 'file-linked', () => trpc.serviceKeys.useKeyFile.mutate({ service, path, variable }))),
          stopFile: async () => serviceChanged(await keyChange(service, 'file-stopped', () => trpc.serviceKeys.stopKeyFile.mutate({ service }))),
          forgetKey: async () => serviceChanged(await keyChange(service, 'forgotten', () => trpc.serviceKeys.forgetKey.mutate({ service }))),
        }}
      />
    );
  };

  const ready = status && services.openai && services.fal;

  return (
    <Workspace title="settings">
      {loadError && (
        <div className="voice-error settings-load-error" role="alert">
          {loadError}
          <button type="button" className="btn" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}
      {!ready && !loadError && <Busy>Loading the settings</Busy>}

      <div className="settings">
        {ready && (
          <section className="department-panel settings-panel" aria-labelledby="settings-services-title">
            <header className="settings-panel-heading">
              <h2 id="settings-services-title">Services</h2>
              <p>The outside services the studio works with. Keys stay on this computer and are never shown, only their last four characters.</p>
            </header>
            <Connection
              words={WORDS.elevenLabs}
              view={voiceView(status)}
              checking={Boolean(checking.elevenLabs)}
              onCheck={checkVoices}
              facts={
                status.connected && (account || accountProblem) ? (
                  <div>
                    <dt>Account</dt>
                    <dd>{account ? accountLine(account) : `The plan and usage could not be read. ${accountProblem}`}</dd>
                  </div>
                ) : null
              }
              actions={{
                saveKey: async (apiKey) => voiceKeyChanged(await keyChange('elevenLabs', 'saved', async () => (await trpc.replaceVoiceServiceKey.mutate({ apiKey })).status)),
                useFile: async (path, variable) => voiceKeyChanged(await keyChange('elevenLabs', 'file-linked', async () => (await trpc.useVoiceKeyFile.mutate({ path, variable })).status)),
                stopFile: async () => voiceKeyChanged(await keyChange('elevenLabs', 'file-stopped', async () => (await trpc.stopUsingVoiceKeyFile.mutate()).status)),
                forgetKey: async () => voiceKeyChanged(await keyChange('elevenLabs', 'forgotten', async () => (await trpc.forgetVoiceServiceKey.mutate()).status)),
              }}
            />
            {keyed('openai')}
            {keyed('fal')}
          </section>
        )}
        {defaults && <Defaults initial={defaults} />}
      </div>
    </Workspace>
  );
};

// ---------------------------------------------------------------- one service

type OpenForm = 'key' | 'file' | 'forget' | null;

interface KeyActions {
  saveKey: (key: string) => Promise<void>;
  useFile: (path: string, variable: string) => Promise<void>;
  stopFile: () => Promise<void>;
  forgetKey: () => Promise<void>;
}

/** One outside service: whether it is connected, where its key comes from, and the forms that change it. */
const Connection: React.FC<{
  words: ServiceWords;
  view: KeyView;
  checking: boolean;
  /** Left out for a service that is never asked ahead of time. */
  onCheck?: () => Promise<void>;
  /** Further rows for the facts list. */
  facts?: React.ReactNode;
  actions: KeyActions;
}> = ({ words, view, checking, onCheck, facts, actions }) => {
  const [open, setOpen] = useState<OpenForm>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [key, setKey] = useState('');
  const [filePath, setFilePath] = useState(view.keyFile?.path ?? '');
  const [variable, setVariable] = useState(view.keyFile?.variable ?? view.variable);
  const formId = useId();

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => setNow(Date.now()), [view.lastCheck?.at]);

  const refused = view.connected && view.lastCheck?.result === 'rejected';
  const state = checking ? 'checking' : refused ? 'refused' : view.connected ? 'on' : 'off';
  const stateText = checking ? 'Checking' : refused ? 'Key not accepted' : view.connected ? (onCheck ? 'Connected' : 'Key ready') : 'Not connected';

  const toggle = (form: OpenForm) => {
    setOpen((current) => (current === form ? null : form));
    setError('');
    setSaid('');
    setKey('');
    setFilePath(view.keyFile?.path ?? '');
    setVariable(view.keyFile?.variable ?? view.variable);
  };

  /** Runs one change to the key setup and closes its form when it works. */
  const change = async (run: () => Promise<void>, done: string, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setSaid('');
    try {
      await run();
      setKey('');
      setOpen(null);
      setSaid(done);
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const expands = (form: Exclude<OpenForm, null>) => ({ 'aria-expanded': open === form, 'aria-controls': `${formId}-${form}` });
  const fileReady = view.keyFile?.state === 'ready' || view.keyFile?.state === 'in-use';

  return (
    <div className="settings-service" role="group" aria-labelledby={`${formId}-title`}>
      <header className="settings-service-heading">
        <h3 id={`${formId}-title`}>{words.name}</h3>
        <p className="settings-state" data-state={state} role="status">
          <i aria-hidden="true" />
          {stateText}
        </p>
        <p className="settings-service-about">{words.about}</p>
      </header>

      <dl className="settings-facts">
        <div>
          <dt>Key</dt>
          <dd>
            {keyLine(view)}
            {view.source && view.source !== 'key-file' && view.keyFile?.state === 'ready' && (
              <small>{view.source === 'typed' ? 'Your keys file is used again if you forget this key.' : 'Your keys file is also set up, and waits behind this key.'}</small>
            )}
            {view.source && view.problem && <small>The keys file is not in use. {view.problem}</small>}
          </dd>
        </div>
        {view.connected && (onCheck || words.neverChecked) && (
          <div>
            <dt>Last checked</dt>
            <dd>{view.lastCheck ? `${whenChecked(view.lastCheck.at, now)}. ${view.lastCheck.message}` : (words.neverChecked ?? 'Not checked yet')}</dd>
          </div>
        )}
        {facts}
      </dl>

      {said && (
        <p className="voice-said" role="status">
          {said}
        </p>
      )}

      <div className="voice-actions settings-actions">
        {view.connected && onCheck && (
          <button type="button" className="btn" disabled={checking || busy} onClick={() => void onCheck()}>
            Check connection
          </button>
        )}
        <button type="button" className={view.connected ? 'btn' : 'btn primary'} disabled={busy} {...expands('key')} onClick={() => toggle('key')}>
          {view.source || view.hasTypedKey ? 'Replace key' : 'Add a key'}
        </button>
        <button type="button" className="btn" disabled={busy} {...expands('file')} onClick={() => toggle('file')}>
          Use a keys file
        </button>
        {view.hasTypedKey && (
          <button type="button" className="btn btn-quiet" disabled={busy} {...expands('forget')} onClick={() => toggle('forget')}>
            Forget the typed key
          </button>
        )}
      </div>

      {open === 'key' && (
        <form
          id={`${formId}-key`}
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!key.trim()) return;
            void change(() => actions.saveKey(key.trim()), words.keySaved, 'The key could not be saved. Try again.');
          }}
        >
          <label className="field">
            <span>{words.keyLabel}</span>
            <input type="password" autoComplete="off" spellCheck={false} value={key} disabled={busy} autoFocus onChange={(e) => setKey(e.target.value)} />
          </label>
          <p className="voice-hint">
            {words.keyHint} It is saved with this studio’s settings on this computer and used ahead of a keys file.
          </p>
          {view.source === 'environment' && <p className="notice">A key in this computer’s environment is used first. A key saved here waits until that one is removed.</p>}
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="voice-actions">
            <button type="submit" className="btn primary" disabled={!key.trim() || busy}>
              Save key
            </button>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => toggle('key')}>
              Cancel
            </button>
            {busy && words.asking && <Busy>{words.asking}</Busy>}
          </div>
        </form>
      )}

      {open === 'file' && (
        <form
          id={`${formId}-file`}
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!filePath.trim() || !variable.trim()) return;
            void change(() => actions.useFile(filePath.trim(), variable.trim()), 'The studio now reads the key from that file.', 'The keys file could not be used. Try again.');
          }}
        >
          <div className="settings-form-fields">
            <label className="field">
              <span>Where the file is</span>
              <input type="text" spellCheck={false} value={filePath} disabled={busy} autoFocus onChange={(e) => setFilePath(e.target.value)} />
            </label>
            <label className="field">
              <span>Name of the key in the file</span>
              <input type="text" spellCheck={false} value={variable} disabled={busy} onChange={(e) => setVariable(e.target.value)} />
            </label>
          </div>
          <p className="voice-hint">
            The studio reads only the line that starts with this name, each time it needs the key. Nothing in the file is copied, saved or shown. A key typed in here is
            used ahead of the file.
          </p>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="voice-actions">
            <button type="submit" className="btn primary" disabled={!filePath.trim() || !variable.trim() || busy}>
              Use this file
            </button>
            {view.keyFile && (
              <button type="button" className="btn" disabled={busy} onClick={() => void change(actions.stopFile, 'The studio no longer reads a keys file.', 'The keys file could not be removed. Try again.')}>
                Stop using a keys file
              </button>
            )}
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => toggle('file')}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {open === 'forget' && (
        <div id={`${formId}-forget`} className="settings-form settings-confirm" role="group" aria-label="Forget the typed key">
          <p>
            Forget the key typed in here? It is removed from this studio’s settings. {fileReady ? 'The studio goes back to the key in your keys file.' : words.withoutKey}
          </p>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="voice-actions">
            <button type="button" className="btn danger" disabled={busy} onClick={() => void change(actions.forgetKey, 'The typed key was forgotten.', 'The key could not be forgotten. Try again.')}>
              Forget the key
            </button>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => toggle('forget')}>
              Keep it
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------- defaults

/** One setting: its name and a line about it on one side, its control on the other. */
const Setting: React.FC<{
  label: string;
  note: string;
  children: (ids: { id: string; 'aria-describedby': string }) => React.ReactNode;
}> = ({ label, note, children }) => {
  const id = useId();
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <label htmlFor={id}>{label}</label>
        <p id={`${id}-note`}>{note}</p>
      </div>
      <div className="settings-row-control">{children({ id, 'aria-describedby': `${id}-note` })}</div>
    </div>
  );
};

const ChoiceSelect: React.FC<{
  ids: { id: string; 'aria-describedby': string };
  value: string;
  choices: Choice[];
  onChange: (id: string) => void;
}> = ({ ids, value, choices, onChange }) => (
  <select {...ids} value={value} onChange={(e) => onChange(e.target.value)}>
    {choices.map((c) => (
      <option key={c.id} value={c.id}>
        {c.name}
      </option>
    ))}
  </select>
);

const Percent: React.FC<{
  ids: { id: string; 'aria-describedby': string };
  value: number;
  onChange: (value: number) => void;
}> = ({ ids, value, onChange }) => {
  const percent = Math.round(value * 100);
  return (
    <div className="settings-range">
      <input {...ids} type="range" min={0} max={100} step={5} value={percent} style={{ '--fill': `${percent}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value) / 100)} />
      <output htmlFor={ids.id}>{percent}%</output>
    </div>
  );
};

const Seconds: React.FC<{
  ids: { id: string; 'aria-describedby': string };
  value: number;
  /** The last saved value, put back when the box is left empty or out of range. */
  saved: number;
  onChange: (value: number) => void;
}> = ({ ids, value, saved, onChange }) => (
  <div className="settings-seconds">
    <input
      {...ids}
      type="number"
      inputMode="decimal"
      min={SOUND_LENGTH.min}
      max={SOUND_LENGTH.max}
      step={0.5}
      value={Number.isFinite(value) ? value : ''}
      onChange={(e) => onChange(e.target.valueAsNumber)}
      onBlur={() => {
        if (!Number.isFinite(value) || value < SOUND_LENGTH.min || value > SOUND_LENGTH.max) onChange(saved);
      }}
    />
    <span aria-hidden="true">seconds</span>
  </div>
);

/** A model name typed by hand, as the server takes it. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;
/** Empty for OpenAI itself, else a whole web address. */
const ADDRESS = /^https?:\/\/[^\s/?#]+[^\s]*$/;

const validPatch = (patch: Partial<StudioDefaults>): Partial<StudioDefaults> => {
  const ok = (n: number | undefined) => n === undefined || (Number.isFinite(n) && n >= SOUND_LENGTH.min && n <= SOUND_LENGTH.max);
  const { effectLengthSec, musicLengthSec, imageModel, openaiBaseUrl, ...rest } = patch;
  return {
    ...rest,
    ...(ok(effectLengthSec) && effectLengthSec !== undefined ? { effectLengthSec } : {}),
    ...(ok(musicLengthSec) && musicLengthSec !== undefined ? { musicLengthSec } : {}),
    ...(imageModel !== undefined && MODEL_NAME.test(imageModel.trim()) ? { imageModel: imageModel.trim() } : {}),
    ...(openaiBaseUrl !== undefined && (openaiBaseUrl.trim() === '' || ADDRESS.test(openaiBaseUrl.trim())) ? { openaiBaseUrl: openaiBaseUrl.trim() } : {}),
  };
};

const OTHER_MODEL = '__other';

/** The image model: one of the known ones, or another named by hand. */
const ImageModel: React.FC<{
  ids: { id: string; 'aria-describedby': string };
  value: string;
  saved: string;
  onChange: (value: string) => void;
}> = ({ ids, value, saved, onChange }) => {
  const known = IMAGE_MODELS.some((m) => m.id === value);
  const [other, setOther] = useState(!known);
  const nameId = useId();
  return (
    <div className="settings-model">
      <select
        {...ids}
        value={other ? OTHER_MODEL : value}
        onChange={(e) => {
          if (e.target.value === OTHER_MODEL) {
            setOther(true);
            return;
          }
          setOther(false);
          onChange(e.target.value);
        }}
      >
        {IMAGE_MODELS.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
        <option value={OTHER_MODEL}>Another model, named by hand</option>
      </select>
      {other && (
        <label className="field" htmlFor={nameId}>
          <span>Model name</span>
          <input
            id={nameId}
            type="text"
            spellCheck={false}
            autoComplete="off"
            value={known ? '' : value}
            placeholder="As OpenAI names it"
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => {
              if (!MODEL_NAME.test(value.trim())) {
                onChange(saved);
                setOther(!IMAGE_MODELS.some((m) => m.id === saved));
              }
            }}
          />
        </label>
      )}
    </div>
  );
};

const Defaults: React.FC<{ initial: StudioDefaults }> = ({ initial }) => {
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [note, setNote] = useState<'saving' | 'saved' | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const pending = useRef<Partial<StudioDefaults>>({});
  const timer = useRef(0);
  const noteTimer = useRef(0);
  const titleId = useId();

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length === 0) return;
    setNote('saving');
    try {
      const res = await trpc.saveStudioDefaults.mutate(patch);
      log.info('defaults.saved', { fields: Object.keys(patch).join(',') });
      setSaved(res.defaults);
      setError('');
      setNote('saved');
      window.clearTimeout(noteTimer.current);
      noteTimer.current = window.setTimeout(() => setNote(null), 2500);
    } catch (err) {
      log.error('defaults.save.failed', err, { fields: Object.keys(patch).join(',') });
      setNote(null);
      setError(errorText(err, 'The change could not be saved. Check that the studio server is running, then change it again.'));
    }
  }, []);

  // A change still waiting when the page is left is saved on the way out
  useEffect(
    () => () => {
      window.clearTimeout(noteTimer.current);
      void flush();
    },
    [flush]
  );

  const change = (patch: Partial<StudioDefaults>) => {
    setValues((v) => ({ ...v, ...patch }));
    const valid = validPatch(patch);
    if (Object.keys(valid).length === 0) return;
    pending.current = { ...pending.current, ...valid };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 350);
  };

  const restore = async () => {
    setRestoring(true);
    setError('');
    window.clearTimeout(timer.current);
    pending.current = {};
    try {
      const res = await trpc.restoreStudioDefaults.mutate();
      log.info('defaults.restored');
      setValues(res.defaults);
      setSaved(res.defaults);
      setConfirming(false);
      setNote('saved');
      window.clearTimeout(noteTimer.current);
      noteTimer.current = window.setTimeout(() => setNote(null), 2500);
    } catch (err) {
      log.error('defaults.restore.failed', err);
      setError(errorText(err, 'The defaults could not be restored. Try again.'));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <section className="department-panel settings-panel" aria-labelledby={titleId}>
      <header className="settings-panel-heading">
        <h2 id={titleId}>Defaults</h2>
        <p>What the studio uses unless you choose otherwise. Changes are saved as you make them.</p>
        <span className="settings-saved" role="status">
          {note === 'saved' ? 'Saved' : note === 'saving' ? 'Saving' : ''}
        </span>
      </header>
      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="settings-group" role="group" aria-labelledby={`${titleId}-speech`}>
        <h3 id={`${titleId}-speech`}>Speech</h3>
        <Setting label="Speech model" note="The ElevenLabs model that speaks the cast’s lines.">
          {(ids) => <ChoiceSelect ids={ids} value={values.speechModel} choices={SPEECH_MODELS} onChange={(speechModel) => change({ speechModel })} />}
        </Setting>
        <Setting label="Steadiness" note="Where a newly cast voice starts. Lower sounds more emotional and varied, higher sounds calmer and more even.">
          {(ids) => <Percent ids={ids} value={values.stability} onChange={(stability) => change({ stability })} />}
        </Setting>
        <Setting label="Likeness" note="Where a newly cast voice starts. Higher keeps each line closer to the original voice.">
          {(ids) => <Percent ids={ids} value={values.similarity} onChange={(similarity) => change({ similarity })} />}
        </Setting>
        <p className="voice-hint settings-group-note">
          Each cast member can have their own steadiness and likeness on the <a href={pageHref('voices')}>Voices</a> page. Theirs are used instead of these.
        </p>
        <Setting label="Audio quality" note="For generated speech, sound effects and music. Higher quality makes larger files.">
          {(ids) => <ChoiceSelect ids={ids} value={values.audioFormat} choices={AUDIO_FORMATS} onChange={(audioFormat) => change({ audioFormat })} />}
        </Setting>
      </div>

      <div className="settings-group" role="group" aria-labelledby={`${titleId}-design`}>
        <h3 id={`${titleId}-design`}>Designing voices</h3>
        <Setting label="Voice design model" note="Makes the previews when you design a voice from a description.">
          {(ids) => <ChoiceSelect ids={ids} value={values.voiceDesignModel} choices={VOICE_DESIGN_MODELS} onChange={(voiceDesignModel) => change({ voiceDesignModel })} />}
        </Setting>
      </div>

      <div className="settings-group" role="group" aria-labelledby={`${titleId}-sound`}>
        <h3 id={`${titleId}-sound`}>Sound effects and music</h3>
        <Setting label="Sound model" note="Makes sound effects and music from a description.">
          {(ids) => <ChoiceSelect ids={ids} value={values.soundModel} choices={SOUND_MODELS} onChange={(soundModel) => change({ soundModel })} />}
        </Setting>
        <Setting label="Sound effect length" note={`How long a new sound effect is until you set a length yourself. From ${SOUND_LENGTH.min} to ${SOUND_LENGTH.max} seconds.`}>
          {(ids) => <Seconds ids={ids} value={values.effectLengthSec} saved={saved.effectLengthSec} onChange={(effectLengthSec) => change({ effectLengthSec })} />}
        </Setting>
        <Setting label="Music length" note={`How long new music is until you set a length yourself. From ${SOUND_LENGTH.min} to ${SOUND_LENGTH.max} seconds.`}>
          {(ids) => <Seconds ids={ids} value={values.musicLengthSec} saved={saved.musicLengthSec} onChange={(musicLengthSec) => change({ musicLengthSec })} />}
        </Setting>
        <Setting label="Keep to the description" note="Higher follows your words closely. Lower gives more variety from one try to the next.">
          {(ids) => <Percent ids={ids} value={values.promptInfluence} onChange={(promptInfluence) => change({ promptInfluence })} />}
        </Setting>
      </div>

      <div className="settings-group" role="group" aria-labelledby={`${titleId}-images`}>
        <h3 id={`${titleId}-images`}>Character art</h3>
        <Setting label="How pictures are made" note="What the Cast page starts with. The ChatGPT app needs no key here.">
          {(ids) => <ChoiceSelect ids={ids} value={values.imageMethod} choices={IMAGE_METHODS} onChange={(imageMethod) => change({ imageMethod: imageMethod as StudioDefaults['imageMethod'] })} />}
        </Setting>
        <Setting label="Image model" note="The OpenAI model that draws character sheets and concept art.">
          {(ids) => <ImageModel ids={ids} value={values.imageModel} saved={saved.imageModel} onChange={(imageModel) => change({ imageModel })} />}
        </Setting>
        <Setting label="Picture quality" note="Higher takes longer and costs more for each picture.">
          {(ids) => <ChoiceSelect ids={ids} value={values.imageQuality} choices={IMAGE_QUALITIES} onChange={(imageQuality) => change({ imageQuality: imageQuality as StudioDefaults['imageQuality'] })} />}
        </Setting>
        <Setting label="Sheet shape" note="The shape of a new character sheet.">
          {(ids) => <ChoiceSelect ids={ids} value={values.sheetSize} choices={SHEET_SIZES} onChange={(sheetSize) => change({ sheetSize: sheetSize as StudioDefaults['sheetSize'] })} />}
        </Setting>
        <Setting label="Service address" note="Leave empty to use OpenAI. Set it only for a service that works the same way as OpenAI. The OpenAI key is sent there.">
          {(ids) => (
            <input
              {...ids}
              type="url"
              spellCheck={false}
              autoComplete="off"
              placeholder="OpenAI"
              value={values.openaiBaseUrl}
              onChange={(e) => change({ openaiBaseUrl: e.target.value })}
              onBlur={() => {
                const v = values.openaiBaseUrl.trim();
                if (v && !ADDRESS.test(v)) change({ openaiBaseUrl: saved.openaiBaseUrl });
              }}
            />
          )}
        </Setting>
      </div>

      <div className="settings-group" role="group" aria-labelledby={`${titleId}-video`}>
        <h3 id={`${titleId}-video`}>Video</h3>
        <Setting label="Video model" note="What Export starts with. The models on fal.ai need its key, above.">
          {(ids) => <ChoiceSelect ids={ids} value={values.videoModel} choices={VIDEO_MODELS} onChange={(videoModel) => change({ videoModel })} />}
        </Setting>
        <Setting label="Video size" note="Smaller videos are quicker to make, for drafts.">
          {(ids) => <ChoiceSelect ids={ids} value={values.videoResolution} choices={VIDEO_RESOLUTIONS} onChange={(videoResolution) => change({ videoResolution: videoResolution as StudioDefaults['videoResolution'] })} />}
        </Setting>
      </div>

      <div className="settings-group" role="group" aria-labelledby={`${titleId}-computer`}>
        <h3 id={`${titleId}-computer`}>This computer</h3>
        <Setting label="Built-in voices" note="Lets you cast and test without ElevenLabs, and speaks for anyone in the cast who has no voice yet.">
          {(ids) => (
            <label className="check">
              <input {...ids} type="checkbox" checked={values.builtInVoices} onChange={(e) => change({ builtInVoices: e.target.checked })} />
              <span>Use the voices built into this computer</span>
            </label>
          )}
        </Setting>
      </div>

      <div className="settings-restore">
        {confirming ? (
          <div className="settings-confirm" role="group" aria-label="Restore defaults">
            <p>Put every default back to how the studio came? Your keys and each cast member’s own voice settings are kept.</p>
            <div className="voice-actions">
              <button type="button" className="btn danger" disabled={restoring} onClick={() => void restore()}>
                Restore defaults
              </button>
              <button type="button" className="btn btn-quiet" disabled={restoring} onClick={() => setConfirming(false)}>
                Keep my changes
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirming(true)}>
            Restore defaults
          </button>
        )}
      </div>
    </section>
  );
};
