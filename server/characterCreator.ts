import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { getPropDef } from '../src/core/props';
import type { CharacterPalette, HairProxyStyle, PropId, ProportionPreset } from '../src/core/types';
import type { AnimeBonesDB, CharacterConceptRecord, CharacterSheetRecord, ConceptViewSlot } from './db';
import { currentServiceKey } from './settings';
import { openaiBaseUrl } from './serviceKeys';
import { addLogSecret, createLogger } from './logger';
import { runJob, updateJob } from './jobs';
import { fetchPublicHttps, optionalStudioMediaPath, sameOrigin, studioMediaPath } from './safePaths';
import { scrubText } from '../src/core/logShape';

const log = createLogger('characters');

export const CONCEPT_VIEW_LABELS: Record<ConceptViewSlot, string> = {
  main_portrait: 'Main Portrait (Face & Hair)',
  front_full: 'Full Body Front',
  action_pose: '3/4 Action Pose',
  side_back: 'Side & Back Detail',
  expressions: 'Expression Sheet',
};

export function buildConceptViewPrompt(
  input: CharacterPromptInput,
  viewSlot: ConceptViewSlot
): string {
  const propParts: string[] = [];
  const rp = getPropDef(input.rightHandProp);
  const lp = getPropDef(input.leftHandProp);
  if (rp.promptPhrase) propParts.push(`right hand ${rp.promptPhrase}`);
  if (lp.promptPhrase) propParts.push(`left hand ${lp.promptPhrase}`);
  if (input.showCloak) propParts.push('wearing flowing cloak/haori');

  const viewDirectives: Record<ConceptViewSlot, string> = {
    main_portrait:
      'High-detail anime character MAIN PORTRAIT (chest-up hero bust, slight 3/4 turn looking toward camera), sharp focus on eyes, hairstyle, jawline, collar, and facial expression, clean neutral studio backdrop.',
    front_full:
      'Clean orthographic FULL BODY FRONT VIEW anime character design standing in a confident neutral A-pose, full outfit visible from head to boots, flat studio lighting, neutral light-gray background.',
    action_pose:
      'Dynamic 3/4 ANIME ACTION POSE concept art showing character silhouette, cloak flow, and weapon/prop handling mid-motion, crisp sakuga linework, clean minimal backdrop.',
    side_back:
      'Clean orthographic SIDE PROFILE AND BACK VIEW anime character design showing hair volume from behind, cloak drape, back-of-jacket details, and boot silhouettes, flat neutral background.',
    expressions:
      '2x2 grid of 4 anime close-up FACIAL EXPRESSION BUSTS for the exact same character: (1) stoic neutral, (2) fierce battle shout, (3) confident smirk, (4) shocked recoil, clean white/gray studio sheet.',
  };

  return [
    viewDirectives[viewSlot],
    `Character: ${input.name} — ${input.archetype}.`,
    `Hair & face: ${input.hairDetails || input.hairStyle}, hair ${input.palette.hair}, skin ${input.palette.skin}.`,
    `Outfit & gear: ${input.outfitDetails}, primary ${input.palette.outfitPrimary}, secondary ${input.palette.outfitSecondary}, accent ${input.palette.accent}${propParts.length ? `, ${propParts.join(', ')}` : ''}.`,
    `Art direction: ${input.animeStyle}, crisp hand-drawn black ink outlines, clean 2-tone cel shading, zero 3D CGI rendering, no watermarks.`,
  ].join('\n');
}

