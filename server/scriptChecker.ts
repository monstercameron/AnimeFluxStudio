import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { addLogSecret, createLogger } from './logger';
import { getScene } from './scenes';
import { currentSeriesId, inList, scopeOf, type Scope } from './series';
import { openaiBaseUrl } from './serviceKeys';
import { currentServiceKey } from './settings';
import {
  retrieveWorldBibleForScript,
  type EmbedFunction,
  type RagMatch,
  type RagMode,
  type RagStats,
} from './worldBibleRag';

const log = createLogger('script-checker');

export type CheckerBackend = 'auto' | 'codex_cli' | 'openai_api';
export type ViolationSeverity = 'critical' | 'major' | 'minor' | 'warning';
export type ViolationCategory =
  | 'world_rule'
  | 'character'
  | 'biology_power'
  | 'timeline'
  | 'location_atlas'
  | 'terminology'
  | 'continuity';

export const scriptViolationSchema = z.object({
  severity: z.enum(['critical', 'major', 'minor', 'warning']),
  category: z.enum([
    'world_rule',
    'character',
    'biology_power',
    'timeline',
    'location_atlas',
    'terminology',
    'continuity',
  ]),
  lineRef: z.string(),
  excerpt: z.string(),
  ruleTitle: z.string(),
  entryId: z.string(),
  explanation: z.string(),
  suggestedFix: z.string(),
});

export const scriptGapSchema = z.object({
  topic: z.string(),
  lineRef: z.string(),
  explanation: z.string(),
  suggestedBibleTemplate: z.string(),
});

export const confirmedCanonSchema = z.object({
  ruleTitle: z.string(),
  entryId: z.string(),
  note: z.string(),
});

export const codexVerdictSchema = z.object({
  score: z.number().min(0).max(100),
  summary: z.string(),
  violations: z.array(scriptViolationSchema),
  gaps: z.array(scriptGapSchema),
  confirmedCanon: z.array(confirmedCanonSchema),
});

export type CodexVerdict = z.infer<typeof codexVerdictSchema>;

export const scriptCheckerInputSchema = z.object({
  script: z
    .string()
    .min(1)
    .optional()
    .describe('Raw script text to check against the World Bible. Optional if sceneId or episodeId is supplied.'),
  sceneId: z
    .string()
    .min(1)
    .optional()
    .describe('Studio scene ID to load and check (loads scene location, summary, and all script_lines).'),
  episodeId: z
    .string()
    .min(1)
    .optional()
    .describe('Studio episode ID to load and check across all scenes in episode order.'),
  title: z.string().optional().describe('Optional script or draft title when checking raw script text.'),
  topK: z
    .number()
    .int()
    .min(3)
    .max(40)
    .optional()
    .describe('Maximum number of RAG-matched World Bible/timeline/cast rules to send to Codex (default 18).'),
  includeDrafts: z
    .boolean()
    .optional()
    .describe('Include Draft World Bible entries and Draft timeline events in addition to Canon (default false).'),
  ragMode: z
    .enum(['hybrid', 'lexical'])
    .optional()
    .describe('RAG retrieval mode: "hybrid" combines OpenAI semantic embeddings + BM25 (default); "lexical" uses pure BM25.'),
  backend: z
    .enum(['auto', 'codex_cli', 'openai_api'])
    .optional()
    .describe('Analysis backend: "auto" tries native ChatGPT Codex CLI first then OpenAI Responses API; or force "codex_cli" / "openai_api".'),
  model: z
    .string()
    .min(1)
    .optional()
    .describe('Optional ChatGPT Codex model override (e.g., "gpt-5.3-codex", "gpt-5.2-codex", "codex-mini-latest").'),
  reasoningEffort: z
    .enum(['low', 'medium', 'high'])
    .optional()
    .describe('Codex CLI reasoning effort: "low" (fastest, ~15-25s), "medium" (balanced default), or "high" (deepest audit).'),
  ragOnly: z
    .boolean()
    .optional()
    .describe('When true, returns only the RAG-retrieved World Bible matches without invoking Codex (default false).'),
});

