import { z } from 'zod';
import {
  applySafeDialogueTrims,
  computeSafeCutPoints,
  findDialogueInSequence,
} from '../../src/core/transcript';
import { loadCut, saveCut } from '../../server/sequence';
import { buildPrecisionMeta, STT_PCM_SAMPLE_RATE_HZ } from '../../server/audioPrecision';
import {
  auditSequenceWithCachedTranscripts,
  getCachedMediaTranscript,
  sttProviderSchema,
  transcribeMedia,
  transcribeMediaInput,
  transcribeSequenceMedia,
} from '../../server/transcript';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

const cutIdSchema = z
  .string()
  .uuid()
  .optional()
  .describe('Optional episode cut ID (from list_episode_cuts). Omit for the series default cut.');

const padSecSchema = z
  .number()
  .min(0)
  .max(2)
  .default(0.15)
  .describe('Minimum safe breath margin in seconds around spoken words (default 0.15s).');

const sttPrecision = (fps?: number) =>
  buildPrecisionMeta({
    timeResolutionMs: 20,
    sampleRateHz: STT_PCM_SAMPLE_RATE_HZ,
    codecDelayMs: 0,
    fps,
    uncertaintyNote:
      'Word-level neural STT aligned on lossless 16 kHz PCM WAV (0 ms codec priming delay); typical word-boundary jitter is ±20–35 ms — keep padSec >= 0.15s for breath-safe cuts.',
  });

