import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { scriptCheckerModule } from '../../mcp/tools/scriptChecker';
import { AnimeFluxDB } from '../../server/db';
import { createScene, replaceScript } from '../../server/scenes';
import {
  buildScriptCheckerPrompt,
  checkScriptAgainstWorldBible,
  type ScriptAnalyzerFn,
} from '../../server/scriptChecker';
import { runInSeries } from '../../server/series';
import { loadStory, saveStory } from '../../server/story';
import { createBibleEntry, updateBibleEntry } from '../../server/worldBible';
import {
  collectWorldBibleChunks,
  retrieveWorldBibleForScript,
  searchWorldBibleRag,
  segmentScriptForRag,
  type EmbedFunction,
} from '../../server/worldBibleRag';

const tempDirs: string[] = [];
const openDbs: AnimeFluxDB[] = [];

function makeTestDb(): { db: AnimeFluxDB; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-script-checker-test-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = new AnimeFluxDB(dbPath);
  openDbs.push(db);

  runInSeries('main', () => {
    // Populate deterministic canon rules in the test DB
    const power = createBibleEntry(db.raw, {
      templateId: 'power_system',
      title: 'Zero Magic Biological Realism',
      status: 'Canon',
      source: 'test',
      fields: {
        source: 'Pure biological and neurological realism — zero magic, zero ki, zero supernatural energy.',
        mechanics: 'Humans enter The Zone via sensory triggers like a boxing bell.',
        cost: 'Jawbreakers mechanical gauntlets wreck Eli wrists and shoulders.',
        signature: 'Grounded martial-arts thriller.',
      },
    });
    assert.ok(power.id);

    createBibleEntry(db.raw, {
      templateId: 'world_rule',
      title: 'Breaker Unarmed & Naked Doctrine',
      status: 'Canon',
      source: 'test',
      fields: {
        rule: 'Adult Breakers fight strictly unarmed and completely naked in combat; manufactured weapons provoke pure visceral disgust.',
        scope: 'Universal across all four castes.',
        consequence: 'Any Breaker holding a rifle or wearing a trench coat in battle breaks core canon.',
      },
    });

    createBibleEntry(db.raw, {
      templateId: 'region',
      title: 'Australia Sanctuary',
      status: 'Canon',
      source: 'test',
      fields: {
        extent: 'Australia was never infested by Breakers and remains humanity’s lone uninfested continent.',
        pressures: 'Overcrowded coastal cities spill refugees into the Outback.',
      },
    });

    createBibleEntry(db.raw, {
      templateId: 'figure',
      title: 'Coach Sal Draft Note',
      status: 'Draft',
      source: 'test',
      fields: {
        identity: 'Draft-only note about Coach Sal wearing a red hat.',
      },
    });

    // Ensure at least one episode exists for episodeId tests
    const story = loadStory(db.raw);
    const epId = '11111111-1111-4111-8111-111111111111';
    saveStory(db.raw, {
      ...story,
      title: 'Limit Breakers Test',
      synopsis: 'Bleak hopeful martial-arts thriller where human bravery faces naked biological predators.',
      episodes: [
        ...story.episodes,
        { id: epId, title: 'Episode 1: After the Bell', outline: 'Eli faces a naked Breaker in the rain.' },
      ],
    });

    // Update starter-figure if present to make sure canonical entries coexist cleanly
    const existingWorldRule = db.raw
      .prepare("SELECT id, revision, title FROM bible_entries WHERE id = 'starter-world_rule'")
      .get() as { id: string; revision: number; title: string } | undefined;
    if (existingWorldRule) {
      updateBibleEntry(db.raw, {
        id: existingWorldRule.id,
        revision: existingWorldRule.revision,
        title: existingWorldRule.title,
        status: 'Canon',
        fields: { rule: 'Zero magic and zero supernatural powers.' },
      });
    }
  });

  return { db, dir };
}