export type ScriptCheckerInput = z.infer<typeof scriptCheckerInputSchema>;

export interface ScriptCheckReport {
  seriesId: string;
  target: {
    kind: 'raw' | 'scene' | 'episode';
    id?: string;
    title: string;
    lineCount: number;
    charCount: number;
  };
  passed: boolean;
  score: number;
  summary: string;
  backendUsed: 'codex_cli' | 'openai_api' | 'rag_only' | 'custom';
  modelUsed: string;
  ragStats: RagStats;
  violations: CodexVerdict['violations'];
  gaps: CodexVerdict['gaps'];
  confirmedCanon: CodexVerdict['confirmedCanon'];
  retrievedMatches: Array<Omit<RagMatch, 'text'>>;
  durationMs: number;
}

export type ScriptAnalyzerFn = (args: {
  prompt: string;
  script: string;
  matches: RagMatch[];
  model?: string;
}) => Promise<{ verdict: CodexVerdict; backendUsed: 'codex_cli' | 'openai_api' | 'custom'; modelUsed: string }>;

const VERDICT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'summary', 'violations', 'gaps', 'confirmedCanon'],
  properties: {
    score: {
      type: 'number',
      minimum: 0,
      maximum: 100,
      description: 'Overall canon consistency score from 0 (completely breaks world) to 100 (flawlessly consistent).',
    },
    summary: {
      type: 'string',
      description: 'Concise 2-3 sentence editorial verdict summarizing canon adherence and any critical violations.',
    },
    violations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'category', 'lineRef', 'excerpt', 'ruleTitle', 'entryId', 'explanation', 'suggestedFix'],
        properties: {
          severity: { type: 'string', enum: ['critical', 'major', 'minor', 'warning'] },
          category: {
            type: 'string',
            enum: [
              'world_rule',
              'character',
              'biology_power',
              'timeline',
              'location_atlas',
              'terminology',
              'continuity',
            ],
          },
          lineRef: { type: 'string', description: 'Line or scene reference from the script (e.g. "Scene 2, L14" or "L4").' },
          excerpt: { type: 'string', description: 'Short exact quote from the script that violates the canon.' },
          ruleTitle: { type: 'string', description: 'Exact title of the violated World Bible / Timeline / Cast entry.' },
          entryId: { type: 'string', description: 'Exact entryId from the retrieved World Bible context.' },
          explanation: { type: 'string', description: 'Why this script beat contradicts established canon.' },
          suggestedFix: { type: 'string', description: 'Concrete rewrite or adjustment that keeps the dramatic intent while honoring canon.' },
        },
      },
    },
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['topic', 'lineRef', 'explanation', 'suggestedBibleTemplate'],
        properties: {
          topic: { type: 'string' },
          lineRef: { type: 'string' },
          explanation: { type: 'string' },
          suggestedBibleTemplate: { type: 'string' },
        },
      },
    },
    confirmedCanon: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ruleTitle', 'entryId', 'note'],
        properties: {
          ruleTitle: { type: 'string' },
          entryId: { type: 'string' },
          note: { type: 'string' },
        },
      },
    },
  },
} as const;

/** Discovers the native ChatGPT Codex CLI binary on Windows, macOS, or Linux. */
export function findCodexBinary(): string | null {
  const fromEnv = process.env.ANIMEFLUX_CODEX_BIN?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const isWin = process.platform === 'win32';
  const probe = spawnSync(isWin ? 'where.exe' : 'which', ['codex'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000,
  });
  if (probe.status === 0 && probe.stdout) {
    const first = probe.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && fs.existsSync(s));
    if (first) return first;
  }

  if (isWin) {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const binRoot = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
      if (fs.existsSync(binRoot)) {
        try {
          const candidates: Array<{ full: string; mtimeMs: number }> = [];
          for (const sub of fs.readdirSync(binRoot, { withFileTypes: true })) {
            if (!sub.isDirectory()) continue;
            const exe = path.join(binRoot, sub.name, 'codex.exe');
            if (fs.existsSync(exe)) {
              candidates.push({ full: exe, mtimeMs: fs.statSync(exe).mtimeMs });
            }
          }
          candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
          if (candidates[0]) return candidates[0].full;
        } catch {
          // Ignore unreadable directory
        }
      }
    }
    const appData = process.env.APPDATA;
    if (appData) {
      const npmCodex = path.join(appData, 'npm', 'codex.cmd');
      if (fs.existsSync(npmCodex)) return npmCodex;
    }
  }

  return null;
}

