import { useJobsDb } from './jobs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { dbFileIn } from './legacyName';
import {
  ActorTrack,
  AnimeCadence,
  AspectRatio,
  BONE_LIST,
  BoneName,
  CameraCut,
  CameraPresetId,
  EasingType,
  FxMacroId,
  FxMacroInstance,
  HairProxyStyle,
  Keyframe,
  PropId,
  ProportionPreset,
  RenderPassMode,
  SeedanceTier,
  ShotState,
  Vec3,
} from '../src/core/types';
import { createSamuraiDuelShot } from '../src/core/samuraiDuel';
import { initSceneTables, loadSceneExtras, saveSceneExtras } from './sceneStore';
import { ShotHistory } from './history';
import { initScenes } from './scenes';
import { maybePeriodicBackup } from './backups';
import { initStoryTables } from './story';
import { initWorldBible, seedStarterEntries } from './worldBible';
import { initWorldBibleRag } from './worldBibleRag';
import { initTranscriptTables } from './transcript';
import { initStyleBibleTables } from './styleBible';
import { currentSeriesId, initSeries, inList, insertSeries, listSeries, scopeOf, seriesWithoutShot, splitDemoSeries, useSeriesDb, type SeriesRecord } from './series';
import { createBlankShot } from '../src/core/blankShot';
import { createLogger } from './logger';

const log = createLogger('db');

export const DEFAULT_SHOT_ID = 'samurai-duel-60s';

export type ConceptViewSlot =
  | 'main_portrait'
  | 'front_full'
  | 'action_pose'
  | 'side_back'
  | 'expressions';

export type AudioProviderKind = 'fish-drama3' | 'elevenlabs' | 'local-openai-tts' | 'local-sapi';
export type AudioTrackKind = 'dialogue' | 'sfx' | 'music';

export interface CharacterVoiceRecord {
  characterId: string;
  provider: AudioProviderKind;
  voiceId: string;
  voiceName: string;
  modelId: string;
  stability: number;
  similarityBoost: number;
  style: number;
  speed: number;
  localBaseUrl: string;
  referenceAudioPath?: string | null;
  referenceText?: string | null;
  updatedAt: number;
}

export interface VideoRenderRecord {
  id: string;
  shotId: string;
  backend: 'minimax-h3-local' | 'seedance-2.0' | 'seedance-2.0-fast' | 'seedance-2.5-us' | 'seedance-2.5-flash';
  status: 'exported' | 'running' | 'completed' | 'failed';
  prompt: string;
  guideUrl: string;
  guidePath: string;
  outputUrl: string | null;
  outputPath: string | null;
  workflowPath: string | null;
  draftId: string | null;
  resolution: string;
  durationSec: number;
  estimatedCostUsd: number;
  actualCostUsd: number | null;
  createdAt: number;
  /** Where in the shot this take starts, in seconds, when it paints one part of a long shot. Takes made before this was kept have none. */
  segmentStart?: number | null;
}

export interface AudioTrackRecord {
  id: string;
  shotId: string;
  kind: AudioTrackKind;
  characterId: string | null;
  label: string;
  textOrPrompt: string;
  provider: string;
  voiceId: string | null;
  startTime: number;
  durationSec: number;
  volume: number;
  audioUrl: string;
  filePath: string;
  createdAt: number;
  /** The script line this take voices (see server/scenes.ts); null for sounds that belong to no line. */
  scriptLineId?: string | null;
}

export interface CharacterConceptRecord {
  id: string;
  characterId: string;
  viewSlot: ConceptViewSlot;
  prompt: string;
  imageUrl: string;
  filePath: string;
  approved: boolean;
  createdAt: number;
}

export interface RosterCharacterRecord {
  /** The series the character belongs to; set by the studio, not by the caller. */
  seriesId?: string;
  id: string;
  name: string;
  archetype: string;
  personality: string;
  combatStyle: string;
  hairDetails: string;
  outfitDetails: string;
  motifs: string;
  animeStyle: string;
  proportion: ProportionPreset;
  hairStyle: HairProxyStyle;
  rightHandProp: PropId;
  leftHandProp: PropId;
  showCloak: boolean;
  skinHex: string;
  hairHex: string;
  outfitPrimaryHex: string;
  outfitSecondaryHex: string;
  accentHex: string;
  locked: boolean;
  sheetUrl: string | null;
  /** A picture of the face on its own: the approved (else newest) "main portrait" concept. Read-only. */
  portraitUrl?: string | null;
  /** Where the face is on the sheet, for when there is no portrait picture. Read-only here; see setRosterPortraitCrop. */
  portraitCrop?: PortraitCrop | null;
  updatedAt: number;
}

/** A square cut from an image: centre (x, y) as fractions of its width and height, side as a fraction of its width. */
export interface PortraitCrop {
  x: number;
  y: number;
  size: number;
}

export interface CharacterProfileRecord {
  shotId: string;
  actorId: string;
  archetype: string;
  personality: string;
  combatStyle: string;
  hairDetails: string;
  outfitDetails: string;
  motifs: string;
  animeStyle: string;
  locked: boolean;
  updatedAt: number;
}

export interface CharacterSheetRecord {
  id: string;
  shotId: string;
  actorId: string;
  name: string;
  prompt: string;
  model: string;
  source: 'openai-api' | 'chatgpt-desktop';
  imageUrl: string;
  filePath: string;
  createdAt: number;
}

export interface DbStats {
  dbPath: string;
  shots: number;
  actors: number;
  keyframes: number;
  boneRows: number;
  cameraCuts: number;
  fxMacros: number;
  characterSheets: number;
}

function parsePortraitCrop(raw: unknown): PortraitCrop | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const c = JSON.parse(raw) as Partial<PortraitCrop>;
    return [c.x, c.y, c.size].every((n) => typeof n === 'number' && Number.isFinite(n)) ? { x: c.x!, y: c.y!, size: c.size! } : null;
  } catch (err) {
    log.warn('portrait.crop_unreadable', { chars: raw.length }, err);
    return null;
  }
}

export class AnimeFluxDB {
  private db: DatabaseSync;
  public readonly dbPath: string;
  /** Undo/redo history for every shot mutation (see server/history.ts). */
  public readonly history: ShotHistory;

