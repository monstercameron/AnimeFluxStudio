> This is the original design plan, kept for history. `docs/ARCHITECTURE.md` describes what was actually built.

# Anime Bones — Architecture & Implementation Plan

> **Vision:** A programmatic 3D anime pre-vis, rigging, and layout studio built on **Three.js** + **MCP** where deterministic 3D blocking, anime cinematography, and timing drive multimodal video models (**Seedance 2 / 2.5 via fal.ai** or uncensored/local alternatives) paired with high-detail character & environment reference sheets.

---

## 1. Core Pipeline (End-to-End Flow)

```text
[1. Asset Creation]
   Image Provider (GPT Image 2.6 / fal.ai / custom)
   ├── Character Reference Sheets (turnaround: front / 3-4 / side / back + expressions)
   ├── Environment Reference Images (establishing lighting, mood, architecture)
   └── Character Manifest (proportions, palette swatches, hair/cloth/prop proxy config)
            │
            ▼
[2. 3D Blocking & Choreography — Three.js + Keyframe Engine]
   ├── Riggable 3D Anime Dummies (procedural FK/IK + optional VRM/GLB)
   ├── Keyframe Timeline with Anime Timing (on 2s/3s, holds, snappy easing, beats)
   ├── Anime Camera Stockpile (subject-relative framing, lenses, moves)
   └── Scene DSL (JSON/TypeScript — editable in Studio UI or via MCP)
            │
            ▼
[3. Multi-Pass Deterministic Render (Studio UI or Headless Playwright + FFmpeg)]
   ├── guide.mp4        → Cel/flat-shaded palette-matched layout video (primary V2V input)
   ├── mask.mp4         → Strict semantic ID masks (char/body/prop/bg) for compositing & VACE
   ├── depth.mp4        → Linearized depth pass (optional ControlNet/VACE)
   ├── edges.mp4        → Clean contour/lineart pass
   └── keyframes/*.png  → Frame 0 / beat / final frame stills (+ optional painted Hero Frame 0)
            │
            ▼
[4. Prompt Compilation & Video Generation]
   ├── Seedance 2 / 2.5 Prompt Compiler (auto-compiled from 3D timeline + camera + refs)
   └── Pluggable Video Backend:
       ├── fal.ai (Seedance 2 / 2.5 endpoint — configurable model ID)
       ├── Alternative Cloud / Less-Restricted Providers (WaveSpeed, Replicate, custom HTTP)
       └── Local Uncensored Fallback (ComfyUI + Wan VACE / LTX using guide + mask + depth)
```

---

## 2. Gaps Filled & Contradictions Resolved

