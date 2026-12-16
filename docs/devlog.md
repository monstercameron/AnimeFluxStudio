# AnimeFlux Studio — Devlog

Running engineering & production notes for AnimeFlux Studio and the flagship demo short (*The Gate of Two Rains*).

---

## 2026-12-15 — Kling 4.5 Preview 1080p test & Samurai demo polish

### 1. Kling 4.5 Preview on fal.ai: First anime stress test

Tested the newly launched **Kling 4.5 Preview** (`2026-12-14`) on fal.ai against our best action shot from *The Gate of Two Rains* (**Scene 2 — *Steel in the rain*, Part 1**, 15s duel sequence under the Horai Temple Gate).

- **Endpoint tested**: `kling/v4.5-preview/image-to-video` (`start_image_url` + `end_image_url` + multi-cut beat prompt, no video guide input)
- **Output**: `exports/samurai-duel-60s/kling-eval/kling-v4.5-preview-i2v-1080p.mp4` (`1888×1072`, 24 fps, 15.04s, 12.85 Mbps H.264 + 44.1 kHz stereo AAC)
- **Render time**: 4m 02s
- **Cost**: **`$2.96`** (`15s × $0.197/s` at 1080p)

#### Cost comparison (same 15s clip on fal.ai)

| Model | Resolution | Rate/sec | 15s Clip | Full 3m 24s Film (~205s) |
| --- | --- | ---: | ---: | ---: |
| **Kling 4.5 Preview (Draft)** | 480p | `$0.049` | **`$0.74`** | **`$10.05`** |
| **Kling 4.5 Preview** | 1080p | `$0.197` | **`$2.96`** | **`$40.39`** |
| Seedance 2.5 | 480p | `$0.2205` | `$3.31` | `$45.20` |
| Seedance 2.5 | 1080p | `$1.164` | `$17.46` | `$238.62` |
| Kling 4.0 Ref2Video (V2V) | 720p | `$0.188`* | `$2.82` | `$38.54` |
| Kling 4.0 Ref2Video (V2V) | 1080p | `$0.282`* | `$4.23` | `$57.81` |

*\*Kling 4.0 R2V bills `(input + output)` seconds (`2×` output when input = output): `$0.094 × 2` at 720p, `$0.141 × 2` at 1080p.*

> **Headline takeaway**: Kling 4.5 Preview at **1080p** is cheaper than Seedance 2.5 at **480p** (`$2.96` vs `$3.31`), and **`5.9×` cheaper** than Seedance 2.5 at 1080p (`$2.96` vs `$17.46`) — while looking dramatically sharper and more cohesive as theatrical 2D anime.

#### Frame-by-frame visual review (`kling45_sheet.png` vs `seedance25_sheet.png`)

- **Huge wins**:
  - **Linework, lighting & cel fidelity**: True theatrical 1080p seinen anime look — crisp sumi-e ink outlines, raindrops on skin, warm lantern reflections on wet flagstone, and faithful wave patterns on Shiro's haori.
  - **Character & set lock from just 2 keyframes**: Preserved Kuro's red scarf, Shiro's circular back crest (`@image_2`), empty hip scabbards, and the exact Horai Temple Gate architecture across 7+ hard cuts.
  - **Multi-cut prompt obedience**: Nailed wide establishing → OTS behind Shiro → ECU Shiro's eyes in the rain → overhead cut & spark bind → OTS breakaway & dialogue → high-angle wounded sleeve ending.
  - **Native stereo audio**: Rain, ringing steel, and English dialogue generated in-pass.
