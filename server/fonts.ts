import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { createLogger } from './logger';
import { fetchPublicHttps, isHttpsHostUnder } from './safePaths';

const log = createLogger('fonts');

export const FONTS_DIR = () => path.resolve('assets', 'fonts');
const CATALOG_CACHE_FILE = () => path.join(FONTS_DIR(), '.google-fonts-catalog.json');
const MANIFEST_FILE = () => path.join(FONTS_DIR(), 'manifest.json');
const CATALOG_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export type AnimeFontTag =
  | 'japanese_mincho'
  | 'japanese_brush'
  | 'japanese_gothic'
  | 'thriller_tactical'
  | 'cyber_hud'
  | 'prestige_serif'
  | 'action_impact'
  | 'clean_subtitle';

export const animeFontTagSchema = z.enum([
  'japanese_mincho',
  'japanese_brush',
  'japanese_gothic',
  'thriller_tactical',
  'cyber_hud',
  'prestige_serif',
  'action_impact',
  'clean_subtitle',
]);

export interface GoogleFontEntry {
  family: string;
  category: 'serif' | 'sans-serif' | 'display' | 'handwriting' | 'monospace';
  subsets: string[];
  weights: number[];
  animeTags: AnimeFontTag[];
  recommendedFor?: string;
}

export interface InstalledFontRecord {
  family: string;
  slug: string;
  source: 'google' | 'custom';
  category: string;
  subsets: string[];
  animeTags: AnimeFontTag[];
  files: Array<{
    weight: number;
    italic: boolean;
    relativePath: string;
    bytes: number;
  }>;
  installedAt: string;
}

