import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Loader2, Lock, Plus, Save, Send, Sparkles, Trash2, Unlock, Upload } from 'lucide-react';
import { PROP_LIBRARY } from '../core/props';
import { DEFAULT_SHOT_ID, trpc } from '../core/sqliteClient';
import { IMAGE_MODELS, IMAGE_QUALITIES, SHEET_SIZES, type StudioDefaults } from '../core/studioSettings';
import { HairProxyStyle, PropId, ProportionPreset } from '../core/types';
import { CharacterList } from './CharacterList';
import { useFromSeries } from './seriesContext';
import { SheetFace } from './cast/SheetFace';
import {
  AreaField,
  Avatar,
  ConfirmQuestion,
  Fold,
  SelectField,
  StatusLine,
  Swatch,
  TextField,
  lookOf,
  useConfirm,
  useFileDrop,
} from './cast/parts';
import { refreshPortraits } from './Portrait';
import { currentRoute, href as pageHref } from './router';
import { Workspace } from './Workspace';
import './cast.css';
import { createClientLogger } from '../core/clientLog';

const log = createClientLogger('cast');

export type ConceptViewSlot =
  | 'main_portrait'
  | 'front_full'
  | 'action_pose'
  | 'side_back'
  | 'expressions';

export interface CharacterConceptItem {
  id: string;
  characterId: string;
  viewSlot: ConceptViewSlot;
  prompt: string;
  imageUrl: string;
  filePath: string;
  approved: boolean;
  createdAt: number;
}

/** `label` is written into the sheet prompt, so it stays as it was; `name` and `short` are what people read. */
const VIEW_SLOTS: { id: ConceptViewSlot; label: string; name: string; short: string }[] = [
  { id: 'main_portrait', label: 'Main Portrait', name: 'Portrait', short: 'Portrait' },
  { id: 'front_full', label: 'Full Body Front', name: 'Front view', short: 'Front' },
  { id: 'action_pose', label: '3/4 Action Pose', name: 'Action pose', short: 'Action' },
  { id: 'side_back', label: 'Side / Back', name: 'Side and back', short: 'Side and back' },
  { id: 'expressions', label: 'Expressions', name: 'Expressions', short: 'Expressions' },
];

const slotName = (id: ConceptViewSlot) => VIEW_SLOTS.find((v) => v.id === id)?.name ?? id;

export interface RosterCharacterItem {
  /** The series the character belongs to (another one when shared in from a shared universe). */
  seriesId?: string;
  id: string;
  name: string;
  archetype: string;
  personality: string;
  combatStyle: string;
  hairDetails: string;
  outfitDetails: string;
  motifs: string;
  animeStyle: string;
  proportion: ProportionPreset;
  hairStyle: HairProxyStyle;
  rightHandProp: PropId;
  leftHandProp: PropId;
  showCloak: boolean;
  skinHex: string;
  hairHex: string;
  outfitPrimaryHex: string;
  outfitSecondaryHex: string;
  accentHex: string;
  locked: boolean;
  sheetUrl: string | null;
  updatedAt: number;
  /** The ticked main portrait picture, if there is one. Read-only here: the server works it out. */
  portraitUrl?: string | null;
  /** Where the face is on the sheet, set with "Choose the face". */
  portraitCrop?: { x: number; y: number; size: number } | null;
}

interface CharacterCreatorPageProps {
  active: boolean;
  onAddedToStage: () => void;
}

const STYLE_PRESETS = [
  'High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading',
  'Classic 90s hand-painted cel anime, Cowboy Bebop / Samurai Champloo film grain',
  'Studio Trigger / Gainax bold geometric shapes, dramatic ink shadows, vibrant highlights',
  'Lush anime feature film aesthetic, soft painterly lighting, crisp dark linework',
];

/** The presets are written for the image model. These are the same four, named for a person choosing. */
const STYLE_NAMES = [
  'Theatrical shonen with sharp cel shading',
  'Nineties hand-painted cel with film grain',
  'Bold shapes, ink shadows and vivid highlights',
  'Feature film with soft painterly light',
];

const PROPORTIONS: Array<{ value: ProportionPreset; label: string }> = [
  { value: 'shonen', label: 'Shonen, 7 heads tall' },
  { value: 'seinen', label: 'Seinen, 7.5 heads tall' },
  { value: 'shojo', label: 'Shojo, 6.5 heads tall' },
  { value: 'chibi', label: 'Chibi, 3.5 heads tall' },
  { value: 'child', label: 'Child, 5.5 heads tall' },
];

const HAIR_SHAPES: Array<{ value: HairProxyStyle; label: string }> = [
  { value: 'spiky', label: 'Spiky' },
  { value: 'long', label: 'Long' },
  { value: 'ponytail', label: 'Ponytail' },
  { value: 'none', label: 'None' },
];

/** Prop names as a sentence would have them: "Tactical knife or tanto", not "Tactical Knife / Tanto". */
const HAND_PROPS: Array<{ value: PropId; label: string }> = PROP_LIBRARY.map((p) => {
  const plain = p.name.replace(/\s*\/\s*/g, ' or ').toLowerCase();
  return { value: p.id, label: plain.charAt(0).toUpperCase() + plain.slice(1) };
});

const PALETTE = [
  ['skinHex', 'Skin'],
  ['hairHex', 'Hair'],
  ['outfitPrimaryHex', 'Top'],
  ['outfitSecondaryHex', 'Legs'],
  ['accentHex', 'Accent'],
] as const;

type SheetLayout = 'turnaround_expressions' | 'three_view' | 'hero_key_art';

const SHEET_LAYOUTS: Array<{ value: SheetLayout; label: string }> = [
  { value: 'turnaround_expressions', label: 'Turnaround with expressions' },
  { value: 'three_view', label: 'Three-view turnaround' },
  { value: 'hero_key_art', label: 'Hero key art' },
];

/** Where the last message belongs, so it appears beside the controls that caused it. */
type Area = 'profile' | 'concept' | 'sheet';

const reasonOf = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).trim().replace(/[.!\s]+$/, '') || 'no reason was given';