- **Where missing V2V / 3D guide control still bites**:
  - **`kling/v4.5-preview` has no V2V / reference-to-video endpoint yet** (only `text-to-video`, `image-to-video`, and `draft-to-video` which upscales a Kling 4.5 `draft_id`).
  - At `~11.5–12.5s` during the fast multi-exchange clash, without a 3D guide video to pin sword trajectories, Kuro raises empty hands behind his head (`12s`) and the two hilts/hands merge horizontally with both blades pointing backward (`12.5s`).
  - **Hybrid workflow hypothesis**: Use 3D blocking + painted keyframes (or a cheap 480p Seedance/Kling 4.0 V2V pass for complex sword choreography, or short 5–8s start/end keyframe bridges in Kling 4.5 Draft Mode at `$0.049/s` → `draft-to-video` 1080p on winning takes).

---

### 2. Audit of *The Gate of Two Rains* (Samurai Demo)

Reviewed the live app across **Screening**, **Scenes**, and **Video editor** plus SQLite & 3D solver audits:

- **Script**:
  - Scene 4 summary contradicted the actual script (*"blade is still in its scabbard"* vs Shiro raising Aoi to middle guard and lowering it at the last instant).
  - Scene 3 (*Ten summers ago*) called for wooden sparring swords while the boys used steel `katana` and Genzai had `staff` (*"glowing crystal staff"*) + `show_katana = 1`.
  - `/scenes` showed `4 scenes, 0 finished` (`Next: Sound`) because SFX/music lived in the Video Editor cut rather than per-shot `audio_tracks`, and `genzai`, `young-kuro`, `young-shiro` had unlinked portraits while `kuro`/`shiro` cropped into sheet header text.
- **Edit**:
  - `The Gate of Two Rains` cut (`07674030-1611-4c3d-9a83-7904aa7b70ac`, 22 clips, `03:24:22` @ 24 fps, 151 audio cues, NVENC mastered to `-16.4 LUFS` / `-1.1 dBTP`) passed preflight with 0 issues — but was **not** the default series cut in `video_sequences` (which still loaded an old 15s MiniMax H3 test sequence).
  - Media bin showed truncated raw filenames (`render-seedance-2.5-us-1796...`) and the cut had no synced subtitle layers yet.
  - All source takes are currently 480p drafts (`$107.20` spent across 30 takes).
- **Rigging**:
  - 0 anatomical joint-limit violations across all 7 shots, solid analytical 2-bone IK + foot-planting + baked collision tracks.
  - Self-collisions persisted because `resolve` only offsets roots (478 samples in *Ten summers ago*, 64 in *Steel in the rain*, 55 in *Words at the gate* incl. blade-through-head at 63s, 70 in `pose-lab-seinen`).
  - Left-hand two-handed katana grip drifted 20–28 cm on fast extension/follow-through cuts.
  - 13-bone rig has no wrists, ankles, or clavicles (fixed 28° katana grip tilt; kneeling poses drove boots 13–22 cm below ground before collision lift).
  - Minor metadata drift: `samurai-duel-60s` titled `60s` despite being `39.7s`; `pose-lab-seinen` Kuro set to `shonen` proportions.

### 3. Polish work completed (3 parallel subagents + follow-ups)

DB backed up to `backups/pre-polish-2026-12-16T00-05-59-410Z.sqlite`. All polish items completed and verified:

1. **Rigging & Blocking Polisher** (5 Hz audit across all 7 `demo` shots):
   - Self-collisions: **`685 → 0`** (keyframes `91 → 0`), anatomy violations stayed **`0`**.
   - Two-hand katana grip gaps >10 cm: **`96/138 → 0/138`** via `HeadlessRig` IK.
   - Shiro kneeling raw ground sink: **`18.3 cm → 0.0 cm`** while keeping a grounded kneeling silhouette.
   - Shot/actor cleanup: renamed `samurai-duel-60s` to *"Steel in the rain — Twin Samurai Duel"*, fixed `pose-lab-seinen` Kuro proportion to `seinen`, upgraded Scene 3 (`shot-9d84f344`) to `bokken` (young boys) and `bo_staff` (Genzai) with `0` self-collisions.
