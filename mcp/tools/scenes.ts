import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  addLine,
  addShotToScene,
  attachShot,
  createScene,
  deleteLine,
  deleteScene,
  fitShotToDialogue,
  getBoard,
  getScene,
  moveLine,
  moveScene,
  placeOfShot,
  replaceScript,
  SceneError,
  updateLine,
  updateScene,
  voiceLines,
} from '../../server/scenes';
import { pinnedShotId, pinProcessShot } from '../../server/series';
import { createLogger } from '../../server/logger';
import { describePlace, nextStage } from '../../src/core/scenes';
import { compactShotEditingGuidance, editingShotIntentSchema } from '../../server/editingStyleGuide';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

const log = createLogger('mcp-scenes');

/** A scene error is an answer the agent can act on, not a crash. Anything else is a real failure. */
async function guarded(work: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof SceneError) return errorResult(err.message);
    throw err;
  }
}

const lineKindSchema = z.enum(['action', 'dialogue', 'sound']);

const lineFields = {
  kind: lineKindSchema.describe('"dialogue" is spoken by a character, "action" is what happens on screen, "sound" is a sound cue'),
  text: z.string().describe('The spoken words, the action, or the sound described'),
  characterId: z.string().nullable().optional().describe('Who speaks (dialogue only): a character id from list_character_sheets or the cast'),
  direction: z.string().optional().describe('How it is said or done, e.g. "quietly, not looking at him"'),
  shotId: z.string().nullable().optional().describe('The shot this line plays in; omit or null to leave it for the scene’s first shot'),
};