| Area | Potential Contradiction / Gap | Architectural Fix |
| :--- | :--- | :--- |
| **Semantic Masks vs. Seedance V2V** | Raw neon semantic masks confuse reference-driven V2V models like Seedance (which expect naturalistic/cel motion guides), whereas masks are essential for compositing and ControlNet/VACE. | **Multi-pass renderer**: export `guide.mp4` (palette-matched cel-shaded layout with clean outlines) for Seedance, alongside `mask.mp4` (strict flat IDs), `depth.mp4`, and `edges.mp4` for compositing and local V2V models. |
| **3D Dummy vs. High-Detail Character Sheets** | A generic gray 3D mannequin creates a silhouette gap against an ornate anime character sheet, causing hair/clothing jitter in V2V. | **Parametric Anime Dummies + Character Manifest**: match head-to-body ratio (`1:6` to `1:7.5`), attach simple hair/coat/skirt/weapon proxy volumes, and paint the dummy's `guide.mp4` pass with the character's actual palette swatches. |
| **Smooth 3D vs. Anime Cadence** | Standard 60fps Three.js interpolation looks like stiff CGI when painted into anime. | **Anime Timing Layer**: stepped playback (*on 2s / on 3s*), explicit pose holds, anticipation/overshoot easing presets, and timeline beat markers. |
| **Camera Presets Breaking on Moving Characters** | Hardcoded XYZ camera presets fail when characters move or vary in height. | **Subject-Relative Camera Stockpile**: every preset resolves dynamically against target rig bones (`eyes`, `head`, `chest`, `pelvis`, `weapon`) and auto-generates cinematography text for the Seedance prompt. |
| **Frame-1 Identity & Lighting Drift** | Going straight from 3D layout video to V2V can cause the first frame's lighting/face to drift from the environment ref. | **Optional Hero Keyframe Paint Step**: render Frame 0 (`guide_0000.png`), optionally paint it via the image provider using the character + environment refs, and pass it as the start-frame anchor to Seedance. |
| **Provider Moderation & Model Version Churn** | Model slugs (`Seedance 2 / 2.5`, `GPT Image 2.6`) and provider safety filters vary and evolve quickly. | **Provider-Agnostic Adapters**: configure endpoints via `.env`/config. Ship `fal.ai` as primary, plus a generic REST adapter for alternative/less-restricted cloud hosts and a local ComfyUI/Wan VACE bridge for 100% uncensored local runs. |
| **Headless MCP Rendering** | Three.js requires WebGL, so MCP tools can't rely on a user clicking "Export" in a browser. | **Shared Renderer + Headless Worker**: same Three.js engine runs in Vite Studio and in headless Playwright/Chromium with deterministic frame-stepping (`seek(frame)` → PNG → `ffmpeg`). |

---

## 3. Repository Structure (TypeScript Monorepo)

Workspace root: the repository root

```text
anime-studio/
├── package.json                 # pnpm/npm workspaces
├── .env.example                 # FAL_KEY, OPENAI_API_KEY, custom endpoints
├── plan.md                      # This document
├── packages/
│   ├── core/                    # Zero-DOM domain logic & schemas
│   │   ├── schemas/             # Zod schemas: Project, Character, Environment, Shot, Keyframe
│   │   ├── timing/              # Anime cadence (on 1s/2s/3s), holds, easing curves
│   │   ├── cameras/             # Stockpile of subject-relative anime camera presets
│   │   ├── poses/               # Reusable anime pose library (idle, dash, sword_draw, recoil...)
│   │   └── compiler/            # Seedance 2 / 2.5 prompt & payload compiler
│   ├── renderer/                # Three.js engine (browser + headless)
│   │   ├── rig/                 # Parametric anime dummy builder (FK + basic 2-bone IK + proxies)
│   │   ├── passes/              # Cel Guide, Semantic Mask, Depth, Edge/Lineart passes
│   │   ├── stage/               # Environment blocking primitives (ground, walls, props, sky)
│   │   └── exporter/            # Deterministic frame stepper + Playwright/FFmpeg CLI
│   ├── providers/               # External AI API adapters
│   │   ├── image/               # GPT Image 2.6 adapter, fal.ai image adapter, mock/bundle mode
│   │   └── video/               # fal.ai Seedance 2/2.5 adapter, custom HTTP adapter, ComfyUI bridge
│   ├── mcp/                     # MCP Server (stdio / HTTP) for AI Director control
│   └── studio/                  # Vite + Three.js interactive web app
│       ├── Viewport             # Live 3D view + pass switcher (Guide / Mask / Depth / Edges)
│       ├── Timeline             # Keyframe scrubber, beat markers, on-2s/3s toggle
│       ├── CameraPanel          # Anime camera stockpile picker + live framing guides
│       ├── CharacterPanel       # Character sheets, palette binding, pose & dummy controls
│       └── RenderPanel          # Export bundle, compiled Seedance prompt, fal.ai submit
└── projects/                    # Saved shots, generated ref sheets, rendered bundles
```

---

## 4. Detailed Subsystem Design

