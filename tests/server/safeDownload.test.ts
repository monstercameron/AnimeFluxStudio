// Downloads of generated pictures and videos: the address comes back from a service, so it is checked
// before anything is fetched. These tests stand in for the network; nothing leaves this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPublicHttps, isPrivateAddress } from '../../server/safePaths';

const PUBLIC = [{ address: '203.0.113.10' }];
const lookupTo = (table: Record<string, string[]>) => async (host: string) => (table[host] ?? []).map((address) => ({ address }));

/** A stand-in for fetch that answers from a table and records what was asked for. */
function fakeFetch(table: Record<string, { status: number; location?: string; body?: string }>) {
  const asked: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    assert.equal(init?.redirect, 'manual', 'redirects are followed by hand, never by fetch');
    const hit = table[url];
    if (!hit) return new Response('not found', { status: 404 });
    return new Response(hit.body ?? null, { status: hit.status, headers: hit.location ? { location: hit.location } : {} });
  }) as typeof fetch;
  return { impl, asked };
}

test('private, loopback and link-local addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:127.0.0.1', '[::1]']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test('public addresses are not private', () => {
  for (const ip of ['203.0.113.10', '8.8.8.8', '172.32.0.1', '172.15.255.255', '192.167.1.1', '100.63.0.1', '2001:4860:4860::8888', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('something that is not an address counts as private, so it is never fetched', () => {
  assert.equal(isPrivateAddress('not-an-ip'), true);
  assert.equal(isPrivateAddress(''), true);
});

test('a public https address is fetched once', async () => {
  const net = fakeFetch({ 'https://cdn.example/a.png': { status: 200, body: 'picture' } });
  const res = await fetchPublicHttps('https://cdn.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'cdn.example': ['203.0.113.10'] }) });
  assert.equal(await res.text(), 'picture');
  assert.deepEqual(net.asked, ['https://cdn.example/a.png']);
});

test('plain http is refused before anything is fetched', async () => {
  const net = fakeFetch({});
  await assert.rejects(fetchPublicHttps('http://cdn.example/a.png', {}, { fetch: net.impl, lookup: async () => PUBLIC }), /not https/);
  assert.deepEqual(net.asked, []);
});

test('a public name that resolves to this computer is refused', async () => {
  const net = fakeFetch({});
  await assert.rejects(
    fetchPublicHttps('https://rebound.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'rebound.example': ['127.0.0.1'] }) }),
    /private network/
  );
  assert.deepEqual(net.asked, []);
});

test('a name with one public and one private address is refused', async () => {
  const net = fakeFetch({});
  await assert.rejects(
    fetchPublicHttps('https://mixed.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'mixed.example': ['203.0.113.10', '192.168.1.5'] }) }),
    /private network/
  );
  assert.deepEqual(net.asked, []);
});

test('a name that does not resolve is refused', async () => {
  const net = fakeFetch({});
  await assert.rejects(fetchPublicHttps('https://nowhere.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({}) }), /private network/);
});

test('a numeric private address is refused without a lookup', async () => {
  const net = fakeFetch({});
  let looked = false;
  await assert.rejects(
    fetchPublicHttps('https://192.168.0.10/a.png', {}, { fetch: net.impl, lookup: async () => { looked = true; return PUBLIC; } }),
    /private network/
  );
  assert.equal(looked, false);
});

test('a redirect to another public https address is followed', async () => {
  const net = fakeFetch({
    'https://cdn.example/a.png': { status: 302, location: 'https://files.example/real.png' },
    'https://files.example/real.png': { status: 200, body: 'picture' },
  });
  const res = await fetchPublicHttps('https://cdn.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'cdn.example': ['203.0.113.10'], 'files.example': ['203.0.113.11'] }) });
  assert.equal(await res.text(), 'picture');
  assert.equal(net.asked.length, 2);
});

test('a relative redirect stays on the same host', async () => {
  const net = fakeFetch({
    'https://cdn.example/a.png': { status: 301, location: '/b.png' },
    'https://cdn.example/b.png': { status: 200, body: 'picture' },
  });
  const res = await fetchPublicHttps('https://cdn.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'cdn.example': ['203.0.113.10'] }) });
  assert.equal(res.status, 200);
});

test('a redirect to this computer is refused and never fetched', async () => {
  const net = fakeFetch({ 'https://cdn.example/a.png': { status: 302, location: 'https://127.0.0.1:5173/trpc/x' } });
  await assert.rejects(
    fetchPublicHttps('https://cdn.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'cdn.example': ['203.0.113.10'] }) }),
    /private network/
  );
  assert.deepEqual(net.asked, ['https://cdn.example/a.png']);
});

test('a redirect down to plain http is refused', async () => {
  const net = fakeFetch({ 'https://cdn.example/a.png': { status: 302, location: 'http://cdn.example/a.png' } });
  await assert.rejects(fetchPublicHttps('https://cdn.example/a.png', {}, { fetch: net.impl, lookup: lookupTo({ 'cdn.example': ['203.0.113.10'] }) }), /not https/);
});

test('a redirect loop stops after the limit', async () => {
  const net = fakeFetch({ 'https://cdn.example/a.png': { status: 302, location: 'https://cdn.example/a.png' } });
  await assert.rejects(
    fetchPublicHttps('https://cdn.example/a.png', { maxRedirects: 2 }, { fetch: net.impl, lookup: lookupTo({ 'cdn.example': ['203.0.113.10'] }) }),
    /too many times/
  );
  assert.equal(net.asked.length, 3);
});
