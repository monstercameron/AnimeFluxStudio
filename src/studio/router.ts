// Binds the studio's routes (src/core/route.ts) to the browser: real paths through the History API.
// Pages read the address with useRoute() or currentRoute(), move with navigate(), and write links with href().
// A plain <a href="/cast"> also works: one click handler turns in-studio links into moves without a page load.
import { useSyncExternalStore } from 'react';
import { isPagePath, legacyHashHref, parseRoute, resolveHref, type Route } from '../core/route';
import { restoreDeepLink, stripBase, withBase } from '../core/demo';

const listeners = new Set<() => void>();
let cached: { key: string; route: Route } | null = null;

/** The route the address bar shows now. The same object is returned until the address changes. */
export function currentRoute(): Route {
  const key = location.pathname + location.search;
  if (!cached || cached.key !== key) cached = { key, route: parseRoute(stripBase(location.pathname), location.search) };
  return cached.route;
}

function announce() {
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` after every move between pages (links, navigate(), back and forward). Returns the undo. */
export function onRouteChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The address for a page, for use in a link: href('scenes/' + id) gives "/scenes/<id>", keeping the series. */
export function href(to: string): string {
  // The demo site may live in a folder: links carry it, and a link that already has it is not given it twice
  return withBase(resolveHref(stripBase(to), new URLSearchParams(location.search)));
}

/**
 * Opens a page. `to` may be written 'cast', '/cast' or 'editor?cut=<id>'.
 * `replace` swaps the current history entry, for a correction the back button should not return to.
 */
export function navigate(to: string, options: { replace?: boolean } = {}): void {
  const target = href(to);
  if (target === location.pathname + location.search) return;
  if (options.replace) history.replaceState(history.state, '', target);
  else history.pushState(null, '', target);
  announce();
}

/** The current route, re-read whenever the address changes. */
export function useRoute(): Route {
  return useSyncExternalStore(onRouteChange, currentRoute, currentRoute);
}

let installed = false;

/** Starts the router. Call once before the first render. */
export function installRouter(): void {
  if (installed) return;
  installed = true;
  restoreDeepLink();

  // A link from before the studio had real paths ("/#editor?cut=1") opens the same page
  const adoptHash = () => {
    const target = legacyHashHref(location.hash, location.search);
    if (!target) return false;
    history.replaceState(history.state, '', withBase(target));
    return true;
  };
  adoptHash();
  window.addEventListener('hashchange', () => {
    if (adoptHash()) announce();
  });
  window.addEventListener('popstate', announce);

  // In-studio links move without a page load; anything else is left to the browser
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    const raw = link.getAttribute('href') ?? '';
    let url: URL;
    try {
      url = new URL(raw, location.href);
    } catch {
      return;
    }
    if (url.origin !== location.origin) return;
    // An old-style "#cast" link, or a path that names a page
    const viaHash = raw.startsWith('#') ? legacyHashHref(url.hash, location.search) : null;
    if (!viaHash && (url.hash || !isPagePath(stripBase(url.pathname)))) return;
    event.preventDefault();
    navigate(viaHash ?? url.pathname + url.search);
  });
}
