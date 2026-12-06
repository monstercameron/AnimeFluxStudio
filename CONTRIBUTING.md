# Contributing

Thanks for looking at Anime Bones Studio. This guide covers how to set up the project, where code goes, and what a good change contains.

## Set up

You need Node 22.13 or newer. The studio uses Node's built-in `node:sqlite`, which needs that version.
ffmpeg and ffprobe must be on your PATH to run the episode check (`npm run test:episode`).

```sh
npm install
npm run dev
```

`npm install` uses `package-lock.json`. Keep that file in the same commit as any dependency change.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the studio: the Vite dev server with the studio server inside it. |
| `npm run mcp` | Starts the MCP server over stdio. |
| `npm run typecheck` | Type checks `src/` and, with `tsconfig.node.json`, `server/`, `mcp/`, `tests/` and `vite.config.ts`. |
| `npm test` | Runs every `tests/**/*.test.ts` file with Node's test runner. |
| `npm run test:episode` | Runs the MCP interface end to end against a disposable database. Needs ffmpeg and ffprobe. |
| `npm run check` | `typecheck` followed by `test`. |
| `npm run build` | Type checks `src/` and builds the production bundle. |

Run `npm run check` and `npm run build` before you open a pull request.

## Where code goes

- `src/core/` holds pure logic that the pages, the studio server and the MCP server all share. Nothing in `src/core/` imports React.
- `server/` holds the studio server: the database, the tRPC router, the render and audio engines, the logger and the settings. The Vite plugin mounts it in `server/sqlitePlugin.ts`.
- `mcp/` holds the MCP server. `mcp/server.ts` starts it, `mcp/registry.ts` holds the shared helpers, and each domain has a file in `mcp/tools/`.
- `src/studio/` holds the pages (Writers' room, Cast, Scenes, Voices, Screening, Sound, Video editor, Queue, Gallery, Settings).
- `src/renderer/` holds the Three.js viewport, the IK solver and the collision code.
- `scripts/` holds the episode check.

## Conventions the code already follows

- Input to every MCP tool is described with a zod schema. All of the tool files in `mcp/tools/` do this.
- Server and MCP code writes logs with `createLogger` from `server/logger.ts`. It does not use `console.log`, because in the MCP process stdout carries the protocol.
- API keys must stay out of logs. The logger scrubs known key values and key-shaped strings before it writes a line (see `src/core/logShape.ts`). Do not log a key on purpose, and do not rely on the scrubber alone.
- A file path or a service address that comes from a caller (the page or an MCP client) goes through `server/safePaths.ts` before the studio reads the file or sends anything to the address. A new tool that uploads a file or takes a URL must do the same, and a saved key must only ever be sent to the service it belongs to.
- Pages have real addresses. Read the address with `useRoute()` or `currentRoute()` and move with `navigate()` from `src/studio/router.ts`; do not read `location` directly.
- Many files open with a comment that says what the file is for. Keep that habit for new files.
- Error messages are shown to the person as they are, so write them as a sentence they can act on.

## Adding an MCP tool

1. Find the domain file in `mcp/tools/` that fits the tool, or create one. A module is an object of type `McpToolModule` with a `name` and a `register(server, ctx)` function. Copy `mcp/tools/logs.ts` for a small example.
2. Inside `register`, call `server.registerTool(name, { title, description, inputSchema }, handler)`. Describe `inputSchema` with zod. The handler returns `jsonResult(data)` on success or `errorResult(message)` on failure. Both come from `mcp/registry.ts`. `ctx.db` gives the database.
3. Import the module in `mcp/server.ts` and add it to the `TOOL_MODULES` array.
4. If the tool replaces or deletes a lot of data, add its name to `DESTRUCTIVE_TOOLS` in `mcp/registry.ts`. The studio then takes a backup before the call runs.
5. Calls are logged, and changes are recorded in the undo history, by the wrapper in `registerModules`. You do not need to do either yourself.
6. Add the tool to the list in `mcp/README.md`.
7. Run `npm run typecheck` and `npm test`, then start `npm run mcp` and check the tool from an MCP client.

## Tests

Tests live in `tests/` as `*.test.ts` files and use `node:test` with `node:assert/strict`. Imports point at the `.ts` source, for example `../../src/core/timing.ts`.

```sh
npm test
node --import tsx --test tests/core/timing.test.ts
```

Add a test for each piece of pure logic you change in `src/core/`. Add a test under `tests/server/` for server code that can run without a browser or a provider.

## A good pull request

- Makes one change, and says what and why in the description.
- Says which page or MCP tool it affects, and how you checked it.
- Includes the output of `npm run check` and `npm run build`, or says why one of them was not run.
- Leaves out keys, generated media and local data (see below).
- Changes the docs that the change makes out of date, including `mcp/README.md` for tool changes.

## Never commit

- API keys, `.env` files, or any file that holds a key.
- `studio-settings.json`. It holds the keys typed into Settings.
- The SQLite database and its `-wal` and `-shm` files.
- Generated media in `assets/` (only `assets/README.md` is tracked) and in `exports/`.
- `backups/`, `logs/` and `local-h3/` or `local-stable-audio/` model files.

The `.gitignore` already excludes these. Check `git status` before you commit.
