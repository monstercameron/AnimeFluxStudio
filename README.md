# AnimeFlux Studio

AnimeFlux Studio is a local studio for making anime episodes with AI video models. You write stories and scripts in a SQLite-backed Writers' room with RAG-checked world-bible continuity, cast voices and turnaround sheets, pose 17-bone 3D rigs on a Three.js stage, lock a 2D cel art style with an Episode Style Bible, and generate style-consistent takes across **Meta Muse Video 2**, **Kling 4.5 Preview**, **Kling 4.0**, **Seedance 2.0 / 2.5**, or local **MiniMax H3**. Finished takes go into a broadcast-grade built-in editor with STT dialogue cut protection, an in-editor pacing tracker, *Satsuei* anime photography, Google Fonts title cards, native MP4 chapters & soft subtitles, audio noise reduction, multi-stem SFX layering, and Stereo / 5.1 Surround mastering.

It is for creators who want to direct an episode shot by shot before paying for generation, and for developers who want an AI agent to direct, inspect, cut, and master an entire episode through the same SQLite database via **249 MCP tools**.

![The Screening page: two rigs blocked on a 3D stage, with the timeline and camera cuts below](docs/images/screening.png)

| Video editor | Cast |
| --- | --- |
| ![The Video editor: clips, sound stems and the mix](docs/images/video-editor.png) | ![The Cast page: character profiles, sheets and portraits](docs/images/cast.png) |

The pictures show the demo shot the studio starts with.

## Try the demo