export const transcriptModule: McpToolModule = {
  name: 'transcript-dialogue-guard',
  description:
    'Speech-to-Text (STT) word-level timed transcripts (ElevenLabs Scribe V2 / Whisper via fal.ai or OpenAI) with persistent SQLite caching, safe pause cut-point detection, spoken-line search, and sequence-wide Dialogue Cut Guard.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'transcribe_media',
      {
        title: 'Transcribe Media (Word-Level Timed STT)',
        description:
          'Run speech-to-text with word-level timestamps and speaker diarization on any video or audio file in assets/ or exports/. Results are cached in SQLite (auto-invalidated if the file changes on disk) and include `safeCutPoints` (clean silent pauses between spoken lines where cuts will never clip speech).',
        inputSchema: {
          path: transcribeMediaInput.shape.path,
          provider: transcribeMediaInput.shape.provider,
          language: transcribeMediaInput.shape.language,
          keyterms: transcribeMediaInput.shape.keyterms,
          force: transcribeMediaInput.shape.force,
          includeWords: z
            .boolean()
            .default(false)
            .describe('When true, include flat word-level timestamps (default false; phrase segments & safeCutPoints are always returned).'),
        },
      },
      async ({ includeWords, ...args }) => {
        try {
          const res = await transcribeMedia(ctx.db.raw, args);
          const safeCutPoints = computeSafeCutPoints(res.transcript);
          return jsonResult({
            cached: res.cached,
            path: res.transcript.path,
            provider: res.transcript.provider,
            language: res.transcript.language,
            durationSeconds: res.transcript.durationSeconds,
            fullText: res.transcript.fullText,
            wordCount: res.transcript.words.filter((w) => w.kind === 'word').length,
            segmentCount: res.transcript.segments.length,
            segments: res.transcript.segments.map(({ words, ...seg }) =>
              includeWords ? { ...seg, words } : seg
            ),
            safeCutPoints,
            precision: sttPrecision(),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'get_media_transcript',
      {
        title: 'Get Timed Transcript & Safe Cut Points',
        description:
          'Read the cached word-level / phrase-level timed transcript and `safeCutPoints` for a studio media file. Supports optional text `query` or `[startSec, endSec]` filtering, and optional `transcribeIfMissing: true` to run STT automatically if not yet cached.',
        inputSchema: {
          path: z.string().min(1).describe('Studio-relative media path (e.g. exports/... or assets/...).'),
          query: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe('Optional case-insensitive phrase filter to find specific spoken lines.'),
          startSec: z.number().nonnegative().optional().describe('Optional filter: include segments ending at or after this source second.'),
          endSec: z.number().positive().optional().describe('Optional filter: include segments starting at or before this source second.'),
          includeWords: z
            .boolean()
            .default(false)
            .describe('Include word-level arrays inside each returned segment (default false for compact output).'),
          transcribeIfMissing: z
            .boolean()
            .default(false)
            .describe('When true, automatically runs STT and caches the result if no transcript exists yet.'),
        },
        annotations: { readOnlyHint: false },
      },
      async ({ path, query, startSec, endSec, includeWords, transcribeIfMissing }) => {
        try {
          let transcript = getCachedMediaTranscript(ctx.db.raw, path);
          let newlyTranscribed = false;
          if (!transcript && transcribeIfMissing) {
            const res = await transcribeMedia(ctx.db.raw, { path });
            transcript = res.transcript;
            newlyTranscribed = !res.cached;
          }
          if (!transcript) {
            return jsonResult({
              found: false,
              path,
              transcript: null,
              nextStep: `Call transcribe_media({ path: "${path}" }) or pass transcribeIfMissing: true.`,
            });
          }

          const needle = query?.toLowerCase();
          const filteredSegments = transcript.segments
            .filter((seg) => {
              if (startSec !== undefined && seg.end < startSec) return false;
              if (endSec !== undefined && seg.start > endSec) return false;
              if (needle && !seg.text.toLowerCase().includes(needle) && !(seg.speaker ?? '').toLowerCase().includes(needle)) {
                return false;
              }
              return true;
            })
            .map(({ words, ...seg }) => (includeWords ? { ...seg, words } : seg));

          return jsonResult({
            found: true,
            newlyTranscribed,
            path: transcript.path,
            provider: transcript.provider,
            language: transcript.language,
            durationSeconds: transcript.durationSeconds,
            fullText: transcript.fullText,
            totalSegments: transcript.segments.length,
            segments: filteredSegments,
            safeCutPoints: computeSafeCutPoints(transcript),
            precision: sttPrecision(),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'transcribe_sequence_clips',
      {
        title: 'Transcribe Sequence Clips & Audit Dialogue Cuts',
        description:
          'Batch-transcribe all unmuted video clips and dialogue audio cues in a saved cut (reusing cached SQLite transcripts) and immediately audit every clip In/Out trim edge to detect any line cut mid-word or mid-sentence. Returns frame-accurate synced timeline spans and safe repair recommendations.',
        inputSchema: {
          cutId: cutIdSchema,
          provider: sttProviderSchema.default('auto'),
          language: z.string().trim().min(2).max(16).optional().describe('Optional ISO language code (e.g. en, ja).'),
          keyterms: z.array(z.string().trim().min(1).max(80)).max(50).optional().describe('Optional character/proper-noun keyterms to improve STT accuracy.'),
          force: z.boolean().default(false).describe('Re-run STT even for clips already cached in SQLite.'),
          padSec: padSecSchema,
        },
      },
      async ({ cutId, provider, language, keyterms, force, padSec }) => {
        try {
          const saved = loadCut(ctx.db.raw, cutId);
          const fps = saved.sequence.fps;
          const res = await transcribeSequenceMedia(ctx.db.raw, saved.sequence, {
            provider,
            language,
            keyterms,
            force,
            padSec,
          });
          return jsonResult({
            cutId: cutId ?? null,
            revision: saved.revision,
            fps,
            newlyTranscribed: res.newlyTranscribed,
            cachedCount: res.cachedCount,
            errors: res.errors,
            dialogueSafetyPass: res.audit.dialogueSafetyPass,
            summary: res.audit.summary,
            items: res.audit.items.map(({ words: _w, ...rest }) => rest),
            timelineSpans: res.audit.timelineSpans.map((sp) => ({
              ...sp,
              timelineStartFrame: Math.max(0, Math.round(sp.timelineStart * fps)),
              timelineEndFrame: Math.max(1, Math.round(sp.timelineEnd * fps)),
            })),
            precision: sttPrecision(fps),
            nextStep: res.audit.dialogueSafetyPass
              ? 'All transcribed dialogue lines are intact.'
              : `Call protect_sequence_dialogue_cuts({ cutId, revision: ${saved.revision}, dryRun: true }) to preview safe trim fixes, then run with dryRun: false to apply.`,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'audit_sequence_dialogue_cuts',
      {
        title: 'Audit Sequence for Cut Dialogue Lines',
        description:
          'Inspect every video clip and dialogue audio cue in a saved sequence against word-level STT transcripts. Reports exact clipped words, cut milliseconds, tight breath margins, recommended safeStart/safeEnd bounds, and frame-indexed timeline transcript spans. Pass `autoTranscribe: true` to automatically transcribe any uncached clips in the same call.',
        inputSchema: {
          cutId: cutIdSchema,
          padSec: padSecSchema,
          autoTranscribe: z
            .boolean()
            .default(false)
            .describe('When true, automatically runs STT on any uncached clips in the sequence before auditing.'),
          includeWords: z
            .boolean()
            .default(false)
            .describe('When true, include word-level audited arrays for each clip (default false for compact responses).'),
        },
        annotations: readOnly,
      },
      async ({ cutId, padSec, autoTranscribe, includeWords }) => {
        try {
          const saved = loadCut(ctx.db.raw, cutId);
          const fps = saved.sequence.fps;
          let newlyTranscribed = 0;
          let audit;
          if (autoTranscribe) {
            const res = await transcribeSequenceMedia(ctx.db.raw, saved.sequence, { padSec });
            newlyTranscribed = res.newlyTranscribed;
            audit = res.audit;
          } else {
            audit = auditSequenceWithCachedTranscripts(ctx.db.raw, saved.sequence, padSec).audit;
          }
          return jsonResult({
            cutId: cutId ?? null,
            revision: saved.revision,
            fps,
            newlyTranscribed,
            padSec: audit.padSec,
            dialogueSafetyPass: audit.dialogueSafetyPass,
            summary: audit.summary,
            items: includeWords ? audit.items : audit.items.map(({ words: _w, ...rest }) => rest),
            timelineSpans: audit.timelineSpans.map((sp) => ({
              ...sp,
              timelineStartFrame: Math.max(0, Math.round(sp.timelineStart * fps)),
              timelineEndFrame: Math.max(1, Math.round(sp.timelineEnd * fps)),
            })),
            precision: sttPrecision(fps),
            nextStep:
              audit.summary.untranscribedItems > 0 && !autoTranscribe
                ? `${audit.summary.untranscribedItems} clip(s) are not transcribed yet. Call transcribe_sequence_clips or pass autoTranscribe: true.`
                : audit.dialogueSafetyPass
                  ? 'All transcribed dialogue lines are intact.'
                  : `Call protect_sequence_dialogue_cuts({ revision: ${saved.revision}, dryRun: true }) to preview safe trim fixes.`,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'find_dialogue_in_sequence',
      {
        title: 'Find Spoken Line on Sequence Timeline',
        description:
          'Search cached STT transcripts across an entire saved sequence for a spoken phrase or speaker. Returns exact clipId, source timestamps, sequence timeline seconds & frame numbers, and `safeCutBeforeSec` / `safeCutAfterSec` so you can split or trim right around any line without clipping audio.',
        inputSchema: {
          query: z.string().trim().min(1).describe('Case-insensitive spoken phrase or speaker label to search for.'),
          cutId: cutIdSchema,
          padSec: padSecSchema,
        },
        annotations: readOnly,
      },
      async ({ query, cutId, padSec }) => {
        try {
          const saved = loadCut(ctx.db.raw, cutId);
          const { transcripts, audit } = auditSequenceWithCachedTranscripts(ctx.db.raw, saved.sequence, padSec);
          const matches = findDialogueInSequence(saved.sequence, transcripts, query, padSec);
          return jsonResult({
            cutId: cutId ?? null,
            revision: saved.revision,
            fps: saved.sequence.fps,
            query,
            matchCount: matches.length,
            untranscribedClips: audit.summary.untranscribedItems,
            matches,
            precision: sttPrecision(saved.sequence.fps),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'protect_sequence_dialogue_cuts',
      {
        title: 'Auto-Fix Cut Dialogue Trims in Sequence',
        description:
          'Automatically expand any clip In/Out points (and dialogue cue trims) that slice through spoken words outward to safeStart/safeEnd with breath padding. Supports `dryRun: true` to preview exact before/after changes before saving.',
        inputSchema: {
          cutId: cutIdSchema,
          revision: z.number().int().nonnegative().describe('Expected saved cut revision (from get_episode_overview or audit_sequence_dialogue_cuts).'),
          padSec: padSecSchema,
          includeTight: z
            .boolean()
            .default(false)
            .describe('Also expand trims that are technically intact but tighter than padSec.'),
          clipIds: z
            .array(z.string().uuid())
            .optional()
            .describe('Optional subset of clip/cue IDs to protect; omit to fix all clipped items.'),
          dryRun: z
            .boolean()
            .default(false)
            .describe('When true, returns the exact before/after trim diff without modifying the saved sequence.'),
        },
      },
      async ({ cutId, revision, padSec, includeTight, clipIds, dryRun }) => {
        try {
          const saved = loadCut(ctx.db.raw, cutId);
          if (saved.revision !== revision) {
            return errorResult(
              `Stale revision: expected ${revision}, current is ${saved.revision}. Call audit_sequence_dialogue_cuts or get_episode_overview to read the latest revision before retrying.`
            );
          }
          const { audit } = auditSequenceWithCachedTranscripts(ctx.db.raw, saved.sequence, padSec);
          const { sequence, changedClipIds, changedCueIds } = applySafeDialogueTrims(
            saved.sequence,
            audit,
            { includeTight, clipIds }
          );

          const beforeClipById = new Map(saved.sequence.clips.map((c) => [c.id, c]));
          const auditClipById = new Map(audit.items.filter((i) => i.targetKind === 'clip').map((i) => [i.id, i]));
          const clipChanges = sequence.clips
            .filter((c) => changedClipIds.includes(c.id))
            .map((after) => {
              const before = beforeClipById.get(after.id)!;
              const info = auditClipById.get(after.id);
              return {
                clipId: after.id,
                label: after.label ?? after.path.split('/').pop() ?? after.path,
                oldIn: before.start,
                oldOut: before.end,
                newIn: after.start,
                newOut: after.end,
                rescuedWords: info?.clippedWords ?? [],
              };
            });

          if (!changedClipIds.length && !changedCueIds.length) {
            return jsonResult({
              cutId: cutId ?? null,
              revision: saved.revision,
              dryRun,
              changed: false,
              changedClipIds: [],
              changedCueIds: [],
              clipChanges: [],
              dialogueSafetyPass: audit.dialogueSafetyPass,
              summary: audit.summary,
            });
          }

          if (dryRun) {
            return jsonResult({
              cutId: cutId ?? null,
              revision: saved.revision,
              dryRun: true,
              wouldChange: true,
              changedClipIds,
              changedCueIds,
              clipChanges,
              nextStep: `Re-run protect_sequence_dialogue_cuts with revision: ${saved.revision} and dryRun: false to save these fixes.`,
            });
          }

          const next = saveCut(ctx.db.raw, revision, sequence, cutId);
          const after = auditSequenceWithCachedTranscripts(ctx.db.raw, sequence, padSec);
          return jsonResult({
            cutId: cutId ?? null,
            revision: next.revision,
            dryRun: false,
            changed: true,
            changedClipIds,
            changedCueIds,
            clipChanges,
            dialogueSafetyPass: after.audit.dialogueSafetyPass,
            summary: after.audit.summary,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