function buildCastNameMap(db: DatabaseSync, scope: Scope): Map<string, string> {
  const rows = db
    .prepare(`SELECT id, name FROM character_roster WHERE series_id ${inList(scope.cast)}`)
    .all(...scope.cast) as Array<{ id: string; name: string }>;
  return new Map(rows.map((r) => [String(r.id), String(r.name)]));
}

function formatSceneBlock(
  db: DatabaseSync,
  sceneId: string,
  sceneIndex: number | null,
  castNames: Map<string, string>,
): { text: string; lineCount: number; title: string } {
  const detail = getScene(db, sceneId);
  const header = sceneIndex !== null ? `=== SCENE ${sceneIndex + 1}: ${detail.title} ===` : `=== SCENE: ${detail.title} ===`;
  const lines: string[] = [header];
  if (detail.location) lines.push(`LOCATION: ${detail.location}`);
  if (detail.summary) lines.push(`SUMMARY: ${detail.summary}`);
  detail.lines.forEach((line, idx) => {
    const tag = sceneIndex !== null ? `S${sceneIndex + 1}.L${idx + 1}` : `L${idx + 1}`;
    if (line.kind === 'dialogue') {
      const speaker = (line.characterId && castNames.get(line.characterId)) || line.characterId || 'SPEAKER';
      const dir = line.direction ? ` (${line.direction})` : '';
      lines.push(`[${tag}] ${speaker.toUpperCase()}${dir}: "${line.text}"`);
    } else if (line.kind === 'sound') {
      const dir = line.direction ? ` [${line.direction}]` : '';
      lines.push(`[${tag}] SFX: ${line.text}${dir}`);
    } else {
      const dir = line.direction ? ` [${line.direction}]` : '';
      lines.push(`[${tag}] ACTION: ${line.text}${dir}`);
    }
  });
  return { text: lines.join('\n'), lineCount: detail.lines.length, title: detail.title };
}

function resolveScriptSource(
  db: DatabaseSync,
  input: ScriptCheckerInput,
  scope: Scope,
): { kind: 'raw' | 'scene' | 'episode'; id?: string; title: string; numberedScript: string; rawText: string; lineCount: number } {
  if (input.script && input.script.trim()) {
    const raw = input.script.replace(/\r\n/g, '\n').trim();
    const rawLines = raw.split('\n');
    const numbered = rawLines.map((l, i) => `[L${i + 1}] ${l}`).join('\n');
    return {
      kind: 'raw',
      title: input.title?.trim() || 'Raw Script Draft',
      numberedScript: numbered,
      rawText: raw,
      lineCount: rawLines.length,
    };
  }

  const castNames = buildCastNameMap(db, scope);

  if (input.sceneId) {
    const block = formatSceneBlock(db, input.sceneId, null, castNames);
    return {
      kind: 'scene',
      id: input.sceneId,
      title: block.title,
      numberedScript: block.text,
      rawText: block.text,
      lineCount: block.lineCount,
    };
  }

  if (input.episodeId) {
    const seriesId = scope.seriesId;
    const ep = db
      .prepare('SELECT id, title, outline FROM story_episodes WHERE id = ? AND series_id = ?')
      .get(input.episodeId, seriesId) as { id: string; title: string; outline: string } | undefined;
    if (!ep) throw new Error(`Episode "${input.episodeId}" was not found in series "${seriesId}".`);

    const sceneRows = db
      .prepare('SELECT id FROM scenes WHERE series_id = ? AND episode_id = ? ORDER BY position, rowid')
      .all(seriesId, input.episodeId) as Array<{ id: string }>;
    if (!sceneRows.length) throw new Error(`Episode "${ep.title}" has no scenes to check yet.`);

    const blocks = sceneRows.map((row, idx) => formatSceneBlock(db, row.id, idx, castNames));
    const joined = [`EPISODE: ${ep.title}`, ...blocks.map((b) => b.text)].join('\n\n');
    const totalLines = blocks.reduce((acc, b) => acc + b.lineCount, 0);
    return {
      kind: 'episode',
      id: ep.id,
      title: ep.title,
      numberedScript: joined,
      rawText: joined,
      lineCount: totalLines,
    };
  }

  throw new Error('Provide one of "script", "sceneId", or "episodeId" to check against the World Bible.');
}

