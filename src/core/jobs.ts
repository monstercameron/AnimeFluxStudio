// The render queue: every piece of work the studio hands to a service that takes a while, from
// any window or any agent connection, in one list. Shared by the server, MCP and the browser.

/** Who does the work. */
export type JobService =
  | 'elevenlabs'
  | 'openai'
  | 'fal'
  | 'comfyui'
  | 'local-gpu'
  | 'windows-voice'
  | 'local-speech'
  | 'ffmpeg';

/** What is being made. */
export type JobKind = 'voice' | 'sound' | 'music' | 'voice-design' | 'image' | 'video' | 'guide' | 'export';

/**
 * queued: handed over, waiting its turn (at the service or here).
 * running: being made now.
 * done / failed / cancelled: finished.
 * interrupted: the process doing it stopped before it finished (a restart, a crash).
 */
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

export const ACTIVE_STATUSES: JobStatus[] = ['queued', 'running'];

export interface Job {
  id: string;
  seriesId: string | null;
  service: JobService;
  kind: JobKind;
  /** What it is, in the viewer's words: "Kuro: You came alone.", "Shot 1, Seedance 720p". */
  label: string;
  status: JobStatus;
  /** 0 to 1 when the service says how far along it is; null when it does not. */
  progress: number | null;
  /** The latest word from the service: "Third in line at fal", "Encoding 120 of 240 frames". */
  detail: string;
  shotId: string | null;
  sceneId: string | null;
  /** What it made or is making: an audio track, a render, a concept id. */
  refId: string | null;
  /** The finished file, when there is one. */
  outputPath: string | null;
  /** Why it failed, in plain words. */
  error: string | null;
  /** Who asked: the studio window or an agent. */
  source: 'studio' | 'mcp';
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
}

export interface QueueState {
  jobs: Job[];
  /** Changes whenever any job changes; poll it to stay current. */
  version: number;
  counts: { queued: number; running: number; failedToday: number };
}

export const SERVICE_NAMES: Record<JobService, string> = {
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  fal: 'fal.ai',
  comfyui: 'ComfyUI',
  'local-gpu': 'This computer’s graphics card',
  'windows-voice': 'Voices built into this computer',
  'local-speech': 'Local speech server',
  ffmpeg: 'This computer (ffmpeg)',
};

export const KIND_NAMES: Record<JobKind, string> = {
  voice: 'Line of dialogue',
  sound: 'Sound effect',
  music: 'Music',
  'voice-design': 'Voice design',
  image: 'Picture',
  video: 'Video',
  guide: 'Guide video',
  export: 'Export',
};

export const isActive = (job: Pick<Job, 'status'>) => job.status === 'queued' || job.status === 'running';
