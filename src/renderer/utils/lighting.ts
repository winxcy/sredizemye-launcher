import type { LauncherSettings } from '../../shared/types';

export type Lighting = 'day' | 'night';
export type LightingMode = Lighting | 'auto';

export function lightingMode(
  settings?: Pick<LauncherSettings, 'timeOfDayBackground' | 'fixedBackground'>,
): LightingMode {
  if (settings?.timeOfDayBackground !== false) return 'auto';
  return settings.fixedBackground === 'night' ? 'night' : 'day';
}

export function resolveLighting(mode: LightingMode, hour: number): Lighting {
  if (mode !== 'auto') return mode;
  return hour >= 5 && hour < 20 ? 'day' : 'night';
}
