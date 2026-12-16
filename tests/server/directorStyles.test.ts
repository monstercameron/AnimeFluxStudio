import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ANIME_CAMERA_STOCKPILE } from '../../src/core/cameras';
import { adjustmentFields } from '../../src/core/outputControls';
import { reverbPresets } from '../../src/core/sequenceAudio';
import {
  DIRECTOR_STYLES,
  DIRECTOR_TRANSITIONS,
  blendDirectorStyles,
  getDirectorStyle,
  listDirectorStyles,
} from '../../server/directorStyles';
import type { McpContext } from '../../mcp/registry';
import { directorStylesModule } from '../../mcp/tools/directorStyles';

const VALID_CAMERAS = new Set(ANIME_CAMERA_STOCKPILE.map((c) => c.id));
const VALID_REVERBS = new Set(reverbPresets);
const VALID_TRANSITIONS = new Set(DIRECTOR_TRANSITIONS);

const colorGradeSchema = z.object({
  temperature: adjustmentFields.temperature.unwrap(),
  tint: adjustmentFields.tint.unwrap(),
  contrast: adjustmentFields.contrast.unwrap(),
  saturation: adjustmentFields.saturation.unwrap(),
  brightness: adjustmentFields.brightness.unwrap(),
  vignette: adjustmentFields.vignette.unwrap(),
  bloom: adjustmentFields.bloom.unwrap(),
  grain: adjustmentFields.grain.unwrap(),
});

