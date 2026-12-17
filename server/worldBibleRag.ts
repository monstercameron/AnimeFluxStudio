import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { addLogSecret, createLogger } from './logger';
import { inList, scopeOf, type Scope } from './series';
import { openaiBaseUrl } from './serviceKeys';
import { currentServiceKey } from './settings';
import { loadStory } from './story';
import { listBibleEntries } from './worldBible';

const log = createLogger('world-bible-rag');

export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';

export type RagSourceType = 'bible' | 'timeline' | 'story' | 'cast';
export type RagMode = 'hybrid' | 'lexical';

export interface WorldBibleChunk {
  chunkId: string;
  entryId: string;
  sourceType: RagSourceType;
  templateId: string;
  title: string;
  fieldKey: string;
  status: string;
  isCoreRule: boolean;
  text: string;
  contentHash: string;
}

export interface RagMatch {
  chunkId: string;
  entryId: string;
  sourceType: RagSourceType;
  templateId: string;
  title: string;
  fieldKey: string;
  status: string;
  isCoreRule: boolean;
  score: number;
  lexicalScore: number;
  semanticScore: number | null;
  matchedSegments?: number[];
  snippet: string;
  text: string;
}

export interface RagStats {
  mode: RagMode;
  embeddingModel: string | null;
  indexedChunks: number;
  embeddingsUsed: boolean;
  embeddingsCached: number;
  embeddingsComputed: number;
  segmentsAnalyzed: number;
  matchedCount: number;
}

export type EmbedFunction = (texts: string[], model: string) => Promise<number[][]>;

const CORE_RULE_TEMPLATES = new Set([
  'world_rule',
  'power_system',
  'species',
  'world_brief',
  'technology',
  'government',
  'culture',
  'cosmology',
]);

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'here', 'hers',
  'him', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'may', 'me',
  'might', 'more', 'most', 'must', 'my', 'no', 'not', 'now', 'of', 'on', 'one', 'only',
  'or', 'other', 'our', 'out', 'over', 'said', 'she', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'to', 'too', 'under', 'up', 'very', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your',
]);