export const CURATED_ANIME_FONTS: readonly GoogleFontEntry[] = [
  {
    family: 'Shippori Mincho',
    category: 'serif',
    subsets: ['japanese', 'latin'],
    weights: [400, 600, 700, 800],
    animeTags: ['japanese_mincho', 'prestige_serif'],
    recommendedFor: 'Prestige Japanese episode titles, vertical tategaki title cards, period/samurai drama',
  },
  {
    family: 'Noto Serif JP',
    category: 'serif',
    subsets: ['japanese', 'latin'],
    weights: [400, 600, 700, 900],
    animeTags: ['japanese_mincho', 'prestige_serif'],
    recommendedFor: 'Classic Evangelion/Monogatari sharp Mincho title cards and stark white-on-black episode titles',
  },
  {
    family: 'Zen Old Mincho',
    category: 'serif',
    subsets: ['japanese', 'latin'],
    weights: [400, 700, 900],
    animeTags: ['japanese_mincho', 'prestige_serif'],
    recommendedFor: 'Atmospheric historical anime titles and tragic chapter headers',
  },
  {
    family: 'Yuji Syuku',
    category: 'serif',
    subsets: ['japanese', 'latin'],
    weights: [400],
    animeTags: ['japanese_brush', 'japanese_mincho'],
    recommendedFor: 'Hand-brushed samurai kanji titles, sword-form callouts, traditional end cards (終)',
  },
  {
    family: 'Yuji Boku',
    category: 'handwriting',
    subsets: ['japanese', 'latin'],
    weights: [400],
    animeTags: ['japanese_brush', 'action_impact'],
    recommendedFor: 'Aggressive sumi-e ink brush strokes for boss reveals and combat titles',
  },
  {
    family: 'Dela Gothic One',
    category: 'display',
    subsets: ['japanese', 'latin'],
    weights: [400],
    animeTags: ['japanese_gothic', 'action_impact'],
    recommendedFor: 'Ultra-heavy Trigger/MAPPA style shonen impact title slams and attack callouts',
  },
  {
    family: 'Noto Sans JP',
    category: 'sans-serif',
    subsets: ['japanese', 'latin'],
    weights: [400, 500, 700, 900],
    animeTags: ['japanese_gothic', 'clean_subtitle'],
    recommendedFor: 'Clean broadcast subtitles, modern anime UI captions, bilingual JP/EN cards',
  },
  {
    family: 'Zen Kaku Gothic New',
    category: 'sans-serif',
    subsets: ['japanese', 'latin'],
    weights: [400, 700, 900],
    animeTags: ['japanese_gothic', 'thriller_tactical'],
    recommendedFor: 'Sleek urban thriller titles and sharp modern Japanese typography',
  },
  {
    family: 'M PLUS 1p',
    category: 'sans-serif',
    subsets: ['japanese', 'latin'],
    weights: [400, 700, 800],
    animeTags: ['japanese_gothic', 'clean_subtitle'],
    recommendedFor: 'Crisp legible anime subtitles and character lower-thirds',
  },
  {
    family: 'Chakra Petch',
    category: 'sans-serif',
    subsets: ['latin'],
    weights: [400, 600, 700],
    animeTags: ['thriller_tactical', 'cyber_hud'],
    recommendedFor: 'Limit Breakers tactical thriller titles, emergency broadcasts, and angular character plates',
  },
  {
    family: 'Oswald',
    category: 'sans-serif',
    subsets: ['latin'],
    weights: [400, 600, 700],
    animeTags: ['thriller_tactical', 'action_impact'],
    recommendedFor: 'Condensed dark thriller episode titles, boxing gym/district headers, and bold trailers',
  },
  {
    family: 'Bebas Neue',
    category: 'display',
    subsets: ['latin'],
    weights: [400],
    animeTags: ['action_impact', 'thriller_tactical'],
    recommendedFor: 'High-impact all-caps chapter cards, fight eyecatches, and stark cliffhanger titles',
  },
  {
    family: 'Anton',
    category: 'sans-serif',
    subsets: ['latin'],
    weights: [400],
    animeTags: ['action_impact'],
    recommendedFor: 'Massive heavy title slams and high-contrast sakuga chapter cards',
  },
  {
    family: 'Barlow Condensed',
    category: 'sans-serif',
    subsets: ['latin'],
    weights: [400, 600, 700, 800],
    animeTags: ['thriller_tactical', 'clean_subtitle'],
    recommendedFor: 'Refined cinema thriller chyrons, time/location stamps, and sleek end credits',
  },
  {
    family: 'Share Tech Mono',
    category: 'monospace',
    subsets: ['latin'],
    weights: [400],
    animeTags: ['cyber_hud', 'thriller_tactical'],
    recommendedFor: 'Emergency alerts, timestamps (02:41:14), dossier readouts, and surveillance HUD overlays',
  },
  {
    family: 'JetBrains Mono',
    category: 'monospace',
    subsets: ['latin'],
    weights: [400, 600, 700],
    animeTags: ['cyber_hud', 'thriller_tactical'],
    recommendedFor: 'Clean technical location/date stamps and scientific Breaker field logs',
  },
  {
    family: 'Orbitron',
    category: 'sans-serif',
    subsets: ['latin'],
    weights: [500, 700, 900],
    animeTags: ['cyber_hud'],
    recommendedFor: 'Sci-fi HUD counters, emergency sirens, and futuristic tech readouts',
  },
  {
    family: 'Cinzel',
    category: 'serif',
    subsets: ['latin'],
    weights: [400, 600, 700, 900],
    animeTags: ['prestige_serif'],
    recommendedFor: 'Theatrical epic English titles (The Gate of Two Rains, dark fantasy & prestige openings)',
  },
  {
    family: 'Cormorant Garamond',
    category: 'serif',
    subsets: ['latin'],
    weights: [400, 600, 700],
    animeTags: ['prestige_serif'],
    recommendedFor: 'Poetic memory/flashback captions, literary epigraphs, and delicate emotional subtitles',
  },
  {
    family: 'Inter',
    category: 'sans-serif',
    subsets: ['latin'],
    weights: [400, 600, 700],
    animeTags: ['clean_subtitle'],
    recommendedFor: 'Broadcast-clean readable English subtitles and minimal credits',
  },
];

const CURATED_BY_LOWER = new Map(CURATED_ANIME_FONTS.map((f) => [f.family.toLowerCase(), f]));

export function fontSlug(family: string): string {
  return family
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'font';
}

function inferTagsForCatalogFont(entry: {
  family: string;
  category: string;
  subsets: string[];
}): AnimeFontTag[] {
  const curated = CURATED_BY_LOWER.get(entry.family.toLowerCase());
  if (curated) return [...curated.animeTags];
  const tags: AnimeFontTag[] = [];
  const isJp = entry.subsets.includes('japanese');
  const cat = entry.category.toLowerCase();
  if (isJp) {
    if (cat === 'serif') tags.push('japanese_mincho');
    else if (cat === 'handwriting') tags.push('japanese_brush');
    else tags.push('japanese_gothic');
  }
  if (cat === 'monospace') tags.push('cyber_hud');
  if (cat === 'serif' && !isJp) tags.push('prestige_serif');
  if (cat === 'display') tags.push('action_impact');
  if (cat === 'sans-serif' && !isJp) tags.push('clean_subtitle');
  return tags;
}

