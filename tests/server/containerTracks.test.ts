import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { containerTracksModule } from '../../mcp/tools/containerTracks';
import { AnimeFluxDB } from '../../server/db';
import {
  buildFfmetadataChapters,
  buildSrtDocument,
  chaptersFromSequenceMarkers,
  exportSequenceSrt,
  inspectContainerTracks,
  muxContainerTracks,
  normalizeChapters,
} from '../../server/containerTracks';
import { renderSequenceWork } from '../../server/episodeRender';
import { saveCut } from '../../server/sequence';
import { blankSequence, type Sequence } from '../../src/core/sequence';

const tempDirs: string[] = [];
const tempFiles: string[] = [];
const openDbs: AnimeFluxDB[] = [];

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

describe('Native container SRT soft-subtitles & FFMETADATA1 chapter markers', () => {
  it('builds valid SRT cues and escaped FFMETADATA1 chapters with 1 ms timebase', () => {
    const srt = buildSrtDocument([
      { startSec: 1.25, endSec: 3.5, text: 'Your stance is too low.' },
      { startSec: 4.0, endSec: 5.75, text: 'And you wait too long!' },
    ]);
    assert.ok(srt.includes('00:00:01,250 --> 00:00:03,500'));
    assert.ok(srt.includes('2\n00:00:04,000 --> 00:00:05,750'));

    const chapters = normalizeChapters(
      [
        { title: 'Act 1 = Arrival; #Gate', startSec: 0 },
        { title: 'Act 2 — Duel', startSec: 12.5 },
      ],
      30,
      24
    );
    assert.equal(chapters.length, 2);
    assert.equal(chapters[0].endSec, 12.5);
    assert.equal(chapters[1].startFrame, 300);
    assert.equal(chapters[1].endSec, 30);

    const ffmeta = buildFfmetadataChapters(chapters, 'The Gate of Two Rains');
    assert.ok(ffmeta.startsWith(';FFMETADATA1\n'));
    assert.ok(ffmeta.includes('title=Act 1 \\= Arrival\\; \\#Gate'));
    assert.ok(ffmeta.includes('START=12500\nEND=30000'));
  });

  it('extracts sequence chapters from markers while skipping review notes', () => {
    const seq: Sequence = {
      ...blankSequence(),
      fps: 24,
      clips: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          path: 'exports/dummy.mp4',
          duration: 20,
          start: 0,
          end: 20,
          effect: 'none',
          twos: false,
          mute: false,
        },
      ],
      markers: [
        { id: '22222222-2222-4222-8222-222222222222', label: 'Opening', seconds: 0 },
        {
          id: '33333333-3333-4333-8333-333333333333',
          label: 'Fix rain mix',
          seconds: 5,
          note: { area: 'sfx', text: 'Too loud', status: 'open' },
        },
        { id: '44444444-4444-4444-8444-444444444444', label: 'Climax', seconds: 10 },
      ],
    };
    const chapters = chaptersFromSequenceMarkers(seq);
    assert.equal(chapters.length, 2);
    assert.deepEqual(chapters.map((c) => c.title), ['Opening', 'Climax']);
  });

  it('losslessly muxes mov_text soft subtitles + chapters + sidecar .srt and verifies with ffprobe, plus native episodeRender export', async () => {
    const fixtureDir = path.resolve('exports', `test-container-tracks-${Date.now()}`);
    fs.mkdirSync(fixtureDir, { recursive: true });
    tempDirs.push(fixtureDir);

    const sampleMp4 = path.join(fixtureDir, 'sample.mp4');
    const relSample = path.relative(process.cwd(), sampleMp4).replace(/\\/g, '/');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=24:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      sampleMp4,
    ]);

    const srtText = buildSrtDocument([
      { startSec: 0.5, endSec: 1.8, text: 'First test subtitle.' },
      { startSec: 2.2, endSec: 3.6, text: 'Second test subtitle.' },
    ]);

    const muxedPath = path.join(fixtureDir, 'muxed.mp4');
    const relMuxed = path.relative(process.cwd(), muxedPath).replace(/\\/g, '/');
    const muxRes = await muxContainerTracks(null, {
      videoPath: relSample,
      outputPath: relMuxed,
      subtitleSrtText: srtText,
      subtitleLanguage: 'eng',
      subtitleTitle: 'English',
      containerTitle: 'Container QA Test',
      chapters: [
        { title: 'Chapter 1 — Intro', startSec: 0 },
        { title: 'Chapter 2 — Finale', startSec: 2.0 },
      ],
      emitSidecarSrt: true,
    });

    assert.equal(muxRes.ok, true);
    assert.equal(muxRes.chaptersEmbedded, 2);
    assert.equal(muxRes.subtitleStreamsEmbedded, 1);
    assert.equal(muxRes.subtitleStreams[0].codec, 'mov_text');
    assert.equal(muxRes.subtitleStreams[0].language, 'eng');
    assert.equal(muxRes.chapters[0].title, 'Chapter 1 — Intro');
    assert.equal(muxRes.chapters[1].title, 'Chapter 2 — Finale');
    assert.ok(muxRes.sidecarSrtPath && fs.existsSync(path.resolve(muxRes.sidecarSrtPath)));

    // Also test native episodeRender with subtitleMode: 'soft', embedChapters: true, emitSidecarSrt: true!
    const seq: Sequence = {
      ...blankSequence(),
      name: 'Native SoftSub Chapters',
      fps: 24,
      resolution: 480,
      encoder: 'cpu',
      subtitleMode: 'soft',
      subtitleLanguage: 'eng',
      embedChapters: true,
      emitSidecarSrt: true,
      clips: [
        {
          id: '55555555-5555-4555-8555-555555555555',
          path: relSample,
          duration: 4,
          start: 0,
          end: 4,
          effect: 'none',
          twos: false,
          mute: false,
        },
      ],
      markers: [
        { id: '66666666-6666-4666-8666-666666666666', label: 'Act I', seconds: 0 },
        { id: '77777777-7777-4777-8777-777777777777', label: 'Act II', seconds: 2 },
      ],
      layers: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          kind: 'subtitle',
          text: 'Soft subtitle inside native render.',
          start: 0.5,
          end: 3.5,
        },
      ],
    };

    const rendered = await renderSequenceWork(seq, false);
    const renderedRel = decodeURIComponent(rendered.url.replace(/^\//, ''));
    tempFiles.push(path.resolve(renderedRel));
    if (rendered.sidecarSrtUrl) {
      tempFiles.push(path.resolve(decodeURIComponent(rendered.sidecarSrtUrl.replace(/^\//, ''))));
    }

    assert.equal(rendered.softSubsEmbedded, true);
    assert.equal(rendered.chaptersCount, 2);
    assert.ok(rendered.sidecarSrtUrl);

    const probed = await inspectContainerTracks({ path: renderedRel });
    assert.equal(probed.subtitleStreams.length, 1);
    assert.equal(probed.subtitleStreams[0].codec, 'mov_text');
    assert.equal(probed.chapters.length, 2);
    assert.deepEqual(probed.chapters.map((c) => c.title), ['Act I', 'Act II']);

    // Test exportSequenceSrt + MCP module registration
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-ct-db-'));
    tempDirs.push(dbDir);
    const db = new AnimeFluxDB(path.join(dbDir, 'test.sqlite'));
    openDbs.push(db);
    saveCut(db.raw, 0, seq);

    const exportedSrt = await exportSequenceSrt(db.raw, { source: 'layers' });
    assert.equal(exportedSrt.cueCount, 1);
    assert.ok(exportedSrt.srt.includes('Soft subtitle inside native render.'));

    const mcp = new McpServer({ name: 'test', version: '0.1.0' });
    assert.doesNotThrow(() => registerModules(mcp, { db }, [containerTracksModule]));
  });
});