export function initWorldBibleRag(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS world_bible_rag_embeddings (
      content_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      dims INTEGER NOT NULL,
      vector_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (content_hash, model)
    );
  `);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function normalizeToken(raw: string): string {
  let w = raw.toLowerCase().replace(/^['’]+|['’]+$/g, '');
  if (w.endsWith("'s") || w.endsWith('’s')) w = w.slice(0, -2);
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('es') && w.length > 4 && /(sh|ch|x|z|s)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
  return w;
}

export function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9][a-z0-9'’-]{0,40}/g) ?? [];
  const out: string[] = [];
  for (const m of matches) {
    const parts = m.includes('-') ? [m, ...m.split('-')] : [m];
    for (const part of parts) {
      const tok = normalizeToken(part);
      if (tok.length >= 2 && !STOP_WORDS.has(tok)) out.push(tok);
    }
  }
  return out;
}

function makeSnippet(text: string, maxChars = 280): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1).trimEnd() + '…';
}

/** Collects all searchable chunks across the World Bible, Timeline, Story, and Cast Roster for the active series scope. */
export function collectWorldBibleChunks(
  db: DatabaseSync,
  options: { includeDrafts?: boolean; scope?: Scope } = {},
): WorldBibleChunk[] {
  const scope = options.scope ?? scopeOf(db);
  const includeDrafts = options.includeDrafts ?? false;
  const chunks: WorldBibleChunk[] = [];

  const pushChunk = (c: Omit<WorldBibleChunk, 'contentHash'>) => {
    const trimmed = c.text.trim();
    if (!trimmed) return;
    chunks.push({
      ...c,
      text: trimmed,
      contentHash: sha256(`${c.sourceType}|${c.templateId}|${c.title}|${c.fieldKey}|${trimmed}`),
    });
  };

  // 1. World Bible entries (field-level granularity for sharp RAG precision)
  const entries = listBibleEntries(db, {}, scope);
  for (const entry of entries) {
    if (!includeDrafts && entry.status !== 'Canon') continue;
    const isCore = CORE_RULE_TEMPLATES.has(entry.templateId);
    for (const [fieldKey, value] of Object.entries(entry.fields)) {
      if (!value.trim() || fieldKey === 'castId' || fieldKey === 'availableFrom' || fieldKey === 'worldEventId') continue;
      if (fieldKey === 'clueBeat' || fieldKey === 'laterClues' || fieldKey === 'revealBeat') continue;
      pushChunk({
        chunkId: `bible:${entry.id}:${fieldKey}`,
        entryId: entry.id,
        sourceType: 'bible',
        templateId: entry.templateId,
        title: entry.title,
        fieldKey,
        status: entry.status,
        isCoreRule: isCore,
        text: `[${entry.templateId.toUpperCase()} | ${entry.status}] ${entry.title} — ${fieldKey}: ${value.trim()}`,
      });
    }
  }

  // 2. Series story, plotlines, subplots, and timeline events
  const story = loadStory(db, scope);
  if (story.synopsis.trim()) {
    pushChunk({
      chunkId: `story:${scope.seriesId}:synopsis`,
      entryId: `story:${scope.seriesId}`,
      sourceType: 'story',
      templateId: 'series_synopsis',
      title: story.title || 'Series Synopsis',
      fieldKey: 'synopsis',
      status: 'Canon',
      isCoreRule: true,
      text: `[SERIES SYNOPSIS] ${story.title}: ${story.synopsis.trim()}`,
    });
  }
  for (const p of story.plotlines) {
    if (!p.outline.trim()) continue;
    pushChunk({
      chunkId: `plotline:${p.id}`,
      entryId: p.id,
      sourceType: 'story',
      templateId: 'plotline',
      title: p.title,
      fieldKey: 'outline',
      status: 'Canon',
      isCoreRule: false,
      text: `[PLOTLINE] ${p.title}: ${p.outline.trim()}`,
    });
  }
  for (const s of story.subplots) {
    if (!s.outline.trim()) continue;
    pushChunk({
      chunkId: `subplot:${s.id}`,
      entryId: s.id,
      sourceType: 'story',
      templateId: 'subplot',
      title: s.title,
      fieldKey: 'outline',
      status: 'Canon',
      isCoreRule: false,
      text: `[SUBPLOT] ${s.title}: ${s.outline.trim()}`,
    });
  }
  for (const ev of story.timeline) {
    if (!includeDrafts && ev.status !== 'Canon') continue;
    const detail = [ev.when, ev.place, ev.note].filter((x) => x && x.trim()).join(' | ');
    if (!detail) continue;
    pushChunk({
      chunkId: `timeline:${ev.id}`,
      entryId: ev.id,
      sourceType: 'timeline',
      templateId: 'timeline_event',
      title: ev.title,
      fieldKey: 'chronology',
      status: ev.status,
      isCoreRule: false,
      text: `[TIMELINE | ${ev.status} | order=${ev.start ?? '?'}] ${ev.title}: ${detail}`,
    });
  }

  // 3. Cast roster profiles (combat styles, outfits, visual motifs)
  const roster = db
    .prepare(
      `SELECT id, name, archetype, personality, combat_style, outfit_details, motifs
       FROM character_roster WHERE series_id ${inList(scope.cast)} ORDER BY name COLLATE NOCASE`,
    )
    .all(...scope.cast) as Array<Record<string, unknown>>;
  for (const r of roster) {
    const id = String(r.id);
    const name = String(r.name);
    const parts = [
      r.archetype ? `Archetype: ${String(r.archetype)}` : '',
      r.personality ? `Personality: ${String(r.personality)}` : '',
      r.combat_style ? `Combat Style: ${String(r.combat_style)}` : '',
      r.outfit_details ? `Outfit & Gear: ${String(r.outfit_details)}` : '',
      r.motifs ? `Visual Motifs: ${String(r.motifs)}` : '',
    ].filter(Boolean);
    if (!parts.length) continue;
    pushChunk({
      chunkId: `cast:${id}`,
      entryId: id,
      sourceType: 'cast',
      templateId: 'cast_profile',
      title: name,
      fieldKey: 'profile',
      status: 'Canon',
      isCoreRule: false,
      text: `[CAST PROFILE] ${name} — ${parts.join(' | ')}`,
    });
  }

  return chunks;
}

/** Calls OpenAI Embeddings API using the studio's configured OpenAI key. */
async function callOpenAiEmbeddings(texts: string[], model: string): Promise<number[][]> {
  const key = currentServiceKey('openai');
  if (!key) throw new Error('No OpenAI API key is configured for semantic embeddings.');
  addLogSecret(key);

  const vectors: number[][] = [];
  const batchSize = 64;
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const res = await fetch(`${openaiBaseUrl()}/embeddings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, input: batch }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`OpenAI embeddings failed (${res.status}): ${detail.slice(0, 240)}`);
    }
    const body = (await res.json()) as { data?: Array<{ index: number; embedding: number[] }> };
    const sorted = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
    if (sorted.length !== batch.length) {
      throw new Error(`OpenAI embeddings returned ${sorted.length} vectors for ${batch.length} inputs.`);
    }
    for (const item of sorted) vectors.push(item.embedding);
  }
  return vectors;
}

