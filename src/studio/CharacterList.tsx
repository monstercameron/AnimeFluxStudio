import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { Portrait, type PortraitLook } from './Portrait';
import './characterList.css';

/** One row of the list: a character, or anyone who is shown the way a character is. */
export interface CharacterListItem {
  id: string;
  name: string;
  /** The second line: a role, a voice, whatever the page says about them. */
  subtitle?: string;
  /** Draws the second line a step brighter, for a row that has what the page is about (a voice, say). */
  marked?: boolean;
  /** Costume colours for the portrait of someone the cast list does not know. */
  look?: Partial<PortraitLook>;
}

export interface CharacterListProps<T extends CharacterListItem = CharacterListItem> {
  items: T[];
  selectedId: string;
  onSelect: (id: string) => void;
  /** The list's title, also its name for screen readers: "Cast", "Characters". */
  heading: string;
  /** Shown beside the heading: "8", "3 of 8 have a voice". */
  count?: React.ReactNode;
  /** The trailing slot of a row: a small mark or a word. */
  renderMeta?: (item: T) => React.ReactNode;
  /**
   * A row action, such as a bin. It shows when the row is pointed at or reached with the keyboard,
   * and takes the place of the trailing mark while it does. It is left out on touch screens and in
   * the folded list, so the page must offer the same action somewhere else as well.
   */
  renderAction?: (item: T) => React.ReactNode;
  /** When this returns something, it stands in place of the row: a question before deleting, say. */
  renderInstead?: (item: T) => React.ReactNode;
  /** A colour to ring a row's portrait with. */
  ring?: (item: T) => string | undefined;
  /** Stays under the list, also while it is folded: a button that adds to it, say. */
  footer?: React.ReactNode;
  /** Adds a box that filters the rows by name and second line. */
  searchable?: boolean;
  /** Said when there are no items at all. */
  emptyText?: string;
  /** At this window width and below, the list folds into one row that opens it. Default 860. */
  foldAt?: number;
  className?: string;
}

function useNarrow(width: number) {
  const media = `(max-width: ${width}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(media).matches);
  useEffect(() => {
    const query = window.matchMedia(media);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [media]);
  return narrow;
}

/**
 * The cast, as a list to choose one member from. Used wherever a page is about one character at a
 * time, so the same people look the same everywhere.
 *
 * In a wide window the list stands beside the page's panel. In a narrow one it folds into a single
 * row showing the chosen character; that row opens the list, and a choice closes it again.
 */
export function CharacterList<T extends CharacterListItem>({
  items,
  selectedId,
  onSelect,
  heading,
  count,
  renderMeta,
  renderAction,
  renderInstead,
  ring,
  footer,
  searchable = false,
  emptyText = 'No one here yet.',
  foldAt = 860,
  className = '',
}: CharacterListProps<T>) {
  const narrow = useNarrow(foldAt);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rootRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const current = items.find((item) => item.id === selectedId) ?? null;
  const folded = narrow && items.length > 0;

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!searchable || !q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q) || (item.subtitle ?? '').toLowerCase().includes(q));
  }, [items, search, searchable]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!narrow) setOpen(false);
  }, [narrow]);

  // Opening puts focus on the chosen row, so the arrow keys start from there
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const start =
      panel?.querySelector<HTMLElement>('.character-list-item[aria-current]') ??
      panel?.querySelector<HTMLElement>('.character-list-item') ??
      panel?.querySelector<HTMLElement>('input');
    start?.focus();
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const choose = (item: T) => {
    onSelect(item.id);
    if (folded) {
      setSearch('');
      close(true);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && folded && open) {
      e.preventDefault();
      close(true);
      return;
    }
    const target = e.target as HTMLElement;
    const onRow = target.classList.contains('character-list-item');
    const onSearchBox = target instanceof HTMLInputElement;
    if (!onRow && !(onSearchBox && e.key === 'ArrowDown')) return;
    const rows = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('.character-list-item') ?? []);
    if (rows.length === 0) return;
    const at = rows.indexOf(target);
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown') next = rows[Math.min(at + 1, rows.length - 1)];
    else if (e.key === 'ArrowUp') next = at > 0 ? rows[at - 1] : undefined;
    else if (e.key === 'Home') next = rows[0];
    else if (e.key === 'End') next = rows[rows.length - 1];
    else return;
    e.preventDefault();
    next?.focus();
  };

  const face = (item: T) => <Portrait id={item.id} size={36} ring={ring?.(item)} look={item.look} name={item.name} />;
  const words = (item: T, prefix?: string) => (
    <span className="character-list-text">
      <b>
        {prefix && <span className="character-list-hidden">{prefix}: </span>}
        {item.name.trim() || 'Unnamed character'}
      </b>
      {item.subtitle?.trim() && <small>{item.subtitle}</small>}
    </span>
  );
  const titles = (
    <div className="character-list-heading">
      <h2>{heading}</h2>
      {count !== undefined && count !== null && <span>{count}</span>}
    </div>
  );

  return (
    <nav
      className={`character-list ${className}`}
      aria-label={heading}
      ref={rootRef}
      data-folded={folded ? 'true' : undefined}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        // Tabbing out of the open list closes it. A tap elsewhere is caught by the pointer listener.
        if (folded && open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {folded ? (
        <button
          type="button"
          className="character-list-picker"
          ref={triggerRef}
          aria-expanded={open}
          aria-controls={panelId}
          data-marked={current?.marked ? 'true' : undefined}
          onClick={() => setOpen((was) => !was)}
        >
          {current ? (
            <>
              {face(current)}
              {words(current, heading)}
              {renderMeta && <span className="character-list-meta">{renderMeta(current)}</span>}
            </>
          ) : (
            <span className="character-list-text">
              <b>Choose a character</b>
            </span>
          )}
          <ChevronDown size={16} aria-hidden="true" className="character-list-chevron" />
        </button>
      ) : (
        titles
      )}

      <div className="character-list-panel" id={panelId} ref={panelRef} hidden={folded && !open}>
        {folded && titles}

        {searchable && items.length > 0 && (
          <label className="character-list-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={search}
              aria-label="Find a character"
              placeholder="Find a character"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        )}

        {shown.length > 0 ? (
          <ul className="character-list-rows">
            {shown.map((item) => {
              const instead = renderInstead?.(item);
              const action = !folded && !instead ? renderAction?.(item) : null;
              const selected = item.id === selectedId;
              return (
                <li key={item.id} className="character-list-row" data-current={selected ? 'true' : undefined}>
                  {instead || (
                    <>
                      <button
                        type="button"
                        className="character-list-item"
                        aria-current={selected ? 'true' : undefined}
                        data-marked={item.marked ? 'true' : undefined}
                        onClick={() => choose(item)}
                      >
                        {face(item)}
                        {words(item)}
                        {renderMeta && <span className="character-list-meta">{renderMeta(item)}</span>}
                      </button>
                      {action && <span className="character-list-action">{action}</span>}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="character-list-empty">
            {items.length === 0 ? emptyText : `No one matches “${search.trim()}”.`}
          </p>
        )}
      </div>

      {footer && <div className="character-list-footer">{footer}</div>}
    </nav>
  );
}
