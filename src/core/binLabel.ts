import { clipName } from './sequence';
import { VIDEO_MODELS } from './studioSettings';

export interface BinVideoOrigin {
  shotId?: string;
  shotTitle?: string;
  what?: string;
  title?: string;
  model?: string;
  detail?: string;
  createdAt?: number;
  working?: boolean;
  finished?: boolean;
}

export interface BinVideoLike {
  path: string;
  modified: number;
  origin?: BinVideoOrigin;
}

export interface BinClipLabel {
  /** Primary short name shown on the first line. */
  label: string;
  /** Compact distinguishing tag that never truncates (e.g. "#3", "#3155"). */
  badge?: string;
  /** Secondary metadata line (model, resolution, duration, or subfolder). */
  meta?: string;
  /** Single-line summary for monitor headers and aria labels. */
  summary: string;
}

const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
const RENDER_FILE = /^render-(.+?)-(1[6-9]\d{11})(?:-([a-z0-9_-]+))?$/i;
const PASS_FILE = /^(flat|depth|mask|matte|guide)-(1[6-9]\d{11})(?:-([a-z0-9_-]+))?$/i;

const PASS_NAMES: Record<string, string> = {
  flat: 'Flat guide',
  depth: 'Depth pass',
  mask: 'Character mattes',
  matte: 'Character mattes',
  guide: 'Guide video',
};

/** Short display name for a video backend id (e.g. "seedance-2.5-us" -> "Seedance 2.5"). */
export function shortBackendName(raw: string): string {
  const id = raw.trim().toLowerCase();
  const known = VIDEO_MODELS.find((m) => m.id === id);
  if (known) return known.name.split(',')[0].trim();
  return raw
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

/** Pulls compact resolution & duration out of gallery origin detail (e.g. "720p, 15 seconds, $0.85" -> "720p · 15s"). */
function compactDetail(detail?: string): string[] {
  if (!detail) return [];
  const parts: string[] = [];
  const res = /\b(\d{3,4}p)\b/i.exec(detail);
  if (res) parts.push(res[1].toLowerCase());
  const dur = /\b(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b/i.exec(detail);
  if (dur) parts.push(`${Math.round(Number(dur[1]))}s`);
  return parts;
}

function shortClock(ms?: number): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return undefined;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function shortStamp(ts: string): string {
  return `#${ts.slice(-4)}`;
}

/**
 * Formats a concise, distinguishable label for a Media bin video item.
 * Keeps take numbers / short IDs in `badge` so narrow columns never truncate away what tells takes apart.
 */
export function formatBinClipLabel(
  video: BinVideoLike,
  context?: {
    /** 1-based chronological take number within the same shot & kind. */
    takeIndex?: number;
    /** Total count of clips in that same shot & kind. */
    takeCount?: number;
    /** Whether the surrounding scene group contains more than one shot. */
    multiShotGroup?: boolean;
  }
): BinClipLabel {
  const stem = clipName(video.path).replace(VIDEO_EXT, '');
  const origin = video.origin;
  const takeIndex = context?.takeIndex;
  const takeCount = context?.takeCount ?? 1;
  const multiShot = Boolean(context?.multiShotGroup);

  const build = (label: string, badge?: string, meta?: string): BinClipLabel => {
    const cleanBadge = badge?.trim() || undefined;
    const cleanMeta = meta?.trim() || undefined;
    const summary = [label, cleanBadge, cleanMeta].filter(Boolean).join(' · ');
    return { label, badge: cleanBadge, meta: cleanMeta, summary };
  };

  // 1. Known anime take (from DB video_renders or guessed exports/ render filename)
  if (origin?.what === 'Anime take') {
    const parsed = RENDER_FILE.exec(stem);
    const model = origin.model?.trim() || (parsed ? shortBackendName(parsed[1]) : 'Anime take');
    const detailParts = compactDetail(origin.detail);
    const badge = takeCount > 1 && takeIndex ? `#${takeIndex}` : parsed ? shortStamp(parsed[2]) : undefined;
    if (multiShot && origin.shotTitle) {
      const meta = [model, ...detailParts].filter(Boolean).join(' · ');
      return build(origin.shotTitle, badge, meta || shortClock(origin.createdAt ?? video.modified));
    }
    const metaParts = [...detailParts];
    if (!metaParts.length) {
      const clock = shortClock(origin.createdAt ?? video.modified);
      if (clock) metaParts.push(clock);
    }
    return build(model, badge, metaParts.join(' · '));
  }

  // 2. Known studio guide/pass exports (flat, depth, mask, guide)
  if (
    origin?.what &&
    ['Flat guide', 'Guide video', 'Depth pass', 'Character mattes'].includes(origin.what)
  ) {
    const parsed = PASS_FILE.exec(stem);
    const badge = takeCount > 1 && takeIndex ? `#${takeIndex}` : parsed ? shortStamp(parsed[2]) : undefined;
    const clock = shortClock(origin.createdAt ?? video.modified);
    if (multiShot && origin.shotTitle) {
      return build(origin.shotTitle, badge, [origin.what, clock].filter(Boolean).join(' · '));
    }
    return build(origin.what, badge, clock);
  }

  // 3. Moved / recut / unregistered render-* files (e.g. render-seedance-2.5-us-1796550973155-mv.mp4)
  const renderMatch = RENDER_FILE.exec(stem);
  if (renderMatch) {
    const model = shortBackendName(renderMatch[1]);
    const stamp = shortStamp(renderMatch[2]);
    const variant = renderMatch[3];
    const parts = video.path.split('/');
    const folder = parts.length > 2 ? parts[parts.length - 2] : undefined;
    const meta = [variant, folder && folder !== 'exports' && folder !== 'assets' ? folder : undefined]
      .filter(Boolean)
      .join(' · ');
    return build(model, stamp, meta);
  }

  // 4. Unregistered flat/depth/mask/guide-* files
  const passMatch = PASS_FILE.exec(stem);
  if (passMatch) {
    const kind = PASS_NAMES[passMatch[1].toLowerCase()] ?? passMatch[1];
    return build(kind, shortStamp(passMatch[2]), passMatch[3]);
  }

  // 5. Hand-named or imported videos: keep clean stem without extension, optional folder context
  const parts = video.path.split('/');
  const folder = parts.length > 2 ? parts[parts.length - 2] : undefined;
  const folderMeta =
    folder && !['exports', 'assets', 'edit-media'].includes(folder) ? folder : undefined;
  return build(stem || clipName(video.path), undefined, folderMeta);
}
