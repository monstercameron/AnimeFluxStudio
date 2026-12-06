import './localEnv';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { createHTTPHandler } from '@trpc/server/adapters/standalone';
import { getAudioAssetDir } from './audioEngine';
import { getCharactersAssetDir } from './characterCreator';
import { getExportsDir } from './videoExporter';
import { AnimeBonesDB } from './db';
import { appRouter } from './trpcRouter';
import { runInSeries } from './series';
import { serveGalleryFile, serveGalleryThumb } from './gallery';
import { importClip } from './sequence';
import { activeLogLevel, createLogger, initLogs, logsDir, withLogContext } from './logger';
import type { ServerResponse } from 'node:http';

const log = createLogger('files');

/** Pipes a static file to the response; a read that fails part way is logged, not thrown. */
function streamFile(stream: fs.ReadStream, file: string, res: ServerResponse) {
  stream.on('error', (error) => log.warn('asset.stream.failed', { file }, error));
  stream.pipe(res);
}

const MAX_REQUEST_BYTES = 256 * 1024 * 1024;
const STUDIO_ROUTES = ['/trpc', '/gallery-file', '/gallery-thumb', '/edit-import', '/assets', '/exports'];

/**
 * True for the Host names the studio answers to: localhost, a name ending in .localhost, any numeric
 * address (a re-pointed name is never numeric), and names listed in Vite's server.allowedHosts.
 */
export function isTrustedHost(header: string | undefined, allowed: true | string[] | undefined): boolean {
  if (allowed === true) return true;
  if (!header) return false;
  const host = (header.startsWith('[') ? header.slice(1, header.indexOf(']')) : header.split(':')[0]).toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return true;
  return (allowed ?? []).some((name) => (name.startsWith('.') ? host === name.slice(1) || host.endsWith(name) : host === name));
}

