import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerModules } from '../../mcp/registry';
import { transcriptModule } from '../../mcp/tools/transcript';
import { AnimeFluxDB } from '../../server/db';
import {
  applySafeDialogueTrims,
  auditSequenceDialogueCuts,
  checkEdgeAgainstTranscript,
  computeSafeCutPoints,
  findDialogueInSequence,
  groupWordsIntoSegments,
  type MediaTranscript,
  type TranscriptWord,
} from '../../src/core/transcript';
import { blankSequence, type Sequence } from '../../src/core/sequence';
import {
  auditSequenceWithCachedTranscripts,
  getCachedMediaTranscript,
  saveMediaTranscript,
} from '../../server/transcript';
import { buildPrecisionMeta, STT_PCM_SAMPLE_RATE_HZ } from '../../server/audioPrecision';

const tempDirs: string[] = [];
const openDbs: AnimeFluxDB[] = [];

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.raw.close();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTranscript(mediaPath: string, words: TranscriptWord[], durationSeconds = 12): MediaTranscript {
  const segments = groupWordsIntoSegments(words);
  return {
    path: mediaPath,
    fileSize: 102400,
    fileMtimeMs: 1734400000000,
    durationSeconds,
    provider: 'fal-scribe-v2',
    language: 'eng',
    fullText: segments.map((s) => s.text).join(' '),
    words,
    segments,
    createdAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('STT timed transcript & dialogue cut guard', () => {
  const sampleWords: TranscriptWord[] = [
    { text: 'Your', start: 1.0, end: 1.25, speaker: 'speaker_0', kind: 'word' },
    { text: 'stance', start: 1.26, end: 1.7, speaker: 'speaker_0', kind: 'word' },
    { text: 'is', start: 1.72, end: 1.88, speaker: 'speaker_0', kind: 'word' },
    { text: 'too', start: 1.9, end: 2.12, speaker: 'speaker_0', kind: 'word' },
    { text: 'low.', start: 2.15, end: 2.65, speaker: 'speaker_0', kind: 'word' },
    { text: 'And', start: 5.0, end: 5.2, speaker: 'speaker_1', kind: 'word' },
    { text: 'you', start: 5.22, end: 5.45, speaker: 'speaker_1', kind: 'word' },
    { text: 'wait', start: 5.48, end: 5.9, speaker: 'speaker_1', kind: 'word' },
    { text: 'too', start: 5.92, end: 6.18, speaker: 'speaker_1', kind: 'word' },
    { text: 'long!', start: 6.2, end: 6.85, speaker: 'speaker_1', kind: 'word' },
  ];

  it('groups word timestamps into speaker- and punctuation-aware segments', () => {
    const segs = groupWordsIntoSegments(sampleWords);
    assert.equal(segs.length, 2);
    assert.equal(segs[0].text, 'Your stance is too low.');
    assert.equal(segs[0].start, 1.0);
    assert.equal(segs[0].end, 2.65);
    assert.equal(segs[1].text, 'And you wait too long!');
    assert.equal(segs[1].speaker, 'speaker_1');
  });

  it('flags head and tail mid-line cuts, computes safe bounds, and repairs via applySafeDialogueTrims', () => {
    const mediaPath = 'exports/test/duel.mp4';
    const transcript = makeTranscript(mediaPath, sampleWords, 10);
    const clipId = '11111111-1111-4111-8111-111111111111';

    const seq: Sequence = {
      ...blankSequence(),
      fps: 24,
      clips: [
        {
          id: clipId,
          path: mediaPath,
          duration: 10,
          start: 1.5, // slices right through "Your stance"
          end: 6.4, // slices right through "long!"
          effect: 'none',
          twos: false,
          mute: false,
        },
      ],
    };

    const audit = auditSequenceDialogueCuts(seq, { [mediaPath]: transcript }, 0.15);
    assert.equal(audit.dialogueSafetyPass, false);
    assert.equal(audit.summary.clippedItems, 1);
    const item = audit.items[0];
    assert.equal(item.status, 'clipped');
    assert.equal(item.headClipped, true);
    assert.equal(item.tailClipped, true);
    assert.ok(Math.abs(item.safeStart - 0.85) < 0.002);
    assert.ok(Math.abs(item.safeEnd - 7.0) < 0.002);
    assert.ok(item.clippedWords.includes('Your'));
    assert.ok(item.clippedWords.includes('long!'));
    assert.ok(audit.timelineSpans.every((s) => s.status === 'clipped'));

    const fixed = applySafeDialogueTrims(seq, audit);
    assert.deepEqual(fixed.changedClipIds, [clipId]);
    const reAudit = auditSequenceDialogueCuts(fixed.sequence, { [mediaPath]: transcript }, 0.15);
    assert.equal(reAudit.dialogueSafetyPass, true);
    assert.equal(reAudit.items[0].status, 'safe');
    assert.equal(reAudit.items[0].violations.length, 0);
  });

  it('warns in real time when dragging a trim edge into speech via checkEdgeAgainstTranscript', () => {
    const transcript = makeTranscript('exports/test/duel.mp4', sampleWords, 10);
    const clip = { start: 0.5, end: 8.0, duration: 10, mute: false };

    const safeCheck = checkEdgeAgainstTranscript(clip, 'end', 7.2, transcript, 0.15);
    assert.equal(safeCheck, null);

    const tightCheck = checkEdgeAgainstTranscript(clip, 'end', 6.92, transcript, 0.15);
    assert.equal(tightCheck?.severity, 'tight');

    const cutCheck = checkEdgeAgainstTranscript(clip, 'end', 6.5, transcript, 0.15);
    assert.equal(cutCheck?.severity, 'clipped');
    assert.ok(cutCheck?.word.includes('long!'));
    assert.ok(Math.abs((cutCheck?.recommendedEdge ?? 0) - 7.0) < 0.002);
  });

  it('persists transcripts in SQLite, invalidates on file stat mismatch, audits saved sequences, and registers MCP tools', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animeflux-stt-test-'));
    tempDirs.push(dir);
    const db = new AnimeFluxDB(path.join(dir, 'test.sqlite'));
    openDbs.push(db);

    const mediaPath = 'exports/test/line.mp4';
    const tr = makeTranscript(mediaPath, sampleWords, 10);
    saveMediaTranscript(db.raw, tr);

    const hit = getCachedMediaTranscript(db.raw, mediaPath, { size: 102400, mtimeMs: 1734400000000 });
    assert.ok(hit?.fullText.includes('Your stance is too low.'));

    const stale = getCachedMediaTranscript(db.raw, mediaPath, { size: 999999, mtimeMs: 1734400000000 });
    assert.equal(stale, null);

    const seq: Sequence = {
      ...blankSequence(),
      clips: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          path: mediaPath,
          duration: 10,
          start: 0,
          end: 2.4, // cuts off "low."
          effect: 'none',
          twos: false,
          mute: false,
        },
      ],
    };
    const { audit } = auditSequenceWithCachedTranscripts(db.raw, seq, 0.15);
    assert.equal(audit.dialogueSafetyPass, false);
    assert.equal(audit.items[0].tailClipped, true);
    assert.ok(Math.abs(audit.items[0].safeEnd - 2.8) < 0.002);

    const mcp = new McpServer({ name: 'test', version: '0.0.1' });
    assert.doesNotThrow(() => registerModules(mcp, { db }, [transcriptModule]));
  });

  it('computes safe pause cut points and locates spoken lines across a sequence with frame numbers', () => {
    const mediaPath = 'exports/test/duel.mp4';
    const tr = makeTranscript(mediaPath, sampleWords, 10);

    const cuts = computeSafeCutPoints(tr, 0.25);
    assert.equal(cuts.length, 3); // lead_in (0..1.0), between_lines (2.65..5.0), lead_out (6.85..10.0)
    assert.equal(cuts[0].kind, 'lead_in');
    assert.equal(cuts[1].kind, 'between_lines');
    assert.ok(cuts[1].at > 2.65 && cuts[1].at < 5.0);
    assert.equal(cuts[2].kind, 'lead_out');

    const seq: Sequence = {
      ...blankSequence(),
      fps: 24,
      clips: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          label: 'Duel Cut 1',
          path: mediaPath,
          duration: 10,
          start: 0.5,
          end: 8.0,
          effect: 'none',
          twos: false,
          mute: false,
        },
      ],
    };

    const matches = findDialogueInSequence(seq, { [mediaPath]: tr }, 'wait too long', 0.15);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].clipLabel, 'Duel Cut 1');
    assert.equal(matches[0].status, 'intact');
    assert.ok(Math.abs(matches[0].timelineStart - 4.5) < 0.01); // 5.0 source - 0.5 trimStart
    assert.equal(matches[0].timelineStartFrame, Math.round(4.5 * 24));
    assert.ok(Math.abs(matches[0].safeCutAfterSec - 7.0) < 0.01);

    const precision = buildPrecisionMeta({
      timeResolutionMs: 20,
      sampleRateHz: STT_PCM_SAMPLE_RATE_HZ,
      codecDelayMs: 0,
      fps: 24,
      uncertaintyNote: 'Lossless 16 kHz PCM WAV STT',
    });
    assert.equal(precision.timeDecimals, 4);
    assert.equal(precision.codecDelayMs, 0);
    assert.equal(precision.sampleRateHz, 16000);
    assert.equal(precision.frameDurationMs, 41.6667);
  });
});
