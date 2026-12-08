// The studio was called Anime Bones before it became AnimeFlux Studio. Browser settings saved under the
// old 'anime-bones:' keys are copied once to their 'animeflux:' keys, so a renamed install keeps its
// chosen series, gallery and screening preferences. Import this module before any other studio module.

const OLD = 'anime-bones:';
const NEW = 'animeflux:';

export function adoptLegacyStorage(store: Storage): void {
  const oldKeys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(OLD)) oldKeys.push(key);
  }
  for (const key of oldKeys) {
    const renamed = NEW + key.slice(OLD.length);
    const value = store.getItem(key);
    if (value !== null && store.getItem(renamed) === null) store.setItem(renamed, value);
  }
}

try {
  adoptLegacyStorage(localStorage);
} catch {
  // Storage can be blocked (private windows, strict settings); the studio then starts with its defaults
}
