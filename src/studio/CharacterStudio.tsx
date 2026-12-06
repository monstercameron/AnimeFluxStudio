import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  X,
  Copy,
  Check,
  ExternalLink,
  Upload,
  Trash2,
  Cpu,
  Monitor,
  Loader2,
} from 'lucide-react';
import { DEFAULT_SHOT_ID, trpc } from '../core/sqliteClient';
import { ActorTrack } from '../core/types';
import { createClientLogger } from '../core/clientLog';

const log = createClientLogger('cast');

export interface CharacterProfileItem {
  shotId: string;
  actorId: string;
  archetype: string;
  personality: string;
  combatStyle: string;
  hairDetails: string;
  outfitDetails: string;
  motifs: string;
  animeStyle: string;
  locked: boolean;
  updatedAt: number;
}

export interface CharacterSheetItem {
  id: string;
  shotId: string;
  actorId: string;
  name: string;
  prompt: string;
  model: string;
  source: 'openai-api' | 'chatgpt-desktop';
  imageUrl: string;
  filePath: string;
  createdAt: number;
}

interface CharacterStudioProps {
  open: boolean;
  onClose: () => void;
  actors: ActorTrack[];
  initialActorId: string;
  profiles: CharacterProfileItem[];
  onProfilesChanged: (profiles: CharacterProfileItem[]) => void;
  sheets: CharacterSheetItem[];
  onSheetsChanged: (sheets: CharacterSheetItem[]) => void;
}

const STYLE_PRESETS = [
  'High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading',
  'Classic 90s hand-painted cel anime, Cowboy Bebop / Samurai Champloo film grain',
  'Studio Trigger / Gainax bold geometric shapes, dramatic ink shadows, vibrant highlights',
  'Lush anime feature film aesthetic, soft painterly lighting, crisp dark linework',
];

