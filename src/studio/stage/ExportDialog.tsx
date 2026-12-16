import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Check, Copy, Download, Film, ImagePlus, Loader2, Sparkles, X } from 'lucide-react';
import { compileSeedancePrompt, type SeedancePictures, type SpokenLine } from '../../core/compiler';
import { estimateVideoCostUsd, formatUsd } from '../../core/videoPricing';
import { createClientLogger } from '../../core/clientLog';
import { DEFAULT_SHOT_ID, trpc } from '../../core/sqliteClient';
import type { CameraCut, RenderPassMode, SeedanceTier, ShotState } from '../../core/types';
import { timeAgo } from './Activity';
import { formatTimecode, Playhead } from './playhead';
import { Segmented } from './Popover';
import { SHOT_AUDIO_CHANGED } from './useShotSound';
import { href as pageHref } from '../router';

const log = createClientLogger('export');

type VideoBackendId =
  | 'kling-4.5-i2v'
  | 'kling-4.5-t2v'
  | 'kling-4.0-r2v'
  | 'kling-4.0-flash-r2v'
  | 'seedance-2.0'
  | 'seedance-2.0-fast'
  | 'seedance-2.5-us'
  | 'seedance-2.5-flash'
  | 'minimax-h3-local';

interface ExportedBundle {
  bundleId: string;
  guidePath: string;
  guideUrl: string;
  firstFrameUrl: string;
  frameCount: number;
  fps: number;
  durationSec: number;
}

interface VideoRenderItem {
  id: string;
  shotId: string;
  backend: string;
  status: string;
  prompt: string;
  guideUrl: string;
  guidePath: string;
  outputUrl: string | null;
  outputPath: string | null;
  workflowPath: string | null;
  draftId: string | null;
  resolution: string;
  durationSec: number;
  estimatedCostUsd?: number;
  actualCostUsd?: number | null;
  createdAt: number;
}

interface ExportDialogProps {
  open: boolean;
  shot: ShotState;
  playhead: Playhead;
  onClose: () => void;
  onPatchShot: (patch: Partial<ShotState>) => void;
  onSaveFrame: () => void;
  onCaptureFrames: (opts: {
    startSec: number;
    endSec: number;
    fps: number;
    passMode?: RenderPassMode;
    onProgress?: (done: number, total: number) => void;
  }) => Promise<string[]>;
  /** One background plate per camera angle in a time range (characters hidden). */
  onCapturePlates: (opts: {
    startSec: number;
    endSec: number;
    passMode?: RenderPassMode;
  }) => Promise<Array<{ cut: CameraCut; frameTime: number; dataUrl: string }>>;
}

const BACKENDS: Array<{ value: VideoBackendId; label: string }> = [
  { value: 'kling-4.5-i2v', label: 'Kling 4.5 Preview (Image to Video), on fal.ai' },
  { value: 'kling-4.5-t2v', label: 'Kling 4.5 Preview (Text to Video), on fal.ai' },
  { value: 'kling-4.0-r2v', label: 'Kling 4.0 Reference to Video (V2V), on fal.ai' },
  { value: 'kling-4.0-flash-r2v', label: 'Kling 4.0 Flash Reference to Video (V2V), on fal.ai' },
  { value: 'seedance-2.5-us', label: 'Seedance 2.5, on fal.ai' },
  { value: 'seedance-2.5-flash', label: 'Seedance 2.5 Flash, for drafts, on fal.ai' },
  { value: 'seedance-2.0', label: 'Seedance 2.0, on fal.ai' },
  { value: 'seedance-2.0-fast', label: 'Seedance 2.0 Fast, on fal.ai' },
  { value: 'minimax-h3-local', label: 'MiniMax H3, on this computer' },
];

const canPromoteDraft = (r: VideoRenderItem): boolean =>
  r.status === 'completed' &&
  Boolean(r.draftId) &&
  (r.draftId!.startsWith('fala1_') || (r.backend.startsWith('kling-4.5-') && r.resolution === '480p'));

const backendName = (id: string) => BACKENDS.find((b) => b.value === id)?.label.split(',')[0] ?? id;

/** How a take ended, as the server recorded it, in a word a person would use. */
const takeStatus = (status: string) =>
  ({ completed: 'Finished', succeeded: 'Finished', done: 'Finished', failed: 'Did not finish', error: 'Did not finish', queued: 'Waiting', pending: 'Waiting', running: 'In progress', exported: 'Guide video only' })[
    status.toLowerCase()
  ] ?? status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, ' ');