export const scenesModule: McpToolModule = {
  name: 'scenes',
  description: 'Episode board, scenes, script lines, voicing the script and placing shots in scenes',
  register(server, { db }) {
    const raw = db.raw;
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'get_episode_board',
      {
        title: 'Get Episode Board',
        description:
          'START HERE. The production board of the series this connection works in: every episode of the story with its scenes in order, scenes not placed in an episode yet, and shots that are in no scene. Each scene shows its shots and where it stands on the six stages the studio follows: script, voice, blocking, sound, video, cut. Stages are worked out from what exists, never ticked by hand, and `nextStage` names the first unfinished one. The flow is: story (plotlines and episodes) → scenes and script (create_scene, write_scene_script) → voice (voice_scene_lines) → blocking (poses, cameras and cuts on the stage, with the shot tools) → sound → video → cut (the video editor). The person watches the Scenes tab, which updates as you work.',
        annotations: readOnly,
      },
      async () =>
        guarded(() => {
          const board = getBoard(raw);
          const withNext = <T extends { status: Parameters<typeof nextStage>[0] }>(s: T) => ({ ...s, nextStage: nextStage(s.status) });
          return jsonResult({
            ...board,
            episodes: board.episodes.map((e) => ({ ...e, scenes: e.scenes.map(withNext) })),
            unplaced: board.unplaced.map(withNext),
            workingShotId: pinnedShotId(),
          });
        })
    );

    server.registerTool(
      'get_scene',
      {
        title: 'Get Scene',
        description:
          'One scene in full: its title, summary and location, its script lines in order (each with kind, speaker, words, direction, shot, and whether it has a voiced take that is `voiceStale` because the words changed since), its shots in order, and its status on the six stages with a short note for each.',
        inputSchema: { sceneId: z.string().min(1).describe('Scene id from get_episode_board') },
        annotations: readOnly,
      },
      async ({ sceneId }) =>
        guarded(() => {
          const scene = getScene(raw, sceneId);
          return jsonResult({ ...scene, nextStage: nextStage(scene.status) });
        })
    );

    server.registerTool(
      'create_scene',
      {
        title: 'Create Scene',
        description:
          'Add a scene to an episode (episode ids are in get_episode_board and the story tools), placed last unless `position` is given. Leave `episodeId` out to keep it unplaced for now. It comes with one blank shot ready for blocking and returns tailored human-audience `editingGuidance` (1–5 optimal strategies). Next: write its script with write_scene_script or add_script_line.',
        inputSchema: {
          title: z.string().min(1).describe('Scene title'),
          episodeId: z.string().nullable().optional().describe('The episode it belongs to; omit or null for none yet'),
          summary: z.string().optional().describe('What happens, in a sentence or two'),
          location: z.string().optional().describe('Where it happens, in words (may name a world bible place)'),
          position: z.number().int().min(0).optional().describe('0-based place in the episode; default last'),
          intent: editingShotIntentSchema.optional().describe('Optional editing intent to tailor the returned editing strategies.'),
        },
      },
      async ({ intent, ...input }) =>
        guarded(() => {
          const scene = createScene(db, input);
          log.info('scene.created', { sceneId: scene.id, episodeId: scene.episodeId });
          const editingGuidance = compactShotEditingGuidance({
            intent,
            title: scene.title,
            description: [scene.summary, scene.location].filter(Boolean).join(' — '),
            maxStrategies: 4,
          });
          return jsonResult({ ...scene, editingGuidance });
        })
    );

    server.registerTool(
      'update_scene',
      {
        title: 'Update Scene',
        description: 'Change a scene’s title, summary or location. Only the fields given change. To move it, use move_scene.',
        inputSchema: {
          sceneId: z.string().min(1),
          title: z.string().min(1).optional(),
          summary: z.string().optional(),
          location: z.string().optional(),
        },
      },
      async ({ sceneId, ...patch }) => guarded(() => jsonResult(updateScene(raw, sceneId, patch)))
    );

    server.registerTool(
      'move_scene',
      {
        title: 'Move Scene',
        description:
          'Move a scene to another place in its episode, or into another episode. `episodeId` null takes it out of every episode (it becomes unplaced); leave it out to stay in the same episode. Returns the whole board.',
        inputSchema: {
          sceneId: z.string().min(1),
          position: z.number().int().min(0).describe('0-based place in the episode'),
          episodeId: z.string().nullable().optional().describe('Another episode id, or null for none; omit to keep its episode'),
        },
      },
      async ({ sceneId, position, episodeId }) =>
        guarded(() => jsonResult(moveScene(raw, sceneId, episodeId === undefined ? { position } : { position, episodeId })))
    );

    server.registerTool(
      'delete_scene',
      {
        title: 'Delete Scene',
        description:
          'Remove a scene and its script lines. Its shots are kept and become loose shots, and voiced takes stay in their shots, so nothing the person made is lost except the script text. A backup of the database is taken first.',
        inputSchema: { sceneId: z.string().min(1) },
      },
      async ({ sceneId }) =>
        guarded(() => {
          const result = deleteScene(raw, sceneId);
          log.info('scene.deleted', { sceneId, looseShots: result.looseShots.length });
          return jsonResult({ ok: true, ...result });
        })
    );

    server.registerTool(
      'add_script_line',
      {
        title: 'Add Script Line',
        description:
          'Add one line to a scene’s script, at `position` (0-based) or at the end. For a whole scene at once use write_scene_script. A dialogue line needs `characterId`, the speaker.',
        inputSchema: {
          sceneId: z.string().min(1),
          ...lineFields,
          position: z.number().int().min(0).optional(),
        },
      },
      async ({ sceneId, ...line }) => guarded(() => jsonResult(addLine(raw, sceneId, line)))
    );

    server.registerTool(
      'update_script_line',
      {
        title: 'Update Script Line',
        description:
          'Change a line. Only the fields given change. Changing the words of a voiced dialogue line keeps its take but marks it out of date (`voiceStale`); run voice_scene_lines with redo to speak it again.',
        inputSchema: {
          lineId: z.string().min(1),
          kind: lineKindSchema.optional(),
          text: z.string().optional(),
          characterId: lineFields.characterId,
          direction: lineFields.direction,
          shotId: lineFields.shotId,
        },
      },
      async ({ lineId, ...patch }) => guarded(() => jsonResult(updateLine(raw, lineId, patch)))
    );

    server.registerTool(
      'delete_script_line',
      {
        title: 'Delete Script Line',
        description: 'Remove one line from a script. Its voiced take, if any, stays in its shot as an audio track.',
        inputSchema: { lineId: z.string().min(1) },
      },
      async ({ lineId }) => guarded(() => jsonResult({ ok: true, ...deleteLine(raw, lineId) }))
    );

    server.registerTool(
      'move_script_line',
      {
        title: 'Move Script Line',
        description: 'Move a line to a new 0-based place in its scene’s script. Returns the whole scene.',
        inputSchema: { lineId: z.string().min(1), position: z.number().int().min(0) },
      },
      async ({ lineId, position }) => guarded(() => jsonResult(moveLine(raw, lineId, position)))
    );

    server.registerTool(
      'write_scene_script',
      {
        title: 'Write Scene Script',
        description:
          'Write a scene’s whole script in one go: the lines you send replace the script, in that order. To edit a scene that already has a script, call get_scene first and send back each line you want to keep with its `id`: a line that keeps its id keeps its voiced take, so nothing already spoken is thrown away. A line sent without an id is new; a line left out is removed (its take stays in its shot). Reordering lines by id is fine. A backup of the database is taken first.',
        inputSchema: {
          sceneId: z.string().min(1),
          lines: z
            .array(z.object({ id: z.string().optional().describe('An existing line id to keep its voiced take'), ...lineFields }))
            .max(500),
        },
      },
      async ({ sceneId, lines }) =>
        guarded(() => {
          const scene = replaceScript(raw, sceneId, lines);
          log.info('script.written', { sceneId, lines: lines.length, kept: lines.filter((l) => l.id).length });
          return jsonResult(scene);
        })
    );

    server.registerTool(
      'add_shot_to_scene',
      {
        title: 'Add Shot To Scene',
        description:
          'Add a new blank shot at the end of a scene (or at `position`). Automatically returns tailored human-audience `editingGuidance` (1–5 optimal editing & shot-design strategies inferred from the shot and scene context). Blocking happens in the shot: use the shot tools on the returned id, or set_working_shot first so they default to it.',
        inputSchema: {
          sceneId: z.string().min(1).describe('Scene id from get_episode_board'),
          title: z.string().min(1).optional().describe('Human-readable shot title'),
          duration: z.number().positive().optional().describe('Seconds. fit_shot_to_dialogue can set it from the voice later'),
          position: z.number().int().min(0).optional().describe('0-based shot index in the scene; default last'),
          intent: editingShotIntentSchema.optional().describe('Optional editing intent (e.g. "action_fight", "dialogue_drama", "emotional_climax") to tailor editingGuidance.'),
        },
      },
      async ({ sceneId, intent, ...input }) =>
        guarded(() => {
          const sceneBefore = getScene(raw, sceneId);
          const added = addShotToScene(db, sceneId, input);
          const hasDialogue = sceneBefore.lines.some((l) => l.kind === 'dialogue');
          const editingGuidance = compactShotEditingGuidance({
            intent,
            title: input.title ?? sceneBefore.title,
            description: [sceneBefore.summary, sceneBefore.location].filter(Boolean).join(' — '),
            durationSec: input.duration,
            hasDialogue,
            maxStrategies: 4,
          });
          return jsonResult({ ...added, editingGuidance });
        })
    );

    server.registerTool(
      'attach_shot_to_scene',
      {
        title: 'Attach Shot To Scene',
        description:
          'Put an existing shot of this series into a scene, at `position` or last. A shot is in at most one scene, so this moves it out of its old one. `sceneId` null takes the shot out of every scene (it becomes a loose shot). Returns the scene, or null when taken out.',
        inputSchema: {
          shotId: z.string().min(1),
          sceneId: z.string().nullable(),
          position: z.number().int().min(0).optional(),
        },
      },
      async ({ shotId, sceneId, position }) =>
        guarded(() => jsonResult({ ok: true, scene: attachShot(raw, shotId, sceneId, position) }))
    );

    server.registerTool(
      'voice_scene_lines',
      {
        title: 'Voice Scene Lines',
        description:
          'Speak a scene’s dialogue lines, in script order, with each speaker’s assigned voice, and place the takes one after another in their shot (a line with no shot goes in the scene’s first shot). Real lengths are measured from the audio files, so the timing is true. WARNING: this generates speech with the voice provider assigned to each speaker, which may be a paid service (e.g. ElevenLabs or OpenAI) and costs money per line. Check the Voices page or the characters first, and use `lineIds` to voice only the lines you mean to. Lines that already have a current take are skipped unless `redo` is true (also use `redo` for lines marked `voiceStale`). A failed line does not stop the others; failures are reported per line. Afterwards run fit_shot_to_dialogue so the shot is as long as the speech.',
        inputSchema: {
          sceneId: z.string().min(1),
          lineIds: z.array(z.string()).optional().describe('Only these lines; default every dialogue line of the scene'),
          redo: z.boolean().optional().describe('Speak lines again even when they already have a current take'),
          gap: z.number().min(0).max(10).optional().describe('Seconds of silence between one line and the next (default set by the studio)'),
        },
      },
      async ({ sceneId, ...opts }) =>
        guarded(async () => {
          const result = await voiceLines(db, sceneId, opts);
          log.info('lines.voiced', {
            sceneId,
            voiced: result.voiced.length,
            failed: result.failed.length,
            skipped: result.skipped.length,
            seconds: Math.round(result.voiced.reduce((n, v) => n + v.durationSec, 0) * 100) / 100,
          });
          return jsonResult(result);
        })
    );

    server.registerTool(
      'fit_shot_to_dialogue',
      {
        title: 'Fit Shot To Dialogue',
        description:
          'Set a shot’s length so it ends `padding` seconds after its last voiced line. Use it after voice_scene_lines so the picture is exactly as long as the speech. It is recorded in the shot’s undo history. Returns the new and previous duration.',
        inputSchema: {
          shotId: z.string().min(1),
          padding: z.number().min(0).max(30).optional().describe('Seconds of room after the last line'),
        },
      },
      async ({ shotId, padding }) => guarded(() => jsonResult({ ok: true, ...fitShotToDialogue(db, shotId, padding) }))
    );

    server.registerTool(
      'get_shot_place',
      {
        title: 'Get Shot Place',
        description:
          'Where a shot sits in the story: its scene, episode, and their numbers ("Episode 1, scene 2, shot 1"). `place` is null for an unknown shot.',
        inputSchema: { shotId: z.string().min(1).describe('Shot id from list_shots or get_episode_board') },
        annotations: readOnly,
      },
      async ({ shotId }) =>
        guarded(() => {
          const place = placeOfShot(raw, shotId);
          return jsonResult({ place, description: describePlace(place) || null });
        })
    );

    server.registerTool(
      'set_working_shot',
      {
        title: 'Set Working Shot',
        description:
          'Pin the shot this connection works on. After this, every shot tool called without a `shotId` (poses, cameras, fx, audio and so on) works on this shot, instead of the series’ first shot. It affects only this connection, not the studio window or other agents. Call it when you start blocking a scene’s shot. Pass null to go back to the default.',
        inputSchema: { shotId: z.string().min(1).nullable() },
      },
      async ({ shotId }) => {
        try {
          if (shotId && !db.loadShot(shotId)) return errorResult(`Shot "${shotId}" not found. list_shots or get_episode_board has the ids.`);
          pinProcessShot(shotId);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
        const place = shotId ? placeOfShot(raw, shotId) : null;
        log.info('shot.pinned', { shotId });
        return jsonResult({ ok: true, workingShotId: pinnedShotId(), place, description: describePlace(place) || null });
      }
    );
  },
};