/** Builds the strict canon-checking prompt combining RAG-retrieved World Bible chunks and numbered script lines. */
export function buildScriptCheckerPrompt(args: {
  seriesId: string;
  scriptTitle: string;
  numberedScript: string;
  matches: RagMatch[];
}): string {
  const canonContext = args.matches
    .map(
      (m, idx) =>
        `[${idx + 1}] entryId="${m.entryId}" | title="${m.title}" | source=${m.sourceType}/${m.templateId} | field=${m.fieldKey} | status=${m.status} | score=${m.score}\n${m.text}`,
    )
    .join('\n\n');

  return [
    'You are the Lead Continuity Supervisor and World-Bible Editor for an anime studio.',
    'Your job is to audit the script below strictly against the RAG-retrieved World Bible, Timeline, Story, and Cast Canon.',
    '',
    'RULES FOR YOUR AUDIT:',
    '1. Ground EVERY violation in a concrete rule from the RETRIEVED WORLD BIBLE CANON below. Quote its exact "ruleTitle" and "entryId".',
    '2. Severity definitions:',
    '   - "critical": Breaks a core world rule, power system law (e.g., magic/ki in a zero-magic setting, Breakers using guns/metal weapons or wearing modern coats in combat when canon says naked/unarmed), major character fate/chronology impossibility, or geographic rule (e.g., Breaker infestation in Australia).',
    '   - "major": Contradicts an established character backstory, named technique, visual continuity anchor (e.g., wrong color sleeve/patch, wrong stance/weapon, naming an unnamed Episode 1 antagonist), or core timeline order.',
    '   - "minor": Small terminology slip, tonal mismatch, or minor detail inconsistency that is easy to polish.',
    '   - "warning": Potential continuity hazard or ambiguity worth double-checking.',
    '3. Do NOT invent false violations. If the script faithfully follows the World Bible, return an empty "violations" array, a high score (90-100), and list the key canon rules honored under "confirmedCanon".',
    '4. For new lore elements introduced in the script that do NOT contradict canon but are missing from the World Bible, report them under "gaps" instead of "violations".',
    '5. Output ONLY valid JSON matching the required output schema. Do not execute shell commands or read workspace files — all necessary context is provided right here.',
    '',
    `=== SERIES: ${args.seriesId} | TARGET: ${args.scriptTitle} ===`,
    '',
    '=== RETRIEVED WORLD BIBLE CANON (RAG MATCHES) ===',
    canonContext || '(No World Bible entries matched.)',
    '',
    '=== SCRIPT TO AUDIT ===',
    args.numberedScript,
  ].join('\n');
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error(`Model did not return valid JSON: ${trimmed.slice(0, 240)}`);
  }
}

