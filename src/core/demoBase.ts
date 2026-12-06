// Where the static demo keeps things. The demo (src/core/demo.ts) is the studio built as a static site
// that may be served from a folder (https://name.github.io/repo/), so every address and every media
// file is resolved against that folder. In the studio itself all of this is the identity.
// No imports: the server shares the files that use it.

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;

/** True in the static demo build. */
export const IS_DEMO = env?.VITE_DEMO === '1';

/**
 * The folder the site is served from, with a slash at each end: "/" for the studio, "/repo/" for a
 * project site. Read once, at load, while the address is still the site's front page (a deep link
 * arrives through 404.html, which sends the browser here first and hands over the page it wanted).
 */
export const BASE: string = IS_DEMO && typeof location !== 'undefined' ? new URL('./', location.href).pathname : '/';

export const DEMO_NOTICE = 'This is a demo: a read-only copy of a real production. Nothing is saved, sent or generated here. Run the studio on your own computer to do this.';

/** The address inside the studio for a browser path: "/repo/cast" gives "/cast". */
export function stripBase(pathname: string): string {
  if (BASE === '/' || !pathname.startsWith(BASE)) return pathname;
  return '/' + pathname.slice(BASE.length);
}

/** The browser path for an address inside the studio: "/cast" gives "/repo/cast". */
export function withBase(href: string): string {
  return BASE === '/' ? href : BASE.slice(0, -1) + href;
}

const MEDIA = 'demo/media/';
const THUMBS = 'demo/thumbs/';

/**
 * Where a media file really is. The studio serves its files at /assets, /exports, /gallery-file and
 * /gallery-thumb; the demo keeps the same files under demo/media and demo/thumbs. Anything else is
 * returned unchanged.
 */
export function mediaUrl(url: string): string {
  if (!IS_DEMO) return url;
  if (url.startsWith('/assets/') || url.startsWith('/exports/')) return BASE + MEDIA + url.slice(1);
  if (url.startsWith('/gallery-file/')) return BASE + MEDIA + url.slice('/gallery-file/'.length);
  if (url.startsWith('/gallery-thumb/')) {
    const [path, query] = url.slice('/gallery-thumb/'.length).split('?');
    return BASE + THUMBS + path + '.jpg' + (query ? '?' + query : '');
  }
  return url;
}