/** Resolves embeddings from SQLite cache and computes only uncached hashes. */
async function resolveEmbeddings(
  db: DatabaseSync,
  items: Array<{ hash: string; text: string }>,
  model: string,
  embedFn?: EmbedFunction,
): Promise<{ vectors: Map<string, number[]>; cached: number; computed: number }> {
  initWorldBibleRag(db);
  const vectors = new Map<string, number[]>();
  const select = db.prepare('SELECT vector_json FROM world_bible_rag_embeddings WHERE content_hash = ? AND model = ?');
  const missing: Array<{ hash: string; text: string }> = [];
  const seenMissing = new Set<string>();

  for (const item of items) {
    if (vectors.has(item.hash)) continue;
    const row = select.get(item.hash, model) as { vector_json?: string } | undefined;
    if (row?.vector_json) {
      try {
        vectors.set(item.hash, JSON.parse(row.vector_json) as number[]);
        continue;
      } catch {
        // Corrupt cache entry: recompute cleanly
      }
    }
    if (!seenMissing.has(item.hash)) {
      seenMissing.add(item.hash);
      missing.push(item);
    }
  }

  const cached = vectors.size;
  let computed = 0;

  if (missing.length > 0) {
    const fn = embedFn ?? callOpenAiEmbeddings;
    const computedVectors = await fn(
      missing.map((m) => m.text),
      model,
    );
    const insert = db.prepare(
      `INSERT INTO world_bible_rag_embeddings (content_hash, model, dims, vector_json, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(content_hash, model) DO UPDATE SET dims=excluded.dims, vector_json=excluded.vector_json, created_at=excluded.created_at`,
    );
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < missing.length; i++) {
        const vec = computedVectors[i];
        vectors.set(missing[i].hash, vec);
        insert.run(missing[i].hash, model, vec.length, JSON.stringify(vec), now);
        computed++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return { vectors, cached, computed };
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

interface Bm25Corpus {
  docs: Array<{
    chunk: WorldBibleChunk;
    tf: Map<string, number>;
    length: number;
    titleLower: string;
    textLower: string;
  }>;
  df: Map<string, number>;
  avgDocLen: number;
}

function buildBm25Corpus(chunks: WorldBibleChunk[]): Bm25Corpus {
  const df = new Map<string, number>();
  let totalLen = 0;
  const docs = chunks.map((chunk) => {
    const tokens = tokenize(chunk.text);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    totalLen += tokens.length;
    return {
      chunk,
      tf,
      length: tokens.length || 1,
      titleLower: chunk.title.toLowerCase(),
      textLower: chunk.text.toLowerCase(),
    };
  });
  return { docs, df, avgDocLen: chunks.length ? totalLen / chunks.length : 1 };
}

function scoreBm25(corpus: Bm25Corpus, query: string): Map<string, number> {
  const qTokens = tokenize(query);
  const qLower = query.toLowerCase();
  const scores = new Map<string, number>();
  const N = corpus.docs.length || 1;
  const k1 = 1.5;
  const b = 0.75;

  // Deduplicate query terms with slight weight for repeated key terms
  const qFreq = new Map<string, number>();
  for (const t of qTokens) qFreq.set(t, (qFreq.get(t) ?? 0) + 1);

  for (const doc of corpus.docs) {
    let score = 0;
    for (const [term, qCount] of qFreq.entries()) {
      const f = doc.tf.get(term) ?? 0;
      if (f === 0) continue;
      const docFreq = corpus.df.get(term) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const tfNorm = (f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.length) / corpus.avgDocLen));
      score += idf * tfNorm * (1 + Math.min(qCount - 1, 3) * 0.15);
    }

    // Exact proper-noun / title phrase boost (e.g., "Coach Sal", "Jawbreakers", "Australia")
    const titleStem = doc.titleLower.split(/[—–-]/)[0].trim();
    if (titleStem.length >= 4 && qLower.includes(titleStem)) {
      score += 3.5;
    }

    scores.set(doc.chunk.chunkId, score);
  }
  return scores;
}