function parseGoogleMetadataCatalog(rawText: string): GoogleFontEntry[] {
  // Google Fonts metadata endpoint prefixes JSON with `)]}'\n` XSSI guard
  const cleaned = rawText.replace(/^\)\]\}'\s*/, '');
  const parsed = JSON.parse(cleaned) as {
    familyMetadataList?: Array<{
      family?: string;
      category?: string;
      subsets?: string[];
      fonts?: Record<string, unknown>;
    }>;
  };
  const out: GoogleFontEntry[] = [];
  for (const item of parsed.familyMetadataList ?? []) {
    const family = item.family?.trim();
    if (!family) continue;
    const rawCat = (item.category ?? 'sans-serif').toLowerCase().replace(/\s+/g, '-');
    const category = (['serif', 'sans-serif', 'display', 'handwriting', 'monospace'].includes(rawCat)
      ? rawCat
      : 'sans-serif') as GoogleFontEntry['category'];
    const subsets = Array.isArray(item.subsets) ? item.subsets.map(String) : ['latin'];
    const weightSet = new Set<number>();
    for (const key of Object.keys(item.fonts ?? {})) {
      const m = key.match(/^(\d{3})/);
      if (m) weightSet.add(Number(m[1]));
    }
    const weights = weightSet.size ? Array.from(weightSet).sort((a, b) => a - b) : [400];
    const curated = CURATED_BY_LOWER.get(family.toLowerCase());
    out.push({
      family,
      category,
      subsets,
      weights,
      animeTags: inferTagsForCatalogFont({ family, category, subsets }),
      ...(curated?.recommendedFor ? { recommendedFor: curated.recommendedFor } : {}),
    });
  }
  return out;
}

let memoryCatalog: { loadedAt: number; fonts: GoogleFontEntry[]; source: 'live' | 'disk-cache' | 'curated-offline' } | null = null;

/**
 * Loads the full 1,700+ Google Fonts catalog (cached locally for 7 days in assets/fonts/.google-fonts-catalog.json),
 * with seamless offline fallback to CURATED_ANIME_FONTS.
 */