2. **Script, Cast & Edit Polisher**:
   - Fixed Scene 4 summary AND `story_episodes` outline contradiction (*"lowers his blade at the last instant"*).
   - Linked all 5 cast sheets in `character_roster` and set verified face-only `portrait_crop` coordinates (`kuro`, `shiro`, `genzai`, `young-kuro`, `young-shiro`) — zero header text clipping.
   - Promoted *The Gate of Two Rains* to the default series cut (`video_sequences`) and added **38 silence-split subtitle layers** (max 2 lines/block, ≤40 chars/line, top-anchored over the Scene 3 title card).
3. **Studio UI & Code Polisher**:
   - Fixed `/scenes` `Sound` stage detection across saved cuts (`server/scenes.ts`) — `/scenes` now reads **`4 scenes, 4 finished`**.
   - Upgraded Video Editor Media bin to readable labels (`Arrival #6 · Seedance 2.5 · 480p · 15s`) in `src/core/binLabel.ts` + `src/studio/CutScenes.tsx`.
   - Added `bokken` and `bo_staff` props across `types.ts`, `props.ts`, `PropBuilder.ts`, `AnimeDummyRig.ts`, `collision.ts`, `Prop3DGallery.tsx`, and `mcp/tools/actors.ts`.
   - Hardened `Portrait.tsx` fallback & crop guards.
   - `npm run check`: **0 TypeScript errors, 312/312 unit tests passing**.

---

### 4. Full E2E Kling 4.5 480p Draft film — Complete

Generated all **15 keyframe-anchored Kling 4.5 480p Draft segments** (`204s` total, **`$9.99`** @ `$0.049/s`), every single one returning a valid 14-day `draft_id` stored in `exports/kling45-draft-e2e/manifest.json`:

- **Saved cut**: `"The Gate of Two Rains — Kling 4.5 Draft"` (`id = 05dec306-d436-4fa9-99ea-0d3f14c523e4`, `19 clips`, `4918 frames`, `204.92s` @ 24 fps, `151` audio cues, `60` layers, `0` preflight issues).
- **Mastered output**: `exports/sequences/The-Gate-of-Two-Rains---Kling-4-5-Draft-e97f8b20-c3e6-4ec4-8d79-46fcb222ab60.mp4` (`38.7 MB`, `h264_nvenc`, 77s render).
- **Loudness mastering**: `-19.2 LUFS / +0.7 dBTP` → **`-16.1 LUFS / -1.3 dBTP`** (`targetMet: true` in 1 pass, `+3.2 dB` gain, `0` peak trim).
- **Contact sheet QA** (`exports/kling45-draft-e2e/full-film-contact-sheet.png`):
  - Huge leap in theatrical anime fidelity, lighting, facial acting (especially Kuro's eyes at ~70s, Genzai's dojo close-ups at 125–145s, the single-frame cross-cut pass at ~165s, and the dawn ending).
  - Splitting the sword fights into 4 tighter 8–11s bridges (`seg05`–`seg08`) dramatically reduced sword drift vs the earlier single 15s pass.
  - Note from QA: inspect `seg08-steel-2b` around `"Then stop me!"` (frame 20 on contact sheet) during playback — if Kuro's hand/hilt gesture looks off, re-rolling just that 11s draft costs `$0.54` before promoting the batch to 1080p.
  - Note: `seg01-arrival` initially returned HTTP 422 (`model_moderated`) due to repeated `"bare in his right hand"` phrasing in the legacy continuity note; rewording to `"drawn katana"` succeeded cleanly in 93s.

---

### 5. God-Tier Anime Engine & MCP Upgrade (P0 + P1 + P2 — All Complete)

Implemented all missing capabilities from our 185-tool MCP audit across 4 parallel engineering streams (**+10 new MCP tools**, **+53 new tests**, **355/355 unit tests**, **`npm run build`**, and **`npm run test:episode`** all green):

