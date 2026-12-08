// The studio was called Anime Bones before it became AnimeFlux Studio. An existing install keeps working:
// ANIME_BONES_* environment variables still count, and an existing anime-bones.sqlite or
// ~/.anime-bones/keys.env keeps being used. A new install gets the new names.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OLD_ENV = 'ANIME_BONES_';
const NEW_ENV = 'ANIMEFLUX_';

/** Copies every ANIME_BONES_* variable to its ANIMEFLUX_* name unless that is already set. */
export function adoptLegacyEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(OLD_ENV) || value === undefined) continue;
    const renamed = NEW_ENV + name.slice(OLD_ENV.length);
    if (env[renamed] === undefined) env[renamed] = value;
  }
}

/** The database in a folder: an existing anime-bones.sqlite, else animeflux.sqlite. */
export function dbFileIn(dir: string): string {
  const old = path.join(dir, 'anime-bones.sqlite');
  return fs.existsSync(old) ? old : path.join(dir, 'animeflux.sqlite');
}

/** The default keys file: an existing ~/.anime-bones/keys.env, else ~/.animeflux/keys.env. */
export function defaultKeysPath(home: string = os.homedir()): string {
  const old = path.join(home, '.anime-bones', 'keys.env');
  return fs.existsSync(old) ? old : path.join(home, '.animeflux', 'keys.env');
}
