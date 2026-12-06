import { defaultEnvironment } from './environments';
import { createSamuraiDuelShot } from './samuraiDuel';
import type { ShotState } from './types';

/** The shot a new series starts with: the studio's usual settings on an empty stage, nobody in it yet. */
export function createBlankShot(title: string): ShotState {
  const { environment } = defaultEnvironment();
  return {
    ...createSamuraiDuelShot(),
    title,
    duration: 10,
    useAutoCameraCuts: false,
    cameraCuts: [],
    fxMacros: [],
    actors: [],
    environmentName: 'Empty stage',
    stylePrompt: '',
    environment,
    stageProps: [],
  };
}