### 4.1 Riggable 3D Anime Dummies (`packages/renderer/rig`)
- **Skeleton hierarchy**: Standard humanoid bone tree (`hips → spine → chest → neck → head`, `shoulder → upperArm → lowerArm → hand`, `upperLeg → lowerLeg → foot`) so poses are portable and VRM/GLB upgradeable later.
- **Anime proportion presets**: Configurable head-to-body ratio, shoulder width, leg ratio, and torso taper.
- **Silhouette proxies**: Optional stylized meshes attached to bones (spiky/long/ponytail hair volume, cloak/coat/skirt proxy, hand prop socket for swords/weapons/items).
- **Color & semantic tagging**: Every mesh carries:
  - `paletteRole`: `skin | hair | outfitPrimary | outfitSecondary | accent | prop` (for `guide.mp4`)
  - `semanticId`: unique flat RGB color per character + region (for `mask.mp4`)
- **Controls**: Direct joint rotation (FK), simple 2-bone IK targets for hands/feet, plus a library of named **anime pose presets** (`ready_stance`, `run_lean`, `midair_slash`, `landing_crouch`, `dramatic_turn`).

### 4.2 Anime Camera Stockpile (`packages/core/cameras`)
All presets are **subject-relative** (anchoring to target character bones) and carry both math parameters and prompt descriptors:

- **Static / Framing Presets**
  - `extreme_eye_strip` — 85mm telephoto tight crop across eyes (tension/reveal)
  - `low_angle_hero` — 24mm wide, below pelvis looking up at head (+power/scale)
  - `dutch_tension` — 35mm, 12°–18° roll, off-center rule-of-thirds
  - `over_the_shoulder` — 50mm dialogue framing anchored to speaker A + B
  - `cowboy_shot` — 35mm mid-thigh up, classic anime standoff
  - `god_eye_topdown` — 28mm overhead looking straight down
  - `telephoto_duel` — 100mm compressed background between two fighters
- **Dynamic Camera Moves**
  - `sakuga_orbit` — Fast arc around character chest during action beat
  - `crash_zoom` — Rapid FOV/dolly push-in on impact beat
  - `whip_pan` — High-speed pan between two targets with motion-blur cue
  - `dolly_vertigo` — Simultaneous dolly-out + zoom-in (shock/realization)
  - `impact_shake` — High-frequency decay camera shake triggered at a beat timestamp

### 4.3 Semantic Mask & Multi-Pass Pipeline (`packages/renderer/passes`)
A single shot render executes four deterministic passes per frame using `WebGLRenderTarget` / material overrides:
1. **Guide Pass (`guide.mp4`)**: Flat/cel-shaded with character palette colors, directional key light cue, and inverted-hull or Sobel dark outlines. Primary driving video for Seedance.
2. **Semantic Mask Pass (`mask.mp4`)**: Unlit, anti-aliasing-free flat ID colors:
   - Background/Sky: `#000000`, Ground: `#404040`
   - Character 1..N: distinct high-separation RGB hues (with optional sub-part mode: head/torso/limbs/hair/prop)
   - Also exports `mask_legend.json` mapping RGB hex → entity/part ID.
3. **Depth Pass (`depth.mp4`)**: Linearized near/far grayscale depth.
4. **Edge Pass (`edges.mp4`)**: Clean black-on-white depth + normal discontinuity contours.

### 4.4 Asset Generation (`packages/providers/image`)
- **Character Reference Sheet Generator** (default: **GPT Image 2.6** / configurable endpoint):
  - Generates a clean, neutral-lit anime production sheet: front view, 3/4 view, side profile, back view, plus 3–4 facial expressions on a plain background.
  - Saves image + extracts/stores `character.json` (description, style tags, proportion preset, palette hexes, proxy meshes).
- **Environment Reference Generator**:
  - Generates high-detail anime background/establishing plates (time of day, weather, lighting direction, color grade) saved as `environment.json` + PNG.
  - Lighting direction metadata automatically configures the Three.js directional light in `guide.mp4`.

