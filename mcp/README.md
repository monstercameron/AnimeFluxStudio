# Anime Bones Studio — MCP Server

Programmatic Model Context Protocol (MCP) server for **Anime Bones Studio**, backed directly by the normalized WAL-mode SQLite database (`anime-bones.sqlite`; scene data is fully normalized, the one deliberate exception being the undo-history snapshots described below). Any mutation made via MCP is automatically picked up live by the open Three.js Studio UI within ~1.5 seconds.

## Architecture

The server uses a modular plugin registry (`mcp/registry.ts`) so adding a new tool domain takes a single file implementing `McpToolModule`:

- `mcp/server.ts` — Stdio MCP entrypoint (all diagnostics logged to `stderr`; `stdout` stays pure JSON-RPC)
- `mcp/registry.ts` — `McpContext`, `McpToolModule`, `registerModules`, and shared Zod schemas
- `mcp/resources.ts` — Read-only MCP resources (`anime-bones://stats`, `cameras`, `poses`, `fx-macros`, `shots`, `environments`, `episode-board`)
- `mcp/tools/shots.ts` — `get_db_stats`, `list_shots` (with each shot's place in the story and the pinned shot), `get_shot`, `create_shot`, `update_shot_settings` (incl. `playbackMode`, `collisionMode`, `showCollisionContacts`), `reset_samurai_duel`
- `mcp/tools/actors.ts` — `add_actor`, `update_actor` (incl. hand props), `remove_actor`
- `mcp/tools/keyframes.ts` — `list_pose_presets` (built-in + custom), `list_bone_limits`, `set_keyframe` (partial `bones`, additive `boneDeltas`), `patch_bone`, `patch_root`, `delete_keyframe`
- `mcp/tools/poses.ts` — `save_pose_preset`, `delete_pose_preset`, `get_pose_at_time`, `copy_keyframe`, `shift_keyframes`, `set_easing_range`
- `mcp/tools/ik.ts` — `get_joint_positions`, `solve_limb_ik`, `plant_feet` (headless FK/IK on the real rig)
- `mcp/tools/collision.ts` — `check_collisions`, `resolve_collisions`
- `mcp/tools/cameras.ts` — `list_camera_presets`, `set_camera_preset`, `add_camera_cut`, `update_camera_cut`, `remove_camera_cut`, `replace_camera_cuts`
- `mcp/tools/fx.ts` — `list_fx_macros`, `add_fx_macro`, `update_fx_macro`, `remove_fx_macro`, `clear_fx_macros`
- `mcp/tools/environment.ts` — `list_environment_presets`, `get_environment`, `apply_environment_preset`, `update_environment`, `list_stage_prop_kinds`, `add_stage_prop`, `update_stage_prop`, `remove_stage_prop`, `clear_stage_props`
- `mcp/tools/history.ts` — `undo`, `redo`, `list_history`, `restore_revision`, `create_backup`, `list_backups`, `list_backup_shots`, `restore_shot_from_backup`
- `mcp/tools/characters.ts` — `list_character_sheets`, `build_character_sheet_prompt`, `generate_character_sheet`
- `mcp/tools/seedance.ts` — `compile_seedance_prompt`, `get_shot_list` (the whole story as passes with prompts, reference pictures, estimated cost, the takes made of each pass and which clips are still needed; reads only)
- `mcp/tools/scenes.ts` — the episode board, scenes, script lines, voicing and placing shots in scenes (see Scenes and script)

## Motion

- **Interpolation.** `easeInOut` keys form an auto-clamped cubic spline, so a move authored as several keys flows through them instead of stopping at each one. `easeIn` accelerates into the next key (strikes), `snapOut` recoils out of a contact, `overshoot` settles past and back, `linear` is constant speed, and `hold` is stepped (holds, then pops).
- **Playback mode** (`update_shot_settings.playbackMode`). `smooth` (the default) evaluates at display rate. `stepped` holds each drawing on the shot's fps/cadence grid (anime on 1s/2s/3s).
- **Hitstops** freeze the pose on the contact frame, then catch up over a short window, so the motion doesn't skip.

## Collision

Characters, blades, stage props and the ground use capsule colliders that follow the rig (`src/renderer/collision.ts`). The same code runs in the Studio and in the MCP server.

- `collisionMode: "resolve"` (the default) bakes a smoothed root-correction track, which pushes characters apart, out of props and up out of the ground. Characters ease apart over a few frames rather than snapping. The track rebakes automatically whenever keys, actors or props change.
- `"detect"` only marks contacts (red: body or blade hit, yellow: blade clash, blue: ground or prop); `"off"` disables collision.
- `check_collisions` reports overlap intervals per part pair, either as played back (`view: "playback"`) or as authored (`view: "authored"`).
- `resolve_collisions` writes the fixes into the keyframes themselves: it moves roots and nudges limbs that pass through their own body.
- Blade-to-blade contact (a clash) is intended and is never pushed apart.

## Safety: undo/redo and backups

- **Undo history.** Every change to a shot is recorded per shot, whether it comes from an MCP tool (labelled with the tool name) or from the Studio ("Studio edit"). Use `undo`, `redo`, `list_history` and `restore_revision`.
  - Revisions are full shot snapshots stored as JSON in `shot_revisions`. This is the one deliberate exception to the normalized schema: it makes restores exact and independent of schema details.
  - Rapid repeats of the same tool on the same target within 1.5s are merged into one revision.
  - The newest 300 revisions per shot are kept.
  - A new edit after an undo clears the redo stack.
- **Backups.** Whole-database snapshots are taken with SQLite `VACUUM INTO` and saved to `backups/` next to the database file.
  - Automatic backups happen at MCP startup, every 10 minutes while edits are happening, and before every destructive tool: `reset_samurai_duel`, `create_shot`, `remove_actor`, `replace_camera_cuts`, `clear_fx_macros`, `clear_stage_props`, `apply_environment_preset`, `delete_pose_preset`, `restore_shot_from_backup`, `restore_revision`, `resolve_collisions`, `set_easing_range`, `delete_scene`, `delete_world_entry` and `write_scene_script`.
  - The newest 30 automatic backups are kept. Manual backups (`create_backup`) are never pruned.
  - `restore_shot_from_backup` copies one shot back into the live database. It can be undone.

## Scenes and script

The studio follows the order a series is made in: story, scenes and script, voice, blocking, sound, video, then the cut. An episode is told in scenes, a scene has a script (action lines, dialogue lines and sound cues) and its shots, and each scene's progress through the six stages (script, voice, blocking, sound, video, cut) is worked out from what exists. Nobody ticks stages by hand. The person watches the Scenes tab, which follows every change within a couple of seconds.

The flow for an agent:

1. `get_episode_board` first. It lists episodes with their scenes and each scene's stage progress and `nextStage`, scenes not in an episode yet, and shots in no scene. The same board is the resource `anime-bones://episode-board`.
2. `create_scene` in an episode (episode ids come from the story), then write the script with `write_scene_script` (the whole script at once) or `add_script_line`, `update_script_line`, `delete_script_line` and `move_script_line` for single lines. Dialogue lines name their speaker with `characterId`. Use `get_scene` to read a scene back.
3. `voice_scene_lines` speaks the dialogue with each speaker's assigned voice and places the takes in the scene's shot, one after another in script order. Real lengths are measured from the files. This calls the voice provider assigned to each speaker, which may be a paid service, so pass `lineIds` to voice only what you mean to. Lines that already have a current take are skipped unless `redo` is set. A failed line is reported and does not stop the rest.
4. `fit_shot_to_dialogue` sets a shot's length to end just after its last voiced line.
5. Blocking, sound and video use the shot tools. `set_working_shot` pins this connection's default shot, so shot tools called without a `shotId` work on it. `get_shot_place` and the `place` on each `list_shots` entry say where a shot sits ("Episode 1, scene 2, shot 1").
6. `add_shot_to_scene` makes a new blank shot in a scene, and `attach_shot_to_scene` puts an existing shot into a scene (`sceneId: null` takes it out of every scene). `move_scene` reorders scenes or moves one between episodes, `update_scene` changes title, summary and location, and `delete_scene` removes a scene and its script while keeping its shots as loose shots.

Notes:
- Editing a voiced line's words keeps its take but marks it `voiceStale`; run `voice_scene_lines` with `redo` to speak it again. In `write_scene_script`, a line sent with the `id` of an existing line keeps that line's voiced take; lines left out are removed (their takes stay in their shots).
- `delete_scene` and `write_scene_script` take an automatic database backup first.
- Everything works in the series this connection is in (`list_series`, `switch_series`). Ids from another series are refused as not found.
- Scene errors come back as an error result with a message that can be shown as it is. Each call is in the logs (see Logs); `area: "mcp-scenes"` has the counts, such as how many lines were voiced or failed.

## Render queue

Everything handed to a service that takes a while lands in one queue, stored in the shared database. That covers voice lines, sound effects, music, voice designs, pictures, videos, guide videos and exports. The services are ElevenLabs, OpenAI, fal.ai, ComfyUI, the local GPU, the built-in Windows voices, a local speech server and ffmpeg. Jobs started by an agent appear in the studio's Queue tab next to the person's own, marked as started by an agent.

- Each job has a `service`, a `kind`, a `label` and a `status`:
  - `queued` means it is waiting its turn, at the service or here.
  - `running` means it is being made.
  - `done`, `failed` and `cancelled` mean it has finished.
  - `interrupted` means the process doing it stopped first.
- Jobs also carry `progress` (0–1 when the service reports it), a `detail` line with the service's latest word (for example "Number 2 in line at fal.ai"), `shotId`, `sceneId`, `refId` (what it made), `outputPath`, `error` and `source` (`studio` or `mcp`).
- Tools:
  - `list_queue` lists running jobs first, then queued ones, then finished ones newest first. It can filter by `activeOnly`, `seriesOnly` and `service`.
  - `get_job` returns one job by id.
  - `clear_finished_jobs` removes finished jobs from the list; the files they made are kept.
- Finished jobs are kept for 14 days, up to the newest 400.

## Logs

The studio server, every MCP connection and the browser write structured logs to `logs/YYYY-MM-DD.jsonl` next to the database, one JSON object per line. Each entry has `time`, `level`, `source` (`server`, `mcp`, `client`), `area`, `event`, `data`, `durationMs`, `error`, `requestId` and `series`.

- Every tRPC call and every MCP tool call is logged with its duration and outcome. Domain code adds what happened inside: provider, fallback, counts, files, and why something failed.
- API keys, tokens and secrets are scrubbed before anything is written. Key values are registered with the logger when they load, and key-shaped strings and secret-named fields are redacted.
- Tools:
  - `log_summary` gives counts and grouped warnings and errors. Start here.
  - `read_logs` filters by time span, level, source, area, event, text, requestId or series.
  - `set_log_level` sets the kept level for every process (default `info`; `debug` also keeps every read the studio makes).
- Files older than 14 days are deleted. Past 50 MB in a day, only warnings and errors are kept.
- In code, use `createLogger('<area>')` from `server/logger.ts` on the server, and `createClientLogger('<area>')` from `src/core/clientLog.ts` in the browser. Never use `console.log` in server or MCP code: stdout is the MCP protocol.

## Running Manually

### Writers’ Room world bible

The browser and MCP server share the project database. Open **Writers’ Room → World bible** to fill the starter records, or use the following tools.

| Tool | Use |
| --- | --- |
| `list_world_templates` | Discover template IDs, field keys, and writing prompts. |
| `list_world_entries` | Search titles, text, and sources. Optionally filter by template or canon status. |
| `get_world_entry` | Read one record by ID, including outgoing links and revision. |
| `create_world_entry` | Create another record from a template. |
| `update_world_entry` | Send the ID, last-read revision, and fields to change. Omitted fields are preserved. |
| `delete_world_entry` | Remove an entry by ID and revision after clearing incoming links. |

For example, get `starter-faction` and use the returned revision with `update_world_entry` to fill its `purpose` field. Each standard starter is created once per database. Deleting one keeps its template available for future entries.

### Video editor and audio scopes

Use `list_series` and `switch_series` to choose the production for this connection. The editor works on one saved cut per series. Read `get_video_sequence` for its revision, clip IDs, frame ranges and output settings. Find videos with `list_gallery` using `kind: "video"`. Set `allSeries: true` to include unassigned studio files. Use `inspect_video_source` for a file’s duration or `import_video_source` for a local file.

Pass the current revision and an ordered operations array to `edit_video_sequence`. The following example uses a path placeholder from the Gallery. It creates a portrait cut and applies ink outlines after the first second.

```json
{
  "revision": 0,
  "operations": [
    {"op":"settings","name":"Opening","ratio":"9:16","fps":24},
    {"op":"add","path":"assets/example.mp4","as":"opening","start":0,"end":2},
    {"op":"split","clip":"opening","frame":24,"rightAs":"beat"},
    {"op":"update","clip":"beat","effect":"ink","twos":true}
  ]
}
```

The entire batch saves once. A failed edit leaves the saved revision intact. Use a `move` operation with `before` to insert before another clip, or omit it to move to the end. A `remove` operation takes a clip ID. The response returns current IDs and resolves batch aliases. The open editor picks up saved changes and keeps any unsaved local draft available.

Call `render_video_sequence` with the returned revision and `mode` set to `preview` or `export`. Use `analyze_audio` on a source or on the returned media path to check the mix after trims and mutes. Results include a waveform and spectrogram PNG, peak and RMS levels in dBFS at quarter-second intervals, and likely speech timestamps. Timestamps are seconds from the start of the named file. Pass `nextStartSeconds` as the next `startSeconds` to cover longer material. Set `includeImage: false` for numeric output only.

### Picture and sound

Sequence `settings` and clip `add` / `update` accept `brightness` (−1 to 1), `contrast` and `saturation` (0 to 2), `gainDb` (−60 to +12), and `balance` (−1 left to +1 right). Neutral values are 0, 1, 1, 0 and 0 respectively. Clip grading follows its anime effect. Master grading follows the composed overlays and subtitles. Clip and master gain add in dB. Each balance control attenuates the opposite channel independently.

In `settings`, choose `resolution` (480, 720, 1080 or 2160 pixels on the short edge) and `channelMode` (stereo or mono). Mono sources are centered on both channels. Mono output averages the final left and right signals. Existing cuts default to 720 and stereo.

Call `analyze_sequence_audio` with the saved revision, `startSeconds`, and `windowSeconds` (up to 30) to inspect the actual mix without rendering video. The returned times and frame numbers use sequence coordinates. Read `channelLevels` for the whole window and `levels[].channels` for each frame. Stereo returns left then right, with null dBFS for silence. Set `includeImage` to false for numeric readings only.

### Transitions and composition

In an `edit_video_sequence` batch, use a `set_transition` operation on the incoming clip. `dissolve` and `wipe` blend moving footage from the outgoing source after its out point, holding its final picture if the source ends. They require a preceding clip. `fade` opens from black and can also open the sequence. The transition runs within the incoming clip, up to its length. Audio and timeline markers keep their timing. Set `transition` to null to restore a hard cut.

Layers use absolute sequence seconds with an exclusive end. Times round to the nearest sequence frame with a one-frame minimum. Preview and MP4 export burn in visible layers in array order, with the last on top. A shorter cut shows only the portion within its duration. Images use a Gallery path, the first image frame, optional opacity (0–1) and a bounding box scaled relative to the canvas. Text supports line breaks, wrapping, an optional hex color and font size relative to canvas height. Positions include center, top, bottom, and the four corners.

```json
[
  {"op":"set_transition","clip":"incoming_clip_id","transition":{"kind":"dissolve","seconds":0.5}},
  {"op":"add_layer","as":"opening","content":{"kind":"title","text":"Lantern Duel","start":0,"end":1.5}},
  {"op":"add_layer","content":{"kind":"image","path":"assets/crest.png","start":0,"end":3,"anchor":"top-right","scale":0.2,"opacity":0.8}},
  {"op":"add_layer","content":{"kind":"subtitle","text":"[blades clash]","start":10.25,"end":11.4}}
]
```

Read `get_video_sequence` for layer IDs. The `replace_layer` operation takes the full replacement content and keeps the ID and stacking position. The `move_layer` operation accepts an optional `before` reference and moves to the top when omitted. The `remove_layer` operation takes the ID or batch alias.

### Waveform markers

For frame-level evidence, call `analyze_sequence_audio` on the saved revision or `analyze_audio` on the rendered file with its `frameRate`. Inspect a short window around the sound. Each level includes peak and RMS. The `attacks` array gives candidate impact times, peak levels and rises in dB, measured in 5 ms windows. Audition a candidate before labeling it as a particular sound. Omit `includeImage` to receive the waveform and spectrogram alongside the numeric results.

`get_video_sequence` returns named markers with a stable ID, absolute sequence time in seconds, zero-based frame at the current frame rate, and `inRange`. Markers stay at their timeline time when clips move or the frame rate changes. Shortening the cut can leave a marker outside it. Move it back inside the cut to use it.

Pass these operations to `edit_video_sequence` to mark a strike at 10.25 seconds in a 24 fps cut and start a flash there. An existing clip boundary is reused. Inside a clip, the editor splits it and applies the effect to the segment starting at the marker.

```json
[
  {"op":"add_marker","as":"strike","label":"Blade hit","frame":246},
  {"op":"effect_at_marker","marker":"strike","effect":"impact"}
]
```

Use a `cut_at_marker` operation with a marker ID to split without assigning an effect. Use an `update_marker` operation with a new `label` or `frame`, or a `remove_marker` operation, to change or delete a marker. For clip-source waveform times, add `round((sourceSeconds - clip.start) * fps)` to `timelineStartFrame`. A delivery starts at file frame zero. To mark a sound from an excerpt, add the export’s `settings.range.startFrame` to its file frame. Check the source cut ID and revision before applying the marker.

### Launch

```bash
npm run mcp
```

Optional environment variable:
- `ANIME_BONES_DB_PATH` — Override the SQLite file path (defaults to `<repo>/anime-bones.sqlite`).

## Editing an episode

Use `list_episode_cuts` to find a timeline, or `create_episode_cut` to make one. Named cuts accept a Writers’ Room episode ID. The series timeline remains accessible by omitting `cutId`. To build a rough cut from scenes and finished shots, call `plan_episode_assembly` and inspect the missing-shot and voice-take reports, then call `assemble_episode_cut`.

Human reviewers can attach notes at the playhead or to the current in/out range in **Review notes**, then save the cut. Agents can read open items with `list_episode_review_notes`, filtered by department. Use an `add_review_note` operation in an `edit_episode_timeline` batch, with `frame`, optional exclusive `endFrame`, `area` and `text`. In the same batch as the corrective edit, send an `update_review_note` operation with the marker ID, `status: "resolved"` and a short `resolution`. Either interface can reopen it. Notes move with ripple edits and travel in the cut package.

To edit sound ahead of picture, use an `add_placeholder` operation with a shot label and frame count. This inserts portable black leader at the cut’s current rate. Place dialogue, Foley, score and graphics on the resulting timeline. When animation is ready, use a `replace_clip_source` operation with the slot ID, Gallery path and an optional source in point. Replacement keeps the slot’s ID, frame length, effects and transitions, so dialogue, captions and following shots retain their timing.

`get_episode_overview` returns a relative `reviewPath` for the correct series and cut. A named cut accepts `&frame=246` in the address to open at that episode frame. **Copy review link** in the editor includes the current playhead frame.

1. Read `get_episode_overview` for the current revision. Use `search_episode_timeline` to locate a line of dialogue, character, marker, file, subtitle or sound cue anywhere in the program. Inspect a particular interval with `get_episode_range`. Frame ranges use an inclusive start and an exclusive end.
2. Save a recovery point with `checkpoint_episode_cut`. Apply ordered operations with `edit_episode_timeline`. Each batch either saves in full or returns an error without advancing the revision. Use the returned revision for the next batch.
3. In an `edit_episode_timeline` batch, add dialogue with an `add_shot_audio` operation using a track ID returned by `generate_voice_line` or the scene voice workflow. Use a `replace_voice_take` operation to audition a different recorded take at the same placement. A `caption_dialogue` operation creates subtitles that follow the cue’s timing and wording. For imported audio use the `import_audio_source` tool, then an `add_audio` operation with `role` set to `dialogue`, `music` or `sfx`. To design a Foley or voice variation, call `create_sound_variation` with a Gallery audio path, source range in seconds, pitch in semitones, speed multiplier and optional filter frequencies. The tool returns a new reusable 48 kHz WAV. Audition it or place it directly with an `add_audio` operation. In the editor open **Episode sound → Sound design** on a selected cue.
4. Trim, loop, fade, pan or move a cue with an `update_audio` operation. `at` is an episode time in seconds. `atMarker` accepts a marker ID or an alias from the same batch. Set gain, balance, mute and solo on the production, dialogue, music or effects bus with a `set_bus` operation. For example, a settings operation can set `ducking` to `{"enabled":true,"reductionDb":9,"attack":0.18,"release":0.65}`. Attack and release are in seconds.
5. Review with `review_episode_frames` for a contact sheet, and `analyze_sequence_audio` for per-frame stereo levels, voice activity and a waveform/spectrogram. Set `stem` to isolate one bus. Run `preflight_episode_cut` to check media and cue bounds.
6. Start a delivery with `start_sequence_export`. Poll `get_sequence_export` with the returned job ID from any connection in the same series. The export uses a snapshot of the requested revision. Pass `range` for an excerpt, or `stem` for a 48 kHz float WAV. Export history includes the actual encoder and the final file path. `cancel_sequence_export` discards an unfinished delivery.

For a portable handoff, `export_episode_package` collects the sequence, referenced media, SRT, WebVTT and the sound cue sheet into one folder. `import_episode_package` opens that folder’s manifest as a new named cut. `get_episode_sidecar` can also return the captions or cue sheet independently.

To bring in a subtitle edit, call `import_episode_captions` with the saved revision and either `content` or an absolute local `filePath`. SRT and WebVTT import their timing and plain text, rounded to sequence frames. `offsetSeconds` shifts the document on the timeline. The default appends new captions. With `mode: "replace_unlinked"`, the import removes obsolete standalone captions while preserving dialogue-linked subtitles, matching IDs and styling. Read `added`, `duplicates`, `removed`, and `outsidePicture` in the result. The editor can import and download these files under **Titles, subtitles & overlays → Caption files**.

### Voice acting and pickups

Use `get_episode_voice_report` on a saved cut linked to a Writers’ Room episode. Filter by speaker or by lines needing a recording, placement, script update or mix review. Each result includes its script line ID, current production take and captioned placements.

1. Copy an actor’s local recording into the Gallery with `import_audio_source`. Pass its returned path and the script line ID to `import_episode_voice_take`. An optional `label` identifies the performance. The first recording becomes current by default and subsequent recordings become alternates. Set `selection` to `alternate` or `current` to choose explicitly.
   Actors can also open **Dialogue pickup list → Line recordings → Record microphone take** on localhost or HTTPS. The input meter shows recording level. Stop, audition the recorded line, name it and save it as a 48 kHz mono WAV. Saved recordings appear through the same `list_line_voice_takes` tool.
2. Call `list_line_voice_takes` to audition the available files before placing dialogue. To select a reading for future assemblies, call `select_line_voice_take` with its `trackId` and the previous selection as `expectedCurrent`. The editor exposes these actions under **Episode sound → Dialogue pickup list → Line recordings**.
3. Use an `add_shot_audio` operation to place the recording in a cut. For an existing cue, call `list_episode_voice_takes` and then use a `replace_voice_take` operation. Set `fitSlot: true` to preserve its duration with pitch-preserving stretch between 0.5× and 2×. Linked captions follow the selected performance.

### Editing and delivering the mix

Use a `detach_clip_audio` operation with a clip ID and destination role to turn embedded camera sound into an independent dialogue, music or effects cue. It extracts the trimmed picture interval to a lossless 48 kHz stereo file, keeps the original clip volume and balance, and mutes embedded playback. The destination bus then controls the cue. The human editor offers the same operation under **Embedded sound**.

For a score handoff, overlap the end of one music cue with the start of the next. Apply a `crossfade_audio` operation with the `outgoing` and `incoming` cue IDs. The default `equal_power` curves sustain perceived level for unrelated recordings. Choose `linear` for in-phase copies of the same material. The overlap determines the fade length. Timing and the other two cue edges stay in place.

A `trim_audio` operation keeps the cue-relative interval `[from, to)` at its existing timeline position. A `split_audio` operation takes an absolute `at` time or `atMarker`. Both preserve fades, loop phase and gain automation. Set `gainPoints` on a cue using offsets in seconds from its start and additive `gainDb` values. The envelope interpolates linearly in dB. To remove a whole program interval and close the gap on every track, use a `ripple_delete` operation with an inclusive start frame and exclusive end frame.

Call `measure_episode_loudness` to check a mix window or an isolated bus. For optional delivery mastering, pass `mastering` to `start_sequence_export`, for example `{"targetLufs":-18,"ceilingDbtp":-1.5,"rangeLu":11}`. The worker measures the program, applies the gain or limiting needed, and measures the delivered file. Read the before/after loudness and true peak from `masteringReport`; `measure_delivery_loudness` also reads a completed file independently. Short or silent passages can have a null integrated loudness. Bus stems are premaster 48 kHz float WAV files. The full mix WAV uses the chosen mastering settings.

Use `list_sequence_exports` with a cut ID to retrieve that cut’s history, or omit the ID to include every cut and older deliveries. A job includes its source frame rate, cut revision and frame range when available. The editor’s **In and out points** can export a video excerpt. **Audio delivery** exports the whole timeline or the marked range as a full mix or a single bus.

For a dubbing session, choose **Music & effects** or pass `stem: "music_effects"` to export, loudness measurement or waveform analysis. This stereo or mono premaster combines the soundtrack and effects buses with the saved levels, gain automation and dialogue ducking. Dialogue and embedded picture sound have separate stems. Place any production ambience needed for the dub on the effects bus.

Use `review_episode_dialogue_balance` with the completed dialogue and music-and-effects job IDs from the same saved revision and frame range. It compares RMS in 20 ms intervals above a configurable voice gate. Each placement reports voice and background level, the margin in dB, time below target and any overlapping voice cues sharing that measurement. Start with `status: "below_target"` to choose lines to audition. Silence is reported separately. **Export history → Dialogue balance** opens the same readings and plays each line in context.

### Delivery presets

| MCP deliveryPreset | Picture | Encoder |
| --- | --- | --- |
| `mp4_h264` | H.264 in MP4 | NVENC or x264 |
| `youtube_sdr` | BT.709 SDR, H.264 High, 4:2:0, variable bitrate, fast-start MP4, AAC-LC at 48 kHz | NVENC or x264 |
| `mp4_av1` | AV1 in MP4 | NVENC or SVT-AV1 |
| `mp4_hevc` | H.265 in MP4 with the hvc1 tag | NVENC or x265 |
| `mp4_evc` | MPEG-5 Part 1 EVC in MP4 with the evc1 tag | XEVE software encoder |

Use `list_delivery_presets` for the current cut’s YouTube target bitrate. `check_video_encoder` tests a real session with the requested dimensions. Both `settings` and individual render requests accept `deliveryPreset` and `encoder` (`auto`, `nvenc`, or `cpu`). Automatic selection keeps the chosen codec when falling back to software. Local player support for AV1, HEVC and EVC varies. Use H.264 to review a cut across browsers. The YouTube preset targets SDR and retains the chosen sequence frame rate and aspect ratio. [YouTube upload settings](https://support.google.com/youtube/answer/1722171)

Run `npm run test:episode` to exercise the public stdio interface, sound mix, checkpoints, frame review, export and cancellation using a disposable database.

Use exact fractional rates for 23.976, 29.97 or 59.94 deliveries. The editor accepts these decimal aliases and retains the corresponding numerator over 1001. At 29.97 and 59.94 fps it displays drop-frame timecode. MCP ranges always use consecutive zero-based frame indices. If a browser needs a different codec for review, `prepare_video_review` returns a cached H.264 viewing URL for the source or delivery.

## MCP client configuration

Copy-paste into Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), or any stdio-compatible MCP host:

```json
{
  "mcpServers": {
    "anime-bones-studio": {
      "command": "npx",
      "args": ["tsx", "/path/to/anime-bones-studio/mcp/server.ts"]
    }
  }
}
```
