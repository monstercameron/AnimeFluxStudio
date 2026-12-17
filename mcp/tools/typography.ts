import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  CURATED_ANIME_FONTS,
  installGoogleFont,
  installGoogleFontInput,
  listInstalledFonts,
  searchGoogleFonts,
  searchGoogleFontsInput,
} from '../../server/fonts';
import { createTitleCard, createTitleCardInput } from '../../server/titleCards';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

function jsonWithPreview(
  data: Record<string, unknown>,
  previewBase64: string,
  mimeType: 'image/jpeg' | 'image/png'
): CallToolResult {
  return {
    content: [
      { type: 'text', text: JSON.stringify(data, null, 2) },
      { type: 'image', mimeType, data: previewBase64 },
    ],
  };
}

export const typographyModule: McpToolModule = {
  name: 'typography-and-titles',
  description:
    'Live 1,700+ Google Fonts database (zero API key), local TrueType (.ttf) installer for FFmpeg libass & title cards, installed font inspector, and broadcast 1920x1080 RGBA anime title card / chyron / vertical Japanese title generator.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'search_google_fonts',
      {
        title: 'Search Google Fonts Database (1,700+ Fonts)',
        description:
          'Search the live Google Fonts database (1,700+ free open-source fonts, cached locally for 7 days, zero API key) plus 20 hand-picked anime & thriller recommendations. Filter by name, category (serif/sans-serif/display/handwriting/monospace), script subset (e.g. "japanese", "latin"), or anime production tag ("japanese_mincho", "japanese_brush", "thriller_tactical", "cyber_hud", "prestige_serif", "action_impact").',
        inputSchema: {
          query: searchGoogleFontsInput.shape.query,
          category: searchGoogleFontsInput.shape.category,
          subset: searchGoogleFontsInput.shape.subset,
          animeTag: searchGoogleFontsInput.shape.animeTag,
          curatedOnly: searchGoogleFontsInput.shape.curatedOnly,
          limit: searchGoogleFontsInput.shape.limit,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const result = await searchGoogleFonts(args);
          return jsonResult({
            ...result,
            curatedCount: CURATED_ANIME_FONTS.length,
            tip: 'Call install_google_font({ family }) to download .ttf files into assets/fonts/ for FFmpeg ASS layers and broadcast title cards.',
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'install_google_font',
      {
        title: 'Install Google Font (.ttf) Into Studio Library',
        description:
          'Download a Google Font’s TrueType (.ttf) files directly into assets/fonts/ (no API key required). Installed fonts automatically become available to native ASS title/subtitle layers (via libass fontsdir) and broadcast PNG title cards.',
        inputSchema: {
          family: installGoogleFontInput.shape.family,
          weights: installGoogleFontInput.shape.weights,
          force: installGoogleFontInput.shape.force,
        },
      },
      async (args) => {
        try {
          const res = await installGoogleFont(args);
          return jsonResult({
            ok: true,
            cached: res.cached,
            font: res.installed,
            nextStep: `Use fontFamily: "${res.installed.family}" in title/subtitle layers or create_title_card.`,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'list_installed_fonts',
      {
        title: 'List Installed Studio Fonts',
        description:
          'List all Google Fonts and custom .ttf/.otf fonts currently installed in assets/fonts/ and immediately ready for offline FFmpeg ASS rendering and title card generation.',
        inputSchema: {},
        annotations: readOnly,
      },
      async () => {
        try {
          const fonts = await listInstalledFonts();
          return jsonResult({
            count: fonts.length,
            fontsDir: 'assets/fonts',
            fonts,
            tip: fonts.length === 0
              ? 'No local fonts installed yet. Call search_google_fonts({ curatedOnly: true }) and install_google_font({ family }) to add anime/thriller fonts.'
              : undefined,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'create_title_card',
      {
        title: 'Generate Broadcast Anime Title Card / Chyron PNG',
        description:
          'Render a crisp 1920x1080 transparent RGBA PNG title card using real Google Font .ttf outlines (auto-installing any requested Google Font into assets/fonts/). Supports horizontal episode titles, authentic Japanese vertical tategaki titles, thriller location/time chyrons, anime character intro plates, act eyecatches, and end cards. Returns the studio asset path, optional direct sequence timeline placement, uniform precision metadata, AND an inline preview image for instant visual QA.',
        inputSchema: {
          template: createTitleCardInput.shape.template,
          title: createTitleCardInput.shape.title,
          subtitle: createTitleCardInput.shape.subtitle,
          kicker: createTitleCardInput.shape.kicker,
          fontFamily: createTitleCardInput.shape.fontFamily,
          subtitleFontFamily: createTitleCardInput.shape.subtitleFontFamily,
          primaryColor: createTitleCardInput.shape.primaryColor,
          accentColor: createTitleCardInput.shape.accentColor,
          backgroundOpacity: createTitleCardInput.shape.backgroundOpacity,
          align: createTitleCardInput.shape.align,
          width: createTitleCardInput.shape.width,
          height: createTitleCardInput.shape.height,
          fileName: createTitleCardInput.shape.fileName,
          autoInstallFont: createTitleCardInput.shape.autoInstallFont,
          placeInSequence: createTitleCardInput.shape.placeInSequence,
        },
      },
      async (args) => {
        try {
          const res = await createTitleCard(ctx.db.raw, args);
          const { previewBase64, previewMimeType, ...meta } = res;
          return jsonWithPreview(meta, previewBase64, previewMimeType);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
