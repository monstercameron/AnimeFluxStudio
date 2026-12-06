// Scenes and the script: the layer between the story and the shots.
//
// A series' story has episodes. An episode is told in scenes, in order. A scene has its script
// (action lines, dialogue lines and sound cues, in order) and the shots that show it, in order.
// Every stage of making a scene is worked out from what exists, never ticked by hand:
//
//   script → voice → blocking → sound → video → cut
//
// Shared by the server, the MCP tools and the browser. Types and pure helpers only.

export type ScriptLineKind = 'action' | 'dialogue' | 'sound';

export interface ScriptLine {
  id: string;
  sceneId: string;
  /** 0-based order within the scene. */
  position: number;
  kind: ScriptLineKind;
  /** Who speaks (dialogue only): a character id from the cast. */
  characterId: string | null;
  /** The spoken words, the action, or the sound described. */
  text: string;
  /** How it is said or done, e.g. "quietly, not looking at him". Empty when none. */
  direction: string;
  /** The shot this line plays in; null until it is placed. */
  shotId: string | null;
  /** The voiced take of a dialogue line, an audio track in its shot; null until voiced. */
  audioTrackId: string | null;
  /** The words were changed after the take was voiced: the take no longer says them. */
  voiceStale: boolean;
  updatedAt: number;
}

export interface Scene {
  id: string;
  seriesId: string;
  /** The episode it belongs to; null while it is not in one yet. */
  episodeId: string | null;
  /** 0-based order within its episode (or among the scenes in no episode). */
  position: number;
  title: string;
  /** What happens, in a sentence or two. */
  summary: string;
  /** Where it happens, in words (may name a world bible place). */
  location: string;
  updatedAt: number;
}

export interface SceneShot {
  /** The shot id, as every shot tool and page uses it. */
  id: string;
  title: string;
  /** Seconds. */
  duration: number;
  /** 0-based order within the scene. */
  position: number;
}

export type StageKey = 'script' | 'voice' | 'blocking' | 'sound' | 'video' | 'cut';
export type StageProgress = 'none' | 'started' | 'done' | 'not-needed';

export interface StageState {
  progress: StageProgress;
  done: number;
  total: number;
  /** One short sentence for the person watching, e.g. "3 of 5 lines voiced". */
  note: string;
}

export type SceneStatus = Record<StageKey, StageState>;

export interface SceneSummary extends Scene {
  shots: SceneShot[];
  lineCount: number;
  dialogueCount: number;
  /** Distinct speakers, in order of first line. */
  speakerIds: string[];
  status: SceneStatus;
}

export interface SceneDetail extends SceneSummary {
  lines: ScriptLine[];
}

export interface BoardEpisode {
  id: string;
  title: string;
  /** 0-based order in the story. */
  position: number;
  scenes: SceneSummary[];
}

export interface EpisodeBoard {
  seriesId: string;
  episodes: BoardEpisode[];
  /** Scenes not in any episode yet. */
  unplaced: SceneSummary[];
  /** Shots of the series that are in no scene. */
  looseShots: SceneShot[];
  /** Changes whenever any scene, line or scene shot of the series changes; poll it to stay current. */
  version: number;
}

/** Where a shot sits in the story, for headers, the Gallery and logs. */
export interface ShotPlace {
  shotId: string;
  shotTitle: string;
  sceneId: string | null;
  sceneTitle: string | null;
  /** 1-based scene number within its episode. */
  sceneNumber: number | null;
  episodeId: string | null;
  episodeTitle: string | null;
  /** 1-based. */
  episodeNumber: number | null;
  /** 1-based shot number within its scene. */
  shotNumber: number | null;
}

export const STAGES: Array<{ key: StageKey; label: string; hint: string }> = [
  { key: 'script', label: 'Script', hint: 'What happens and what is said' },
  { key: 'voice', label: 'Voice', hint: 'Every line spoken; their lengths set the timing' },
  { key: 'blocking', label: 'Blocking', hint: 'Poses, cameras and cuts on the stage' },
  { key: 'sound', label: 'Sound', hint: 'Effects and music placed against the picture' },
  { key: 'video', label: 'Video', hint: 'Each shot rendered' },
  { key: 'cut', label: 'Cut', hint: 'The renders placed in the edit' },
];

/** The first stage that is not finished, or null when the scene is done. */
export function nextStage(status: SceneStatus): StageKey | null {
  for (const s of STAGES) {
    const p = status[s.key].progress;
    if (p !== 'done' && p !== 'not-needed') return s.key;
  }
  return null;
}

/** "Episode 1, scene 2, shot 1", or as much of it as is known. */
export function describePlace(place: ShotPlace | null): string {
  if (!place) return '';
  const parts: string[] = [];
  if (place.episodeNumber) parts.push(`Episode ${place.episodeNumber}`);
  if (place.sceneNumber) parts.push(`scene ${place.sceneNumber}`);
  if (place.shotNumber) parts.push(`shot ${place.shotNumber}`);
  const text = parts.join(', ');
  return text ? text[0].toUpperCase() + text.slice(1) : place.shotTitle;
}
