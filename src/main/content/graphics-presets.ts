import fs from 'fs';
import os from 'os';
import path from 'path';
import type { GraphicsPreset, WeakPcAdvice } from '../../shared/types';
import { randomUUID } from 'node:crypto';
import { GRAPHICS, computeTargetMaxFps, presetFps } from '../../shared/graphics';
export { computeTargetMaxFps } from '../../shared/graphics';
import { renameSyncWithRetry } from '../sync/mirror-net';
import { assertNoSymlinkSegments } from './game-content-config';

export const BASELINE_OPT_MARKER = '.srz-perf-opt-v1';
export const XAERO_OPT_MARKER = '.srz-xaero-opt-v2';
export const ULTRA_WEAK_OPT_MARKER = '.srz-ultra-weak-v1';
export const DISPLAY_FPS_CAP_MARKER = '.srz-display-fps-v1';

export interface PresetHardwareHints {
  totalRamMb?: number;
  cpuThreads?: number;
  displayRefreshHz?: number;
  createOptimized?: boolean;
}

export function isUltraWeakHardware(hw: { totalRamMb: number; cpuThreads: number }): {
  isUltraWeak: boolean;
  isTightRam: boolean;
  isLowThreadCpu: boolean;
} {
  const isTightRam = hw.totalRamMb > 0 && hw.totalRamMb <= 9500;
  const isLowThreadCpu = hw.cpuThreads > 0 && hw.cpuThreads <= 4;
  return {
    isUltraWeak: isTightRam || isLowThreadCpu,
    isTightRam,
    isLowThreadCpu,
  };
}

const VIRTUAL_GPU_RE =
  /virtual display|parsec|spacedesk|citrix|remote display|indirect display|meta virtual|oray|luminon/i;
const DISCRETE_GPU_RE =
  /nvidia|geforce|\brtx\b|\bgtx\b|\bquadro\b|radeon\s+rx\b|radeon\s+pro\b|radeon\s+r[79]\b|intel.*arc\s+[ab]\d|apple\s+m\d/i;
const WEAK_DISCRETE_GPU_RE =
  /geforce\s+(?:gt\s*(?:2\d\d|4\d\d|5\d\d|6\d\d|7\d\d|1030)|mx\s*[1-3]\d\d|8\d\dm|9\d\dm)\b|radeon\s+r[45]\b|radeon\s+5[23]0\b/i;
const INTEGRATED_GPU_RE =
  /intel.*(?:uhd|hd graphics|iris|graphics)|amd radeon(?:\(tm\))? graphics|vega\s*(?:[3-9]|1[01])\b|radeon\s+vega|microsoft basic|llvmpipe|virgl/i;

/**
 * Pure hardware classifier for weak PCs / integrated GPUs.
 * - Recognizes dedicated GPUs before considering integrated graphics. Low RAM or CPU budgets still apply.
 * - Flags <=8 GiB RAM hosts, integrated-only GPUs (AMD Radeon Vega / Intel UHD/HD/Iris),
 *   and ultra-entry office GPUs (GT 710/730/1030, MX110-330).
 */
export function evaluateWeakPcHardware(params: {
  platform: NodeJS.Platform;
  totalRamMb: number;
  cpuCores: number;
  gpus: Array<{ name: string; vramMb?: number }>;
}): WeakPcAdvice | null {
  const realGpus = (params.gpus || []).filter(
    (g) => g && typeof g.name === 'string' && g.name.trim() && !VIRTUAL_GPU_RE.test(g.name),
  );

  if (params.totalRamMb > 0 && params.totalRamMb <= 9500) {
    return {
      recommendedPreset: 'economy',
      reason: params.totalRamMb <= 8192 ? 'На ПК до 8 ГБ ОЗУ' : 'Небольшой запас ОЗУ',
      gpuName: realGpus[0]?.name,
      totalRamMb: params.totalRamMb,
    };
  }

  if (params.cpuCores > 0 && params.cpuCores <= 4) {
    return { recommendedPreset: 'economy', reason: 'До четырёх потоков CPU', totalRamMb: params.totalRamMb };
  }
  const normalized = (name: string) => name.replace(/\((?:tm|r)\)|[®™]/gi, '').replace(/\s+/g, ' ');
  const hasStrongDiscrete = realGpus.some(
    (g) => DISCRETE_GPU_RE.test(normalized(g.name)) && !WEAK_DISCRETE_GPU_RE.test(normalized(g.name)),
  );
  if (hasStrongDiscrete) {
    return null;
  }

  const weakGpu = realGpus.find(
    (g) =>
      INTEGRATED_GPU_RE.test(g.name) ||
      WEAK_DISCRETE_GPU_RE.test(normalized(g.name)) ||
      (typeof g.vramMb === 'number' && g.vramMb > 0 && g.vramMb <= 1024),
  );
  if (weakGpu) {
    return {
      recommendedPreset: 'low',
      reason: WEAK_DISCRETE_GPU_RE.test(weakGpu.name) ? 'Слабая видеокарта' : 'Встроенная видеокарта',
      gpuName: weakGpu.name,
      totalRamMb: params.totalRamMb,
    };
  }

  return null;
}

