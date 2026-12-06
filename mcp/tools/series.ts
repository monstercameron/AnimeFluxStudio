import { z } from 'zod';
import {
  currentSeriesId,
  getActiveSeriesId,
  listSeries,
  listUniverses,
  pinProcessSeries,
  SeriesError,
  setSeriesSharing,
  setSeriesUniverse,
} from '../../server/series';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

const fail = (err: unknown) => errorResult(err instanceof SeriesError || err instanceof Error ? err.message : String(err));

/**
 * Series keep one story's cast, world bible, story and shots apart from another's. Every other
 * tool works in this connection's series; these tools say which that is and change it. Each agent
 * connection has its own, so several agents can work on several stories side by side.
 */
export const seriesModule: McpToolModule = {
  name: 'series',
  register(server, { db }) {
    server.registerTool(
      'list_series',
      {
        title: 'List Series',
        description:
          'List every series (story) in the studio. `workingSeriesId` is the one this connection works in: all other tools (cast, world bible, story, shots) read and write that series only, plus whatever its shared universe shares with it. `studioSeriesId` is the one the person has open. Call this first, then switch_series to the story the task is about.',
        inputSchema: {},
      },
      async () => {
        const working = currentSeriesId(db.raw);
        const studio = getActiveSeriesId(db.raw);
        return jsonResult({
          workingSeriesId: working,
          studioSeriesId: studio,
          series: listSeries(db.raw).map((s) => ({ ...s, working: s.id === working, openInStudio: s.id === studio })),
          universes: listUniverses(db.raw),
        });
      }
    );

    server.registerTool(
      'switch_series',
      {
        title: 'Switch Series',
        description:
          'Work in another series from now on. Only this connection moves: other agents and the studio windows stay where they are. Later calls of every tool read and write that series, and a tool that names no shot uses its shot.',
        inputSchema: { seriesId: z.string().min(1).describe('An id from list_series') },
      },
      async ({ seriesId }) => {
        try {
          pinProcessSeries(db.raw, seriesId);
          return jsonResult({ ok: true, working: listSeries(db.raw).find((s) => s.id === seriesId) });
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      'create_series',
      {
        title: 'Create Series',
        description:
          'Start a new, empty series: its own cast, world bible starter entries, story and an empty shot. This connection does not move into it; call switch_series to work in it.',
        inputSchema: { name: z.string().min(1).max(80) },
      },
      async ({ name }) => {
        try {
          return jsonResult(db.createSeries(name));
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      'set_series_universe',
      {
        title: 'Set Series Shared Universe',
        description:
          'Put a series in a shared universe (by universeId, or a new one by universeName) or take it out (neither given). Series in the same universe share cast, world bible and world timeline while both have that kind switched on; joining switches all three on.',
        inputSchema: {
          seriesId: z.string().min(1),
          universeId: z.string().min(1).optional(),
          universeName: z.string().min(1).max(80).optional(),
        },
      },
      async ({ seriesId, universeId, universeName }) => {
        try {
          setSeriesUniverse(db.raw, seriesId, universeId ? { id: universeId } : universeName ? { name: universeName } : null);
          return jsonResult(listSeries(db.raw).find((s) => s.id === seriesId));
        } catch (err) {
          return fail(err);
        }
      }
    );

    server.registerTool(
      'set_series_sharing',
      {
        title: 'Set Series Sharing',
        description:
          'Choose what a series in a shared universe shares: cast (characters, art, voices), world (world bible) and timeline (world timeline). A kind is shared between two series only when both have it on. Nothing is moved or copied.',
        inputSchema: {
          seriesId: z.string().min(1),
          cast: z.boolean().optional(),
          world: z.boolean().optional(),
          timeline: z.boolean().optional(),
        },
      },
      async ({ seriesId, ...share }) => {
        try {
          setSeriesSharing(db.raw, seriesId, share);
          return jsonResult(listSeries(db.raw).find((s) => s.id === seriesId));
        } catch (err) {
          return fail(err);
        }
      }
    );
  },
};
