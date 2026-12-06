# Getting started

This guide takes you from a fresh clone to a first rendered take. It assumes you can open a terminal.

## What you need

- Node.js 22.13 or newer. The studio uses Node's built-in `node:sqlite`, which needs that version. Check with `node -v`.
- ffmpeg and ffprobe on your PATH. The studio runs both to make guide videos, sound analysis and final renders.
  - `ffmpeg -version` should print a version line.
  - `ffprobe -version` should print a version line.
  - If either command is not found, install ffmpeg and add its `bin` folder to PATH, then open a new terminal.
- API keys for ElevenLabs, OpenAI or fal.ai, if you want those services. The studio runs without them. Local engines do not need a key.

The built-in Windows voices and the Fish Audio Drama 3 engine only work on Windows.

## Install and start

```sh
npm install
npm run dev
```

`npm run dev` starts Vite and the studio server together. Vite prints the address to open. By default it is `http://localhost:5173/`.

The MCP server is separate. Start it with `npm run mcp` only when an AI client such as Claude Desktop will call the studio's tools. See `mcp/README.md`.

## What you see first

The studio opens on the Screening page, with a starter shot: the 60-second samurai duel (`samurai-duel-60s`).

The top navigation lists these pages, in this order:

1. Writers' room (`/story`): the story, its outline and the world bible.
2. Cast (`/cast`): characters, their pictures and their reference sheets.
3. Scenes (`/scenes`): episodes, scenes and their script.
4. Voices (`/voices`): the voice assigned to each character.
5. Screening (`/stage`, also `/`): the 3D stage, where a shot is posed and timed.
6. Sound (`/sound`): the sound cues for a shot.
7. Shot list (`/shots`): the whole story as the requests the video model would be sent, with the prompt, the reference pictures and the estimated cost of every shot. Open a shot to play the takes made of each pass and its guide video; the passes with no finished take are listed at the top as the clips still needed. Read it before you generate anything: it sends nothing.
8. Video editor (`/editor`): the cut, built from takes and audio.
9. Queue (`/queue`): work in progress and finished jobs.
10. Gallery (`/gallery`): the files in `assets/` and `exports/`.
11. Settings (`/settings`): keys, services and defaults.

## Add your keys

Keys are optional until you use a service that needs one. There are three ways to give the studio a key. Use one, or combine them.

**1. Type the key into Settings.** Open Settings, find the field for the service, paste the key into the password box and choose "Save key". "Forget the typed key" removes it.

**2. Set an environment variable.** Set the variable in the terminal before you run `npm run dev`:

| Service | Variable |
| --- | --- |
| ElevenLabs | `ELEVENLABS_API_KEY` |
| OpenAI | `OPENAI_API_KEY` |
| fal.ai | `FAL_KEY` |

In PowerShell, use `$env:FAL_KEY = "your-key"`. In Git Bash, use `export FAL_KEY=your-key`. You can also copy `.env.example` to `.env` in the repository root and set the variable there: the studio and the MCP server load that file when they start, and `.env` is in `.gitignore`.

**3. Point the studio at a keys file.** The file is plain text with a line such as `FAL_KEY=your-key`. Open Settings, enter the path in "Where the file is" and the name of the key in "Name of the key in the file", then choose "Use this file". "Stop using a keys file" removes the link. The name can be `ELEVENLABS_API_KEY`, `OPENAI_API_KEY` or `FAL_KEY`. A leading `export` and surrounding quotes are allowed. The path offered by default is `~/.anime-bones/keys.env`; set `ANIME_BONES_KEYS_FILE` to change it. Keep the file outside the repository.

When more than one source has a key, the studio uses them in this order: the environment variable, then the key typed into Settings, then the keys file. Settings shows which source is in use.

What the studio does with keys, as the code in `server/settings.ts` implements it:

- A typed key is saved in `studio-settings.json`, beside the database. It is not saved in the database, so database backups do not hold it. The file is plain JSON and is not encrypted.
- The logs are scrubbed before each line is written. Key values the studio has loaded, and strings shaped like keys, are replaced with `[redacted]`.
- The Settings page shows the last four characters of the key in use, never the whole key.
- A keys file is read only for the one line you name. Nothing else from that file is kept or shown.
- A key is used only for requests to the service it belongs to.
- Reference pictures, guide videos and voice samples that a caller names must be inside `assets/` or `exports/`. Copy a file there first (the Gallery shows both folders), or list another folder in `ANIME_BONES_EXTRA_MEDIA_ROOTS`.

## Your first project

This walk-through uses only the controls the studio shows. Each step names the control you use.

