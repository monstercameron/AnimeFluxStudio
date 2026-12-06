import crypto from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { assetFormat, type GalleryItem } from '../src/core/gallery';
import { createLogger } from './logger';

const execFileAsync = promisify(execFile);
const log = createLogger('gallery');

const roots = ['assets', 'exports'];
const THUMB_CACHE_DIR = path.resolve('.cache', 'video-thumbs');
const THUMB_WIDTH = 480;

/** Deduplicates concurrent thumbnail extractions for the same cache key. */
const inFlightThumbs = new Map<string, Promise<string | null>>();

function thumbCacheKey(relPath: string, mtimeMs: number, size: number): string {
  return crypto
    .createHash('sha1')
    .update(`${relPath}:${Math.floor(mtimeMs)}:${size}`)
    .digest('hex');
}

async function resolveSafeStudioFile(rawUrlPath: string): Promise<{ fullPath: string; relPath: string; format: ReturnType<typeof assetFormat> } | null> {
  const parts = decodeURIComponent(rawUrlPath.split('?')[0]).replace(/^\//, '').split('/');
  const [root, ...rest] = parts;
  const format = assetFormat(rest.at(-1) ?? '');
  if (!roots.includes(root) || !format || rest.some((part) => !part || part.startsWith('.') || /[\\:\0]/.test(part))) {
    return null;
  }
  const base = path.resolve(root);
  const fullPath = await fs.realpath(path.join(base, ...rest));
  const relFromRoot = path.relative(base, fullPath);
  if (relFromRoot.startsWith('..' + path.sep) || relFromRoot === '..' || path.isAbsolute(relFromRoot)) {
    return null;
  }
  const relPath = [root, ...rest].join('/');
  return { fullPath, relPath, format };
}

async function extractVideoThumb(videoPath: string, outPath: string): Promise<boolean> {
  await fs.mkdir(THUMB_CACHE_DIR, { recursive: true });
  const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp.jpg`;
  const runFfmpeg = async (seekSec: string) => {
    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        seekSec,
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-vf',
        `scale=${THUMB_WIDTH}:-2:flags=fast_bilinear`,
        '-q:v',
        '4',
        tmpPath,
      ],
      { timeout: 15_000, windowsHide: true }
    );
  };

  try {
    try {
      await runFfmpeg('0.15');
    } catch {
      await runFfmpeg('0');
    }
    const st = await fs.stat(tmpPath).catch(() => null);
    if (!st || st.size === 0) {
      // Very short clip where 0.15s was past EOF: retry at 0
      await runFfmpeg('0');
    }
    await fs.rename(tmpPath, outPath);
    return true;
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    log.warn('thumb.extract.failed', { video: path.basename(videoPath) }, err);
    return false;
  }
}

/** Returns path to the cached JPEG thumbnail for a video file, generating it once if missing. */
export async function ensureVideoThumb(videoFullPath: string, relPath: string, mtimeMs: number, size: number): Promise<string | null> {
  const key = thumbCacheKey(relPath, mtimeMs, size);
  const cachedPath = path.join(THUMB_CACHE_DIR, `${key}.jpg`);

  try {
    const st = await fs.stat(cachedPath);
    if (st.size > 0) return cachedPath;
  } catch {
    // not cached yet
  }

  let pending = inFlightThumbs.get(key);
  if (!pending) {
    pending = extractVideoThumb(videoFullPath, cachedPath)
      .then((ok) => (ok ? cachedPath : null))
      .finally(() => {
        inFlightThumbs.delete(key);
      });
    inFlightThumbs.set(key, pending);
  }
  return pending;
}

/** Lightweight background pre-warmer (max 2 concurrent ffmpeg jobs) so video gallery scrolling is instant. */
let prewarmRunning = false;
const prewarmQueue: Array<{ fullPath: string; relPath: string; mtimeMs: number; size: number }> = [];

function schedulePrewarm(entries: Array<{ fullPath: string; relPath: string; mtimeMs: number; size: number }>) {
  if (entries.length === 0) return;
  const queued = new Set(prewarmQueue.map((e) => e.relPath));
  for (const e of entries) {
    if (!queued.has(e.relPath)) prewarmQueue.push(e);
  }
  if (prewarmRunning) return;
  prewarmRunning = true;

  const workers = [0, 1].map(async () => {
    while (prewarmQueue.length > 0) {
      const next = prewarmQueue.shift();
      if (!next) break;
      await ensureVideoThumb(next.fullPath, next.relPath, next.mtimeMs, next.size).catch(() => {});
    }
  });
  void Promise.all(workers).finally(() => {
    prewarmRunning = false;
  });
}

export async function scanStudioGallery() {
  const items: Omit<GalleryItem, 'file'>[] = [];
  const toPrewarm: Array<{ fullPath: string; relPath: string; mtimeMs: number; size: number }> = [];
  let skipped = 0;

  async function walk(relative: string) {
    try {
      for (const entry of await fs.readdir(relative, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const child = relative + '/' + entry.name;
        if (entry.isDirectory()) await walk(child);
        if (!entry.isFile()) continue;
        const format = assetFormat(entry.name);
        if (!format) continue;
        try {
          const stat = await fs.stat(child);
          const encoded = child.split('/').map(encodeURIComponent).join('/');
          const v = Math.floor(stat.mtimeMs);
          const item: Omit<GalleryItem, 'file'> = {
            path: child,
            size: stat.size,
            modified: stat.mtimeMs,
            kind: format.kind,
            url: `/gallery-file/${encoded}?v=${v}`,
          };
          if (format.kind === 'video') {
            item.thumbUrl = `/gallery-thumb/${encoded}?v=${v}`;
            toPrewarm.push({ fullPath: path.resolve(child), relPath: child, mtimeMs: stat.mtimeMs, size: stat.size });
          }
          items.push(item);
        } catch (error) {
          skipped++;
          log.warn('scan.skipped', { path: child }, error);
        }
      }
    } catch (error) {
      if (!roots.includes(relative) || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        skipped++;
        log.warn('scan.folder.failed', { folder: relative }, error);
      }
    }
  }
  for (const root of roots) await walk(root);

  // Pre-warm newest videos first in the background without blocking scanStudioGallery()
  toPrewarm.sort((a, b) => b.mtimeMs - a.mtimeMs);
  schedulePrewarm(toPrewarm);

  return { items, skipped };
}

/** Serves cached JPEG video thumbnails (480px wide) with immutable HTTP cache headers. */
export async function serveGalleryThumb(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  try {
    const resolved = await resolveSafeStudioFile(req.url ?? '');
    if (!resolved || resolved.format?.kind !== 'video') {
      res.writeHead(404).end();
      return;
    }
    const stat = await fs.stat(resolved.fullPath);
    if (!stat.isFile()) {
      res.writeHead(404).end();
      return;
    }
    const thumbPath = await ensureVideoThumb(resolved.fullPath, resolved.relPath, stat.mtimeMs, stat.size);
    if (!thumbPath) {
      res.writeHead(404).end();
      return;
    }
    const thumbStat = await fs.stat(thumbPath);
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', thumbStat.size);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const data = await fs.readFile(thumbPath);
    res.end(data);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn('thumb.serve.failed', { path: req.url }, error);
    }
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
}

/** Only preview supported files inside the two studio media directories. */
export async function serveGalleryFile(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const requested = (req.url ?? '').split('?')[0];
  let handle;
  try {
    const resolved = await resolveSafeStudioFile(req.url ?? '');
    if (!resolved || !resolved.format) {
      log.warn('file.refused', { path: requested });
      res.writeHead(404).end();
      return;
    }
    handle = await fs.open(resolved.fullPath);
    const stat = await handle.stat();
    if (!stat.isFile()) {
      log.debug('file.notFound', { path: requested, reason: 'not a file' });
      res.writeHead(404).end();
      return;
    }
    const size = stat.size;
    let start = 0,
      end = size - 1;
    res.setHeader('Content-Type', resolved.format.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (match) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      }
      if (!match || !(match[1] || match[2]) || start > end || start >= size) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
        return;
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    res.setHeader('Content-Length', end - start + 1);
    if (req.method === 'HEAD' || !size) {
      res.end();
      return;
    }
    const stream = handle.createReadStream({ start, end });
    handle = undefined;
    res.on('close', () => stream.destroy());
    stream.on('error', (error) => {
      log.warn('file.stream.failed', { path: requested }, error);
      res.destroy();
    }).pipe(res);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') log.debug('file.notFound', { path: requested });
    else log.warn('file.serve.failed', { path: requested }, error);
    if (!res.headersSent) res.writeHead(404);
    res.end();
  } finally {
    await handle?.close();
  }
}
