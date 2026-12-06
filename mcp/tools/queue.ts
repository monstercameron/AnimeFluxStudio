import { z } from 'zod';
import { clearFinished, getJob, listQueue } from '../../server/jobs';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

/**
 * The render queue: every voice line, sound, picture, video and export handed to a service
 * (ElevenLabs, OpenAI, fal.ai, ComfyUI, the local GPU, the built-in voices, ffmpeg), from the
 * studio and from every agent connection, with its status. The person watches the same list on
 * the Queue tab.
 */
export const queueModule: McpToolModule = {
  name: 'queue',
  register(server, { db }) {
    server.registerTool(
      'list_queue',
      {
        title: 'List the Render Queue',
        description:
          'Everything the studio has handed to a service that takes a while: voice lines, sound effects, music, voice designs, pictures, videos, guide videos and exports. Running jobs first, then queued (waiting their turn, at the service or here), then finished ones newest first. Each job has service, kind, label, status (queued, running, done, failed, cancelled, interrupted), progress 0-1 when known, detail (the latest word from the service), shotId, sceneId, refId (what it made), outputPath, error and source (studio or mcp). Use it to see whether a render you started is still going, or why it failed. Every series unless `seriesOnly`.',
        inputSchema: {
          activeOnly: z.boolean().optional().describe('Only queued and running jobs'),
          seriesOnly: z.boolean().optional().describe("Only this connection's series"),
          service: z.enum(['elevenlabs', 'openai', 'fal', 'comfyui', 'local-gpu', 'windows-voice', 'local-speech', 'ffmpeg']).optional(),
          limit: z.number().int().min(1).max(500).optional().describe('Default 50'),
        },
      },
      async (args) => jsonResult(listQueue(db.raw, { ...args, limit: args.limit ?? 50 }))
    );

    server.registerTool(
      'get_job',
      {
        title: 'Get a Queue Job',
        description: 'One job from the render queue by id, with its current status, progress, detail, output and error.',
        inputSchema: { jobId: z.string().min(1) },
      },
      async ({ jobId }) => {
        const job = getJob(db.raw, jobId);
        return job ? jsonResult(job) : errorResult(`No job with the id "${jobId}".`);
      }
    );

    server.registerTool(
      'clear_finished_jobs',
      {
        title: 'Clear Finished Jobs',
        description: 'Removes finished, failed and interrupted jobs from the queue list. The files they made are kept. Queued and running jobs stay.',
        inputSchema: {},
      },
      async () => jsonResult(clearFinished(db.raw))
    );
  },
};
