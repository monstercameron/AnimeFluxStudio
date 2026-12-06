import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_IDS, isPagePath, legacyHashHref, parseRoute, resolveHref } from '../../src/core/route.ts';
import { episodeReviewPath } from '../../src/core/reviewLink.ts';

test('the root opens the stage with no segments', () => {
  const route = parseRoute('/');
  assert.equal(route.page, 'stage');
  assert.deepEqual(route.segments, []);
  assert.equal(route.href, '/stage');
});

test('every page id opens its own page', () => {
  for (const id of PAGE_IDS) {
    const route = parseRoute('/' + id);
    assert.equal(route.page, id);
    assert.equal(route.href, '/' + id);
  }
});

test('old names still open their pages', () => {
  const scene = parseRoute('/scene/x');
  assert.equal(scene.page, 'scenes');
  assert.deepEqual(scene.segments, ['x']);
  assert.equal(scene.href, '/scenes/x');
  assert.equal(parseRoute('/voice').page, 'voices');
  assert.equal(parseRoute('/audio').page, 'sound');
  assert.equal(parseRoute('/characters').page, 'cast');
});

test('an unknown path opens the stage with no segments', () => {
  const route = parseRoute('/no-such-page/abc');
  assert.equal(route.page, 'stage');
  assert.deepEqual(route.segments, []);
  assert.equal(route.href, '/stage');
});

test('page names are matched without regard to case', () => {
  assert.equal(parseRoute('/Cast').page, 'cast');
});

test('segments are decoded, and the href encodes them again', () => {
  const route = parseRoute('/scenes/a%20b%2Fc');
  assert.deepEqual(route.segments, ['a b/c']);
  assert.equal(route.href, '/scenes/a%20b%2Fc');
});

test('section is the page and its parts without the query', () => {
  const route = parseRoute('/story/world-bible', 'entry=abc');
  assert.equal(route.section, 'story/world-bible');
  assert.equal(parseRoute('/stage').section, 'stage');
});

test('the query survives a round trip', () => {
  const route = parseRoute('/editor', 'cut=1&frame=20');
  assert.equal(route.query.get('cut'), '1');
  assert.equal(route.query.get('frame'), '20');
  assert.equal(route.href, '/editor?cut=1&frame=20');
  assert.equal(parseRoute('/editor', '?cut=1').query.get('cut'), '1');
});

test('resolveHref accepts a bare name, a path and a hash', () => {
  assert.equal(resolveHref('cast'), '/cast');
  assert.equal(resolveHref('/cast'), '/cast');
  assert.equal(resolveHref('#cast'), '/cast');
});

test('resolveHref keeps a segment with a space and a query', () => {
  assert.equal(resolveHref('scenes/a b?x=1'), '/scenes/a%20b?x=1');
});

test('resolveHref carries the sticky series over to the target', () => {
  assert.equal(resolveHref('cast', new URLSearchParams('series=s1&cut=9')), '/cast?series=s1');
});

test('resolveHref does not duplicate the series', () => {
  assert.equal(resolveHref('cast?series=s1', new URLSearchParams('series=s1')), '/cast?series=s1');
});

test('resolveHref lets the target set a different series', () => {
  assert.equal(resolveHref('cast?series=s2', new URLSearchParams('series=s1')), '/cast?series=s2');
});

test('legacyHashHref turns an old editor link into a path, keeping the series', () => {
  assert.equal(legacyHashHref('#editor?cut=1&frame=20', '?series=s1'), '/editor?series=s1&cut=1&frame=20');
});

test('legacyHashHref turns an old page link into a path', () => {
  assert.equal(legacyHashHref('#cast'), '/cast');
});

test('legacyHashHref returns null for an empty hash or a hash that is not a page', () => {
  assert.equal(legacyHashHref(''), null);
  assert.equal(legacyHashHref('#'), null);
  assert.equal(legacyHashHref('#not-a-page'), null);
});

test('isPagePath accepts the root and the studio pages', () => {
  assert.equal(isPagePath('/'), true);
  assert.equal(isPagePath('/cast'), true);
  assert.equal(isPagePath('/scenes/x'), true);
  assert.equal(isPagePath('/scene/x'), true);
});

test('isPagePath rejects files, media and the data API', () => {
  assert.equal(isPagePath('/assets/a.png'), false);
  assert.equal(isPagePath('/exports/x.mp4'), false);
  assert.equal(isPagePath('/trpc/x'), false);
  assert.equal(isPagePath('/src/main.tsx'), false);
  assert.equal(isPagePath('/gallery-file'), false);
});

test('episodeReviewPath gives the series, then the cut, then the frame', () => {
  assert.equal(episodeReviewPath('s1'), '/editor?series=s1');
  assert.equal(episodeReviewPath('s1', 'c1'), '/editor?series=s1&cut=c1');
  assert.equal(episodeReviewPath('s1', 'c1', 20), '/editor?series=s1&cut=c1&frame=20');
  assert.equal(episodeReviewPath('s1', undefined, 0), '/editor?series=s1&frame=0');
});