/** Invokes the native ChatGPT Codex CLI in ephemeral read-only mode with strict JSON schema enforcement. */
async function runCodexCli(
  prompt: string,
  model?: string,
  reasoningEffort: 'low' | 'medium' | 'high' = 'medium',
): Promise<{ verdict: CodexVerdict; modelUsed: string }> {
  const bin = findCodexBinary();
  if (!bin) {
    throw new Error('ChatGPT Codex CLI binary was not found (checked ANIMEFLUX_CODEX_BIN, PATH, and %LOCALAPPDATA%\\OpenAI\\Codex\\bin).');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-script-checker-'));
  const schemaPath = path.join(tmpDir, 'verdict.schema.json');
  const outPath = path.join(tmpDir, 'verdict.out.json');
  fs.writeFileSync(schemaPath, JSON.stringify(VERDICT_JSON_SCHEMA, null, 2), 'utf8');

  const args = [
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--color',
    'never',
    '-c',
    `model_reasoning_effort="${reasoningEffort}"`,
    '--output-schema',
    schemaPath,
    '-o',
    outPath,
  ];
  if (model) args.push('--model', model);
  args.push('-');

  try {
    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: tmpDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: useShell,
        windowsHide: true,
      });

      let outBuf = '';
      let errBuf = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('ChatGPT Codex CLI timed out after 120 seconds.'));
      }, 120_000);

      child.stdout.on('data', (chunk: Buffer) => {
        outBuf += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        errBuf += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({ code: exitCode, stdout: outBuf, stderr: errBuf });
      });

      child.stdin.write(prompt, 'utf8');
      child.stdin.end();
    });

    if (code !== 0) {
      throw new Error(`ChatGPT Codex CLI exited with code ${code}: ${(stderr || stdout).slice(0, 500)}`);
    }

    const rawOut = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : stdout;
    const parsed = codexVerdictSchema.parse(extractJsonObject(rawOut));

    // Extract actual model name from Codex CLI banner if not explicitly passed
    const detectedModel =
      model ||
      (stderr + '\n' + stdout).match(/model:\s*([a-zA-Z0-9._-]+)/i)?.[1] ||
      'chatgpt-codex-cli';

    return { verdict: parsed, modelUsed: detectedModel };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Fallback / direct OpenAI Responses API analyzer using Codex / GPT models with strict JSON schema. */