1. **Kling 4.5 Preview + Draft-to-1080p + Kling 4.0 V2V** (`videoPricing.ts`, `studioSettings.ts`, `videoGenerator.ts`, `trpcRouter.ts`, `mcp/tools/video.ts`, `ExportDialog.tsx`):
   - Added `kling-4.5-i2v`, `kling-4.5-t2v` (3–45s, 480p Draft Mode + `draft_id`/`draft_expires_at` capture, automatic start/end frame extraction if given a guide video), `kling-4.0-r2v`, and `kling-4.0-flash-r2v` (true V2V with `video_urls` + up to 10 `image_urls`).
   - Added **`promote_video_draft`** MCP tool, `promoteVideoDraft` tRPC mutation, and **"Promote to 1080p"** button in `ExportDialog.tsx` calling `kling/v4.5-preview/draft-to-video`.
   - Updated published fal.ai rate table for both Kling and Seedance 2.5.
2. **Visual QA & Pure-Node Headless 3D Renderer** (`server/videoQa.ts`, `server/headlessViewport.ts`, `mcp/tools/visualQa.ts`, registered in `mcp/server.ts`):
   - Added 6 new MCP tools: `extract_video_frame`, `inspect_video_frames` (full-res PNGs + normalized 4× crop tiles), `compare_guide_and_take` (side-by-side 1280px guide vs take), `check_video_continuity` (single-pass FFmpeg `scdet` + `freezedetect` + `cropdetect`), **`render_shot_preview`** (pure-Node Z-buffer cel-shaded 3D software rasterizer + actor screen-bounds telemetry), and **`export_shot_guide`** (headless H.264 guide MP4 directly from MCP, zero browser dependency).
3. **Pro Editor Motion & Anime Finishing** (`outputControls.ts`, `sequence.ts`, `sequenceLayers.ts`, `episodeRender.ts`, `episodePreflight.ts`, `timelineIndex.ts`, `mcp/tools/sequence.ts`, `CutLayers.tsx`, `TimelineMonitor.tsx`, `TimelineOverview.tsx`):
   - Clip-level `transform` (`scale`, `panX/Y`, `endScale`, `endPanX/Y`, `rotateDeg` — static reframe & Ken Burns moves that hold across dissolves without pop-back), `speed` (`0.25×..4×`), `freezeStart`/`freezeEnd`, and `dip_to_white` transition (`set_transform`, `set_speed` MCP ops).
   - Native `fadeIn`/`fadeOut` on all layers (ASS `\fad` for titles/subtitles, FFmpeg alpha fade for images/videos), `blend` (`normal`, `screen`, `add`, `multiply`), and new `video` overlay layers (`sourceStart`, `loop`, `blend`).
   - Full anime finishing controls (`temperature`, `tint`, `shadows`, `highlights`, `vignette`, `bloom`, `grain`, and vetted `.cube` `lutPath`), verified with real end-to-end FFmpeg renders.
4. **Sakuga Timing, Animated Cameras & 17-Bone Rig** (`types.ts`, `anatomy.ts`, `timing.ts`, `playback.ts`, `poses.ts`, `AnimeDummyRig.ts`, `ikSolver.ts`, `collision.ts`, `footing.ts`, `ViewportEngine.ts`, `db.ts`, `mcp/registry.ts`, `mcp/tools/{keyframes,poses,ik,cameras}.ts`):
   - **17-bone rig**: added `leftHand`/`rightHand` wrists and `leftFoot`/`rightFoot` ankles with anatomical ROM limits, automatic ground-leveling for locked feet in `footing.ts`, and 100% backward compatibility with 13-bone shots.
   - **Per-beat sakuga cadence**: added `4` (on 4s) to `AnimeCadence` and per-keyframe `cadence` overrides persisted in SQLite.
   - **Animated camera cuts**: `endPresetId`, `customPos/Target`, `endPos/Target`, `fovMm/endFovMm`, `dutchDeg/endDutchDeg`, and `cameraEasing` smoothly interpolated in `ViewportEngine.ts` and persisted in `camera_cuts`.
   - **Atomic authoring tools**: `batch_set_keyframes`, `batch_pose_ik` (with wrist/ankle targets), and `scale_keyframes`.

