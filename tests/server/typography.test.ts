import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { typographyModule } from '../../mcp/tools/typography';
import { AnimeFluxDB } from '../../server/db';
import {
  CURATED_ANIME_FONTS,
  fontSlug,
  parseGoogleFontCssFaces,
  searchGoogleFonts,
} from '../../server/fonts';
import { textTrack } from '../../server/sequenceLayers';
import { createTitleCard } from '../../server/titleCards';
import { loadCut, saveCut } from '../../server/sequence';
import { blankSequence } from '../../src/core/sequence';

const tempDirs: string[] = [];
const openDbs: AnimeFluxDB[] = [];
const tempFiles: string[] = [];

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.raw.close();
    } catch {
      // ignore
    }
  }
  while (tempFiles.length) {
    try {
      fs.rmSync(tempFiles.pop()!, { force: true });
    } catch {
      // ignore
    }
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Google Fonts database, ASS typography & Broadcast Title Cards', () => {
  it('parses Google Fonts CSS2 TTF URLs and searches curated anime fonts cleanly', async () => {
    const sampleCss = `
      @font-face {
        font-family: 'Cinzel';
        font-style: normal;
        font-weight: 400;
        src: url(https://fonts.gstatic.com/s/cinzel/v26/reg.ttf) format('truetype');
      }
      @font-face {
        font-family: 'Cinzel';
        font-style: normal;
        font-weight: 700;
        src: url(https://fonts.gstatic.com/s/cinzel/v26/bold.ttf) format('truetype');
      }
    `;
    const faces = parseGoogleFontCssFaces(sampleCss);
    assert.equal(faces.length, 2);
    assert.equal(faces[0].weight, 400);
    assert.equal(faces[1].weight, 700);
    assert.equal(fontSlug('Shippori Mincho'), 'shippori-mincho');

    assert.ok(CURATED_ANIME_FONTS.length >= 20);
    const jp = await searchGoogleFonts({ curatedOnly: true, subset: 'japanese', animeTag: 'japanese_mincho' });
    assert.ok(jp.fonts.length >= 3);
    assert.ok(jp.fonts.some((f) => f.family === 'Shippori Mincho'));
  });

  it('emits rich ASS typography tags (fontFamily, tracking, outline, shadow, backing box, and motion presets)', () => {
    const ass = textTrack(
      [
        {
          layer: {
            id: '11111111-1111-4111-8111-111111111111',
            kind: 'title',
            text: 'AFTER THE BELL',
            start: 1,
            end: 4,
            fontFamily: 'Chakra Petch',
            color: '#f5f2eb',
            letterSpacing: 6,
            outlineColor: '#000000',
            outlineWidth: 3,
            shadowDepth: 4,
            animation: 'blur_in',
            fadeIn: 0.4,
            fadeOut: 0.4,
          },
          relStart: 24,
          relEnd: 96,
          fullDuration: 3,
          clipBeforeSec: 0,
        },
        {
          layer: {
            id: '22222222-2222-4222-8222-222222222222',
            kind: 'subtitle',
            text: 'SECTOR 4 // 02:41 AM',
            start: 1,
            end: 4,
            fontFamily: 'Share Tech Mono',
            boxColor: '#0a0c10',
            boxOpacity: 0.75,
            animation: 'tracking_expand',
          },
          relStart: 24,
          relEnd: 96,
          fullDuration: 3,
          clipBeforeSec: 0,
        },
      ],
      1920,
      1080,
      24
    );

    assert.ok(ass.includes('\\fnChakra Petch'));
    assert.ok(ass.includes('\\fsp6.0'));
    assert.ok(ass.includes('\\bord3.00'));
    assert.ok(ass.includes('\\shad4.00'));
    assert.ok(ass.includes('\\blur14\\t('));
    assert.ok(ass.includes(',Boxed,,0,0,0,,'));
    assert.ok(ass.includes('\\fnShare Tech Mono'));
    assert.ok(ass.includes('\\t(0,350,\\fsp4.0)'));
  });

  it('renders a broadcast RGBA PNG title card, attaches it cleanly to a sequence, and registers MCP tools', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-typo-test-'));
    tempDirs.push(dir);
    const db = new AnimeFluxDB(path.join(dir, 'test.sqlite'));
    openDbs.push(db);

    const seq = { ...blankSequence(), fps: 24 as const };
    saveCut(db.raw, 0, seq);

    const card = await createTitleCard(db.raw, {
      template: 'thriller_chyron',
      kicker: 'EMERGENCY LEVEL 4',
      title: 'SECTOR 4 — OLD BOXING GYM',
      subtitle: '02:41:14 AM // POWER GRID UNSTABLE',
      autoInstallFont: false,
      width: 1280,
      height: 720,
      fileName: 'test-chyron',
      placeInSequence: {
        revision: 1,
        startSec: 1.5,
        endSec: 5.0,
        fadeIn: 0.35,
        fadeOut: 0.45,
      },
    });
    tempFiles.push(path.resolve(card.path));

    assert.ok(fs.existsSync(path.resolve(card.path)));
    assert.ok(card.bytes > 1000);
    assert.ok(card.previewBase64.length > 500);
    assert.equal(card.placement?.startFrame, 36);
    assert.equal(card.placement?.endFrame, 120);
    assert.equal(card.precision.frameDurationMs, 41.6667);

    const saved = loadCut(db.raw);
    assert.equal(saved.revision, 2);
    assert.equal(saved.sequence.layers.length, 1);
    assert.equal(saved.sequence.layers[0].kind, 'image');

    const mcp = new McpServer({ name: 'test', version: '0.1.0' });
    assert.doesNotThrow(() => registerModules(mcp, { db }, [typographyModule]));
  });
});
