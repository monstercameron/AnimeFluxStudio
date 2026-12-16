import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBinClipLabel, shortBackendName } from '../../src/core/binLabel';

test('shortBackendName maps known video backends to concise labels', () => {
  assert.equal(shortBackendName('seedance-2.5-us'), 'Seedance 2.5');
  assert.equal(shortBackendName('seedance-2.5-flash'), 'Seedance 2.5 Flash');
  assert.equal(shortBackendName('minimax-h3-local'), 'MiniMax H3');
  assert.equal(shortBackendName('custom-video-model'), 'Custom Video Model');
});

test('formatBinClipLabel turns raw render filenames in single-shot scenes into model + take badge + res/duration', () => {
  const res = formatBinClipLabel(
    {
      path: 'exports/samurai-duel-60s/render-seedance-2.5-us-1796552770595.mp4',
      modified: 1796552770595,
      origin: {
        shotId: 'samurai-duel-60s',
        shotTitle: 'Twin Samurai Duel — 60s @ 15fps Action',
        what: 'Anime take',
        model: 'Seedance 2.5',
        detail: '720p, 15 seconds, $0.85',
        createdAt: 1796552770595,
      },
    },
    { takeIndex: 6, takeCount: 6, multiShotGroup: false }
  );
  assert.equal(res.label, 'Seedance 2.5');
  assert.equal(res.badge, '#6');
  assert.equal(res.meta, '720p · 15s');
});

test('formatBinClipLabel shows shot title in multi-shot scene groups with non-truncating take badge', () => {
  const res = formatBinClipLabel(
    {
      path: 'exports/shot-c4c0fabd/render-seedance-2.5-us-1796550973155.mp4',
      modified: 1796550973155,
      origin: {
        shotId: 'shot-c4c0fabd',
        shotTitle: 'Arrival',
        what: 'Anime take',
        model: 'Seedance 2.5',
        detail: '720p, 15 seconds, $0.85',
        createdAt: 1796550973155,
      },
    },
    { takeIndex: 2, takeCount: 3, multiShotGroup: true }
  );
  assert.equal(res.label, 'Arrival');
  assert.equal(res.badge, '#2');
  assert.equal(res.meta, 'Seedance 2.5 · 720p · 15s');
});

test('formatBinClipLabel distinguishes moved render files with short backend name and 4-digit timestamp badge', () => {
  const a = formatBinClipLabel({
    path: 'assets/edit-media/moved/render-seedance-2.5-us-1796550973155-mv.mp4',
    modified: 1796550973155,
  });
  const b = formatBinClipLabel({
    path: 'assets/edit-media/moved/render-seedance-2.5-us-1796550299732-mv.mp4',
    modified: 1796550299732,
  });
  assert.equal(a.label, 'Seedance 2.5');
  assert.equal(a.badge, '#3155');
  assert.equal(a.meta, 'mv · moved');
  assert.equal(b.badge, '#9732');
  assert.notEqual(a.badge, b.badge);
});

test('formatBinClipLabel keeps hand-named videos readable without extension', () => {
  const res = formatBinClipLabel({
    path: 'assets/edit-media/spliced/gate-11-dawn-hold-f.mp4',
    modified: 1796550973155,
  });
  assert.equal(res.label, 'gate-11-dawn-hold-f');
  assert.equal(res.badge, undefined);
  assert.equal(res.meta, 'spliced');
});