---

### 2026-12-15 — Audio DAW, Broadcast Video Scopes, Layer Hide/Show & Uniform Precision/Logging (`205` MCP tools, `388/388` unit tests)
Shipped full-stack audio/video inspection, DAW mixing, and non-destructive layer visibility across 7 parallel subagents, standardized on uniform high-precision measurements (`48000 Hz`, `0.0001 s` time, `0.01 dB/LU/IRE/BPM`, `0.0001` unit amplitudes/screen coordinates) and structured `createLogger` (`log.time` / `log.span`) telemetry:

1. **Per-Cue & Per-Bus Audio DSP Rack + Stereo Pan Automation** (`sequenceAudio.ts`, `sequenceMix.ts`, `CutSound.tsx`, `mcp/tools/sequence.ts`):
   - Added optional `fx` (`eq`, `compressor`, `deesser`, `gate`, `reverb` with 6 anime presets: `room`, `hall`, `courtyard`, `dojo`, `dream`, `flashback`) on both cues and buses (with per-bus DSP grouping in `writeMixWindow`) + sample-accurate stereo `panPoints` automation via `aeval`.
2. **20 kHz High-Res Audio Scopes, Cached Inline Waveforms, Beat/BPM & Silence Detectors** (`audioPrecision.ts`, `audioAnalysis.ts`, `audioIntelligence.ts`, `mcp/tools/audioIntel.ts`, `InlineWaveform.tsx`, `TimelineOverview.tsx`, `CutAudioScopes.tsx`):
   - Upgraded `analyzeAudio` to `1280×340` PNG (`0–20 kHz` / `0–8 kHz` selectable, frequency & dBFS legends, `0.01 dB` precision).
   - Added `get_audio_peaks` (LRU-cached 48 kHz peak/RMS envelopes driving `<InlineWaveform>` on every timeline audio bar with concurrency throttling), `detect_audio_silences` (silences, active spans, subtitle split points), and `detect_audio_beats` (48 kHz onset autocorrelation BPM + frame-aligned beat/downbeat grid).
3. **Broadcast Video Scopes, Cut/Freeze Detector & Cached Filmstrip** (`videoScopes.ts`, `videoQa.ts`, `mcp/tools/videoIntel.ts`, `CutVideoScopes.tsx`):
   - Added `analyze_video_scopes` (`1280×360` 3-panel Luma Waveform | Vectorscope | RGB Histogram PNG + `signalstats` IRE/clipping/crushed-black/chroma/saturation telemetry & warnings), `detect_video_cuts` (single-pass `scdet` + `blackdetect` + `freezedetect` + contiguous shot breakdown), and `extract_video_filmstrip` (LRU-cached JPEG thumbnails).
4. **Non-Destructive Layer Hide/Show/Solo Controls (3D Shot Generation & Video Editor)**:
   - **3D Shot Layers** (`types.ts`, `headlessViewport.ts`, `mcp/tools/visualQa.ts`): `get_shot_layers`, `set_shot_layer_visibility`, and per-render `hideLayers`/`onlyLayers`/`hideActors`/`onlyActors`/`hideProps`/`onlyProps` across all 7 layers (`actors`, `props`, `ground`, `sky`, `grid`, `contacts`, `actorWeapons`).
   - **Sequence Layers** (`sequence.ts`, `sequenceLayers.ts`, `TimelineMonitor.tsx`, `CutLayers.tsx`, `TimelineOverview.tsx`, `mcp/tools/sequence.ts`): `hidden` flag respected across FFmpeg export, live canvas playback, UI eye toggles, and MCP (`list_sequence_layers`, `set_sequence_layer_visibility`, `update_layer`).

---

### 2026-12-15 — Samurai Demo Fight Scenes & Ending Refinement (*The Gate of Two Rains*)
Using our new 3D layer-isolated renderer, broadcast video scopes, 20 kHz audio scopes, DSP rack, and stereo pan automation, refined both the **3D shots** and **saved episode cuts**:

