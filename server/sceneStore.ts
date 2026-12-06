import type { DatabaseSync } from 'node:sqlite';
import {
  BONE_LIST,
  BoneName,
  CollisionMode,
  EnvironmentSettings,
  PhysicsEvent,
  PhysicsEventKind,
  PhysicsMaterialKind,
  PhysicsShapeKind,
  PlaybackMode,
  PoseData,
  PropId,
  ShotState,
  StageProp,
  StagePropKind,
  TimeOfDay,
  Vec3,
  WeatherKind,
} from '../src/core/types';
import { createLogger } from './logger';

const log = createLogger('scene');

/**
 * Normalized tables for environment lighting, stage set pieces and user-saved pose presets.
 * A shot with no shot_environments row is a legacy shot: the app falls back to the default stage.
 */
export function initSceneTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shot_scene_prompts (
      shot_id TEXT PRIMARY KEY,
      scene_prompt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shot_prompt_notes (
      shot_id TEXT NOT NULL,
      note_key TEXT NOT NULL,
      note TEXT NOT NULL,
      PRIMARY KEY (shot_id, note_key)
    );
    CREATE TABLE IF NOT EXISTS shot_motion_settings (
      shot_id TEXT PRIMARY KEY,
      playback_mode TEXT NOT NULL CHECK (playback_mode IN ('smooth', 'stepped')),
      collision_mode TEXT NOT NULL CHECK (collision_mode IN ('off', 'detect', 'resolve')),
      show_contacts INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS shot_environments (
      shot_id TEXT PRIMARY KEY,
      preset_id TEXT NOT NULL,
      time_of_day TEXT NOT NULL,
      weather TEXT NOT NULL,
      sky_color TEXT NOT NULL,
      ground_color TEXT NOT NULL,
      grid_visible INTEGER NOT NULL,
      ambient_color TEXT NOT NULL,
      ambient_intensity REAL NOT NULL,
      key_light_color TEXT NOT NULL,
      key_light_intensity REAL NOT NULL,
      key_light_azimuth REAL NOT NULL,
      key_light_elevation REAL NOT NULL,
      rim_light_color TEXT NOT NULL,
      rim_light_intensity REAL NOT NULL,
      fog_color TEXT NOT NULL,
      fog_density REAL NOT NULL,
      FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stage_props (
      shot_id TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      pos_x REAL NOT NULL,
      pos_y REAL NOT NULL,
      pos_z REAL NOT NULL,
      rotation_y REAL NOT NULL,
      scale_x REAL NOT NULL,
      scale_y REAL NOT NULL,
      scale_z REAL NOT NULL,
      color TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      PRIMARY KEY (shot_id, id),
      FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS custom_poses (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      root_x REAL NOT NULL,
      root_y REAL NOT NULL,
      root_z REAL NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_pose_bones (
      pose_id TEXT NOT NULL,
      bone_name TEXT NOT NULL,
      rx REAL NOT NULL,
      ry REAL NOT NULL,
      rz REAL NOT NULL,
      PRIMARY KEY (pose_id, bone_name),
      FOREIGN KEY (pose_id) REFERENCES custom_poses(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS physics_events (
      shot_id TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      start_time REAL NOT NULL,
      duration REAL NOT NULL,
      material TEXT NOT NULL,
      shape TEXT NOT NULL,
      prop_id TEXT,
      origin_x REAL NOT NULL,
      origin_y REAL NOT NULL,
      origin_z REAL NOT NULL,
      vel_x REAL NOT NULL,
      vel_y REAL NOT NULL,
      vel_z REAL NOT NULL,
      spread REAL NOT NULL,
      spin REAL NOT NULL,
      count INTEGER NOT NULL,
      scale REAL NOT NULL,
      gravity REAL NOT NULL,
      bounciness REAL NOT NULL,
      seed INTEGER NOT NULL,
      color TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      PRIMARY KEY (shot_id, id),
      FOREIGN KEY (shot_id) REFERENCES shots(id) ON DELETE CASCADE
    );
  `);
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
  return Boolean(row);
}

type SceneExtras = Pick<
  ShotState,
  'environment' | 'stageProps' | 'physicsEvents' | 'playbackMode' | 'collisionMode' | 'showCollisionContacts' | 'scenePrompt' | 'continuityPrompt' | 'cutStaging' | 'noPlateCuts'
>;

export function loadSceneExtras(db: DatabaseSync, shotId: string): SceneExtras {
  return {
    ...loadMotionSettings(db, shotId),
    ...loadEnvironmentExtras(db, shotId),
    ...loadPhysicsExtras(db, shotId),
    ...loadScenePrompt(db, shotId),
    ...loadPromptNotes(db, shotId),
  };
}

function loadScenePrompt(db: DatabaseSync, shotId: string): { scenePrompt?: string } {
  if (!tableExists(db, 'shot_scene_prompts')) return {};
  const r = db.prepare('SELECT scene_prompt FROM shot_scene_prompts WHERE shot_id = ?').get(shotId) as
    | { scene_prompt: string }
    | undefined;
  return r ? { scenePrompt: String(r.scene_prompt) } : {};
}

/** A shot saved without the field (an older copy of it) leaves the stored scene alone; an empty one clears it. */
function saveScenePrompt(db: DatabaseSync, shotId: string, shot: ShotState) {
  if (shot.scenePrompt === undefined || !tableExists(db, 'shot_scene_prompts')) return;
  const text = shot.scenePrompt.trim();
  if (!text) {
    db.prepare('DELETE FROM shot_scene_prompts WHERE shot_id = ?').run(shotId);
    return;
  }
  db.prepare(`
    INSERT INTO shot_scene_prompts (shot_id, scene_prompt) VALUES (?, ?)
    ON CONFLICT(shot_id) DO UPDATE SET scene_prompt = excluded.scene_prompt
  `).run(shotId, text);
}

/** Key of a camera cut's staging note; the shot's continuity note has the key 'continuity'. */
const CUT_NOTE = 'cut:';
/** Key that switches off a camera cut's background picture. */
const NO_PLATE_NOTE = 'noplate:';

/** The prompt notes written for a shot: its continuity rules and what each camera cut shows. */
function loadPromptNotes(db: DatabaseSync, shotId: string): { continuityPrompt?: string; cutStaging?: Record<string, string>; noPlateCuts?: string[] } {
  if (!tableExists(db, 'shot_prompt_notes')) return {};
  const rows = db.prepare('SELECT note_key, note FROM shot_prompt_notes WHERE shot_id = ?').all(shotId) as Array<{ note_key: string; note: string }>;
  const out: { continuityPrompt?: string; cutStaging?: Record<string, string>; noPlateCuts?: string[] } = {};
  for (const r of rows) {
    if (r.note_key === 'continuity') out.continuityPrompt = String(r.note);
    else if (r.note_key.startsWith(CUT_NOTE)) (out.cutStaging ??= {})[r.note_key.slice(CUT_NOTE.length)] = String(r.note);
    else if (r.note_key.startsWith(NO_PLATE_NOTE)) (out.noPlateCuts ??= []).push(r.note_key.slice(NO_PLATE_NOTE.length));
  }
  return out;
}

/** A shot saved without a field leaves what is stored alone; an empty text clears it, and a staging map replaces all the cut notes. */
function savePromptNotes(db: DatabaseSync, shotId: string, shot: ShotState) {
  if (!tableExists(db, 'shot_prompt_notes')) return;
  const put = db.prepare(`
    INSERT INTO shot_prompt_notes (shot_id, note_key, note) VALUES (?, ?, ?)
    ON CONFLICT(shot_id, note_key) DO UPDATE SET note = excluded.note
  `);
  if (shot.continuityPrompt !== undefined) {
    const text = shot.continuityPrompt.trim();
    if (text) put.run(shotId, 'continuity', text);
    else db.prepare("DELETE FROM shot_prompt_notes WHERE shot_id = ? AND note_key = 'continuity'").run(shotId);
  }
  if (shot.cutStaging !== undefined) {
    db.prepare("DELETE FROM shot_prompt_notes WHERE shot_id = ? AND note_key LIKE 'cut:%'").run(shotId);
    for (const [cutId, text] of Object.entries(shot.cutStaging)) {
      if (text.trim()) put.run(shotId, CUT_NOTE + cutId, text.trim());
    }
  }
  if (shot.noPlateCuts !== undefined) {
    db.prepare("DELETE FROM shot_prompt_notes WHERE shot_id = ? AND note_key LIKE 'noplate:%'").run(shotId);
    for (const cutId of shot.noPlateCuts) put.run(shotId, NO_PLATE_NOTE + cutId, '1');
  }
}

function loadPhysicsExtras(db: DatabaseSync, shotId: string): { physicsEvents: PhysicsEvent[] } {
  if (!tableExists(db, 'physics_events')) return { physicsEvents: [] };
  const rows = db
    .prepare('SELECT * FROM physics_events WHERE shot_id = ? ORDER BY start_time ASC, sort_order ASC')
    .all(shotId) as Array<Record<string, unknown>>;
  if (rows.length === 0) return { physicsEvents: [] };
  return {
    physicsEvents: rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as PhysicsEventKind,
      label: String(r.label),
      startTime: Number(r.start_time),
      duration: Number(r.duration),
      material: String(r.material) as PhysicsMaterialKind,
      shape: String(r.shape) as PhysicsShapeKind,
      propId: r.prop_id ? (String(r.prop_id) as PropId) : undefined,
      origin: [Number(r.origin_x), Number(r.origin_y), Number(r.origin_z)],
      velocity: [Number(r.vel_x), Number(r.vel_y), Number(r.vel_z)],
      spread: Number(r.spread),
      spin: Number(r.spin),
      count: Number(r.count),
      scale: Number(r.scale),
      gravity: Number(r.gravity),
      bounciness: Number(r.bounciness),
      seed: Number(r.seed),
      color: String(r.color),
    })),
  };
}

function loadMotionSettings(db: DatabaseSync, shotId: string): SceneExtras {
  if (!tableExists(db, 'shot_motion_settings')) return {};
  const r = db.prepare('SELECT * FROM shot_motion_settings WHERE shot_id = ?').get(shotId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return {};
  return {
    playbackMode: String(r.playback_mode) as PlaybackMode,
    collisionMode: String(r.collision_mode) as CollisionMode,
    showCollisionContacts: Boolean(r.show_contacts),
  };
}

function loadEnvironmentExtras(
  db: DatabaseSync,
  shotId: string
): { environment?: EnvironmentSettings; stageProps?: StageProp[] } {
  if (!tableExists(db, 'shot_environments')) return {};
  const e = db.prepare('SELECT * FROM shot_environments WHERE shot_id = ?').get(shotId) as
    | Record<string, unknown>
    | undefined;
  if (!e) return {};

  const environment: EnvironmentSettings = {
    presetId: String(e.preset_id),
    timeOfDay: String(e.time_of_day) as TimeOfDay,
    weather: String(e.weather) as WeatherKind,
    skyColor: String(e.sky_color),
    groundColor: String(e.ground_color),
    gridVisible: Boolean(e.grid_visible),
    ambientColor: String(e.ambient_color),
    ambientIntensity: Number(e.ambient_intensity),
    keyLightColor: String(e.key_light_color),
    keyLightIntensity: Number(e.key_light_intensity),
    keyLightAzimuthDeg: Number(e.key_light_azimuth),
    keyLightElevationDeg: Number(e.key_light_elevation),
    rimLightColor: String(e.rim_light_color),
    rimLightIntensity: Number(e.rim_light_intensity),
    fogColor: String(e.fog_color),
    fogDensity: Number(e.fog_density),
  };

  const rows = db
    .prepare('SELECT * FROM stage_props WHERE shot_id = ? ORDER BY sort_order ASC')
    .all(shotId) as Array<Record<string, unknown>>;
  const stageProps: StageProp[] = rows.map((r) => ({
    id: String(r.id),
    kind: String(r.kind) as StagePropKind,
    label: String(r.label),
    position: [Number(r.pos_x), Number(r.pos_y), Number(r.pos_z)],
    rotationYDeg: Number(r.rotation_y),
    scale: [Number(r.scale_x), Number(r.scale_y), Number(r.scale_z)],
    color: String(r.color),
  }));

  return { environment, stageProps };
}

/** Call inside the saveShot transaction. Leaves rows untouched when the shot carries no environment. */
export function saveSceneExtras(db: DatabaseSync, shot_id: string, shot: ShotState) {
  if (shot.playbackMode !== undefined || shot.collisionMode !== undefined || shot.showCollisionContacts !== undefined) {
    db.prepare(`
      INSERT INTO shot_motion_settings (shot_id, playback_mode, collision_mode, show_contacts) VALUES (?, ?, ?, ?)
      ON CONFLICT(shot_id) DO UPDATE SET playback_mode = excluded.playback_mode,
        collision_mode = excluded.collision_mode, show_contacts = excluded.show_contacts
    `).run(shot_id, shot.playbackMode ?? 'smooth', shot.collisionMode ?? 'resolve', shot.showCollisionContacts ? 1 : 0);
  }
  saveEnvironmentExtras(db, shot_id, shot);
  savePhysicsExtras(db, shot_id, shot);
  saveScenePrompt(db, shot_id, shot);
  savePromptNotes(db, shot_id, shot);
}

function savePhysicsExtras(db: DatabaseSync, shotId: string, shot: ShotState) {
  if (!tableExists(db, 'physics_events')) return;
  if (shot.physicsEvents === undefined) return;
  db.prepare('DELETE FROM physics_events WHERE shot_id = ?').run(shotId);
  const ins = db.prepare(`
    INSERT INTO physics_events (
      shot_id, id, kind, label, start_time, duration, material, shape, prop_id,
      origin_x, origin_y, origin_z, vel_x, vel_y, vel_z,
      spread, spin, count, scale, gravity, bounciness, seed, color, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  shot.physicsEvents.forEach((ev, idx) => {
    ins.run(
      shotId,
      ev.id,
      ev.kind,
      ev.label,
      ev.startTime,
      ev.duration,
      ev.material,
      ev.shape,
      ev.propId ?? null,
      ev.origin[0],
      ev.origin[1],
      ev.origin[2],
      ev.velocity[0],
      ev.velocity[1],
      ev.velocity[2],
      ev.spread,
      ev.spin,
      ev.count,
      ev.scale,
      ev.gravity,
      ev.bounciness,
      ev.seed,
      ev.color,
      idx
    );
  });
}

function saveEnvironmentExtras(db: DatabaseSync, shotId: string, shot: ShotState) {
  if (!shot.environment) return;
  const env = shot.environment;
  log.info('scene.saved', { shotId, presetId: env.presetId, stageProps: (shot.stageProps ?? []).length });
  db.prepare('DELETE FROM shot_environments WHERE shot_id = ?').run(shotId);
  db.prepare('DELETE FROM stage_props WHERE shot_id = ?').run(shotId);
  db.prepare(`
    INSERT INTO shot_environments (
      shot_id, preset_id, time_of_day, weather, sky_color, ground_color, grid_visible,
      ambient_color, ambient_intensity, key_light_color, key_light_intensity,
      key_light_azimuth, key_light_elevation, rim_light_color, rim_light_intensity,
      fog_color, fog_density
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    shotId,
    env.presetId,
    env.timeOfDay,
    env.weather,
    env.skyColor,
    env.groundColor,
    env.gridVisible ? 1 : 0,
    env.ambientColor,
    env.ambientIntensity,
    env.keyLightColor,
    env.keyLightIntensity,
    env.keyLightAzimuthDeg,
    env.keyLightElevationDeg,
    env.rimLightColor,
    env.rimLightIntensity,
    env.fogColor,
    env.fogDensity
  );

  const ins = db.prepare(`
    INSERT INTO stage_props (
      shot_id, id, kind, label, pos_x, pos_y, pos_z, rotation_y,
      scale_x, scale_y, scale_z, color, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  (shot.stageProps ?? []).forEach((p, i) => {
    ins.run(
      shotId,
      p.id,
      p.kind,
      p.label,
      p.position[0],
      p.position[1],
      p.position[2],
      p.rotationYDeg,
      p.scale[0],
      p.scale[1],
      p.scale[2],
      p.color,
      i
    );
  });
}

// ---------------- Custom pose presets ----------------

export interface CustomPoseRecord {
  id: string;
  name: string;
  category: string;
  pose: PoseData;
  createdAt: number;
}

export function listCustomPoses(db: DatabaseSync): CustomPoseRecord[] {
  const poses = db.prepare('SELECT * FROM custom_poses ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
  const bones = db.prepare('SELECT * FROM custom_pose_bones').all() as Array<{
    pose_id: string;
    bone_name: BoneName;
    rx: number;
    ry: number;
    rz: number;
  }>;
  const byPose = new Map<string, Record<BoneName, Vec3>>();
  for (const b of bones) {
    let m = byPose.get(b.pose_id);
    if (!m) {
      m = {} as Record<BoneName, Vec3>;
      for (const bl of BONE_LIST) m[bl.name] = [0, 0, 0];
      byPose.set(b.pose_id, m);
    }
    m[b.bone_name] = [b.rx, b.ry, b.rz];
  }
  return poses.map((p) => {
    const id = String(p.id);
    let boneMap = byPose.get(id);
    if (!boneMap) {
      boneMap = {} as Record<BoneName, Vec3>;
      for (const bl of BONE_LIST) boneMap[bl.name] = [0, 0, 0];
    }
    return {
      id,
      name: String(p.name),
      category: String(p.category),
      createdAt: Number(p.created_at),
      pose: { rootPos: [Number(p.root_x), Number(p.root_y), Number(p.root_z)], bones: boneMap },
    };
  });
}

export function getCustomPose(db: DatabaseSync, id: string): CustomPoseRecord | null {
  return listCustomPoses(db).find((p) => p.id === id) ?? null;
}

export function saveCustomPose(db: DatabaseSync, rec: Omit<CustomPoseRecord, 'createdAt'>) {
  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO custom_poses (id, name, category, root_x, root_y, root_z, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, category=excluded.category,
        root_x=excluded.root_x, root_y=excluded.root_y, root_z=excluded.root_z
    `).run(rec.id, rec.name, rec.category, rec.pose.rootPos[0], rec.pose.rootPos[1], rec.pose.rootPos[2], Date.now());
    db.prepare('DELETE FROM custom_pose_bones WHERE pose_id = ?').run(rec.id);
    const ins = db.prepare('INSERT INTO custom_pose_bones (pose_id, bone_name, rx, ry, rz) VALUES (?, ?, ?, ?, ?)');
    for (const b of BONE_LIST) {
      const r = rec.pose.bones[b.name] ?? [0, 0, 0];
      ins.run(rec.id, b.name, r[0], r[1], r[2]);
    }
    db.exec('COMMIT');
    log.info('pose.saved', { poseId: rec.id, category: rec.category, bones: BONE_LIST.length });
  } catch (err) {
    log.error('pose.save_failed', err, { poseId: rec.id });
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteCustomPose(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM custom_poses WHERE id = ?').run(id);
  const deleted = Number(res.changes) > 0;
  if (deleted) log.info('pose.deleted', { poseId: id });
  else log.warn('pose.delete_missing', { poseId: id });
  return deleted;
}
