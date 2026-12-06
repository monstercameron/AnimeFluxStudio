# Architecture

This document describes how Anime Bones Studio is built, for a developer who wants to change it. The product overview and setup are in the [README](../README.md). The original design plan, which predates much of this code, is in [design-plan.md](design-plan.md).

## Processes and how they talk

The studio runs as three processes, plus a short-lived worker for exports. All of them read and write one SQLite database file.

```mermaid
flowchart LR
  Page["Page: React and Three.js (src/)"]
  Vite["Vite dev server with the studio plugin (vite.config.ts)"]
  Server["Server code (server/)"]
  MCP["MCP stdio server (mcp/server.ts)"]
  Agent["AI agent client"]
  Worker["Export worker (server/sequenceExportWorker.ts)"]
  DB[("anime-bones.sqlite, WAL mode")]
  Files["assets/, exports/, backups/, logs/"]

  Page -- "tRPC over HTTP at /trpc" --> Vite
  Page -- "polls shot version about every 1.5 s" --> Vite
  Vite --> Server
  Server --> DB
  Server --> Files
  Server -- "starts child process" --> Worker
  Worker --> DB
  Agent -- "MCP over stdin and stdout" --> MCP
  MCP --> DB
  MCP --> Files
```

**The page.** Everything under `src/` runs in the browser. `src/App.tsx` holds the page list (Writers' room, Cast, Scenes, Voices, Screening, Sound, Video editor, Queue, Gallery, Settings) and the Screening state. `src/renderer/` holds the Three.js engine: `ViewportEngine.ts` draws the stage, `AnimeDummyRig.ts` builds the dummies, `ikSolver.ts` does the limb solving, `physicsEngine.ts` (cannon-es) and `collision.ts` handle bodies and contacts. `src/core/` holds logic that both the page and the server use, such as the compiler, the types and the sequence schema. The page calls the server through a tRPC client created in `src/core/sqliteClient.ts`, which posts to `/trpc`.

**The studio server.** The server is not a separate program. `server/sqlitePlugin.ts` is a Vite plugin: its `configureServer` hook opens an `AnimeBonesDB` (`server/db.ts`) and mounts the HTTP routes on the Vite dev server. These routes are `/trpc` (the tRPC router in `server/trpcRouter.ts`), `/gallery-file`, `/gallery-thumb`, `/edit-import`, and the static folders `/assets/characters` and `/assets/environments`. Because the plugin hooks only the dev server, `npm run preview` has no database API.

**The MCP server.** `mcp/server.ts` is a stdio MCP process. It opens the same database file with `AnimeBonesDB`, creates a backup at startup, pins itself to one series (`pinProcessSeries` in `server/series.ts`), and registers the tool modules listed in `TOOL_MODULES`. Each module is an `McpToolModule` from `mcp/registry.ts`. `registerModules` wraps `registerTool` so that every change to a shot is recorded in its undo history under the tool's name, and so that tools listed in `DESTRUCTIVE_TOOLS` take a backup before they run. Standard output belongs to the protocol, so all logging goes through `server/logger.ts`, never `console.log`.

**Keeping the page current.** The page and the agents share the database, not memory. The page checks the shot's version about every 1.5 seconds (`shotVersion` in `src/core/sqliteClient.ts`, and an interval in `src/App.tsx`). When the version is newer than its own, it loads the newer copy and notes what changed. SQLite runs in WAL mode with a five-second busy timeout (`server/db.ts`).

**The export worker.** `startSequenceJob` in `server/sequenceJobs.ts` writes a row to `sequence_export_jobs`, then spawns `server/sequenceExportWorker.ts` as a detached child process with the `tsx` loader. The worker renders the episode with `renderSequenceWork` and updates its row and the shared job record as it goes. Cancelling an export uses the recorded process id.

## Where state lives

**The database.** `server/db.ts` creates the schema in `initSchema()` when the database opens, using `CREATE TABLE IF NOT EXISTS`. Tables in outline:

- Shots and blocking: `shots`, `actors`, `keyframes`, `keyframe_bones`, `camera_cuts`, `fx_macros`, `shot_scene_prompts`, `shot_prompt_notes`, `shot_motion_settings`, `shot_environments`, `stage_props`, `custom_poses`, `custom_pose_bones`, `physics_events`.
- History: `shot_revisions` (full JSON snapshots, newest 300 per shot) and `shot_history_cursor`, in `server/history.ts`.
- Cast: `character_profiles`, `character_roster`, `character_sheets`, `character_concepts`, `character_sheet_evidence`, `character_voices`.
- Sound and video: `audio_tracks`, `video_renders`, `gallery_notes`.
- Scenes and script: `scenes`, `script_lines` (in `server/scenes.ts`).
- Story and series: `universes`, `series`, `studio_state`, `series_story`, `series_timeline`, `project_story`, `story_timeline`, `story_plotlines`, `story_episodes`, `story_episode_links`, `story_subplots`, and the world bible tables `bible_entries`, `bible_fields`, `bible_links`, `bible_starter_templates`.
- Episodes: `video_sequences`, `episode_cuts`, `cut_checkpoints` (in `server/sequence.ts`) and `sequence_export_jobs` (in `server/sequenceJobs.ts`).
- Queue: `jobs` (in `server/jobs.ts`).

Shots, roster characters, scenes, story, world bible, episode cuts and jobs carry a `series_id`. A series is the top-level container for one story. Series can sit in a shared universe, and the per-kind switches in `server/series.ts` decide what is shared. Nothing is copied between series; the scope filter decides what each one sees.

**The settings file.** `studio-settings.json` sits beside the database. `server/settings.ts` owns it: service keys (typed key and keys-file reference, per service) and the studio defaults. Defaults and their clean-up live in `src/core/studioSettings.ts`. The file is deliberately outside the database, so a database backup never contains a key. It is in `.gitignore`.

**The media folders.** Paths are relative to the working directory, which is why commands run from the repository root. Generated files go to `assets/audio` (voices, sound and recordings, `server/audioEngine.ts`), `assets/characters` (sheets and concept views, `server/characterCreator.ts`), `assets/environments` with `plates/<shot>/` for background plates (`server/backgroundPlates.ts`), `assets/voices` (Drama 3, `server/drama3Engine.ts`), `assets/edit-media` (media imported into the editor, `server/sequence.ts`), `assets/episode-media` (imported episode packages, `server/episodePackage.ts`), `exports/` (screening renders and episode exports, `server/videoExporter.ts`), and `backups/` (database snapshots made with `VACUUM INTO`, `server/backups.ts`).

**Logs.** `server/logger.ts` writes one JSON object per line to `logs/YYYY-MM-DD.jsonl`, in the `logs/` folder beside the database. Both processes append to the same day file.

## Main data types

All in `src/core/`, shared by the page and the server.

- **Shot** (`ShotState` in `types.ts`): one take's worth of staging. It holds the title, duration, frame rate and cadence, aspect ratio, the Seedance tier, the pass mode, the camera cuts, the FX macros, the actors, the environment, and the prompt fields (`scenePrompt`, `continuityPrompt`, `cutStaging`, `stylePrompt`).
- **Actor** (`ActorTrack` in `types.ts`): one character in a shot. It holds the `CharacterConfig` (name, proportions, palette, hair and props) and an ordered list of keyframes.
- **Keyframe** (`Keyframe` in `types.ts`): a time in seconds, an easing from `EasingType`, a label and a `PoseData` with one rotation per bone (plus the root position).
- **Camera cut** (`CameraCut` in `types.ts`): a start and end time, a `CameraPresetId`, and the actor the camera targets, or `midpoint`.
- **Sequence** (`sequenceSchema` in `src/core/sequence.ts`): one episode cut. It holds the output settings (ratio, frame rate, resolution, encoder, delivery preset), the clips (`CutClip`, with trims, grading and effect), the markers, the layers (`CutLayer`: subtitle, title or image), the audio cues and the buses.
- **Audio cue** (`cueSchema` in `src/core/sequenceAudio.ts`): one piece of sound on the episode timeline. It has a role, a source file, a start (`at`), a source window, a length, fades, loop settings, optional gain points, and links back to its character, script line or shot track.

## The life of a shot

1. **Blocking.** The page edits `ShotState` in React. A change to a pose, a camera or a setting is saved with `saveShot` (the tRPC procedure of the same name, which calls `AnimeBonesDB.saveShot` in `server/db.ts`). The MCP tools in `mcp/tools/keyframes.ts`, `mcp/tools/cameras.ts` and the others call the same methods. Each save writes a history revision.
2. **Compiling the prompt.** `compileSeedancePrompt` in `src/core/compiler.ts` builds the Seedance prompt from the shot's text fields, its spoken lines (`SpokenLine`, passed in by the caller) and a `SeedancePictures` record that says which character sheets and which environment picture exist. The record is what makes the `@Image` numbers in the prompt point at the right pictures. The MCP tool `compile_seedance_prompt` (in `mcp/tools/seedance.ts`) uses the same function.
3. **Splitting into passes.** `seedanceParts` in `src/core/compiler.ts` cuts a shot that is longer than the tier's limit into passes, and never splits a spoken line between two passes. The limit is 15 or 30 seconds, set by the tier in `TIER_ENDPOINTS`.
4. **Reviewing the list.** The Shot list page (`src/studio/shots/ShotListPage.tsx`) shows every shot of the series as the passes from step 3, each with its prompt, camera cuts, spoken lines, reference pictures and estimated cost. `buildShotBreakdown` in `server/shotBreakdown.ts` gathers the shots, lines, pictures and past spend, and the pure `breakdownShot` in `src/core/shotBreakdown.ts` builds the list with the same compiler functions the real request uses. The `scenes.breakdown` query and the MCP tool `get_shot_list` both return it. Each pass also carries its takes and its newest guide video, which the page plays, and a pass with no finished take is marked as a clip still needed. A take made from now on keeps the moment of the shot it starts at (`video_renders.segment_start`); `passOfTake` places an older take by the spoken lines and camera cuts its prompt quotes, then by its length, and a take that fits no pass as the shot stands now is listed under the shot as an earlier take. It only reads: nothing is sent or generated.
5. **Exporting the guide.** On the Screening page, the viewport renders the frames for the chosen pass (guide, flat, depth or mask) and sends them to the `exportScreeningMp4` procedure, which calls `encodeScreeningFramesToMp4` in `server/videoExporter.ts`. That function writes the MP4 under `exports/<shot>/` with `ffmpeg`. The guide is the input that tells the video model where things are.
6. **Choosing references.** `resolveShotReferenceImages` in `server/videoGenerator.ts` lists the reference pictures. It takes the character sheets in the order the characters appear in the shot, then one environment picture from `assets/environments/` (matched by the environment's name or the shot id, with an `_env` suffix). It stops at nine references. Sheets of characters who are not in the shot are not sent.
7. **Generating.** The `generateAnimeVideo` procedure calls `queuedVideoJob`, which registers a job in the queue and calls `runAnimeVideoJob`. For a fal.ai tier, `uploadFileToFalStorage` sends the references and the guide (and the depth and mask passes when `passesThatFit` allows them), then the request goes to `https://queue.fal.run/<endpoint>`. The endpoint for each tier is in `FAL_ENDPOINTS`. The job polls the status URL and downloads the result. For `minimax-h3-local`, `runLocalMiniMaxH3SdCli` runs `local-h3/bin/sd-cli` when its model files are complete, and otherwise the workflow from `buildMiniMaxH3Workflow` is sent to ComfyUI.
8. **Recording.** The result is saved as a `video_renders` row with the prompt, the guide path, the output path, the resolution and the cost. The cost is the estimate from `estimateVideoCostUsd` in `src/core/videoPricing.ts`, replaced by the provider's figure when one comes back. `syncVideoRender` checks a render that is still running and, once it is ready, downloads and caches the MP4. The gallery shows the cost.

## The life of an episode render

1. **Assembling the cut.** `prepareEpisode` and `assembleEpisode` in `server/episodeAssembly.ts` build a cut from the scenes: the shots in script order, their voiced takes as audio cues, and the captions. Cuts are stored in `video_sequences` and `episode_cuts` with a revision number. A save names the revision it was made against, and `saveCut` in `server/sequence.ts` refuses a save against an older revision, so two windows cannot overwrite each other. Checkpoints are kept in `cut_checkpoints`.
2. **Preflight.** `preflightEpisode` in `server/episodePreflight.ts` checks that every file exists and can be read, and that the cues are valid, before anything is rendered.
3. **Picture.** `renderSequenceWork` in `server/episodeRender.ts` composes the clips with `ffmpeg`. Trims, splits, colour grading (`src/core/outputControls.ts`), the cel, ink and impact effects, and the transitions are applied here. Subtitle, title and image layers are written as ASS files by `server/sequenceLayers.ts` and drawn with FFmpeg's `ass` filter.
4. **Sound.** `src/core/sequenceAudio.ts` sorts the cues into stems and buses, works out the gain of each moment (`mixGains`, `windowGainPoints`) and the ducking regions under dialogue (`dialogueRegions`). `server/sequenceMix.ts` renders the mix in windows of time (`writeMixWindow`). `server/sequenceMedia.ts` locates source files and runs `ffprobe` on them.
5. **Mastering.** `masterEpisodeAudio` in `server/episodeMastering.ts` measures the mix with FFmpeg's `ebur128`, applies one static gain followed by a true-peak limiter (`alimiter` at 192 kHz), measures the result and corrects the gain, for at most four passes, until the loudness is within 0.3 LU of the target. `nextMasteringGain` is the pure function that picks each gain. If the encoded file still peaks over the ceiling, `server/episodeRender.ts` masters again with the limiter set lower; it does not turn the whole programme down. The report records the measurements before and after, the gain, the number of passes and whether the target was met.
6. **Encoding.** `chooseEncoder` in `server/episodeEncoder.ts` probes whether NVENC is usable for the chosen preset and falls back to the CPU encoder. `encoderArgs` builds the `ffmpeg` arguments for the delivery preset in `src/core/delivery.ts`.
7. **Output.** The worker writes the file under `exports/` and updates `sequence_export_jobs` at each stage. The page's Queue and the MCP tools `get_sequence_export` and `list_sequence_exports` read the same rows.

## The job system

`server/jobs.ts` is the render queue. It is the only job store the page and the MCP processes both see, because it is the `jobs` table.

- `runJob` wraps a piece of work and records its start, finish or failure.
- `startJob` and `updateJob` are for work that outlives the call that started it, such as a GPU render or a fal.ai request waiting in fal's queue.
- Each job records its service, kind, label, status, progress, detail line, the shot, scene and file it concerns, and its source (`studio` or `mcp`, set by `setJobSource`).
- `settleOrphans` marks jobs whose process id is no longer running as `interrupted`.
- Finished jobs are pruned at most once a minute: those older than 14 days, and any beyond the newest 400. `clearFinished` is the manual clear, which the MCP `clear_finished_jobs` tool calls.

Episode exports keep their own table (`sequence_export_jobs`) because their stages and settings differ, and they are also reported to the shared queue.

`runInSeries` in `server/series.ts` sets which series a piece of work belongs to, using `AsyncLocalStorage`, so concurrent requests from different series do not see each other's data.

## Logging and secrets

**Logging.** `createLogger(area)` in `server/logger.ts` returns a logger for one area. Entries have a time, level, source (`server`, `mcp` or `client`), area, event name, data, duration and request id. `log.span` and `log.time` time a block. Warnings and errors are also written to stderr. The level comes from `logs/config.json`, then `ANIME_BONES_LOG_LEVEL`, then `info`, and is re-read every few seconds so that the MCP `set_log_level` tool reaches every process. Browser logs are sent to the `clientLogs` procedure. Files older than 14 days are deleted, and once a day passes 50 MB only warnings and errors are kept.

**Scrubbing.** `src/core/logShape.ts` removes secrets before anything is written. Any key value registered with `addLogSecret` is replaced with `[redacted]`. Strings that look like keys (OpenAI `sk-`, ElevenLabs `sk_` and `xi-`, and `Bearer` tokens) are redacted too. A field whose name suggests a secret (`api_key`, `token`, `authorization` and similar) is redacted whatever its value, and so is a secret used as a field name.

**Keys.** `server/settings.ts` decides where a key comes from, in this order: the environment variable (`ELEVENLABS_API_KEY`, `OPENAI_API_KEY`, `FAL_KEY`), a typed key saved in `studio-settings.json`, then the line named in a keys file. `readKeyFile` reads only that line. `currentServiceKey` returns a key to the code that makes a request. `describeKeySetup` returns where the key came from and its last four characters, which is all the page ever receives. `server/serviceKeys.ts` handles the OpenAI and fal.ai checks. Keys go out only in request headers (`xi-api-key` for ElevenLabs, `Authorization` for OpenAI and fal.ai).

## The demo

`docs/` also holds a static copy of the studio that GitHub Pages can serve. It is the same page, built with `VITE_DEMO=1`, reading a snapshot instead of a server.

- **Building it.** `npm run demo:build` runs `scripts/build-demo.ts`. It copies `anime-bones.sqlite` to a temporary folder and only ever reads the real project. On the copy it keeps one series (`SERIES` at the top of the script), makes the finished cut the series cut, writes the story outline from `scripts/demo-story.ts`, and gives each shot the effects and music the cut plays over it. Then it calls the real tRPC procedures through `appRouter.createCaller` for everything the pages ask for and writes the answers to `docs/demo/data.json`.
- **Media.** The script collects every file under `assets/` and `exports/` that the kept answers name, and writes a small copy to `docs/demo/media/`: video at 480 lines (720 for a finished film), sound as MP3, pictures as WebP, all with their tags removed. Names in the data are changed to match. Job files and logs are never copied.
- **Privacy.** Before anything is written, this computer's folders are taken out of the data, and the build stops if the data or any output file still holds the user name, a home folder, an e-mail address or something shaped like a key. Settings are captured with stand-in keys, so no real key or key ending is read.
- **In the page.** `src/core/demo.ts` replaces the tRPC HTTP link with `demoLink`. A read is answered by `findAnswer`: the captured answer for the same input, or else the capture that agrees with the request on the most fields. A write is not sent. The few a page makes on its own (`saveShot`, `saveSequence`, `updateAudioTrack`) are kept in memory until reload; the rest throw `DEMO_NOTICE`, which the page shows where it would show any error.
- **Addresses.** The site may be served from a folder (`https://name.github.io/repo/`). `src/core/demoBase.ts` reads that folder once at load; `stripBase` and `withBase` are used by `src/studio/router.ts`, and `mediaUrl` turns `/assets/...`, `/exports/...`, `/gallery-file/...` and `/gallery-thumb/...` into files under `demo/`. A deep link has no file, so GitHub Pages serves `docs/404.html`, which stores the address and opens the front page; `restoreDeepLink` puts it back before the first render.
- **Checking it.** `npm run demo:preview` runs `scripts/serve-demo.mjs`, which serves `docs/` under `/anime-bones-studio/` with `404.html` for unknown addresses and byte ranges for video. `--root` serves it at `/` instead.

When a page starts asking the server a new question, add the call to `captureAll` in `scripts/build-demo.ts`. A question with no captured answer logs `[demo] no captured answer for ...` in the browser console.

## Testing

- `npm test` runs `tests/**/*.test.ts` with Node's test runner and `tsx`. `tests/core/` covers the pure logic (timing, ripple edits, the cut and its timeline index, sound mixing, the prompt compiler, the shot list, the demo's answer matching, pricing, captions, delivery, settings, output controls, routes). `tests/server/` covers key lookup, log scrubbing, the path and address checks, the request guards and the mastering gain search. None of the unit tests needs a network, a key or ffmpeg.
- `npm run typecheck` checks two projects. `tsconfig.json` covers `src/`. `tsconfig.node.json` extends it and covers `server/`, `mcp/`, `tests/` and `vite.config.ts`.
- `npm run test:episode` runs `scripts/test-episode.mjs`. It starts the MCP server over stdio in a temporary folder, with its own database and the series `main`, then drives it through a short episode: a sound variation, an episode cut, a preflight, a mix check, a loudness check, and exports that check each encoder the machine has. It needs `ffmpeg` and `ffprobe` on the `PATH`. It is the closest thing to an end-to-end test in the repository.

## Where to make common changes

- **A new MCP tool.** Add a `registerTool` call to the module in `mcp/tools/` that fits, or add a module, and list it in `TOOL_MODULES` in `mcp/server.ts`. Shot changes made by the tool go through `AnimeBonesDB` so they reach the undo history. Add the tool name to `DESTRUCTIVE_TOOLS` in `mcp/registry.ts` if it replaces a lot of data.
- **A new page.** Add its id to `PAGE_IDS` in `src/core/route.ts` and to `PAGES` in `src/studio/StudioNav.tsx` (the tabs inside `src/studio/TopBar.tsx`, the one top bar every page shows; a page never draws its own, and keeps its own tools on the page), and put its component in `src/studio/`. Pages read the address with `useRoute()` or `currentRoute()` and move with `navigate()` from `src/studio/router.ts`.
- **A new server call from the page.** Add a procedure to `server/trpcRouter.ts`. The client type comes from the `AppRouter` type, so the page sees it without a separate definition.
- **A new table.** Add a `CREATE TABLE IF NOT EXISTS` statement next to the code that owns it, called from `initSchema()` or the module's own init function, so existing databases gain the table on the next start.
