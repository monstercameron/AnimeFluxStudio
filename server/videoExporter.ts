import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createLogger } from './logger';
import { runJob, updateJob, type JobHandle, type JobStart } from './jobs';

const log = createLogger('export');

export function getExportsDir(shotId?: string): string {
  const dir = shotId
    ? path.resolve(process.cwd(), 'exports', shotId.replace(/[^a-z0-9_-]+/gi, '_'))
    : path.resolve(process.cwd(), 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function runFfmpeg(args: string[], signal?: AbortSignal, onStderr?: (text: string) => void): Promise<string> {
  const output = args[args.length - 1];
  const startedAt = Date.now();
  log.info('ffmpeg.started', { output, argCount: args.length });
  return new Promise((resolve, reject) => {
    const child = execFile('ffmpeg', args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024, signal }, (err, stdout, stderr) => {
      const durationMs = Date.now() - startedAt;
      if (err) {
        log.error('ffmpeg.failed', err, {
          output,
          code: err.code,
          durationMs,
          stderrTail: String(stderr).split('\n').slice(-8).join('\n'),
        });
        reject(new Error(`ffmpeg failed: ${(stderr || err.message).slice(-500)}`));
      } else {
        log.info('ffmpeg.finished', { output, durationMs });
        resolve(stdout || stderr);
      }
    });
    // Lets the render queue follow ffmpeg's frame counts as they are printed
    if (onStderr) child.stderr?.on('data', (chunk: Buffer | string) => onStderr(String(chunk)));
  });
}

/**
 * runJob for ffmpeg work. If ffmpeg itself failed, the queue shows the last line it printed (usually
 * the real reason) instead of the start of its log. The error thrown is unchanged.
 */
export async function runFfmpegJob<T>(
  start: JobStart,
  work: (job: JobHandle) => Promise<T>,
  output?: (result: T) => { outputPath?: string | null; refId?: string | null }
): Promise<T> {
  let jobId = '';
  try {
    return await runJob(
      start,
      (job) => {
        jobId = job.id;
        return work(job);
      },
      output
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (jobId && message.startsWith('ffmpeg failed:')) {
      const last = message.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? '';
      updateJob(jobId, { error: `ffmpeg could not finish this: ${last}`.slice(0, 300) });
    }
    throw err;
  }
}

/** Feeds ffmpeg's "frame=  120" counts to the queue job as progress, at most every 500 ms. */
function followFrames(job: JobHandle, totalFrames: number, what: string): (text: string) => void {
  let last = 0;
  return (text) => {
    const counts = [...text.matchAll(/frame=\s*(\d+)/g)];
    if (!counts.length || Date.now() - last < 500 || totalFrames <= 0) return;
    last = Date.now();
    const frame = Number(counts[counts.length - 1][1]);
    job.progress(Math.min(0.99, frame / totalFrames), `${what}: frame ${Math.min(frame, totalFrames)} of ${totalFrames}`);
  };
}

export interface ExportBundleResult {
  bundleId: string;
  dir: string;
  guidePath: string;
  guideUrl: string;
  firstFramePath: string;
  firstFrameUrl: string;
  frameCount: number;
  fps: number;
  durationSec: number;
}

/**
 * Encodes a deterministic sequence of JPEG/PNG data-URL frames captured from the
 * Three.js Screening viewport into a crisp H.264 MP4 (24fps container holding
 * exact anime fps cadence, yuv420p, <=50MB) via FFmpeg.
 * Optionally muxes a dry dialogue audio track into guide.mp4 for native lip-sync.
 */
type ScreeningEncode = {
  shotId: string;
  passName: 'guide' | 'flat' | 'depth' | 'mask';
  fps: number;
  frames: string[]; // data:image/jpeg;base64,... or data:image/png;base64,...
  /** Voice takes to mix under the picture, each placed `offsetSec` from the first frame (negative: it began earlier). */
  dryAudio?: DryAudioTake[];
};
export interface DryAudioTake {
  path: string;
  offsetSec: number;
  volume: number;
}
const PASS_NAMES: Record<ScreeningEncode['passName'], string> = {
  guide: 'Guide video',
  flat: 'Flat colour pass',
  depth: 'Depth pass',
  mask: 'Mask pass',
};

export function encodeScreeningFramesToMp4(opts: ScreeningEncode): Promise<ExportBundleResult> {
  return runFfmpegJob(
    { service: 'ffmpeg', kind: 'guide', label: `${PASS_NAMES[opts.passName]} for shot ${opts.shotId}`, shotId: opts.shotId },
    (job) => encodeFrames(opts, job),
    (r) => ({ outputPath: r.guidePath, refId: r.bundleId })
  );
}

async function encodeFrames(opts: ScreeningEncode, job: JobHandle): Promise<ExportBundleResult> {
  if (opts.frames.length === 0) {
    log.warn('export.refused', { shotId: opts.shotId, passName: opts.passName, reason: 'no frames' });
    throw new Error('No frames provided to encode.');
  }

  const encodeStartedAt = Date.now();
  const shotDir = getExportsDir(opts.shotId);
  const bundleId = `${opts.passName}-${Date.now()}`;
  log.info('export.started', {
    shotId: opts.shotId,
    passName: opts.passName,
    bundleId,
    fps: opts.fps,
    frames: opts.frames.length,
    dryAudio: opts.dryAudio?.length ?? 0,
  });
  const tmpDir = path.join(shotDir, `.tmp-${bundleId}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  let ext = 'jpg';
  for (let i = 0; i < opts.frames.length; i++) {
    const m = opts.frames[i].match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
    if (!m) continue;
    ext = m[1].toLowerCase() === 'png' ? 'png' : 'jpg';
    const buf = Buffer.from(m[2], 'base64');
    const name = `frame_${String(i).padStart(5, '0')}.${ext}`;
    fs.writeFileSync(path.join(tmpDir, name), buf);
  }

  // Save first frame still for I2V / reference anchoring
  const firstFrameName = `${bundleId}_first.${ext}`;
  const firstFramePath = path.join(shotDir, firstFrameName);
  fs.copyFileSync(path.join(tmpDir, `frame_00000.${ext}`), firstFramePath);

  const outFileName = `${bundleId}.mp4`;
  const outPath = path.join(shotDir, outFileName);
  const inputPattern = path.join(tmpDir, `frame_%05d.${ext}`);

  const args: string[] = [
    '-y',
    '-framerate',
    String(Math.max(1, opts.fps)),
    '-i',
    inputPattern,
  ];

  // Every voice take in the part, each at its own time, mixed into one dry track
  const takes = (opts.dryAudio ?? []).filter((t) => fs.existsSync(t.path));
  const hasAudio = takes.length > 0;
  const pictureSec = opts.frames.length / Math.max(1, opts.fps);
  for (const take of takes) args.push('-i', take.path);

  // Pad to even dimensions (required by libx264 yuv420p) and pack into 24fps container
  // while preserving our stepped 15fps anime frame cadence cleanly
  args.push(
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-r',
    '24',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '20',
    '-preset',
    'veryfast',
    '-movflags',
    '+faststart'
  );

  if (hasAudio) {
    const chains = takes.map((take, i) => {
      const skip = Math.max(0, -take.offsetSec);
      const delayMs = Math.round(Math.max(0, take.offsetSec) * 1000);
      return `[${i + 1}:a]atrim=start=${skip.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${take.volume.toFixed(3)},adelay=${delayMs}|${delayMs}[a${i}]`;
    });
    // Silence fills the gaps and the picture sets the length
    const mix = `${takes.map((_, i) => `[a${i}]`).join('')}amix=inputs=${takes.length}:normalize=0:dropout_transition=0,apad,atrim=end=${pictureSec.toFixed(3)}[dry]`;
    args.push('-filter_complex', [...chains, mix].join(';'), '-map', '0:v', '-map', '[dry]', '-c:a', 'aac', '-b:a', '192k');
  }

  args.push(outPath);

  try {
    // The output runs at 24 fps while the frames come at the anime fps
    await runFfmpeg(args, undefined, followFrames(job, Math.round((opts.frames.length * 24) / Math.max(1, opts.fps)), 'Encoding'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const safeShot = opts.shotId.replace(/[^a-z0-9_-]+/gi, '_');
  log.info('export.saved', {
    shotId: opts.shotId,
    passName: opts.passName,
    bundleId,
    outputPath: outPath,
    frames: opts.frames.length,
    durationMs: Date.now() - encodeStartedAt,
  });
  return {
    bundleId,
    dir: shotDir,
    guidePath: outPath,
    guideUrl: `/exports/${safeShot}/${outFileName}`,
    firstFramePath,
    firstFrameUrl: `/exports/${safeShot}/${firstFrameName}`,
    frameCount: opts.frames.length,
    fps: opts.fps,
    durationSec: Number((opts.frames.length / Math.max(1, opts.fps)).toFixed(2)),
  };
}

/**
 * Post-paint master audio mux: strips video model's re-synthesized audio and
 * muxes back a pristine master audio track with zero video re-encoding.
 */
export function muxMasterAudioOntoVideo(videoPath: string, audioPath: string, outPath: string): Promise<string> {
  return runFfmpegJob(
    { service: 'ffmpeg', kind: 'guide', label: `Master sound onto ${path.basename(videoPath)}` },
    () => muxAudio(videoPath, audioPath, outPath),
    () => ({ outputPath: outPath })
  );
}

async function muxAudio(videoPath: string, audioPath: string, outPath: string): Promise<string> {
  await runFfmpeg([
    '-y',
    '-i',
    videoPath,
    '-i',
    audioPath,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-shortest',
    outPath,
  ]);
  log.info('export.muxed', { outputPath: outPath });
  return outPath;
}
