import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { scrubText } from '../src/core/logShape';
import { MUSE_IMAGE_2_EDIT_COST_USD } from '../src/core/videoPricing';
import { buildPrecisionMeta, type ToolPrecisionMeta } from './audioPrecision';
import { addLogSecret, createLogger } from './logger';
import { fetchPublicHttps, isHttpsHostUnder, studioMediaPath } from './safePaths';
import {
  satsueiLookPresetIdSchema,
  type SatsueiLookPresetId,
} from './satsueiGrading';
import { currentSeriesId } from './series';
import { currentServiceKey } from './settings';

const log = createLogger('style-bible');

export const MUSE_IMAGE_2_T2I_ENDPOINT = 'meta/muse-image-2' as const;
export const MUSE_IMAGE_2_EDIT_ENDPOINT = 'meta/muse-image-2/edit' as const;

const FAL_INITIATE_UPLOAD_URL =
  'https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3';

const FAL_ALLOWED_UPLOAD_DOMAINS = [
  'fal.media',
  'fal.ai',
  'fal.run',
  'storage.googleapis.com',
  'r2.cloudflarestorage.com',
  'amazonaws.com',
  'workers.dev',
] as const;

const FAL_ALLOWED_FILE_DOMAINS = [
  'fal.media',
  'fal.ai',
  'fal.run',
  'storage.googleapis.com',
] as const;

export const LOCKED_2D_CEL_DIRECTIVE =
  'traditional 2D hand-drawn cel anime keyframe, flat two-tone cel shading, crisp black ink lines, hand-painted gouache backgrounds, ZERO 3D CG shading, no plastic specular highlights, no 3D render look';

export const DEFAULT_STYLE_BIBLE_ART_DIRECTION =
  'Theatrical 2D cel anime art direction with flat two-tone cel shading, crisp black ink lines, atmospheric hand-painted gouache backgrounds, cohesive shadow color keys, and ZERO 3D CG shading.';

export const STYLE_BIBLE_ASPECT_RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1'] as const;
export type StyleBibleAspectRatio = (typeof STYLE_BIBLE_ASPECT_RATIOS)[number];
export const styleBibleAspectRatioSchema = z.enum(STYLE_BIBLE_ASPECT_RATIOS);

const ASPECT_RATIO_TO_IMAGE_SIZE: Record<StyleBibleAspectRatio, string> = {
  '16:9': 'landscape_16_9',
  '9:16': 'portrait_16_9',
  '4:3': 'landscape_4_3',
  '3:4': 'portrait_4_3',
  '1:1': 'square_hd',
};

export interface LocationPlateRecord {
  id: string;
  name: string;
  angleLabel: string;
  path: string;
  prompt: string;
  costUsd: number;
  createdAt: string;
}

export interface EpisodeStyleBibleRecord {
  seriesId: string;
  scopeKey: string;
  episodeId: string | null;
  masterKeyframePath: string | null;
  artDirectionPrompt: string;
  lookPresetId: SatsueiLookPresetId | null;
  locationPlates: LocationPlateRecord[];
  updatedAt: string;
}

export const locationPlateRecordSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  angleLabel: z.string().trim().min(1),
  path: z.string().trim().min(1),
  prompt: z.string().trim().min(1),
  costUsd: z.number().nonnegative().default(MUSE_IMAGE_2_EDIT_COST_USD),
  createdAt: z.string().trim().min(1),
});

export const setStyleBibleInput = z.object({
  episodeId: z.string().trim().min(1).optional(),
  masterKeyframePath: z.string().trim().min(1).nullable().optional(),
  artDirectionPrompt: z.string().trim().min(1).optional(),
  lookPresetId: satsueiLookPresetIdSchema.nullable().optional(),
  locationPlates: z.array(locationPlateRecordSchema).optional(),
});

export type SetStyleBibleInput = z.input<typeof setStyleBibleInput>;

