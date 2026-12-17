import { ENVIRONMENT_PRESETS, STAGE_PROP_KINDS } from '../src/core/environments';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { defaultShotId } from '../server/series';
import { ANIME_CAMERA_STOCKPILE } from '../src/core/cameras';
import { FX_MACRO_LIBRARY } from '../src/core/fxMacros';
import { POSE_PRESETS } from '../src/core/poses';
import { getBoard } from '../server/scenes';
import { MURCH_RULE_OF_SIX, VIDEO_EDITING_STRATEGIES } from '../server/editingStyleGuide';
import type { McpContext } from './registry';

export function registerResources(server: McpServer, ctx: McpContext): void {
  server.registerResource(
    'db-stats',
    'animeflux://stats',
    {
      title: 'SQLite Database Stats',
      description: 'Live normalized row counts and path for animeflux.sqlite',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(ctx.db.getStats(), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'camera-presets',
    'animeflux://cameras',
    {
      title: 'Anime Camera Stockpile',
      description: 'All 24 anime camera presets with focal lengths, Dutch roll, and prompt clauses',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(ANIME_CAMERA_STOCKPILE, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'pose-presets',
    'animeflux://poses',
    {
      title: 'Anime Pose Presets',
      description: 'All built-in anime pose presets across Combat, Action, Power, and Acting categories',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(POSE_PRESETS, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'fx-macros',
    'animeflux://fx-macros',
    {
      title: 'Sakuga FX Macro Library',
      description: 'All available sakuga FX macros with default durations and Seedance prompt cues',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(FX_MACRO_LIBRARY, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'shots-list',
    'animeflux://shots',
    {
      title: 'Saved Shots',
      description: 'List of all shots stored in animeflux.sqlite',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              defaultShotId: defaultShotId(),
              shots: ctx.db.listShots(),
            },
            null,
            2
          ),
        },
      ],
    })
  );

  server.registerResource(
    'environments',
    'animeflux://environments',
    {
      title: 'Environment Presets & Stage Prop Kinds',
      description: 'Ready-made stages (lighting, weather, set pieces) and the set-piece kinds you can place',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify({ presets: ENVIRONMENT_PRESETS, stagePropKinds: STAGE_PROP_KINDS }, null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'episode-board',
    'animeflux://episode-board',
    {
      title: 'Episode Board',
      description: 'The scenes of every episode with their stage progress (script, voice, blocking, sound, video, cut), unplaced scenes and loose shots, for the series this connection works in',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(getBoard(ctx.db.raw), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    'editing-style-guide',
    'animeflux://editing-style-guide',
    {
      title: 'Human-Audience Video Editing Style Guide',
      description:
        'Walter Murch’s Rule of Six, anime Ma & three-beat escalation, J/L-cuts, eye-trace & scale contrast, sakuga hit-stop, and dialogue-safe cutting rules.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              murchRuleOfSix: MURCH_RULE_OF_SIX,
              strategies: VIDEO_EDITING_STRATEGIES,
              v2vAudioRule:
                'Send ONLY clean character voices + 3D pre-vis + visual style refs + shot description into V2V — mix continuous ambience and full musical score in 4-bus editorial post.',
            },
            null,
            2
          ),
        },
      ],
    })
  );

  server.registerResource(
    'mcp-workflow',
    'animeflux://mcp-workflow',
    {
      title: 'AnimeFlux Studio MCP Production Playbook',
      description:
        'Recommended tool sequence from Writers’ Room & World Bible through 3D blocking, V2V rendering, STT dialogue-safe editing, and 4-bus broadcast delivery.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              stages: [
                {
                  stage: '1. Story, World Bible & Script Continuity',
                  tools: ['get_episode_board', 'search_world_bible_rag', 'create_scene', 'write_scene_script', 'script_checker'],
                  rule: 'Keep all lore, cast, and scripts natively inside the studio DB (never external scratch docs). Run script_checker before voicing.',
                },
                {
                  stage: '2. Directing, Episode Budgeting & Human-Audience Shot Design',
                  tools: [
                    'plan_episode_budget_and_pacing',
                    'recommend_shot_editing_strategies',
                    'get_editing_style_guide',
                    'list_director_styles',
                    'blend_director_styles',
                    'create_shot',
                    'add_shot_to_scene',
                  ],
                  rule: 'Plan act pacing & budget up front, and follow the 1–5 audience-first editing strategies auto-returned on shot creation (Emotion > Story > Rhythm > Eye-Trace > 2D Planarity > 3D Space).',
                },
                {
                  stage: '3. 3D Blocking, Rigging & Visual QA',
                  tools: ['set_working_shot', 'set_shot_layer_visibility', 'render_shot_frame', 'inspect_video_frames'],
                  rule: 'Verify poses, silhouettes, eye-lines, and 180° axis geography cleanly in 3D before spending on V2V.',
                },
                {
                  stage: '4. Style-Locked V2V Generation & Post-V2V QA Gate',
                  tools: [
                    'get_episode_style_bible',
                    'generate_master_style_keyframe',
                    'generate_location_plate_muse2',
                    'run_scene_v2v_chain',
                    'repaint_frame_2d_cel',
                    'build_muse2_v2v_plan',
                    'generate_anime_video',
                    'audit_v2v_take',
                    'build_kling45_prompt',
                    'validate_kling45_prompt',
                  ],
                  rule: 'Repaint shot first-frames to locked 2D cel ($0.01 Muse Image 2), pin @Image1 Episode Master Style Keyframe + prev_end.png chaining, send ONLY clean voice stems + 3D pre-vis + visual refs + shot description (NEVER full score), and verify every take with audit_v2v_take.',
                },
                {
                  stage: '5. Dialogue-Safe Editing, Satsuei Photography & Broadcast Finishing',
                  tools: [
                    'transcribe_sequence_clips',
                    'audit_sequence_dialogue_cuts',
                    'find_dialogue_in_sequence',
                    'protect_sequence_dialogue_cuts',
                    'apply_jl_cut',
                    'add_sakuga_impact_hit',
                    'set_sequence_pacing_profile',
                    'analyze_sequence_pacing',
                    'search_google_fonts',
                    'install_google_font',
                    'create_title_card',
                    'list_satsuei_looks',
                    'apply_satsuei_look',
                    'match_sequence_shot_grades',
                    'detect_video_cuts',
                    'analyze_video_scopes',
                    'detect_audio_beats',
                    'clean_audio_asset',
                    'layer_sfx_design',
                    'master_audio_stereo_or_surround',
                    'edit_episode_timeline',
                    'export_sequence_srt',
                    'mux_container_tracks',
                    'inspect_container_tracks',
                    'preflight_episode_master',
                    'start_sequence_export',
                  ],
                  rule: 'Run STT transcription & audit_sequence_dialogue_cuts before export so zero spoken lines are clipped; match shot grades & apply Satsuei photography; denoise/restore stems, design layered SFX + sub-bass impacts, and master in Stereo (2.0) or discrete 4-bus Theatrical 5.1 Surround.',
                },
              ],
              precisionContract: {
                audioAnalysis: '48 kHz PCM, 0.1 ms timestamps (4 decimals), 0.01 dB/LU amplitude, 10 ms beat-onset hop (0.01 BPM).',
                audioMastering: '48 kHz 32-bit float restoration (adeclip, adeclick, afftdn/anlmdn) & 192 kHz oversampled true-peak limiting for Stereo (2.0) and discrete 4-bus Theatrical 5.1 Surround (FL/FR/FC/LFE/BL/BR).',
                sttTranscripts: 'Lossless 16 kHz PCM WAV (0 ms codec delay), word-level timestamps rounded to 0.1 ms; ±20–35 ms neural boundary jitter — maintain >= 0.15s breath margin (padSec).',
                videoScopesAndCuts: 'Frame-exact 8-bit luma/chroma scan (0.01 IRE, 0.001 fps), single-pass scdet/blackdetect/freezedetect quantized to exact video frames.',
                stageAndRigging: 'World meters [x, y, z] Y-up, bone Euler rotations [rx, ry, rz] in degrees, camera lens in 35mm mm, Dutch roll in degrees, time in seconds + exact frameDurationMs.',
              },
            },
            null,
            2
          ),
        },
      ],
    })
  );
}