function decimalPlaces(value: number): number {
  const s = String(value);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

describe('directorStyles reference library', () => {
  test('contains exactly 20 unique iconic filmmakers & anime directors', () => {
    assert.equal(DIRECTOR_STYLES.length, 20);

    const ids = new Set(DIRECTOR_STYLES.map((d) => d.id));
    const names = new Set(DIRECTOR_STYLES.map((d) => d.name));
    assert.equal(ids.size, 20, 'all director IDs must be unique');
    assert.equal(names.size, 20, 'all director names must be unique');

    const expectedIds = [
      'akira-kurosawa',
      'hayao-miyazaki',
      'makoto-shinkai',
      'satoshi-kon',
      'hideaki-anno',
      'haruo-sotozaki-ufotable',
      'hiroyuki-imaishi-trigger',
      'mamoru-hosoda',
      'denis-villeneuve',
      'christopher-nolan',
      'quentin-tarantino',
      'wong-kar-wai',
      'wes-anderson',
      'stanley-kubrick',
      'steven-spielberg',
      'martin-scorsese',
      'david-fincher',
      'ridley-scott',
      'bong-joon-ho',
      'guillermo-del-toro',
    ];
    for (const id of expectedIds) {
      assert.ok(ids.has(id), `missing expected director id: ${id}`);
    }
  });

  test('every director maps exclusively to valid AnimeFlux Studio camera, reverb, cadence, transition, and colorGrade values', () => {
    for (const director of DIRECTOR_STYLES) {
      assert.ok(director.summary.length > 60, `${director.id}: summary should be substantive`);
      assert.ok(director.tags.length >= 4, `${director.id}: expected at least 4 tags`);
      assert.ok(director.cameraLanguage.preferredLensesMm.length >= 3, `${director.id}: preferred lenses`);
      assert.ok(director.cameraLanguage.framingPrinciples.length >= 3, `${director.id}: framing principles`);
      assert.ok(director.cameraLanguage.signatureShots.length >= 3, `${director.id}: signature shots`);
      assert.ok(director.blockingAndStaging.length >= 3, `${director.id}: blocking principles`);
      assert.ok(director.promptKeywords.length >= 6, `${director.id}: prompt keywords`);

      // Scene tips populated
      assert.ok(director.sceneDirectingTips.dialogue.length > 30);
      assert.ok(director.sceneDirectingTips.action.length > 30);
      assert.ok(director.sceneDirectingTips.emotionalClimax.length > 30);
      assert.ok(director.sceneDirectingTips.establishing.length > 30);

      // Camera presets valid & unique
      const camSet = new Set(director.studioRecipe.cameraPresets);
      assert.ok(camSet.size >= 4, `${director.id}: expected at least 4 camera presets`);
      assert.equal(camSet.size, director.studioRecipe.cameraPresets.length, `${director.id}: duplicate cameraPresets`);
      for (const presetId of director.studioRecipe.cameraPresets) {
        assert.ok(VALID_CAMERAS.has(presetId), `${director.id}: invalid CameraPresetId "${presetId}"`);
      }

      // Reverb valid
      assert.ok(
        VALID_REVERBS.has(director.studioRecipe.reverbPreset),
        `${director.id}: invalid ReverbPreset "${director.studioRecipe.reverbPreset}"`,
      );

      // Cadence valid
      assert.ok(
        [1, 2, 3, 4].includes(director.studioRecipe.cadence),
        `${director.id}: invalid cadence ${director.studioRecipe.cadence}`,
      );

      // Transitions valid
      assert.ok(director.studioRecipe.transitions.length >= 2, `${director.id}: expected >= 2 transitions`);
      for (const transition of director.studioRecipe.transitions) {
        assert.ok(VALID_TRANSITIONS.has(transition), `${director.id}: invalid transition "${transition}"`);
      }

      // Color grade within outputControls.ts bounds and <= 2 decimal places
      const parsedGrade = colorGradeSchema.parse(director.studioRecipe.colorGrade);
      for (const [field, value] of Object.entries(parsedGrade)) {
        assert.ok(
          decimalPlaces(value) <= 2,
          `${director.id}: colorGrade.${field}=${value} exceeds 2-decimal precision`,
        );
      }
    }
  });

  test('listDirectorStyles filters accurately by medium, tag, and free-text query', () => {
    const all = listDirectorStyles();
    assert.equal(all.length, 20);

    const animeOnly = listDirectorStyles({ medium: 'anime' });
    assert.equal(animeOnly.length, 6);
    assert.ok(animeOnly.every((d) => d.medium === 'anime'));

    const bothOnly = listDirectorStyles({ medium: 'both' });
    assert.equal(bothOnly.length, 1);
    assert.equal(bothOnly[0].id, 'hideaki-anno');

    const liveAction = listDirectorStyles({ medium: 'live-action' });
    assert.equal(liveAction.length, 13);
    assert.ok(liveAction.every((d) => d.medium === 'live-action'));

    const symmetry = listDirectorStyles({ tag: 'symmetry' });
    assert.deepEqual(
      symmetry.map((d) => d.id).sort(),
      ['stanley-kubrick', 'wes-anderson'],
    );

    const sakuga = listDirectorStyles({ tag: 'SAKUGA' });
    assert.deepEqual(
      sakuga.map((d) => d.id).sort(),
      ['haruo-sotozaki-ufotable', 'hiroyuki-imaishi-trigger'],
    );

    const volumetricAnime = listDirectorStyles({ medium: 'anime', query: 'twilight bloom' });
    assert.deepEqual(
      volumetricAnime.map((d) => d.id),
      ['makoto-shinkai'],
    );

    const kurosawaQuery = listDirectorStyles({ query: 'samurai telephoto rain' });
    assert.deepEqual(
      kurosawaQuery.map((d) => d.id),
      ['akira-kurosawa'],
    );
  });

  test('getDirectorStyle resolves exact slug, full name, studio alias, and fuzzy partial matches', () => {
    assert.equal(getDirectorStyle('akira-kurosawa')?.id, 'akira-kurosawa');
    assert.equal(getDirectorStyle('Kurosawa')?.id, 'akira-kurosawa');
    assert.equal(getDirectorStyle('ufotable')?.id, 'haruo-sotozaki-ufotable');
    assert.equal(getDirectorStyle('Studio Trigger')?.id, 'hiroyuki-imaishi-trigger');
    assert.equal(getDirectorStyle('Ghibli')?.id, 'hayao-miyazaki');
    assert.equal(getDirectorStyle('del toro')?.id, 'guillermo-del-toro');
    assert.equal(getDirectorStyle('Wong Kar-wai')?.id, 'wong-kar-wai');
    assert.equal(getDirectorStyle('bong')?.id, 'bong-joon-ho');
    assert.equal(getDirectorStyle('SHINKAI')?.id, 'makoto-shinkai');
    assert.equal(getDirectorStyle('nonexistent-filmmaker-xyz'), null);
    assert.equal(getDirectorStyle('   '), null);
  });

  test('blendDirectorStyles synthesizes 2 and 3 directors with uniform 2-decimal precision', () => {
    const trio = blendDirectorStyles({
      directors: ['akira-kurosawa', 'ufotable', 'makoto-shinkai'],
      sceneType: 'action',
    });

    assert.equal(trio.directors.length, 3);
    assert.equal(trio.sceneType, 'action');
    assert.deepEqual(
      trio.directors.map((d) => d.id),
      ['akira-kurosawa', 'haruo-sotozaki-ufotable', 'makoto-shinkai'],
    );
    assert.ok(trio.studioRecipe.cameraPresets.length >= 4);
    for (const preset of trio.studioRecipe.cameraPresets) {
      assert.ok(VALID_CAMERAS.has(preset), `blended preset "${preset}" must be valid`);
    }
    assert.ok(VALID_REVERBS.has(trio.studioRecipe.reverbPreset));
    assert.ok([1, 2, 3, 4].includes(trio.studioRecipe.cadence));

    const parsedGrade = colorGradeSchema.parse(trio.studioRecipe.colorGrade);
    for (const [field, value] of Object.entries(parsedGrade)) {
      assert.ok(decimalPlaces(value) <= 2, `blended ${field}=${value} must have <= 2 decimals`);
    }
    for (const member of trio.directors) {
      assert.ok(decimalPlaces(member.weight) <= 2);
    }

    assert.ok(trio.promptKeywords.length >= 8);
    assert.ok(trio.promptClause.length > 40);
    assert.ok(trio.directingBrief.sceneDirection.includes('Akira Kurosawa'));
    assert.ok(trio.directingBrief.sceneDirection.includes('Haruo Sotozaki / ufotable'));
    assert.ok(trio.directingBrief.sceneDirection.includes('Makoto Shinkai'));

    // Weighted 2-director blend: verify weighted numeric average and primary ordering
    const duo = blendDirectorStyles({
      directors: ['wes-anderson', 'stanley-kubrick'],
      weights: [1, 3],
      sceneType: 'dialogue',
    });
    assert.deepEqual(
      duo.directors.map((d) => ({ id: d.id, weight: d.weight })),
      [
        { id: 'stanley-kubrick', weight: 0.75 },
        { id: 'wes-anderson', weight: 0.25 },
      ],
    );
    const kubrick = getDirectorStyle('stanley-kubrick')!;
    const anderson = getDirectorStyle('wes-anderson')!;
    const expectedContrast =
      Math.round((kubrick.studioRecipe.colorGrade.contrast * 0.75 + anderson.studioRecipe.colorGrade.contrast * 0.25) * 100) /
      100;
    assert.equal(duo.studioRecipe.colorGrade.contrast, expectedContrast);
    assert.equal(duo.studioRecipe.reverbPreset, 'hall');
  });

  test('blendDirectorStyles rejects invalid director counts, duplicates, unknown names, and mismatched weights', () => {
    assert.throws(() => blendDirectorStyles({ directors: ['akira-kurosawa'] }));
    assert.throws(() =>
      blendDirectorStyles({
        directors: ['akira-kurosawa', 'hayao-miyazaki', 'makoto-shinkai', 'satoshi-kon'],
      }),
    );
    assert.throws(() =>
      blendDirectorStyles({ directors: ['akira-kurosawa', 'Kurosawa'] }),
      /Duplicate director/i,
    );
    assert.throws(() =>
      blendDirectorStyles({ directors: ['akira-kurosawa', 'unknown-director'] }),
      /Unknown director style/i,
    );
    assert.throws(() =>
      blendDirectorStyles({
        directors: ['akira-kurosawa', 'makoto-shinkai'],
        weights: [0.5, 0.3, 0.2],
      }),
      /weights length/i,
    );
  });
});

describe('directorStylesModule MCP registration', () => {
  test('registers all 3 read-only MCP tools and handles calls cleanly', async () => {
    assert.equal(directorStylesModule.name, 'director-styles');

    const registered = new Map<
      string,
      {
        config: { annotations?: { readOnlyHint?: boolean }; inputSchema?: Record<string, unknown> };
        handler: (args: Record<string, unknown>) => Promise<CallToolResult>;
      }
    >();

    const fakeServer = {
      registerTool(
        name: string,
        config: { annotations?: { readOnlyHint?: boolean }; inputSchema?: Record<string, unknown> },
        handler: (args: Record<string, unknown>) => Promise<CallToolResult>,
      ) {
        registered.set(name, { config, handler });
      },
    } as unknown as McpServer;

    directorStylesModule.register(fakeServer, {} as McpContext);

    assert.deepEqual(
      [...registered.keys()].sort(),
      ['blend_director_styles', 'get_director_style', 'list_director_styles'],
    );

    for (const [name, entry] of registered.entries()) {
      assert.equal(entry.config.annotations?.readOnlyHint, true, `${name} must be readOnlyHint: true`);
    }

    // 1. list_director_styles
    const listRes = await registered.get('list_director_styles')!.handler({ medium: 'anime' });
    assert.notEqual(listRes.isError, true);
    const listPayload = JSON.parse((listRes.content[0] as { text: string }).text) as {
      count: number;
      total: number;
      directors: Array<{ id: string }>;
    };
    assert.equal(listPayload.total, 20);
    assert.equal(listPayload.count, 6);

    // 2. get_director_style (hit + miss)
    const getRes = await registered
      .get('get_director_style')!
      .handler({ director: 'trigger', sceneType: 'action' });
    assert.notEqual(getRes.isError, true);
    const getPayload = JSON.parse((getRes.content[0] as { text: string }).text) as {
      id: string;
      focusedSceneType: string;
      focusedSceneTip: string;
      promptClause: string;
    };
    assert.equal(getPayload.id, 'hiroyuki-imaishi-trigger');
    assert.equal(getPayload.focusedSceneType, 'action');
    assert.ok(getPayload.focusedSceneTip.length > 20);
    assert.ok(getPayload.promptClause.length > 30);

    const missRes = await registered
      .get('get_director_style')!
      .handler({ director: 'totally-unknown-director' });
    assert.equal(missRes.isError, true);

    // 3. blend_director_styles (success + error)
    const blendRes = await registered.get('blend_director_styles')!.handler({
      directors: ['wong-kar-wai', 'makoto-shinkai'],
      sceneType: 'emotionalClimax',
      weights: [0.6, 0.4],
    });
    assert.notEqual(blendRes.isError, true);
    const blendPayload = JSON.parse((blendRes.content[0] as { text: string }).text) as {
      directors: Array<{ id: string; weight: number }>;
      studioRecipe: { colorGrade: Record<string, number> };
    };
    assert.equal(blendPayload.directors[0].id, 'wong-kar-wai');
    assert.equal(blendPayload.directors[0].weight, 0.6);
    assert.equal(blendPayload.directors[1].id, 'makoto-shinkai');
    assert.equal(blendPayload.directors[1].weight, 0.4);

    const badBlendRes = await registered.get('blend_director_styles')!.handler({
      directors: ['wong-kar-wai', 'wkw'],
    });
    assert.equal(badBlendRes.isError, true);
  });
});
