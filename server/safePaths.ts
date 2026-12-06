// Checks on paths and addresses that arrive from a caller (the page or an MCP client).
// A model that has read untrusted text can be steered into naming any file or host, so anything the studio
// reads from disk and sends to a service, or any address it sends data or a key to, goes through here first.
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

/** Folders whose files may be read on a caller's say-so: the studio library, plus any the owner adds. */
export function mediaRoots(): string[] {
  const extra = (process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS ?? '')
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
  return [path.resolve(process.cwd(), 'assets'), path.resolve(process.cwd(), 'exports'), ...extra.map((p) => path.resolve(p))];
}

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * Resolves a caller-named media file and refuses anything outside the studio library.
 * Takes an absolute path or one relative to the project folder. Links are followed before the check,
 * so a link inside the library that points outside it is refused too. Returns the real absolute path.
 */
export function studioMediaPath(input: string, what = 'File'): string {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new Error(`${what}: no path given.`);
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(process.cwd(), input));
  } catch {
    throw new Error(`${what} not found: ${input}`);
  }
  if (!fs.statSync(real).isFile()) throw new Error(`${what} is not a file: ${input}`);
  for (const root of mediaRoots()) {
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      continue;
    }
    if (inside(realRoot, real)) return real;
  }
  throw new Error(
    `${what} must be inside the studio's assets or exports folder. Copy it there first, or add its folder to ANIME_BONES_EXTRA_MEDIA_ROOTS.`
  );
}

/** Like studioMediaPath, for an optional path: empty or missing gives undefined. */
export function optionalStudioMediaPath(input: string | null | undefined, what = 'File'): string | undefined {
  return input && input.trim() ? studioMediaPath(input, what) : undefined;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Accepts a caller-named address only if it points at this computer (localhost, 127.0.0.1 or ::1).
 * Use it for local engines such as ComfyUI or a local speech server, where the studio sends files or text.
 * An address the owner set in the environment is trusted and does not need this check.
 */
export function loopbackUrl(input: string, what = 'Address'): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error(`${what} is not a valid address.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${what} must start with http:// or https://.`);
  if (!LOOPBACK.has(url.hostname.toLowerCase())) {
    throw new Error(`${what} must point at this computer (localhost or 127.0.0.1). Set it in the environment to use another host.`);
  }
  return input.replace(/\/+$/, '');
}

/** True when both addresses have the same scheme, host and port. An unreadable address is never the same. */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** True for an https address whose host is `domain` or a subdomain of it. */
export function isHttpsHostUnder(input: string, domains: readonly string[]): boolean {
  try {
    const url = new URL(input);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && domains.some((d) => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

/** True for an address on this computer or a private network (IPv4 or IPv6), or one that cannot be read. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  const kind = net.isIP(ip);
  if (kind === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    );
  }
  if (kind === 6) {
    if (ip === '::' || ip === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (mapped) return isPrivateAddress(mapped[1]);
    // fc00::/7 unique local, fe80::/10 link local, ff00::/8 multicast, ::ffff:0:0/96 written in hex
    return /^(f[cd]|fe[89ab]|ff)/.test(ip) || ip.startsWith('::ffff:');
  }
  return true;
}

type Lookup = (hostname: string) => Promise<Array<{ address: string }>>;
const systemLookup: Lookup = (hostname) => dns.lookup(hostname, { all: true });

/**
 * Fetches a file from an address a service gave back (a generated picture or video), and refuses to be
 * sent anywhere but the public internet over https. The host name is resolved and every address it has
 * must be public; redirects are followed by hand, at most `maxRedirects` times, with the same check each time.
 * No key or other header is sent. `deps` exists so tests can stand in for the network.
 */
export async function fetchPublicHttps(
  input: string,
  options: { maxRedirects?: number; signal?: AbortSignal } = {},
  deps: { fetch?: typeof fetch; lookup?: Lookup } = {}
): Promise<Response> {
  const doFetch = deps.fetch ?? fetch;
  const lookup = deps.lookup ?? systemLookup;
  let current = input;
  for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop++) {
    let url: URL;
    try {
      url = new URL(current);
    } catch {
      throw new Error('The service returned an address the studio cannot read.');
    }
    if (url.protocol !== 'https:') throw new Error('The service returned an address that is not https.');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = net.isIP(host) ? [{ address: host }] : await lookup(host).catch(() => []);
    if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
      throw new Error('The service returned an address on this computer or a private network. The studio will not fetch it.');
    }
    const res = await doFetch(url, { redirect: 'manual', signal: options.signal });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) return res;
    current = new URL(next, url).href;
  }
  throw new Error('The service redirected the download too many times.');
}