export const generateMasterStyleKeyframeInput = z.object({
  episodeId: z.string().trim().min(1).optional(),
  artDirectionPrompt: z.string().trim().min(1),
  scenePrompt: z.string().trim().min(1).optional(),
  lookPresetId: satsueiLookPresetIdSchema.optional(),
  aspectRatio: styleBibleAspectRatioSchema.default('16:9'),
  slug: z.string().trim().min(1).optional(),
});

export type GenerateMasterStyleKeyframeInput = z.input<typeof generateMasterStyleKeyframeInput>;

export const generateLocationPlateInput = z.object({
  episodeId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1),
  angleLabel: z.string().trim().min(1),
  sceneDetails: z.string().trim().min(1).optional(),
  masterKeyframePath: z.string().trim().min(1).optional(),
  extraReferencePaths: z.array(z.string().trim().min(1)).max(8).optional(),
  aspectRatio: styleBibleAspectRatioSchema.default('16:9'),
});

export type GenerateLocationPlateInput = z.input<typeof generateLocationPlateInput>;

export interface StyleBibleDeps {
  /** Optional fetch implementation for offline tests (replaces network calls to fal.ai). */
  fetchImpl?: typeof fetch;
  /** Optional DNS lookup override passed through to fetchPublicHttps. */
  lookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>;
  /** Optional remote image downloader override for offline tests. */
  downloadImpl?: (url: string) => Promise<Response>;
  /** Optional explicit fal.ai key override (defaults to currentServiceKey('fal')). */
  falKey?: string;
  /** Optional base exports directory override (defaults to `<cwd>/exports`). */
  exportsDir?: string;
}

export interface GenerateMasterStyleKeyframeResult {
  styleBible: EpisodeStyleBibleRecord;
  path: string;
  prompt: string;
  endpoint: typeof MUSE_IMAGE_2_T2I_ENDPOINT;
  imageSize: string;
  costUsd: number;
  precision: ToolPrecisionMeta;
}

export interface GenerateLocationPlateResult {
  plate: LocationPlateRecord;
  styleBible: EpisodeStyleBibleRecord;
  endpoint: typeof MUSE_IMAGE_2_T2I_ENDPOINT | typeof MUSE_IMAGE_2_EDIT_ENDPOINT;
  usedMasterStyleLock: boolean;
  referenceCount: number;
  costUsd: number;
  precision: ToolPrecisionMeta;
}

export interface BuildStyleBiblePromptOptions {
  artDirectionPrompt: string;
  scenePrompt?: string;
  locationName?: string;
  angleLabel?: string;
  matchMasterStyle?: boolean;
}

/**
 * Pure helper that constructs a locked 2D cel anime art-direction prompt for Muse Image 2,
 * always enforcing flat two-tone cel shading, crisp black ink lines, hand-painted gouache
 * backgrounds, and ZERO 3D CG shading.
 */
export function buildStyleBiblePrompt(opts: BuildStyleBiblePromptOptions): string {
  const sections: string[] = [];

  if (opts.locationName?.trim() || opts.angleLabel?.trim()) {
    const loc = opts.locationName?.trim() || 'Anime location set';
    const angle = opts.angleLabel?.trim() ? ` — ${opts.angleLabel.trim()}` : '';
    sections.push(`LOCATION SET PLATE: ${loc}${angle}. Background environment plate with clean architectural perspective and zero foreground characters unless specified.`);
  }

  if (opts.matchMasterStyle) {
    sections.push(
      'STYLE LOCK: Match the exact 2D anime ink line weight, flat two-tone cel shading, color palette, lighting temperature, and hand-painted gouache background texture of the Episode Master Style Keyframe (first reference image).'
    );
  }

  const artDir = opts.artDirectionPrompt.trim() || DEFAULT_STYLE_BIBLE_ART_DIRECTION;
  sections.push(`ART DIRECTION: ${artDir}`);

  if (opts.scenePrompt?.trim()) {
    sections.push(`SCENE DETAILS: ${opts.scenePrompt.trim()}`);
  }

  const combinedLower = sections.join(' ').toLowerCase();
  const missingClauses: string[] = [];
  if (!combinedLower.includes('flat two-tone cel shading')) {
    missingClauses.push('flat two-tone cel shading');
  }
  if (!combinedLower.includes('crisp black ink lines')) {
    missingClauses.push('crisp black ink lines');
  }
  if (!combinedLower.includes('hand-painted gouache backgrounds')) {
    missingClauses.push('hand-painted gouache backgrounds');
  }
  if (!combinedLower.includes('zero 3d cg shading')) {
    missingClauses.push('ZERO 3D CG shading');
  }

  if (missingClauses.length > 0) {
    sections.push(
      `MANDATORY 2D CEL STYLE LOCK: traditional 2D anime production art, ${missingClauses.join(', ')}, no 3D render lighting or glossy plastic CGI.`
    );
  }

  return sections.join(' ');
}