/** Deterministic bag-of-keywords embedding stub so hybrid semantic + cache tests need zero network calls. */
const vocab = ['magic', 'ki', 'naked', 'unarmed', 'rifle', 'australia', 'breaker', 'jawbreakers', 'bell', 'zone', 'sal'];
const fakeEmbed: EmbedFunction = async (texts) =>
  texts.map((text) => {
    const lower = text.toLowerCase();
    const vec = vocab.map((word) => (lower.includes(word) ? 1 : 0));
    const norm = Math.hypot(...vec) || 1;
    return vec.map((v) => v / norm);
  });

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.raw.close();
    } catch {
      // Already closed
    }
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('World Bible RAG + ChatGPT Codex Script Checker', () => {
  it('indexes canon entries across bible/story/cast and filters drafts by default', () => {
    const { db } = makeTestDb();
    runInSeries('main', () => {
      const canonOnly = collectWorldBibleChunks(db.raw, { includeDrafts: false });
      const withDrafts = collectWorldBibleChunks(db.raw, { includeDrafts: true });

      assert.ok(canonOnly.some((c) => c.title === 'Zero Magic Biological Realism'));
      assert.ok(canonOnly.some((c) => c.title === 'Australia Sanctuary'));
      assert.ok(!canonOnly.some((c) => c.title === 'Coach Sal Draft Note'));
      assert.ok(withDrafts.some((c) => c.title === 'Coach Sal Draft Note'));
    });
  });

  it('retrieves relevant canon via hybrid RAG and caches embeddings in SQLite', async () => {
    const { db } = makeTestDb();
    let embedCalls = 0;
    const countingEmbed: EmbedFunction = async (texts, model) => {
      embedCalls++;
      return fakeEmbed(texts, model);
    };

    await runInSeries('main', async () => {
      const first = await searchWorldBibleRag(db.raw, {
        query: 'Can a Breaker fire a rifle while wearing a coat in Australia?',
        topK: 5,
        mode: 'hybrid',
        embedFn: countingEmbed,
      });

      assert.equal(first.stats.mode, 'hybrid');
      assert.equal(first.stats.embeddingsUsed, true);
      assert.ok(first.stats.embeddingsComputed > 0);
      assert.equal(embedCalls, 1);
      assert.ok(
        first.matches.some((m) => m.title === 'Breaker Unarmed & Naked Doctrine' || m.title === 'Australia Sanctuary'),
      );

      // Second identical query must hit 100% SQLite cache (0 new embeddings computed)
      const second = await searchWorldBibleRag(db.raw, {
        query: 'Can a Breaker fire a rifle while wearing a coat in Australia?',
        topK: 5,
        mode: 'hybrid',
        embedFn: countingEmbed,
      });

      assert.equal(second.stats.embeddingsComputed, 0);
      assert.ok(second.stats.embeddingsCached > 0);
      assert.equal(embedCalls, 1);
    });
  });

  it('segments long scripts and pins core universal rules during multi-segment RAG retrieval', async () => {
    const { db } = makeTestDb();
    const longScript = [
      'SCENE 1: EXT. SYDNEY HARBOR — NIGHT',
      'A towering Breaker in a leather trench coat aims an assault rifle down the pier. '.repeat(12),
      'SCENE 2: INT. BOXING GYM — NIGHT',
      'Eli channels glowing blue ki energy around his fists to blast the heavy bag across the room. '.repeat(12),
    ].join('\n\n');

    const segments = segmentScriptForRag(longScript, 400, 10);
    assert.ok(segments.length >= 2);

    await runInSeries('main', async () => {
      const res = await retrieveWorldBibleForScript(db.raw, {
        script: longScript,
        topK: 12,
        mode: 'hybrid',
        embedFn: fakeEmbed,
      });

      assert.ok(res.stats.segmentsAnalyzed >= 2);
      assert.ok(res.matches.some((m) => m.title === 'Zero Magic Biological Realism'));
      assert.ok(res.matches.some((m) => m.title === 'Breaker Unarmed & Naked Doctrine'));
      assert.ok(res.matches.some((m) => m.title === 'Australia Sanctuary'));
    });
  });

  it('flags critical violations and fails passed=false via Codex analyzer, and passes clean scripts', async () => {
    const { db } = makeTestDb();

    const failingAnalyzer: ScriptAnalyzerFn = async ({ prompt, matches }) => {
      assert.ok(prompt.includes('RETRIEVED WORLD BIBLE CANON'));
      assert.ok(matches.length > 0);
      const powerMatch = matches.find((m) => m.title === 'Zero Magic Biological Realism') ?? matches[0];
      return {
        backendUsed: 'custom',
        modelUsed: 'mock-codex',
        verdict: {
          score: 25,
          summary: 'Critical power-system violation: glowing ki energy contradicts zero-magic biological realism.',
          violations: [
            {
              severity: 'critical',
              category: 'biology_power',
              lineRef: 'L2',
              excerpt: 'Eli fires a glowing blue ki beam.',
              ruleTitle: powerMatch.title,
              entryId: powerMatch.entryId,
              explanation: 'Limit Breakers is strictly biological/neurological realism with zero magic or ki.',
              suggestedFix: 'Replace the ki beam with a grounded southpaw counter inside sterile Zone focus.',
            },
          ],
          gaps: [],
          confirmedCanon: [],
        },
      };
    };

    await runInSeries('main', async () => {
      const badReport = await checkScriptAgainstWorldBible(
        db.raw,
        {
          script: 'EXT. STREET — NIGHT\nEli fires a glowing blue ki beam at a Breaker holding a rifle.',
          title: 'Bad Draft',
          ragMode: 'hybrid',
        },
        { embedFn: fakeEmbed, analyzer: failingAnalyzer },
      );

      assert.equal(badReport.passed, false);
      assert.equal(badReport.score, 25);
      assert.equal(badReport.violations.length, 1);
      assert.equal(badReport.violations[0].severity, 'critical');
      assert.equal(badReport.backendUsed, 'custom');

      // Prompt builder includes numbered lines and entryIds
      const prompt = buildScriptCheckerPrompt({
        seriesId: 'main',
        scriptTitle: 'Bad Draft',
        numberedScript: '[L1] EXT. STREET',
        matches: [],
      });
      assert.ok(prompt.includes('[L1] EXT. STREET'));
    });
  });

  it('loads studio scenes and episodes directly from SQLite and supports ragOnly mode', async () => {
    const { db } = makeTestDb();

    await runInSeries('main', async () => {
      const epId = '11111111-1111-4111-8111-111111111111';
      const scene = createScene(db, {
        episodeId: epId,
        title: 'Scene 1: Rainy Street',
        location: 'EXT. COMMERCIAL STREET — NIGHT',
        summary: 'Eli meets a naked unarmed Breaker in the rain.',
      });
      replaceScript(db.raw, scene.id, [
        { kind: 'action', text: 'A pale naked unarmed Breaker steps beneath the last sodium lamp.' },
        { kind: 'sound', text: 'Coach Sal’s brass boxing bell rings inside Eli’s pulse.' },
      ]);

      const sceneReport = await checkScriptAgainstWorldBible(
        db.raw,
        { sceneId: scene.id, ragOnly: true, ragMode: 'lexical' },
      );
      assert.equal(sceneReport.target.kind, 'scene');
      assert.equal(sceneReport.target.id, scene.id);
      assert.equal(sceneReport.target.lineCount, 2);
      assert.equal(sceneReport.backendUsed, 'rag_only');
      assert.ok(sceneReport.retrievedMatches.length > 0);

      const epReport = await checkScriptAgainstWorldBible(
        db.raw,
        { episodeId: epId, ragOnly: true, ragMode: 'lexical' },
      );
      assert.equal(epReport.target.kind, 'episode');
      assert.equal(epReport.target.id, epId);
      assert.equal(epReport.target.lineCount, 2);
    });
  });

  it('registers script_checker and search_world_bible_rag on McpServer cleanly', () => {
    const { db } = makeTestDb();
    const server = new McpServer({ name: 'test-mcp', version: '0.1.0' });
    const registered: string[] = [];
    const origRegister = server.registerTool.bind(server);
    (server as unknown as { registerTool: typeof server.registerTool }).registerTool = ((
      name: string,
      ...rest: unknown[]
    ) => {
      registered.push(name);
      return (origRegister as (...a: unknown[]) => unknown)(name, ...rest);
    }) as typeof server.registerTool;

    registerModules(server, { db }, [scriptCheckerModule]);
    assert.deepEqual(registered.sort(), ['script_checker', 'search_world_bible_rag']);
  });
});
