import type { ReactNode } from 'react';

const pages = {
  shots: 'Shot studio', cast: 'Cast', story: 'Writers’ room',
  locations: 'Locations', props: 'Props', gallery: 'Gallery', editor:'Video editor', settings: 'Settings',
} as const;
export type Page = keyof typeof pages;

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
