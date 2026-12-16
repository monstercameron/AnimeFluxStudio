import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

// Keep test logs isolated from the workspace logs directory
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kling-prompt-test-'));
process.env.ANIMEFLUX_LOG_LEVEL = 'error';

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: path.join(TMP, 'animeflux.sqlite'), source: 'server' });

const {
  formatKling45Prompt,
  KLING45_PROMPT_GUIDE,
  klingPromptInputSchema,
  lintKling45Prompt,
} = await import('../../server/klingPromptBuilder');
const { klingPromptModule } = await import('../../mcp/tools/klingPrompt');
const { estimateVideoCostUsd, ratePerSecondUsd } = await import('../../src/core/videoPricing');
import type { McpContext } from '../../mcp/registry';

after(() => {
  if (path.basename(TMP).startsWith('kling-prompt-test-')) {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 1. KLING45_PROMPT_GUIDE structure & alignment with videoPricing.ts
// ---------------------------------------------------------------------------

describe('KLING45_PROMPT_GUIDE playbook', () => {
  test('contains all required playbook sections, model specs, pricing, cameras, and templates', () => {
    assert.ok(KLING45_PROMPT_GUIDE.modelSpecs);
    assert.ok(KLING45_PROMPT_GUIDE.coreFormula);
    assert.ok(KLING45_PROMPT_GUIDE.cameraVocabulary);
    assert.ok(KLING45_PROMPT_GUIDE.multiShotRules);
    assert.ok(KLING45_PROMPT_GUIDE.animeSakugaBestPractices.length >= 4);
    assert.ok(KLING45_PROMPT_GUIDE.antiFreezeRules);
    assert.ok(KLING45_PROMPT_GUIDE.moderationSafetyMap.length >= 4);
    assert.ok(KLING45_PROMPT_GUIDE.draftTo1080pWorkflow);
    assert.ok(KLING45_PROMPT_GUIDE.templates);

    // Exact model spec & pricing alignment
    assert.deepEqual(KLING45_PROMPT_GUIDE.modelSpecs.durationRangeSec, { min: 3, max: 45 });
    assert.equal(KLING45_PROMPT_GUIDE.modelSpecs.maxPromptTokens, 16_000);
    assert.equal(KLING45_PROMPT_GUIDE.modelSpecs.draftRetentionDays, 14);
    assert.equal(
      KLING45_PROMPT_GUIDE.modelSpecs.pricingUsdPerSec.draft480p,
      ratePerSecondUsd('kling-4.5-i2v', '480p'),
    );
    assert.equal(
      KLING45_PROMPT_GUIDE.modelSpecs.pricingUsdPerSec.render1080p,
      ratePerSecondUsd('kling-4.5-i2v', '1080p'),
    );
    assert.equal(KLING45_PROMPT_GUIDE.modelSpecs.pricingUsdPerSec.draft480p, 0.049);
    assert.equal(KLING45_PROMPT_GUIDE.modelSpecs.pricingUsdPerSec.render1080p, 0.197);

    // Endpoints
    assert.equal(
      KLING45_PROMPT_GUIDE.modelSpecs.endpoints.imageToVideo.falEndpoint,
      'kling/v4.5-preview/image-to-video',
    );
    assert.equal(
      KLING45_PROMPT_GUIDE.modelSpecs.endpoints.textToVideo.falEndpoint,
      'kling/v4.5-preview/text-to-video',
    );
    assert.equal(
      KLING45_PROMPT_GUIDE.modelSpecs.endpoints.draftToVideo.falEndpoint,
      'kling/v4.5-preview/draft-to-video',
    );

    // Camera vocabulary coverage
    for (const cam of [
      'tracking',
      'orbit',
      'fly-through',
      'push-in',
      'pull-back',
      'crane',
      'whip-pan',
      'locked-down',
    ] as const) {
      assert.ok(KLING45_PROMPT_GUIDE.cameraVocabulary[cam], `Missing camera vocabulary: ${cam}`);
      assert.ok(KLING45_PROMPT_GUIDE.cameraVocabulary[cam].landmarkExample.length > 10);
    }

    // All 3 templates exist and compile to Grade A prompts
    for (const key of ['animeActionDuel', 'emotionalDialogueClimax', 'cinematicEstablishing'] as const) {
      const tpl = KLING45_PROMPT_GUIDE.templates[key];
      assert.ok(tpl, `Missing template: ${key}`);
      const compiled = formatKling45Prompt(tpl.structuredInput);
      assert.equal(compiled.lint.grade, 'A', `Template ${key} should compile to Grade A (got ${compiled.lint.score})`);
      assert.ok(compiled.lint.score >= 90);
      assert.equal(compiled.lint.safeForSubmission, true);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. formatKling45Prompt: compilation, pricing math, anti-freeze & audio toggle
// ---------------------------------------------------------------------------

describe('formatKling45Prompt', () => {
  test('compiles multi-beat prompts with exact Draft/1080p cost math and full beat summary', () => {
    const result = formatKling45Prompt({
      mode: 'i2v',
      durationSec: 10,
      style: 'theatrical 2D anime sakuga with crisp cel shading',
      setting: 'moonlit bamboo bridge arching over a misty ravine',
      lighting: 'cool silver moonlight against glowing blue talismans',
      directorStyleKeywords: ['wind-whipped cloth physics', 'spark trails'],
      subjects: [
        { name: 'Akira', traits: 'silver spiky hair, midnight blue coat, drawn katana' },
        { name: 'Ryu', traits: 'crimson headband, torn gauntlets, black spear' },
      ],
      beats: [
        {
          startSec: 0,
          endSec: 4,
          shotType: 'wide two-shot',
          cameraMove: 'smooth slow tracking glide',
          landmark: 'past swaying foreground bamboo stalks',
          action: 'Akira slides forward across the wet planks while wind whips his blue coat',
          emotionShift: 'focused resolve',
        },
        {
          startSec: 4,
          endSec: 10,
          shotType: 'dynamic medium shot',
          cameraMove: 'sweeping 180-degree orbit',
          landmark: 'circling past drifting glowing talismans and mist',
          action: 'Ryu lunges with his black spear as Akira deflects the thrust in a shower of bright sparks',
          emotionShift: 'fierce exhilaration',
        },
      ],
      includeNativeAudio: false,
      audioBrief: {
        ambience: 'should be omitted when includeNativeAudio is false',
        dialogue: [{ atSec: 2, speaker: 'Akira', line: 'This line must be omitted.' }],
      },
    });

    // Resolution defaults to 480p Draft
    assert.equal(result.resolution, '480p');
    assert.equal(result.durationSec, 10);

    // Exact cost math ($0.049/s Draft, $0.197/s 1080p)
    assert.equal(result.estimatedDraftCostUsd, 0.49);
    assert.equal(result.estimated1080pCostUsd, 1.97);
    assert.equal(result.estimatedDraftCostUsd, estimateVideoCostUsd('kling-4.5-i2v', '480p', 10));
    assert.equal(result.estimated1080pCostUsd, estimateVideoCostUsd('kling-4.5-i2v', '1080p', 10));

    // Prompt structure checks
    assert.match(result.prompt, /Shot 1 \(0-4s\):/);
    assert.match(result.prompt, /Shot 2 \(4-10s\):/);
    assert.match(result.prompt, /Subjects: Akira \(silver spiky hair/);
    assert.match(result.prompt, /Exclusions: no text, no subtitles, no watermark\./);

    // External audio mix discipline: audioBrief omitted when includeNativeAudio is false
    assert.doesNotMatch(result.prompt, /Sound & Dialogue:/);
    assert.doesNotMatch(result.prompt, /This line must be omitted/);

    // Beat summary & Grade A lint
    assert.equal(result.beatSummary.count, 2);
    assert.equal(result.beatSummary.totalCoveredSec, 10);
    assert.equal(result.beatSummary.coverageRatio, 1);
    assert.equal(result.beatSummary.exceedsDuration, false);
    assert.equal(result.beatSummary.hasGaps, false);
    assert.equal(result.beatSummary.hasOverlaps, false);
    assert.equal(result.lint.grade, 'A');
    assert.ok(result.lint.score >= 90);
    assert.equal(result.lint.safeForSubmission, true);
  });

  test('computes exact pricing for 30s and 45s clips and includes native audio when enabled', () => {
    const res30 = formatKling45Prompt({
      mode: 't2v',
      durationSec: 30,
      resolution: '1080p',
      style: 'cinematic anime drama',
      setting: 'lantern-lit harbor boardwalk at dusk',
      subjects: [{ name: 'Mina', traits: 'black bob haircut, yellow raincoat' }],
      beats: [
        {
          startSec: 0,
          endSec: 10,
          cameraMove: 'smooth slow push-in',
          landmark: 'past wooden harbor bollards',
          action: 'Mina steps toward the railing as sea spray drifts across the boardwalk',
        },
        {
          startSec: 10,
          endSec: 20,
          cameraMove: 'steady lateral tracking',
          landmark: 'alongside swaying glass lanterns',
          action: 'She pulls a folded letter from her coat pocket and opens it against the wind',
        },
        {
          startSec: 20,
          endSec: 30,
          cameraMove: 'slow rising crane reveal',
          landmark: 'clearing the pier awning toward the departing ferry',
          action: 'Mina waves eagerly as ferry floodlights sweep across the dark harbor waves',
        },
      ],
      includeNativeAudio: true,
      audioBrief: {
        ambience: 'harbor waves lapping against timber pilings',
        foley: 'crisp paper rustling in the breeze',
        music: 'warm cello melody swelling softly',
        dialogue: [{ atSec: 12, speaker: 'Mina', line: 'I finally made it before the last boat.' }],
      },
    });

    assert.equal(res30.resolution, '1080p');
    assert.equal(res30.estimatedDraftCostUsd, 1.47);
    assert.equal(res30.estimated1080pCostUsd, 5.91);
    assert.match(res30.prompt, /Sound & Dialogue:/);
    assert.match(res30.prompt, /At 12s, Mina says: "I finally made it before the last boat\."/);
    assert.match(res30.prompt, /Ambience: harbor waves/);
    assert.equal(res30.lint.grade, 'A');

    // 45s upper bound pricing check
    const res45 = formatKling45Prompt({
      ...KLING45_PROMPT_GUIDE.templates.cinematicEstablishing.structuredInput,
      durationSec: 45,
      beats: [
        {
          startSec: 0,
          endSec: 15,
          cameraMove: 'smooth soaring fly-through',
          landmark: 'under fluttering festival banners',
          action: 'Morning mist pours off the waterfall cliffs as white birds glide through the canyon',
        },
        {
          startSec: 15,
          endSec: 30,
          cameraMove: 'steady lateral tracking',
          landmark: 'alongside terraced wooden rooftops',
          action: 'Wooden cable cars climb steadily across the valley while lanterns flicker in the breeze',
        },
        {
          startSec: 30,
          endSec: 45,
          cameraMove: 'slow rising crane reveal',
          landmark: 'clearing the cedar summit pagoda',
          action: 'Golden dawn sunlight sweeps across the valley rooftops as chimney smoke curls skyward',
        },
      ],
    });
    assert.equal(res45.estimatedDraftCostUsd, 2.205);
    assert.equal(res45.estimated1080pCostUsd, 8.865);
    assert.equal(res45.lint.safeForSubmission, true);
  });

  test('auto-neutralizes static freeze-trap lead-ins in beat actions', () => {
    const result = formatKling45Prompt({
      mode: 'i2v',
      durationSec: 6,
      style: 'crisp 2D anime sakuga',
      setting: 'snowy temple courtyard',
      subjects: [{ name: 'Ken', traits: 'white haori, raven hair, drawn katana' }],
      beats: [
        {
          startSec: 0,
          endSec: 6,
          cameraMove: 'smooth slow push-in',
          landmark: 'past drifting snowflakes and stone lantern',
          action: 'Stillness fills the courtyard as Ken stands frozen before raising his blade',
        },
      ],
    });

    assert.equal(result.beatSummary.beats[0].antiFreezeAdjusted, true);
    assert.equal(result.lint.safeForSubmission, true);
    assert.ok(!result.lint.issues.some((i) => i.code.startsWith('FREEZE_TRAP')));
  });

  test('rejects invalid durationSec outside 3..45 via schema and invalid beat ranges', () => {
    assert.throws(() =>
      klingPromptInputSchema.parse({
        ...KLING45_PROMPT_GUIDE.templates.cinematicEstablishing.structuredInput,
        durationSec: 2,
      }),
    );
    assert.throws(() =>
      klingPromptInputSchema.parse({
        ...KLING45_PROMPT_GUIDE.templates.cinematicEstablishing.structuredInput,
        durationSec: 46,
      }),
    );
    assert.throws(() =>
      formatKling45Prompt({
        ...KLING45_PROMPT_GUIDE.templates.cinematicEstablishing.structuredInput,
        beats: [
          {
            startSec: 5,
            endSec: 3,
            cameraMove: 'smooth push-in',
            action: 'Wind blows through cedar trees',
          },
        ],
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// 3. lintKling45Prompt: pitfall detection & clean Grade-A scoring
// ---------------------------------------------------------------------------

describe('lintKling45Prompt', () => {
  test('catches freeze traps at opening and beat starts', () => {
    const res = lintKling45Prompt(
      'Stillness drapes the moonlit shrine as both anime samurai stand frozen beneath the torii gate.',
      { durationSec: 8, mode: 'i2v' },
    );
    assert.equal(res.safeForSubmission, false);
    assert.ok(res.issues.some((i) => i.code === 'FREEZE_TRAP_OPENING' && i.severity === 'error'));
  });

  test('catches fal.ai 422 moderation false-positive triggers', () => {
    const res = lintKling45Prompt(
      'Rain streaks across the shrine courtyard as the swordsman grips steel bare in his hand and charges with a naked blade.',
      { durationSec: 6, mode: 'i2v' },
    );
    assert.equal(res.safeForSubmission, false);
    const modIssues = res.issues.filter((i) => i.code === 'MODERATION_TRIGGER' && i.severity === 'error');
    assert.ok(modIssues.length >= 2, `Expected >=2 moderation issues, got ${modIssues.length}`);
    assert.ok(modIssues.some((i) => /drawn katana|unsheathed/i.test(i.suggestion)));
  });

  test('catches contradictory camera moves in the same beat, but allows different cameras across beats', () => {
    const badStaticOrbit = lintKling45Prompt(
      'Anime rooftop duel at dusk in rain. Shot 1 (0-5s): Static shot orbiting rapidly around the wooden pagoda as Ren slashes through sparks.',
      { durationSec: 5, mode: 'i2v' },
    );
    assert.equal(badStaticOrbit.safeForSubmission, false);
    assert.ok(badStaticOrbit.issues.some((i) => i.code === 'CONTRADICTORY_CAMERA_MOVES' && i.severity === 'error'));

    const badOpposingDolly = lintKling45Prompt(
      'Anime street chase under neon rain. Smooth push-in while pulling back past glowing lanterns as Hana sprints forward.',
      { durationSec: 5, mode: 't2v' },
    );
    assert.equal(badOpposingDolly.safeForSubmission, false);
    assert.ok(badOpposingDolly.issues.some((i) => i.code === 'CONTRADICTORY_CAMERA_MOVES' && i.severity === 'error'));

    // Multi-shot where Shot 1 is locked-down and Shot 2 orbits -> valid!
    const validMultiShot = lintKling45Prompt(
      [
        'High-budget 2D anime sakuga in a rain-drenched shrine courtyard. Subjects: Ren (spiky raven hair, crimson scarf, drawn katana).',
        'Shot 1 (0-4s): Wide locked-down frame anchored by swaying foreground bamboo as Ren dashes through puddles.',
        'Shot 2 (4-8s): Sweeping 180-degree orbit past vermilion torii pillars as Ren parries a burst of amber sparks.',
        'Exclusions: no text, no subtitles, no watermark.',
      ].join('\n'),
      { durationSec: 8, mode: 'i2v' },
    );
    assert.equal(validMultiShot.safeForSubmission, true);
    assert.ok(!validMultiShot.issues.some((i) => i.code === 'CONTRADICTORY_CAMERA_MOVES'));
  });

  test('catches wasted API parameter tokens (4K, 30 seconds, 16:9, 1080p)', () => {
    const res = lintKling45Prompt(
      'Create a 4K 30 seconds 16:9 anime rooftop duel in 1080p as Ren dashes past glowing lanterns and clashes blades in the rain.',
      { durationSec: 10, mode: 't2v' },
    );
    const wasted = res.issues.find((i) => i.code === 'WASTED_API_PARAMETERS');
    assert.ok(wasted, 'Expected WASTED_API_PARAMETERS warning');
    assert.equal(wasted.severity, 'warn');
    assert.match(wasted.message, /4K/i);
    assert.match(wasted.message, /30 seconds/i);
    assert.match(wasted.message, /16:9/i);
  });

  test('catches missing timed beats on >= 12s clips and beat timestamps exceeding durationSec', () => {
    const longNoBeats = lintKling45Prompt(
      'Theatrical 2D anime sakuga in a rainy courtyard as Ren in his crimson scarf dashes across wet wood and clashes blades with bright sparks.',
      { durationSec: 18, mode: 'i2v' },
    );
    assert.ok(longNoBeats.issues.some((i) => i.code === 'MISSING_TIMED_BEATS'));

    const exceeds = lintKling45Prompt(
      [
        'Theatrical 2D anime sakuga in a rainy courtyard. Subjects: Ren (raven hair, crimson scarf).',
        'Shot 1 (0-6s): Smooth tracking glide past stone lanterns as Ren sprints across puddles.',
        'Shot 2 (6-16s): Sweeping orbit around torii pillars as blades lock in a burst of sparks.',
      ].join('\n'),
      { durationSec: 12, mode: 'i2v' },
    );
    assert.equal(exceeds.safeForSubmission, false);
    assert.ok(exceeds.issues.some((i) => i.code === 'BEAT_EXCEEDS_DURATION' && i.severity === 'error'));
  });

  test('scores clean, well-structured Kling 4.5 prompts >= 90 (Grade A)', () => {
    const cleanPrompt = [
      'Continuing fluid motion directly from the opening frame in high-budget 2D anime sakuga with crisp cel shading. Setting: rain-drenched cedar shrine courtyard.',
      'Lighting: cool silver moonlight rim-light against warm amber stone lanterns.',
      'Subjects: Ren (spiky raven hair, crimson scarf, indigo haori, drawn katana); Kuro (silver ponytail, black shoulder armor, twin curved blades).',
      'Shot 1 (0-5s): Wide low-angle shot, smooth slow tracking glide past wet foreground lanterns. Wind whips Ren’s scarf as he lunges across rain-slicked boards and Kuro pivots into guard.',
      'Shot 2 (5-10s): Dynamic medium shot, sweeping 180-degree orbit weaving between vermilion torii pillars. Their blades clash in a bright shower of sparks and drifting maple leaves.',
      'Exclusions: no text, no subtitles, no watermark.',
    ].join('\n');

    const res = lintKling45Prompt(cleanPrompt, { durationSec: 10, mode: 'i2v' });
    assert.ok(res.score >= 90, `Expected score >= 90, got ${res.score} (${JSON.stringify(res.issues)})`);
    assert.equal(res.grade, 'A');
    assert.equal(res.safeForSubmission, true);
    assert.ok(res.wordCount > 40);
    assert.ok(res.estimatedTokens >= res.wordCount);
  });
});

// ---------------------------------------------------------------------------
// 4. klingPromptModule MCP registration & tool execution
// ---------------------------------------------------------------------------

describe('klingPromptModule MCP registration', () => {
  test('registers all 3 read-only MCP tools cleanly and returns valid JSON responses', async () => {
    assert.equal(klingPromptModule.name, 'kling-prompt');

    type RegisteredEntry = {
      config: { title?: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } };
      handler: (args: Record<string, unknown>) => Promise<CallToolResult>;
    };
    const registered = new Map<string, RegisteredEntry>();

    const fakeServer = {
      registerTool(
        name: string,
        config: RegisteredEntry['config'],
        handler: RegisteredEntry['handler'],
      ) {
        registered.set(name, { config, handler });
      },
    } as unknown as McpServer;

    klingPromptModule.register(fakeServer, {} as McpContext);

    assert.deepEqual(
      Array.from(registered.keys()).sort(),
      ['format_kling45_prompt', 'get_kling45_prompt_guide', 'lint_kling45_prompt'],
    );

    for (const [name, entry] of registered) {
      assert.equal(entry.config.annotations?.readOnlyHint, true, `Tool ${name} must be readOnlyHint: true`);
    }

    // 1. Invoke get_kling45_prompt_guide (full + section filter)
    const fullGuideRes = await registered.get('get_kling45_prompt_guide')!.handler({});
    assert.equal(fullGuideRes.isError, undefined);
    const fullGuideJson = JSON.parse((fullGuideRes.content[0] as { text: string }).text) as typeof KLING45_PROMPT_GUIDE;
    assert.equal(fullGuideJson.modelSpecs.maxPromptTokens, 16_000);

    const sectionRes = await registered.get('get_kling45_prompt_guide')!.handler({ section: 'cameraVocabulary' });
    const sectionJson = JSON.parse((sectionRes.content[0] as { text: string }).text) as {
      section: string;
      data: typeof KLING45_PROMPT_GUIDE.cameraVocabulary;
    };
    assert.equal(sectionJson.section, 'cameraVocabulary');
    assert.ok(sectionJson.data.orbit);

    // 2. Invoke format_kling45_prompt
    const formatRes = await registered.get('format_kling45_prompt')!.handler(
      KLING45_PROMPT_GUIDE.templates.animeActionDuel.structuredInput as unknown as Record<string, unknown>,
    );
    assert.equal(formatRes.isError, undefined);
    const formatJson = JSON.parse((formatRes.content[0] as { text: string }).text) as {
      prompt: string;
      estimatedDraftCostUsd: number;
      estimated1080pCostUsd: number;
      lint: { grade: string; safeForSubmission: boolean };
    };
    assert.equal(formatJson.estimatedDraftCostUsd, 0.735);
    assert.equal(formatJson.estimated1080pCostUsd, 2.955);
    assert.equal(formatJson.lint.grade, 'A');
    assert.equal(formatJson.lint.safeForSubmission, true);

    // 3. Invoke lint_kling45_prompt
    const lintRes = await registered.get('lint_kling45_prompt')!.handler({
      prompt: 'Stillness blankets the 4K 16:9 rooftop as he grips steel bare in his hand in a static shot orbiting fast.',
      durationSec: 15,
      mode: 'i2v',
    });
    assert.equal(lintRes.isError, undefined);
    const lintJson = JSON.parse((lintRes.content[0] as { text: string }).text) as {
      safeForSubmission: boolean;
      issues: Array<{ code: string }>;
    };
    assert.equal(lintJson.safeForSubmission, false);
    const codes = new Set(lintJson.issues.map((i) => i.code));
    assert.ok(codes.has('FREEZE_TRAP_OPENING'));
    assert.ok(codes.has('MODERATION_TRIGGER'));
    assert.ok(codes.has('CONTRADICTORY_CAMERA_MOVES'));
    assert.ok(codes.has('WASTED_API_PARAMETERS'));
    assert.ok(codes.has('MISSING_TIMED_BEATS'));
  });
});