export function initStyleBibleTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS episode_style_bibles (
      series_id TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      master_keyframe_path TEXT,
      art_direction_prompt TEXT NOT NULL,
      look_preset_id TEXT,
      location_plates_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (series_id, scope_key)
    );
  `);
}

function scopeKeyFor(episodeId?: string | null): { scopeKey: string; episodeId: string | null } {
  const clean = episodeId?.trim() || null;
  return clean ? { scopeKey: `episode:${clean}`, episodeId: clean } : { scopeKey: 'series', episodeId: null };
}

function episodeIdFromScopeKey(scopeKey: string): string | null {
  return scopeKey.startsWith('episode:') ? scopeKey.slice('episode:'.length) || null : null;
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function toStoredStudioPath(realPath: string): string {
  const cwdReal = fs.existsSync(process.cwd()) ? fs.realpathSync(process.cwd()) : path.resolve(process.cwd());
  const rel = path.relative(cwdReal, realPath);
  if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return realPath;
}

function parseLocationPlatesJson(raw: string): LocationPlateRecord[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const plates: LocationPlateRecord[] = [];
    for (const item of parsed) {
      const checked = locationPlateRecordSchema.safeParse(item);
      if (checked.success) plates.push(checked.data);
    }
    return plates;
  } catch {
    return [];
  }
}

interface StyleBibleRow {
  series_id: string;
  scope_key: string;
  master_keyframe_path: string | null;
  art_direction_prompt: string;
  look_preset_id: string | null;
  location_plates_json: string;
  updated_at: string;
}

function rowToRecord(row: StyleBibleRow): EpisodeStyleBibleRecord {
  const presetCheck = row.look_preset_id ? satsueiLookPresetIdSchema.safeParse(row.look_preset_id) : null;
  return {
    seriesId: row.series_id,
    scopeKey: row.scope_key,
    episodeId: episodeIdFromScopeKey(row.scope_key),
    masterKeyframePath: row.master_keyframe_path,
    artDirectionPrompt: row.art_direction_prompt,
    lookPresetId: presetCheck?.success ? presetCheck.data : null,
    locationPlates: parseLocationPlatesJson(row.location_plates_json),
    updatedAt: row.updated_at,
  };
}

function selectScopeRow(db: DatabaseSync, seriesId: string, scopeKey: string): StyleBibleRow | undefined {
  return db
    .prepare(
      `SELECT series_id, scope_key, master_keyframe_path, art_direction_prompt,
              look_preset_id, location_plates_json, updated_at
       FROM episode_style_bibles
       WHERE series_id = ? AND scope_key = ?`
    )
    .get(seriesId, scopeKey) as StyleBibleRow | undefined;
}

/**
 * Reads the Episode Style Bible for `episodeId` (scope `episode:<episodeId>`),
 * falling back to the series default (`series`) if no episode-specific style bible is set yet.
 * Returns a sensible empty default record when none exists in SQLite yet.
 */
export function getStyleBible(db: DatabaseSync, episodeId?: string): EpisodeStyleBibleRecord {
  initStyleBibleTables(db);
  const seriesId = currentSeriesId(db);
  const target = scopeKeyFor(episodeId);

  if (target.episodeId) {
    const epRow = selectScopeRow(db, seriesId, target.scopeKey);
    if (epRow) return rowToRecord(epRow);
  }

  const seriesRow = selectScopeRow(db, seriesId, 'series');
  if (seriesRow) return rowToRecord(seriesRow);

  return {
    seriesId,
    scopeKey: target.scopeKey,
    episodeId: target.episodeId,
    masterKeyframePath: null,
    artDirectionPrompt: DEFAULT_STYLE_BIBLE_ART_DIRECTION,
    lookPresetId: null,
    locationPlates: [],
    updatedAt: new Date(0).toISOString(),
  };
}

/**
 * Persists a pinned Episode Master Style Keyframe, 2D cel art direction prompt, optional Satsuei
 * look preset, and optional location plates for an episode or series default.
 * Vets any provided file paths via `studioMediaPath`.
 */
export function setStyleBible(db: DatabaseSync, rawInput: SetStyleBibleInput): EpisodeStyleBibleRecord {
  initStyleBibleTables(db);
  const input = setStyleBibleInput.parse(rawInput);
  const seriesId = currentSeriesId(db);
  const target = scopeKeyFor(input.episodeId);

  const existingExact = selectScopeRow(db, seriesId, target.scopeKey);
  const existingFallback =
    existingExact ?? (target.episodeId ? selectScopeRow(db, seriesId, 'series') : undefined);
  const base = existingFallback ? rowToRecord(existingFallback) : null;

  let masterKeyframePath: string | null = base?.masterKeyframePath ?? null;
  if (input.masterKeyframePath === null) {
    masterKeyframePath = null;
  } else if (typeof input.masterKeyframePath === 'string') {
    const vetted = studioMediaPath(input.masterKeyframePath, 'Master style keyframe');
    masterKeyframePath = toStoredStudioPath(vetted);
  }

  const artDirectionPrompt =
    input.artDirectionPrompt?.trim() ||
    base?.artDirectionPrompt ||
    DEFAULT_STYLE_BIBLE_ART_DIRECTION;

  let lookPresetId: SatsueiLookPresetId | null = base?.lookPresetId ?? null;
  if (input.lookPresetId === null) {
    lookPresetId = null;
  } else if (input.lookPresetId !== undefined) {
    lookPresetId = input.lookPresetId;
  }

  let locationPlates: LocationPlateRecord[] = base?.locationPlates ?? [];
  if (input.locationPlates !== undefined) {
    locationPlates = input.locationPlates.map((plate) => {
      const vetted = studioMediaPath(plate.path, `Location plate "${plate.name}"`);
      return {
        ...plate,
        path: toStoredStudioPath(vetted),
      };
    });
  }

  const updatedAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO episode_style_bibles (
       series_id, scope_key, master_keyframe_path, art_direction_prompt,
       look_preset_id, location_plates_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(series_id, scope_key) DO UPDATE SET
       master_keyframe_path = excluded.master_keyframe_path,
       art_direction_prompt = excluded.art_direction_prompt,
       look_preset_id = excluded.look_preset_id,
       location_plates_json = excluded.location_plates_json,
       updated_at = excluded.updated_at`
  ).run(
    seriesId,
    target.scopeKey,
    masterKeyframePath,
    artDirectionPrompt,
    lookPresetId,
    JSON.stringify(locationPlates),
    updatedAt
  );

  log.info('style_bible.saved', {
    seriesId,
    scopeKey: target.scopeKey,
    hasMasterKeyframe: Boolean(masterKeyframePath),
    lookPresetId,
    locationPlateCount: locationPlates.length,
  });

  return {
    seriesId,
    scopeKey: target.scopeKey,
    episodeId: target.episodeId,
    masterKeyframePath,
    artDirectionPrompt,
    lookPresetId,
    locationPlates,
    updatedAt,
  };
}