1. **Create a character.** Open Cast and choose "New character". Fill in the name, role and look. Make the picture: choose "ChatGPT" to paste a picture made in the ChatGPT app, or "This app" to make it with your OpenAI key. Use "Generate here", or "Upload a picture" to use your own. Choose "Save changes", then "Send to shot". The character is added to the starter shot.
2. **Block the shot.** Open Screening. Move the playhead on the timeline and pose a character at that time: drag its joints on the 3D stage, or start from a preset in the edit panel. Each pose is recorded as a key pose at the playhead and shows in the activity list.
3. **Add a camera cut.** Camera cuts are written by an agent over the MCP server (the `add_camera_cut` tool). Cuts a person has not written in the studio are not added by hand. You can see them on the timesheet. In the Camera section of the edit panel, choose "Follow the directed cuts", or turn that off and choose "Hold on one camera" with a preset.
4. **Compile the prompt.** Choose "Export" at the top right of the picture (in the top bar on a narrow window). The export dialog builds the Seedance prompt for the part of the shot you choose under "What to render". The prompt is shown in the Prompt box. The copy buttons copy the prompt, or the prompt and its settings as JSON.
5. **Export the guide video.** In the export dialog, choose "Render the guide video". The studio renders the screening to an MP4 with ffmpeg. This step needs ffmpeg.
6. **Generate a take.** Under "Video model", choose the model. "MiniMax H3, on this computer" runs locally at no cost and needs no key. The Seedance models, labelled "on fal.ai", need a fal.ai key and are billed. The button shows the estimated cost before you start. Choose "Generate the anime take". The finished file is saved under `exports/`, and the dialog lists it.
7. **Put the take in the editor.** Open Video editor and choose "New cut". Choose "Import videos" in the media bin to bring in a file, or open the Gallery. Drag the take from the media bin onto the timeline.
8. **Render.** Choose "Export MP4" to render the whole cut. "Download MP4" appears when the render is ready. "Export range MP4" renders only the marked in and out points.

## Where files go

| Path | What it holds |
| --- | --- |
| `anime-bones.sqlite` (with `-wal` and `-shm` files) | The database: shots, characters, scenes, cuts and the undo history. |
| `studio-settings.json` | Typed keys and the studio defaults. Beside the database. |
| `backups/` | Database snapshots, made automatically and before destructive changes. Beside the database. |
| `logs/` | One JSON line per event, one file per day, and `config.json` for the log level. Beside the database. |
| `assets/` | Character sheets, voice takes, backgrounds and edit media. See `assets/README.md`. |
| `exports/` | Guide videos, generated takes and rendered cuts. |

By default the database is `anime-bones.sqlite` in the project folder. To use another database, set `ANIME_BONES_DB_PATH` to its path before you start the studio. The settings file, logs and backups then move to the folder that holds that file. `assets/` and `exports/` are created in the folder you started the studio from.

## Optional local engines

These engines run on your computer. Each one is optional, and the studio runs without any of them. If an engine is missing, the error message names what is missing (see Troubleshooting).

- **MiniMax H3 (`local-h3/`).** A local video model. The studio runs `local-h3/bin/sd-cli` (or `sd-cli.exe` on Windows) with the models in `local-h3/models/`. When that runtime is not ready, the same model can run on a ComfyUI server at `H3_COMFY_URL`, which defaults to `http://127.0.0.1:8188`. Model files are large and are not committed.
- **Stable Audio 3 (`local-stable-audio/`).** A local sound generator. The studio starts a Python worker (`sa3_worker.py`) that listens on port 7864 by default. Set `STABLE_AUDIO_PYTHON` to the Python program that runs it.
- **Fish Audio Drama 3.** A local voice engine that needs Windows and an NVIDIA GPU with CUDA. Set `ANIME_BONES_DRAMA3_ROOT` to the install folder if it is not in the default place.
- **Local speech server.** Any server that speaks the OpenAI speech API. The studio expects it at `LOCAL_TTS_URL`, which defaults to `http://127.0.0.1:8880/v1`.

The full list of variables is in `.env.example`.

## Troubleshooting

These messages come from the code. Each one names the cause.

- **"The studio has no OpenAI key."** Add an OpenAI key in Settings or as `OPENAI_API_KEY`, or make the picture in the ChatGPT app and paste it in.
- **"The studio has no fal.ai key yet."** The Seedance models need a fal.ai key. Add one in Settings or as `FAL_KEY`. MiniMax H3, on this computer, needs no key.
- **"There is no file at ..."** or **"Your keys file has no line that starts with ..."** The keys file path or the variable name is wrong. Check both in Settings.
- **"This API key is not allowed to ..."** ElevenLabs refused the key for that action. Check the key's permissions in your ElevenLabs account, or use another key.
- **"The built-in voices are only available when the studio runs on Windows."** Use ElevenLabs or another provider, or run the studio on Windows.
- **"The local speech server at ... is not answering."** Start the local speech server, or give that character a different voice.
- **"Exported screening video not found at ... Export the screening MP4 first."** Render the guide video before you generate the take.
- **"sd-cli exited with code ..."** or **"sd-cli completed but did not write ..."** The local MiniMax H3 render failed. The second message names a log file. Open it to see the cause.
- **"fal.ai Seedance submit failed [status]"** fal.ai refused the request. The text after the status code says why.
- **"Duplicate keyframe time ..."** Two key poses are at the same time on one character. Move one of them.
- **"The story changed. Reload the graph before saving."** Another change arrived first. Reload the page, then make the change again.
- **An error that mentions `spawn ffmpeg ENOENT` or `spawn ffprobe ENOENT`** ffmpeg or ffprobe is not on PATH. See "What you need".
- **The server fails at start with an error about `node:sqlite`** Your Node.js is older than 22.13. Run `node -v` and install a newer version.