export function animeBonesSqlitePlugin(): Plugin {
  return {
    name: 'anime-bones-trpc-sqlite',
    configureServer(server) {
      const db = new AnimeBonesDB(process.env.ANIME_BONES_DB_PATH || undefined);
      initLogs({ dbPath: db.dbPath, source: 'server' });
      createLogger('server').info('started', { db: db.dbPath, logs: logsDir(), level: activeLogLevel() });
      // These routes are added before Vite's own host check, so they do it themselves: a web page whose
      // name has been re-pointed at this computer must not reach the database or the media folders.
      const allowed = server.config.server.allowedHosts;
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (!STUDIO_ROUTES.some((route) => url === route || url.startsWith(route + '/') || url.startsWith(route + '?'))) return next();
        if (isTrustedHost(req.headers.host, allowed)) return next();
        log.warn('request.refused', { reason: 'unknown host name', route: url.split('?')[0].split('/')[1] });
        res.statusCode = 403;
        res.end('This studio only answers on localhost. Add the host name to server.allowedHosts in vite.config.ts to use another name.');
      });
      server.middlewares.use('/gallery-file', serveGalleryFile);
      server.middlewares.use('/gallery-thumb', serveGalleryThumb);
      server.middlewares.use('/edit-import',importClip);
      const handler = createHTTPHandler({
        router: appRouter,
        createContext: () => ({ db }),
        // Pictures and recordings arrive as data URLs, so the limit is generous, but it is a limit
        maxBodySize: MAX_REQUEST_BYTES,
      });

      // The studio says which series it is working in with every request; the call runs inside it
      server.middlewares.use('/trpc', (req, res) => {
        const series = req.headers['x-series-id'];
        const seriesId = typeof series === 'string' ? series : undefined;
        withLogContext({ series: seriesId }, () => runInSeries(seriesId, () => handler(req, res)));
      });

      // Serve generated & imported character reference sheets from assets/characters/
      server.middlewares.use('/assets/characters', (req, res, next) => {
        if (!req.url) return next();
        const fileName = path.basename(decodeURIComponent(req.url.split('?')[0]));
        const fullPath = path.join(getCharactersAssetDir(), fileName);
        if (!fs.existsSync(fullPath)) {
          log.debug('asset.notFound', { folder: 'characters', file: fileName });
          res.statusCode = 404;
          res.end('Character sheet not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.setHeader(
          'Content-Type',
          ext === '.webp' ? 'image/webp' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png'
        );
        streamFile(fs.createReadStream(fullPath), fileName, res);
      });

      // Serve generated & uploaded environment background art from assets/environments/
      server.middlewares.use('/assets/environments', (req, res, next) => {
        if (!req.url) return next();
        const urlPath = decodeURIComponent(req.url.split('?')[0]);
        const fileName = path.basename(urlPath);
        // Background plates, one per camera angle: plates/<shot>/<file> (src/core/backgroundPlates.ts)
        const plate = /^\/plates\/([A-Za-z0-9_-]+)\/[^/\\]+$/.exec(urlPath);
        const fullPath = plate
          ? path.resolve(process.cwd(), 'assets', 'environments', 'plates', plate[1], fileName)
          : path.resolve(process.cwd(), 'assets', 'environments', fileName);
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          res.statusCode = 404;
          res.end('Environment image not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.setHeader(
          'Content-Type',
          ext === '.webp' ? 'image/webp' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png'
        );
        fs.createReadStream(fullPath).pipe(res);
      });

      // Serve generated & uploaded prop design sheets from assets/props/
      server.middlewares.use('/assets/props', (req, res, next) => {
        if (!req.url) return next();
        const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
        const propsRoot = path.resolve(process.cwd(), 'assets', 'props');
        const fullPath = path.resolve(propsRoot, rel);
        if (!fullPath.startsWith(propsRoot + path.sep) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          res.statusCode = 404;
          res.end('Prop image not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.setHeader(
          'Content-Type',
          ext === '.webp' ? 'image/webp' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png'
        );
        fs.createReadStream(fullPath).pipe(res);
      });

      // Serve locked character voice anchors from assets/voices/
      server.middlewares.use('/assets/voices', (req, res, next) => {
        if (!req.url) return next();
        const fileName = path.basename(decodeURIComponent(req.url.split('?')[0]));
        const fullPath = path.resolve(process.cwd(), 'assets', 'voices', fileName);
        if (!fs.existsSync(fullPath)) {
          res.statusCode = 404;
          res.end('Voice anchor not found');
          return;
        }
        res.setHeader('Content-Type', 'audio/wav');
        streamFile(fs.createReadStream(fullPath), fileName, res);
      });

      // Serve generated & imported voice lines, SFX, and music from assets/audio/
      server.middlewares.use('/assets/audio', (req, res, next) => {
        if (!req.url) return next();
        const fileName = path.basename(decodeURIComponent(req.url.split('?')[0]));
        const fullPath = path.join(getAudioAssetDir(), fileName);
        if (!fs.existsSync(fullPath)) {
          log.debug('asset.notFound', { folder: 'audio', file: fileName });
          res.statusCode = 404;
          res.end('Audio file not found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.setHeader(
          'Content-Type',
          ext === '.wav' ? 'audio/wav' : ext === '.ogg' ? 'audio/ogg' : 'audio/mpeg'
        );
        streamFile(fs.createReadStream(fullPath), fileName, res);
      });

      // Serve exported screening MP4s and generated anime MP4s from exports/<shotId>/ (with Range support for <video>)
      server.middlewares.use('/exports', (req, res, next) => {
        if (!req.url) return next();
        const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
        const root = getExportsDir();
        const fullPath = path.resolve(root, rel);
        if (!fullPath.startsWith(root + path.sep) || !fs.existsSync(fullPath)) {
          log.debug('asset.notFound', { folder: 'exports', file: rel });
          res.statusCode = 404;
          res.end('Export file not found');
          return;
        }
        const stat = fs.statSync(fullPath);
        const total = stat.size;
        const ext = path.extname(fullPath).toLowerCase();
        const sidecars:Record<string,string>={'.json':'application/json','.srt':'application/x-subrip','.vtt':'text/vtt','.csv':'text/csv'};
        const contentType = assetFormat(fullPath)?.mime ?? sidecars[ext] ?? 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Accept-Ranges', 'bytes');

        if (req.method === 'HEAD') {
          res.setHeader('Content-Length', total);
          res.statusCode = 200;
          res.end();
          return;
        }

        const range = req.headers.range;
        if (range) {
          const match = /bytes=(\d+)-(\d*)/.exec(range);
          if (match) {
            const start = Math.min(Number(match[1]), total - 1);
            const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
            res.statusCode = 206;
            res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
            res.setHeader('Content-Length', end - start + 1);
            streamFile(fs.createReadStream(fullPath, { start, end }), rel, res);
            return;
          }
        }

        res.setHeader('Content-Length', total);
        streamFile(fs.createReadStream(fullPath), rel, res);
      });
    },
  };
}
import {assetFormat} from '../src/core/gallery';