  constructor(dbPath?: string) {
    this.dbPath = dbPath ?? dbFileIn(process.cwd());
    const opened = log.time('db.open', { file: path.basename(this.dbPath) });
    try {
      this.db = new DatabaseSync(this.dbPath);
    } catch (err) {
      log.error('db.open_failed', err, { file: path.basename(this.dbPath) });
      throw err;
    }
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
    `);
    // The render queue lives beside everything else, so every process sees every job
    useJobsDb(this.db);
    this.initSchema();
    initSceneTables(this.db);
    initStoryTables(this.db);
    initWorldBible(this.db);
    initWorldBibleRag(this.db);
    initTranscriptTables(this.db);
    initStyleBibleTables(this.db);
    initSeries(this.db);
    useSeriesDb(this.db);
    this.history = new ShotHistory(
      this.db,
      (id) => this.loadShot(id),
      (id, shot) => this.saveShot(id, shot)
    );
    this.ensureSeeded();
    splitDemoSeries(this.db);
    // Every series has a stage to open on
    for (const s of seriesWithoutShot(this.db)) {
      const shotId = `shot-${s.id}`;
      this.saveShot(shotId, createBlankShot(s.name));
      this.db.prepare('UPDATE shots SET series_id = ? WHERE id = ?').run(s.id, shotId);
      log.info('shot.created', { shotId, seriesId: s.id, reason: 'series had no stage' });
    }
    // Scenes group the shots that exist now, so they come last
    initScenes(this.db);
    opened();
  }

  private initSchema() {
    // Strictly normalized relational tables — ZERO JSON blobs
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shots (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        duration REAL NOT NULL,
        fps INTEGER NOT NULL,
        cadence INTEGER NOT NULL,
        aspect_ratio TEXT NOT NULL,
        pass_mode TEXT NOT NULL,
        seedance_tier TEXT NOT NULL,
        include_depth INTEGER NOT NULL,
        include_mask INTEGER NOT NULL,
        camera_preset_id TEXT NOT NULL,
        use_auto_camera_cuts INTEGER NOT NULL,
        lock_to_shot_camera INTEGER NOT NULL,
        show_guides INTEGER NOT NULL,
        respect_anatomy INTEGER NOT NULL DEFAULT 1,
        hype_warp REAL NOT NULL DEFAULT 0.75,
        environment_name TEXT NOT NULL,
        style_prompt TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS actors (
        shot_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        proportion TEXT NOT NULL,
        hair_style TEXT NOT NULL,
        show_cloak INTEGER NOT NULL,
        show_katana INTEGER NOT NULL,
        right_hand_prop TEXT NOT NULL DEFAULT 'katana',
        left_hand_prop TEXT NOT NULL DEFAULT 'none',
        semantic_offset INTEGER NOT NULL,
        skin_hex TEXT NOT NULL,
        hair_hex TEXT NOT NULL,
        outfit_primary_hex TEXT NOT NULL,
        outfit_secondary_hex TEXT NOT NULL,
        accent_hex TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        PRIMARY KEY (shot_id, id),
        FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS keyframes (
        id TEXT PRIMARY KEY,
        shot_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        time_sec REAL NOT NULL,
        label TEXT NOT NULL,
        easing TEXT NOT NULL,
        cadence INTEGER,
        root_x REAL NOT NULL,
        root_y REAL NOT NULL,
        root_z REAL NOT NULL,
        FOREIGN KEY (shot_id, actor_id) REFERENCES actors(shot_id, id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_keyframes_lookup
        ON keyframes (shot_id, actor_id, time_sec);

      CREATE TABLE IF NOT EXISTS keyframe_bones (
        keyframe_id TEXT NOT NULL,
        bone_name TEXT NOT NULL,
        rx REAL NOT NULL,
        ry REAL NOT NULL,
        rz REAL NOT NULL,
        PRIMARY KEY (keyframe_id, bone_name),
        FOREIGN KEY (keyframe_id) REFERENCES keyframes(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS camera_cuts (
        id TEXT PRIMARY KEY,
        shot_id TEXT NOT NULL,
        start_time REAL NOT NULL,
        end_time REAL NOT NULL,
        preset_id TEXT NOT NULL,
        target_actor_id TEXT NOT NULL,
        act_label TEXT NOT NULL,
        end_preset_id TEXT,
        custom_pos_x REAL,
        custom_pos_y REAL,
        custom_pos_z REAL,
        custom_target_x REAL,
        custom_target_y REAL,
        custom_target_z REAL,
        end_pos_x REAL,
        end_pos_y REAL,
        end_pos_z REAL,
        end_target_x REAL,
        end_target_y REAL,
        end_target_z REAL,
        fov_mm REAL,
        end_fov_mm REAL,
        dutch_deg REAL,
        end_dutch_deg REAL,
        camera_easing TEXT,
        FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_camera_cuts_lookup
        ON camera_cuts (shot_id, start_time);

      CREATE TABLE IF NOT EXISTS fx_macros (
        id TEXT PRIMARY KEY,
        shot_id TEXT NOT NULL,
        macro_id TEXT NOT NULL,
        start_time REAL NOT NULL,
        duration REAL NOT NULL,
        intensity REAL NOT NULL,
        FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_fx_macros_lookup
        ON fx_macros (shot_id, start_time);

      CREATE TABLE IF NOT EXISTS character_sheets (
        id TEXT PRIMARY KEY,
        shot_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        model TEXT NOT NULL,
        source TEXT NOT NULL,
        image_url TEXT NOT NULL,
        file_path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_character_sheets_lookup
        ON character_sheets (shot_id, actor_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS character_profiles (
        shot_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        archetype TEXT NOT NULL,
        personality TEXT NOT NULL,
        combat_style TEXT NOT NULL,
        hair_details TEXT NOT NULL,
        outfit_details TEXT NOT NULL,
        motifs TEXT NOT NULL,
        anime_style TEXT NOT NULL,
        locked INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (shot_id, actor_id)
      );

      CREATE TABLE IF NOT EXISTS character_roster (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        archetype TEXT NOT NULL,
        personality TEXT NOT NULL,
        combat_style TEXT NOT NULL,
        hair_details TEXT NOT NULL,
        outfit_details TEXT NOT NULL,
        motifs TEXT NOT NULL,
        anime_style TEXT NOT NULL,
        proportion TEXT NOT NULL,
        hair_style TEXT NOT NULL,
        right_hand_prop TEXT NOT NULL,
        left_hand_prop TEXT NOT NULL,
        show_cloak INTEGER NOT NULL,
        skin_hex TEXT NOT NULL,
        hair_hex TEXT NOT NULL,
        outfit_primary_hex TEXT NOT NULL,
        outfit_secondary_hex TEXT NOT NULL,
        accent_hex TEXT NOT NULL,
        locked INTEGER NOT NULL DEFAULT 0,
        sheet_url TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS character_concepts (
        id TEXT PRIMARY KEY,
        character_id TEXT NOT NULL,
        view_slot TEXT NOT NULL,
        prompt TEXT NOT NULL,
        image_url TEXT NOT NULL,
        file_path TEXT NOT NULL,
        approved INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_character_concepts_lookup
        ON character_concepts (character_id, view_slot, created_at DESC);

      CREATE TABLE IF NOT EXISTS character_sheet_evidence (
        sheet_id TEXT NOT NULL,
        concept_id TEXT NOT NULL,
        ref_index INTEGER NOT NULL,
        view_slot TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (sheet_id, concept_id)
      );

      CREATE TABLE IF NOT EXISTS character_voices (
        character_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        voice_id TEXT NOT NULL,
        voice_name TEXT NOT NULL,
        model_id TEXT NOT NULL,
        stability REAL NOT NULL DEFAULT 0.5,
        similarity_boost REAL NOT NULL DEFAULT 0.75,
        style REAL NOT NULL DEFAULT 0.25,
        speed REAL NOT NULL DEFAULT 1.0,
        local_base_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:8880/v1',
        reference_audio_path TEXT,
        reference_text TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audio_tracks (
        id TEXT PRIMARY KEY,
        shot_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        character_id TEXT,
        label TEXT NOT NULL,
        text_or_prompt TEXT NOT NULL,
        provider TEXT NOT NULL,
        voice_id TEXT,
        start_time REAL NOT NULL,
        duration_sec REAL NOT NULL,
        volume REAL NOT NULL DEFAULT 1.0,
        audio_url TEXT NOT NULL,
        file_path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audio_tracks_lookup
        ON audio_tracks (shot_id, kind, start_time);

      CREATE TABLE IF NOT EXISTS video_renders (
        id TEXT PRIMARY KEY,
        shot_id TEXT NOT NULL,
        backend TEXT NOT NULL,
        status TEXT NOT NULL,
        prompt TEXT NOT NULL,
        guide_url TEXT NOT NULL,
        guide_path TEXT NOT NULL,
        output_url TEXT,
        output_path TEXT,
        workflow_path TEXT,
        draft_id TEXT,
        resolution TEXT NOT NULL,
        duration_sec REAL NOT NULL,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        actual_cost_usd REAL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_video_renders_lookup
        ON video_renders (shot_id, created_at DESC);
    `);