function resolveFalKey(deps?: StyleBibleDeps): string {
  const key = (deps?.falKey ?? currentServiceKey('fal')).trim();
  if (!key) {
    throw new Error(
      'The studio has no fal.ai key. Add one under Settings or set FAL_KEY before calling Muse Image 2.'
    );
  }
  addLogSecret(key);
  return key;
}

function imageContentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'image/png';
}

async function uploadImageToFalCdnV3(
  falKey: string,
  filePath: string,
  fetchImpl: typeof fetch
): Promise<string> {
  const startedAt = Date.now();
  const buf = fs.readFileSync(filePath);
  const name = path.basename(filePath);
  const contentType = imageContentType(filePath);

  const initRes = await fetchImpl(FAL_INITIATE_UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file_name: name, content_type: contentType }),
  });

  if (!initRes.ok) {
    const err = await initRes.text().catch(() => '');
    throw new Error(
      `fal.ai storage initiate failed [${initRes.status}]: ${scrubText(err).slice(0, 220)}`
    );
  }

  const { upload_url, file_url } = (await initRes.json()) as {
    upload_url?: string;
    file_url?: string;
  };

  if (!upload_url || !isHttpsHostUnder(upload_url, FAL_ALLOWED_UPLOAD_DOMAINS)) {
    throw new Error('fal.ai storage initiate returned an untrusted or invalid upload_url.');
  }
  if (!file_url || !isHttpsHostUnder(file_url, FAL_ALLOWED_FILE_DOMAINS)) {
    throw new Error('fal.ai storage initiate returned an untrusted or invalid file_url.');
  }

  const putRes = await fetchImpl(upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: buf,
  });

  if (!putRes.ok) {
    throw new Error(`fal.ai storage PUT failed [${putRes.status}] for ${name}`);
  }

  log.info('style_bible.fal_uploaded', {
    name,
    bytes: buf.length,
    durationMs: Date.now() - startedAt,
  });
  return file_url;
}

