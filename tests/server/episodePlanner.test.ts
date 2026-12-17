import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { episodePlannerModule } from '../../mcp/tools/episodePlanner';
import { roundSec } from '../../server/audioPrecision';
import { AnimeFluxDB } from '../../server/db';
import { planEpisodeBudgetAndPacing } from '../../server/episodePlanner';
import { createScene, replaceScript } from '../../server/scenes';
import { runInSeries } from '../../server/series';
import { loadStory, saveStory } from '../../server/story';

const tempDirs: string[] = [];
const openDbs: AnimeFluxDB[] = [];

const EPISODE_ID = '22222222-2222-4222-8222-222222222222';

function makeEpisodeTestDb(): { db: AnimeFluxDB; dir: string; sceneIds: string[]; totalDialogueLines: number; totalLines: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-episode-planner-test-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'test.sqlite');
  const db = new AnimeFluxDB(dbPath);
  openDbs.push(db);

  const sceneIds: string[] = [];
  let totalDialogueLines = 0;
  let totalLines = 0;

  runInSeries('main', () => {
    const now = Date.now();
    // Ensure cast speakers exist in the active series for script dialogue lines
    db.upsertRosterCharacter({
      id: 'ren',
      name: 'Ren',
      archetype: 'Stoic Swordsman',
      personality: 'Calm under pressure',
      combatStyle: 'Iaijutsu',
      hairDetails: 'Dark spiky hair',
      outfitDetails: 'Charcoal haori with crimson scarf',
      motifs: 'Rain and steel',
      animeStyle: '2D theatrical anime cel',
      proportion: 'shonen',
      hairStyle: 'spiky',
      rightHandProp: 'katana',
      leftHandProp: 'none',
      showCloak: true,
      skinHex: '#f6d5be',
      hairHex: '#1e293b',
      outfitPrimaryHex: '#334155',
      outfitSecondaryHex: '#0f172a',
      accentHex: '#e11d48',
      locked: false,
      sheetUrl: null,
      updatedAt: now,
    });
    db.upsertRosterCharacter({
      id: 'akane',
      name: 'Akane',
      archetype: 'Aristocratic Rival',
      personality: 'Sharp and calculating',
      combatStyle: 'Twin-blade counter',
      hairDetails: 'Silver ponytail',
      outfitDetails: 'White and navy haori',
      motifs: 'Mist and azure gleam',
      animeStyle: '2D theatrical anime cel',
      proportion: 'seinen',
      hairStyle: 'ponytail',
      rightHandProp: 'katana',
      leftHandProp: 'none',
      showCloak: true,
      skinHex: '#f8dcc8',
      hairHex: '#e2e8f0',
      outfitPrimaryHex: '#f1f5f9',
      outfitSecondaryHex: '#1e3a5f',
      accentHex: '#0ea5e9',
      locked: false,
      sheetUrl: null,
      updatedAt: now,
    });

    const story = loadStory(db.raw);
    saveStory(db.raw, {
      ...story,
      title: 'Crimson Rain Chronicles',
      synopsis: 'Two rival blades uncover an ambush beneath a rain-soaked mountain shrine.',
      episodes: [
        {
          id: EPISODE_ID,
          title: 'Episode 1: The Last Lantern Before Dawn',
          outline: 'A tense cold-open ambush escalates into a shrine courtyard duel and a shocking cliffhanger betrayal.',
        },
      ],
    });

    // Scene 1 (Cold Open): Suspense thriller beats
    const s1 = createScene(db, {
      episodeId: EPISODE_ID,
      title: 'Cold Open: Shadows Under the Torii Gate',
      location: 'EXT. MOUNTAIN SHRINE GATE — NIGHT',
      summary: 'Heavy dread and stalking shadows creep through the fog as an ambush closes in.',
    });
    const s1Lines = [
      { kind: 'action' as const, text: 'Rain lashes the mossy stone steps while dark shadows creep silently behind the cedar pillars.' },
      { kind: 'sound' as const, text: 'Distant temple bell tolls once, swallowed by wet footsteps stalking through the fog.' },
      { kind: 'dialogue' as const, characterId: 'ren', text: 'Do not turn around. Someone has been hiding behind that wall since we crossed the bridge.', direction: 'whispered, tense pause' },
      { kind: 'action' as const, text: 'A single lantern flickers out in the dread silence as a silhouette steps into the mist.' },
    ];
    replaceScript(db.raw, s1.id, s1Lines);
    sceneIds.push(s1.id);

    // Scene 2 (Act A - Part 1): Dialogue drama beats
    const s2 = createScene(db, {
      episodeId: EPISODE_ID,
      title: 'Teahouse Interrogation',
      location: 'INT. LANTERN TEAHOUSE — NIGHT',
      summary: 'Kuro and Shiro confront each other over the missing seal and buried loyalties.',
    });
    const s2Lines = [
      { kind: 'action' as const, text: 'Steam curls from two untouched cups between them across the low cedar table.' },
      { kind: 'dialogue' as const, characterId: 'akane', text: 'You promised the council you would leave the valley before winter took the mountain road.', direction: 'cold, measured' },
      { kind: 'dialogue' as const, characterId: 'ren', text: 'And you promised our master the border shrine would never be sold to the northern lords.', direction: 'quiet intensity' },
      { kind: 'dialogue' as const, characterId: 'akane', text: 'Every promise breaks when the alternative is watching the entire town starve in silence.', direction: 'defensive, tight jaw' },
      { kind: 'dialogue' as const, characterId: 'ren', text: 'Then draw your steel now and stop pretending this ledger is mercy.', direction: 'steel resolve' },
      { kind: 'sound' as const, text: 'A thumb clicks a katana tsuba clear of its lacquer scabbard.' },
    ];
    replaceScript(db.raw, s2.id, s2Lines);
    sceneIds.push(s2.id);

    // Scene 3 (Act A - Part 2): Investigation & tension bridge
    const s3 = createScene(db, {
      episodeId: EPISODE_ID,
      title: 'Courtyard Standoff in the Rain',
      location: 'EXT. SHRINE COURTYARD — NIGHT',
      summary: 'Both swordsmen step into the flooded courtyard while unseen assassins lock the perimeter.',
    });
    const s3Lines = [
      { kind: 'action' as const, text: 'Boot heels sink into rain puddles as both rivals measure the exact distance across the courtyard.' },
      { kind: 'dialogue' as const, characterId: 'akane', text: 'Listen closely. The wind stopped, and the cicadas died ten seconds ago.', direction: 'alert, scanning the eaves' },
      { kind: 'dialogue' as const, characterId: 'ren', text: 'Six blades on the tiled roof. Looks like your council decided neither of us leaves alive.', direction: 'dry, focused' },
      { kind: 'sound' as const, text: 'Clay roof tiles crack overhead as dark figures drop into the torchlight.' },
    ];
    replaceScript(db.raw, s3.id, s3Lines);
    sceneIds.push(s3.id);

    // Scene 4 (Act B): Combat action fight beats
    const s4 = createScene(db, {
      episodeId: EPISODE_ID,
      title: 'Blades of Crimson and Azure',
      location: 'EXT. SHRINE COURTYARD — NIGHT',
      summary: 'Explosive samurai duel and high-speed sword clash against the ambush squad in driving rain.',
    });
    const s4Lines = [
      { kind: 'action' as const, text: 'Kuro explodes forward in a low dash, his crimson scarf snapping across the rain as his blade slashes upward.' },
      { kind: 'sound' as const, text: 'Blinding metallic clash rings out with a shockwave burst of rain droplets.' },
      { kind: 'action' as const, text: 'Shiro vaults over the stone lantern, deflecting two twin-blade strikes in mid-air before driving a fierce counter slash.' },
      { kind: 'dialogue' as const, characterId: 'ren', text: 'Left flank is wide open—take the vanguard while I break their formation!', direction: 'shouting over the clash' },
      { kind: 'action' as const, text: 'Sparks erupt across the drenched courtyard as Kuro and Shiro fight back-to-back in a relentless combat flurry.' },
      { kind: 'dialogue' as const, characterId: 'akane', text: 'Try not to slow down now, old friend!', direction: 'fierce grin' },
      { kind: 'action' as const, text: 'Kuro coils low and unleashes a decisive single-stroke iaijutsu strike that shatters the captain’s spear.' },
    ];
    replaceScript(db.raw, s4.id, s4Lines);
    sceneIds.push(s4.id);

    // Scene 5 (Cliffhanger): Emotional climax & reveal
    const s5 = createScene(db, {
      episodeId: EPISODE_ID,
      title: 'Cliffhanger: The Master’s Broken Crest',
      location: 'EXT. INNER SANCTUM STEPS — PRE-DAWN',
      summary: 'A devastating emotional climax reveal as the fallen leader drops their master’s crest in the final moments.',
    });
    const s5Lines = [
      { kind: 'action' as const, text: 'The defeated captain collapses onto the wet stone; a cracked silver crest rolls out of his cloak toward Kuro’s boots.' },
      { kind: 'dialogue' as const, characterId: 'ren', text: 'Impossible. We buried that crest beside our master’s grave three winters ago.', direction: 'breathless shock, pause' },
      { kind: 'dialogue' as const, characterId: 'akane', text: 'Then whoever sent these men is still alive inside the capital—and they knew we would meet tonight.', direction: 'quiet dread' },
      { kind: 'sound' as const, text: 'Thunder cracks across the pale pre-dawn horizon as the screen cuts to black.' },
    ];
    replaceScript(db.raw, s5.id, s5Lines);
    sceneIds.push(s5.id);

    const allSceneLines = [...s1Lines, ...s2Lines, ...s3Lines, ...s4Lines, ...s5Lines];
    totalLines = allSceneLines.length;
    totalDialogueLines = allSceneLines.filter((l) => l.kind === 'dialogue').length;
  });

  return { db, dir, sceneIds, totalDialogueLines, totalLines };
}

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

