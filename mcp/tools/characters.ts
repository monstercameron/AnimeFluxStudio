import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  buildCharacterSheetPrompt,
  buildConceptViewPrompt,
  callGptImageApi,
  generateCharacterSheetViaOpenAI,
  generateConceptViewViaOpenAI,
  getCharactersAssetDir,
} from '../../server/characterCreator';
import type { ConceptViewSlot } from '../../server/db';
import { getPresetPose } from '../../src/core/poses';
import type { PropId } from '../../src/core/types';
import {
  errorResult,
  hairStyleSchema,
  jsonResult,
  McpToolModule,
  proportionSchema,
  shotIdSchema,
} from '../registry';

const viewSlotSchema = z.enum(['main_portrait', 'front_full', 'action_pose', 'side_back', 'expressions']);

// Full GPT Image (gpt-image-2.6-sunburst / 2.6-flare / 2) API parameter schema
const gptImageParamFields = {
  model: z.string().default('gpt-image-2.6-sunburst').describe('GPT Image model slug (e.g. gpt-image-2.6-sunburst, gpt-image-2.6-flare, gpt-image-2)'),
  size: z.enum(['auto', '1536x1024', '1024x1024', '1024x1536']).default('1024x1024'),
  quality: z.enum(['auto', 'high', 'medium', 'low']).default('high'),
  background: z.enum(['auto', 'transparent', 'opaque']).default('auto').describe('transparent for alpha cutout sprites/props'),
  output_format: z.enum(['png', 'webp', 'jpeg']).default('png'),
  output_compression: z.number().int().min(0).max(100).optional().describe('0-100 compression for webp/jpeg'),
  moderation: z.enum(['auto', 'low']).default('auto').describe('Moderation strictness (auto or low)'),
  input_fidelity: z.enum(['low', 'high']).default('high').describe('Reference image fidelity when using /v1/images/edits'),
  user: z.string().optional().describe('Optional end-user ID'),
  referenceImagePaths: z
    .array(z.string())
    .optional()
    .describe(
      'Picture file paths sent via /v1/images/edits. Each file must be inside the studio\'s assets or exports folder (copy it there first) and be a PNG, JPEG or WebP. Paths that do not exist are skipped.'
    ),
  maskPath: z
    .string()
    .optional()
    .describe(
      'Optional PNG alpha mask path for targeted inpainting. Must be inside the studio\'s assets or exports folder.'
    ),
  apiKey: z.string().optional().describe('Optional OpenAI API key for this call. Required when baseUrl names a different address than Settings; the saved key is never sent elsewhere.'),
  baseUrl: z
    .string()
    .optional()
    .describe(
      'Optional OpenAI-compatible base URL override. An address other than the one set in Settings needs its own apiKey; the saved key is only sent to the Settings address.'
    ),
};