### 4.5 Seedance 2 / 2.5 Prompt Compiler & Video Backends (`packages/core/compiler`, `packages/providers/video`)
- **Structured Prompt Compilation**: Reads the Shot DSL and generates:
  1. **Asset Manifest**: Explicit bindings for `@char_1` (character sheet), `@env_1` (environment ref), `@guide_video` (`guide.mp4`), and optional `@start_frame`.
  2. **Style & Lighting Header**: Derived from the environment ref + project anime style preset (e.g., *modern sakuga cel-shaded anime, crisp ink lines, volumetric rim lighting*).
  3. **Cinematography Clause**: Derived directly from the active camera stockpile preset & keyframes (lens mm, angle, Dutch tilt, camera move).
  4. **Beat-by-Beat Action Script**: Auto-formatted timestamped beats from the keyframe timeline (`0.0s–1.2s: ...`, `1.2s–2.5s: ...`).
  5. **Negative / Stability Constraints**: Prevent 3D CGI plastic sheen, anatomy drift, extra limbs, and unintended camera cuts.
- **Pluggable Video Backends**:
  - **`fal-seedance` (Primary)**: Uses `@fal-ai/client` (`FAL_KEY`) with a configurable endpoint ID (e.g. `FAL_SEEDANCE_ENDPOINT`) so you can target Seedance 2.0 / 2.5 or swap endpoints without code changes. Uploads `guide.mp4` and reference sheets via `fal.storage.upload`, submits to queue, polls status, downloads output MP4.
  - **`custom-http` (Alternative / Uncensored Cloud)**: Configurable webhook/REST adapter (e.g., WaveSpeedAI, Replicate, RunPod serverless, or any OpenAI/fal-compatible third-party host) with JSON payload mapping.
  - **`comfyui-local` (100% Uncensored Local)**: Sends `guide.mp4`, `mask.mp4`, `depth.mp4`, and reference sheets to a local/remote ComfyUI workflow (e.g., Wan VACE / LTX) with zero cloud moderation.
  - **`bundle-only` (Offline / Manual)**: Exports a clean folder with `guide.mp4`, `mask.mp4`, `keyframes/`, `refs/`, and `seedance_prompt.txt` / `.json` ready to drop into any web UI.

### 4.6 MCP Server (`packages/mcp`)
Exposes the studio as tools so an AI agent can direct entire shots or multi-shot sequences:
- `create_project` / `list_projects`
- `generate_character_sheet` (calls image provider + registers dummy config)
- `generate_environment_ref` (calls image provider + registers stage lighting)
- `create_shot` / `add_character_to_shot` / `add_stage_prop`
- `set_pose_keyframe` / `apply_pose_preset`
- `apply_camera_preset` / `list_camera_presets`
- `render_shot` (runs headless Playwright + FFmpeg → returns paths to `guide.mp4`, `mask.mp4`, `depth.mp4`, keyframes)
- `compile_seedance_prompt` (returns compiled prompt + asset bindings)
- `generate_video` (submits to `fal-seedance`, `custom-http`, or `comfyui-local` and returns the painted MP4 path)

---

## 5. Phased Implementation Roadmap

### Milestone 1 — Core Engine, 3D Rig & Interactive Studio (Foundation)
- [ ] Initialize TypeScript monorepo in the repository root
- [ ] Build `packages/core`: Zod Scene DSL, Anime Timing engine (on 2s/3s, holds, easing), 12+ subject-relative Anime Camera presets, 8+ Anime Pose presets, Seedance 2/2.5 Prompt Compiler
- [ ] Build `packages/renderer`: Procedural riggable 3D anime dummy (FK + hair/cloak/prop proxies), multi-pass renderer (`guide`, `mask`, `depth`, `edges`), stage primitives
- [ ] Build `packages/studio`: Interactive Vite + Three.js viewport with pass switcher, keyframe timeline scrubber, camera stockpile picker, pose editor, and live Seedance prompt preview
- [ ] Verify end-to-end with a demo shot (e.g., dramatic low-angle sword draw / dash)