export function writeAtomicUtf8(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.srz-tmp-${randomUUID()}`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    renameSyncWithRetry(tmp, targetPath);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

/**
 * Surgically patch key:value entries in Minecraft's options.txt without touching
 * keybinds, audio volumes, language, FOV, resource packs, or other user preferences.
 */
export function patchOptionsTxt(
  gameDir: string,
  entries: Record<string, string>,
  createIfMissing = true,
): boolean {
  const file = configPath(gameDir, 'options.txt');
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (original === null && !createIfMissing) return false;
  writeAtomicUtf8(file, editConfig('options.txt', original, entries).text);
  return true;
}

export interface TomlKeyPatch {
  /** Omit or '' for root keys before the first [section]; otherwise exact header without brackets, e.g. 'dustClouds'. */
  section?: string;
  key: string;
  value: string;
}

/**
 * Section-aware surgical TOML key patcher that preserves comments, formatting, and all unrelated keys.
 */
export function patchTomlKeys(
  gameDir: string,
  relSegments: string[],
  patches: TomlKeyPatch[],
): boolean {
  const filePath = assertNoSymlinkSegments(gameDir, relSegments);
  if (!fs.existsSync(filePath)) return false;

  const original = fs.readFileSync(filePath, 'utf8');
  const patch = Object.fromEntries(patches.map(p => [p.section ? p.section + '.' + p.key : p.key, p.value]));
  const { text } = editConfig(relSegments.join('/'), original, patch);
  if (original === text) return false;
  writeAtomicUtf8(filePath, text);
  return true;
}

function deepMergeObjects(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === 'object' &&
      !Array.isArray(out[k])
    ) {
      out[k] = deepMergeObjects(
        out[k] as Record<string, unknown>,
        v as Record<string, unknown>,
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function patchJsonFile(
  gameDir: string,
  relSegments: string[],
  patch: Record<string, unknown>,
  createIfMissing = false,
): boolean {
  const filePath = assertNoSymlinkSegments(gameDir, relSegments);
  const exists = fs.existsSync(filePath);
  if (!exists && !createIfMissing) return false;

  let base: Record<string, unknown> = {};
  if (exists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      base = parsed as Record<string, unknown>;
    } catch {
      throw new Error('Повреждён JSON в ' + relSegments.join('/') + '. Файл оставлен без изменений.');
    }
  }

  const merged = deepMergeObjects(base, patch);
  writeAtomicUtf8(filePath, JSON.stringify(merged, null, 2) + '\n');
  return true;
}

export type Values = Record<string, string | number | boolean | null>;
export type GraphicsPlan = Record<string, Values>;
export const IRIS = 'config/iris.properties';
export const SODIUM = 'config/sodium-options.json';
const MAP = 'config/xaero/world-map/profiles/default.cfg';
const MAP_CLIENT = 'config/xaero/world-map/client.cfg';
const RAIN = 'config/particlerain/config.json';
const SOUND = 'config/sound_physics_remastered/soundphysics.properties';
const LIGHT = 'config/lambdynlights.toml';
const CREATE = 'config/create-client.toml';
const FLYWHEEL = 'config/flywheel-client.toml';

// Defaults of the four configs delivered by pack/seed-once before mods have run.
export const SEED_FILES = [RAIN, LIGHT, SOUND, CREATE];

export function graphicsPlan(preset: GraphicsPreset, hw: PresetHardwareHints = {}): GraphicsPlan {
  const threads = hw.cpuThreads ?? os.cpus().length;
  const economy = preset === 'economy';
  const lean = economy || preset === 'low';
  const rich = preset === 'quality' || preset === 'shaders';
  const spec = GRAPHICS[preset];
  const base = Boolean(hw.createOptimized);
  const plan: GraphicsPlan = {
    'options.txt': {
      enableVsync: 'false', maxFps: String(presetFps(preset, threads, hw.displayRefreshHz)),
      renderDistance: String(spec.distance), simulationDistance: String(spec.simulation),
      entityDistanceScaling: spec.entities === 1 ? '1.0' : String(spec.entities),
      graphicsMode: economy ? '0' : '1', renderClouds: economy ? '"false"' : rich ? '"true"' : '"fast"',
      particles: economy ? '2' : lean ? '1' : '0', entityShadows: String(!economy),
      ao: 'true', mipmapLevels: '4', biomeBlendRadius: economy ? '0' : lean ? '1' : '2',
    },
    [SODIUM]: {
      'quality.weather_quality': economy ? 'FAST' : 'DEFAULT',
      'quality.leaves_quality': economy ? 'FAST' : 'DEFAULT',
      'quality.enable_vignette': !economy,
      'advanced.cpu_render_ahead_limit': lean ? 2 : 3,
      'performance.chunk_builder_threads': lean && threads <= 4 ? 1 : 0,
      'performance.animate_only_visible_textures': true, 'performance.use_entity_culling': true,
      'performance.use_fog_occlusion': true, 'performance.use_block_face_culling': true,
    },
    [RAIN]: {
      'perf.particleAmount': lean ? 350 : rich ? 1000 : 800,
      'perf.particleStormDensity': lean ? 1 : 1.25, 'perf.particleDistance': lean ? 12 : rich ? 16 : 14,
      'perf.surfaceRange': lean ? 48 : rich ? 80 : 72,
    },
    [LIGHT]: {
      mode: rich ? '"fancy"' : '"fast"', chunk_rebuild_scheduler: '"culling"',
      'adaptive_ticking.slow': lean ? '4' : '5', 'adaptive_ticking.slower': lean ? '6' : '8',
    },
    [SOUND]: {
      environment_evaluation_ray_count: lean ? '12' : '16', environment_evaluation_ray_bounces: '2',
      max_occlusion_rays: lean ? '6' : '8', strict_occlusion: String(lean),
      max_sound_processing_distance: economy ? '64.0' : lean ? '80.0' : '128.0',
    },
    [MAP_CLIENT]: { max_loaded_regions: lean ? '100' : rich ? '200' : '150' },
    // Limit background map writes independently of what the player can see.
    [MAP]: { map_writing_distance: economy ? '3' : lean ? '4' : String(spec.distance) },
    [FLYWHEEL]: { 'flw_backends.lightSmoothness': base || lean ? '"TRI_LINEAR"' : '"SMOOTH"' },
    'config/sable-client.toml': { sub_level_dynamic_shading: String(!lean), sub_level_water_occlusion: String(!lean) },
    [CREATE]: {
      'client.fanParticleDensity': base ? '0.125' : lean ? '0.25' : '0.5',
      'client.filterItemRenderDistance': base ? '4.0' : lean ? '6.0' : '10.0',
    },
  };
  return plan;
}

export function createPlan(preset: GraphicsPreset, hw: PresetHardwareHints): GraphicsPlan {
  const plan = graphicsPlan(preset, hw);
  return { [CREATE]: plan[CREATE], [FLYWHEEL]: plan[FLYWHEEL] };
}

export function configPath(root: string, rel: string) {
  return assertNoSymlinkSegments(root, rel.split('/'));
}

// Only touch existing TOML keys. Mod versions can add/remove settings and sections.
// A null field in a restore patch means the key was absent before the preset.
export function editConfig(rel: string, original: string | null, patch: Values) {
  const before: Values = {};
  if (rel.endsWith('.json')) {
    let data;
    try {
      data = JSON.parse(original ?? '{}');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error();
    } catch {
      throw new Error(`Повреждён JSON в ${rel}. Исходный файл сохранён.`);
    }
    for (const [key, value] of Object.entries(patch)) {
      const [section, leaf] = key.split('.');
      if (!Object.hasOwn(data, section)) data[section] = {};
      const nested = data[section];
      if (!nested || typeof nested !== 'object' || Array.isArray(nested) || !leaf) {
        throw new Error(`Некорректная секция ${section} в ${rel}`);
      }
      if (nested[leaf] !== undefined && !['boolean', 'number', 'string'].includes(typeof nested[leaf])) {
        throw new Error('Некорректное значение ' + key + ' в ' + rel);
      }
      before[key] = nested[leaf] ?? null;
      if (value === null) {
        delete nested[leaf];
        if (Object.keys(nested).length === 0) delete data[section];
      }
      else nested[leaf] = value;
    }
    return { before, text: JSON.stringify(data, null, 2) + '\n' };
  }
  const toml = rel.endsWith('.toml');
  const options = rel === 'options.txt';
  const lines: string[] = [];
  let section = '';
  for (const line of original?.split(/\r?\n/) ?? []) {
    const header = toml && line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) section = header[1].trim() + '.';
    const m = line.match(options ? /^(\s*)([\w.-]+)(:)(.*)$/ : /^(\s*)([\w.-]+)(\s*=\s*)(.*)$/);
    const key = section + (m?.[2] ?? '');
    if (!m || !Object.hasOwn(patch, key)) {
      lines.push(line);
      continue;
    }
    if (Object.hasOwn(before, key)) continue;
    const comment = toml ? m[4].match(/\s+#.*$/)?.[0] ?? '' : '';
    before[key] = m[4].slice(0, m[4].length - comment.length);
    if (patch[key] !== null) lines.push(m[1] + m[2] + m[3] + patch[key] + comment);
  }
  while (lines.at(-1) === '') lines.pop();
  for (const [key, value] of Object.entries(patch)) {
    if (Object.hasOwn(before, key) || toml) continue;
    before[key] = null;
    if (value !== null) lines.push(key + (options ? ':' : rel.endsWith('.cfg') ? ' = ' : '=') + value);
  }
  return { before, text: lines.join(original?.includes('\r\n') ? '\r\n' : '\n') + (original?.includes('\r\n') ? '\r\n' : '\n') };
}

export function applyGraphicsPresetConfigs(gameDir: string, preset: GraphicsPreset, hw: PresetHardwareHints = {}) {
  const plan = graphicsPlan(preset, hw);
  const appliedAreas = [];
  for (const [rel, patch] of Object.entries(plan)) {
    const file = configPath(gameDir, rel);
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (original === null && rel !== 'options.txt' && rel !== SODIUM) continue;
    writeAtomicUtf8(file, editConfig(rel, original, patch).text);
    appliedAreas.push(rel);
  }
  if (preset === 'economy') writeAtomicUtf8(configPath(gameDir, ULTRA_WEAK_OPT_MARKER), 'preset=economy\n');
  if (hw.displayRefreshHz) writeAtomicUtf8(configPath(gameDir, DISPLAY_FPS_CAP_MARKER), 'preset=' + preset + '\n');
  return { appliedAreas, maxFps: Number(plan['options.txt'].maxFps) };
}

// Old installations only. Never force visual map preferences or touch retired mods.
export function applyBaselineWeakPcTuningOnce(gameDir: string) {
  const marker = configPath(gameDir, BASELINE_OPT_MARKER);
  const mapMarker = configPath(gameDir, XAERO_OPT_MARKER);
  const plan = graphicsPlan('balanced');
  let changed = false;
  for (const [stamp, group] of [[marker, [SOUND, RAIN, LIGHT]], [mapMarker, [MAP_CLIENT, MAP]]] as const) {
    if (fs.existsSync(stamp)) continue;
    const existing = group.filter(rel => fs.existsSync(configPath(gameDir, rel)));
    if (!existing.length) continue;
    for (const rel of existing) {
      const file = configPath(gameDir, rel);
      writeAtomicUtf8(file, editConfig(rel, fs.readFileSync(file, 'utf8'), plan[rel]).text);
    }
    writeAtomicUtf8(stamp, 'migrated\n');
    changed = true;
  }
  return changed;
}

/**
 * One-time automatic migration for existing <=8 GiB RAM or <=4-thread CPU hosts that are already
 * on the `low` preset (e.g. upgraded from v1.3.2-v1.3.5): updates RD 8->6, Sodium chunk threads=1,
 * and ensures Xaero match ultra-weak hardware without requiring a manual button click.
 */
export function applyUltraWeakMigrationOnce(
  gameDir: string,
  hw?: PresetHardwareHints,
): boolean {
  const totalRamMb = hw?.totalRamMb ?? Math.floor(os.totalmem() / (1024 * 1024));
  const cpuThreads = hw?.cpuThreads ?? Math.max(1, (os.cpus() || []).length);
  if (!isUltraWeakHardware({ totalRamMb, cpuThreads }).isUltraWeak) {
    return false;
  }
  const markerPath = assertNoSymlinkSegments(gameDir, [ULTRA_WEAK_OPT_MARKER]);
  if (fs.existsSync(markerPath)) {
    return false;
  }
  applyGraphicsPresetConfigs(gameDir, 'economy', {
    totalRamMb,
    cpuThreads,
    displayRefreshHz: hw?.displayRefreshHz,
  });
  return true;
}

/**
 * One-time automatic FPS cap alignment for existing `low` preset users upgrading from v1.3.7 and
 * earlier (which hardcoded `maxFps:120`). If the display is <120 Hz (e.g. 60/75/90 Hz laptop)
 * and `options.txt` still has the old default `maxFps:120` (or unlimited >=260 / unset), updates
 * only `maxFps` to match the display refresh rate — cutting wasted iGPU load & heat without
 * touching any other user settings or overriding custom user FPS caps.
 */
export function applyDisplayFpsCapOnce(
  gameDir: string,
  displayRefreshHz?: number,
): { applied: boolean; targetMaxFps?: number; previousMaxFps?: number } {
  if (
    typeof displayRefreshHz !== 'number' ||
    !Number.isFinite(displayRefreshHz) ||
    displayRefreshHz < 30 ||
    displayRefreshHz > 480
  ) {
    return { applied: false };
  }

  const markerPath = assertNoSymlinkSegments(gameDir, [DISPLAY_FPS_CAP_MARKER]);
  if (fs.existsSync(markerPath)) {
    return { applied: false };
  }

  const targetMaxFps = computeTargetMaxFps(displayRefreshHz);
  const optionsPath = assertNoSymlinkSegments(gameDir, ['options.txt']);
  let previousMaxFps: number | undefined;
  let shouldPatch = false;

  if (targetMaxFps < 120) {
    if (!fs.existsSync(optionsPath)) {
      shouldPatch = true;
    } else {
      try {
        const raw = fs.readFileSync(optionsPath, 'utf8');
        const m = raw.match(/^maxFps:(\d+)\s*$/m);
        if (!m) {
          shouldPatch = true;
        } else {
          const parsed = Number(m[1]);
          previousMaxFps = Number.isFinite(parsed) ? parsed : undefined;
          // Only adjust old hardcoded launcher default (120) or Unlimited (>=260); preserve custom user caps
          if (previousMaxFps === 120 || (previousMaxFps !== undefined && previousMaxFps >= 260)) {
            shouldPatch = true;
          }
        }
      } catch {
        // leave options.txt untouched on read error
      }
    }
  }

  if (shouldPatch) {
    patchOptionsTxt(gameDir, { maxFps: String(targetMaxFps) }, true);
  }

  writeAtomicUtf8(
    markerPath,
    `displayRefreshHz=${Math.round(displayRefreshHz)}\ntargetMaxFps=${targetMaxFps}\napplied=${shouldPatch}\nappliedAt=${new Date().toISOString()}\n`,
  );

  return shouldPatch ? { applied: true, targetMaxFps, previousMaxFps } : { applied: false };
}

/**
 * Heals `advanced.cpu_render_ahead_limit = 1` back to `2` in Sodium config (v1.3.6 set 1 on <=4-thread
 * CPUs, which caused ~12% GL32C.nglClientWaitSync stall on Intel UHD iGPUs).
 */
export function healSodiumRenderAheadLimit(gameDir: string): boolean {
  const filePath = assertNoSymlinkSegments(gameDir, ['config', 'sodium-options.json']);
  if (!fs.existsSync(filePath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.advanced?.cpu_render_ahead_limit === 1) {
      return patchJsonFile(gameDir, ['config', 'sodium-options.json'], {
        advanced: { cpu_render_ahead_limit: 2 },
      });
    }
  } catch {
    // ignore malformed json
  }
  return false;
}