    // Safe additive migration for existing SQLite files
    const cols = this.db.prepare('PRAGMA table_info(shots)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('respect_anatomy')) {
      this.db.exec('ALTER TABLE shots ADD COLUMN respect_anatomy INTEGER NOT NULL DEFAULT 1');
      log.info('db.migrated', { table: 'shots', column: 'respect_anatomy' });
    }
    if (!colNames.has('hype_warp')) {
      this.db.exec('ALTER TABLE shots ADD COLUMN hype_warp REAL NOT NULL DEFAULT 0.75');
      log.info('db.migrated', { table: 'shots', column: 'hype_warp' });
    }
    const rosterCols = this.db.prepare('PRAGMA table_info(character_roster)').all() as Array<{ name: string }>;
    if (!rosterCols.some((c) => c.name === 'portrait_crop')) {
      this.db.exec('ALTER TABLE character_roster ADD COLUMN portrait_crop TEXT');
      log.info('db.migrated', { table: 'character_roster', column: 'portrait_crop' });
    }
    const vrCols = this.db.prepare('PRAGMA table_info(video_renders)').all() as Array<{ name: string }>;
    if (!vrCols.some((c) => c.name === 'estimated_cost_usd')) {
      this.db.exec('ALTER TABLE video_renders ADD COLUMN estimated_cost_usd REAL NOT NULL DEFAULT 0');
      log.info('db.migrated', { table: 'video_renders', column: 'estimated_cost_usd' });
    }
    if (!vrCols.some((c) => c.name === 'actual_cost_usd')) {
      this.db.exec('ALTER TABLE video_renders ADD COLUMN actual_cost_usd REAL');
      log.info('db.migrated', { table: 'video_renders', column: 'actual_cost_usd' });
    }
    if (!vrCols.some((c) => c.name === 'segment_start')) {
      this.db.exec('ALTER TABLE video_renders ADD COLUMN segment_start REAL');
      log.info('db.migrated', { table: 'video_renders', column: 'segment_start' });
    }
    const actorCols = this.db.prepare('PRAGMA table_info(actors)').all() as Array<{ name: string }>;
    const actorColNames = new Set(actorCols.map((c) => c.name));
    if (!actorColNames.has('right_hand_prop')) {
      this.db.exec("ALTER TABLE actors ADD COLUMN right_hand_prop TEXT NOT NULL DEFAULT 'katana'");
      log.info('db.migrated', { table: 'actors', column: 'right_hand_prop' });
    }
    if (!actorColNames.has('left_hand_prop')) {
      this.db.exec("ALTER TABLE actors ADD COLUMN left_hand_prop TEXT NOT NULL DEFAULT 'none'");
      log.info('db.migrated', { table: 'actors', column: 'left_hand_prop' });
    }
    const voiceCols = this.db.prepare('PRAGMA table_info(character_voices)').all() as Array<{ name: string }>;
    const voiceColNames = new Set(voiceCols.map((c) => c.name));
    if (!voiceColNames.has('reference_audio_path')) {
      this.db.exec('ALTER TABLE character_voices ADD COLUMN reference_audio_path TEXT');
      log.info('db.migrated', { table: 'character_voices', column: 'reference_audio_path' });
    }
    if (!voiceColNames.has('reference_text')) {
      this.db.exec('ALTER TABLE character_voices ADD COLUMN reference_text TEXT');
      log.info('db.migrated', { table: 'character_voices', column: 'reference_text' });
    }
    const kfCols = this.db.prepare('PRAGMA table_info(keyframes)').all() as Array<{ name: string }>;
    if (!kfCols.some((c) => c.name === 'cadence')) {
      this.db.exec('ALTER TABLE keyframes ADD COLUMN cadence INTEGER');
      log.info('db.migrated', { table: 'keyframes', column: 'cadence' });
    }
    const cutCols = this.db.prepare('PRAGMA table_info(camera_cuts)').all() as Array<{ name: string }>;
    const cutColNames = new Set(cutCols.map((c) => c.name));
    const animatedCutCols: Array<[string, string]> = [
      ['end_preset_id', 'TEXT'],
      ['custom_pos_x', 'REAL'],
      ['custom_pos_y', 'REAL'],
      ['custom_pos_z', 'REAL'],
      ['custom_target_x', 'REAL'],
      ['custom_target_y', 'REAL'],
      ['custom_target_z', 'REAL'],
      ['end_pos_x', 'REAL'],
      ['end_pos_y', 'REAL'],
      ['end_pos_z', 'REAL'],
      ['end_target_x', 'REAL'],
      ['end_target_y', 'REAL'],
      ['end_target_z', 'REAL'],
      ['fov_mm', 'REAL'],
      ['end_fov_mm', 'REAL'],
      ['dutch_deg', 'REAL'],
      ['end_dutch_deg', 'REAL'],
      ['camera_easing', 'TEXT'],
    ];
    for (const [colName, colType] of animatedCutCols) {
      if (!cutColNames.has(colName)) {
        this.db.exec(`ALTER TABLE camera_cuts ADD COLUMN ${colName} ${colType}`);
        log.info('db.migrated', { table: 'camera_cuts', column: colName });
      }
    }
  }

  private ensureSeeded() {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM shots').get() as { cnt: number };
    if (row.cnt === 0) {
      this.saveShot(DEFAULT_SHOT_ID, createSamuraiDuelShot());
      log.info('db.seeded', { what: 'demo shot', shotId: DEFAULT_SHOT_ID });
    }
    const profCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM character_profiles WHERE shot_id = ?')
      .get(DEFAULT_SHOT_ID) as { cnt: number };
    if (profCount.cnt === 0) {
      const hasKuroSheet =
        (
          this.db
            .prepare('SELECT COUNT(*) AS cnt FROM character_sheets WHERE shot_id = ? AND actor_id = ?')
            .get(DEFAULT_SHOT_ID, 'kuro') as { cnt: number }
        ).cnt > 0;
      const now = Date.now();
      this.saveCharacterProfile({
        shotId: DEFAULT_SHOT_ID,
        actorId: 'kuro',
        archetype: 'Brooding Wandering Swordsman / Shonen Protagonist',
        personality: 'Stoic, calculating, speaks rarely; explosive intensity once the blade leaves the scabbard.',
        combatStyle: 'Crimson Iaijutsu — low coiled stances, 15fps snap dashes, aerial counters, decisive single-stroke finishes.',
        hairDetails: 'Sharp windswept dark navy-black spiky anime hair, fierce crimson eyes, lean jawline.',
        outfitDetails: 'Layered dark slate sleeveless samurai haori, deep charcoal hakama, flowing tattered crimson scarf & half-cloak, fingerless gloves.',
        motifs: 'Frozen raindrops on hitstop frames, whipping crimson scarf, stark B&W sakuga impact flashes.',
        animeStyle: 'High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading',
        locked: hasKuroSheet,
        updatedAt: now,
      });
      this.saveCharacterProfile({
        shotId: DEFAULT_SHOT_ID,
        actorId: 'shiro',
        archetype: 'Calm Aristocratic Rival Samurai / Azure Blade',
        personality: 'Composed, lethal precision, cold elegance even under relentless pressure.',
        combatStyle: 'Azure Mirror-Parry — effortless deflections, fluid overhead cleaves, high-altitude twin-blade counters.',
        hairDetails: 'Sleek silver-white anime hair tied in a high flowing ponytail, piercing ice-blue eyes.',
        outfitDetails: 'Crisp white & indigo ceremonial combat haori, navy hakama, azure shoulder capelet, silver hilt wraps.',
        motifs: 'Cold blue steel glints, swirling mist & rain arcs, razor-thin azure slash trails.',
        animeStyle: 'High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading',
        locked: false,
        updatedAt: now,
      });
    }

    const rosterCount = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM character_roster').get() as { cnt: number }
    ).cnt;
    if (rosterCount === 0) {
      const kuroSheet = this.db
        .prepare("SELECT image_url FROM character_sheets WHERE actor_id = 'kuro' ORDER BY created_at DESC LIMIT 1")
        .get() as { image_url?: string } | undefined;
      const now = Date.now();
      this.upsertRosterCharacter({
        id: 'kuro',
        name: 'Kuro (Crimson Ronin)',
        archetype: 'Brooding Wandering Swordsman / Shonen Protagonist',
        personality: 'Stoic, calculating, speaks rarely; explosive intensity once the blade leaves the scabbard.',
        combatStyle: 'Crimson Iaijutsu — low coiled stances, 15fps snap dashes, aerial counters, decisive single-stroke finishes.',
        hairDetails: 'Sharp windswept dark navy-black spiky anime hair, fierce crimson eyes, lean jawline.',
        outfitDetails: 'Layered dark slate sleeveless samurai haori, deep charcoal hakama, flowing tattered crimson scarf & half-cloak, fingerless gloves.',
        motifs: 'Frozen raindrops on hitstop frames, whipping crimson scarf, stark B&W sakuga impact flashes.',
        animeStyle: 'High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading',
        proportion: 'shonen',
        hairStyle: 'spiky',
        rightHandProp: 'katana',
        leftHandProp: 'none',
        showCloak: true,
        skinHex: '#f6d5be',
        hairHex: '#1e293b',
        outfitPrimaryHex: '#334155',
        outfitSecondaryHex: '#0f172a',
        accentHex: '#e11d48',
        locked: Boolean(kuroSheet?.image_url),
        sheetUrl: kuroSheet?.image_url ?? null,
        updatedAt: now,
      });
      this.upsertRosterCharacter({
        id: 'shiro',
        name: 'Shiro (Azure Blade)',
        archetype: 'Calm Aristocratic Rival Samurai / Azure Blade',
        personality: 'Composed, lethal precision, cold elegance even under relentless pressure.',
        combatStyle: 'Azure Mirror-Parry — effortless deflections, fluid overhead cleaves, high-altitude twin-blade counters.',
        hairDetails: 'Sleek silver-white anime hair tied in a high flowing ponytail, piercing ice-blue eyes.',
        outfitDetails: 'Crisp white & indigo ceremonial combat haori, navy hakama, azure shoulder capelet, silver hilt wraps.',
        motifs: 'Cold blue steel glints, swirling mist & rain arcs, razor-thin azure slash trails.',
        animeStyle: 'High-end 2D theatrical shonen anime, MAPPA / ufotable sakuga cel-shading',
        proportion: 'seinen',
        hairStyle: 'ponytail',
        rightHandProp: 'katana',
        leftHandProp: 'none',
        showCloak: true,
        skinHex: '#f8dcc8',
        hairHex: '#e2e8f0',
        outfitPrimaryHex: '#f1f5f9',
        outfitSecondaryHex: '#1e3a5f',
        accentHex: '#0ea5e9',
        locked: false,
        sheetUrl: null,
        updatedAt: now - 1000,
      });
    }
  }

  public listShots(): { id: string; title: string; duration: number; fps: number; updatedAt: number }[] {
    const rows = this.db
      .prepare('SELECT id, title, duration, fps, updated_at FROM shots WHERE series_id = ? ORDER BY updated_at DESC')
      .all(currentSeriesId(this.db)) as Array<{ id: string; title: string; duration: number; fps: number; updated_at: number }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      duration: r.duration,
      fps: r.fps,
      updatedAt: r.updated_at,
    }));
  }

  public getStats(): DbStats {
    const c = (sql: string) => (this.db.prepare(sql).get() as { cnt: number }).cnt;
    return {
      dbPath: this.dbPath,
      shots: c('SELECT COUNT(*) AS cnt FROM shots'),
      actors: c('SELECT COUNT(*) AS cnt FROM actors'),
      keyframes: c('SELECT COUNT(*) AS cnt FROM keyframes'),
      boneRows: c('SELECT COUNT(*) AS cnt FROM keyframe_bones'),
      cameraCuts: c('SELECT COUNT(*) AS cnt FROM camera_cuts'),
      fxMacros: c('SELECT COUNT(*) AS cnt FROM fx_macros'),
      characterSheets: c('SELECT COUNT(*) AS cnt FROM character_sheets'),
    };
  }

  public listCharacterSheets(shotId?: string): CharacterSheetRecord[] {
    const rows = (
      shotId
        ? this.db
            .prepare('SELECT * FROM character_sheets WHERE shot_id = ? ORDER BY created_at DESC')
            .all(shotId)
        : this.db.prepare('SELECT * FROM character_sheets ORDER BY created_at DESC').all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      shotId: String(r.shot_id),
      actorId: String(r.actor_id),
      name: String(r.name),
      prompt: String(r.prompt),
      model: String(r.model),
      source: String(r.source) as 'openai-api' | 'chatgpt-desktop',
      imageUrl: String(r.image_url),
      filePath: String(r.file_path),
      createdAt: Number(r.created_at),
    }));
  }

  public saveCharacterSheet(rec: CharacterSheetRecord) {
    this.db
      .prepare(`
        INSERT INTO character_sheets (
          id, shot_id, actor_id, name, prompt, model, source, image_url, file_path, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name, prompt=excluded.prompt, model=excluded.model,
          source=excluded.source, image_url=excluded.image_url, file_path=excluded.file_path,
          created_at=excluded.created_at
      `)
      .run(
        rec.id,
        rec.shotId,
        rec.actorId,
        rec.name,
        rec.prompt,
        rec.model,
        rec.source,
        rec.imageUrl,
        rec.filePath,
        rec.createdAt
      );
    log.info('sheet.saved', { id: rec.id, shotId: rec.shotId, actorId: rec.actorId, source: rec.source, model: rec.model });
  }

  public deleteCharacterSheet(id: string) {
    this.db.prepare('DELETE FROM character_sheets WHERE id = ?').run(id);
    log.info('sheet.deleted', { id });
  }

  public listCharacterProfiles(shotId: string): CharacterProfileRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM character_profiles WHERE shot_id = ?')
      .all(shotId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      shotId: String(r.shot_id),
      actorId: String(r.actor_id),
      archetype: String(r.archetype),
      personality: String(r.personality),
      combatStyle: String(r.combat_style),
      hairDetails: String(r.hair_details),
      outfitDetails: String(r.outfit_details),
      motifs: String(r.motifs),
      animeStyle: String(r.anime_style),
      locked: Boolean(r.locked),
      updatedAt: Number(r.updated_at),
    }));
  }

  public saveCharacterProfile(rec: CharacterProfileRecord) {
    this.db
      .prepare(`
        INSERT INTO character_profiles (
          shot_id, actor_id, archetype, personality, combat_style,
          hair_details, outfit_details, motifs, anime_style, locked, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(shot_id, actor_id) DO UPDATE SET
          archetype=excluded.archetype, personality=excluded.personality,
          combat_style=excluded.combat_style, hair_details=excluded.hair_details,
          outfit_details=excluded.outfit_details, motifs=excluded.motifs,
          anime_style=excluded.anime_style, locked=excluded.locked,
          updated_at=excluded.updated_at
      `)
      .run(
        rec.shotId,
        rec.actorId,
        rec.archetype,
        rec.personality,
        rec.combatStyle,
        rec.hairDetails,
        rec.outfitDetails,
        rec.motifs,
        rec.animeStyle,
        rec.locked ? 1 : 0,
        rec.updatedAt
      );
    log.info('profile.saved', { shotId: rec.shotId, actorId: rec.actorId, locked: rec.locked });
  }

  public setCharacterLocked(shotId: string, actorId: string, locked: boolean) {
    this.db
      .prepare('UPDATE character_profiles SET locked = ?, updated_at = ? WHERE shot_id = ? AND actor_id = ?')
      .run(locked ? 1 : 0, Date.now(), shotId, actorId);
    this.db
      .prepare('UPDATE character_roster SET locked = ?, updated_at = ? WHERE id = ?')
      .run(locked ? 1 : 0, Date.now(), actorId);
    log.info('character.lock_changed', { shotId, actorId, locked });
  }

  /** A new series: its own empty story, starter world bible entries and an empty shot. */
  public createSeries(name: string): SeriesRecord {
    let id = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      id = insertSeries(this.db, name);
      seedStarterEntries(this.db, id);
      this.db.exec('COMMIT');
    } catch (error) {
      log.error('series.create_failed', error);
      this.db.exec('ROLLBACK');
      throw error;
    }
    const shotId = `shot-${id}`;
    this.saveShot(shotId, createBlankShot(name));
    this.db.prepare('UPDATE shots SET series_id = ? WHERE id = ?').run(id, shotId);
    log.info('series.created', { seriesId: id, shotId });
    return listSeries(this.db).find((s) => s.id === id)!;
  }

  /** The characters this series can see: its own, plus its shared universe's when it shares the cast. */
  public listRosterCharacters(): RosterCharacterRecord[] {
    const cast = scopeOf(this.db).cast;
    const rows = this.db
      .prepare(
        `SELECT r.*, (
           SELECT c.image_url FROM character_concepts c
           WHERE c.character_id = r.id AND c.view_slot = 'main_portrait'
           ORDER BY c.approved DESC, c.created_at DESC LIMIT 1
         ) AS portrait_url
         FROM character_roster r WHERE r.series_id ${inList(cast)} ORDER BY r.updated_at DESC`
      )
      .all(...cast) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      seriesId: String(r.series_id),
      name: String(r.name),
      archetype: String(r.archetype),
      personality: String(r.personality),
      combatStyle: String(r.combat_style),
      hairDetails: String(r.hair_details),
      outfitDetails: String(r.outfit_details),
      motifs: String(r.motifs),
      animeStyle: String(r.anime_style),
      proportion: String(r.proportion) as ProportionPreset,
      hairStyle: String(r.hair_style) as HairProxyStyle,
      rightHandProp: String(r.right_hand_prop) as PropId,
      leftHandProp: String(r.left_hand_prop) as PropId,
      showCloak: Boolean(r.show_cloak),
      skinHex: String(r.skin_hex),
      hairHex: String(r.hair_hex),
      outfitPrimaryHex: String(r.outfit_primary_hex),
      outfitSecondaryHex: String(r.outfit_secondary_hex),
      accentHex: String(r.accent_hex),
      locked: Boolean(r.locked),
      sheetUrl: r.sheet_url ? String(r.sheet_url) : null,
      portraitUrl: r.portrait_url ? String(r.portrait_url) : null,
      portraitCrop: parsePortraitCrop(r.portrait_crop),
      updatedAt: Number(r.updated_at),
    }));
  }

  /** Say where the face is on a character's sheet (null goes back to the usual place). */
  public setRosterPortraitCrop(characterId: string, crop: PortraitCrop | null) {
    this.db
      .prepare('UPDATE character_roster SET portrait_crop = ?, updated_at = ? WHERE id = ?')
      .run(crop ? JSON.stringify(crop) : null, Date.now(), characterId);
    log.info('portrait.crop_saved', { characterId, cleared: crop === null });
  }

  public upsertRosterCharacter(rec: RosterCharacterRecord) {
    // A new character joins the series it was made in, and stays there
    const isNew = !this.db.prepare('SELECT 1 FROM character_roster WHERE id = ?').get(rec.id);
    const seriesId = currentSeriesId(this.db);
    this.db
      .prepare(`
        INSERT INTO character_roster (
          id, name, archetype, personality, combat_style, hair_details, outfit_details,
          motifs, anime_style, proportion, hair_style, right_hand_prop, left_hand_prop,
          show_cloak, skin_hex, hair_hex, outfit_primary_hex, outfit_secondary_hex,
          accent_hex, locked, sheet_url, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name, archetype=excluded.archetype, personality=excluded.personality,
          combat_style=excluded.combat_style, hair_details=excluded.hair_details,
          outfit_details=excluded.outfit_details, motifs=excluded.motifs,
          anime_style=excluded.anime_style, proportion=excluded.proportion,
          hair_style=excluded.hair_style, right_hand_prop=excluded.right_hand_prop,
          left_hand_prop=excluded.left_hand_prop, show_cloak=excluded.show_cloak,
          skin_hex=excluded.skin_hex, hair_hex=excluded.hair_hex,
          outfit_primary_hex=excluded.outfit_primary_hex,
          outfit_secondary_hex=excluded.outfit_secondary_hex,
          accent_hex=excluded.accent_hex, locked=excluded.locked,
          sheet_url=COALESCE(excluded.sheet_url, character_roster.sheet_url),
          updated_at=excluded.updated_at
      `)
      .run(
        rec.id,
        rec.name,
        rec.archetype,
        rec.personality,
        rec.combatStyle,
        rec.hairDetails,
        rec.outfitDetails,
        rec.motifs,
        rec.animeStyle,
        rec.proportion,
        rec.hairStyle,
        rec.rightHandProp,
        rec.leftHandProp,
        rec.showCloak ? 1 : 0,
        rec.skinHex,
        rec.hairHex,
        rec.outfitPrimaryHex,
        rec.outfitSecondaryHex,
        rec.accentHex,
        rec.locked ? 1 : 0,
        rec.sheetUrl,
        rec.updatedAt
      );
    if (isNew) this.db.prepare('UPDATE character_roster SET series_id = ? WHERE id = ?').run(seriesId, rec.id);
    log.info('character.saved', { id: rec.id, isNew, seriesId });
  }

  public setRosterSheetAndLock(characterId: string, sheetUrl: string) {
    this.db
      .prepare('UPDATE character_roster SET sheet_url = ?, locked = 1, updated_at = ? WHERE id = ?')
      .run(sheetUrl, Date.now(), characterId);
    log.info('character.sheet_locked', { characterId });
  }

  public deleteRosterCharacter(id: string) {
    // A character shared in from another series is deleted there, where its story is
    const owner = this.db
      .prepare('SELECT s.id, s.name FROM character_roster r JOIN series s ON s.id = r.series_id WHERE r.id = ?')
      .get(id) as { id: string; name: string } | undefined;
    if (owner && owner.id !== currentSeriesId(this.db)) {
      log.warn('character.delete_refused', { id, reason: 'belongs to another series', seriesId: owner.id });
      throw new Error(`This character belongs to ${owner.name}. Switch to that series to delete them.`);
    }
    if (this.db.prepare("SELECT 1 FROM bible_fields WHERE field_key='castId' AND value=?").get(id)) {
      log.warn('character.delete_refused', { id, reason: 'linked to a cast profile' });
      throw new Error('Unlink the cast profile in Backstories before deleting it.');
    }
    this.db.prepare('DELETE FROM character_roster WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM character_concepts WHERE character_id = ?').run(id);
    log.info('character.deleted', { id });
  }

  public listCharacterConcepts(characterId: string): CharacterConceptRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM character_concepts WHERE character_id = ? ORDER BY created_at DESC')
      .all(characterId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      characterId: String(r.character_id),
      viewSlot: String(r.view_slot) as ConceptViewSlot,
      prompt: String(r.prompt),
      imageUrl: String(r.image_url),
      filePath: String(r.file_path),
      approved: Boolean(r.approved),
      createdAt: Number(r.created_at),
    }));
  }

  public saveCharacterConcept(rec: CharacterConceptRecord) {
    this.db
      .prepare(`
        INSERT INTO character_concepts (
          id, character_id, view_slot, prompt, image_url, file_path, approved, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        rec.id,
        rec.characterId,
        rec.viewSlot,
        rec.prompt,
        rec.imageUrl,
        rec.filePath,
        rec.approved ? 1 : 0,
        rec.createdAt
      );
    log.info('concept.saved', { id: rec.id, characterId: rec.characterId, viewSlot: rec.viewSlot, approved: rec.approved });
  }

  public toggleConceptApproved(id: string, approved: boolean) {
    this.db
      .prepare('UPDATE character_concepts SET approved = ? WHERE id = ?')
      .run(approved ? 1 : 0, id);
    log.info('concept.approval_changed', { id, approved });
  }

  public deleteCharacterConcept(id: string) {
    this.db.prepare('DELETE FROM character_concepts WHERE id = ?').run(id);
    log.info('concept.deleted', { id });
  }

  public recordSheetEvidence(sheetId: string, characterId: string) {
    const approved = this.listCharacterConcepts(characterId).filter((c) => c.approved);
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO character_sheet_evidence (sheet_id, concept_id, ref_index, view_slot, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(sheet_id, concept_id) DO UPDATE SET ref_index=excluded.ref_index
    `);
    approved.forEach((c, idx) => {
      stmt.run(sheetId, c.id, idx + 1, c.viewSlot, now);
    });
    log.info('sheet.evidence_recorded', { sheetId, characterId, count: approved.length });
  }

  public getCharacterEvidenceTrail(characterId: string): {
    concepts: CharacterConceptRecord[];
    sheets: Array<CharacterSheetRecord & { evidenceConceptIds: string[] }>;
  } {
    const concepts = this.listCharacterConcepts(characterId);
    const sheetRows = this.db
      .prepare('SELECT * FROM character_sheets WHERE actor_id = ? ORDER BY created_at DESC')
      .all(characterId) as Array<Record<string, unknown>>;

    const evRows = this.db
      .prepare(`
        SELECT e.sheet_id, e.concept_id
        FROM character_sheet_evidence e
        INNER JOIN character_sheets s ON s.id = e.sheet_id
        WHERE s.actor_id = ?
        ORDER BY e.ref_index ASC
      `)
      .all(characterId) as Array<{ sheet_id: string; concept_id: string }>;

    const evBySheet = new Map<string, string[]>();
    for (const r of evRows) {
      const list = evBySheet.get(r.sheet_id) ?? [];
      list.push(r.concept_id);
      evBySheet.set(r.sheet_id, list);
    }

    const sheets = sheetRows.map((r) => {
      const id = String(r.id);
      return {
        id,
        shotId: String(r.shot_id),
        actorId: String(r.actor_id),
        name: String(r.name),
        prompt: String(r.prompt),
        model: String(r.model),
        source: String(r.source) as 'openai-api' | 'chatgpt-desktop',
        imageUrl: String(r.image_url),
        filePath: String(r.file_path),
        createdAt: Number(r.created_at),
        evidenceConceptIds: evBySheet.get(id) ?? [],
      };
    });

    return { concepts, sheets };
  }

  // --- Voice Acting, SFX & Music (Normalized SQLite) ---
  public listCharacterVoices(): CharacterVoiceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM character_voices ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      characterId: String(r.character_id),
      provider: String(r.provider) as AudioProviderKind,
      voiceId: String(r.voice_id),
      voiceName: String(r.voice_name),
      modelId: String(r.model_id),
      stability: Number(r.stability),
      similarityBoost: Number(r.similarity_boost),
      style: Number(r.style),
      speed: Number(r.speed),
      localBaseUrl: String(r.local_base_url),
      referenceAudioPath: r.reference_audio_path ? String(r.reference_audio_path) : null,
      referenceText: r.reference_text ? String(r.reference_text) : null,
      updatedAt: Number(r.updated_at),
    }));
  }

  public upsertCharacterVoice(rec: CharacterVoiceRecord) {
    this.db
      .prepare(`
        INSERT INTO character_voices (
          character_id, provider, voice_id, voice_name, model_id,
          stability, similarity_boost, style, speed, local_base_url,
          reference_audio_path, reference_text, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(character_id) DO UPDATE SET
          provider=excluded.provider, voice_id=excluded.voice_id, voice_name=excluded.voice_name,
          model_id=excluded.model_id, stability=excluded.stability,
          similarity_boost=excluded.similarity_boost, style=excluded.style,
          speed=excluded.speed, local_base_url=excluded.local_base_url,
          reference_audio_path=excluded.reference_audio_path,
          reference_text=excluded.reference_text,
          updated_at=excluded.updated_at
      `)
      .run(
        rec.characterId,
        rec.provider,
        rec.voiceId,
        rec.voiceName,
        rec.modelId,
        rec.stability,
        rec.similarityBoost,
        rec.style,
        rec.speed,
        rec.localBaseUrl,
        rec.referenceAudioPath ?? null,
        rec.referenceText ?? null,
        rec.updatedAt
      );
    log.info('voice.saved', {
      characterId: rec.characterId,
      provider: rec.provider,
      modelId: rec.modelId,
      hasAnchor: Boolean(rec.referenceAudioPath),
    });
  }

  public deleteCharacterVoice(characterId: string) {
    this.db.prepare('DELETE FROM character_voices WHERE character_id = ?').run(characterId);
    log.info('voice.deleted', { characterId });
  }

  public getAudioTrack(id: string): AudioTrackRecord | null {
    const r = this.db.prepare('SELECT * FROM audio_tracks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      shotId: String(r.shot_id),
      kind: String(r.kind) as AudioTrackKind,
      characterId: r.character_id ? String(r.character_id) : null,
      label: String(r.label),
      textOrPrompt: String(r.text_or_prompt),
      provider: String(r.provider),
      voiceId: r.voice_id ? String(r.voice_id) : null,
      startTime: Number(r.start_time),
      durationSec: Number(r.duration_sec),
      volume: Number(r.volume),
      audioUrl: String(r.audio_url),
      filePath: String(r.file_path),
      createdAt: Number(r.created_at),
      scriptLineId: r.script_line_id ? String(r.script_line_id) : null,
    };
  }

  public listAudioTracks(shotId: string): AudioTrackRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM audio_tracks WHERE shot_id = ? AND is_alternate=0 ORDER BY start_time ASC, created_at ASC')
      .all(shotId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      shotId: String(r.shot_id),
      kind: String(r.kind) as AudioTrackKind,
      characterId: r.character_id ? String(r.character_id) : null,
      label: String(r.label),
      textOrPrompt: String(r.text_or_prompt),
      provider: String(r.provider),
      voiceId: r.voice_id ? String(r.voice_id) : null,
      startTime: Number(r.start_time),
      durationSec: Number(r.duration_sec),
      volume: Number(r.volume),
      audioUrl: String(r.audio_url),
      filePath: String(r.file_path),
      createdAt: Number(r.created_at),
      scriptLineId: r.script_line_id ? String(r.script_line_id) : null,
    }));
  }

  public saveAudioTrack(rec: AudioTrackRecord) {
    this.db
      .prepare(`
        INSERT INTO audio_tracks (
          id, shot_id, kind, character_id, label, text_or_prompt, provider,
          voice_id, start_time, duration_sec, volume, audio_url, file_path, created_at, script_line_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          label=excluded.label, start_time=excluded.start_time,
          duration_sec=excluded.duration_sec, volume=excluded.volume
      `)
      .run(
        rec.id,
        rec.shotId,
        rec.kind,
        rec.characterId,
        rec.label,
        rec.textOrPrompt,
        rec.provider,
        rec.voiceId,
        rec.startTime,
        rec.durationSec,
        rec.volume,
        rec.audioUrl,
        rec.filePath,
        rec.createdAt,
        rec.scriptLineId ?? null
      );
    log.info('track.saved', { trackId: rec.id, shotId: rec.shotId, kind: rec.kind, provider: rec.provider, durationSec: rec.durationSec });
  }

  public deleteAudioTrack(id: string) {
    this.db.prepare('DELETE FROM audio_tracks WHERE id = ?').run(id);
    log.info('track.deleted', { trackId: id });
  }

  public listVideoRenders(shotId: string): VideoRenderRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM video_renders WHERE shot_id = ? ORDER BY created_at DESC')
      .all(shotId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      shotId: String(r.shot_id),
      backend: String(r.backend) as VideoRenderRecord['backend'],
      status: String(r.status) as VideoRenderRecord['status'],
      prompt: String(r.prompt),
      guideUrl: String(r.guide_url),
      guidePath: String(r.guide_path),
      outputUrl: r.output_url ? String(r.output_url) : null,
      outputPath: r.output_path ? String(r.output_path) : null,
      workflowPath: r.workflow_path ? String(r.workflow_path) : null,
      draftId: r.draft_id ? String(r.draft_id) : null,
      resolution: String(r.resolution),
      durationSec: Number(r.duration_sec),
      estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
      actualCostUsd: r.actual_cost_usd != null ? Number(r.actual_cost_usd) : null,
      createdAt: Number(r.created_at),
      segmentStart: r.segment_start != null ? Number(r.segment_start) : null,
    }));
  }

  public getVideoCostSummary(shotId?: string) {
    const rows = (
      shotId
        ? this.db.prepare('SELECT backend, status, duration_sec, estimated_cost_usd, actual_cost_usd FROM video_renders WHERE shot_id = ?').all(shotId)
        : this.db.prepare('SELECT backend, status, duration_sec, estimated_cost_usd, actual_cost_usd FROM video_renders').all()
    ) as Array<Record<string, unknown>>;

    let totalUsd = 0;
    let totalDurationSec = 0;
    let completedCount = 0;
    const byBackend: Record<string, { count: number; totalUsd: number; durationSec: number }> = {};

    for (const r of rows) {
      const status = String(r.status);
      if (status === 'exported' || status === 'failed') continue;
      const backend = String(r.backend);
      const dur = Number(r.duration_sec ?? 0);
      const cost = r.actual_cost_usd != null ? Number(r.actual_cost_usd) : Number(r.estimated_cost_usd ?? 0);
      totalUsd += cost;
      totalDurationSec += dur;
      if (status === 'completed') completedCount++;
      const entry = byBackend[backend] ?? { count: 0, totalUsd: 0, durationSec: 0 };
      entry.count++;
      entry.totalUsd = Number((entry.totalUsd + cost).toFixed(4));
      entry.durationSec = Number((entry.durationSec + dur).toFixed(2));
      byBackend[backend] = entry;
    }

    return {
      shotId: shotId ?? null,
      totalUsd: Number(totalUsd.toFixed(4)),
      totalDurationSec: Number(totalDurationSec.toFixed(2)),
      completedCount,
      byBackend,
    };
  }

  public saveVideoRender(rec: VideoRenderRecord) {
    this.db
      .prepare(`
        INSERT INTO video_renders (
          id, shot_id, backend, status, prompt, guide_url, guide_path,
          output_url, output_path, workflow_path, draft_id, resolution, duration_sec,
          estimated_cost_usd, actual_cost_usd, created_at, segment_start
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status=excluded.status, output_url=excluded.output_url,
          output_path=excluded.output_path, workflow_path=excluded.workflow_path,
          draft_id=excluded.draft_id, resolution=excluded.resolution,
          estimated_cost_usd=excluded.estimated_cost_usd,
          actual_cost_usd=COALESCE(excluded.actual_cost_usd, video_renders.actual_cost_usd)
      `)
      .run(
        rec.id,
        rec.shotId,
        rec.backend,
        rec.status,
        rec.prompt,
        rec.guideUrl,
        rec.guidePath,
        rec.outputUrl,
        rec.outputPath,
        rec.workflowPath,
        rec.draftId,
        rec.resolution,
        rec.durationSec,
        rec.estimatedCostUsd ?? 0,
        rec.actualCostUsd ?? null,
        rec.createdAt,
        rec.segmentStart ?? null
      );
    log.info('render.saved', {
      renderId: rec.id,
      shotId: rec.shotId,
      backend: rec.backend,
      status: rec.status,
      costUsd: rec.actualCostUsd ?? rec.estimatedCostUsd ?? 0,
    });
  }

  public getShotUpdatedAt(shotId: string): number | null {
    const row = this.db
      .prepare('SELECT updated_at FROM shots WHERE id = ?')
      .get(shotId) as { updated_at: number } | undefined;
    return row ? Number(row.updated_at) : null;
  }

  public getKeyframeMeta(keyframeId: string): {
    id: string;
    shotId: string;
    actorId: string;
    time: number;
    label: string;
    respectAnatomy: boolean;
  } | null {
    const row = this.db
      .prepare(`
        SELECT k.id, k.shot_id, k.actor_id, k.time_sec, k.label, s.respect_anatomy
        FROM keyframes k
        INNER JOIN shots s ON s.id = k.shot_id
        WHERE k.id = ?
      `)
      .get(keyframeId) as
      | {
          id: string;
          shot_id: string;
          actor_id: string;
          time_sec: number;
          label: string;
          respect_anatomy: number;
        }
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      shotId: String(row.shot_id),
      actorId: String(row.actor_id),
      time: Number(row.time_sec),
      label: String(row.label),
      respectAnatomy: Boolean(row.respect_anatomy),
    };
  }

  public loadShot(shotId: string): ShotState | null {
    const s = this.db.prepare('SELECT * FROM shots WHERE id = ?').get(shotId) as Record<string, unknown> | undefined;
    if (!s) return null;

    const actorRows = this.db
      .prepare('SELECT * FROM actors WHERE shot_id = ? ORDER BY sort_order ASC')
      .all(shotId) as Array<Record<string, unknown>>;

    const kfRows = this.db
      .prepare('SELECT * FROM keyframes WHERE shot_id = ? ORDER BY actor_id ASC, time_sec ASC')
      .all(shotId) as Array<Record<string, unknown>>;

    // Single indexed join loads all numeric bone rotations for this shot without any JSON parsing
    const boneRows = this.db
      .prepare(`
        SELECT kb.keyframe_id, kb.bone_name, kb.rx, kb.ry, kb.rz
        FROM keyframe_bones kb
        INNER JOIN keyframes k ON k.id = kb.keyframe_id
        WHERE k.shot_id = ?
      `)
      .all(shotId) as Array<{ keyframe_id: string; bone_name: BoneName; rx: number; ry: number; rz: number }>;

    const bonesByKf = new Map<string, Record<BoneName, Vec3>>();
    for (const row of boneRows) {
      let map = bonesByKf.get(row.keyframe_id);
      if (!map) {
        map = {} as Record<BoneName, Vec3>;
        for (const b of BONE_LIST) map[b.name] = [0, 0, 0];
        bonesByKf.set(row.keyframe_id, map);
      }
      map[row.bone_name] = [row.rx, row.ry, row.rz];
    }

    const kfsByActor = new Map<string, Keyframe[]>();
    for (const kr of kfRows) {
      const kfId = String(kr.id);
      const actorId = String(kr.actor_id);
      let boneMap = bonesByKf.get(kfId);
      if (!boneMap) {
        boneMap = {} as Record<BoneName, Vec3>;
        for (const b of BONE_LIST) boneMap[b.name] = [0, 0, 0];
      }
      const list = kfsByActor.get(actorId) ?? [];
      const kf: Keyframe = {
        id: kfId,
        time: Number(kr.time_sec),
        label: String(kr.label),
        easing: String(kr.easing) as EasingType,
        pose: {
          rootPos: [Number(kr.root_x), Number(kr.root_y), Number(kr.root_z)],
          bones: boneMap,
        },
      };
      if (kr.cadence !== null && kr.cadence !== undefined) {
        const c = Number(kr.cadence);
        if (c === 1 || c === 2 || c === 3 || c === 4) kf.cadence = c;
      }
      list.push(kf);
      kfsByActor.set(actorId, list);
    }

    const actors: ActorTrack[] = actorRows.map((ar) => {
      const id = String(ar.id);
      return {
        character: {
          id,
          name: String(ar.name),
          proportion: String(ar.proportion) as ProportionPreset,
          hairStyle: String(ar.hair_style) as HairProxyStyle,
          showCloak: Boolean(ar.show_cloak),
          showKatana: Boolean(ar.show_katana),
          rightHandProp: (ar.right_hand_prop ? String(ar.right_hand_prop) : ar.show_katana ? 'katana' : 'none') as PropId,
          leftHandProp: (ar.left_hand_prop ? String(ar.left_hand_prop) : 'none') as PropId,
          semanticOffset: Number(ar.semantic_offset),
          palette: {
            skin: String(ar.skin_hex),
            hair: String(ar.hair_hex),
            outfitPrimary: String(ar.outfit_primary_hex),
            outfitSecondary: String(ar.outfit_secondary_hex),
            accent: String(ar.accent_hex),
          },
        },
        keyframes: kfsByActor.get(id) ?? [],
      };
    });

    const cutRows = this.db
      .prepare('SELECT * FROM camera_cuts WHERE shot_id = ? ORDER BY start_time ASC')
      .all(shotId) as Array<Record<string, unknown>>;

    const readVec3 = (x: unknown, y: unknown, z: unknown): Vec3 | undefined =>
      x != null && y != null && z != null ? [Number(x), Number(y), Number(z)] : undefined;

    const cameraCuts: CameraCut[] = cutRows.map((c) => {
      const cut: CameraCut = {
        id: String(c.id),
        startTime: Number(c.start_time),
        endTime: Number(c.end_time),
        presetId: String(c.preset_id) as CameraPresetId,
        targetActorId: String(c.target_actor_id),
        actLabel: String(c.act_label),
      };
      if (c.end_preset_id != null) cut.endPresetId = String(c.end_preset_id) as CameraPresetId;
      const customPos = readVec3(c.custom_pos_x, c.custom_pos_y, c.custom_pos_z);
      if (customPos) cut.customPos = customPos;
      const customTarget = readVec3(c.custom_target_x, c.custom_target_y, c.custom_target_z);
      if (customTarget) cut.customTarget = customTarget;
      const endPos = readVec3(c.end_pos_x, c.end_pos_y, c.end_pos_z);
      if (endPos) cut.endPos = endPos;
      const endTarget = readVec3(c.end_target_x, c.end_target_y, c.end_target_z);
      if (endTarget) cut.endTarget = endTarget;
      if (c.fov_mm != null) cut.fovMm = Number(c.fov_mm);
      if (c.end_fov_mm != null) cut.endFovMm = Number(c.end_fov_mm);
      if (c.dutch_deg != null) cut.dutchDeg = Number(c.dutch_deg);
      if (c.end_dutch_deg != null) cut.endDutchDeg = Number(c.end_dutch_deg);
      if (c.camera_easing != null) cut.cameraEasing = String(c.camera_easing) as EasingType;
      return cut;
    });

    const fxRows = this.db
      .prepare('SELECT * FROM fx_macros WHERE shot_id = ? ORDER BY start_time ASC')
      .all(shotId) as Array<Record<string, unknown>>;

    const fxMacros: FxMacroInstance[] = fxRows.map((f) => ({
      id: String(f.id),
      macroId: String(f.macro_id) as FxMacroId,
      startTime: Number(f.start_time),
      duration: Number(f.duration),
      intensity: Number(f.intensity),
    }));

    return {
      title: String(s.title),
      duration: Number(s.duration),
      fps: Number(s.fps),
      cadence: Number(s.cadence) as AnimeCadence,
      aspectRatio: String(s.aspect_ratio) as AspectRatio,
      passMode: String(s.pass_mode) as RenderPassMode,
      seedanceTier: String(s.seedance_tier) as SeedanceTier,
      includeDepthPass: Boolean(s.include_depth),
      includeMaskPass: Boolean(s.include_mask),
      cameraPresetId: String(s.camera_preset_id) as CameraPresetId,
      useAutoCameraCuts: Boolean(s.use_auto_camera_cuts),
      lockToShotCamera: Boolean(s.lock_to_shot_camera),
      showGuides: Boolean(s.show_guides),
      respectAnatomy: s.respect_anatomy !== undefined ? Boolean(s.respect_anatomy) : true,
      hypeWarp: s.hype_warp !== undefined ? Number(s.hype_warp) : 0.75,
      environmentName: String(s.environment_name),
      stylePrompt: String(s.style_prompt),
      ...loadSceneExtras(this.db, shotId),
      actors,
      cameraCuts,
      fxMacros,
    };
  }

  public saveShot(shotId: string, shot: ShotState) {
    const now = Date.now();
    const done = log.time('shot.save', { shotId });
    // A new shot joins the series it was made in, and stays there
    const newShotSeries = this.db.prepare('SELECT 1 FROM shots WHERE id = ?').get(shotId) ? null : currentSeriesId(this.db);
    this.history.beforeMutation(shotId);
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`
          INSERT INTO shots (
            id, title, duration, fps, cadence, aspect_ratio, pass_mode,
            seedance_tier, include_depth, include_mask, camera_preset_id,
            use_auto_camera_cuts, lock_to_shot_camera, show_guides,
            respect_anatomy, hype_warp,
            environment_name, style_prompt, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title=excluded.title, duration=excluded.duration, fps=excluded.fps,
            cadence=excluded.cadence, aspect_ratio=excluded.aspect_ratio,
            pass_mode=excluded.pass_mode, seedance_tier=excluded.seedance_tier,
            include_depth=excluded.include_depth, include_mask=excluded.include_mask,
            camera_preset_id=excluded.camera_preset_id,
            use_auto_camera_cuts=excluded.use_auto_camera_cuts,
            lock_to_shot_camera=excluded.lock_to_shot_camera,
            show_guides=excluded.show_guides,
            respect_anatomy=excluded.respect_anatomy,
            hype_warp=excluded.hype_warp,
            environment_name=excluded.environment_name,
            style_prompt=excluded.style_prompt, updated_at=excluded.updated_at
        `)
        .run(
          shotId,
          shot.title,
          shot.duration,
          shot.fps,
          shot.cadence,
          shot.aspectRatio,
          shot.passMode,
          shot.seedanceTier,
          shot.includeDepthPass ? 1 : 0,
          shot.includeMaskPass ? 1 : 0,
          shot.cameraPresetId,
          shot.useAutoCameraCuts ? 1 : 0,
          shot.lockToShotCamera ? 1 : 0,
          shot.showGuides ? 1 : 0,
          shot.respectAnatomy ? 1 : 0,
          shot.hypeWarp,
          shot.environmentName,
          shot.stylePrompt,
          now
        );
      if (newShotSeries) this.db.prepare('UPDATE shots SET series_id = ? WHERE id = ?').run(newShotSeries, shotId);

      // Replace normalized child rows cleanly inside the transaction
      this.db.prepare('DELETE FROM keyframe_bones WHERE keyframe_id IN (SELECT id FROM keyframes WHERE shot_id = ?)').run(shotId);
      this.db.prepare('DELETE FROM keyframes WHERE shot_id = ?').run(shotId);
      this.db.prepare('DELETE FROM actors WHERE shot_id = ?').run(shotId);
      this.db.prepare('DELETE FROM camera_cuts WHERE shot_id = ?').run(shotId);
      this.db.prepare('DELETE FROM fx_macros WHERE shot_id = ?').run(shotId);

      const insActor = this.db.prepare(`
        INSERT INTO actors (
          shot_id, id, name, proportion, hair_style, show_cloak, show_katana,
          right_hand_prop, left_hand_prop,
          semantic_offset, skin_hex, hair_hex, outfit_primary_hex,
          outfit_secondary_hex, accent_hex, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insKf = this.db.prepare(`
        INSERT INTO keyframes (
          id, shot_id, actor_id, time_sec, label, easing, cadence, root_x, root_y, root_z
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insBone = this.db.prepare(`
        INSERT INTO keyframe_bones (keyframe_id, bone_name, rx, ry, rz)
        VALUES (?, ?, ?, ?, ?)
      `);

      // Keyframe, camera cut and effect ids are unique across the whole database, but they are
      // made per shot ("kuro-kf-1", "c1", "fx-1"), so the same character, template or cut list in a
      // second shot would collide. An id another shot already uses gets this shot's id in front.
      const ownedElsewhere = {
        keyframes: this.db.prepare('SELECT 1 FROM keyframes WHERE id = ? AND shot_id <> ?'),
        camera_cuts: this.db.prepare('SELECT 1 FROM camera_cuts WHERE id = ? AND shot_id <> ?'),
        fx_macros: this.db.prepare('SELECT 1 FROM fx_macros WHERE id = ? AND shot_id <> ?'),
      };
      const scopedId = (table: keyof typeof ownedElsewhere, id: string): string => {
        if (!ownedElsewhere[table].get(id, shotId)) return id;
        let next = `${shotId}~${id}`;
        for (let n = 2; ownedElsewhere[table].get(next, shotId); n++) next = `${shotId}~${id}~${n}`;
        return next;
      };
      for (const actor of shot.actors) for (const kf of actor.keyframes) kf.id = scopedId('keyframes', kf.id);
      for (const cut of shot.cameraCuts) cut.id = scopedId('camera_cuts', cut.id);
      for (const fx of shot.fxMacros ?? []) fx.id = scopedId('fx_macros', fx.id);

      shot.actors.forEach((actor, idx) => {
        const c = actor.character;
        const rProp: PropId = c.rightHandProp ?? (c.showKatana ? 'katana' : 'none');
        const lProp: PropId = c.leftHandProp ?? 'none';
        insActor.run(
          shotId,
          c.id,
          c.name,
          c.proportion,
          c.hairStyle,
          c.showCloak ? 1 : 0,
          rProp !== 'none' || lProp !== 'none' ? 1 : 0,
          rProp,
          lProp,
          c.semanticOffset ?? idx,
          c.palette.skin,
          c.palette.hair,
          c.palette.outfitPrimary,
          c.palette.outfitSecondary,
          c.palette.accent,
          idx
        );

        for (const kf of actor.keyframes) {
          insKf.run(
            kf.id,
            shotId,
            c.id,
            kf.time,
            kf.label,
            kf.easing,
            kf.cadence ?? null,
            kf.pose.rootPos[0],
            kf.pose.rootPos[1],
            kf.pose.rootPos[2]
          );
          for (const b of BONE_LIST) {
            const rot = kf.pose.bones[b.name] ?? [0, 0, 0];
            insBone.run(kf.id, b.name, rot[0], rot[1], rot[2]);
          }
        }
      });

      const insCut = this.db.prepare(`
        INSERT INTO camera_cuts (
          id, shot_id, start_time, end_time, preset_id, target_actor_id, act_label,
          end_preset_id,
          custom_pos_x, custom_pos_y, custom_pos_z,
          custom_target_x, custom_target_y, custom_target_z,
          end_pos_x, end_pos_y, end_pos_z,
          end_target_x, end_target_y, end_target_z,
          fov_mm, end_fov_mm, dutch_deg, end_dutch_deg, camera_easing
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const cut of shot.cameraCuts) {
        insCut.run(
          cut.id,
          shotId,
          cut.startTime,
          cut.endTime,
          cut.presetId,
          cut.targetActorId,
          cut.actLabel,
          cut.endPresetId ?? null,
          cut.customPos ? cut.customPos[0] : null,
          cut.customPos ? cut.customPos[1] : null,
          cut.customPos ? cut.customPos[2] : null,
          cut.customTarget ? cut.customTarget[0] : null,
          cut.customTarget ? cut.customTarget[1] : null,
          cut.customTarget ? cut.customTarget[2] : null,
          cut.endPos ? cut.endPos[0] : null,
          cut.endPos ? cut.endPos[1] : null,
          cut.endPos ? cut.endPos[2] : null,
          cut.endTarget ? cut.endTarget[0] : null,
          cut.endTarget ? cut.endTarget[1] : null,
          cut.endTarget ? cut.endTarget[2] : null,
          cut.fovMm ?? null,
          cut.endFovMm ?? null,
          cut.dutchDeg ?? null,
          cut.endDutchDeg ?? null,
          cut.cameraEasing ?? null
        );
      }

      const insFx = this.db.prepare(`
        INSERT INTO fx_macros (id, shot_id, macro_id, start_time, duration, intensity)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const fx of shot.fxMacros) {
        insFx.run(fx.id, shotId, fx.macroId, fx.startTime, fx.duration, fx.intensity);
      }

      saveSceneExtras(this.db, shotId, shot);
      this.db.exec('COMMIT');
    } catch (err) {
      log.error('shot.save_failed', err, { shotId });
      this.db.exec('ROLLBACK');
      throw err;
    }
    done({
      actors: shot.actors.length,
      keyframes: shot.actors.reduce((n, a) => n + a.keyframes.length, 0),
      cameraCuts: shot.cameraCuts.length,
      fxMacros: shot.fxMacros.length,
      isNew: newShotSeries !== null,
    }, newShotSeries !== null ? 'info' : 'debug');
    this.afterShotMutation(shotId);
  }

  // O(1) targeted single-bone update — zero full-shot rewrite, zero blob parsing
  public updateSingleBone(keyframeId: string, boneName: BoneName, rx: number, ry: number, rz: number): number {
    const historyShotId = this.shotIdOfKeyframe(keyframeId);
    if (historyShotId) this.history.beforeMutation(historyShotId);
    const now = Date.now();
    this.db
      .prepare(`
        INSERT INTO keyframe_bones (keyframe_id, bone_name, rx, ry, rz)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(keyframe_id, bone_name) DO UPDATE SET
          rx=excluded.rx, ry=excluded.ry, rz=excluded.rz
      `)
      .run(keyframeId, boneName, rx, ry, rz);
    this.db
      .prepare('UPDATE shots SET updated_at = ? WHERE id = (SELECT shot_id FROM keyframes WHERE id = ?)')
      .run(now, keyframeId);
    if (historyShotId) this.afterShotMutation(historyShotId);
    return now;
  }

  // O(1) targeted single-keyframe root position update
  public updateKeyframeRoot(keyframeId: string, rootX: number, rootY: number, rootZ: number): number {
    const historyShotId = this.shotIdOfKeyframe(keyframeId);
    if (historyShotId) this.history.beforeMutation(historyShotId);
    const now = Date.now();
    this.db
      .prepare('UPDATE keyframes SET root_x = ?, root_y = ?, root_z = ? WHERE id = ?')
      .run(rootX, rootY, rootZ, keyframeId);
    this.db
      .prepare('UPDATE shots SET updated_at = ? WHERE id = (SELECT shot_id FROM keyframes WHERE id = ?)')
      .run(now, keyframeId);
    if (historyShotId) this.afterShotMutation(historyShotId);
    return now;
  }

  // ---- History, backups and raw access (used by server/history.ts, server/backups.ts, MCP) ----

  /** Underlying SQLite handle for companion modules (scene store, backups). */
  public get raw(): DatabaseSync {
    return this.db;
  }

  public close() {
    this.db.close();
  }

  private shotIdOfKeyframe(keyframeId: string): string | null {
    const row = this.db.prepare('SELECT shot_id FROM keyframes WHERE id = ?').get(keyframeId) as
      | { shot_id: string }
      | undefined;
    return row ? String(row.shot_id) : null;
  }

  private afterShotMutation(shotId: string) {
    this.history.afterMutation(shotId);
    maybePeriodicBackup(this.db, this.dbPath);
  }
}
