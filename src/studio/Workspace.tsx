import type { ReactNode } from 'react';
import { currentRoute, href as pageHref } from './router';

const pages = {
  shots: 'Shot studio', cast: 'Cast', story: 'Writers’ room',
  locations: 'Locations', props: 'Props', gallery: 'Gallery', editor:'Video editor', settings: 'Settings',
} as const;
export type Page = keyof typeof pages;

export function currentPage(): Page {
  // The section is the page and its parts without the query; the router maps 'characters' to 'cast'
  const section = currentRoute().section.toLowerCase();
  if (['story/world-bible', 'story/backstories', 'story/timeline', 'story/graph', 'story/plot-devices'].includes(section)) return 'story';
  return Object.hasOwn(pages, section) ? section as Page : 'shots';
}

export function StudioHeader({ active }: { active: Page }) {
  return <header className="topbar studio-header">
    <span className="brand"><i className="film-mark" aria-hidden="true" />Anime Bones</span>
    <nav className="seg studio-nav" aria-label="Studio workspaces">
      {Object.entries(pages).map(([id, label]) => <a key={id} href={pageHref(id)}
        aria-current={id === active ? 'page' : undefined}>{label}</a>)}
    </nav>
  </header>;
}

export function Workspace({ title, actions, children, hidden, wide = false }: {
  title: Page; actions?: ReactNode; children: ReactNode; hidden?: boolean; wide?: boolean;
}) {
  return <section className={`workspace workspace-${title.toLowerCase()}${wide ? ' workspace-wide' : ''}`}
    hidden={hidden} aria-label={`${pages[title]} workspace`}>
    <div className="workspace-inner">
      <header className="workspace-heading"><h1>{pages[title]}</h1>{actions}</header>
      {children}
    </div>
  </section>;
}