/** Splits a script into overlapping scene/paragraph segments so long scripts retrieve accurate local matches. */
export function segmentScriptForRag(script: string, maxSegmentChars = 900, maxSegments = 14): string[] {
  const normalized = script.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  if (normalized.length <= maxSegmentChars) return [normalized];

  // Prefer splitting on scene headers or double newlines first
  const blocks = normalized
    .split(/\n(?=(?:SCENE|EXT\.|INT\.|###|===\s*SCENE))|\n{2,}/i)
    .map((b) => b.trim())
    .filter(Boolean);

  const segments: string[] = [];
  let current = '';
  for (const block of blocks) {
    if (block.length > maxSegmentChars) {
      if (current) {
        segments.push(current);
        current = '';
      }
      for (let i = 0; i < block.length; i += maxSegmentChars - 120) {
        segments.push(block.slice(i, i + maxSegmentChars));
      }
      continue;
    }
    if ((current + '\n\n' + block).length > maxSegmentChars && current) {
      segments.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }
  if (current) segments.push(current);

  if (segments.length <= maxSegments) return segments;
  // Evenly sample up to maxSegments while preserving first and last segment
  const sampled: string[] = [];
  for (let i = 0; i < maxSegments; i++) {
    const idx = Math.round((i * (segments.length - 1)) / (maxSegments - 1));
    sampled.push(segments[idx]);
  }
  return sampled;
}

export interface SearchWorldBibleRagOptions {
  query: string;
  topK?: number;
  includeDrafts?: boolean;
  mode?: RagMode;
  embeddingModel?: string;
  scope?: Scope;
  embedFn?: EmbedFunction;
}

/** Hybrid semantic + BM25 RAG search over the active series' World Bible, Timeline, Story, and Cast Roster. */
export async function searchWorldBibleRag(
  db: DatabaseSync,
  options: SearchWorldBibleRagOptions,
): Promise<{ matches: RagMatch[]; stats: RagStats }> {
  const topK = Math.max(1, Math.min(options.topK ?? 12, 50));
  const requestedMode: RagMode = options.mode ?? 'hybrid';
  const embeddingModel = options.embeddingModel ?? DEFAULT_EMBEDDING_MODEL;
  const chunks = collectWorldBibleChunks(db, { includeDrafts: options.includeDrafts, scope: options.scope });

  if (!chunks.length || !options.query.trim()) {
    return {
      matches: [],
      stats: {
        mode: requestedMode,
        embeddingModel: null,
        indexedChunks: chunks.length,
        embeddingsUsed: false,
        embeddingsCached: 0,
        embeddingsComputed: 0,
        segmentsAnalyzed: options.query.trim() ? 1 : 0,
        matchedCount: 0,
      },
    };
  }

  const corpus = buildBm25Corpus(chunks);
  const lexicalMap = scoreBm25(corpus, options.query);

  let embeddingsUsed = false;
  let embeddingsCached = 0;
  let embeddingsComputed = 0;
  const semanticMap = new Map<string, number>();

  const canUseSemantic = requestedMode === 'hybrid' && (Boolean(options.embedFn) || Boolean(currentServiceKey('openai')));
  if (canUseSemantic) {
    try {
      const qHash = sha256(`query|${options.query.trim()}`);
      const items = [
        { hash: qHash, text: options.query.trim() },
        ...chunks.map((c) => ({ hash: c.contentHash, text: c.text })),
      ];
      const { vectors, cached, computed } = await resolveEmbeddings(db, items, embeddingModel, options.embedFn);
      const qVec = vectors.get(qHash);
      if (qVec) {
        embeddingsUsed = true;
        embeddingsCached = cached;
        embeddingsComputed = computed;
        for (const c of chunks) {
          const cVec = vectors.get(c.contentHash);
          if (cVec) semanticMap.set(c.chunkId, Math.max(0, cosineSimilarity(qVec, cVec)));
        }
      }
    } catch (err) {
      log.warn('rag.embeddings.fallback', { reason: err instanceof Error ? err.message : String(err) });
    }
  }

  // Rank lists for Reciprocal Rank Fusion
  const lexSorted = [...chunks].sort((a, b) => (lexicalMap.get(b.chunkId) ?? 0) - (lexicalMap.get(a.chunkId) ?? 0));
  const lexRank = new Map<string, number>();
  lexSorted.forEach((c, idx) => lexRank.set(c.chunkId, idx + 1));

  const semRank = new Map<string, number>();
  if (embeddingsUsed) {
    const semSorted = [...chunks].sort((a, b) => (semanticMap.get(b.chunkId) ?? 0) - (semanticMap.get(a.chunkId) ?? 0));
    semSorted.forEach((c, idx) => semRank.set(c.chunkId, idx + 1));
  }

  const maxLex = Math.max(0.0001, ...lexicalMap.values());
  const rrfK = 25;

  const scored: RagMatch[] = chunks.map((c) => {
    const rawLex = lexicalMap.get(c.chunkId) ?? 0;
    const normLex = rawLex / maxLex;
    const sem = embeddingsUsed ? (semanticMap.get(c.chunkId) ?? 0) : null;

    let combined: number;
    if (embeddingsUsed && sem !== null) {
      const rrfLex = rawLex > 0 ? 1 / (rrfK + (lexRank.get(c.chunkId) ?? chunks.length)) : 0;
      const rrfSem = 1 / (rrfK + (semRank.get(c.chunkId) ?? chunks.length));
      // Blend normalized cosine + RRF + lexical hit precision
      combined = sem * 0.55 + normLex * 0.25 + (rrfSem * 1.15 + rrfLex) * 6;
    } else {
      combined = normLex;
    }

    return {
      chunkId: c.chunkId,
      entryId: c.entryId,
      sourceType: c.sourceType,
      templateId: c.templateId,
      title: c.title,
      fieldKey: c.fieldKey,
      status: c.status,
      isCoreRule: c.isCoreRule,
      score: Math.round(combined * 10000) / 10000,
      lexicalScore: Math.round(rawLex * 1000) / 1000,
      semanticScore: sem !== null ? Math.round(sem * 10000) / 10000 : null,
      snippet: makeSnippet(c.text),
      text: c.text,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const filtered = embeddingsUsed
    ? scored.slice(0, topK)
    : scored.filter((m) => m.lexicalScore > 0).slice(0, topK);

  return {
    matches: filtered,
    stats: {
      mode: embeddingsUsed ? 'hybrid' : 'lexical',
      embeddingModel: embeddingsUsed ? embeddingModel : null,
      indexedChunks: chunks.length,
      embeddingsUsed,
      embeddingsCached,
      embeddingsComputed,
      segmentsAnalyzed: 1,
      matchedCount: filtered.length,
    },
  };
}

export interface RetrieveForScriptOptions {
  script: string;
  topK?: number;
  includeDrafts?: boolean;
  mode?: RagMode;
  embeddingModel?: string;
  scope?: Scope;
  embedFn?: EmbedFunction;
}

/**
 * Multi-segment RAG retrieval tailored for checking a whole scene or 22-minute episode script.
 * Queries each script segment independently, merges top canon chunks by best score & segment coverage,
 * and pins core universal canon rules (power system, world rules, species, series brief) so global
 * invariants like "zero magic" or "unarmed Breakers" are always in Codex's context window.
 */
export async function retrieveWorldBibleForScript(
  db: DatabaseSync,
  options: RetrieveForScriptOptions,
): Promise<{ matches: RagMatch[]; stats: RagStats }> {
  const topK = Math.max(3, Math.min(options.topK ?? 18, 40));
  const requestedMode: RagMode = options.mode ?? 'hybrid';
  const embeddingModel = options.embeddingModel ?? DEFAULT_EMBEDDING_MODEL;
  const chunks = collectWorldBibleChunks(db, { includeDrafts: options.includeDrafts, scope: options.scope });
  const segments = segmentScriptForRag(options.script);

  if (!chunks.length || !segments.length) {
    return {
      matches: [],
      stats: {
        mode: requestedMode,
        embeddingModel: null,
        indexedChunks: chunks.length,
        embeddingsUsed: false,
        embeddingsCached: 0,
        embeddingsComputed: 0,
        segmentsAnalyzed: segments.length,
        matchedCount: 0,
      },
    };
  }

  const corpus = buildBm25Corpus(chunks);

  let embeddingsUsed = false;
  let embeddingsCached = 0;
  let embeddingsComputed = 0;
  let vectors = new Map<string, number[]>();
  const segHashes = segments.map((s) => sha256(`seg|${s}`));

  const canUseSemantic = requestedMode === 'hybrid' && (Boolean(options.embedFn) || Boolean(currentServiceKey('openai')));
  if (canUseSemantic) {
    try {
      const items = [
        ...segments.map((s, i) => ({ hash: segHashes[i], text: s })),
        ...chunks.map((c) => ({ hash: c.contentHash, text: c.text })),
      ];
      const res = await resolveEmbeddings(db, items, embeddingModel, options.embedFn);
      vectors = res.vectors;
      embeddingsUsed = true;
      embeddingsCached = res.cached;
      embeddingsComputed = res.computed;
    } catch (err) {
      log.warn('rag.script.embeddings.fallback', { reason: err instanceof Error ? err.message : String(err) });
    }
  }

  const merged = new Map<
    string,
    {
      chunk: WorldBibleChunk;
      bestScore: number;
      bestLex: number;
      bestSem: number | null;
      segments: Set<number>;
    }
  >();

  const perSegmentCap = Math.max(6, Math.ceil((topK * 1.2) / Math.min(segments.length, 4)));

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const segText = segments[segIdx];
    const lexMap = scoreBm25(corpus, segText);
    const maxLex = Math.max(0.0001, ...lexMap.values());
    const segVec = embeddingsUsed ? vectors.get(segHashes[segIdx]) : undefined;

    const segScored = chunks.map((c) => {
      const rawLex = lexMap.get(c.chunkId) ?? 0;
      const normLex = rawLex / maxLex;
      const sem = segVec && vectors.has(c.contentHash) ? Math.max(0, cosineSimilarity(segVec, vectors.get(c.contentHash)!)) : null;
      const score = sem !== null ? sem * 0.62 + normLex * 0.38 : normLex;
      return { c, rawLex, sem, score };
    });

    segScored.sort((a, b) => b.score - a.score);
    const winners = segScored.filter((x) => (embeddingsUsed ? x.score > 0.15 : x.rawLex > 0)).slice(0, perSegmentCap);

    for (const w of winners) {
      const prev = merged.get(w.c.chunkId);
      if (!prev) {
        merged.set(w.c.chunkId, {
          chunk: w.c,
          bestScore: w.score,
          bestLex: w.rawLex,
          bestSem: w.sem,
          segments: new Set([segIdx + 1]),
        });
      } else {
        prev.bestScore = Math.max(prev.bestScore, w.score);
        prev.bestLex = Math.max(prev.bestLex, w.rawLex);
        if (w.sem !== null) prev.bestSem = prev.bestSem === null ? w.sem : Math.max(prev.bestSem, w.sem);
        prev.segments.add(segIdx + 1);
      }
    }
  }

  // Always pin ALL world_rule 'rule' fields plus one core chunk each from power_system, species, world_brief
  // so universal series invariants (zero magic, unarmed/naked Breakers, asymmetric struggle) are never dropped
  for (const c of chunks) {
    if (c.templateId === 'world_rule' && c.fieldKey === 'rule' && !merged.has(c.chunkId)) {
      merged.set(c.chunkId, {
        chunk: c,
        bestScore: 0.25,
        bestLex: 0,
        bestSem: null,
        segments: new Set(),
      });
    }
  }
  const corePriorityTemplates = ['power_system', 'species', 'world_brief'];
  for (const tmpl of corePriorityTemplates) {
    const candidate = chunks.find((c) => c.templateId === tmpl && !merged.has(c.chunkId));
    if (candidate) {
      merged.set(candidate.chunkId, {
        chunk: candidate,
        bestScore: 0.2,
        bestLex: 0,
        bestSem: null,
        segments: new Set(),
      });
    }
  }

  const matches: RagMatch[] = [...merged.values()]
    .map((item) => {
      // Slight boost for chunks relevant across multiple script segments
      const coverageBoost = Math.min(item.segments.size - 1, 4) * 0.04;
      const finalScore = item.bestScore + Math.max(0, coverageBoost);
      return {
        chunkId: item.chunk.chunkId,
        entryId: item.chunk.entryId,
        sourceType: item.chunk.sourceType,
        templateId: item.chunk.templateId,
        title: item.chunk.title,
        fieldKey: item.chunk.fieldKey,
        status: item.chunk.status,
        isCoreRule: item.chunk.isCoreRule,
        score: Math.round(finalScore * 10000) / 10000,
        lexicalScore: Math.round(item.bestLex * 1000) / 1000,
        semanticScore: item.bestSem !== null ? Math.round(item.bestSem * 10000) / 10000 : null,
        matchedSegments: [...item.segments].sort((a, b) => a - b),
        snippet: makeSnippet(item.chunk.text),
        text: item.chunk.text,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  log.info('rag.script.retrieved', {
    chunks: chunks.length,
    segments: segments.length,
    matched: matches.length,
    mode: embeddingsUsed ? 'hybrid' : 'lexical',
    cached: embeddingsCached,
    computed: embeddingsComputed,
  });

  return {
    matches,
    stats: {
      mode: embeddingsUsed ? 'hybrid' : 'lexical',
      embeddingModel: embeddingsUsed ? embeddingModel : null,
      indexedChunks: chunks.length,
      embeddingsUsed,
      embeddingsCached,
      embeddingsComputed,
      segmentsAnalyzed: segments.length,
      matchedCount: matches.length,
    },
  };
}