describe('Episode Shot-List, Act Pacing & USD Budget Planner', () => {
  it('produces classic anime act structure, exact integer frame alignment, non-zero budget, editing strategies, and 24fps precision', () => {
    const { db, sceneIds, totalDialogueLines, totalLines } = makeEpisodeTestDb();

    runInSeries('main', () => {
      const plan = planEpisodeBudgetAndPacing(db.raw, {
        // Omit episodeId to verify default lookup of first story episode
        targetRuntimeMin: 22,
        fps: 24,
        includeOpEd: true,
        v2vBackend: 'muse-video-2-v2v',
        resolution: '720p',
        includeMuseImage2Anchors: true,
        retryMultiplier: 1.25,
        directorStyleIds: ['akira-kurosawa', 'ufotable'],
      });

      // Episode metadata & director style blend tags
      assert.equal(plan.episode.id, EPISODE_ID);
      assert.equal(plan.episode.title, 'Episode 1: The Last Lantern Before Dawn');
      assert.equal(plan.episode.fps, 24);
      assert.equal(plan.episode.opEdApplied, true);
      assert.equal(plan.episode.targetRuntimeSec, 1320);
      assert.equal(plan.episode.targetStorySec, 1132); // 1320 - (90 OP + 8 eyecatch + 90 ED)
      assert.deepEqual(
        plan.episode.directorStyles.map((d) => d.id),
        ['akira-kurosawa', 'haruo-sotozaki-ufotable']
      );

      // Classic anime act structure in exact broadcast order
      assert.deepEqual(
        plan.actBreakdown.map((a) => a.act),
        ['cold_open', 'op', 'act_a', 'eyecatch', 'act_b', 'cliffhanger', 'ed']
      );
      const opAct = plan.actBreakdown.find((a) => a.act === 'op')!;
      const eyecatchAct = plan.actBreakdown.find((a) => a.act === 'eyecatch')!;
      const edAct = plan.actBreakdown.find((a) => a.act === 'ed')!;
      assert.equal(opAct.durationSec, 90);
      assert.equal(opAct.frameCount, 2160);
      assert.equal(eyecatchAct.durationSec, 8);
      assert.equal(eyecatchAct.frameCount, 192);
      assert.equal(edAct.durationSec, 90);
      assert.equal(edAct.frameCount, 2160);

      // Scenes preserve exact story order
      assert.deepEqual(
        plan.scenes.map((s) => s.sceneId),
        sceneIds
      );
      assert.equal(plan.scenes[0].act, 'cold_open');
      assert.equal(plan.scenes[plan.scenes.length - 1].act, 'cliffhanger');

      // Exact integer frame alignment & contiguity across acts, scenes, and shots
      let expectedActFrame = 0;
      for (const act of plan.actBreakdown) {
        assert.equal(act.startFrame, expectedActFrame);
        assert.equal(act.endFrame - act.startFrame, act.frameCount);
        assert.equal(act.startSec, roundSec(act.startFrame / 24));
        assert.equal(act.endSec, roundSec(act.endFrame / 24));
        assert.equal(act.durationSec, roundSec(act.frameCount / 24));
        expectedActFrame = act.endFrame;
      }
      assert.equal(expectedActFrame, plan.episode.totalFrames);

      const seenLineIds = new Set<string>();
      let countedDialogueLines = 0;

      for (const scene of plan.scenes) {
        assert.equal(scene.endFrame - scene.startFrame, scene.frameCount);
        assert.equal(scene.startSec, roundSec(scene.startFrame / 24));
        assert.equal(scene.endSec, roundSec(scene.endFrame / 24));
        assert.ok(scene.shots.length >= 1);
        assert.equal(scene.editingStrategies.length, 3);

        let shotCursor = scene.startFrame;
        for (const shot of scene.shots) {
          assert.equal(shot.startFrame, shotCursor);
          assert.equal(shot.endFrame - shot.startFrame, shot.frameCount);
          assert.ok(Number.isInteger(shot.frameCount) && shot.frameCount > 0);
          assert.equal(shot.startSec, roundSec(shot.startFrame / 24));
          assert.equal(shot.endSec, roundSec(shot.endFrame / 24));
          assert.equal(shot.durationSec, roundSec(shot.frameCount / 24));
          // V2V segment bounds 4..22s
          assert.ok(shot.durationSec >= 4 && shot.durationSec <= 22, `Shot duration ${shot.durationSec}s out of 4..22s`);
          assert.equal(shot.v2vSegments, 1);

          // Top 3 human-audience editing strategies attached on every shot
          assert.equal(shot.editingStrategies.length, 3);
          assert.ok(shot.humanAudienceGoal.length > 10);
          for (const strat of shot.editingStrategies) {
            assert.ok(strat.id && strat.name && strat.murchRuleTier && strat.audiencePsychology);
          }

          // No script line duplicated or split across shots
          for (const lid of shot.lineIds) {
            assert.ok(!seenLineIds.has(lid), `Line ${lid} appeared in more than one shot`);
            seenLineIds.add(lid);
          }
          countedDialogueLines += shot.dialogueLineCount;
          shotCursor = shot.endFrame;
        }
        assert.equal(shotCursor, scene.endFrame);
      }

      assert.equal(seenLineIds.size, totalLines);
      assert.equal(countedDialogueLines, totalDialogueLines);

      // Verify scene/shot intent classification on combat & suspense scenes
      const coldOpenScene = plan.scenes[0];
      assert.equal(coldOpenScene.dominantIntent, 'suspense_thriller');
      const combatScene = plan.scenes[3];
      assert.equal(combatScene.dominantIntent, 'action_fight');
      assert.ok(combatScene.shots.some((s) => s.intent === 'action_fight'));

      // Non-zero itemized USD budget breakdown & fallback rate for muse-video-2-v2v ($0.16/sec)
      assert.equal(plan.budget.currency, 'USD');
      assert.equal(plan.budget.ratePerSecondUsd, 0.16);
      assert.ok(plan.budget.v2vBaseUsd > 0);
      assert.ok(plan.budget.v2vWithRetriesUsd > plan.budget.v2vBaseUsd);
      assert.ok(plan.budget.museImage2AnchorsUsd > 0);
      assert.ok(plan.budget.voiceGenerationEstimateUsd > 0);
      assert.ok(plan.budget.sttAuditUsd > 0);
      assert.ok(plan.budget.totalEstimatedUsd > 0);
      assert.ok(plan.budget.costPerMinuteUsd > 0);
      const expectedTotal = Number(
        (
          plan.budget.v2vWithRetriesUsd +
          plan.budget.museImage2AnchorsUsd +
          plan.budget.voiceGenerationEstimateUsd +
          plan.budget.sttAuditUsd
        ).toFixed(4)
      );
      assert.equal(plan.budget.totalEstimatedUsd, expectedTotal);

      // Underwritten script vs 22-min target triggers pacing warning
      assert.ok(plan.pacingWarnings.some((w) => /underwritten/i.test(w)));

      // V2V audio discipline rule & exact 24fps precision metadata
      assert.ok(plan.v2vAudioRule.includes('V2V'));
      assert.equal(plan.precision.fps, 24);
      assert.equal(plan.precision.frameDurationMs, 41.6667);
      assert.equal(plan.precision.timeResolutionMs, 41.6667);
      assert.equal(plan.precision.timeUnit, 'seconds');
      assert.equal(plan.precision.timeDecimals, 4);
    });
  });

  it('scales cleanly to exact targetStorySec when script length matches target runtime and prices alternate backends accurately', () => {
    const { db } = makeEpisodeTestDb();

    runInSeries('main', () => {
      // Short 2-minute target (120s) without OP/ED: close to our 5-scene sample script's natural runtime!
      const scaledPlan = planEpisodeBudgetAndPacing(db.raw, {
        episodeId: EPISODE_ID,
        targetRuntimeMin: 2,
        fps: 24,
        includeOpEd: true, // < 15 min -> OP/ED not applied
        v2vBackend: 'muse-video-2-r2v',
        resolution: '720p',
        includeMuseImage2Anchors: false,
        retryMultiplier: 1.0,
      });

      assert.equal(scaledPlan.episode.opEdApplied, false);
      assert.equal(scaledPlan.episode.targetStorySec, 120);
      assert.equal(scaledPlan.episode.plannedStorySec, 120);
      assert.equal(scaledPlan.episode.storyFrames, 2880);
      assert.equal(scaledPlan.episode.totalFrames, 2880);
      assert.equal(scaledPlan.budget.ratePerSecondUsd, 0.08);
      assert.equal(scaledPlan.budget.museImage2AnchorsUsd, 0);
      assert.equal(scaledPlan.budget.v2vBaseUsd, Number((120 * 0.08).toFixed(4)));
      assert.equal(scaledPlan.budget.v2vWithRetriesUsd, scaledPlan.budget.v2vBaseUsd);
      assert.ok(!scaledPlan.actBreakdown.some((a) => a.isBroadcastPackage));

      // Verify existing videoPricing.ts backend rate lookup (kling-4.5-i2v @ 720p = $0.197/sec)
      const klingPlan = planEpisodeBudgetAndPacing(db.raw, {
        episodeId: EPISODE_ID,
        targetRuntimeMin: 2,
        v2vBackend: 'kling-4.5-i2v',
        resolution: '720p',
      });
      assert.equal(klingPlan.budget.ratePerSecondUsd, 0.197);
    });
  });

  it('registers plan_episode_budget_and_pacing cleanly on McpServer and returns structured JSON + errorResult on invalid episodeId', async () => {
    const { db } = makeEpisodeTestDb();
    const server = new McpServer({ name: 'test-mcp', version: '0.1.0' });

    const registeredTools = new Map<
      string,
      { config: { annotations?: Record<string, unknown> }; handler: (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }> }
    >();

    const origRegister = server.registerTool.bind(server);
    (server as unknown as { registerTool: typeof server.registerTool }).registerTool = ((
      name: string,
      config: { annotations?: Record<string, unknown> },
      handler: (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }>
    ) => {
      registeredTools.set(name, { config, handler });
      return (origRegister as (...a: unknown[]) => unknown)(name, config, handler);
    }) as typeof server.registerTool;

    registerModules(server, { db }, [episodePlannerModule]);

    assert.deepEqual([...registeredTools.keys()], ['plan_episode_budget_and_pacing']);
    const tool = registeredTools.get('plan_episode_budget_and_pacing')!;
    assert.equal(tool.config.annotations?.readOnlyHint, true);
    assert.equal(tool.config.annotations?.idempotentHint, true);

    await runInSeries('main', async () => {
      const okRes = await tool.handler({ targetRuntimeMin: 22, fps: 24 });
      assert.ok(!okRes.isError);
      const parsed = JSON.parse(okRes.content[0].text);
      assert.equal(parsed.episode.id, EPISODE_ID);
      assert.equal(parsed.precision.frameDurationMs, 41.6667);
      assert.ok(parsed.budget.totalEstimatedUsd > 0);

      const errRes = await tool.handler({ episodeId: '00000000-0000-4000-8000-999999999999' });
      assert.equal(errRes.isError, true);
      const errBody = JSON.parse(errRes.content[0].text);
      assert.match(errBody.error, /not found/i);
    });
  });
});
