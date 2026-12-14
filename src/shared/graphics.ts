import type { DiagPerformanceSnapshot, GraphicsPreset, GraphicsPresetSetting } from './types';

export const GRAPHICS = {
  economy: { label: 'Экономный', distance: 6, simulation: 5, entities: 0.5 },
  low: { label: 'Слабый ПК', distance: 8, simulation: 5, entities: 0.75 },
  balanced: { label: 'Баланс', distance: 10, simulation: 8, entities: 1 },
  quality: { label: 'Качество', distance: 12, simulation: 8, entities: 1 },
  shaders: { label: 'Шейдеры', distance: 10, simulation: 8, entities: 1 },
} as const;

export const GRAPHICS_PRESETS = Object.keys(GRAPHICS) as GraphicsPreset[];

// Older launcher settings and undo snapshots do not contain this preference.
export function graphicsAutoEnabled(value?: boolean): boolean {
  return value !== false;
}

export function isGraphicsPreset(value: unknown): value is GraphicsPreset {
  return typeof value === 'string' && Object.hasOwn(GRAPHICS, value);
}

export function computeTargetMaxFps(hz?: number) {
  if (!hz || !Number.isFinite(hz) || hz < 30 || hz > 480) return 120;
  return Math.min(240, Math.max(60, Math.ceil(Math.round(hz) / 10) * 10));
}

export function presetFps(preset: GraphicsPreset, threads: number, hz?: number) {
  if (preset === 'economy') return threads > 0 && threads <= 4 ? 40 : 60;
  if (preset === 'low') return 60;
  const limit = computeTargetMaxFps(hz);
  return preset === 'shaders' ? Math.min(120, limit) : limit;
}

export function frameLimit(perf: DiagPerformanceSnapshot, displayHz?: number) {
  const cap = perf.maxFpsLimit && perf.maxFpsLimit > 0 && perf.maxFpsLimit < 260 ? perf.maxFpsLimit : Infinity;
  return perf.vsync && displayHz && displayHz > 0 ? Math.min(cap, displayHz) : cap;
}

export function limitedByFps(perf: DiagPerformanceSnapshot, displayHz?: number) {
  return perf.avgFps > 0 && perf.avgFps >= frameLimit(perf, displayHz) * 0.95;
}

export interface GraphicsDecision {
  preset: GraphicsPreset;
  reason: string;
  measured: boolean;
  shouldApply: boolean;
  capturedAtMs?: number;
}

export interface GraphicsStatus {
  decision: GraphicsDecision;
  /** Localized names of settings that differ from the saved preset. */
  differences: string[];
  shaders: string[];
  selectedShader: string | null;
  activeShader: string | null;
  canRestore: boolean;
  cpuThreads: number;
  displayHz?: number;
  lastAdjustment?: string;
  warning?: string;
}

export function recommendGraphics(params: {
  current?: GraphicsPresetSetting;
  fallback: GraphicsPreset;
  perf?: DiagPerformanceSnapshot | null;
  totalRamMb: number;
  cpuThreads: number;
  displayHz?: number;
  sinceMs?: number;
  lastAutomaticMs?: number;
  now?: number;
}): GraphicsDecision {
  const { perf, fallback, displayHz } = params;
  const current = isGraphicsPreset(params.current) ? params.current : fallback;
  const now = params.now ?? Date.now();
  const at = perf?.capturedAtMs;
  const wait = (reason: string): GraphicsDecision => ({ preset: current, measured: false, shouldApply: false, reason });
  if (!perf || !at || !Number.isFinite(at) || at > now || at < now - 7 * 86400_000 ||
      at <= (params.sinceMs ?? 0) || (perf.sessionStartedAtMs && perf.sessionStartedAtMs < (params.sinceMs ?? 0)) ||
      !Number.isFinite(perf.totalFrames) || (perf.totalFrames ?? 0) < 600 || !Array.isArray(perf.timeline)) {
    return wait('Нужны две полные минуты игры с текущими настройками.');
  }
  const minutes = perf.timeline.filter(p => p && !p.partial && Number.isFinite(p.avgFps) && p.avgFps > 0 &&
    Number.isFinite(p.onePercentLowFps) && p.onePercentLowFps > 0 && Number.isFinite(p.tsMs) &&
    p.tsMs <= at && p.tsMs > Math.max(at - 30 * 60_000, params.sinceMs ?? 0)).slice(-5);
  if (minutes.length < 2 || minutes.at(-1)!.tsMs - minutes[0].tsMs < 50_000) {
    return wait('Пока мало полных минут игры. Сохраним текущий режим.');
  }
  const usable = minutes.filter(p => !(p.serverMspt && p.serverMspt > 50) &&
    !(typeof p.serverTps === 'number' && p.serverTps < 18) && !(p.pingMs && p.pingMs >= 250));
  if (usable.length < 2) return wait('Есть задержки сети или сервера. Сохраним графику.');
  if (usable.at(-1)!.tsMs - usable[0].tsMs < 50_000) return wait('Пока мало независимых замеров.');
  const cap = frameLimit(perf, displayHz);
  const target = Math.min(60, cap);
  const avg = Math.round(usable.reduce((sum, p) => sum + p.avgFps, 0) / usable.length);
  const result = (preset: GraphicsPreset, message: string): GraphicsDecision => ({
    // A custom profile uses the hardware fallback for comparison. A steady result must leave it intact.
    shouldApply: preset !== current,
    preset, reason: `${avg} FPS за ${usable.length} мин. ${message}`, measured: true, capturedAtMs: at,
  });
  const slow = usable.filter(p => p.avgFps < target * 0.78 ||
    (p.onePercentLowFps < target * 0.42 && p.stutter100ms >= 3)).length;
  const down: Record<GraphicsPreset, GraphicsPreset> = {
    economy: 'economy', low: 'economy', balanced: 'low', quality: 'balanced', shaders: 'balanced',
  };
  if (slow >= 2 && slow > usable.length / 2) {
    return result(down[current], current === 'economy' ? 'Уже выбран самый лёгкий режим.' :
      current === 'shaders' ? 'Частые просадки. Отключим шейдеры.' : 'Частые просадки. Снизим нагрузку.');
  }
  // Deliberately keep a wide margin between the downshift and upshift thresholds.
  // Never enable a shader or increase quality on a constrained host.
  const canRaise = !params.lastAutomaticMs || now - params.lastAutomaticMs >= 86400_000;
  if (canRaise && (current === 'economy' || current === 'low') &&
      (fallback === 'balanced' || (fallback === 'low' && current === 'economy')) &&
      cap >= 60 && usable.length >= 5 && usable.every(p =>
        p.avgFps >= 58 && p.onePercentLowFps >= 47 && p.stutter100ms === 0)) {
    return result(current === 'economy' ? 'low' : 'balanced', 'Пять стабильных минут. Можно увеличить дальность.');
  }
  if (canRaise && current === 'balanced' && params.totalRamMb >= 15000 && params.cpuThreads > 4 &&
      fallback === 'balanced' && usable.length >= 3 && usable.every(p => p.avgFps >= 90 &&
        p.onePercentLowFps >= 55 && p.stutter100ms <= 1)) {
    return result('quality', 'Есть запас для дальности 12 чанков.');
  }
  return result(current, avg >= cap * 0.95 ? 'Достигнут лимит кадров.' : 'Оставим текущий режим.');
}