async function runOpenAiApi(prompt: string, model?: string): Promise<{ verdict: CodexVerdict; modelUsed: string }> {
  const key = currentServiceKey('openai');
  if (!key) {
    throw new Error('No OpenAI API key is configured. Add one in Settings or install ChatGPT Codex CLI.');
  }
  addLogSecret(key);

  const candidates = model
    ? [model]
    : [process.env.ANIMEFLUX_CODEX_MODEL?.trim(), 'gpt-5.3-codex', 'codex-mini-latest', 'gpt-4.1-mini'].filter(
        (m): m is string => Boolean(m),
      );

  let lastError = 'OpenAI Responses API failed.';
  for (const m of candidates) {
    const res = await fetch(`${openaiBaseUrl()}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: m,
        input: prompt,
        text: {
          format: {
            type: 'json_schema',
            name: 'script_check_verdict',
            strict: true,
            schema: VERDICT_JSON_SCHEMA,
          },
        },
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      lastError = `OpenAI Responses API (${m}) returned ${res.status}: ${detail.slice(0, 300)}`;
      // Retry next candidate only on model-not-found / unsupported model errors
      if (res.status === 400 || res.status === 404) {
        log.warn('openai.model.fallback', { model: m, status: res.status });
        continue;
      }
      throw new Error(lastError);
    }

    const body = (await res.json()) as {
      model?: string;
      output_text?: string;
      output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
    };
    const rawText =
      body.output_text ||
      body.output
        ?.flatMap((o) => o.content ?? [])
        .map((c) => c.text ?? '')
        .join('\n') ||
      '';
    const parsed = codexVerdictSchema.parse(extractJsonObject(rawText));
    return { verdict: parsed, modelUsed: body.model || m };
  }

  throw new Error(lastError);
}

export interface RunScriptCheckerOverrides {
  scope?: Scope;
  embedFn?: EmbedFunction;
  analyzer?: ScriptAnalyzerFn;
}

/** End-to-end World Bible RAG retrieval + ChatGPT Codex script violation check. */
export async function checkScriptAgainstWorldBible(
  db: DatabaseSync,
  rawInput: ScriptCheckerInput,
  overrides: RunScriptCheckerOverrides = {},
): Promise<ScriptCheckReport> {
  const started = performance.now();
  const input = scriptCheckerInputSchema.parse(rawInput);
  const scope = overrides.scope ?? scopeOf(db);
  const seriesId = scope.seriesId || currentSeriesId(db);

  const source = resolveScriptSource(db, input, scope);
  const ragMode: RagMode = input.ragMode ?? 'hybrid';

  const { matches, stats } = await retrieveWorldBibleForScript(db, {
    script: source.rawText,
    topK: input.topK ?? 18,
    includeDrafts: input.includeDrafts ?? false,
    mode: ragMode,
    scope,
    embedFn: overrides.embedFn,
  });

  const stripText = (m: RagMatch): Omit<RagMatch, 'text'> => {
    const { text: _t, ...rest } = m;
    return rest;
  };

  if (input.ragOnly) {
    const durationMs = Math.round(performance.now() - started);
    return {
      seriesId,
      target: {
        kind: source.kind,
        ...(source.id ? { id: source.id } : {}),
        title: source.title,
        lineCount: source.lineCount,
        charCount: source.rawText.length,
      },
      passed: true,
      score: 100,
      summary: `RAG retrieval only: found ${matches.length} applicable World Bible rules across ${stats.segmentsAnalyzed} script segment(s) (${stats.mode} mode).`,
      backendUsed: 'rag_only',
      modelUsed: 'none',
      ragStats: stats,
      violations: [],
      gaps: [],
      confirmedCanon: [],
      retrievedMatches: matches.map(stripText),
      durationMs,
    };
  }

  const prompt = buildScriptCheckerPrompt({
    seriesId,
    scriptTitle: source.title,
    numberedScript: source.numberedScript,
    matches,
  });

  let verdict: CodexVerdict;
  let backendUsed: 'codex_cli' | 'openai_api' | 'custom';
  let modelUsed: string;

  if (overrides.analyzer) {
    const customRes = await overrides.analyzer({ prompt, script: source.numberedScript, matches, model: input.model });
    verdict = codexVerdictSchema.parse(customRes.verdict);
    backendUsed = customRes.backendUsed;
    modelUsed = customRes.modelUsed;
  } else {
    const requestedBackend: CheckerBackend = input.backend ?? 'auto';
    const effort = input.reasoningEffort ?? 'medium';
    if (requestedBackend === 'codex_cli') {
      const res = await runCodexCli(prompt, input.model, effort);
      verdict = res.verdict;
      backendUsed = 'codex_cli';
      modelUsed = res.modelUsed;
    } else if (requestedBackend === 'openai_api') {
      const res = await runOpenAiApi(prompt, input.model);
      verdict = res.verdict;
      backendUsed = 'openai_api';
      modelUsed = res.modelUsed;
    } else {
      // Auto mode: prefer native ChatGPT Codex CLI, seamlessly fall back to OpenAI Responses API
      try {
        const res = await runCodexCli(prompt, input.model, effort);
        verdict = res.verdict;
        backendUsed = 'codex_cli';
        modelUsed = res.modelUsed;
      } catch (codexErr) {
        log.warn('codex_cli.fallback_to_api', {
          reason: codexErr instanceof Error ? codexErr.message : String(codexErr),
        });
        const res = await runOpenAiApi(prompt, input.model);
        verdict = res.verdict;
        backendUsed = 'openai_api';
        modelUsed = res.modelUsed;
      }
    }
  }

  const blocking = verdict.violations.filter((v) => v.severity === 'critical' || v.severity === 'major');
  const passed = blocking.length === 0;
  const durationMs = Math.round(performance.now() - started);

  log.info('script.checked', {
    seriesId,
    kind: source.kind,
    title: source.title,
    passed,
    score: verdict.score,
    violations: verdict.violations.length,
    blocking: blocking.length,
    gaps: verdict.gaps.length,
    backendUsed,
    modelUsed,
    ragMode: stats.mode,
    durationMs,
  });

  return {
    seriesId,
    target: {
      kind: source.kind,
      ...(source.id ? { id: source.id } : {}),
      title: source.title,
      lineCount: source.lineCount,
      charCount: source.rawText.length,
    },
    passed,
    score: Math.round(verdict.score),
    summary: verdict.summary,
    backendUsed,
    modelUsed,
    ragStats: stats,
    violations: verdict.violations,
    gaps: verdict.gaps,
    confirmedCanon: verdict.confirmedCanon,
    retrievedMatches: matches.map(stripText),
    durationMs,
  };
}