export const charactersModule: McpToolModule = {
  name: 'characters',
  description:
    'Full control over unlimited character roster, profiles, concept view generation, ✓ approval checkmarks, evidence trails, and locked reference sheets',
  register(server, ctx) {
    // --- Unlimited Roster & Profiles ---
    server.registerTool(
      'list_roster_characters',
      {
        title: 'List Character Roster',
        description: 'List all standalone characters in the unlimited SQLite character_roster table.',
        inputSchema: {},
      },
      async () => {
        const roster = ctx.db.listRosterCharacters();
        return jsonResult({ count: roster.length, characters: roster });
      }
    );

    server.registerTool(
      'upsert_roster_character',
      {
        title: 'Create or Update Roster Character',
        description:
          'Create or update a character profile + 3D rig config (proportions, hair, hand props, palette, lock state) in the unlimited character roster.',
        inputSchema: {
          id: z.string().min(1),
          name: z.string().min(1),
          archetype: z.string().default('Original anime character'),
          personality: z.string().default(''),
          combatStyle: z.string().default(''),
          hairDetails: z.string().default(''),
          outfitDetails: z.string().default(''),
          motifs: z.string().default(''),
          animeStyle: z.string().default('High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading'),
          proportion: proportionSchema.default('shonen'),
          hairStyle: hairStyleSchema.default('spiky'),
          rightHandProp: z.string().default('katana'),
          leftHandProp: z.string().default('none'),
          showCloak: z.boolean().default(true),
          skinHex: z.string().default('#f6d5be'),
          hairHex: z.string().default('#1e293b'),
          outfitPrimaryHex: z.string().default('#334155'),
          outfitSecondaryHex: z.string().default('#0f172a'),
          accentHex: z.string().default('#e11d48'),
          locked: z.boolean().default(false),
        },
      },
      async (args) => {
        const rec = {
          ...args,
          rightHandProp: args.rightHandProp as PropId,
          leftHandProp: args.leftHandProp as PropId,
          sheetUrl: null,
          updatedAt: Date.now(),
        };
        ctx.db.upsertRosterCharacter(rec);
        return jsonResult({ ok: true, character: rec });
      }
    );

    server.registerTool(
      'delete_roster_character',
      {
        title: 'Delete Roster Character',
        description: 'Delete a character and its concept views from the roster.',
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => {
        ctx.db.deleteRosterCharacter(id);
        return jsonResult({ ok: true, deletedId: id });
      }
    );

    server.registerTool(
      'set_character_locked',
      {
        title: 'Lock or Unlock Character Profile',
        description: 'Lock a character profile (canonical) or unlock it for revision.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          locked: z.boolean(),
        },
      },
      async ({ shotId, actorId, locked }) => {
        ctx.db.setCharacterLocked(shotId, actorId, locked);
        return jsonResult({ ok: true, actorId, locked });
      }
    );

    server.registerTool(
      'add_roster_character_to_shot',
      {
        title: 'Spawn Roster Character into 3D Shot',
        description: 'Spawn (or sync) any character from the unlimited roster directly into a 3D shot.',
        inputSchema: {
          characterId: z.string().min(1),
          shotId: shotIdSchema,
        },
      },
      async ({ characterId, shotId }) => {
        const ch = ctx.db.listRosterCharacters().find((r) => r.id === characterId);
        if (!ch) return errorResult(`Roster character "${characterId}" not found.`);
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        const existing = shot.actors.find((a) => a.character.id === ch.id);
        if (existing) {
          existing.character = {
            ...existing.character,
            name: ch.name,
            proportion: ch.proportion,
            hairStyle: ch.hairStyle,
            rightHandProp: ch.rightHandProp,
            leftHandProp: ch.leftHandProp,
            showKatana: ch.rightHandProp !== 'none' || ch.leftHandProp !== 'none',
            showCloak: ch.showCloak,
            palette: {
              skin: ch.skinHex,
              hair: ch.hairHex,
              outfitPrimary: ch.outfitPrimaryHex,
              outfitSecondary: ch.outfitSecondaryHex,
              accent: ch.accentHex,
            },
          };
        } else {
          const pose = getPresetPose('ready_stance');
          const offsetX = (shot.actors.length % 2 === 0 ? -1 : 1) * (1.2 + Math.floor(shot.actors.length / 2) * 0.8);
          pose.rootPos = [offsetX, pose.rootPos[1], 0];
          shot.actors.push({
            character: {
              id: ch.id,
              name: ch.name,
              proportion: ch.proportion,
              hairStyle: ch.hairStyle,
              rightHandProp: ch.rightHandProp,
              leftHandProp: ch.leftHandProp,
              showKatana: ch.rightHandProp !== 'none' || ch.leftHandProp !== 'none',
              showCloak: ch.showCloak,
              semanticOffset: shot.actors.length,
              palette: {
                skin: ch.skinHex,
                hair: ch.hairHex,
                outfitPrimary: ch.outfitPrimaryHex,
                outfitSecondary: ch.outfitSecondaryHex,
                accent: ch.accentHex,
              },
            },
            keyframes: [{ id: `${ch.id}-kf-1`, time: 0, label: 'Entrance Stance', easing: 'hold', pose }],
          });
        }
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, characterId, actorCount: shot.actors.length });
      }
    );

    // --- Pre-Sheet Concept Views, Checkmarks & Evidence Trail ---
    server.registerTool(
      'get_character_evidence_trail',
      {
        title: 'Get Character Evidence Trail',
        description:
          'Return a character’s chronological concept views, ✓ approval states, and locked reference sheets with evidence lineage.',
        inputSchema: { characterId: z.string().min(1) },
      },
      async ({ characterId }) => jsonResult(ctx.db.getCharacterEvidenceTrail(characterId))
    );

    server.registerTool(
      'build_concept_view_prompt',
      {
        title: 'Build Concept View Prompt',
        description:
          'Compile an exploration prompt for a specific view slot (main_portrait, front_full, action_pose, side_back, expressions) from a roster character profile.',
        inputSchema: {
          characterId: z.string().min(1),
          viewSlot: viewSlotSchema,
        },
      },
      async ({ characterId, viewSlot }) => {
        const ch = ctx.db.listRosterCharacters().find((r) => r.id === characterId);
        if (!ch) return errorResult(`Roster character "${characterId}" not found.`);
        const prompt = buildConceptViewPrompt(
          {
            name: ch.name,
            archetype: ch.archetype,
            hairDetails: ch.hairDetails,
            outfitDetails: ch.outfitDetails,
            animeStyle: ch.animeStyle,
            sheetLayout: 'turnaround_expressions',
            proportion: ch.proportion,
            hairStyle: ch.hairStyle,
            rightHandProp: ch.rightHandProp,
            leftHandProp: ch.leftHandProp,
            showCloak: ch.showCloak,
            palette: {
              skin: ch.skinHex,
              hair: ch.hairHex,
              outfitPrimary: ch.outfitPrimaryHex,
              outfitSecondary: ch.outfitSecondaryHex,
              accent: ch.accentHex,
            },
          },
          viewSlot as ConceptViewSlot
        );
        return jsonResult({ characterId, viewSlot, prompt });
      }
    );

    server.registerTool(
      'generate_concept_view',
      {
        title: 'Generate Concept View (Full GPT Image Params)',
        description:
          'Generate or edit a concept view image (supports all GPT Image params: size, quality, background, output_format, output_compression, moderation, input_fidelity, referenceImagePaths, maskPath) and add it to the character design timeline.',
        inputSchema: {
          characterId: z.string().min(1),
          viewSlot: viewSlotSchema,
          prompt: z.string().min(10),
          ...gptImageParamFields,
        },
      },
      async (args) => {
        try {
          const concept = await generateConceptViewViaOpenAI(ctx.db, {
            ...args,
            viewSlot: args.viewSlot as ConceptViewSlot,
          });
          return jsonResult({ ok: true, concept });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'toggle_concept_approved',
      {
        title: 'Toggle Concept ✓ Checkmark',
        description: 'Checkmark (✓) or uncheck a concept design to include/exclude it from the Reference Sheet prompt.',
        inputSchema: {
          conceptId: z.string().min(1),
          approved: z.boolean(),
        },
      },
      async ({ conceptId, approved }) => {
        ctx.db.toggleConceptApproved(conceptId, approved);
        return jsonResult({ ok: true, conceptId, approved });
      }
    );

    // --- Canonical Reference Sheets (Locking Step) ---
    server.registerTool(
      'list_character_sheets',
      {
        title: 'List Character Reference Sheets',
        description: 'List all saved locked character reference sheets.',
        inputSchema: { shotId: shotIdSchema.optional() },
      },
      async ({ shotId }) => {
        const sheets = ctx.db.listCharacterSheets(shotId);
        return jsonResult({ count: sheets.length, sheets });
      }
    );

    server.registerTool(
      'build_character_sheet_prompt',
      {
        title: 'Build Final Reference Sheet Prompt',
        description:
          'Compile the final turnaround reference sheet prompt from a character profile + all checkmarked (✓) concept views.',
        inputSchema: {
          characterId: z.string().min(1),
          sheetLayout: z
            .enum(['turnaround_expressions', 'three_view', 'hero_key_art'])
            .default('turnaround_expressions'),
        },
      },
      async ({ characterId, sheetLayout }) => {
        const ch = ctx.db.listRosterCharacters().find((r) => r.id === characterId);
        if (!ch) return errorResult(`Roster character "${characterId}" not found.`);
        const base = buildCharacterSheetPrompt({
          name: ch.name,
          archetype: ch.archetype,
          hairDetails: ch.hairDetails,
          outfitDetails: ch.outfitDetails,
          animeStyle: ch.animeStyle,
          sheetLayout,
          proportion: ch.proportion,
          hairStyle: ch.hairStyle,
          rightHandProp: ch.rightHandProp,
          leftHandProp: ch.leftHandProp,
          showCloak: ch.showCloak,
          palette: {
            skin: ch.skinHex,
            hair: ch.hairHex,
            outfitPrimary: ch.outfitPrimaryHex,
            outfitSecondary: ch.outfitSecondaryHex,
            accent: ch.accentHex,
          },
        });
        const approved = ctx.db.listCharacterConcepts(characterId).filter((c) => c.approved);
        const prompt =
          approved.length > 0
            ? `CHECKMARKED DESIGN TIMELINE REFERENCES:\n${approved
                .map((c, i) => `@Ref${i + 1} [${c.viewSlot}] (${c.imageUrl})`)
                .join('\n')}\n\n${base}`
            : base;
        return jsonResult({ characterId, name: ch.name, approvedRefCount: approved.length, prompt });
      }
    );

    server.registerTool(
      'generate_character_sheet',
      {
        title: 'Lock & Generate Reference Sheet (Full GPT Image Params)',
        description:
          'Generate and save a final canonical character reference sheet using all GPT Image params. Automatically attaches all checkmarked (✓) concept views via /v1/images/edits when useApprovedEvidenceImages is true, records the evidence trail, and locks the character.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          prompt: z.string().min(10),
          useApprovedEvidenceImages: z
            .boolean()
            .default(true)
            .describe('Automatically attach all ✓ checkmarked concept view images via /v1/images/edits'),
          ...gptImageParamFields,
          size: z.enum(['auto', '1536x1024', '1024x1024', '1024x1536']).default('1536x1024'),
        },
      },
      async (args) => {
        const ch = ctx.db.listRosterCharacters().find((r) => r.id === args.actorId);
        const name = ch?.name ?? args.actorId;
        const approvedPaths = args.useApprovedEvidenceImages
          ? ctx.db
              .listCharacterConcepts(args.actorId)
              .filter((c) => c.approved)
              .map((c) => c.filePath)
          : [];
        const referenceImagePaths = [...approvedPaths, ...(args.referenceImagePaths ?? [])];
        try {
          const sheet = await generateCharacterSheetViaOpenAI(ctx.db, {
            ...args,
            name,
            referenceImagePaths,
          });
          ctx.db.recordSheetEvidence(sheet.id, args.actorId);
          ctx.db.setCharacterLocked(args.shotId, args.actorId, true);
          ctx.db.setRosterSheetAndLock(args.actorId, sheet.imageUrl);
          return jsonResult({
            ok: true,
            attachedEvidenceCount: referenceImagePaths.length,
            sheet,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'gpt_image_generate_or_edit',
      {
        title: 'GPT Image Generate / Edit / Inpaint (All Features)',
        description:
          'Direct access to every GPT Image API feature: batch generation (n=1..10), transparent PNG cutouts, webp/jpeg compression, moderation=low, multi-image reference edits (/v1/images/edits) with input_fidelity=high, and alpha mask inpainting. Saves outputs to assets/characters/.',
        inputSchema: {
          prompt: z.string().min(5),
          filePrefix: z.string().default('gptimg'),
          n: z.number().int().min(1).max(10).default(1),
          ...gptImageParamFields,
        },
      },
      async (args) => {
        try {
          const { buffers, ext, endpoint } = await callGptImageApi(args);
          const dir = getCharactersAssetDir();
          const slug = args.filePrefix.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
          const files: Array<{ filePath: string; url: string }> = [];
          buffers.forEach((buf, idx) => {
            const name = `${slug}-${Date.now()}-${idx + 1}.${ext}`;
            const filePath = path.join(dir, name);
            fs.writeFileSync(filePath, buf);
            files.push({ filePath, url: `/assets/characters/${name}` });
          });
          return jsonResult({ ok: true, endpoint, model: args.model, count: files.length, files });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
