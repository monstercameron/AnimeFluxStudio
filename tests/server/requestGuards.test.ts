// The studio's routes sit in front of Vite's own host check, so they check the Host header themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isTrustedHost } from '../../server/sqlitePlugin';

test('localhost and numeric addresses are trusted', () => {
  for (const host of ['localhost:5173', 'localhost', 'studio.localhost:5173', '127.0.0.1:5173', '192.168.1.20:5173', '[::1]:5173']) {
    assert.equal(isTrustedHost(host, undefined), true, host);
  }
});

test('a host name that could be re-pointed at this computer is refused', () => {
  for (const host of ['evil.example:5173', 'localhost.evil.example', '127.0.0.1.evil.example:5173', 'notlocalhost']) {
    assert.equal(isTrustedHost(host, undefined), false, host);
  }
});

test('a request with no Host header is refused', () => {
  assert.equal(isTrustedHost(undefined, undefined), false);
  assert.equal(isTrustedHost('', []), false);
});

test("names listed in Vite's allowedHosts are trusted, and a leading dot covers subdomains", () => {
  assert.equal(isTrustedHost('studio.example:5173', ['studio.example']), true);
  assert.equal(isTrustedHost('a.lan.example', ['.lan.example']), true);
  assert.equal(isTrustedHost('lan.example', ['.lan.example']), true);
  assert.equal(isTrustedHost('other.example', ['studio.example']), false);
});

test('allowedHosts set to true turns the check off', () => {
  assert.equal(isTrustedHost('anything.example', true), true);
});
