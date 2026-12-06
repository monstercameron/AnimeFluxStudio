// The studio's addresses. Every page has a real path (/cast, /scenes/<id>, /editor?cut=<id>), so the
// browser's back button, reload and a copied link all work, and the server sees which page was asked for.
// This file is pure: it turns an address into a Route and back. src/studio/router.ts binds it to the browser.

export const PAGE_IDS = ['story', 'cast', 'scenes', 'voices', 'stage', 'sound', 'shots', 'editor', 'queue', 'gallery', 'settings'] as const;
export type PageId = (typeof PAGE_IDS)[number];

/** The page shown at "/" and for any address the studio does not know. */
export const HOME_PAGE: PageId = 'stage';

/** Older or looser names for a page that still open it. */
const ALIASES: Record<string, PageId> = { scene: 'scenes', voice: 'voices', audio: 'sound', characters: 'cast', shotlist: 'shots', 'shot-list': 'shots', breakdown: 'shots' };

/** Query values that belong to the window, not the page, and so survive moving between pages. */
export const STICKY_PARAMS = ['series'] as const;

export interface Route {
  /** The page to show. */
  page: PageId;
  /** Path parts after the page, decoded: /scenes/abc gives ['abc'], /story/world-bible gives ['world-bible']. */
  segments: string[];
  /** The page and its parts as written, lower-cased page first: 'story/world-bible'. Useful for section checks. */
  section: string;
  /** Everything after the "?". */
  query: URLSearchParams;
  /** The canonical address of this route: path plus query, starting with "/". */
  href: string;
}

const isPage = (name: string): name is PageId => (PAGE_IDS as readonly string[]).includes(name);

/** The page a first path part names, or null if it names none. */
export function pageNamed(name: string): PageId | null {
  const key = name.toLowerCase();
  return isPage(key) ? key : (ALIASES[key] ?? null);
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Reads a path ("/scenes/abc") and a query ("?cut=1" or "cut=1") into a Route. Unknown paths open the home page. */
export function parseRoute(pathname: string, search = ''): Route {
  const parts = pathname.split('/').filter(Boolean).map(decode);
  const page = parts.length ? pageNamed(parts[0]) : HOME_PAGE;
  const query = new URLSearchParams(search);
  if (!page) return makeRoute(HOME_PAGE, [], query);
  return makeRoute(page, parts.slice(1), query);
}

function makeRoute(page: PageId, segments: string[], query: URLSearchParams): Route {
  const path = '/' + [page, ...segments.map(encodeURIComponent)].join('/');
  const text = query.toString();
  return { page, segments, section: [page, ...segments].join('/'), query, href: path + (text ? '?' + text : '') };
}

/**
 * Turns what a caller wants to open into a canonical address.
 * Accepts 'cast', '/cast', '#cast', 'scenes/abc?x=1' and full paths alike, so call sites can stay short.
 * `keep` is the current query: its sticky values (the series) are carried over unless the target sets them.
 */
export function resolveHref(to: string, keep?: URLSearchParams): string {
  const clean = to.replace(/^[#/]+/, '');
  const at = clean.indexOf('?');
  const path = at < 0 ? clean : clean.slice(0, at);
  const route = parseRoute('/' + path, at < 0 ? '' : clean.slice(at + 1));
  const query = new URLSearchParams();
  for (const name of STICKY_PARAMS) {
    const value = keep?.get(name);
    if (value && !route.query.has(name)) query.set(name, value);
  }
  for (const [name, value] of route.query) query.append(name, value);
  return makeRoute(route.page, route.segments, query).href;
}

/**
 * The path address for an old hash link such as "#editor?cut=1", or null if the hash is not a page link.
 * Links shared before the studio had real paths keep working through this.
 */
export function legacyHashHref(hash: string, search = ''): string | null {
  const clean = hash.replace(/^#\/?/, '');
  if (!clean) return null;
  const first = clean.split(/[/?]/)[0];
  if (!pageNamed(first)) return null;
  return resolveHref(clean, new URLSearchParams(search));
}

/** True when a path is one of the studio's pages (and not a file, an asset or the data API). */
export function isPagePath(pathname: string): boolean {
  const first = pathname.split('/').filter(Boolean)[0];
  return first === undefined || pageNamed(decode(first)) !== null;
}
