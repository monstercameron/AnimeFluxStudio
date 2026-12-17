import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { styleBibleModule } from '../../mcp/tools/styleBible';
import { AnimeFluxDB } from '../../server/db';
import { insertSeries, runInSeries } from '../../server/series';
import {
  MUSE_IMAGE_2_EDIT_ENDPOINT,
  MUSE_IMAGE_2_T2I_ENDPOINT,
  buildStyleBiblePrompt,
  generateLocationPlateMuse2,
  generateMasterStyleKeyframe,
  getStyleBible,
  initStyleBibleTables,
  setStyleBible,
} from '../../server/styleBible';

const tempDirs: string[] = [];
const openDbs: AnimeFluxDB[] = [];
const originalExtraMediaRoots = process.env.ANIMEFLUX_EXTRA_MEDIA_ROOTS;

const FAKE_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function makeTestWorkspace(): {
  db: AnimeFluxDB;
  dir: string;
  mediaDir: string;
  outsideDir: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-style-bible-test-'));
  tempDirs.push(dir);
  const mediaDir = path.join(dir, 'exports');
  const outsideDir = path.join(dir, 'outside');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  process.env.ANIMEFLUX_EXTRA_MEDIA_ROOTS = mediaDir;

  const dbPath = path.join(dir, 'test.sqlite');
  const db = new AnimeFluxDB(dbPath);
  openDbs.push(db);
  return { db, dir, mediaDir, outsideDir };
}

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.close();
    } catch {
      // Already closed
    }
  }
  if (originalExtraMediaRoots === undefined) {
    delete process.env.ANIMEFLUX_EXTRA_MEDIA_ROOTS;
  } else {
    process.env.ANIMEFLUX_EXTRA_MEDIA_ROOTS = originalExtraMediaRoots;
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Episode Master Style Bible & Muse Image 2 Location Plates', () => {
  it('initializes episode_style_bibles idempotently and returns clean defaults when unset', () => {
    const { db } = makeTestWorkspace();
    initStyleBibleTables(db.raw);
    initStyleBibleTables(db.raw);

    const table = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'episode_style_bibles'")
      .get() as { name: string } | undefined;
    assert.equal(table?.name, 'episode_style_bibles');

    runInSeries('main', () => {
      const fresh = getStyleBible(db.raw);
      assert.equal(fresh.seriesId, 'main');
      assert.equal(fresh.scopeKey, 'series');
      assert.equal(fresh.episodeId, null);
      assert.equal(fresh.masterKeyframePath, null);
      assert.deepEqual(fresh.locationPlates, []);
      assert.equal(fresh.lookPresetId, null);
      assert.match(fresh.artDirectionPrompt, /flat two-tone cel shading/i);
    });
  });

  it('persists series style bible, falls back from unset episode to series default, and honors episode overrides', () => {
    const { db, mediaDir } = makeTestWorkspace();
    initStyleBibleTables(db.raw);

    const seriesMaster = path.join(mediaDir, 'series-master.png');
    const ep1Master = path.join(mediaDir, 'ep1-master.png');
    fs.writeFileSync(seriesMaster, FAKE_PNG_BYTES);
    fs.writeFileSync(ep1Master, FAKE_PNG_BYTES);

    runInSeries('main', () => {
      const savedSeries = setStyleBible(db.raw, {
        masterKeyframePath: seriesMaster,
        artDirectionPrompt: 'Gritty 1990s seinen concrete corridor palette with sodium tungsten accents.',
        lookPresetId: 'bleak_thriller_concrete',
      });
      assert.equal(savedSeries.scopeKey, 'series');
      assert.equal(savedSeries.episodeId, null);
      assert.equal(savedSeries.lookPresetId, 'bleak_thriller_concrete');
      assert.equal(savedSeries.masterKeyframePath, fs.realpathSync(seriesMaster));

      // Episode without its own row falls back to the series default
      const ep1Fallback = getStyleBible(db.raw, 'ep-01');
      assert.equal(ep1Fallback.scopeKey, 'series');
      assert.equal(ep1Fallback.episodeId, null);
      assert.equal(ep1Fallback.masterKeyframePath, savedSeries.masterKeyframePath);
      assert.equal(ep1Fallback.artDirectionPrompt, savedSeries.artDirectionPrompt);
      assert.equal(ep1Fallback.lookPresetId, 'bleak_thriller_concrete');

      // Episode-specific override supersedes series default for ep-01 only
      const savedEp1 = setStyleBible(db.raw, {
        episodeId: 'ep-01',
        masterKeyframePath: ep1Master,
        artDirectionPrompt: 'Stormy indigo rain-slicked rooftop duel with crimson highlights.',
        lookPresetId: 'night_rain_ufotable',
      });
      assert.equal(savedEp1.scopeKey, 'episode:ep-01');
      assert.equal(savedEp1.episodeId, 'ep-01');
      assert.equal(savedEp1.masterKeyframePath, fs.realpathSync(ep1Master));
      assert.equal(savedEp1.lookPresetId, 'night_rain_ufotable');

      const loadedEp1 = getStyleBible(db.raw, 'ep-01');
      assert.equal(loadedEp1.scopeKey, 'episode:ep-01');
      assert.equal(loadedEp1.episodeId, 'ep-01');
      assert.equal(loadedEp1.masterKeyframePath, fs.realpathSync(ep1Master));

      // Episode 2 still falls back to the series default
      const loadedEp2 = getStyleBible(db.raw, 'ep-02');
      assert.equal(loadedEp2.scopeKey, 'series');
      assert.equal(loadedEp2.masterKeyframePath, fs.realpathSync(seriesMaster));
    });

    // Separate series remains cleanly isolated
    const otherSeriesId = insertSeries(db.raw, 'Second Anime Series');
    runInSeries(otherSeriesId, () => {
      const otherFresh = getStyleBible(db.raw);
      assert.equal(otherFresh.seriesId, otherSeriesId);
      assert.equal(otherFresh.masterKeyframePath, null);
    });
  });

  it('buildStyleBiblePrompt enforces locked 2D cel anime art direction and location style-lock directives', () => {
    const masterPrompt = buildStyleBiblePrompt({
      artDirectionPrompt: 'Sector 4 back-alley boxing gym at midnight under flickering sodium vapor lamps.',
      scenePrompt: 'Wide establishing frame looking down the rain-slicked alley.',
    });

    assert.match(masterPrompt, /flat two-tone cel shading/i);
    assert.match(masterPrompt, /crisp black ink lines/i);
    assert.match(masterPrompt, /hand-painted gouache backgrounds/i);
    assert.match(masterPrompt, /ZERO 3D CG shading/);
    assert.match(masterPrompt, /Sector 4 back-alley boxing gym/);
    assert.match(masterPrompt, /Wide establishing frame/);

    const platePrompt = buildStyleBiblePrompt({
      artDirectionPrompt:
        'Flat two-tone cel shading, crisp black ink lines, hand-painted gouache backgrounds, ZERO 3D CG shading.',
      locationName: 'Sector 4 Old Boxing Gym',
      angleLabel: 'Interior Ring — Low Wide',
      scenePrompt: 'Hanging heavy bags, taped canvas ring ropes, overhead cage lights.',
      matchMasterStyle: true,
    });

    assert.match(platePrompt, /LOCATION SET PLATE: Sector 4 Old Boxing Gym — Interior Ring — Low Wide/);
    assert.match(platePrompt, /STYLE LOCK: Match the exact 2D anime ink line weight/);
    // Should not append duplicate mandatory clause when all 4 clauses are already present
    assert.ok(!platePrompt.includes('MANDATORY 2D CEL STYLE LOCK:'));
  });

  it('rejects paths outside assets/ or exports/ in setStyleBible and generateLocationPlateMuse2', async () => {
    const { db, outsideDir } = makeTestWorkspace();
    initStyleBibleTables(db.raw);

    const outsideImg = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(outsideImg, FAKE_PNG_BYTES);

    runInSeries('main', () => {
      assert.throws(
        () =>
          setStyleBible(db.raw, {
            masterKeyframePath: outsideImg,
            artDirectionPrompt: 'Test art direction',
          }),
        /assets or exports folder/
      );

      assert.throws(
        () =>
          setStyleBible(db.raw, {
            artDirectionPrompt: 'Test art direction',
            locationPlates: [
              {
                id: 'plate-bad',
                name: 'Outside Set',
                angleLabel: 'Wide',
                path: outsideImg,
                prompt: 'test',
                costUsd: 0.01,
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        /assets or exports folder/
      );
    });

    await runInSeries('main', async () => {
      await assert.rejects(
        generateLocationPlateMuse2(db.raw, {
          name: 'Sector 4 Old Boxing Gym',
          angleLabel: 'Interior Ring — Low Wide',
          masterKeyframePath: outsideImg,
        }),
        /assets or exports folder/
      );

      await assert.rejects(
        generateLocationPlateMuse2(db.raw, {
          name: 'Sector 4 Old Boxing Gym',
          angleLabel: 'Interior Ring — Low Wide',
          extraReferencePaths: [outsideImg],
        }),
        /assets or exports folder/
      );
    });
  });

  it('generates and pins a master style keyframe and style-locked location plates completely offline via injected deps', async () => {
    const { db, mediaDir } = makeTestWorkspace();
    initStyleBibleTables(db.raw);

    const extraRef = path.join(mediaDir, 'gym-layout-ref.png');
    fs.writeFileSync(extraRef, FAKE_PNG_BYTES);

    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    let uploadCounter = 0;

    const fakeFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      let parsedBody: unknown;
      if (typeof init?.body === 'string') {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      }
      calls.push({ url, method, body: parsedBody });

      if (url.startsWith('https://rest.alpha.fal.ai/storage/upload/initiate')) {
        uploadCounter += 1;
        return new Response(
          JSON.stringify({
            upload_url: `https://v3.fal.media/upload/slot-${uploadCounter}`,
            file_url: `https://v3.fal.media/files/ref-${uploadCounter}.png`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('https://v3.fal.media/upload/')) {
        return new Response(null, { status: 200 });
      }

      if (url === `https://fal.run/${MUSE_IMAGE_2_T2I_ENDPOINT}`) {
        return new Response(
          JSON.stringify({ images: [{ url: 'https://v3.fal.media/outputs/master.png' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === `https://fal.run/${MUSE_IMAGE_2_EDIT_ENDPOINT}`) {
        return new Response(
          JSON.stringify({ images: [{ url: 'https://v3.fal.media/outputs/plate.png' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const fakeDownload = async () =>
      new Response(FAKE_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });

    const deps = {
      fetchImpl: fakeFetch,
      downloadImpl: fakeDownload,
      falKey: 'test-fal-key-12345678',
      exportsDir: mediaDir,
    };

    await runInSeries('main', async () => {
      // 1) Without a pinned master yet, location plate uses meta/muse-image-2 text-to-image
      const unpinnedPlate = await generateLocationPlateMuse2(
        db.raw,
        {
          episodeId: 'ep-unpinned',
          name: 'Subway Platform 9',
          angleLabel: 'Platform Bench — Medium Wide',
        },
        deps
      );
      assert.equal(unpinnedPlate.endpoint, MUSE_IMAGE_2_T2I_ENDPOINT);
      assert.equal(unpinnedPlate.usedMasterStyleLock, false);
      assert.equal(unpinnedPlate.costUsd, 0.01);
      assert.ok(fs.existsSync(unpinnedPlate.plate.path));
      assert.equal(unpinnedPlate.styleBible.locationPlates.length, 1);

      // 2) Generate and auto-pin Episode Master Style Keyframe for ep-01
      const masterRes = await generateMasterStyleKeyframe(
        db.raw,
        {
          episodeId: 'ep-01',
          artDirectionPrompt: 'Bleak wet concrete seinen palette with harsh amber streetlights.',
          lookPresetId: 'bleak_thriller_concrete',
          aspectRatio: '16:9',
          slug: 'ep01-sector4',
        },
        deps
      );

      assert.equal(masterRes.endpoint, MUSE_IMAGE_2_T2I_ENDPOINT);
      assert.equal(masterRes.imageSize, 'landscape_16_9');
      assert.equal(masterRes.costUsd, 0.01);
      assert.equal(masterRes.styleBible.scopeKey, 'episode:ep-01');
      assert.equal(masterRes.styleBible.lookPresetId, 'bleak_thriller_concrete');
      assert.ok(masterRes.path.includes('style-bible'));
      assert.match(path.basename(masterRes.path), /^ep01-sector4-master-[0-9a-f-]+\.png$/);
      assert.ok(fs.existsSync(masterRes.path));
      assert.equal(masterRes.precision.timeUnit, 'seconds');
      assert.equal(masterRes.precision.timeDecimals, 4);

      const masterCall = calls.find(
        (c) =>
          c.url === `https://fal.run/${MUSE_IMAGE_2_T2I_ENDPOINT}` &&
          typeof (c.body as { prompt?: string })?.prompt === 'string' &&
          (c.body as { prompt: string }).prompt.includes('harsh amber streetlights')
      );
      assert.ok(masterCall, 'expected call to meta/muse-image-2');
      assert.equal((masterCall.body as { image_size: string }).image_size, 'landscape_16_9');

      // 3) Generate location plate while master keyframe is pinned -> uploads master + extra ref to fal CDN v3 & calls meta/muse-image-2/edit
      const plateRes = await generateLocationPlateMuse2(
        db.raw,
        {
          episodeId: 'ep-01',
          name: 'Sector 4 Old Boxing Gym',
          angleLabel: 'Interior Ring — Low Wide',
          sceneDetails: 'Taped canvas ring under single tungsten cage lamp.',
          extraReferencePaths: [extraRef],
        },
        deps
      );

      assert.equal(plateRes.endpoint, MUSE_IMAGE_2_EDIT_ENDPOINT);
      assert.equal(plateRes.usedMasterStyleLock, true);
      assert.equal(plateRes.referenceCount, 2);
      assert.equal(plateRes.costUsd, 0.01);
      assert.equal(plateRes.plate.name, 'Sector 4 Old Boxing Gym');
      assert.equal(plateRes.plate.angleLabel, 'Interior Ring — Low Wide');
      assert.ok(plateRes.plate.path.includes(path.join('style-bible', 'locations')) || plateRes.plate.path.includes('style-bible/locations'));
      assert.ok(fs.existsSync(plateRes.plate.path));
      assert.equal(plateRes.styleBible.locationPlates.length, 1);
      assert.equal(plateRes.styleBible.masterKeyframePath, masterRes.styleBible.masterKeyframePath);

      const editCall = calls.find((c) => c.url === `https://fal.run/${MUSE_IMAGE_2_EDIT_ENDPOINT}`);
      assert.ok(editCall, 'expected call to meta/muse-image-2/edit');
      assert.deepEqual((editCall.body as { image_urls: string[] }).image_urls, [
        'https://v3.fal.media/files/ref-1.png',
        'https://v3.fal.media/files/ref-2.png',
      ]);

      // Confirm persisted in SQLite on fresh read
      const reloaded = getStyleBible(db.raw, 'ep-01');
      assert.equal(reloaded.masterKeyframePath, masterRes.styleBible.masterKeyframePath);
      assert.equal(reloaded.locationPlates.length, 1);
      assert.equal(reloaded.locationPlates[0].id, plateRes.plate.id);
    });
  });

  it('registers all 4 styleBibleModule MCP tools cleanly and returns structured JSON + errorResult on invalid paths', async () => {
    const { db, mediaDir, outsideDir } = makeTestWorkspace();
    initStyleBibleTables(db.raw);

    const validMaster = path.join(mediaDir, 'mcp-master.png');
    const outsideMaster = path.join(outsideDir, 'mcp-bad.png');
    fs.writeFileSync(validMaster, FAKE_PNG_BYTES);
    fs.writeFileSync(outsideMaster, FAKE_PNG_BYTES);

    const server = new McpServer({ name: 'style-bible-test-mcp', version: '0.1.0' });
    const registeredTools = new Map<
      string,
      {
        config: { title?: string; annotations?: Record<string, unknown> };
        handler: (
          args: Record<string, unknown>
        ) => Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }>;
      }
    >();

    const origRegister = server.registerTool.bind(server);
    (server as unknown as { registerTool: typeof server.registerTool }).registerTool = ((
      name: string,
      config: { title?: string; annotations?: Record<string, unknown> },
      handler: (
        args: Record<string, unknown>
      ) => Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }>
    ) => {
      registeredTools.set(name, { config, handler });
      return (origRegister as (...a: unknown[]) => unknown)(name, config, handler);
    }) as typeof server.registerTool;

    registerModules(server, { db }, [styleBibleModule]);

    assert.deepEqual([...registeredTools.keys()], [
      'get_episode_style_bible',
      'set_episode_style_bible',
      'generate_master_style_keyframe',
      'generate_location_plate_muse2',
    ]);

    const getTool = registeredTools.get('get_episode_style_bible')!;
    const setTool = registeredTools.get('set_episode_style_bible')!;
    assert.equal(getTool.config.annotations?.readOnlyHint, true);

    await runInSeries('main', async () => {
      const setRes = await setTool.handler({
        episodeId: 'ep-07',
        masterKeyframePath: validMaster,
        artDirectionPrompt: 'Cold silver-slate shrine duel at twilight.',
        lookPresetId: 'kurosawa_steel_climax',
      });
      assert.notEqual(setRes.isError, true);
      const setBody = JSON.parse(setRes.content[0].text);
      assert.equal(setBody.styleBible.scopeKey, 'episode:ep-07');
      assert.equal(setBody.styleBible.lookPresetId, 'kurosawa_steel_climax');
      assert.equal(setBody.precision.timeUnit, 'seconds');

      const getRes = await getTool.handler({ episodeId: 'ep-07' });
      assert.notEqual(getRes.isError, true);
      const getBody = JSON.parse(getRes.content[0].text);
      assert.equal(getBody.styleBible.episodeId, 'ep-07');
      assert.equal(getBody.styleBible.masterKeyframePath, fs.realpathSync(validMaster));
      assert.equal(getBody.precision.timeDecimals, 4);

      const errRes = await setTool.handler({
        episodeId: 'ep-07',
        masterKeyframePath: outsideMaster,
      });
      assert.equal(errRes.isError, true);
      const errBody = JSON.parse(errRes.content[0].text);
      assert.match(errBody.error, /assets or exports folder/);
    });
  });
});
