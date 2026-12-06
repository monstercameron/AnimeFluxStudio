// Serves docs/ the way GitHub Pages does, to check the demo before it is published:
// under a folder (http://localhost:4173/anime-bones-studio/), with 404.html for any address
// that has no file, and with byte ranges so video can be scrubbed.
//
//   npm run demo:preview                  http://localhost:4173/anime-bones-studio/
//   npm run demo:preview -- --root        http://localhost:4173/  (a site on its own domain)
//   npm run demo:preview -- --port 5000
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]) || 4173;
const base = args.includes('--root') ? '/' : '/anime-bones-studio/';
const root = path.resolve('docs');

const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json',
  md: 'text/markdown; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp',
  mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', srt: 'text/plain; charset=utf-8', vtt: 'text/vtt', txt: 'text/plain; charset=utf-8',
  woff2: 'font/woff2', glb: 'model/gltf-binary',
};

function send(req, res, file, status = 200) {
  const size = fs.statSync(file).size;
  const type = TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && status === 200 && size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(status, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(file).pipe(res);
}

http
  .createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    if (base !== '/' && pathname === '/') {
      res.writeHead(302, { location: base }).end();
      return;
    }
    const inside = pathname.startsWith(base) ? pathname.slice(base.length) : null;
    let file = inside === null ? null : path.join(root, inside);
    // Never outside docs/, whatever the address says
    if (file && file !== root && !file.startsWith(root + path.sep)) file = null;
    if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) send(req, res, file);
    else send(req, res, path.join(root, '404.html'), 404);
  })
  .listen(port, '127.0.0.1', () => console.log(`The demo is at http://localhost:${port}${base}`));
