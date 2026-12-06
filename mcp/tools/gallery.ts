import { z } from 'zod';
import { findInGallery, GalleryError, setGalleryNote } from '../../server/galleryCatalog';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

/**
 * The Gallery: every picture, video, sound and text file the studio has made or been given, with
 * where each came from and what people have said about it. Agents can look through it the way the
 * page does, and rate, note and tag files so the person sees the same marks.
 */
export const galleryModule: McpToolModule = {
  name: 'gallery',
  register(server, { db }) {
    server.registerTool(
      'list_gallery',
      {
        title: 'List Gallery',
        description:
          'Look through the studio Gallery, newest first by default. Each item has its path, kind (image, video, audio, text), `origin` (what it is, its character, shot and series, the model and prompt that made it) and `notes` (rating 1-5, note, tags) when anyone has rated or noted it. Only this connection’s series unless `allSeries`. Stills pulled from takes and other by-products are left out unless `includeWorking`.',
        inputSchema: {
          kind: z.enum(['image', 'video', 'audio', 'text']).optional(),
          minRating: z.number().int().min(1).max(5).optional().describe('Only files rated at least this many stars'),
          characterId: z.string().optional(),
          tag: z.string().optional(),
          text: z.string().optional().describe('Matched against the path, title, character, prompt, note and tags'),
          allSeries: z.boolean().optional(),
          includeWorking: z.boolean().optional(),
          sort: z.enum(['newest', 'oldest', 'rating', 'name']).optional(),
          limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
        },
      },
      async (args) => jsonResult(await findInGallery(db.raw, args))
    );

    server.registerTool(
      'annotate_gallery_item',
      {
        title: 'Rate, Note or Tag a Gallery File',
        description:
          'Rate a Gallery file (1-5 stars, 0 clears), write its note, or replace its tags. Name the file by the `path` list_gallery gives. Only the fields given change. The person sees the marks on the Gallery page straight away.',
        inputSchema: {
          path: z.string().min(1),
          rating: z.number().int().min(0).max(5).optional(),
          note: z.string().max(4000).optional().describe('Replaces the note; an empty string clears it'),
          tags: z.array(z.string()).max(24).optional().describe('Replaces the tags: short lowercase words, up to 12'),
        },
      },
      async ({ path, ...patch }) => {
        try {
          return jsonResult({ ok: true, path, notes: setGalleryNote(db.raw, path, patch) });
        } catch (err) {
          return errorResult(err instanceof GalleryError || err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
