import { ENVIRONMENT_PRESETS, STAGE_PROP_KINDS } from '../src/core/environments';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { defaultShotId } from '../server/series';
import { ANIME_CAMERA_STOCKPILE } from '../src/core/cameras';
import { FX_MACRO_LIBRARY } from '../src/core/fxMacros';
import { POSE_PRESETS } from '../src/core/poses';
import { getBoard } from '../server/scenes';
import type { McpContext } from './registry';

export function registerResources(server: McpServer, ctx: McpContext): void {
  server.registerResource(
    'db-stats',
    'anime-bones://stats',
    {
      title: 'SQLite Database Stats',
      description: 'Live normalized row counts and path for anime-bones.sqlite',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(ctx.db.getStats(), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'camera-presets',
    'anime-bones://cameras',
    {
      title: 'Anime Camera Stockpile',
      description: 'All 24 anime camera presets with focal lengths, Dutch roll, and prompt clauses',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(ANIME_CAMERA_STOCKPILE, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'pose-presets',
    'anime-bones://poses',
    {
      title: 'Anime Pose Presets',
      description: 'All built-in anime pose presets across Combat, Action, Power, and Acting categories',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(POSE_PRESETS, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'fx-macros',
    'anime-bones://fx-macros',
    {
      title: 'Sakuga FX Macro Library',
      description: 'All available sakuga FX macros with default durations and Seedance prompt cues',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(FX_MACRO_LIBRARY, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'shots-list',
    'anime-bones://shots',
    {
      title: 'Saved Shots',
      description: 'List of all shots stored in anime-bones.sqlite',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              defaultShotId: defaultShotId(),
              shots: ctx.db.listShots(),
            },
            null,
            2
          ),
        },
      ],
    })
  );

  server.registerResource(
    'environments',
    'anime-bones://environments',
    {
      title: 'Environment Presets & Stage Prop Kinds',
      description: 'Ready-made stages (lighting, weather, set pieces) and the set-piece kinds you can place',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify({ presets: ENVIRONMENT_PRESETS, stagePropKinds: STAGE_PROP_KINDS }, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'episode-board',
    'anime-bones://episode-board',
    {
      title: 'Episode Board',
      description: 'The scenes of every episode with their stage progress (script, voice, blocking, sound, video, cut), unplaced scenes and loose shots, for the series this connection works in',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(getBoard(ctx.db.raw), null, 2),
        },
      ],
    })
  );
}