async function downloadMuseImagePng(remoteUrl: string, deps?: StyleBibleDeps): Promise<Buffer> {
  if (!isHttpsHostUnder(remoteUrl, FAL_ALLOWED_UPLOAD_DOMAINS)) {
    throw new Error('Muse Image 2 returned an output URL on an untrusted host.');
  }
  const res = deps?.downloadImpl
    ? await deps.downloadImpl(remoteUrl)
    : await fetchPublicHttps(remoteUrl, {}, {
        fetch: deps?.fetchImpl,
        lookup: deps?.lookupImpl,
      });
  if (!res.ok) {
    throw new Error(`Could not download Muse Image 2 PNG [${res.status}].`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) {
    throw new Error('Muse Image 2 returned an empty PNG payload.');
  }
  return buf;
}

function extractFalOutputImageUrl(data: {
  images?: Array<{ url?: string }>;
  image?: { url?: string };
}): string {
  const url = data.images?.[0]?.url ?? data.image?.url;
  if (!url) {
    throw new Error('fal.ai Muse Image 2 returned no output image URL.');
  }
  return url;
}

/**
 * Generates an Episode Master Style Keyframe via `https://fal.run/meta/muse-image-2` ($0.01/img),
 * enforcing traditional 2D cel anime art direction (flat two-tone cel shading, crisp black ink lines,
 * hand-painted gouache backgrounds, ZERO 3D CG shading), saves the PNG to
 * `exports/style-bible/<slug>-master-<uuid>.png`, and pins it automatically in SQLite.
 */
export async function generateMasterStyleKeyframe(
  db: DatabaseSync,
  rawInput: GenerateMasterStyleKeyframeInput,
  deps?: StyleBibleDeps
): Promise<GenerateMasterStyleKeyframeResult> {
  initStyleBibleTables(db);
  const input = generateMasterStyleKeyframeInput.parse(rawInput);
  const falKey = resolveFalKey(deps);
  const fetchImpl = deps?.fetchImpl ?? fetch;

  const imageSize = ASPECT_RATIO_TO_IMAGE_SIZE[input.aspectRatio];
  const prompt = buildStyleBiblePrompt({
    artDirectionPrompt: input.artDirectionPrompt,
    scenePrompt: input.scenePrompt,
  });

  const res = await fetchImpl(`https://fal.run/${MUSE_IMAGE_2_T2I_ENDPOINT}`, {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      prompt,
      image_size: imageSize,
      output_format: 'png',
    }),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(
      `fal.ai Muse Image 2 master keyframe failed [${res.status}]: ${scrubText(err).slice(0, 320)}`
    );
  }

  const data = (await res.json()) as {
    images?: Array<{ url?: string }>;
    image?: { url?: string };
  };
  const remoteUrl = extractFalOutputImageUrl(data);
  const pngBuf = await downloadMuseImagePng(remoteUrl, deps);

  const seriesId = currentSeriesId(db);
  const slug = slugify(input.slug || input.episodeId || seriesId, 'episode');
  const exportsBase = path.resolve(deps?.exportsDir ?? path.resolve(process.cwd(), 'exports'));
  const outDir = path.join(exportsBase, 'style-bible');
  fs.mkdirSync(outDir, { recursive: true });
  const fileName = `${slug}-master-${randomUUID()}.png`;
  const absOutPath = path.join(outDir, fileName);
  fs.writeFileSync(absOutPath, pngBuf);

  const styleBible = setStyleBible(db, {
    episodeId: input.episodeId,
    masterKeyframePath: absOutPath,
    artDirectionPrompt: input.artDirectionPrompt,
    lookPresetId: input.lookPresetId,
  });

  const storedPath = styleBible.masterKeyframePath ?? toStoredStudioPath(absOutPath);

  log.info('style_bible.master_generated', {
    seriesId,
    scopeKey: styleBible.scopeKey,
    path: storedPath,
    bytes: pngBuf.length,
    costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
  });

  const precision = buildPrecisionMeta({
    timeResolutionMs: 0.1,
    uncertaintyNote: `Generated Episode Master Style Keyframe via ${MUSE_IMAGE_2_T2I_ENDPOINT} (${imageSize}, $${MUSE_IMAGE_2_EDIT_COST_USD.toFixed(2)}/img) and pinned to SQLite scope "${styleBible.scopeKey}".`,
  });

  return {
    styleBible,
    path: storedPath,
    prompt,
    endpoint: MUSE_IMAGE_2_T2I_ENDPOINT,
    imageSize,
    costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
    precision,
  };
}