export function saveConceptImageBuffer(
  db: AnimeBonesDB,
  opts: {
    characterId: string;
    viewSlot: ConceptViewSlot;
    prompt: string;
    buffer: Buffer;
    ext?: 'png' | 'webp' | 'jpg';
  }
): CharacterConceptRecord {
  const dir = getCharactersAssetDir();
  const safeSlug = opts.characterId.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  const id = `concept-${safeSlug}-${opts.viewSlot}-${Date.now()}`;
  const ext = opts.ext ?? 'png';
  const fileName = `${id}.${ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, opts.buffer);

  const rec: CharacterConceptRecord = {
    id,
    characterId: opts.characterId,
    viewSlot: opts.viewSlot,
    prompt: opts.prompt,
    imageUrl: `/assets/characters/${fileName}`,
    filePath,
    approved: true, // Auto-checked on import/generation so user can uncheck if they don't like it
    createdAt: Date.now(),
  };
  db.saveCharacterConcept(rec);
  log.info('concept.saved', { characterId: opts.characterId, viewSlot: opts.viewSlot, conceptId: id, ext, bytes: opts.buffer.length });
  return rec;
}

export interface GptImageParams {
  model?: string; // e.g. 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2'
  size?: 'auto' | '1536x1024' | '1024x1024' | '1024x1536';
  quality?: 'auto' | 'high' | 'medium' | 'low';
  background?: 'auto' | 'transparent' | 'opaque';
  output_format?: 'png' | 'webp' | 'jpeg';
  output_compression?: number; // 0..100 for webp/jpeg
  moderation?: 'auto' | 'low';
  input_fidelity?: 'low' | 'high'; // for /v1/images/edits with reference images
  n?: number; // 1..10
  user?: string;
  apiKey?: string;
  baseUrl?: string;
}

/**
 * Picks the key and address for an OpenAI call. The saved key only ever goes to the saved address.
 * A caller that names a different address must bring its own key; a caller key is the caller's to send.
 */
export function pickOpenAiTarget(
  opts: { apiKey?: string; baseUrl?: string },
  saved: { key: string; baseUrl: string }
): { apiKey: string; baseUrl: string } {
  const ownKey = (opts.apiKey ?? '').trim();
  const savedBase = saved.baseUrl.replace(/\/+$/, '');
  if (opts.baseUrl && !sameOrigin(opts.baseUrl, savedBase)) {
    if (!ownKey) throw new Error('A custom OpenAI address needs its own key. The saved key is only sent to the address set in Settings.');
    return { apiKey: ownKey, baseUrl: opts.baseUrl.replace(/\/+$/, '') };
  }
  return {
    apiKey: ownKey || saved.key.trim(),
    baseUrl: (opts.baseUrl || savedBase).replace(/\/+$/, ''),
  };
}

/** True when the bytes start like a PNG, JPEG or WebP file. */
export function isSupportedImage(buffer: Buffer): boolean {
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return true;
  return false;
}

/** True for an https address whose host is not this computer or a private network. */
export function isPublicHttpsUrl(input: string): boolean {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host === '[::1]' || host === '[::]' || host === '[::ffff:127.0.0.1]') return false;
  if (host.startsWith('[')) return false; // IPv6 literals are not fetched
  if (host === '0.0.0.0' || host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.')) return false;
  const m172 = /^172\.(\d+)\./.exec(host);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return false;
  return true;
}

async function decodeOpenAIImageItems(
  json: { data?: Array<{ b64_json?: string; url?: string }> }
): Promise<Buffer[]> {
  const items = json.data ?? [];
  if (items.length === 0) throw new Error('OpenAI Images API returned no image data.');
  const out: Buffer[] = [];
  for (const item of items) {
    if (item.b64_json) {
      out.push(Buffer.from(item.b64_json, 'base64'));
    } else if (item.url) {
      if (!isPublicHttpsUrl(item.url)) throw new Error('The image service returned an address the studio will not fetch.');
      // Resolves the host and checks every redirect, so the download cannot be pointed at this computer
      const imgRes = await fetchPublicHttps(item.url);
      if (!imgRes.ok) throw new Error(`Failed to download generated image (${imgRes.status}).`);
      out.push(Buffer.from(await imgRes.arrayBuffer()));
    }
  }
  return out;
}

type GptImageCall = GptImageParams & {
  prompt: string;
  referenceImagePaths?: string[];
  maskPath?: string;
};
type GptImageResult = { buffers: Buffer[]; ext: 'png' | 'webp' | 'jpg'; endpoint: 'generations' | 'edits'; jobId: string };

/**
 * Asks OpenAI for pictures. Shows in the render queue; `label` says what it is for, and the caller that
 * saves the picture adds the file to the job (`jobId` in the result).
 */
export async function callGptImageApi(opts: GptImageCall & { label?: string; shotId?: string }): Promise<GptImageResult> {
  let jobId = '';
  const label = opts.label || `Picture: ${opts.prompt.replace(/\s+/g, ' ').trim().slice(0, 60)}`;
  const result = await runJob({ service: 'openai', kind: 'image', label, shotId: opts.shotId }, async (job) => {
    jobId = job.id;
    return requestGptImages(opts);
  });
  return { ...result, jobId };
}

async function requestGptImages(opts: GptImageCall): Promise<Omit<GptImageResult, 'jobId'>> {
  // The saved key and address come from Settings. A caller may name its own key and address (see pickOpenAiTarget).
  const { apiKey, baseUrl } = pickOpenAiTarget(
    { apiKey: opts.apiKey, baseUrl: opts.baseUrl },
    { key: currentServiceKey('openai'), baseUrl: openaiBaseUrl() }
  );
  if (!apiKey) {
    log.warn('images.noKey', { provider: 'openai', model: opts.model || 'gpt-image-2.6-sunburst' });
    throw new Error('The studio has no OpenAI key. Add one under Settings, or make the picture in the ChatGPT app and paste it in.');
  }
  addLogSecret(apiKey);
  const model = opts.model || 'gpt-image-2.6-sunburst';
  const format = opts.output_format || 'png';
  const ext: 'png' | 'webp' | 'jpg' = format === 'jpeg' ? 'jpg' : format;

  // Caller-named pictures must sit in the studio library and be real images before anything is sent
  const refFiles = (opts.referenceImagePaths ?? [])
    .filter((p) => p && fs.existsSync(p))
    .map((p) => {
      const real = studioMediaPath(p, 'Reference picture');
      const buf = fs.readFileSync(real);
      if (!isSupportedImage(buf)) throw new Error('Reference picture is not a PNG, JPEG or WebP image.');
      return { path: real, buf };
    });
  const maskReal = opts.maskPath && fs.existsSync(opts.maskPath) ? optionalStudioMediaPath(opts.maskPath, 'Mask picture') : undefined;
  const maskBuf = maskReal ? fs.readFileSync(maskReal) : undefined;
  if (maskBuf && !isSupportedImage(maskBuf)) throw new Error('Mask picture is not a PNG, JPEG or WebP image.');
  const usesEdits = refFiles.length > 0 || Boolean(maskReal);
  const callData = {
    provider: 'openai',
    model,
    endpoint: usesEdits ? 'edits' : 'generations',
    size: opts.size,
    quality: opts.quality,
    promptChars: opts.prompt.length,
    refs: refFiles.length,
    masked: Boolean(maskReal),
    n: opts.n ?? 1,
  };
  const started = Date.now();
  const failed = (error: unknown, extra: Record<string, unknown> = {}) => {
    log.error('images.failed', error, { ...callData, ...extra, durationMs: Date.now() - started });
    return error;
  };
  log.info('images.started', callData);

  // If reference images or a mask are provided, use /v1/images/edits (multipart FormData)
  if (usesEdits) {
    const form = new FormData();
    form.append('model', model);
    form.append('prompt', opts.prompt);
    if (opts.size) form.append('size', opts.size);
    if (opts.quality) form.append('quality', opts.quality);
    if (opts.background) form.append('background', opts.background);
    if (opts.output_format) form.append('output_format', opts.output_format);
    if (opts.output_compression !== undefined) form.append('output_compression', String(opts.output_compression));
    if (opts.moderation) form.append('moderation', opts.moderation);
    // Only the gpt-image-1 models take input_fidelity; the gpt-image-2 family refuses the whole call when it is sent
    if (opts.input_fidelity && /^gpt-image-1/.test(model)) form.append('input_fidelity', opts.input_fidelity);
    if (opts.n !== undefined) form.append('n', String(opts.n));
    if (opts.user) form.append('user', opts.user);

    for (const ref of refFiles) {
      const refPath = ref.path;
      const mime = refPath.endsWith('.webp') ? 'image/webp' : refPath.endsWith('.jpg') || refPath.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
      form.append('image[]', new Blob([ref.buf], { type: mime }), path.basename(refPath));
    }
    if (maskReal && maskBuf) {
      form.append('mask', new Blob([maskBuf], { type: 'image/png' }), path.basename(maskReal));
    }

    const res = await fetch(`${baseUrl}/images/edits`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    }).catch((error: unknown) => {
      throw failed(error);
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw failed(new Error(`OpenAI Images Edits API (${model}) failed [${res.status}]: ${scrubText(errText).slice(0, 350)}`), { status: res.status });
    }
    const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const buffers = await decodeOpenAIImageItems(json).catch((error: unknown) => {
      throw failed(error);
    });
    log.info('images.finished', { ...callData, count: buffers.length, ext, durationMs: Date.now() - started });
    return { buffers, ext, endpoint: 'edits' };
  }

  // Standard /v1/images/generations JSON call
  const payload: Record<string, unknown> = {
    model,
    prompt: opts.prompt,
    n: opts.n ?? 1,
  };
  if (opts.size) payload.size = opts.size;
  if (opts.quality) payload.quality = opts.quality;
  if (opts.background) payload.background = opts.background;
  if (opts.output_format) payload.output_format = opts.output_format;
  if (opts.output_compression !== undefined) payload.output_compression = opts.output_compression;
  if (opts.moderation) payload.moderation = opts.moderation;
  if (opts.user) payload.user = opts.user;

  const res = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  }).catch((error: unknown) => {
    throw failed(error);
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw failed(new Error(`OpenAI Images API (${model}) failed [${res.status}]: ${scrubText(errText).slice(0, 350)}`), { status: res.status });
  }
  const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
  const buffers = await decodeOpenAIImageItems(json).catch((error: unknown) => {
    throw failed(error);
  });
  log.info('images.finished', { ...callData, count: buffers.length, ext, durationMs: Date.now() - started });
  return { buffers, ext, endpoint: 'generations' };
}

export async function generateConceptViewViaOpenAI(
  db: AnimeBonesDB,
  opts: GptImageParams & {
    characterId: string;
    viewSlot: ConceptViewSlot;
    prompt: string;
    referenceImagePaths?: string[];
    maskPath?: string;
  }
): Promise<CharacterConceptRecord> {
  const { buffers, ext, jobId } = await log.span(
    'concept.generate',
    { characterId: opts.characterId, viewSlot: opts.viewSlot, promptChars: opts.prompt.length },
    () => callGptImageApi({ ...opts, n: 1, label: `${conceptCharacterName(db, opts.characterId)}: ${CONCEPT_VIEW_LABELS[opts.viewSlot]}` })
  );
  const concept = saveConceptImageBuffer(db, {
    characterId: opts.characterId,
    viewSlot: opts.viewSlot,
    prompt: opts.prompt,
    buffer: buffers[0],
    ext,
  });
  updateJob(jobId, { refId: concept.id, outputPath: concept.filePath });
  return concept;
}

/** The cast member's name for the queue, or the id when it cannot be looked up. */
function conceptCharacterName(db: AnimeBonesDB, characterId: string): string {
  try {
    const row = db.raw.prepare('SELECT name FROM character_roster WHERE id = ?').get(characterId) as { name?: string } | undefined;
    return row?.name || characterId;
  } catch {
    return characterId;
  }
}

export interface CharacterPromptInput {
  name: string;
  archetype: string;
  hairDetails: string;
  outfitDetails: string;
  animeStyle: string;
  sheetLayout: 'turnaround_expressions' | 'three_view' | 'hero_key_art';
  proportion: ProportionPreset;
  hairStyle: HairProxyStyle;
  rightHandProp: PropId;
  leftHandProp: PropId;
  showCloak: boolean;
  palette: CharacterPalette;
}

export function buildCharacterSheetPrompt(input: CharacterPromptInput): string {
  const layoutText =
    input.sheetLayout === 'turnaround_expressions'
      ? 'Full professional anime character production model sheet (settei): 4 full-body orthographic turnaround views (front, 3/4, side profile, back) aligned horizontally, plus 4 close-up facial expression busts (neutral, fierce battle shout, smirk, shocked) along the top corner, clean flat light-gray studio background.'
      : input.sheetLayout === 'three_view'
        ? 'Clean 3-view anime character reference turnaround sheet (front view, side profile, back view), neutral A-pose standing straight, uniform flat studio lighting, pure neutral gray background.'
        : 'High-detail anime character key visual standing full-body in a dynamic hero pose with crisp cel shading, dramatic rim light, and clean studio backdrop.';

  const propParts: string[] = [];
  const rp = getPropDef(input.rightHandProp);
  const lp = getPropDef(input.leftHandProp);
  if (rp.promptPhrase) propParts.push(`right hand ${rp.promptPhrase}`);
  if (lp.promptPhrase) propParts.push(`left hand ${lp.promptPhrase}`);
  if (input.showCloak) propParts.push('wearing flowing anime cloak/haori');

  const ratioMap: Record<ProportionPreset, string> = {
    shonen: 'athletic shonen anime proportions (1:7 head-to-body ratio)',
    seinen: 'tall sharp seinen anime proportions (1:7.5 head-to-body ratio)',
    shojo: 'slender expressive shojo anime proportions (1:6.5 head-to-body ratio)',
    chibi: 'stylized cute chibi anime proportions (1:3.5 head-to-body ratio)',
    child: 'realistic child proportions, about ten years old (1:5.5 head-to-body ratio)',
  };

  return [
    `${layoutText}`,
    `Character: ${input.name} — ${input.archetype}.`,
    `Anatomy & silhouette: ${ratioMap[input.proportion]}.`,
    `Hair & face: ${input.hairDetails || `${input.hairStyle} anime hairstyle`}, hair color ${input.palette.hair}, skin tone ${input.palette.skin}.`,
    `Outfit & gear: ${input.outfitDetails || 'detailed anime combat attire'}, primary color ${input.palette.outfitPrimary}, secondary color ${input.palette.outfitSecondary}, accent color ${input.palette.accent}${propParts.length ? `, ${propParts.join(', ')}` : ''}.`,
    `Art direction: ${input.animeStyle}, razor-sharp hand-drawn ink line art, crisp 2-tone cel shading, high costume detail, consistent proportions across every view, zero 3D CGI rendering, no watermarks or unreadable text.`,
  ].join('\n');
}

export function getCharactersAssetDir(): string {
  const dir = path.resolve(process.cwd(), 'assets', 'characters');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveSheetImageBuffer(
  db: AnimeBonesDB,
  opts: {
    shotId: string;
    actorId: string;
    name: string;
    prompt: string;
    model: string;
    source: 'openai-api' | 'chatgpt-desktop';
    buffer: Buffer;
    ext?: 'png' | 'webp' | 'jpg';
  }
): CharacterSheetRecord {
  const dir = getCharactersAssetDir();
  const safeSlug = opts.actorId.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  const id = `sheet-${safeSlug}-${Date.now()}`;
  const ext = opts.ext ?? 'png';
  const fileName = `${id}.${ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, opts.buffer);

  const rec: CharacterSheetRecord = {
    id,
    shotId: opts.shotId,
    actorId: opts.actorId,
    name: opts.name,
    prompt: opts.prompt,
    model: opts.model,
    source: opts.source,
    imageUrl: `/assets/characters/${fileName}`,
    filePath,
    createdAt: Date.now(),
  };
  db.saveCharacterSheet(rec);
  log.info('sheet.saved', { actorId: opts.actorId, shotId: opts.shotId, sheetId: id, source: opts.source, model: opts.model, ext, bytes: opts.buffer.length });
  return rec;
}