**Open it here: [monstercameron.github.io/AnimeFluxStudio](https://monstercameron.github.io/AnimeFluxStudio/)**

The [`docs/`](docs/) folder holds a demo you can open in a browser with nothing installed: the studio itself, showing a real production (a four-scene short, "The Gate of Two Rains") a few steps from finished. Every page is filled in: the story outline and world bible, the cast and their voices, the script, the blocked shots on the 3D stage, the sound, the shot list with its costs, the finished cut in the editor, the queue and the gallery.

The demo is read-only. It reads a snapshot instead of a server, so nothing is saved, sent or generated; you can still pose rigs and move clips, and the changes last until you reload.

To publish it, turn on GitHub Pages for the repository with the source set to the `docs` folder of the main branch. To look at it on your own computer:

```
npm run demo:preview
```

`npm run demo:build` makes it again from the project on your computer (see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#the-demo)).

## How it works

1. **Write & verify the story.** Episodes, scenes, cast profiles, timelines, world bible entries, and scripts live natively in SQLite (`Writers' room` & `Scenes`). Run hybrid RAG continuity checks (`script_checker`) so scripts never break world-bible canon.
2. **Plan pacing, directing & budget.** Pick from 20 curated filmmaker/director styles, review the 1–5 human-audience editing strategies auto-surfaced for every shot, and generate an act-by-act shot list & USD budget plan before spending a cent.
3. **Cast characters & record voices.** Generate turnaround sheets, concept views, and cropped portraits; cast voices via ElevenLabs, local Drama 3, Windows voices, or local OpenAI-compatible TTS, or record/import voice takes directly.
4. **Block shots in 3D.** Pose 17-bone anime rigs with IK, foot planting, collision resolution, camera cuts, weather, and stage props on the `Screening` page; verify silhouettes and framing with layer-visibility toggles and multi-frame contact sheets.
5. **Lock 2D style & generate V2V takes.** Pin an Episode Master Style Keyframe (`@Image1`), repaint shot first frames into locked 2D cel anime with `$0.01` Muse Image 2, and generate sequential chained takes on **Meta Muse Video 2**, **Kling 4.5 Preview**, **Kling 4.0**, **Seedance 2.0 / 2.5**, or local **MiniMax H3** — sending **voices + 3D pre-vis + locked visual refs + shot description only** (never full score) and verifying every take through the automated Post-V2V Render QA Gate.
6. **Cut, grade & pace the episode.** Edit inside the `Video editor` with STT word-synced dialogue cut protection, the live Cinemetrics **Pacing Tracker & Tension Curve**, one-call J/L-cut & sakuga hit-stop macros, auto shot-to-shot grade matching, *Satsuei* photography (`bloom`, `celSharpen`, `grain`, `vignette`), and Google Fonts title cards / ASS overlays.
7. **Restore, design SFX & master in Stereo or 5.1.** Denoise/declip/declick stems, layer multi-stem cinema SFX with synthesized sub-bass impacts, mix across 4 buses with ducking and pan/gain automation, embed native MP4 `mov_text` soft subtitles and chapter markers, pass the Broadcast Master QC Preflight Gate, and export in Stereo (2.0) or discrete 4-bus Theatrical 5.1 Surround.

```mermaid
flowchart LR
  A["Writers' room & World Bible RAG"] --> B["Cast, sheets & voices"]
  B --> C["Screening: 17-bone 3D blocking"]
  C --> D["Style Bible & $0.01 2D cel anchor"]
  D --> E["V2V: Muse 2 / Kling 4.5 / Seedance / H3"]
  E --> F["Post-V2V Render QA Gate"]
  F --> G["Video editor: STT cut guard, Pacing, Satsuei & Titles"]
  G --> H["4-bus Audio: Denoise, SFX layering & Stereo/5.1 Master"]
  H --> I["Broadcast QC Preflight & MP4 + Chapters + Soft Subs"]
```

## Features

### Writers' room, directing & continuity

- **Native SQLite Writers' room:** Episodes, scenes, timeline events, story graph, plotlines, world bible, and per-scene stage tracking (`script`, `voice`, `blocking`, `sound`, `video`, `cut`).
- **World Bible Hybrid RAG & Codex Script Checker:** BM25 + semantic retrieval (`search_world_bible_rag`) and automated script continuity verification (`script_checker`) against World Bible canon.
- **22-Minute Episode Shot-List & Budget Planner:** `plan_episode_budget_and_pacing` maps episodes into classic anime act structure with exact frame counts, editing strategies, and itemized USD estimates before spending.
- **Top 20 Director Styles Library:** Curated cinematography, blocking, lighting, color-grade, and acoustic recipes from 20 iconic live-action & anime directors (`list_director_styles`, `get_director_style`, `blend_director_styles`).
- **Human-Audience Editing Style Guide:** Codifies Walter Murch's Rule of Six, anime *Ma*, three-beat escalation, J/L-cuts, eye-trace, and sakuga hit-stop — automatically returning 1–5 tailored strategies when creating shots or scenes.

### 3D staging, 17-bone sakuga rigging & visual QA

- **17-bone Three.js anime rigs:** Full articulation including clavicles, wrists, and ankles, analytical 2-bone IK, grounded foot-planting, fallen floor-contact support, and five proportion presets (`shonen`, `seinen`, `shojo`, `chibi`, `child`).
- **Anime timing & physics:** Keyframe easing (`linear`, `ease in`, `ease in/out`, `snap out`, `overshoot`, `hold`), stepped playback on 1s/2s/3s, collision detect/resolve across actors/blades/props/ground, stage props (`katana`, `bokken`, `bo_staff`, etc.), weather, time of day, debris, projectiles, and shockwaves.
- **3D layer visibility & visual QA:** Toggle actors, weapons, individual props, ground, sky, or grid (`set_shot_layer_visibility`) for clean inspection; extract full-res frames, multi-frame contact sheets, side-by-side guide-vs-take comparisons, and continuity checks.
- **Safety & versioning:** Per-shot undo/redo revision history and automatic SQLite database backups before destructive actions.

### Characters, voices & sound generation

- **Cast studio:** Character profiles, roster, turnaround sheets, pre-sheet concept views, and verified face-cropped portraits.
- **Multi-provider dialogue voices:** ElevenLabs (including voice design & sample cloning), local Drama 3, Windows built-in voices, local OpenAI-compatible TTS (e.g. Kokoro), plus in-browser recording and take swapping.
- **SFX & score synthesis:** ElevenLabs Sound Effects / Music and local Stable Audio 3, plus FFmpeg sound variations (pitch, filters, trims).

### Multi-model AI video generation & style-locking pipeline

- **Meta Muse Video 2 (`video-to-video`, `reference-to-video`, `image-to-video`, `continue-video`) & Muse Image 2 (`$0.01/img`):** Full style-locked V2V workflow with 2D cel first-frame repaint (`repaint_frame_2d_cel`), style-locked location plates (`generate_location_plate_muse2`), and voice-cloned lip-synced dialogue.
- **Episode Master Style Bible & Sequential V2V Runner:** Persist an `@Image1` Master Style Keyframe per series/episode (`set_episode_style_bible`, `generate_master_style_keyframe`) and run sequential `prev_end.png`-chained scene generation with durable checkpoints, auto QA retries, and hard USD budget ceilings (`run_scene_v2v_chain`).
- **Strict Voices-Only V2V Input Enforcement:** `filterV2vVoiceStems` ensures only clean character dialogue stems, 3D pre-vis video, locked visual refs, and shot descriptions enter V2V — keeping full score and continuous ambience cleanly in 4-bus post.
- **Kling 4.5 Preview, Kling 4.0 R2V, Seedance 2.0/2.5 & local MiniMax H3:** Draft-mode 480p workflow (`$0.049/s`) with 14-day `draft_id` promotion to 1080p (`promote_video_draft`), timed-beat Kling 4.5 prompt builder & linter, multi-pass Seedance prompt compiler with `@Image` indexing and depth/matte guide passes, local MiniMax H3 (`sd-cli` / ComfyUI), and upfront per-shot cost tracking.
- **Post-V2V Render QA Gate (`audit_v2v_take`):** Verifies lossless 16 kHz PCM STT script fidelity, Sobel/IRE style drift against the Master Style Keyframe, dead freeze tails, black spans, and EBU R128 loudness before accepting any generated take.

### Video editor, STT cut guard, pacing & *Satsuei* finishing

- **Non-linear timeline & broadcast scopes:** Frame-accurate trims/splits, clip speed/color/transform controls, transitions (`cross dissolve`, `wipe`, `fade`, `dip to white`), sequence layer visibility toggles, automated cut/black/freeze detection, filmstrips, and rendered waveform/vectorscope/histogram scopes (`analyze_video_scopes`).
- **STT Timed Synced Transcript & Dialogue Cut Guard:** Extracts lossless 16 kHz PCM WAV (`0 ms` codec delay) → `fal-ai/elevenlabs/speech-to-text/scribe-v2` (with Whisper fallback) cached in SQLite; renders a synced `Speech` timeline track, real-time trim-edge cut warnings, live playhead word highlighting, and one-click/MCP `protect_sequence_dialogue_cuts` auto-repair with `dryRun` diffing.
- **In-Editor Pacing Tracker & Tension Curve:** Grounded in Cinemetrics research (ASL, CPM, Coefficient of Variation, `1/f` rhythmic clustering, anime *Ma* & 22-minute act pacing) with 6 genre presets, live SVG shot-duration tension curve, per-act diagnostics, and automatic `pacingReminder` injection during timeline edits.
- **One-Call Anime Editorial Macros:** `apply_jl_cut` (48 kHz sample-aligned J/L-cuts with STT cut guard) and `add_sakuga_impact_hit` (frame-exact split, 1–3f impact flash, freeze hit-stop, camera punch/tilt, marker, and frame-locked SFX).
- **Native *Satsuei* Anime Photography & Shot-to-Shot Grade Matching:** Native highlight halation `bloom`, `celSharpen` (`unsharp`), 35mm `grain`, and `vignette` controls; 6 theatrical Satsuei presets (`apply_satsuei_look`); and 3-point FFmpeg `signalstats` exposure/contrast/chroma auto-matching (`match_sequence_shot_grades`).

### Typography, Google Fonts & broadcast container delivery

- **Google Fonts Database (1,961 live fonts, zero API key):** Search curated anime/thriller & Japanese fonts (`search_google_fonts`) and install `.ttf` directly into `assets/fonts/` (`install_google_font`) for FFmpeg `libass`, PNG cards, and the UI.
- **Rich ASS typography & Broadcast PNG Title Cards:** Custom fonts, bold/italic, letter tracking, outline/shadow, lower-third boxes, 6 ASS vector motion presets (`fade`, `blur_in`, `slide_up`, `tracking_expand`, `impact_slam`), plus 1920×1080 RGBA broadcast title cards (`create_title_card`: horizontal, Japanese *tategaki* vertical, thriller chyrons, character intros, act eyecatches, end cards).
- **Native Soft-Subtitles, Sidecar `.srt` & MP4 Chapters:** Export with `subtitleMode: 'burn' | 'soft' | 'both'`, ISO language tags, sidecar `.srt`, and `FFMETADATA1` chapter markers (`-movie_timescale 1000` for long-episode QuickTime compatibility), plus lossless `-c:v copy` muxing & `ffprobe` inspection (`mux_container_tracks`, `inspect_container_tracks`).
- **Delivery Presets & Broadcast Master QC Gate:** MP4 H.264, HEVC, AV1, MPEG-5 EVC, and YouTube SDR (NVIDIA NVENC or CPU), plus `preflight_episode_master` checking loudness, true peak, LRA, multi-frame broadcast scopes, chapters, soft subtitles, and STT cut safety in one call.

### Audio intelligence, restoration, SFX design & Stereo / 5.1 mastering

- **4-Bus DAW Mixer & Audio Analysis:** `production`, `dialogue`, `music`, and `sfx` buses with sidechain dialogue ducking, gain & stereo pan keyframes, waveform/peak extraction, spectrograms, 10 ms beat-onset BPM detection, and silence detection.
- **Per-Cue & Per-Bus DSP Rack (`CutSound` & `sequenceMix`):** Digital peak `declip` (`adeclip`), click/pop `declick` (`adeclick`), FFT spectral (`afftdn`) & broadband NLMeans (`anlmdn`) noise reduction, noise gate, 3-band EQ + HPF/LPF, de-esser, compressor, M/S `stereoWidth` (`stereotools`), and 6 anime space reverbs (`room`, `hall`, `courtyard`, `dojo`, `dream`, `flashback`).
- **48 kHz Float Restoration (`clean_audio_asset`):** Dedicated vocal/foley cleanup pipeline reporting exact before/after EBU R128 LUFS, LRA, and true peak.
- **Multi-Stem Cinema SFX Designer (`layer_sfx_design`):** Stacks 1–8 studio stems at 48 kHz sample-exact offsets (`adelay=<samples>S:all=1`) with per-layer gain, pan, varispeed pitch shift, EQ, reverb, and a synthesized theatrical sub-bass impact drop (`32–110 Hz`), limited at 192 kHz oversampling and optionally placed straight onto the sequence timeline.
- **Stereo (2.0) & Theatrical 5.1 Surround (`FL/FR/FC/LFE/BL/BR`) Mastering (`master_audio_stereo_or_surround`):** Supports both **true discrete 4-bus 5.1 spatial routing** from any saved `cutId` (dialogue anchored to Center `FC`, music wide across `FL/FR/BL/BR`, SFX enveloping + `<95 Hz` `LFE`) and lossless-video (`-c:v copy`, preserving MP4 chapters & soft subtitles) Stereo/5.1 mastering on existing MP4/WAV files in AAC, Dolby AC-3, E-AC-3, or 48 kHz float WAV — plus native `Audio output → 5.1 Surround (6ch)` export in the editor.

### Agent control through MCP (249 tools across 41 modules)

- **End-to-end autonomous direction:** **249 MCP tools** across **41 modules** (`mcp/`) plus structured resources (`animeflux://mcp-workflow`, `animeflux://editing-style-guide`, `animeflux://episode-board`, `animeflux://cameras`, `animeflux://poses`, `animeflux://fx-macros`, `animeflux://environments`) let AI agents drive every stage from Writers' room and 3D blocking to V2V generation, STT-safe editing, pacing, typography, and 5.1 broadcast mastering.
- **Uniform high-precision telemetry contract:** Audio analysis & mastering at `48 kHz` / `0.1 ms` timestamps / `0.01 dB` amplitude; lossless `16 kHz` PCM STT (`0 ms` codec delay); frame-exact `0.01 IRE` / `0.001 fps` video scopes; and exact `frameDurationMs` + world-meter/Euler-degree 3D stage telemetry.
- **Live sync & safety:** Changes an agent makes appear in the open studio UI within seconds, record into undo history, take automatic DB backups before destructive actions, and surface agent-triggered renders right inside the shared Queue page.

## Requirements

- Node.js 22.13 or newer. The studio uses the built-in `node:sqlite` module, which is available from that version.
- ffmpeg and ffprobe on the `PATH`. The studio calls them for encoding, mixing, mastering and media checks.
- Windows is the platform the studio has been built and tested on. Several of the local engines are Windows-only (see Status and limits).

Optional:

- An ElevenLabs key for voices, voice design, voice cloning, sound effects and music.
- An OpenAI key for character sheets, concept views and background painting with gpt-image. Without it, the studio writes the prompt for the ChatGPT app and you paste the picture back.
- A fal.ai key for Meta Muse Video 2, Muse Image 2, Kling 4.5 Preview, Kling 4.0 R2V, Seedance 2.0 / 2.5, and ElevenLabs Scribe v2 / Whisper STT.
- A local MiniMax H3 install in the `local-h3/` folder, for video that runs on this computer. It runs through `local-h3/bin/sd-cli` when its model files are complete, and otherwise through ComfyUI at `H3_COMFY_URL`.
- A local Drama 3 install, for character voices.
- A local Stable Audio 3 install, for sound effects and music made on this computer.
- A local OpenAI-compatible speech server, such as Kokoro, for voices that run on this computer.
- An NVIDIA GPU, for NVENC encoding and the local engines.

Generating images, voices and video with ElevenLabs, OpenAI or fal.ai costs money, and each provider bills by its own rules. For a Seedance video, the Screening export dialog shows an estimate before the render, using the per-second rates in `src/core/videoPricing.ts`. The cost of each video render is recorded and shown in the gallery. The studio shows no cost estimate for voice, sound or picture calls. Local engines cost nothing per use.

## Quick start

1. Clone the repository (`git clone https://github.com/monstercameron/AnimeFluxStudio.git`) and open a terminal in its folder.
2. Install the dependencies:

   ```bash
   npm install
   ```

3. Start the studio:

   ```bash
   npm run dev
   ```

4. Open the address that Vite prints in the terminal. It is `http://localhost:5173` unless that port is in use. The first start creates `animeflux.sqlite` in the repository root, with a demo scene you can try features on.

Every page has its own address (`/cast`, `/scenes/<id>`, `/editor?cut=<id>`), so reload, the back button and copied links work.

To check the install, run `npm run check` (type check and unit tests) and, with ffmpeg installed, `npm run test:episode`.

### Adding keys

Keys are optional, and the studio runs without them. There are three ways to give it a key, and the first one found is used, in this order:

1. An environment variable: `ELEVENLABS_API_KEY`, `OPENAI_API_KEY` or `FAL_KEY`. Set it in the terminal, in the system environment, or in a `.env` file in the repository root (copy `.env.example`; `.env` is in `.gitignore`).
2. A key typed into the Settings page. Before it is kept, the service is asked to accept it. ElevenLabs and OpenAI are asked with a read-only call that lists voices or models. fal.ai is asked the first time a video is made, because asking costs a render.
3. A keys file. In Settings you give the path to a text file and the name of the key in it, such as `OPENAI_API_KEY`. The studio reads only that one line when it needs the key. The default location is `~/.animeflux/keys.env`, or the file named in `ANIMEFLUX_KEYS_FILE`. Keeping keys in a file outside the repository means a project folder can be shared or published without them.

What the code does with keys:

- A key is never written to the database, and the logs are scrubbed of key values.
- A key typed into Settings is saved as plain text in `studio-settings.json`, beside the database file. That file is in `.gitignore`.
- The Settings page shows only the last four characters of a key.
- A key is sent only in the request header to the service it belongs to. The OpenAI address can be changed in Settings or with `OPENAI_BASE_URL`, and the key then goes to that address. A caller, such as an AI agent, that names a different address for one call must bring its own key: the saved key is never sent there.
- The fal.ai key is only sent to addresses under `fal.run`.

## Using it from an AI agent

The MCP server exposes the same database as the page. Start it with:

```bash
npm run mcp
```

It speaks MCP over stdin and stdout. It is meant to be started by your AI client, not used from the terminal. A generic client configuration looks like this, with the path changed to where the repository is on your computer:

```json
{
  "mcpServers": {
    "animeflux-studio": {
      "command": "npx",
      "args": ["tsx", "/path/to/AnimeFluxStudio/mcp/server.ts"]
    }
  }
}
```

Keep `npm run dev` running while an agent works. Changes the agent makes appear on the open page within a few seconds. The full tool list, the resources and the scene workflow are in [`mcp/README.md`](mcp/README.md).

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the studio: the Vite dev server, the page and the database API, at `http://localhost:5173`. |
| `npm run build` | Type checks `src/` and builds the page into `dist/`. |
| `npm run preview` | Serves `dist/` as static files. The database API is not included, so the built page cannot load or save shots. Use it only to check the build. |
| `npm run mcp` | Starts the MCP server on stdin and stdout, for an AI client to launch. |
| `npm run typecheck` | Type checks `src/`, then `server/`, `mcp/`, `tests/`, `scripts/` and the Vite configs. |
| `npm test` | Runs the unit tests in `tests/` with Node's test runner. |
| `npm run test:episode` | Drives the MCP server through a sample episode in a temporary database, with real FFmpeg. |
| `npm run check` | Runs `typecheck` and then `test`. |
| `npm run demo:build` | Builds the static demo into `docs/` from the project on this computer: a snapshot of its data, its media made small, and the page. Needs FFmpeg. Sends and generates nothing. |
| `npm run demo:preview` | Serves `docs/` the way GitHub Pages does, at `http://localhost:4173/AnimeFluxStudio/`. |

## Configuration

The studio reads these environment variables. None is required.

| Variable | Read by | What it does |
| --- | --- | --- |
| `ANIMEFLUX_DB_PATH` | server, MCP server | Path of the SQLite database. Default: `animeflux.sqlite` in the repository root. |
| `ANIMEFLUX_SETTINGS_PATH` | server, MCP server | Path of the settings file. Default: `studio-settings.json` beside the database. |
| `ANIMEFLUX_SERIES` | MCP server | The series this MCP connection starts in. Default: the series open in the studio. |
| `ANIMEFLUX_LOG_LEVEL` | logger | Level of the logs kept: `debug`, `info`, `warn` or `error`. Default: `info`. |
| `ELEVENLABS_API_KEY` | key lookup | ElevenLabs key. Used ahead of a typed key or a keys file. |
| `OPENAI_API_KEY` | key lookup | OpenAI key. Used ahead of a typed key or a keys file. |
| `FAL_KEY` | key lookup | fal.ai key. Used ahead of a typed key or a keys file. |
| `OPENAI_BASE_URL` | OpenAI requests | Address for OpenAI requests. An address saved in Settings is used first. Default: `https://api.openai.com/v1`. |
| `LOCAL_TTS_URL` | voices | Address of a local OpenAI-compatible speech server. Default: `http://127.0.0.1:8880/v1`. |
| `H3_COMFY_URL` | video | ComfyUI address used for MiniMax H3 when `sd-cli` is not ready. Default: `http://127.0.0.1:8188`. |
| `ANIMEFLUX_KEYS_FILE` | key lookup | Default path of the keys file. Default: `~/.animeflux/keys.env`. |
| `ANIMEFLUX_ELEVENLABS_KEY_VARIABLE`, `ANIMEFLUX_OPENAI_KEY_VARIABLE`, `ANIMEFLUX_FAL_KEY_VARIABLE` | key lookup | The name of each service's line in the keys file, if your file uses other names. Defaults: the three key names above. |
| `ANIMEFLUX_EXTRA_MEDIA_ROOTS` | file checks | Extra folders (separated by `;` on Windows, `:` elsewhere) whose files a caller may name as reference pictures, guides or voice samples. Default: only `assets/` and `exports/`. |
| `ANIMEFLUX_DRAMA3_ROOT` | Drama 3 voices | Folder of the Drama 3 install. Default: `local-drama3/` in the repository root. |
| `ANIMEFLUX_DRAMA3_DISK_EXPERTS` | Drama 3 voices | Set to `1` to keep the Drama 3 experts on disk, for a graphics card with less memory. |
| `STABLE_AUDIO_PYTHON` | Stable Audio 3 | Python executable for the Stable Audio worker. Default: the virtual environment in `local-stable-audio/.venv`. |
| `STABLE_AUDIO_HUB_DIR` | Stable Audio 3 | Folder of the Stable Audio 3 model files. Default: `local-stable-audio/models/hub`. |
| `STABLE_AUDIO_PORT` | Stable Audio 3 | Port of the local worker. Default: `7864`. |
| `STABLE_AUDIO_URL` | Stable Audio 3 | Address of a running Stable Audio worker. Default: `http://127.0.0.1:<STABLE_AUDIO_PORT>`. |
| `SA3_ALLOWED_HOSTS` | Stable Audio worker | Extra host names the worker answers to, comma-separated. Default: localhost only. |
| `CUDA_PATH` | local GPU engines | CUDA folder, whose runtime directories are added to the path for the local engines on Windows. |

Variables can be set in the shell or in a `.env` file in the repository root. A value already set in the shell wins over the file. [`.env.example`](.env.example) lists every variable with a comment.

## Safety

The studio holds paid keys and can be driven by an AI agent, so it limits what a caller can make it do. The full list is in [`SECURITY.md`](SECURITY.md).

- Files a caller names for upload (guide videos, reference pictures, voice samples) must be inside `assets/` or `exports/`. An agent that has read untrusted text cannot be steered into sending a file from elsewhere on the disk.
- Saved keys go only to the service they belong to, at the address set in Settings.
- Local engine addresses named by a caller must point at this computer.
- The data routes answer only to localhost, numeric addresses and host names listed in Vite's `server.allowedHosts`, and they refuse writes from other web pages.
- Destructive agent tools take a database backup first.

## Project layout

```
src/                 The page: React components in src/studio, Three.js viewport in src/renderer,
                     and the shared logic and types in src/core
server/              Studio server: database, tRPC router, job queue, provider clients,
                     media handling and episode rendering
mcp/                 MCP stdio server, its tool modules and resources
scripts/             test-episode.mjs, the end-to-end episode check; build-demo.ts and
                     serve-demo.mjs, which make and serve the demo
tests/               Unit tests for core and server code
docs/                Guides, production notes and the original design plan, and the demo
                     site (index.html, 404.html and demo/), which GitHub Pages serves
local-h3/            Local MiniMax H3 model files and runtime (not in git, created by you)
local-stable-audio/  Stable Audio 3 worker script (sa3_worker.py) and its runtime
assets/              Generated media: audio, characters, environments and plates, voices,
                     edit media and episode media (created at run time)
exports/             Screening and episode renders (created at run time)
backups/             Database snapshots (created at run time)
logs/                Daily JSON-lines logs and config.json (created at run time)
dist/                Output of npm run build
animeflux.sqlite   The database, with its -wal and -shm files (created at first run)
studio-settings.json Defaults and key settings (created when settings are saved)
```

## Documentation

- [`docs/devlog.md`](docs/devlog.md): chronological engineering & production devlog covering Muse Video 2, Kling 4.5, *The Gate of Two Rains* passes, STT cut guard, Satsuei, pacing, and 5.1 mastering.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how the processes, the database, the shot and episode pipelines and the job system fit together, for developers.
- [`docs/GETTING-STARTED.md`](docs/GETTING-STARTED.md): getting started.
- [`docs/production-lessons.md`](docs/production-lessons.md): notes from taking one episode through the studio from blocking to a mastered film.
- [`docs/seedance-minmax-playbook.md`](docs/seedance-minmax-playbook.md): a minimum and maximum production playbook for Seedance 2.0 and 2.5.
- [`docs/seedream-prompting-guide.md`](docs/seedream-prompting-guide.md): Seedream prompting for anime, with multi-reference guidance.
- [`docs/seedance-audio-and-lipsync.md`](docs/seedance-audio-and-lipsync.md): notes on audio, lip sync and the post-mux pipeline for Seedance.
- [`docs/design-plan.md`](docs/design-plan.md): the original design plan, kept for history.
- [`mcp/README.md`](mcp/README.md): the MCP server, its tools and resources.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): contributing.
- [`SECURITY.md`](SECURITY.md): security policy.

## Status and limits

AnimeFlux Studio is version 0.1.0. It has been built and tested on Windows. Expect rough edges.

- Video: fal.ai (**Meta Muse Video 2**, **Kling 4.5 Preview**, **Kling 4.0 R2V**, and the four **Seedance 2.0 / 2.5** tiers) plus local **MiniMax H3** on this computer.
- Images: OpenAI `gpt-image` for character sheets/concept views and fal.ai **Muse Image 2** (`$0.01/img`) for 2D cel first-frame repaints, Master Style Keyframes, and location plates. Without an OpenAI key, sheets can still be made in the ChatGPT app and pasted back.
- Voices & STT: ElevenLabs, Windows built-in voices, Drama 3, and local OpenAI-compatible TTS; STT timed transcripts via fal.ai Scribe v2 / Whisper (or OpenAI Whisper).
- Sound & Mastering: ElevenLabs or local Stable Audio 3 for synthesis, plus built-in FFmpeg 48 kHz float restoration (`afftdn`/`anlmdn`/`adeclip`/`adeclick`), multi-stem SFX layering, and Stereo / 5.1 Surround mastering.
- A Seedance request takes at most nine reference pictures (Meta Muse Video 2 accepts up to 20 image refs + 5 audio refs). Seedance 2.0 and 2.0 fast render 720p when 1080p is asked for.
- The Windows voices, the Drama 3 engine, the CUDA path lookup and the ChatGPT app launcher are Windows-specific. The ChatGPT launcher runs PowerShell to start the installed app.
- `npm run preview` does not include the database API. Use `npm run dev` to work.
- There is no sign-in and no multi-user mode. The studio is meant to run on one person's computer.
- The automated test suite (**480 tests across 25 suites**) covers shared core logic (`src/core`), server pipelines (key handling, log scrubbing, path/host checks, World Bible RAG & script checker, Muse 2 & Style Bible, Render QA gate, Satsuei grading, STT transcripts, Google Fonts & title cards, MP4 chapters & soft subtitles, pacing tracker, broadcast scopes, and 5.1 mastering), and MCP tool registration. `npm run test:episode` covers the episode path end to end. The browser UI and 3D viewport have no headless browser E2E suite yet.

## Licence

AnimeFlux Studio is released under the MIT licence. See [`LICENSE`](LICENSE).