export const CharacterStudio: React.FC<CharacterStudioProps> = ({
  open,
  onClose,
  actors,
  initialActorId,
  profiles,
  onProfilesChanged,
  sheets,
  onSheetsChanged,
}) => {
  const [actorId, setActorId] = useState(initialActorId);
  const [mode, setMode] = useState<'api' | 'desktop'>('desktop');
  const [archetype, setArchetype] = useState('');
  const [hairDetails, setHairDetails] = useState('');
  const [outfitDetails, setOutfitDetails] = useState('');
  const [animeStyle, setAnimeStyle] = useState(STYLE_PRESETS[0]);
  const [sheetLayout, setSheetLayout] = useState<'turnaround_expressions' | 'three_view' | 'hero_key_art'>('turnaround_expressions');

  // API Mode controls
  const [model, setModel] = useState('gpt-image-2.6-sunburst');
  const [customModel, setCustomModel] = useState('');
  const [size, setSize] = useState<'1536x1024' | '1024x1024' | '1024x1536'>('1536x1024');
  const [quality, setQuality] = useState<'high' | 'medium' | 'low'>('high');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');

  const [compiledPrompt, setCompiledPrompt] = useState('');
  const [refinementNote, setRefinementNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const actor = actors.find((a) => a.character.id === actorId) ?? actors[0];

  useEffect(() => {
    if (open) setActorId(initialActorId);
  }, [open, initialActorId]);

  // Sync studio inputs from the saved SQLite Character Profile (Base)
  useEffect(() => {
    if (!open) return;
    const prof = profiles.find((p) => p.actorId === actorId);
    if (prof) {
      setArchetype(prof.archetype);
      setHairDetails(prof.hairDetails);
      setOutfitDetails(prof.outfitDetails);
      setAnimeStyle(prof.animeStyle || STYLE_PRESETS[0]);
    }
  }, [open, actorId, profiles]);

  // Compile prompt via tRPC whenever actor or designer fields change
  useEffect(() => {
    if (!open || !actor) return;
    let active = true;
    const c = actor.character;
    trpc.buildCharacterPrompt
      .query({
        name: c.name,
        archetype,
        hairDetails,
        outfitDetails,
        animeStyle,
        sheetLayout,
        proportion: c.proportion,
        hairStyle: c.hairStyle,
        rightHandProp: c.rightHandProp ?? (c.showKatana ? 'katana' : 'none'),
        leftHandProp: c.leftHandProp ?? 'none',
        showCloak: c.showCloak,
        palette: c.palette,
      })
      .then((res) => {
        if (active) setCompiledPrompt(res.prompt);
      })
      .catch((err) => log.warn('sheetPrompt.build.failed', { actorId }, err));
    return () => {
      active = false;
    };
  }, [open, actor, archetype, hairDetails, outfitDetails, animeStyle, sheetLayout]);

  // Support Ctrl+V direct image paste from Local ChatGPT Desktop App!
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void handleImportFile(file);
          }
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, actor, compiledPrompt]);

  if (!open || !actor) return null;

  const refreshSheets = async () => {
    const [list, profs] = await Promise.all([
      trpc.listCharacterSheets.query({ shotId: DEFAULT_SHOT_ID }),
      trpc.listCharacterProfiles.query({ shotId: DEFAULT_SHOT_ID }),
    ]);
    onSheetsChanged(list);
    onProfilesChanged(profs);
  };

  const handleGenerateViaApi = async () => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(`Generating full-detail sheet via ${customModel.trim() || model}...`);
    try {
      const effectiveModel = customModel.trim() || model;
      const details = { kind: 'sheet', mode: 'api', actorId: actor.character.id, model: effectiveModel, size, quality };
      log.info('generate.started', details);
      const res = await log.span('generate', details, () =>
        trpc.generateCharacterSheet.mutate({
          shotId: DEFAULT_SHOT_ID,
          actorId: actor.character.id,
          name: actor.character.name,
          prompt: compiledPrompt,
          model: effectiveModel,
          size,
          quality,
          apiKey: apiKey.trim() || undefined,
          baseUrl: baseUrl.trim() || undefined,
        })
      );
      await refreshSheets();
      setStatusMsg(`Saved ${res.sheet.name} (${effectiveModel})!`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatusMsg(null);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyAndLaunchDesktop = async () => {
    setErrorMsg(null);
    await navigator.clipboard.writeText(compiledPrompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
    const res = await trpc.launchChatGPTDesktop.mutate().catch((err) => {
      log.error('chatgpt.open.failed', err, { actorId: actor.character.id });
      throw err;
    });
    if (!res.launched) log.warn('chatgpt.not-opened', { actorId: actor.character.id, method: res.method });
    setStatusMsg(
      res.launched
        ? `Prompt copied! Launched ChatGPT (${res.method}). Generate in ChatGPT with GPT Image 2.6, then Copy/Save image and Ctrl+V or drop it below.`
        : 'Prompt copied to clipboard! Open your ChatGPT Desktop app, generate the image, then paste (Ctrl+V) or drop it below.'
    );
  };

  const handleImportFile = async (file: File) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg('Importing sheet into Anime Bones SQLite + assets/characters/...');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read image file'));
        reader.readAsDataURL(file);
      });
      await trpc.importCharacterSheet.mutate({
        shotId: DEFAULT_SHOT_ID,
        actorId: actor.character.id,
        name: actor.character.name,
        prompt: compiledPrompt,
        model: `${customModel.trim() || model} (ChatGPT Desktop)`,
        dataUrl,
      });
      log.info('sheet.imported', { actorId: actor.character.id, size: file.size });
      await refreshSheets();
      setStatusMsg(`Imported reference sheet for ${actor.character.name}! Bound to Seedance @Image.`);
    } catch (err) {
      log.error('sheet.import.failed', err, { actorId: actor.character.id, size: file.size });
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatusMsg(null);
    } finally {
      setBusy(false);
    }
  };

  const applyRefinement = (note: string) => {
    const clean = note.trim();
    if (!clean) return;
    setCompiledPrompt((prev) => `${prev.trim()}\nRefinement: ${clean}.`);
    setRefinementNote('');
    setStatusMsg(`Added refinement to prompt: "${clean}"`);
  };

  const handleDeleteSheet = async (id: string) => {
    try {
      await trpc.deleteCharacterSheet.mutate({ id });
    } catch (err) {
      log.error('sheet.delete.failed', err, { id });
      throw err;
    }
    log.info('sheet.deleted', { id });
    await refreshSheets();
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        background: 'rgba(5, 8, 14, 0.82)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(1180px, 96vw)',
          height: 'min(840px, 92vh)',
          background: 'var(--panel)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          display: 'grid',
          gridTemplateRows: '48px 1fr',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0,0,0,0.65)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 16px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--panel-2)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Sparkles size={16} color="var(--accent)" />
            <strong style={{ fontSize: 13, letterSpacing: '0.04em' }}>LOCK CHARACTER → REFERENCE SHEET</strong>
            <span className="brand-badge">PROFILE BASE → GPT IMAGE 2.6 / LOCAL CHATGPT DESKTOP</span>
          </div>
          <button className="btn" onClick={onClose}>
            <X size={14} /> Close
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '440px 1fr',
            overflow: 'hidden',
          }}
        >
          {/* Left: Designer & Generation Controls */}
          <div
            style={{
              borderRight: '1px solid var(--border)',
              padding: 14,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div className="section">
              <div className="section-title">
                <span>1. Target 3D Rig Actor</span>
              </div>
              <div className="seg" style={{ width: '100%' }}>
                {actors.map((a) => (
                  <button
                    key={a.character.id}
                    style={{ flex: 1 }}
                    className={actor.character.id === a.character.id ? 'active' : ''}
                    onClick={() => setActorId(a.character.id)}
                  >
                    {a.character.name}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                Auto-synced with 3D rig: {actor.character.proportion} · hair: {actor.character.hairStyle} · R-hand:{' '}
                {actor.character.rightHandProp ?? 'katana'} · L-hand: {actor.character.leftHandProp ?? 'none'}
              </div>
            </div>

            <div className="section">
              <div className="section-title">
                <span>2. Character Sheet Spec</span>
              </div>
              <div className="field-row">
                <label>Sheet Layout</label>
                <select
                  value={sheetLayout}
                  onChange={(e) =>
                    setSheetLayout(e.target.value as 'turnaround_expressions' | 'three_view' | 'hero_key_art')
                  }
                >
                  <option value="turnaround_expressions">Full Turnaround + 4 Expressions (Settei)</option>
                  <option value="three_view">3-View Orthographic Turnaround</option>
                  <option value="hero_key_art">Hero Key Art Portrait</option>
                </select>
              </div>
              <div className="field-row">
                <label>Anime Style</label>
                <select
                  value={animeStyle}
                  onChange={(e) => setAnimeStyle(e.target.value)}
                  style={{ maxWidth: 265 }}
                >
                  {STYLE_PRESETS.map((s) => (
                    <option key={s} value={s}>
                      {s.slice(0, 48)}...
                    </option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                value={archetype}
                onChange={(e) => setArchetype(e.target.value)}
                placeholder="Archetype / Role"
              />
              <input
                type="text"
                value={hairDetails}
                onChange={(e) => setHairDetails(e.target.value)}
                placeholder="Hair, face & eye details"
              />
              <input
                type="text"
                value={outfitDetails}
                onChange={(e) => setOutfitDetails(e.target.value)}
                placeholder="Outfit, armor & accessories"
              />
            </div>

            <div className="section">
              <div className="section-title">
                <span>3. Generation Backend</span>
              </div>
              <div className="seg" style={{ width: '100%' }}>
                <button
                  style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                  className={mode === 'desktop' ? 'active' : ''}
                  onClick={() => setMode('desktop')}
                >
                  <Monitor size={12} /> Local ChatGPT Desktop
                </button>
                <button
                  style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                  className={mode === 'api' ? 'active' : ''}
                  onClick={() => setMode('api')}
                >
                  <Cpu size={12} /> ChatGPT API
                </button>
              </div>

              {mode === 'desktop' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button className="btn primary" style={{ justifyContent: 'center', padding: '8px 10px' }} onClick={handleCopyAndLaunchDesktop}>
                    {copied ? <Check size={13} /> : <ExternalLink size={13} />}
                    {copied ? 'Prompt Copied — Opening ChatGPT Desktop...' : 'Copy Prompt & Open ChatGPT Desktop App'}
                  </button>

                  <label
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) void handleImportFile(file);
                    }}
                    style={{
                      border: '1.5px dashed rgba(56, 189, 248, 0.45)',
                      borderRadius: 6,
                      padding: '14px 10px',
                      textAlign: 'center',
                      cursor: 'pointer',
                      background: 'rgba(56, 189, 248, 0.05)',
                      color: 'var(--text)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    <Upload size={16} color="var(--accent)" />
                    <span style={{ fontWeight: 600 }}>Drop PNG, Click to Upload, or Press Ctrl+V</span>
                    <span style={{ fontSize: 10, color: 'var(--muted)' }}>
                      Saves directly to assets/characters/ &amp; binds to Seedance @Image
                    </span>
                    <input
                      type="file"
                      accept="image/png,image/webp,image/jpeg"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void handleImportFile(file);
                      }}
                    />
                  </label>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div className="field-row">
                    <label>Model</label>
                    <select value={model} onChange={(e) => setModel(e.target.value)}>
                      <option value="gpt-image-2.6-sunburst">gpt-image-2.6 Sunburst (Latest)</option>
                      <option value="gpt-image-2.6-flare">gpt-image-2.6 Flare</option>
                      <option value="gpt-image-2">gpt-image-2</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    placeholder="Optional custom model slug override"
                  />
                  <div className="field-row">
                    <label>Size / Quality</label>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <select value={size} onChange={(e) => setSize(e.target.value as '1536x1024' | '1024x1024' | '1024x1536')}>
                        <option value="1536x1024">1536×1024 (Sheet)</option>
                        <option value="1024x1024">1024×1024</option>
                        <option value="1024x1536">1024×1536 (Tall)</option>
                      </select>
                      <select value={quality} onChange={(e) => setQuality(e.target.value as 'high' | 'medium' | 'low')}>
                        <option value="high">High</option>
                        <option value="medium">Medium</option>
                        <option value="low">Low</option>
                      </select>
                    </div>
                  </div>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="OPENAI_API_KEY (or leave blank to use server env)"
                    style={{
                      background: 'var(--bg)',
                      color: 'var(--text)',
                      border: '1px solid var(--border)',
                      borderRadius: 4,
                      padding: '4px 6px',
                      fontSize: 11,
                    }}
                  />
                  <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="Optional Base URL (default: https://api.openai.com/v1)"
                  />
                  <button
                    className="btn primary"
                    disabled={busy}
                    style={{ justifyContent: 'center', padding: '8px 10px' }}
                    onClick={handleGenerateViaApi}
                  >
                    {busy ? <Loader2 size={13} /> : <Sparkles size={13} />}
                    {busy ? 'Generating Sheet...' : `Generate with ${customModel.trim() || model}`}
                  </button>
                </div>
              )}

              {statusMsg && (
                <div style={{ fontSize: 10.5, color: '#34d399', background: 'rgba(16,185,129,0.12)', padding: '6px 8px', borderRadius: 4 }}>
                  {statusMsg}
                </div>
              )}
              {errorMsg && (
                <div style={{ fontSize: 10.5, color: '#fca5a5', background: 'rgba(244,63,94,0.14)', padding: '6px 8px', borderRadius: 4 }}>
                  {errorMsg}
                </div>
              )}
            </div>
          </div>

          {/* Right: Live Prompt + Generated Character Sheets Gallery */}
          <div style={{ padding: 14, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="section">
              <div className="section-title">
                <span>Compiled Production Sheet Prompt</span>
                <button
                  className="btn"
                  style={{ padding: '2px 7px' }}
                  onClick={() => {
                    navigator.clipboard.writeText(compiledPrompt);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1400);
                  }}
                >
                  {copied ? <Check size={11} /> : <Copy size={11} />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <textarea
                value={compiledPrompt}
                onChange={(e) => setCompiledPrompt(e.target.value)}
                rows={6}
                style={{
                  width: '100%',
                  background: 'var(--bg)',
                  color: '#cbd5e1',
                  border: '1px solid var(--border)',
                  borderRadius: 5,
                  padding: 8,
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: 10.5,
                  resize: 'vertical',
                }}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={refinementNote}
                  onChange={(e) => setRefinementNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyRefinement(refinementNote);
                  }}
                  placeholder="Refine design (e.g., add eye scar, longer tattered scarf, glowing blade runes)..."
                  style={{ flex: 1 }}
                />
                <button className="btn primary" onClick={() => applyRefinement(refinementNote)}>
                  Refine Prompt
                </button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {[
                  'add sharp battle scar over left eye',
                  'longer tattered crimson scarf',
                  'heavier black sumi-e ink outlines',
                  'glowing energy edge on weapon',
                  'more intense anime eye highlights',
                ].map((chip) => (
                  <button
                    key={chip}
                    className="btn"
                    style={{ fontSize: 9.5, padding: '2px 6px' }}
                    onClick={() => applyRefinement(chip)}
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </div>

            <div className="section" style={{ flex: 1 }}>
              <div className="section-title">
                <span>Saved Character Reference Sheets ({sheets.length})</span>
                <span style={{ color: 'var(--accent)' }}>Auto-bound to Seedance @Image</span>
              </div>

              {sheets.length === 0 ? (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--muted)',
                    padding: 32,
                    textAlign: 'center',
                  }}
                >
                  No character sheets yet. Generate one with GPT Image 2.6 API or copy the prompt into your local ChatGPT Desktop app and press Ctrl+V here!
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
                  {sheets.map((s) => (
                    <div
                      key={s.id}
                      style={{
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        overflow: 'hidden',
                        display: 'flex',
                        flexDirection: 'column',
                      }}
                    >
                      <img
                        src={s.imageUrl}
                        alt={s.name}
                        style={{ width: '100%', height: 175, objectFit: 'cover', background: '#090c12' }}
                      />
                      <div style={{ padding: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 11.5 }}>{s.name}</div>
                          <div style={{ fontSize: 9.5, color: 'var(--muted)' }}>
                            {s.actorId} · {s.model}
                          </div>
                        </div>
                        <button className="btn danger" style={{ padding: '3px 6px' }} onClick={() => handleDeleteSheet(s.id)}>
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
