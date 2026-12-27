import type { LaunchProgress } from './types';

export const MAP_LOCKED_MESSAGE = 'Карта станет доступна после выхода из Minecraft';

export function isMapLocked({ stage, repair }: Pick<LaunchProgress, 'stage' | 'repair'>, gameRunning = false) {
  // A standalone repair or a launcher update never starts Minecraft.
  return gameRunning || (!repair && stage !== 'idle' && stage !== 'error' && stage !== 'checking-update');
}