/**
 * Generates a style-locked location/set plate via Meta Muse Image 2 ($0.01/img).
 * When a pinned `masterKeyframePath` exists in the style bible (or is explicitly passed),
 * uploads the master keyframe (plus any extra refs) to fal CDN v3 and calls
 * `https://fal.run/meta/muse-image-2/edit` with `image_urls: [masterUrl, ...extraRefs]`
 * so every set angle matches the Episode Master Style Keyframe. Otherwise uses
 * `https://fal.run/meta/muse-image-2`. Saves to `exports/style-bible/locations/<slug>-<uuid>.png`
 * and appends to `location_plates_json` in SQLite.
 */
export async function generateLocationPlateMuse2(
  db: DatabaseSync,
  rawInput: GenerateLocationPlateInput,
  deps?: StyleBibleDeps
): Promise<GenerateLocationPlateResult> {
  initStyleBibleTables(db);
  const input = generateLocationPlateInput.parse(rawInput);

  // Vet all caller-supplied paths BEFORE checking API keys or making network calls
  const explicitMasterPath = input.masterKeyframePath
    ? studioMediaPath(input.masterKeyframePath, 'Master style keyframe')
    : undefined;
  const vettedExtraRefs = (input.extraReferencePaths ?? []).map((refPath, idx) =>
    studioMediaPath(refPath, `Extra reference image #${idx + 1}`)
  );

  const currentBible = getStyleBible(db, input.episodeId);
  const pinnedMasterPath =
    explicitMasterPath ??
    (currentBible.masterKeyframePath
      ? studioMediaPath(currentBible.masterKeyframePath, 'Pinned master style keyframe')
      : undefined);

  const falKey = resolveFalKey(deps);
  const fetchImpl = deps?.fetchImpl ?? fetch;

  const imageSize = ASPECT_RATIO_TO_IMAGE_SIZE[input.aspectRatio];
  const usedMasterStyleLock = Boolean(pinnedMasterPath);
  const prompt = buildStyleBiblePrompt({
    artDirectionPrompt: currentBible.artDirectionPrompt,
    scenePrompt: input.sceneDetails,
    locationName: input.name,
    angleLabel: input.angleLabel,
    matchMasterStyle: usedMasterStyleLock,
  });

  const localRefs = [
    ...(pinnedMasterPath ? [pinnedMasterPath] : []),
    ...vettedExtraRefs,
  ];

  let endpoint: typeof MUSE_IMAGE_2_T2I_ENDPOINT | typeof MUSE_IMAGE_2_EDIT_ENDPOINT;
  let referenceCount = 0;
  let requestBody: Record<string, unknown>;

  if (localRefs.length > 0) {
    endpoint = MUSE_IMAGE_2_EDIT_ENDPOINT;
    const uploadedUrls: string[] = [];
    for (const refFile of localRefs) {
      uploadedUrls.push(await uploadImageToFalCdnV3(falKey, refFile, fetchImpl));
    }
    referenceCount = uploadedUrls.length;
    requestBody = {
      prompt,
      image_urls: uploadedUrls,
      image_size: imageSize,
      aspect_ratio: input.aspectRatio,
      output_format: 'png',
    };
  } else {
    endpoint = MUSE_IMAGE_2_T2I_ENDPOINT;
    requestBody = {
      prompt,
      image_size: imageSize,
      output_format: 'png',
    };
  }

  const res = await fetchImpl(`https://fal.run/${endpoint}`, {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requestBody),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(
      `fal.ai Muse Image 2 location plate failed [${res.status}]: ${scrubText(err).slice(0, 320)}`
    );
  }

  const data = (await res.json()) as {
    images?: Array<{ url?: string }>;
    image?: { url?: string };
  };
  const remoteUrl = extractFalOutputImageUrl(data);
  const pngBuf = await downloadMuseImagePng(remoteUrl, deps);

  const slug = slugify(`${input.name}-${input.angleLabel}`, 'location');
  const exportsBase = path.resolve(deps?.exportsDir ?? path.resolve(process.cwd(), 'exports'));
  const outDir = path.join(exportsBase, 'style-bible', 'locations');
  fs.mkdirSync(outDir, { recursive: true });
  const fileName = `${slug}-${randomUUID()}.png`;
  const absOutPath = path.join(outDir, fileName);
  fs.writeFileSync(absOutPath, pngBuf);

  const storedPath = toStoredStudioPath(absOutPath);
  const plate: LocationPlateRecord = {
    id: randomUUID(),
    name: input.name,
    angleLabel: input.angleLabel,
    path: storedPath,
    prompt,
    costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
    createdAt: new Date().toISOString(),
  };

  const nextPlates = [...currentBible.locationPlates, plate];
  const styleBible = setStyleBible(db, {
    episodeId: input.episodeId,
    locationPlates: nextPlates,
  });

  log.info('style_bible.location_plate_generated', {
    seriesId: styleBible.seriesId,
    scopeKey: styleBible.scopeKey,
    plateId: plate.id,
    name: plate.name,
    angleLabel: plate.angleLabel,
    endpoint,
    usedMasterStyleLock,
    referenceCount,
    costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
  });

  const precision = buildPrecisionMeta({
    timeResolutionMs: 0.1,
    uncertaintyNote: `Generated location plate "${plate.name}" (${plate.angleLabel}) via ${endpoint} ($${MUSE_IMAGE_2_EDIT_COST_USD.toFixed(2)}/img, masterStyleLock=${usedMasterStyleLock}, refs=${referenceCount}).`,
  });

  return {
    plate,
    styleBible,
    endpoint,
    usedMasterStyleLock,
    referenceCount,
    costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
    precision,
  };
}
