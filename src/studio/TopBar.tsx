// The studio's top bar. There is one, and it is the same on every page: the studio's name, the series
// menu, the shot menu, the page tabs (StudioNav), and in the demo the mark that says it is one. Nothing
// in it appears, disappears or moves when the page changes; only the tab that is marked as current does.
//
// A page that has tools of its own keeps them on the page. The stage's saved state, undo and Export, for
// example, sit on the picture (see .picture-tools), not here.
import React from 'react';
import { DEMO_NOTICE, IS_DEMO } from '../core/demoBase';
import { href as pageHref } from './router';
import { ShotMenu } from './ShotMenu';
import { NAV_FOLDS_BELOW, StudioNav, type Page } from './StudioNav';
import { useMediaQuery } from './useMediaQuery';

interface TopBarProps {
  /** The page that is open, marked in the tabs. */
  page: Page;
  /** The series switcher, built where the list of series is kept. */
  seriesMenu?: React.ReactNode;
}

export const TopBar: React.FC<TopBarProps> = ({ page, seriesMenu }) => {
  const folded = useMediaQuery(NAV_FOLDS_BELOW);
  return (
    <header className="topbar">
      <a className="brand" href={pageHref('stage')} aria-label="Anime Bones, go to the screening room">
        <i className="brand-mark" aria-hidden="true" />
        Anime Bones
      </a>
      {seriesMenu}
      <ShotMenu />
      <StudioNav page={page} folded={folded} />
      {IS_DEMO && (
        <div className="topbar-end">
          <span className="demo-chip" title={DEMO_NOTICE}>
            Read-only demo
          </span>
        </div>
      )}
    </header>
  );
};