export async function loadGoogleFontsCatalog(forceRefresh = false): Promise<{
  fonts: GoogleFontEntry[];
  source: 'live' | 'disk-cache' | 'curated-offline';
}> {
  if (!forceRefresh && memoryCatalog && Date.now() - memoryCatalog.loadedAt < CATALOG_TTL_MS) {
    return { fonts: memoryCatalog.fonts, source: memoryCatalog.source };
  }

  const cachePath = CATALOG_CACHE_FILE();
  if (!forceRefresh) {
    try {
      const st = await fs.stat(cachePath);
      if (Date.now() - st.mtimeMs < CATALOG_TTL_MS) {
        const raw = await fs.readFile(cachePath, 'utf8');
        const fonts = JSON.parse(raw) as GoogleFontEntry[];
        if (Array.isArray(fonts) && fonts.length > 0) {
          memoryCatalog = { loadedAt: st.mtimeMs, fonts, source: 'disk-cache' };
          return { fonts, source: 'disk-cache' };
        }
      }
    } catch {
      // Cache miss
    }
  }

  try {
    const res = await fetchPublicHttps('https://fonts.google.com/metadata/fonts', {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const fonts = parseGoogleMetadataCatalog(text);
    if (fonts.length > 0) {
      await fs.mkdir(FONTS_DIR(), { recursive: true });
      await fs.writeFile(cachePath, JSON.stringify(fonts), 'utf8').catch(() => {});
      memoryCatalog = { loadedAt: Date.now(), fonts, source: 'live' };
      log.info('fonts.catalog_loaded', { count: fonts.length, source: 'live' });
      return { fonts, source: 'live' };
    }
  } catch (err) {
    log.warn('fonts.catalog_offline_fallback', undefined, err);
  }

  const fallback = [...CURATED_ANIME_FONTS];
  memoryCatalog = { loadedAt: Date.now(), fonts: fallback, source: 'curated-offline' };
  return { fonts: fallback, source: 'curated-offline' };
}

export const searchGoogleFontsInput = z.object({
  query: z.string().trim().optional().describe('Optional font name or keyword filter (e.g. "Mincho", "Cinzel", "Oswald", "Mono").'),
  category: z.enum(['serif', 'sans-serif', 'display', 'handwriting', 'monospace']).optional().describe('Optional typography category filter.'),
  subset: z.string().trim().optional().describe('Optional script subset filter (e.g. "japanese", "latin", "korean").'),
  animeTag: animeFontTagSchema.optional().describe('Optional anime production role tag (e.g. "japanese_mincho", "thriller_tactical", "cyber_hud").'),
  curatedOnly: z.boolean().default(false).describe('When true, only search the 20 hand-picked studio anime/thriller recommendations.'),
  limit: z.number().int().min(1).max(100).default(25).describe('Maximum results to return (default 25).'),
});

export async function searchGoogleFonts(rawInput: z.input<typeof searchGoogleFontsInput>) {
  const input = searchGoogleFontsInput.parse(rawInput);
  const { fonts, source } = input.curatedOnly
    ? { fonts: [...CURATED_ANIME_FONTS], source: 'curated-offline' as const }
    : await loadGoogleFontsCatalog();

  const installed = await listInstalledFonts();
  const installedSet = new Set(installed.map((f) => f.family.toLowerCase()));

  const q = input.query?.toLowerCase();
  const subset = input.subset?.toLowerCase();

  let matches = fonts.filter((f) => {
    if (input.category && f.category !== input.category) return false;
    if (subset && !f.subsets.some((s) => s.toLowerCase() === subset)) return false;
    if (input.animeTag && !f.animeTags.includes(input.animeTag)) return false;
    if (q) {
      const hay = `${f.family} ${f.category} ${f.animeTags.join(' ')} ${f.recommendedFor ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Rank curated anime recommendations + exact prefix matches first!
  matches.sort((a, b) => {
    const aCur = CURATED_BY_LOWER.has(a.family.toLowerCase()) ? 1 : 0;
    const bCur = CURATED_BY_LOWER.has(b.family.toLowerCase()) ? 1 : 0;
    if (q) {
      const aExact = a.family.toLowerCase() === q ? 2 : a.family.toLowerCase().startsWith(q) ? 1 : 0;
      const bExact = b.family.toLowerCase() === q ? 2 : b.family.toLowerCase().startsWith(q) ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }
    if (aCur !== bCur) return bCur - aCur;
    return a.family.localeCompare(b.family);
  });

  const totalMatches = matches.length;
  matches = matches.slice(0, input.limit);

  return {
    catalogSource: source,
    catalogSize: fonts.length,
    totalMatches,
    returned: matches.length,
    fonts: matches.map((f) => ({
      ...f,
      installed: installedSet.has(f.family.toLowerCase()),
    })),
  };
}

async function readManifest(): Promise<Record<string, InstalledFontRecord>> {
  try {
    const raw = await fs.readFile(MANIFEST_FILE(), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, InstalledFontRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeManifest(manifest: Record<string, InstalledFontRecord>): Promise<void> {
  await fs.mkdir(FONTS_DIR(), { recursive: true });
  await fs.writeFile(MANIFEST_FILE(), JSON.stringify(manifest, null, 2), 'utf8');
}

/**
 * Lists all fonts currently installed in `assets/fonts/` (both Google Fonts and custom user .ttf/.otf files).
 */
export async function listInstalledFonts(): Promise<InstalledFontRecord[]> {
  const dir = FONTS_DIR();
  const manifest = await readManifest();
  const knownFiles = new Set<string>();
  const results: InstalledFontRecord[] = [];

  for (const rec of Object.values(manifest)) {
    const validFiles: InstalledFontRecord['files'] = [];
    for (const f of rec.files) {
      const abs = path.resolve(f.relativePath);
      try {
        const st = await fs.stat(abs);
        if (st.isFile()) {
          validFiles.push({ ...f, bytes: st.size });
          knownFiles.add(path.basename(abs).toLowerCase());
        }
      } catch {
        // File removed on disk
      }
    }
    if (validFiles.length > 0) {
      results.push({ ...rec, files: validFiles });
    }
  }

  // Also discover any manually dropped .ttf / .otf files in assets/fonts/
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile() || !/\.(ttf|otf)$/i.test(e.name)) continue;
      if (knownFiles.has(e.name.toLowerCase())) continue;
      const abs = path.join(dir, e.name);
      const st = await fs.stat(abs);
      const baseName = e.name.replace(/\.(ttf|otf)$/i, '').replace(/[-_]+/g, ' ');
      results.push({
        family: baseName,
        slug: fontSlug(baseName),
        source: 'custom',
        category: 'custom',
        subsets: ['unknown'],
        animeTags: [],
        files: [{ weight: 400, italic: false, relativePath: `assets/fonts/${e.name}`, bytes: st.size }],
        installedAt: st.mtime.toISOString(),
      });
    }
  } catch {
    // assets/fonts does not exist yet
  }

  return results.sort((a, b) => a.family.localeCompare(b.family));
}

export interface ParsedCssFace {
  weight: number;
  italic: boolean;
  url: string;
}

/**
 * Extracts @font-face weight, italic, and direct TTF/OTF download URLs from Google Fonts CSS2 response.
 */
export function parseGoogleFontCssFaces(cssText: string): ParsedCssFace[] {
  const faces: ParsedCssFace[] = [];
  const blocks = cssText.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  for (const block of blocks) {
    const urlMatch = block.match(/url\((['"]?)(https:\/\/fonts\.gstatic\.com\/[^\s)'"]+\.(?:ttf|otf))\1\)/i);
    if (!urlMatch) continue;
    const weightMatch = block.match(/font-weight:\s*(\d{3})/);
    const styleMatch = block.match(/font-style:\s*(italic|normal)/i);
    faces.push({
      weight: weightMatch ? Number(weightMatch[1]) : 400,
      italic: (styleMatch?.[1] ?? 'normal').toLowerCase() === 'italic',
      url: urlMatch[2],
    });
  }
  return faces;
}

export const installGoogleFontInput = z.object({
  family: z.string().trim().min(1).max(120).describe('Exact Google Font family name (e.g. "Shippori Mincho", "Chakra Petch", "Cinzel", "Oswald").'),
  weights: z
    .array(z.number().int().min(100).max(900))
    .min(1)
    .max(6)
    .optional()
    .describe('Optional font weights to install (e.g. [400, 700]). Defaults to regular + bold when supported.'),
  force: z.boolean().default(false).describe('Re-download even if already installed in assets/fonts/.'),
});

/**
 * Downloads a Google Font's TrueType (.ttf) files into `assets/fonts/` so FFmpeg libass (`fontsdir`),
 * broadcast PNG title cards, and the Studio UI can all render it offline with zero API key.
 */
export async function installGoogleFont(
  rawInput: z.input<typeof installGoogleFontInput>
): Promise<{ installed: InstalledFontRecord; cached: boolean }> {
  const input = installGoogleFontInput.parse(rawInput);
  const { fonts } = await loadGoogleFontsCatalog();
  const match = fonts.find((f) => f.family.toLowerCase() === input.family.toLowerCase());
  const canonicalFamily = match?.family ?? input.family.trim();
  const slug = fontSlug(canonicalFamily);

  const manifest = await readManifest();
  if (!input.force && manifest[slug]) {
    const existing = (await listInstalledFonts()).find((f) => f.slug === slug);
    if (existing && existing.files.length > 0) {
      return { installed: existing, cached: true };
    }
  }

  // Pick valid available weights
  const availableWeights = match?.weights ?? [400, 700];
  let wantedWeights: number[];
  if (input.weights?.length) {
    wantedWeights = input.weights.map((w) =>
      availableWeights.reduce((best, cur) => (Math.abs(cur - w) < Math.abs(best - w) ? cur : best), availableWeights[0])
    );
    wantedWeights = Array.from(new Set(wantedWeights)).sort((a, b) => a - b);
  } else {
    const preferred = [400, 700].filter((w) => availableWeights.includes(w));
    wantedWeights = preferred.length ? preferred : [availableWeights[0]];
  }

  const familyQuery =
    wantedWeights.length === 1 && wantedWeights[0] === 400
      ? encodeURIComponent(canonicalFamily).replace(/%20/g, '+')
      : `${encodeURIComponent(canonicalFamily).replace(/%20/g, '+')}:wght@${wantedWeights.join(';')}`;

  const cssUrl = `https://fonts.googleapis.com/css2?family=${familyQuery}&display=swap`;
  if (!isHttpsHostUnder(cssUrl, ['fonts.googleapis.com'])) {
    throw new Error('Invalid Google Fonts CSS URL.');
  }
  const cssRes = await fetch(cssUrl, {
    headers: { 'User-Agent': 'curl/8.0' }, // returns direct TrueType .ttf URLs!
    signal: AbortSignal.timeout(15000),
  });
  if (!cssRes.ok) {
    throw new Error(
      `Google Fonts could not find "${canonicalFamily}" (HTTP ${cssRes.status}). Call search_google_fonts to verify exact spelling.`
    );
  }
  const cssText = await cssRes.text();
  let faces = parseGoogleFontCssFaces(cssText);

  // Fallback: retry without explicit wght axis if font only offers default regular face
  if (!faces.length) {
    const fallbackUrl = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(canonicalFamily).replace(/%20/g, '+')}&display=swap`;
    if (isHttpsHostUnder(fallbackUrl, ['fonts.googleapis.com'])) {
      const fbRes = await fetch(fallbackUrl, {
        headers: { 'User-Agent': 'curl/8.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (fbRes.ok) faces = parseGoogleFontCssFaces(await fbRes.text());
    }
  }

  if (!faces.length) {
    throw new Error(`No downloadable TTF/OTF font files were returned by Google Fonts for "${canonicalFamily}".`);
  }

  // Deduplicate by (weight, italic), keeping the last face (Google CSS puts latin/full composite last)
  const byVariant = new Map<string, ParsedCssFace>();
  for (const face of faces) {
    byVariant.set(`${face.weight}-${face.italic ? 'i' : 'n'}`, face);
  }

  await fs.mkdir(FONTS_DIR(), { recursive: true });
  const savedFiles: InstalledFontRecord['files'] = [];

  for (const face of byVariant.values()) {
    if (!isHttpsHostUnder(face.url, ['fonts.gstatic.com'])) continue;
    const ext = face.url.toLowerCase().endsWith('.otf') ? '.otf' : '.ttf';
    const fileName = `${slug}-${face.weight}${face.italic ? 'i' : ''}${ext}`;
    const absPath = path.join(FONTS_DIR(), fileName);
    const fontRes = await fetchPublicHttps(face.url, {
      signal: AbortSignal.timeout(30000),
    });
    if (!fontRes.ok) {
      throw new Error(`Failed downloading font file for "${canonicalFamily}" [${fontRes.status}]`);
    }
    const buf = Buffer.from(await fontRes.arrayBuffer());
    await fs.writeFile(absPath, buf);
    savedFiles.push({
      weight: face.weight,
      italic: face.italic,
      relativePath: `assets/fonts/${fileName}`,
      bytes: buf.length,
    });
  }

  if (!savedFiles.length) {
    throw new Error(`Failed to save any font files for "${canonicalFamily}".`);
  }

  const record: InstalledFontRecord = {
    family: canonicalFamily,
    slug,
    source: 'google',
    category: match?.category ?? 'sans-serif',
    subsets: match?.subsets ?? ['latin'],
    animeTags: match?.animeTags ?? [],
    files: savedFiles.sort((a, b) => a.weight - b.weight),
    installedAt: new Date().toISOString(),
  };

  manifest[slug] = record;
  await writeManifest(manifest);
  log.info('fonts.installed', { family: canonicalFamily, files: savedFiles.length });
  return { installed: record, cached: false };
}

/**
 * Resolves the best local .ttf/.otf file path for a requested font family & weight
 * (auto-installing from Google Fonts when `autoInstall: true`).
 */
export async function resolveFontTtfPath(
  family: string,
  opts?: { weight?: number; autoInstall?: boolean }
): Promise<{ ttfPath: string; family: string; weight: number } | null> {
  const targetWeight = opts?.weight ?? 700;
  let installed = await listInstalledFonts();
  let hit = installed.find(
    (f) => f.family.toLowerCase() === family.trim().toLowerCase() || f.slug === fontSlug(family)
  );
  if (!hit && opts?.autoInstall) {
    try {
      const res = await installGoogleFont({ family, weights: [400, targetWeight] });
      hit = res.installed;
    } catch (err) {
      log.warn('fonts.auto_install_failed', { family }, err);
    }
  }
  if (!hit || !hit.files.length) return null;
  const bestFile = hit.files.reduce(
    (best, cur) => (Math.abs(cur.weight - targetWeight) < Math.abs(best.weight - targetWeight) ? cur : best),
    hit.files[0]
  );
  return {
    ttfPath: path.resolve(bestFile.relativePath),
    family: hit.family,
    weight: bestFile.weight,
  };
}