### Milestone 2 — Deterministic Video Export & Multi-Pass Bundles
- [ ] Add headless Playwright + FFmpeg render worker (`render_shot` CLI & library)
- [ ] Export complete shot bundles (`guide.mp4`, `mask.mp4`, `depth.mp4`, `edges.mp4`, `mask_legend.json`, `keyframes/`, `seedance_prompt.json`)
- [ ] Add optional Hero Keyframe 0 paint hook

### Milestone 3 — Providers (fal.ai Seedance 2/2.5, GPT Image 2.6 & Uncensored Fallbacks)
- [ ] Implement `packages/providers/image` (GPT Image 2.6 character sheet & environment ref generators + fal.ai image fallback)
- [ ] Implement `packages/providers/video` (`fal-seedance` via `@fal-ai/client`, `custom-http` adapter, and `comfyui-local` bridge)
- [ ] Wire live generation & asset library directly into the Studio UI

### Milestone 4 — MCP Server & AI Director Workflow
- [ ] Build `packages/mcp` exposing all character, environment, choreography, camera, render, and video-gen tools
- [ ] Add multi-shot storyboard / sequence assembly (stitching painted shots with FFmpeg)
- [ ] Add optional VRM / GLB custom character rig import alongside procedural dummies

---

## 6. Open Questions Before Scaffolding Milestone 1

1. **Package manager**: Prefer `pnpm` or `npm`?
2. **fal.ai / Image API keys**: Do you already have a `FAL_KEY` and OpenAI/GPT Image key ready for Milestone 3, or should we build Milestone 1 + 2 with offline/bundle mode first and wire live APIs right after?
3. **Uncensored video fallback preference**: Besides `fal.ai`, do you have a specific secondary provider in mind (e.g., WaveSpeedAI, RunPod, or local ComfyUI + Wan VACE) so we can include its adapter template from the start?

---

## 7. Nice-to-Haves & Full-Episode Production Roadmap

### Next Core Production Links
- [ ] **Deterministic Multi-Pass MP4 Exporter (Playwright + FFmpeg)** — Export `guide.mp4` (with dry dialogue muxed in for native lip-sync), `depth.mp4`, `mask.mp4`, and `first.png`/`last.png` at 720p / 24fps while holding 15fps anime timing.
- [ ] **Live Seedance 2.5 Runner (`fal.ai` Draft → `draft/complete` + Take Picker)** — Run cheap `480p` drafts, track `Take 1 / Take 2 / Take 3` with a `✓` winner picker, promote winning takes to 10-bit `1080p`/`4K`, plus local **ComfyUI + Wan VACE** uncensored fallback.
- [ ] **Environment & Location Reference Studio** — Profile → Concept Views (`✓`) → Locked Multi-Angle Background Plates (wide, reverse, lighting direction, weather) so locations stay consistent across cuts.
- [ ] **Episode Sequence & Master Audio Assembly (FFmpeg NLE)** — Chain multiple painted shots into a full episode, strip Seedance's re-synthesized audio, and mux lossless Dialogue + SFX + Music BGM from **Voice & Audio**.

### Studio-Grade Nice-to-Haves (*Satsuei* & Polish)
- [ ] **2D Anime Compositing (*Satsuei*) Pass** — Cel bloom/halation, subtle film grain, anime color-grading LUTs, rain/snow/sakura/ember overlays, hard-burned/ASS anime subtitles, title cards, eyecatches, and OP/ED credits.
- [ ] **Script → Shot-List Auto-Director (MCP Workflow)** — Break a script/beat sheet into 5–15s shots, cast voices, generate dialogue lines, auto-block 3D keyframes + camera cuts, and queue renders via MCP.
- [ ] **Non-Humanoid / Custom 3D Rig Import (VRM / GLB)** — Support mechs, monsters, dragons, vehicles, and custom anime base meshes alongside procedural dummies.
- [ ] **Video-to-Pose Mocap** — Drop a short phone video of real-life acting/combat to extract 3D keyframes directly onto any rig.

### Reference Docs in Repo
- `docs/seedance-audio-and-lipsync.md`
- `docs/seedance-minmax-playbook.md`
- `docs/seedream-prompting-guide.md`
