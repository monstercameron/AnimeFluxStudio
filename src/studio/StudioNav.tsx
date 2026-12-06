// The studio's one way between pages. Every page is under the same top bar, and that bar shows this
// component and nothing else for getting around: the same tabs, in the same order, folding into the same
// menu at the same window width whichever page is open. A page never draws a nav of its own.
import React from 'react';
import { Menu } from 'lucide-react';
import { IS_DEMO } from '../core/demoBase';
import { QueueNavCount } from './queue/QueueNavCount';
import { href as pageHref } from './router';
import { Popover } from './stage/Popover';

export type Page = 'stage' | 'cast' | 'story' | 'scenes' | 'voices' | 'sound' | 'shots' | 'queue' | 'gallery' | 'editor' | 'settings';

// In the order a series is made: story, cast, scenes and script, voices, blocking, sound, the shot list
// (what each shot will ask the video model for, and its price, read before any spend), video, then polish.
// `apart` marks the first of the utilities (Queue, Gallery, Settings), set a little away from the rest.
export const PAGES: Array<{ id: Page; label: string; apart?: boolean }> = [
  { id: 'story', label: 'Writers’ room' },
  { id: 'cast', label: 'Cast' },
  { id: 'scenes', label: 'Scenes' },
  { id: 'voices', label: 'Voices' },
  { id: 'stage', label: 'Screening' },
  { id: 'sound', label: 'Sound' },
  { id: 'shots', label: 'Shot list' },
  { id: 'editor', label: 'Video editor' },
  { id: 'queue', label: 'Queue', apart: true },
  { id: 'gallery', label: 'Gallery' },
  { id: 'settings', label: 'Settings' },
];

/**
 * The window width under which the tabs fold into a menu. One width for every page: what a page adds
 * to the top bar has to fit beside the tabs, or go somewhere else on that page. The width is the one
 * where the fullest bar (the shot menu beside the tabs, on Voices, Screening and Sound) still fits;
 * the demo's "Read-only demo" mark sits in the bar on every page, so there the fold comes a little sooner.
 */
export const NAV_FOLDS_BELOW = IS_DEMO ? '(max-width: 1360px)' : '(max-width: 1220px)';

const Links: React.FC<{ page: Page; onPick?: () => void }> = ({ page, onPick }) => (
  <>
    {PAGES.map((p) => (
      <a key={p.id} href={pageHref(p.id)} aria-current={p.id === page ? 'page' : undefined} className={p.apart ? 'nav-apart' : undefined} onClick={onPick}>
        {p.label}
        {p.id === 'queue' && <QueueNavCount />}
      </a>
    ))}
  </>
);

/** The tabs, or the same links in a menu when `folded` (the window is narrower than NAV_FOLDS_BELOW). */
export const StudioNav: React.FC<{ page: Page; folded: boolean }> = ({ page, folded }) => {
  if (!folded) {
    return (
      <nav className="nav" aria-label="Studio">
        <Links page={page} />
      </nav>
    );
  }
  const current = PAGES.find((p) => p.id === page) ?? PAGES.find((p) => p.id === 'stage')!;
  return (
    <Popover
      label="Studio pages"
      align="start"
      triggerClassName="btn btn-quiet nav-menu"
      trigger={
        <>
          <Menu size={15} /> {current.label}
          <QueueNavCount />
        </>
      }
      panelClassName="nav-panel"
    >
      {(close) => (
        <nav className="nav-list" aria-label="Studio">
          <Links page={page} onPick={close} />
        </nav>
      )}
    </Popover>
  );
};