export async function generateCharacterSheetViaOpenAI(
  db: AnimeBonesDB,
  opts: GptImageParams & {
    shotId: string;
    actorId: string;
    name: string;
    prompt: string;
    referenceImagePaths?: string[];
    maskPath?: string;
  }
): Promise<CharacterSheetRecord> {
  const { buffers, ext, jobId } = await log.span(
    'sheet.generate',
    { shotId: opts.shotId, actorId: opts.actorId, promptChars: opts.prompt.length },
    () => callGptImageApi({ ...opts, n: 1, label: `${opts.name || opts.actorId}: character sheet` })
  );

  const sheet = saveSheetImageBuffer(db, {
    shotId: opts.shotId,
    actorId: opts.actorId,
    name: opts.name,
    prompt: opts.prompt,
    model: opts.model || 'gpt-image-2.6-sunburst',
    source: 'openai-api',
    buffer: buffers[0],
    ext,
  });
  updateJob(jobId, { refId: sheet.id, outputPath: sheet.filePath });
  return sheet;
}

export function launchLocalChatGPTDesktop(): Promise<{ launched: boolean; method: string }> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      // Find & launch installed Windows ChatGPT Desktop app (MSIX/Store), fallback to chatgpt.com
      const psScript = `
        $pkg = Get-AppxPackage -Name '*OpenAI.ChatGPT*' -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($pkg) {
          $aumid = "$($pkg.PackageFamilyName)!App"
          Start-Process "explorer.exe" "shell:AppsFolder\\$aumid"
          Write-Output "chatgpt-desktop-msix"
        } else {
          Start-Process "https://chatgpt.com/"
          Write-Output "chatgpt-web-fallback"
        }
      `;
      execFile('powershell.exe', ['-NoProfile', '-Command', psScript], (err, stdout) => {
        if (err) {
          log.warn('chatgpt.launch.failed', { platform: 'win32' }, err);
          resolve({ launched: false, method: err.message });
        } else {
          const method = stdout.trim() || 'chatgpt-desktop';
          log.info('chatgpt.launched', { platform: 'win32', method });
          resolve({ launched: true, method });
        }
      });
    } else if (process.platform === 'darwin') {
      execFile('open', ['-a', 'ChatGPT'], (err) => {
        if (err) {
          log.warn('chatgpt.launch.fallback', { platform: 'darwin', method: 'chatgpt-web-fallback' }, err);
          execFile('open', ['https://chatgpt.com/'], () =>
            resolve({ launched: true, method: 'chatgpt-web-fallback' })
          );
        } else {
          log.info('chatgpt.launched', { platform: 'darwin', method: 'chatgpt-macos' });
          resolve({ launched: true, method: 'chatgpt-macos' });
        }
      });
    } else {
      log.warn('chatgpt.launch.unsupported', { platform: process.platform });
      resolve({ launched: false, method: 'unsupported-os' });
    }
  });
}
