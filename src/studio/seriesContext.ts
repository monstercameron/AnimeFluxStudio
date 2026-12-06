import { createContext, useCallback, useContext } from 'react';

export interface SeriesContextValue {
  /** The series this window works in. */
  currentId: string;
  /** Every series' name by id, to say where a shared character or entry comes from. */
  names: Record<string, string>;
}

export const SeriesContext = createContext<SeriesContextValue>({ currentId: '', names: {} });

/** "From Samurai duel demo" for something shared in from another series, else null. */
export function useFromSeries() {
  const { currentId, names } = useContext(SeriesContext);
  return useCallback(
    (seriesId: string | null | undefined) =>
      seriesId && currentId && seriesId !== currentId ? `From ${names[seriesId] ?? 'another series'}` : null,
    [currentId, names]
  );
}
