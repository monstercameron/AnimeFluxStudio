// Loads the optional `.env` file at the repository root into the process environment, once, before any
// other server module reads a setting. It is for per-machine paths and options (where a local model
// runtime is installed, which keys file to read). The file is git-ignored and never committed.
//
// A value already set in the real environment wins over the file. Import this module first in every
// entry point (the Vite plugin and the MCP server), because several modules read their settings when
// they are loaded.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adoptLegacyEnv } from './legacyName';

const file = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.env');

if (fs.existsSync(file)) {
  try {
    process.loadEnvFile(file);
  } catch {
    // An unreadable or malformed file is ignored and the built-in defaults apply.
    // Nothing is logged here: the file may hold a key, and a parser message could quote it.
  }
}

// ANIME_BONES_* names (from before the rename) count as their ANIMEFLUX_* names
adoptLegacyEnv();