- **3D Shots (`samurai-duel-60s`, `shot-1ca1ac6c`, `shot-c7220fa9`)**:
  - Eliminated all off-frame fighter clipping across Fight 1 (`6.27s`, `16.07s`, `19.40s` → **0 clipped edges**) and Climax (`20.07s`, `21.60s`, `21.93s`, `28.93s` → **0 clipped edges**, fixing Shiro's head blocking the lens during the single-strike pass & fall).
  - Enriched sakuga FX macros (`8 → 24` on Fight 1, `2 → 6` on Climax).
  - Re-choreographed Kuro's ending exit (`shot-c7220fa9`, `23.33–33.80s`): Kurenai held `0.48 m` clear of the stones (zero floor sink), Kuro walks away dead-center through the red Torii gate under a `pull_back_reveal` crane camera with **29% clean horizontal separation** from Shiro (`0` overlap, `0` clipping).
- **Episode Cuts (`The Gate of Two Rains — Kling 4.5 Draft` rev `1→3` & default cut rev `3→5`)**:
  - Replaced three 7-slice stepped title stacks with 3 native smooth-fade title layers (`60 → 42` layers).
  - Added 3 authentic 1-frame sakuga `impactFrames` cuts (`#5`, `#6`, `#13`), 6 kinetic push/pull camera `transform` moves, vivid night-fight (+23–33% saturation, `0%` highlight clip) and golden-dawn ending grades (`crushedBlackPct: 0.73% → 0.01%`), and tightened the ending black hold (`6.25s → 4.50s` with `2.25s` dissolve).
  - Configured full 3-bus mastering DSP (`dialogue`, `music`, `sfx`), `29` per-cue acoustic spaces (`courtyard`, `hall`, `flashback`), `50` stereo `panPoints` automations (fight swings/passes `-0.75→+0.75`, climax strike whip `-0.85→+0.85`, ending walk-away footsteps `0.10→0.65`), and spectrogram-guided trim of `Score 5: shakuhachi lament` to resolve smoothly to `-138.9 dBFS` silence.
  - **Refined Master MP4**: `exports/sequences/The-Gate-of-Two-Rains---Kling-4-5-Draft-c8efbe22-bff1-4bce-89b2-0127a3eb155f.mp4` (`203.17 s` / `4876 f`, `-16.1 LUFS / -1.2 dBTP / 4.9 LU LRA`, `41.7 MB` via `h264_nvenc`).

---

### 2026-12-15 — Full 6-Shot Rig Tightening, Guard-Drop + Fallen Ending, Director Styles & Kling 4.5 Prompt MCP Utilities, and Kling 4.5 Pass 2 Production Master (`211` MCP tools, `407/407` unit tests)

1. **Engine Floor-Contact & Fallen Rig Fixes** (`src/core/anatomy.ts`, `src/renderer/footing.ts`, `server/videoGenerator.ts`):
   - Lifted the `-0.55` vertical `rootPos[1]` clamp in `anatomy.ts:84` to `-0.92` so supine/prone characters can rest flat on the floor (`hips.y >= 0.04 m`) instead of levitating `31–37 cm`.
   - Updated `footing.ts:253` so fallen rigs (`|hips.x| >= 50°` or `|hips.z| >= 45°`) preserve their authored lying-down legs/ankles.
   - Wrapped Windows temp-file cleanup in `embedClipMetadata` (`videoGenerator.ts`) against transient `EPERM` locks.
2. **All 6 Samurai Story Shots Tightened to `0/0/0/0/0/0` Raw & Baked Defects + 720p Pre-Vis Suite** (`exports/previs/`):
   - Eliminated **7,840+ raw & resolved ground sinks**, **180+ unintended blade-through-body clips**, **80+ self-collisions**, and **200+ ROM violations** across all 6 shots (`Arrival`, `Words at the gate`, `Steel in the rain`, `Ten summers ago`, `One breath`, `After the rain`) with `100%` 17-bone wrist & ankle articulation and all 20 authentic sword/bokken clashes preserved.
   - Re-choreographed Shiro's **unmistakable guard-drop** (`shot-1ca1ac6c`, `cowboy_shot` at `20.07–21.25 s`), **full floor collapse** (`29.40–31.80 s`), and **fallen-on-the-stones ending** (`shot-c7220fa9`, cradled by Kuro, laid flat on the flagstones, Kuro walking dead-center through the Torii gate).
   - Rendered all 6 individual 720p 3D Pre-Vis MP4s plus `The-Gate-of-Two-Rains-Climax-And-Ending-Previs-720p.mp4` and `The-Gate-of-Two-Rains-Full-Previs-720p.mp4`.
3. **Top 20 Director Styles Library & Kling 4.5 Prompt Builder MCP Modules (`+6` new MCP tools → `211` tools across `27` modules)**:
   - `server/directorStyles.ts` + `mcp/tools/directorStyles.ts` (`list_director_styles`, `get_director_style`, `blend_director_styles` — 20 live-action & anime directors with camera, blocking, lighting, color grade, and reverb studio recipes; `7/7` tests).
   - `server/klingPromptBuilder.ts` + `mcp/tools/klingPrompt.ts` (`get_kling45_prompt_guide`, `format_kling45_prompt`, `lint_kling45_prompt` — live-researched 3–45 s timed-beat syntax, landmarked camera moves, anti-freeze & moderation linter, exact Draft/1080p pricing; `12/12` tests).
4. **Kling 4.5 Pass 2 + Full 1080p Color-Corrected Production Master (`$5.49` incremental Pass 2 draft spend)**:
   - Generated 9 frame-chained Kling 4.5 Pass 2 segments (`seg05–08` Fight 1, `seg11–13` Climax guard-drop + collapse to stones, `seg14–15` golden-dawn fallen cradling + Torii gate finale, re-rolling `seg13` & `seg15` after visual QA until `0` freezes, `0` black frames, and `0` silhouette artifacts; all 14-day `draft_id`s saved in `exports/kling45-pass2/manifest.json`).
   - Removed the legacy 1.25 s kneeling hold clip, frame-aligned fight/climax/ending SFX & receding footsteps to exact Pass 2 visual cut timestamps, applied per-act Kurosawa × ufotable × Makoto Shinkai theatrical color correction (`temperature`, `tint`, `contrast`, `saturation`, `highlights`, `shadows`, `bloom`, `vignette`, `grain`), and rendered the **1920×1080 NVENC Production Master MP4**:
     - `exports/sequences/The-Gate-of-Two-Rains---Kling-4-5-Production-Master-4aa12529-8bda-42f9-9586-5f398defd1f8.mp4` (`198.59 MB`, `203.167 s` / `4876 f`, `-16.1 LUFS / -1.3 dBTP / 4.8 LU LRA`, `0.03%` highlight clip, `0.00%` crushed black on finale).

---

## Discussion Notes & Next Ideas

### Open Backlog
- [ ] **Watch & spot-check the refined 480p Draft E2E MP4** (`c8efbe22`) — note any individual segments to re-roll (`$0.25–$1.13` each) before 1080p promotion.
- [ ] **1080p batch promotion via `promote_video_draft`** — all 15 `draft_id`s are saved in `exports/kling45-draft-e2e/manifest.json` (valid 14 days; `204s × $0.197/s ≈ $40.19` for the full 1080p master).
- [x] **Upgrade *The Gate of Two Rains* cut to use native layer `fadeIn`/`fadeOut` + fight/ending grades + DSP/panning** (completed 2026-12-15; optional follow-up: replace the two `white-slate` clips with native `dip_to_white` + add `bloom`/`grain`/`vignette` on the 1080p master).