const when = (time: number) =>
  new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function createBlankCharacter(count: number): RosterCharacterItem {
  const slug = `char-${Date.now().toString(36)}`;
  return {
    id: slug,
    name: `New character ${count + 1}`,
    archetype: 'Original anime fighter / protagonist',
    personality: 'Determined, sharp instincts, calm under pressure.',
    combatStyle: 'High-speed close-quarters strikes with explosive anime bursts.',
    hairDetails: 'Expressive anime hairstyle, sharp eyes, distinct silhouette.',
    outfitDetails: 'Layered modern anime jacket, tactical belts, stylized boots.',
    motifs: 'Dramatic wind-swept silhouette, crisp sakuga impact frames.',
    animeStyle: STYLE_PRESETS[0],
    proportion: 'shonen',
    hairStyle: 'spiky',
    rightHandProp: 'katana',
    leftHandProp: 'none',
    showCloak: true,
    skinHex: '#f6d5be',
    hairHex: '#1e293b',
    outfitPrimaryHex: '#3b82f6',
    outfitSecondaryHex: '#0f172a',
    accentHex: '#f59e0b',
    locked: false,
    sheetUrl: null,
    updatedAt: Date.now(),
  };
}

export const CharacterCreatorPage: React.FC<CharacterCreatorPageProps> = ({ active, onAddedToStage }) => {
  const [roster, setRoster] = useState<RosterCharacterItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<RosterCharacterItem | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Concept pictures, and the record of which ones each reference sheet followed
  const [concepts, setConcepts] = useState<CharacterConceptItem[]>([]);
  const [sheetHistory, setSheetHistory] = useState<
    Array<{
      id: string;
      name: string;
      model: string;
      source: string;
      imageUrl: string;
      createdAt: number;
      evidenceConceptIds: string[];
    }>
  >([]);
  const [activeViewSlot, setActiveViewSlot] = useState<ConceptViewSlot>('main_portrait');
  const [viewPrompt, setViewPrompt] = useState('');
  const [pasteTarget, setPasteTarget] = useState<'concept' | 'sheet'>('concept');

  const [sheetLayout, setSheetLayout] = useState<SheetLayout>('turnaround_expressions');
  const [compiledPrompt, setCompiledPrompt] = useState('');
  const [refinementNote, setRefinementNote] = useState('');
  // Where a picture is made, and how, start from Settings; a change here holds for this visit only
  const [mode, setMode] = useState<StudioDefaults['imageMethod']>('desktop');
  const [model, setModel] = useState('gpt-image-2.6-sunburst');
  const [customModel, setCustomModel] = useState('');
  const [size, setSize] = useState<StudioDefaults['sheetSize']>('1536x1024');
  const [quality, setQuality] = useState<StudioDefaults['imageQuality']>('high');
  /** Whether the studio holds an OpenAI key; null until known. */
  const [hasOpenAIKey, setHasOpenAIKey] = useState<boolean | null>(null);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [msgArea, setMsgArea] = useState<Area>('profile');
  const [copied, setCopied] = useState(false);
  const [viewPromptOpen, setViewPromptOpen] = useState(false);

  const pageRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLElement>(null);
  const conceptRef = useRef<HTMLElement>(null);
  // A prompt brought back from the design history must survive the rebuild that a change of view triggers
  const keepViewPrompt = useRef(false);

  /** Scrolls this page, and only this page, until the element sits just under the pinned heading. */
  const bringIntoView = (el: HTMLElement | null) => {
    const page = pageRef.current;
    if (!el || !page) return;
    const head = page.querySelector<HTMLElement>('.cast-head');
    const pinned = head && getComputedStyle(head).position === 'sticky' ? head.offsetHeight : 0;
    const top = page.scrollTop + el.getBoundingClientRect().top - page.getBoundingClientRect().top - pinned - 12;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    page.scrollTo({ top: Math.max(0, top), behavior: calm ? 'auto' : 'smooth' });
  };

  const say = (area: Area, text: string) => {
    setMsgArea(area);
    setStatusMsg(text);
  };
  const fail = (area: Area, text: string) => {
    setMsgArea(area);
    setStatusMsg(null);
    setErrorMsg(text);
  };

  const loadRoster = async (selectId?: string) => {
    const list = await trpc.listRosterCharacters.query();
    setRoster(list);
    const targetId = selectId ?? (list.some((r) => r.id === selectedId) ? selectedId : list[0]?.id ?? '');
    setSelectedId(targetId);
    const found = list.find((r) => r.id === targetId) ?? null;
    setDraft(found ? { ...found } : null);
  };

  const loadConcepts = async (characterId: string) => {
    if (!characterId) {
      setConcepts([]);
      setSheetHistory([]);
      return;
    }
    const trail = await trpc.getCharacterEvidenceTrail.query({ characterId });
    setConcepts(trail.concepts);
    setSheetHistory(trail.sheets);
  };

  const openCast = async () => {
    setErrorMsg(null);
    try {
      const linked = currentRoute().query.get('person');
      await loadRoster(linked || undefined);
    } catch (err) {
      log.error('cast.load.failed', err);
      fail('profile', 'The cast could not be loaded. Check that the studio is running, then try again.');
    } finally {
      setLoaded(true);
    }
  };
  const [backstoryIds,setBackstoryIds]=useState<Record<string,string>>({});
  useEffect(()=>{
    let cancelled=false;
    if (active) trpc.worldBible.list.query().then(rows=>{
      if (!cancelled) setBackstoryIds(Object.fromEntries(rows.filter(e=>e.templateId==='figure' && e.fields.castId).map(e=>[e.fields.castId,e.id])));
    }).catch((err)=>{ log.warn('backstory.list.failed', undefined, err); });
    return ()=>{cancelled=true;};
  },[active]);

  useEffect(() => {
    void openCast();
  }, []);

  useEffect(() => {
    if (selectedId) void loadConcepts(selectedId).catch((err) => log.error('concepts.load.failed', err, { characterId: selectedId }));
  }, [selectedId]);

  const approvedConcepts = useMemo(() => concepts.filter((c) => c.approved), [concepts]);
  const slotConcepts = useMemo(
    () => concepts.filter((c) => c.viewSlot === activeViewSlot),
    [concepts, activeViewSlot]
  );

  // Rebuild the prompt for the view being explored whenever the profile or the view changes
  useEffect(() => {
    if (!draft) return;
    if (keepViewPrompt.current) {
      keepViewPrompt.current = false;
      return;
    }
    let active = true;
    trpc.buildConceptViewPrompt
      .query({
        viewSlot: activeViewSlot,
        name: draft.name,
        archetype: draft.archetype,
        hairDetails: draft.hairDetails,
        outfitDetails: draft.outfitDetails,
        animeStyle: draft.animeStyle,
        proportion: draft.proportion,
        hairStyle: draft.hairStyle,
        rightHandProp: draft.rightHandProp,
        leftHandProp: draft.leftHandProp,
        showCloak: draft.showCloak,
        palette: {
          skin: draft.skinHex,
          hair: draft.hairHex,
          outfitPrimary: draft.outfitPrimaryHex,
          outfitSecondary: draft.outfitSecondaryHex,
          accent: draft.accentHex,
        },
      })
      .then((res) => {
        if (active) setViewPrompt(res.prompt);
      })
      .catch((err) => log.warn('viewPrompt.build.failed', { characterId: draft.id, viewSlot: activeViewSlot }, err));
    return () => {
      active = false;
    };
  }, [draft, activeViewSlot]);

  // Rebuild the reference sheet prompt, and list every chosen concept picture at the top of it
  useEffect(() => {
    if (!draft) return;
    let active = true;
    trpc.buildCharacterPrompt
      .query({
        name: draft.name,
        archetype: draft.archetype,
        hairDetails: draft.hairDetails,
        outfitDetails: draft.outfitDetails,
        animeStyle: draft.animeStyle,
        sheetLayout,
        proportion: draft.proportion,
        hairStyle: draft.hairStyle,
        rightHandProp: draft.rightHandProp,
        leftHandProp: draft.leftHandProp,
        showCloak: draft.showCloak,
        palette: {
          skin: draft.skinHex,
          hair: draft.hairHex,
          outfitPrimary: draft.outfitPrimaryHex,
          outfitSecondary: draft.outfitSecondaryHex,
          accent: draft.accentHex,
        },
      })
      .then((res) => {
        if (!active) return;
        if (approvedConcepts.length > 0) {
          const refLines = approvedConcepts
            .map((c, idx) => {
              const slotLabel = VIEW_SLOTS.find((v) => v.id === c.viewSlot)?.label ?? c.viewSlot;
              const promptSnippet = c.prompt.replace(/\s+/g, ' ').slice(0, 140);
              return `@Ref${idx + 1} [${slotLabel}] (${c.imageUrl.split('/').pop()}): ${promptSnippet}`;
            })
            .join('\n');
          setCompiledPrompt(
            `CHECKMARKED DESIGN TIMELINE REFERENCES (strictly synthesize the final reference sheet from these approved designs):\n${refLines}\n\n${res.prompt}`
          );
        } else {
          setCompiledPrompt(res.prompt);
        }
      })
      .catch((err) => log.warn('sheetPrompt.build.failed', { characterId: draft.id }, err));
    return () => {
      active = false;
    };
  }, [draft, sheetLayout, approvedConcepts]);

  // Ctrl+V: an image on the clipboard goes to the concept view or the reference sheet, whichever was used last
  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      if (!draft) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            if (pasteTarget === 'concept') {
              void handleImportConceptFile(file);
            } else {
              void handleImportFile(file);
            }
          }
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [active, draft, compiledPrompt, viewPrompt, activeViewSlot, pasteTarget]);

  // A character shared in from another series says so, in place of their role
  const fromSeries = useFromSeries();
  const listItems = useMemo(
    () => roster.map((r) => ({ id: r.id, name: r.name, subtitle: fromSeries(r.seriesId) ?? r.archetype, locked: r.locked })),
    [roster, fromSeries]
  );

  const modelInUse = customModel.trim() || model;

  useEffect(() => {
    let live = true;
    void trpc.studioSettings
      .query()
      .then(({ defaults }) => {
        if (!live) return;
        setMode(defaults.imageMethod);
        const known = IMAGE_MODELS.some((m) => m.id === defaults.imageModel);
        setModel(known ? defaults.imageModel : IMAGE_MODELS[0].id);
        setCustomModel(known ? '' : defaults.imageModel);
        setSize(defaults.sheetSize);
        setQuality(defaults.imageQuality);
      })
      .catch((err) => log.error('settings.load.failed', err));
    void trpc.serviceKeys.status
      .query({ service: 'openai' })
      .then((status) => live && setHasOpenAIKey(status.connected))
      .catch((err) => log.warn('serviceKeys.status.failed', { service: 'openai' }, err));
    return () => {
      live = false;
    };
  }, []);

  const readImage = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('The file could not be read'));
      reader.readAsDataURL(file);
    });

  /** Puts a prompt on the clipboard. The browser can refuse, so say what to do instead when it does. */
  const copyPrompt = async (area: Area, text: string, ms: number) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (err) {
      log.warn('clipboard.copy.failed', { area }, err);
      fail(area, 'The browser did not allow copying. Click anywhere on this page and try again, or open the prompt below and copy it by hand.');
      return false;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), ms);
    return true;
  };

  const handleCopyViewAndOpenDesktop = async () => {
    if (!draft) return;
    setPasteTarget('concept');
    setErrorMsg(null);
    if (!(await copyPrompt('concept', viewPrompt, 1600))) return;
    try {
      await trpc.launchChatGPTDesktop.mutate();
      log.info('chatgpt.opened', { area: 'concept', characterId: draft.id, viewSlot: activeViewSlot });
      say(
        'concept',
        `Prompt copied and ChatGPT opened. When the picture is ready, paste it here with Ctrl+V or drop it in, and it joins ${slotName(activeViewSlot).toLowerCase()}.`
      );
    } catch (err) {
      log.error('chatgpt.open.failed', err, { area: 'concept', characterId: draft.id });
      fail('concept', `The prompt is copied, but ChatGPT could not be opened: ${reasonOf(err)}. Open it yourself and paste the prompt in.`);
    }
  };

  const handleGenerateConceptApi = async () => {
    if (!draft) return;
    setBusy(true);
    setErrorMsg(null);
    const label = slotName(activeViewSlot).toLowerCase();
    say('concept', `Making a picture for ${label}. This can take a minute.`);
    const size = activeViewSlot === 'front_full' ? '1024x1536' : '1024x1024';
    const details = { mode, characterId: draft.id, viewSlot: activeViewSlot, model: modelInUse, size, quality };
    log.info('generate.started', { kind: 'concept', ...details });
    try {
      await log.span('generate', { kind: 'concept', ...details }, () =>
        trpc.generateConceptView.mutate({
          characterId: draft.id,
          viewSlot: activeViewSlot,
          prompt: viewPrompt,
          model: modelInUse,
          size,
          quality,
        })
      );
      await loadConcepts(draft.id);
      void refreshPortraits();
      say('concept', `A new picture is in ${label}, already ticked for the reference sheet.`);
    } catch (err) {
      fail(
        'concept',
        `The picture could not be made: ${reasonOf(err)}. Check the generation settings under Reference sheet, then try again.`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleImportConceptFile = async (file: File) => {
    if (!draft) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const dataUrl = await readImage(file);
      await trpc.importConceptView.mutate({
        characterId: draft.id,
        viewSlot: activeViewSlot,
        prompt: viewPrompt,
        dataUrl,
      });
      log.info('concept.imported', { characterId: draft.id, viewSlot: activeViewSlot, size: file.size });
      await loadConcepts(draft.id);
      void refreshPortraits();
      say('concept', `Picture added to ${slotName(activeViewSlot).toLowerCase()} and ticked for the reference sheet.`);
    } catch (err) {
      log.error('concept.import.failed', err, { characterId: draft.id, viewSlot: activeViewSlot, size: file.size });
      fail('concept',`The picture could not be added: ${reasonOf(err)}. Try a PNG, JPEG or WebP image.`);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleApproved = async (concept: CharacterConceptItem) => {
    try {
      await trpc.toggleConceptApproved.mutate({ id: concept.id, approved: !concept.approved });
      log.info('concept.approved', { id: concept.id, approved: !concept.approved });
      if (draft) await loadConcepts(draft.id);
      void refreshPortraits();
    } catch (err) {
      log.error('concept.approve.failed', err, { id: concept.id });
      fail('concept', `The tick could not be changed: ${reasonOf(err)}. Try again in a moment.`);
    }
  };

  const handleDeleteConcept = async (id: string) => {
    try {
      await trpc.deleteConceptView.mutate({ id });
      log.info('concept.deleted', { id });
      if (draft) await loadConcepts(draft.id);
      void refreshPortraits();
    } catch (err) {
      log.error('concept.delete.failed', err, { id });
      fail('concept', `The picture could not be removed: ${reasonOf(err)}. Try again in a moment.`);
    }
  };

  const handleSelect = (item: RosterCharacterItem) => {
    setSelectedId(item.id);
    setDraft({ ...item });
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleCreateNew = async () => {
    const fresh = createBlankCharacter(roster.length);
    setErrorMsg(null);
    try {
      await trpc.upsertRosterCharacter.mutate(fresh);
      log.info('character.created', { id: fresh.id });
      await loadRoster(fresh.id);
      void refreshPortraits();
      say('profile', 'New character added. Describe them, then add a reference sheet to lock their look.');
    } catch (err) {
      log.error('character.create.failed', err);
      fail('profile', `The character could not be added: ${reasonOf(err)}. Check that the studio is running, then try again.`);
    }
  };

  const handleSaveDraft = async (override?: Partial<RosterCharacterItem>) => {
    if (!draft) return;
    const next = { ...draft, ...override };
    setDraft(next);
    setErrorMsg(null);
    try {
      await trpc.upsertRosterCharacter.mutate(next);
      log.info('profile.saved', { id: next.id, unlocked: override?.locked === false });
      await loadRoster(next.id);
      void refreshPortraits();
      say('profile', override?.locked === false ? `${next.name} is unlocked. Edit the profile, then save.` : `Saved ${next.name}.`);
    } catch (err) {
      log.error('profile.save.failed', err, { id: next.id });
      fail('profile', `${next.name || 'This character'} could not be saved: ${reasonOf(err)}. Your edits are still here, so try again.`);
    }
  };

  const handleDelete = async (id: string) => {
    const name = roster.find((r) => r.id === id)?.name ?? 'The character';
    setErrorMsg(null);
    try {
      await trpc.deleteRosterCharacter.mutate({ id });
      log.info('character.deleted', { id });
      await loadRoster();
      void refreshPortraits();
      say('profile', `${name} was deleted.`);
    } catch (err) {
      log.error('character.delete.failed', err, { id });
      fail('profile', `${name} could not be deleted: ${reasonOf(err)}. Try again in a moment.`);
    }
  };

  const handleAddToStage = async () => {
    if (!draft) return;
    setErrorMsg(null);
    try {
      await trpc.upsertRosterCharacter.mutate(draft);
      const res = await trpc.addRosterCharacterToShot.mutate({
        characterId: draft.id,
        shotId: DEFAULT_SHOT_ID,
      });
      void refreshPortraits();
      log.info('character.staged', { id: draft.id, actorCount: res.actorCount });
      say('profile', `${draft.name} is in the shot, which now has ${countOf(res.actorCount, 'character', 'characters')}.`);
      onAddedToStage();
    } catch (err) {
      log.error('character.stage.failed', err, { id: draft.id });
      fail('profile', `${draft.name} could not be sent to the shot: ${reasonOf(err)}. Try again in a moment.`);
    }
  };

  const handleGenerateApi = async () => {
    if (!draft) return;
    setBusy(true);
    setErrorMsg(null);
    say('sheet', `Making the reference sheet for ${draft.name}. This can take a minute.`);
    try {
      await trpc.upsertRosterCharacter.mutate(draft);
      const details = { kind: 'sheet', mode, characterId: draft.id, model: modelInUse, size, quality };
      log.info('generate.started', details);
      await log.span('generate', details, () =>
        trpc.generateCharacterSheet.mutate({
          shotId: DEFAULT_SHOT_ID,
          actorId: draft.id,
          name: draft.name,
          prompt: compiledPrompt,
          model: modelInUse,
          size,
          quality,
        })
      );
      await loadRoster(draft.id);
      await loadConcepts(draft.id);
      void refreshPortraits();
      say('sheet', `${draft.name} is locked to the new reference sheet.`);
    } catch (err) {
      fail(
        'sheet',
        `The reference sheet could not be made: ${reasonOf(err)}. Check the generation settings below, then try again.`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyAndLaunchDesktop = async () => {
    if (!draft) return;
    setErrorMsg(null);
    try {
      await trpc.upsertRosterCharacter.mutate(draft);
      void refreshPortraits();
      if (!(await copyPrompt('sheet', compiledPrompt, 1800))) return;
      const res = await trpc.launchChatGPTDesktop.mutate();
      if (res.launched) log.info('chatgpt.opened', { area: 'sheet', characterId: draft.id });
      else log.warn('chatgpt.not-opened', { area: 'sheet', characterId: draft.id });
      say(
        'sheet',
        res.launched
          ? `Prompt copied and ChatGPT opened. Make the sheet there, then paste it here with Ctrl+V or drop it in to lock ${draft.name}.`
          : `Prompt copied, but ChatGPT did not open. Open it yourself, make the sheet, then paste it here with Ctrl+V or drop it in to lock ${draft.name}.`
      );
    } catch (err) {
      log.error('chatgpt.open.failed', err, { area: 'sheet', characterId: draft.id });
      fail('sheet', `ChatGPT could not be opened: ${reasonOf(err)}. Open it yourself, then copy the sheet prompt below and paste it in.`);
    }
  };

  const handleImportFile = async (file: File) => {
    if (!draft) return;
    setBusy(true);
    setErrorMsg(null);
    say('sheet', `Adding the reference sheet for ${draft.name}.`);
    try {
      await trpc.upsertRosterCharacter.mutate(draft);
      const dataUrl = await readImage(file);
      await trpc.importCharacterSheet.mutate({
        shotId: DEFAULT_SHOT_ID,
        actorId: draft.id,
        name: draft.name,
        prompt: compiledPrompt,
        model: `${modelInUse} (ChatGPT Desktop)`,
        dataUrl,
      });
      log.info('sheet.imported', { characterId: draft.id, model: modelInUse, size: file.size });
      await loadRoster(draft.id);
      await loadConcepts(draft.id);
      void refreshPortraits();
      say('sheet', `${draft.name} is locked to this reference sheet.`);
    } catch (err) {
      log.error('sheet.import.failed', err, { characterId: draft.id, size: file.size });
      fail('sheet', `The reference sheet could not be added: ${reasonOf(err)}. Try a PNG, JPEG or WebP image.`);
    } finally {
      setBusy(false);
    }
  };

  const applyRefinement = (note: string) => {
    const clean = note.trim();
    if (!clean) return;
    setCompiledPrompt((prev) => `${prev.trim()}\nRefinement: ${clean}.`);
    setRefinementNote('');
  };

  const handleCopySheetPrompt = async () => {
    await copyPrompt('sheet', compiledPrompt, 1400);
  };

  /** Bring an earlier picture's prompt back into the editor for its view. */
  const reusePrompt = (c: CharacterConceptItem) => {
    if (c.viewSlot !== activeViewSlot) keepViewPrompt.current = true;
    setActiveViewSlot(c.viewSlot);
    setViewPrompt(c.prompt);
    setViewPromptOpen(true);
    requestAnimationFrame(() => bringIntoView(conceptRef.current));
  };

  const chronologicalConcepts = useMemo(
    () => [...concepts].sort((a, b) => a.createdAt - b.createdAt),
    [concepts]
  );

  const conceptDrop = useFileDrop((file) => void handleImportConceptFile(file));
  const sheetDrop = useFileDrop((file) => void handleImportFile(file));
  const removal = useConfirm();
  const deletion = useConfirm();
  const rowDeletion = useConfirm();

  /** Delete from the foot of the profile: afterwards the page shows another character, from the top. */
  const handleDeleteFromProfile = async (id: string) => {
    await handleDelete(id);
    const page = pageRef.current;
    if (!page) return;
    page.scrollTo({ top: 0 });
    requestAnimationFrame(() => {
      page.querySelector<HTMLElement>('.character-list-picker, .character-list-item[aria-current]')?.focus({ preventScroll: true });
    });
  };

  const dismiss = () => setErrorMsg(null);
  const statusFor = (area: Area) => (
    <StatusLine
      busy={busy}
      message={msgArea === area ? statusMsg : null}
      error={msgArea === area ? errorMsg : null}
      onDismiss={dismiss}
    />
  );
  // In the profile heading the note sits beside the state, and a failure takes a row of its own
  const profileError = msgArea === 'profile' ? errorMsg : null;
  const profileNote = msgArea === 'profile' && !errorMsg ? statusMsg : null;

  const locked = draft?.locked ?? false;

  // Everything for making a sheet. A locked character already has one, so these fold away until wanted
  const sheetTools = (
    <>
      {approvedConcepts.length > 0 && (
        <div className="cast-refs">
          <p>
            The next sheet follows {countOf(approvedConcepts.length, 'ticked picture', 'ticked pictures')}
          </p>
          <ul>
            {approvedConcepts.map((c, idx) => (
              <li key={c.id}>
                <img src={c.imageUrl} alt="" />
                <span>
                  {idx + 1}. {VIEW_SLOTS.find((v) => v.id === c.viewSlot)?.short}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="cast-make">
        <SelectField label="Sheet layout" value={sheetLayout} options={SHEET_LAYOUTS} onChange={setSheetLayout} />
        <div className="field">
          <span id="cast-make-in">Make it in</span>
          <div className="seg" role="radiogroup" aria-labelledby="cast-make-in">
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'desktop'}
              className={mode === 'desktop' ? 'active' : ''}
              onClick={() => setMode('desktop')}
            >
              ChatGPT
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'api'}
              className={mode === 'api' ? 'active' : ''}
              onClick={() => setMode('api')}
            >
              This app
            </button>
          </div>
        </div>
      </div>

      {mode === 'desktop' ? (
        <div className="cast-buttons">
          <button type="button" className="btn primary" onClick={handleCopyAndLaunchDesktop}>
            <ExternalLink size={15} /> Copy prompt and open ChatGPT
          </button>
          <label className="btn cast-upload">
            <Upload size={15} /> Upload the sheet
            <input
              type="file"
              accept="image/png,image/webp,image/jpeg"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportFile(file);
              }}
            />
          </label>
          <span className="cast-hint">
            {pasteTarget === 'sheet'
              ? 'Ctrl+V pastes the finished sheet and locks the character'
              : 'Dropping the finished sheet here locks the character'}
          </span>
        </div>
      ) : (
        <>
          <div className="cast-buttons">
            <button type="button" className="btn primary" disabled={busy || hasOpenAIKey === false} onClick={handleGenerateApi}>
              {busy && msgArea === 'sheet' ? <Loader2 size={15} className="cast-spin" /> : <Sparkles size={15} />}
              {busy && msgArea === 'sheet' ? 'Making the sheet' : 'Generate sheet and lock'}
            </button>
            <span className="cast-hint">
              {hasOpenAIKey === false ? (
                <>
                  The studio has no OpenAI key yet. Add one in <a href={pageHref('settings')}>Settings</a>, or make the sheet in ChatGPT.
                </>
              ) : pasteTarget === 'sheet' ? (
                `Uses ${modelInUse}. Ctrl+V pastes a finished sheet instead`
              ) : (
                `Uses ${modelInUse}`
              )}
            </span>
          </div>
          <Fold summary="Generation settings">
            <div className="cast-fields">
              <label className="field">
                <span>Image model</span>
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  {IMAGE_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Another model, by name</span>
                <input
                  type="text"
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                  placeholder="Leave empty to use the one chosen"
                />
              </label>
              <label className="field">
                <span>Sheet size</span>
                <select value={size} onChange={(e) => setSize(e.target.value as StudioDefaults['sheetSize'])}>
                  {SHEET_SIZES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Quality</span>
                <select value={quality} onChange={(e) => setQuality(e.target.value as StudioDefaults['imageQuality'])}>
                  {IMAGE_QUALITIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="cast-hint cast-settings-note">
              These start from <a href={pageHref('settings')}>Settings</a>, where the OpenAI key and the defaults for every sheet are kept.
            </p>
          </Fold>
        </>
      )}
    </>
  );
  const styleOptions = STYLE_PRESETS.map((value, i) => ({ value, label: STYLE_NAMES[i] }));
  // A style written elsewhere (by the agent, say) is shown as it is rather than as the first preset
  if (draft && !STYLE_PRESETS.includes(draft.animeStyle)) {
    styleOptions.unshift({ value: draft.animeStyle, label: draft.animeStyle || 'Not chosen yet' });
  }

  return (
    <div className="cast" ref={pageRef}>
      <Workspace
        title="cast"
        actions={
          <div className="cast-actions">
            <button type="button" className={`btn${loaded && roster.length === 0 ? ' primary' : ''}`} onClick={handleCreateNew}>
              <Plus size={15} /> New character
            </button>
          </div>
        }
      >
        <div className="cast-layout">
          <CharacterList
            heading="Characters"
            count={roster.length > 0 ? roster.length : undefined}
            items={listItems}
            selectedId={selectedId}
            onSelect={(id) => {
              const item = roster.find((r) => r.id === id);
              if (item) handleSelect(item);
            }}
            searchable
            emptyText={loaded ? 'No characters yet.' : 'Loading the cast…'}
            renderMeta={(item) =>
              item.locked && (
                <span className="cast-list-lock" role="img" aria-label="Locked">
                  <Lock size={14} aria-hidden="true" />
                </span>
              )
            }
            // The last character cannot be deleted, as before
            renderAction={(item) =>
              roster.length > 1 && (
                <button
                  type="button"
                  className="icon-btn cast-bin"
                  aria-label={`Delete ${item.name.trim() || 'Unnamed character'}`}
                  data-tip="Delete"
                  data-tip-side="left"
                  data-confirm-opener={item.id}
                  onClick={() => rowDeletion.ask(item.id)}
                >
                  <Trash2 size={15} />
                </button>
              )
            }
            renderInstead={(item) =>
              rowDeletion.askingId === item.id && (
                <ConfirmQuestion
                  confirm={rowDeletion}
                  id={item.id}
                  question={`Delete ${item.name.trim() || 'Unnamed character'}?`}
                  yes="Delete"
                  busyLabel="Deleting"
                  onConfirm={() => handleDelete(item.id)}
                />
              )
            }
          />

          {!draft ? (
            <article className="cast-profile cast-profile-empty" ref={profileRef}>
              {loaded && roster.length === 0 && !errorMsg && (
                <>
                  <h2>No one in the cast yet</h2>
                  <p>
                    Add a character to describe who they are, choose their colours and build the reference sheet
                    that keeps their look the same in every shot.
                  </p>
                </>
              )}
              {!loaded && <p>Loading the cast…</p>}
              {statusFor('profile')}
              {loaded && errorMsg && roster.length === 0 && (
                <button type="button" className="btn" onClick={() => void openCast()}>
                  Try again
                </button>
              )}
            </article>
          ) : (
            <article className="cast-profile" ref={profileRef} aria-label={`${draft.name || 'Unnamed character'}, profile`}>
              <header className="cast-head">
                <Avatar character={draft} large />
                <div className="cast-head-text">
                  <h2>{draft.name.trim() || 'Unnamed character'}</h2>
                  {backstoryIds[draft.id] && <a className="bible-link" href={pageHref('story/backstories?person='+encodeURIComponent(backstoryIds[draft.id]))}>Open backstory</a>}
                  <div className="cast-head-meta">
                    {locked ? (
                      <p className="cast-state">
                        <Lock size={13} aria-hidden="true" /> Locked to the reference sheet
                      </p>
                    ) : (
                      <p className="cast-state cast-state-draft">Draft</p>
                    )}
                    <StatusLine busy={false} message={profileNote} error={null} onDismiss={dismiss} />
                  </div>
                </div>
                <div className="cast-head-actions">
                  {locked ? (
                    <button type="button" className="btn" onClick={() => handleSaveDraft({ locked: false })}>
                      <Unlock size={15} /> Unlock to edit
                    </button>
                  ) : (
                    <button type="button" className="btn primary" onClick={() => handleSaveDraft()}>
                      <Save size={15} /> Save changes
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn${locked ? ' primary' : ''}`}
                    data-tip={'Adds them to the current shot,\nor updates their look if they are already in it'}
                    data-tip-side="bottom"
                    data-tip-align="end"
                    onClick={handleAddToStage}
                  >
                    <Send size={15} /> Send to shot
                  </button>
                </div>
                {profileError && <StatusLine busy={false} message={null} error={profileError} onDismiss={dismiss} />}
              </header>

              <div className="cast-body">

                <section className="cast-section" aria-labelledby="cast-step-1">
                  <h3 id="cast-step-1">Profile</h3>
                  <div className="cast-fields">
                    <TextField
                      label="Name"
                      locked={locked}
                      value={draft.name}
                      onChange={(name) => setDraft({ ...draft, name })}
                    />
                    <TextField
                      label="Role"
                      locked={locked}
                      value={draft.archetype}
                      placeholder="Who they are in the story"
                      onChange={(archetype) => setDraft({ ...draft, archetype })}
                    />
                    <AreaField
                      label="Hair, eyes and face"
                      locked={locked}
                      value={draft.hairDetails}
                      placeholder="Hairstyle, eye shape, anything that makes the face theirs"
                      onChange={(hairDetails) => setDraft({ ...draft, hairDetails })}
                    />
                    <AreaField
                      label="Outfit and gear"
                      locked={locked}
                      value={draft.outfitDetails}
                      placeholder="What they wear and carry"
                      onChange={(outfitDetails) => setDraft({ ...draft, outfitDetails })}
                    />
                    <AreaField
                      label="Personality"
                      locked={locked}
                      value={draft.personality}
                      placeholder="How they think, speak and carry themselves"
                      onChange={(personality) => setDraft({ ...draft, personality })}
                    />
                    <AreaField
                      label="Fighting style"
                      locked={locked}
                      value={draft.combatStyle}
                      placeholder="How they move and what a fight with them looks like"
                      onChange={(combatStyle) => setDraft({ ...draft, combatStyle })}
                    />
                    <SelectField
                      label="Art style"
                      wide
                      locked={locked}
                      value={draft.animeStyle}
                      options={styleOptions}
                      onChange={(animeStyle) => setDraft({ ...draft, animeStyle })}
                    />
                  </div>
                </section>

                <section className="cast-section" aria-labelledby="cast-step-2">
                  <h3 id="cast-step-2">Stand-in and colours</h3>
                  <p className="cast-lede">How the simple figure that plays this character on the stage is built.</p>
                  <div className="cast-fields">
                    <SelectField
                      label="Proportions"
                      locked={locked}
                      value={draft.proportion}
                      options={PROPORTIONS}
                      onChange={(proportion) => setDraft({ ...draft, proportion })}
                    />
                    <SelectField
                      label="Hair shape"
                      locked={locked}
                      value={draft.hairStyle}
                      options={HAIR_SHAPES}
                      onChange={(hairStyle) => setDraft({ ...draft, hairStyle })}
                    />
                    <SelectField
                      label="Right hand"
                      locked={locked}
                      value={draft.rightHandProp}
                      options={HAND_PROPS}
                      onChange={(rightHandProp) => setDraft({ ...draft, rightHandProp })}
                    />
                    <SelectField
                      label="Left hand"
                      locked={locked}
                      value={draft.leftHandProp}
                      options={HAND_PROPS}
                      onChange={(leftHandProp) => setDraft({ ...draft, leftHandProp })}
                    />
                  </div>
                  {locked ? (
                    <p className="cast-cloak">{draft.showCloak ? 'Wears a cloak or cape' : 'No cloak or cape'}</p>
                  ) : (
                    <label className="check cast-cloak">
                      <input
                        type="checkbox"
                        checked={draft.showCloak}
                        onChange={(e) => setDraft({ ...draft, showCloak: e.target.checked })}
                      />
                      Wears a cloak or cape
                    </label>
                  )}
                  <div className="field" role="group" aria-labelledby="cast-colours">
                    <span id="cast-colours">Colours</span>
                    <div className="cast-palette">
                      {PALETTE.map(([key, label]) => (
                        <Swatch
                          key={key}
                          label={label}
                          locked={locked}
                          value={draft[key]}
                          onChange={(hex) => setDraft({ ...draft, [key]: hex })}
                        />
                      ))}
                    </div>
                  </div>
                </section>

                {/* Step 3: explore the look one view at a time, and tick the pictures the sheet should follow */}
                <section
                  className="cast-section"
                  aria-labelledby="cast-step-3"
                  ref={conceptRef}
                  onClick={() => setPasteTarget('concept')}
                  {...conceptDrop.bind}
                >
                  <div className="cast-section-head">
                    <h3 id="cast-step-3">Concept pictures</h3>
                    {concepts.length > 0 && <span>{approvedConcepts.length} ticked for the reference sheet</span>}
                  </div>
                  <p className="cast-lede">
                    Try the look one view at a time, then tick the pictures the reference sheet should follow.
                  </p>

                  <div className="seg cast-views" role="radiogroup" aria-label="View">
                    {VIEW_SLOTS.map((slot) => {
                      const count = concepts.filter((c) => c.viewSlot === slot.id).length;
                      const on = activeViewSlot === slot.id;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          aria-label={count > 0 ? `${slot.name}, ${countOf(count, 'picture', 'pictures')}` : slot.name}
                          className={on ? 'active' : ''}
                          onClick={() => setActiveViewSlot(slot.id)}
                        >
                          {slot.short}
                          {count > 0 && <small>{count}</small>}
                        </button>
                      );
                    })}
                  </div>

                  <div className="cast-drop" data-over={conceptDrop.over ? 'true' : undefined}>
                    {slotConcepts.length === 0 ? (
                      <p className="cast-empty">
                        No pictures for {slotName(activeViewSlot).toLowerCase()} yet. Make one with the buttons
                        below, or drop an image here.
                      </p>
                    ) : (
                      <ul className="cast-gallery">
                        {slotConcepts.map((c) => (
                          <li key={c.id} className="cast-shot" data-ticked={c.approved ? 'true' : undefined}>
                            <img src={c.imageUrl} alt={`${slotName(c.viewSlot)} concept, made ${when(c.createdAt)}`} />
                            {removal.askingId === c.id ? (
                              <ConfirmQuestion
                                confirm={removal}
                                id={c.id}
                                question="Remove this picture?"
                                yes="Remove"
                                busyLabel="Removing"
                                onConfirm={() => handleDeleteConcept(c.id)}
                              />
                            ) : (
                              <div className="cast-shot-foot">
                                <label className="check">
                                  <input type="checkbox" checked={c.approved} onChange={() => void handleToggleApproved(c)} />
                                  Use in sheet
                                </label>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  aria-label="Remove this picture"
                                  data-tip="Remove"
                                  data-tip-side="left"
                                  data-confirm-opener={c.id}
                                  onClick={() => removal.ask(c.id)}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {conceptDrop.over && (
                      <p className="cast-drop-note">Drop to add it to {slotName(activeViewSlot).toLowerCase()}</p>
                    )}
                  </div>

                  <div className="cast-buttons">
                    <button type="button" className="btn primary" onClick={handleCopyViewAndOpenDesktop}>
                      <ExternalLink size={15} /> Copy prompt and open ChatGPT
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      data-tip={`Makes the picture with ${modelInUse}`}
                      onClick={handleGenerateConceptApi}
                    >
                      {busy && msgArea === 'concept' ? <Loader2 size={15} className="cast-spin" /> : <Sparkles size={15} />}
                      {busy && msgArea === 'concept' ? 'Working' : 'Generate here'}
                    </button>
                    <label className="btn cast-upload">
                      <Upload size={15} /> Upload a picture
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleImportConceptFile(file);
                        }}
                      />
                    </label>
                    {pasteTarget === 'concept' && <span className="cast-hint">Ctrl+V pastes a picture into this view</span>}
                  </div>

                  {statusFor('concept')}

                  <Fold summary="Prompt for this view" open={viewPromptOpen} onToggle={setViewPromptOpen}>
                    <label className="field">
                      <span>
                        Written from the profile each time it changes. Edit it here to steer the next picture for{' '}
                        {slotName(activeViewSlot).toLowerCase()}.
                      </span>
                      <textarea className="cast-area cast-prompt" value={viewPrompt} onChange={(e) => setViewPrompt(e.target.value)} />
                    </label>
                  </Fold>
                </section>

                {/* Step 4: the reference sheet, which locks the character */}
                <section
                  className="cast-section"
                  aria-labelledby="cast-step-4"
                  onClick={() => setPasteTarget('sheet')}
                  {...(mode === 'desktop' ? sheetDrop.bind : {})}
                >
                  <div className="cast-section-head">
                    <h3 id="cast-step-4">Reference sheet</h3>
                    {locked && (
                      <span>
                        <Lock size={13} aria-hidden="true" /> Locked
                      </span>
                    )}
                  </div>

                  <div className="cast-drop" data-over={sheetDrop.over ? 'true' : undefined}>
                    <SheetFace
                      characterId={draft.id}
                      name={draft.name.trim() || 'This character'}
                      sheetUrl={draft.sheetUrl}
                      look={lookOf(draft)}
                      caption={
                        locked
                          ? 'Every shot draws this character from this sheet.'
                          : 'Unlocked for editing. Add a new sheet to lock the look again.'
                      }
                      empty={`No reference sheet yet, so ${draft.name.trim() || 'this character'} is still a draft. Adding one locks their look, and every shot then draws them the same way.`}
                    />
                    {sheetDrop.over && <p className="cast-drop-note">Drop to use it as the reference sheet</p>}
                  </div>

                  {locked ? <Fold summary="Make a new sheet">{sheetTools}</Fold> : sheetTools}

                  {statusFor('sheet')}

                  <Fold summary="Sheet prompt">
                    <label className="field">
                      <span>
                        Written from the profile, the layout and the ticked pictures. Edit it, or add a note below.
                      </span>
                      <textarea
                        className="cast-area cast-prompt"
                        value={compiledPrompt}
                        onChange={(e) => setCompiledPrompt(e.target.value)}
                      />
                    </label>
                    <div className="cast-note">
                      <label className="field">
                        <span>Note to add to the prompt</span>
                        <input
                          type="text"
                          value={refinementNote}
                          onChange={(e) => setRefinementNote(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') applyRefinement(refinementNote);
                          }}
                          placeholder="For example: longer coat, colder light"
                        />
                      </label>
                      <button type="button" className="btn" disabled={!refinementNote.trim()} onClick={() => applyRefinement(refinementNote)}>
                        Add note
                      </button>
                      <button type="button" className="btn btn-quiet" onClick={() => void handleCopySheetPrompt()}>
                        {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copied' : 'Copy prompt'}
                      </button>
                    </div>
                  </Fold>
                </section>

                <section className="cast-section cast-history" aria-labelledby="cast-history">
                  <div className="cast-section-head">
                    <h3 id="cast-history">Design history</h3>
                    <span>
                      {countOf(chronologicalConcepts.length, 'picture', 'pictures')},{' '}
                      {countOf(sheetHistory.length, 'reference sheet', 'reference sheets')}
                    </span>
                  </div>

                  {chronologicalConcepts.length === 0 && sheetHistory.length === 0 ? (
                    <p className="cast-lede">
                      Nothing yet. Each concept picture and reference sheet is kept here in the order it was made,
                      with the prompt behind it.
                    </p>
                  ) : (
                    <>
                      {chronologicalConcepts.length > 0 && (
                        <Fold summary={`Pictures, oldest first (${chronologicalConcepts.length})`}>
                          <ol className="cast-trail">
                            {chronologicalConcepts.map((c, idx) => {
                              const refNum = approvedConcepts.findIndex((a) => a.id === c.id) + 1;
                              return (
                                <li key={c.id} data-ticked={c.approved ? 'true' : undefined}>
                                  <img src={c.imageUrl} alt="" />
                                  <div className="cast-trail-text">
                                    <p className="cast-trail-title">
                                      <b>
                                        {idx + 1}. {slotName(c.viewSlot)}
                                      </b>
                                      <span>{when(c.createdAt)}</span>
                                    </p>
                                    <p className="cast-trail-prompt">{c.prompt || 'Added without a prompt.'}</p>
                                    <div className="cast-trail-actions">
                                      <label className="check">
                                        <input
                                          type="checkbox"
                                          checked={c.approved}
                                          onChange={() => void handleToggleApproved(c)}
                                        />
                                        {c.approved ? `Used in sheet, as picture ${refNum}` : 'Use in sheet'}
                                      </label>
                                      <button
                                        type="button"
                                        className="btn btn-quiet"
                                        data-tip="Puts this prompt back in the editor for its view"
                                        data-tip-align="end"
                                        onClick={() => reusePrompt(c)}
                                      >
                                        Reuse prompt
                                      </button>
                                    </div>
                                  </div>
                                </li>
                              );
                            })}
                          </ol>
                        </Fold>
                      )}

                      {sheetHistory.length > 0 && (
                        <Fold summary={`Reference sheets (${sheetHistory.length})`}>
                          <ol className="cast-trail">
                            {sheetHistory.map((sh) => (
                              <li key={sh.id}>
                                <img src={sh.imageUrl} alt="" />
                                <div className="cast-trail-text">
                                  <p className="cast-trail-title">
                                    <b>{when(sh.createdAt)}</b>
                                    <span>Made with {sh.model}</span>
                                  </p>
                                  {sh.evidenceConceptIds.length > 0 ? (
                                    <p className="cast-trail-prompt">
                                      Follows {countOf(sh.evidenceConceptIds.length, 'ticked picture', 'ticked pictures')}.
                                    </p>
                                  ) : (
                                    <p className="cast-trail-prompt cast-trail-warn">
                                      Not tied to any concept pictures. To record what a sheet was based on, tick
                                      pictures under Concept pictures and make the sheet again.
                                    </p>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ol>
                        </Fold>
                      )}
                    </>
                  )}
                </section>

                {/* Shown where the roster rows carry no bin: on touch and in a narrow window */}
                {roster.length > 1 && roster.some((r) => r.id === draft.id) && (
                  <footer className="cast-foot">
                    {deletion.askingId === `foot:${draft.id}` ? (
                      <ConfirmQuestion
                        confirm={deletion}
                        id={`foot:${draft.id}`}
                        question={`Delete ${draft.name.trim() || 'this character'}?`}
                        yes="Delete"
                        busyLabel="Deleting"
                        onConfirm={() => handleDeleteFromProfile(draft.id)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="btn danger"
                        data-confirm-opener={`foot:${draft.id}`}
                        onClick={() => deletion.ask(`foot:${draft.id}`)}
                      >
                        <Trash2 size={15} /> Delete character
                      </button>
                    )}
                  </footer>
                )}
              </div>
            </article>
          )}
        </div>
      </Workspace>
    </div>
  );
};