/** "<upload:kuro_sheet.png>" → "kuro_sheet.png" */
const fileName = (ref: string) => ref.replace(/^<upload:/, '').replace(/>$/, '');

/** Export Screening MP4 via FFmpeg and feed it to MiniMax H3 Ref2VA (local) or Seedance (fal.ai) to generate anime. */
export const ExportDialog: React.FC<ExportDialogProps> = ({
  open,
  shot,
  playhead,
  onClose,
  onPatchShot,
  onSaveFrame,
  onCaptureFrames,
  onCapturePlates,
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState<'prompt' | 'json' | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [frameTime, setFrameTime] = useState(playhead.time);
  const [partTime, setPartTime] = useState(playhead.time);

  // Step 1: Screening MP4 export state
  const [passName, setPassName] = useState<'guide' | 'flat' | 'depth' | 'mask'>('flat');
  const [includeDryDialogue, setIncludeDryDialogue] = useState(true);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportedBundle, setExportedBundle] = useState<ExportedBundle | null>(null);
  /** The depth and matte passes rendered for the same part, sent with the guide when the shot asks for them. */
  const [passBundles, setPassBundles] = useState<{ depth?: ExportedBundle; mask?: ExportedBundle }>({});
  /** The shot's spoken lines: quoted in the prompt, and never split between parts. */
  const [lines, setLines] = useState<SpokenLine[]>([]);

  // Step 2: Anime video generation state — always default to 480p drafts until production-ready
  const [backend, setBackend] = useState<VideoBackendId>('seedance-2.5-us');
  const [resolution, setResolution] = useState<'480p' | '720p' | '1080p'>('480p');
  const [videoFrames, setVideoFrames] = useState<number>(362);
  const [steps, setSteps] = useState<number>(8);
  const [localH3Ready, setLocalH3Ready] = useState<boolean>(false);
  const [sheetRefs, setSheetRefs] = useState<Array<{ id: string; kind: 'character' | 'environment' | 'background'; label: string; imageUrl: string; actorId?: string }>>([]);
  /** The pictures the server will send with this part, so the prompt's @Image numbers match; null until known. */
  const [pictures, setPictures] = useState<SeedancePictures | null>(null);
  const [extraRefs, setExtraRefs] = useState<Array<{ id: string; name: string; dataUrl: string }>>([]);
  const refInputRef = useRef<HTMLInputElement>(null);
  const [comfyUrl, setComfyUrl] = useState('http://127.0.0.1:8188');
  /** Whether the studio holds a fal.ai key (kept in Settings); null until known. */
  const [falReady, setFalReady] = useState<boolean | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [latestRender, setLatestRender] = useState<VideoRenderItem | null>(null);
  const [renders, setRenders] = useState<VideoRenderItem[]>([]);

  // The model and size start from Settings, and the fal.ai key lives there too
  useEffect(() => {
    let live = true;
    void trpc.studioSettings
      .query()
      .then(({ defaults }) => {
        if (!live) return;
        const model = BACKENDS.find((b) => b.value === defaults.videoModel);
        if (model) setBackend(model.value);
        setResolution(defaults.videoResolution);
      })
      .catch((err) => log.warn('settings.load.failed', undefined, err));
    void trpc.serviceKeys.status
      .query({ service: 'fal' })
      .then((status) => live && setFalReady(status.connected))
      .catch((err) => log.warn('fal.status.failed', undefined, err));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const read = () =>
      void trpc.listAudioTracks
        .query({ shotId: DEFAULT_SHOT_ID })
        .then((tracks) => {
          if (!live) return;
          setLines(
            tracks
              .filter((t) => t.kind === 'dialogue' && t.durationSec > 0)
              .map((t) => ({ start: t.startTime, end: t.startTime + t.durationSec, characterId: t.characterId, text: t.textOrPrompt }))
          );
        })
        .catch((err) => log.warn('lines.load.failed', undefined, err));
    read();
    window.addEventListener(SHOT_AUDIO_CHANGED, read);
    return () => {
      live = false;
      window.removeEventListener(SHOT_AUDIO_CHANGED, read);
    };
  }, [open]);

  const loadRenders = async () => {
    try {
      const [list, h3, refs] = await Promise.all([
        trpc.listVideoRenders.query({ shotId: DEFAULT_SHOT_ID }),
        trpc.localH3Status.query().catch((err) => {
          log.warn('h3.status.failed', undefined, err);
          return { ready: false };
        }),
        trpc.listShotReferenceImages.query({ shotId: DEFAULT_SHOT_ID, segmentStart: partRef.current.start, segmentEnd: partRef.current.end }).catch((err) => {
          log.warn('reference.list.failed', undefined, err);
          return null;
        }),
      ]);
      setRenders(list as VideoRenderItem[]);
      setLocalH3Ready(Boolean(h3.ready));
      const list2 = (refs ?? []) as Array<{ id: string; kind: 'character' | 'environment' | 'background'; label: string; imageUrl: string; actorId?: string }>;
      setSheetRefs(list2.map((r) => ({ id: r.id, kind: r.kind, label: r.label, imageUrl: r.imageUrl, actorId: r.actorId })));
      setPictures(
        refs
          ? {
              sheets: list2.filter((r) => r.kind === 'character' && r.actorId).map((r) => r.actorId as string),
              environment: list2.some((r) => r.kind === 'environment'),
            }
          : null
      );
    } catch (err) {
      // The studio server may be away; the lists stay as they were
      log.warn('renders.load.failed', undefined, err);
    }
  };

  const handleAddRefFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    log.info('reference.added', { files: files.length });
    const remaining = Math.max(0, 9 - sheetRefs.length - extraRefs.length);
    Array.from(files)
      .slice(0, remaining)
      .forEach((file) => {
        if (!file.type.startsWith('image/')) return;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result !== 'string') return;
          setExtraRefs((prev) =>
            prev.length + sheetRefs.length >= 9
              ? prev
              : [...prev, { id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: file.name, dataUrl: reader.result as string }]
          );
        };
        reader.readAsDataURL(file);
      });
  };

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setFrameTime(playhead.time);
      setPartTime(playhead.time);
      setCopied(null);
      setCopyFailed(false);
      setExpanded(false);
      setGenError(null);
      void loadRenders();
      dialog.showModal();
      copyRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, playhead]);

  useEffect(() => {
    if (!open) return;
    const hasRunning = renders.some((r) => r.status === 'running') || latestRender?.status === 'running';
    if (!hasRunning) return;
    const timer = window.setInterval(() => {
      void loadRenders().then(() => {
        // latestRender synced via renders effect below
      });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [open, renders, latestRender?.status]);

  useEffect(() => {
    if (!latestRender) return;
    const updated = renders.find((r) => r.id === latestRender.id);
    if (updated && (updated.status !== latestRender.status || updated.outputUrl !== latestRender.outputUrl)) {
      setLatestRender(updated);
    }
  }, [renders, latestRender]);

  const compiled = useMemo(() => compileSeedancePrompt(shot, partTime, lines, pictures ?? undefined), [shot, partTime, lines, pictures]);
  const { segment } = compiled;
  // Parts break on camera cuts outside spoken lines, so their ends fall wherever the cuts are
  const partStart = segment.start;
  const partEnd = segment.end;
  const partDuration = Math.max(1, Math.round(partEnd - partStart));
  const seedanceDuration = compiled.body.duration;
  const secs = (t: number) => `${Math.round(t * 10) / 10}`;
  // Each part sends its own backgrounds: read the list again when the part changes
  useEffect(() => {
    if (open) void loadRenders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, partStart, partEnd]);

  // A guide rendered for another part is not this part's guide
  const renderedPart = useRef<{ start: number; end: number } | null>(null);
  useEffect(() => {
    const r = renderedPart.current;
    if (r && (r.start !== partStart || r.end !== partEnd)) {
      renderedPart.current = null;
      setExportedBundle(null);
      setPassBundles({});
    }
  }, [partStart, partEnd]);
  // The reference list is read outside renders; it follows the part being rendered
  const partRef = useRef({ start: partStart, end: partEnd });
  partRef.current = { start: partStart, end: partEnd };
  const notices = compiled.warnings.filter((w) => !/auto-segmented/.test(w));
  // What each attached file is, in words; the file name is the small print
  const attachments = useMemo(() => {
    const images = compiled.body.image_urls.map(fileName).map((file, i) => {
      const actor = shot.actors[i];
      const who = actor ? actor.character.name.replace(/\s*\(.*?\)\s*/g, ' ').trim() : null;
      return { file, what: who ? `${who}, character sheet` : `${shot.environmentName}, the setting` };
    });
    const videos = compiled.body.video_urls.map(fileName).map((file) => ({
      file,
      what: file.startsWith('depth') ? 'Depth pass' : file.startsWith('mask') ? 'Character mattes' : 'Guide video of the motion',
    }));
    return [...images, ...videos];
  }, [compiled, shot.actors, shot.environmentName]);

  const handleBackendChange = (next: VideoBackendId) => {
    log.info('model.changed', { backend: next });
    setBackend(next);
    if (next.startsWith('seedance-')) {
      onPatchShot({ seedanceTier: next as SeedanceTier });
    }
  };

  const isKling45 = backend === 'kling-4.5-i2v' || backend === 'kling-4.5-t2v';
  const isKling40 = backend === 'kling-4.0-r2v' || backend === 'kling-4.0-flash-r2v';
  const needsGuide = backend !== 'kling-4.5-t2v';
  const effectiveDuration =
    backend === 'minimax-h3-local'
      ? partDuration
      : isKling45
        ? Math.max(3, Math.min(45, partDuration))
        : isKling40
          ? Math.max(3, Math.min(30, partDuration))
          : seedanceDuration;

  const handleExportMp4 = async () => {
    setExportBusy(true);
    setGenError(null);
    setExportStatus(`Rendering ${secs(partStart)}–${secs(partEnd)}s…`);
    const finishRender = log.time('guide.render', { shot: shot.title, passName, fps: shot.fps, startSec: partStart, endSec: partEnd, includeDryDialogue });
    log.info('guide.render.started', { shot: shot.title, passName, startSec: partStart, endSec: partEnd });
    try {
      const frames = await onCaptureFrames({
        startSec: partStart,
        endSec: partEnd,
        fps: shot.fps,
        passMode: passName,
        onProgress: (done, total) => setExportStatus(`Rendering frame ${done} of ${total}…`),
      });
      setExportStatus(`Packing ${frames.length} frames into a video…`);
      const res = await trpc.exportScreeningMp4.mutate({
        shotId: DEFAULT_SHOT_ID,
        passName,
        fps: shot.fps,
        frames,
        includeDryDialogue,
        segmentStart: partStart,
      });
      // The depth and matte passes the prompt names, for the same part
      const extra: Array<'depth' | 'mask'> =
        passName === 'guide' || passName === 'flat'
          ? [...(shot.includeDepthPass ? (['depth'] as const) : []), ...(shot.includeMaskPass ? (['mask'] as const) : [])]
          : [];
      const more: { depth?: ExportedBundle; mask?: ExportedBundle } = {};
      for (const pass of extra) {
        const what = pass === 'depth' ? 'depth pass' : 'character mattes';
        const passFrames = await onCaptureFrames({
          startSec: partStart,
          endSec: partEnd,
          fps: shot.fps,
          passMode: pass,
          onProgress: (done, total) => setExportStatus(`Rendering the ${what}: frame ${done} of ${total}…`),
        });
        setExportStatus(`Packing the ${what} into a video…`);
        const passRes = await trpc.exportScreeningMp4.mutate({
          shotId: DEFAULT_SHOT_ID,
          passName: pass,
          fps: shot.fps,
          frames: passFrames,
          includeDryDialogue: false,
          segmentStart: partStart,
        });
        more[pass] = passRes.bundle;
      }
      setExportedBundle(res.bundle);
      setPassBundles(more);
      renderedPart.current = { start: partStart, end: partEnd };
      // One background reference per camera angle in this part, for the video model
      setExportStatus('Saving a background for each camera angle…');
      const plates = await onCapturePlates({ startSec: partStart, endSec: partEnd, passMode: passName === 'guide' ? 'guide' : 'flat' });
      const saved = plates.length
        ? await trpc.saveBackgroundPlates.mutate({
            shotId: DEFAULT_SHOT_ID,
            plates: plates.map((p) => ({ ...p.cut, cutId: p.cut.id, frameTime: p.frameTime, dataUrl: p.dataUrl })),
          })
        : null;
      setExportStatus(
        `The guide video is ready: ${res.bundle.frameCount} frames, ${res.bundle.durationSec.toFixed(1)} seconds.` +
          (more.depth || more.mask ? ` With ${[more.depth && 'a depth pass', more.mask && 'character mattes'].filter(Boolean).join(' and ')}.` : '') +
          (saved ? ` Backgrounds saved for ${plates.length} camera angle${plates.length === 1 ? '' : 's'}.` : '')
      );
      void loadRenders();
      finishRender({ bundleId: res.bundle.bundleId, frames: res.bundle.frameCount, durationSec: res.bundle.durationSec });
    } catch (err) {
      log.error('guide.render.failed', err, { shot: shot.title, passName, startSec: partStart, endSec: partEnd });
      setExportStatus(null);
      setGenError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleGenerateAnime = async () => {
    if (needsGuide && !exportedBundle) {
      log.warn('anime.generate.refused', { reason: 'no guide video yet' });
      setGenError('Render the guide video first. The video model works from it.');
      return;
    }
    setGenBusy(true);
    setGenError(null);
    const refCount = sheetRefs.length + extraRefs.length;
    const startData = {
      shot: shot.title,
      backend,
      resolution,
      durationSec: effectiveDuration,
      refImages: refCount,
      promptChars: compiled.prompt.length,
      bundleId: exportedBundle?.bundleId ?? null,
    };
    log.info('anime.generate.started', startData);
    const done = log.time('anime.generate', startData);
    try {
      const res = await trpc.generateAnimeVideo.mutate({
        shotId: DEFAULT_SHOT_ID,
        backend,
        prompt: compiled.prompt,
        guidePath: exportedBundle?.guidePath,
        guideUrl: exportedBundle?.guideUrl,
        aspectRatio: shot.aspectRatio,
        durationSec: effectiveDuration,
        resolution,
        videoFrames: backend === 'minimax-h3-local' ? videoFrames : undefined,
        steps: backend === 'minimax-h3-local' ? steps : undefined,
        extraRefImages: extraRefs.length > 0 ? extraRefs.map((r) => ({ name: r.name, dataUrl: r.dataUrl })) : undefined,
        comfyUrl: backend === 'minimax-h3-local' && !localH3Ready ? comfyUrl.trim() || undefined : undefined,
        segmentStart: partStart,
        segmentEnd: partEnd,
        depthPath: backend === 'minimax-h3-local' || isKling45 ? undefined : passBundles.depth?.guidePath,
        maskPath: backend === 'minimax-h3-local' || isKling45 ? undefined : passBundles.mask?.guidePath,
      });
      setLatestRender(res.render as VideoRenderItem);
      done({ renderId: (res.render as VideoRenderItem).id, status: (res.render as VideoRenderItem).status });
      await loadRenders();
    } catch (err) {
      log.error('anime.generate.failed', err, { shot: shot.title, backend, resolution });
      setGenError(err instanceof Error ? err.message : String(err));
      await loadRenders();
    } finally {
      setGenBusy(false);
    }
  };

  const handlePromoteDraft = async (render: VideoRenderItem) => {
    setPromotingId(render.id);
    setGenError(null);
    log.info('anime.promote.started', { renderId: render.id, backend: render.backend, draftId: render.draftId });
    try {
      const res = await trpc.promoteVideoDraft.mutate({
        shotId: DEFAULT_SHOT_ID,
        renderId: render.id,
        draftId: render.draftId ?? undefined,
      });
      setLatestRender(res.render as VideoRenderItem);
      await loadRenders();
    } catch (err) {
      log.error('anime.promote.failed', err, { renderId: render.id });
      setGenError(err instanceof Error ? err.message : String(err));
      await loadRenders();
    } finally {
      setPromotingId(null);
    }
  };

  const copy = async (what: 'prompt' | 'json') => {
    const text = what === 'prompt' ? compiled.prompt : JSON.stringify({ endpoint: compiled.endpoint, body: compiled.body }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopyFailed(false);
      setCopied(what);
      window.setTimeout(() => setCopied(null), 1800);
    } catch (err) {
      log.warn('prompt.copy.failed', { what }, err);
      setCopied(null);
      setCopyFailed(true);
      setExpanded(true);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dialog dialog-export"
      aria-labelledby="export-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <header className="dialog-head">
        <div>
          <h2 id="export-title">Export</h2>
          <p>
            {segment.total > 1
              ? `Part ${segment.index + 1} of ${segment.total} (${secs(partStart)}–${secs(partEnd)}s) of this ${secs(shot.duration)}s shot, cut where the camera cuts.`
              : `The whole shot (${Math.round(shot.duration)}s) in one pass.`}
          </p>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>

      <div className="dialog-body">
        <div className="dialog-row">
          <label className="field">
            <span>Video model</span>
            <select value={backend} onChange={(e) => handleBackendChange(e.target.value as VideoBackendId)}>
              {BACKENDS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field field-narrow">
            <span>Resolution</span>
            <select value={resolution} onChange={(e) => setResolution(e.target.value as '480p' | '720p' | '1080p')}>
              <option value="480p">480p, for drafts</option>
              <option value="720p">720p</option>
              <option value="1080p">1080p</option>
            </select>
          </label>
        </div>

        <div className="dialog-row">
          {segment.total > 1 && (
            <div className="field">
              <span>Part</span>
              <Segmented
                label="Part of the shot"
                value={segment.index}
                onChange={(i) => {
                  setPartTime(compiled.parts[i].start + 0.001);
                  setExportedBundle(null);
                  setPassBundles({});
                  setExportStatus(null);
                }}
                options={Array.from({ length: segment.total }, (_, i) => ({
                  value: i,
                  label: `${secs(compiled.parts[i].start)}–${secs(compiled.parts[i].end)}s`,
                }))}
              />
            </div>
          )}
          <div className="field">
            <span>What to render</span>
            <Segmented
              label="What to render"
              value={passName}
              onChange={(v) => setPassName(v as 'guide' | 'flat' | 'depth' | 'mask')}
              options={[
                { value: 'flat', label: 'Flat', hint: 'Flat colours with ink outlines and no 3D shading. Best for video-to-video' },
                { value: 'guide', label: 'Guide', hint: 'Shaded 3D preview of the staged motion' },
                { value: 'depth', label: 'Depth', hint: 'How far everything is from the camera' },
                { value: 'mask', label: 'Mattes', hint: 'Each character as a single flat silhouette colour' },
              ]}
            />
          </div>
        </div>

        {backend === 'minimax-h3-local' ? (
          <div className="dialog-row">
            <label className="field">
              <span>Clip length (24 fps)</span>
              <select value={videoFrames} onChange={(e) => setVideoFrames(Number(e.target.value))}>
                <option value={39}>39 frames (~1.6s, fastest test)</option>
                <option value={56}>56 frames (~2.3s, quick draft)</option>
                <option value={124}>124 frames (~5.2s)</option>
                <option value={175}>175 frames (~7.3s)</option>
                <option value={243}>243 frames (~10.1s)</option>
                <option value={362}>362 frames (~15.1s, max)</option>
              </select>
            </label>
            <label className="field field-narrow">
              <span>Steps</span>
              <select value={steps} onChange={(e) => setSteps(Number(e.target.value))}>
                <option value={8}>8 (fast)</option>
                <option value={12}>12 (balanced)</option>
                <option value={20}>20 (quality)</option>
              </select>
            </label>
          </div>
        ) : (
          <>
            <p className={falReady === false ? 'notice notice-error' : 'notice'} style={{ margin: 0 }}>
              {falReady === false ? (
                <>
                  The studio has no fal.ai key yet. Add one in{' '}
                  <a href={pageHref('settings')} onClick={onClose}>
                    Settings
                  </a>
                  , or choose MiniMax H3, which runs on this computer.
                </>
              ) : (
                <>
                  Uses the fal.ai key kept in{' '}
                  <a href={pageHref('settings')} onClick={onClose}>
                    Settings
                  </a>
                  .
                </>
              )}
            </p>
          </>
        )}

        {/* Reference images sent to MiniMax H3 (<Picture 1>..<Picture 9>) or Seedance (@Image1..) */}
        <div className="field">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>Reference images ({sheetRefs.length + extraRefs.length} / 9)</span>
            <input
              ref={refInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                handleAddRefFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-quiet"
              disabled={sheetRefs.length + extraRefs.length >= 9}
              onClick={() => refInputRef.current?.click()}
            >
              <ImagePlus size={14} /> Add reference image
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
            {sheetRefs.map((s, idx) => (
              <div
                key={s.id}
                style={{
                  position: 'relative',
                  width: 72,
                  height: 54,
                  borderRadius: 6,
                  overflow: 'hidden',
                  border: '1px solid rgba(255,255,255,0.14)',
                  background: '#111',
                }}
                title={`${s.kind === 'environment' ? 'Environment' : 'Character sheet'}: ${s.label} (auto-attached as <Picture ${idx + 1}>)`}
              >
                <img src={s.imageUrl} alt={s.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                <span
                  style={{
                    position: 'absolute',
                    left: 3,
                    bottom: 3,
                    fontSize: 10,
                    padding: '1px 4px',
                    borderRadius: 4,
                    background: 'rgba(0,0,0,0.75)',
                    color: '#fff',
                  }}
                >
                  Pic {idx + 1}
                </span>
              </div>
            ))}
            {extraRefs.map((r, idx) => (
              <div
                key={r.id}
                style={{
                  position: 'relative',
                  width: 72,
                  height: 54,
                  borderRadius: 6,
                  overflow: 'hidden',
                  border: '1px solid rgba(255,255,255,0.22)',
                  background: '#111',
                }}
                title={`${r.name} (<Picture ${sheetRefs.length + idx + 1}>)`}
              >
                <img src={r.dataUrl} alt={r.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                <span
                  style={{
                    position: 'absolute',
                    left: 3,
                    bottom: 3,
                    fontSize: 10,
                    padding: '1px 4px',
                    borderRadius: 4,
                    background: 'rgba(0,0,0,0.75)',
                    color: '#fff',
                  }}
                >
                  Pic {sheetRefs.length + idx + 1}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${r.name}`}
                  onClick={() => setExtraRefs((prev) => prev.filter((x) => x.id !== r.id))}
                  style={{
                    position: 'absolute',
                    top: 2,
                    right: 2,
                    width: 18,
                    height: 18,
                    borderRadius: 9,
                    border: 'none',
                    background: 'rgba(0,0,0,0.75)',
                    color: '#fff',
                    cursor: 'pointer',
                    display: 'grid',
                    placeItems: 'center',
                    padding: 0,
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            {sheetRefs.length + extraRefs.length === 0 && (
              <span style={{ fontSize: 12, opacity: 0.7 }}>
                Add character sheets, anime style frames, or background art (up to 9).
              </span>
            )}
          </div>
        </div>
        {backend === 'minimax-h3-local' && (
          <p className="notice" style={{ margin: 0 }}>
            {localH3Ready
              ? 'Local MiniMax H3 Ref2VA GPU engine (sd-cli Vulkan) is ready on this computer.'
              : 'Local MiniMax H3 weights are downloading into local-h3/models/…'}
          </p>
        )}

        {/* Two steps, in order: the model works from the guide video */}
        <ol className="export-steps">
          <li>
            <button className="btn" disabled={exportBusy || genBusy} onClick={() => void handleExportMp4()}>
              {exportBusy ? <Loader2 size={14} className="spin" /> : <Film size={14} />}
              {exportBusy ? 'Rendering…' : `Render the guide video (${partDuration}s)`}
            </button>
            <label className="check">
              <input type="checkbox" checked={includeDryDialogue} onChange={(e) => setIncludeDryDialogue(e.target.checked)} />
              With the dialogue track, for lip sync
            </label>
          </li>
          <li>
            <button
              className="btn primary"
              disabled={(needsGuide && !exportedBundle) || exportBusy || genBusy || (backend !== 'minimax-h3-local' && falReady === false)}
              onClick={() => void handleGenerateAnime()}
            >
              {genBusy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
              {genBusy
                ? 'Generating…'
                : `Generate the anime take (${
                    backend === 'minimax-h3-local'
                      ? '$0.00 local'
                      : `${effectiveDuration}s, ~${formatUsd(estimateVideoCostUsd(backend, resolution, effectiveDuration))}`
                  })`}
            </button>
            {needsGuide && !exportedBundle && <span className="export-hint">Needs the guide video first</span>}
          </li>
        </ol>

        {exportStatus && (
          <p className="notice" role="status">
            {exportStatus}
          </p>
        )}

        {genError && (
          <p className="notice notice-error" role="alert">
            {genError}
          </p>
        )}

        {exportedBundle && (
          <div className="field take">
            <div className="take-head">
              <span>Guide video</span>
              <a className="btn btn-quiet" href={exportedBundle.guideUrl} download={`${exportedBundle.bundleId}.mp4`}>
                <Download size={13} /> Download
              </a>
            </div>
            <video src={exportedBundle.guideUrl} controls loop muted={!includeDryDialogue} />
          </div>
        )}

        {latestRender?.outputUrl && (
          <div className="field take">
            <div className="take-head">
              <span>
                Anime take, {backendName(latestRender.backend)}, {latestRender.resolution}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {canPromoteDraft(latestRender) && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={promotingId !== null || falReady === false}
                    onClick={() => void handlePromoteDraft(latestRender)}
                  >
                    {promotingId === latestRender.id ? <Loader2 size={13} className="spin" /> : <ArrowUpRight size={13} />}
                    {promotingId === latestRender.id ? 'Promoting…' : 'Promote to 1080p'}
                  </button>
                )}
                <a className="btn btn-quiet" href={latestRender.outputUrl} download={`${latestRender.id}.mp4`}>
                  <Download size={13} /> Download
                </a>
              </div>
            </div>
            <video src={latestRender.outputUrl} controls autoPlay loop />
          </div>
        )}

        {notices.map((w) => (
          <p key={w} className="notice">
            {w}
          </p>
        ))}

        {attachments.length > 0 && (
          <div className="field">
            <span>Sent with the prompt</span>
            <ol className="attach-list">
              {attachments.map((a) => (
                <li key={a.file}>
                  <span>
                    {a.what}
                    <small>{a.file}</small>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}

        <div className="field">
          <span>Prompt{segment.total > 1 ? ` for part ${segment.index + 1} of ${segment.total}` : ''}</span>
          <div className={`prompt-box${expanded ? ' expanded' : ''}`} tabIndex={0} aria-label="Prompt text">
            {compiled.prompt}
          </div>
          <button className="btn btn-quiet prompt-toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Show less' : 'Show the whole prompt'}
          </button>
        </div>

        {renders.length > 0 && (
          <div className="field">
            <span>
              Earlier takes · Total spend:{' '}
              {formatUsd(
                renders.reduce(
                  (sum, r) =>
                    r.status === 'exported' || r.status === 'failed'
                      ? sum
                      : sum + (r.actualCostUsd ?? r.estimatedCostUsd ?? estimateVideoCostUsd(r.backend, r.resolution, r.durationSec)),
                  0
                )
              )}
            </span>
            <ul className="take-list">
              {renders.slice(0, 8).map((r) => {
                const cost = r.actualCostUsd ?? r.estimatedCostUsd ?? estimateVideoCostUsd(r.backend, r.resolution, r.durationSec);
                return (
                  <li key={r.id}>
                    <span className="take-what">
                      {backendName(r.backend)}, {r.resolution} · {formatUsd(cost)}
                      <small>
                        {takeStatus(r.status)}, {timeAgo(r.createdAt)}
                      </small>
                    </span>
                    {canPromoteDraft(r) && (
                      <button
                        type="button"
                        className="btn btn-quiet"
                        disabled={promotingId !== null || falReady === false}
                        onClick={() => void handlePromoteDraft(r)}
                      >
                        {promotingId === r.id ? <Loader2 size={12} className="spin" /> : <ArrowUpRight size={12} />}
                        {promotingId === r.id ? 'Promoting…' : 'Promote to 1080p'}
                      </button>
                    )}
                    {r.guideUrl && (
                      <a href={r.guideUrl} target="_blank" rel="noreferrer">
                        Guide video
                      </a>
                    )}
                    {r.outputUrl && (
                      <a href={r.outputUrl} target="_blank" rel="noreferrer">
                        Anime take
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {copyFailed && (
          <p className="notice notice-error" role="alert">
            The browser would not let the studio copy. The whole prompt is shown above: select it and copy it by hand.
          </p>
        )}
      </div>

      <footer className="dialog-foot">
        <button className="btn" onClick={onSaveFrame}>
          <Download size={14} /> Save frame {formatTimecode(frameTime, shot.fps)}
        </button>
        <span className="dialog-spacer" />
        <button className="btn" onClick={() => void copy('json')} data-tip="The prompt, attachments and settings, ready to send to the video model yourself">
          {copied === 'json' ? <Check size={14} /> : <Copy size={14} />}
          {copied === 'json' ? 'Copied' : 'Copy as API request'}
        </button>
        <button ref={copyRef} className="btn" onClick={() => void copy('prompt')}>
          {copied === 'prompt' ? <Check size={14} /> : <Copy size={14} />}
          {copied === 'prompt' ? 'Copied' : 'Copy prompt'}
        </button>
      </footer>
    </dialog>
  );
};
