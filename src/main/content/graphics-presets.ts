import fs from 'fs';
import os from 'os';
import path from 'path';
import type { GraphicsPreset, WeakPcAdvice } from '../../shared/types';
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
}

/**
 * Computes an optimal Minecraft `maxFps` slider step (multiples of 10, clamped 60..240)
 * from the detected display refresh rate in Hz. Avoids wasting laptop GPU/TDP headroom
 * rendering 90–120 FPS on 60 Hz screens while allowing 120/150/170/240 FPS on high-Hz displays.
 * Falls back to 120 when refresh rate is unknown/invalid.
 */
export function computeTargetMaxFps(displayRefreshHz?: number): number {
  if (
    typeof displayRefreshHz !== 'number' ||
    !Number.isFinite(displayRefreshHz) ||
    displayRefreshHz < 30 ||
    displayRefreshHz > 480
  ) {
    return 120;
  }
  const hz = Math.round(displayRefreshHz);
  const stepped = Math.ceil(hz / 10) * 10;
  return Math.min(240, Math.max(60, stepped));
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
 * - Never flags Apple Silicon (M1/M2/M3/M4) or gaming systems with discrete GPUs (RTX/GTX/RX/Arc).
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

  if (params.totalRamMb > 0 && params.totalRamMb <= 9216) {
    return {
      recommendedPreset: 'low',
      reason: 'На ПК ≤ 8 ГБ ОЗУ',
      gpuName: realGpus[0]?.name,
      totalRamMb: params.totalRamMb,
    };
  }

  const hasStrongDiscrete = realGpus.some(
    (g) => DISCRETE_GPU_RE.test(g.name) && !WEAK_DISCRETE_GPU_RE.test(g.name),
  );
  if (hasStrongDiscrete) {
    return null;
  }

  const weakGpu = realGpus.find(
    (g) =>
      INTEGRATED_GPU_RE.test(g.name) ||
      WEAK_DISCRETE_GPU_RE.test(g.name) ||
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

  if (realGpus.length === 0 && params.cpuCores > 0 && params.cpuCores <= 4) {
    return {
      recommendedPreset: 'low',
      reason: 'Слабый процессор (≤ 4 потоков)',
      totalRamMb: params.totalRamMb,
    };
  }

  return null;
}

function writeAtomicUtf8(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.srz-tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  renameSyncWithRetry(tmp, targetPath);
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
  const filePath = assertNoSymlinkSegments(gameDir, ['options.txt']);
  const exists = fs.existsSync(filePath);
  if (!exists && !createIfMissing) return false;

  const lines = exists ? fs.readFileSync(filePath, 'utf8').split(/\r?\n/) : [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      if (Object.prototype.hasOwnProperty.call(entries, key)) {
        if (!seen.has(key)) {
          out.push(`${key}:${entries[key]}`);
          seen.add(key);
        }
        continue;
      }
    }
    out.push(line);
  }

  // Trim trailing blank lines before appending missing keys
  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }
  for (const [key, value] of Object.entries(entries)) {
    if (!seen.has(key)) {
      out.push(`${key}:${value}`);
    }
  }
  out.push('');
  writeAtomicUtf8(filePath, out.join('\n'));
  return true;
}

/**
 * Surgically patch `key=value` or `key = value` lines in .properties / .cfg files.
 */
export function patchKeyEqualsFile(
  gameDir: string,
  relSegments: string[],
  entries: Record<string, string>,
  opts: { spaced?: boolean; createIfMissing?: boolean } = {},
): boolean {
  const filePath = assertNoSymlinkSegments(gameDir, relSegments);
  const exists = fs.existsSync(filePath);
  if (!exists && !opts.createIfMissing) return false;

  const sep = opts.spaced ? ' = ' : '=';
  const lines = exists ? fs.readFileSync(filePath, 'utf8').split(/\r?\n/) : [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const eq = line.indexOf('=');
      if (eq > 0) {
        const key = line.slice(0, eq).trim();
        if (Object.prototype.hasOwnProperty.call(entries, key)) {
          if (!seen.has(key)) {
            out.push(`${key}${sep}${entries[key]}`);
            seen.add(key);
          }
          continue;
        }
      }
    }
    out.push(line);
  }

  while (out.length > 0 && out[out.length - 1] === '') {
    out.pop();
  }
  for (const [key, value] of Object.entries(entries)) {
    if (!seen.has(key)) {
      out.push(`${key}${sep}${value}`);
    }
  }
  out.push('');
  writeAtomicUtf8(filePath, out.join('\n'));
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

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const lookup = new Map<string, string>();
  for (const p of patches) {
    lookup.set(`${p.section ?? ''}::${p.key}`, p.value);
  }

  let currentSection = '';
  let changed = false;
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const secMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      currentSection = secMatch[1].trim();
      return line;
    }
    const kvMatch = line.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/);
    if (kvMatch) {
      const [, indent, key, eqSep] = kvMatch;
      const mapKey = `${currentSection}::${key}`;
      if (lookup.has(mapKey)) {
        const nextVal = lookup.get(mapKey)!;
        const nextLine = `${indent}${key}${eqSep}${nextVal}`;
        if (nextLine !== line) changed = true;
        return nextLine;
      }
    }
    return line;
  });

  if (changed) {
    writeAtomicUtf8(filePath, out.join('\n'));
  }
  return changed;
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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      base = {};
    }
  }

  const merged = deepMergeObjects(base, patch);
  writeAtomicUtf8(filePath, JSON.stringify(merged, null, 2) + '\n');
  return true;
}

/**
 * One-time zero-visual-loss baseline optimization for existing instances:
 * removes Xaero glMapBuffer/biome-blending stalls, trims SoundPhysics ray counts,
 * reduces SubtleEffects/ParticleRain background tick overhead, and sets LambDynLights fast.
 * NEVER touches options.txt (player's renderDistance, graphicsMode, keybinds, shaders remain intact).
 */
export function applyBaselineWeakPcTuningOnce(gameDir: string): boolean {
  let didWork = false;
  const cfgDir = path.join(gameDir, 'config');

  const markerPath = assertNoSymlinkSegments(gameDir, [BASELINE_OPT_MARKER]);
  if (!fs.existsSync(markerPath)) {
    if (fs.existsSync(cfgDir)) {
      patchKeyEqualsFile(
        gameDir,
        ['config', 'sound_physics_remastered', 'soundphysics.properties'],
        {
          environment_evaluation_ray_count: '16',
          environment_evaluation_ray_bounces: '2',
          max_occlusion_rays: '8',
          max_sound_processing_distance: '128.0',
        },
        { spaced: false },
      );
      patchJsonFile(gameDir, ['config', 'particlerain', 'config.json'], {
        perf: {
          particleAmount: 800,
          particleStormDensity: 1.25,
          particleDistance: 14,
          surfaceRange: 72,
        },
      });
      patchTomlKeys(gameDir, ['config', 'subtle_effects', 'general.toml'], [
        { key: 'particleRenderDistance', value: '4' },
        { key: 'leavesLandOnWater', value: 'false' },
        { key: 'leavesLandingOnWaterRipples', value: 'false' },
        { key: 'fallenLeavesLifeTime', value: '20' },
      ]);
      patchTomlKeys(gameDir, ['config', 'subtle_effects', 'entities.toml'], [
        { key: 'entityUpdateFrequency', value: '10' },
        { section: 'dustClouds', key: 'mobRunning', value: 'false' },
        { section: 'splashes', key: 'secondarySplash', value: 'false' },
        { section: 'splashes', key: 'secondarySplashRipples', value: 'false' },
      ]);
      patchTomlKeys(gameDir, ['config', 'subtle_effects', 'environment.toml'], [
        { section: 'fireflies', key: 'onlyAllowInHabitatBiomes', value: 'true' },
        { section: 'fireflies', key: 'defaultDensity', value: '2' },
        { section: 'waterfalls', key: 'waterfallUpdateFrequency', value: '12' },
        { section: 'waterfalls', key: 'mediumWaterfallParticleDensity', value: '0.6' },
        { section: 'waterfalls', key: 'largeWaterfallParticleDensity', value: '0.6' },
      ]);
      patchTomlKeys(gameDir, ['config', 'lambdynlights.toml'], [
        { key: 'mode', value: '"fast"' },
        { key: 'chunk_rebuild_scheduler', value: '"culling"' },
      ]);
      didWork = true;
    }
    writeAtomicUtf8(markerPath, `appliedAt=${new Date().toISOString()}\n`);
  }

  // Patch Xaero World Map / Minimap once their configs have been created by the mod.
  // NEVER change visual rendering flags (terrain_slopes, biome_blending, flowers, etc.) — changing them
  // invalidates Xaero's cached regions and forces heavy glMapBuffer re-uploads + flat map visuals!
  const xaeroMarkerPath = assertNoSymlinkSegments(gameDir, [XAERO_OPT_MARKER]);
  if (!fs.existsSync(xaeroMarkerPath)) {
    const wmProfile = assertNoSymlinkSegments(gameDir, [
      'config',
      'xaero',
      'world-map',
      'profiles',
      'default.cfg',
    ]);
    const mmProfile = assertNoSymlinkSegments(gameDir, [
      'config',
      'xaero',
      'minimap',
      'profiles',
      'default.cfg',
    ]);
    if (fs.existsSync(wmProfile) || fs.existsSync(mmProfile)) {
      patchKeyEqualsFile(
        gameDir,
        ['config', 'xaero', 'world-map', 'client.cfg'],
        { update_notifications: 'false', max_loaded_regions: '150' },
        { spaced: true },
      );
      patchKeyEqualsFile(
        gameDir,
        ['config', 'xaero', 'world-map', 'profiles', 'default.cfg'],
        {
          biome_blending: 'true',
          terrain_slopes: '2',
          update_chunks: 'true',
          cave_mode_allowed: 'true',
          footsteps: 'true',
          adjust_height_for_short_blocks: 'true',
          display_flowers: 'true',
          display_stained_glass: 'true',
          map_writing_distance: '10',
          cave_mode_depth: '20',
        },
        { spaced: true },
      );
      patchKeyEqualsFile(
        gameDir,
        ['config', 'xaero', 'minimap', 'client.cfg'],
        { update_notifications: 'false' },
        { spaced: true },
      );
      patchKeyEqualsFile(
        gameDir,
        ['config', 'xaero', 'minimap', 'profiles', 'default.cfg'],
        {
          minimap_biome_blending: 'true',
          minimap_terrain_slopes: '2',
          minimap_anti_aliasing: 'true',
          radar_smooth_dots: 'true',
          minimap_cave_mode_allowed: 'true',
          minimap_cave_mode_depth: '20',
          minimap_display_flowers: 'true',
          minimap_block_transparency: 'true',
          minimap_display_stained_glass: 'true',
          minimap_adjust_height_for_short_blocks: 'true',
        },
        { spaced: true },
      );
      writeAtomicUtf8(xaeroMarkerPath, `appliedAt=${new Date().toISOString()}\n`);
      didWork = true;
    }
  }

  return didWork;
}

/**
 * Applies full graphics & mod performance preset when the user explicitly selects
 * "Слабый ПК" (low), "Баланс" (balanced), or "Шейдеры" (shaders) in Settings.
 */
export function applyGraphicsPresetConfigs(
  gameDir: string,
  preset: GraphicsPreset,
  hw?: PresetHardwareHints,
): { appliedAreas: string[]; maxFps: number } {
  const appliedAreas: string[] = [];
  const totalRamMb = hw?.totalRamMb ?? Math.floor(os.totalmem() / (1024 * 1024));
  const cpuThreads = hw?.cpuThreads ?? Math.max(1, (os.cpus() || []).length);
  const { isUltraWeak, isLowThreadCpu } = isUltraWeakHardware({ totalRamMb, cpuThreads });
  const targetMaxFps = computeTargetMaxFps(hw?.displayRefreshHz);

  if (preset === 'low') {
    const targetRd = isUltraWeak ? '6' : '8';
    const targetSim = isUltraWeak ? '5' : '6';
    const targetEntityDist = isUltraWeak ? '0.6' : '0.8';
    patchOptionsTxt(
      gameDir,
      {
        enableVsync: 'false',
        maxFps: String(targetMaxFps),
        renderDistance: targetRd,
        simulationDistance: targetSim,
        entityDistanceScaling: targetEntityDist,
        graphicsMode: '1',
        renderClouds: isUltraWeak ? '"fast"' : '"true"',
        particles: '1',
        entityShadows: 'true',
        mipmapLevels: '4',
        biomeBlendRadius: isUltraWeak ? '1' : '2',
      },
      true,
    );
    appliedAreas.push(
      `options.txt (RD=${targetRd}, ${targetMaxFps} FPS, Fancy, VSync выкл${isUltraWeak ? ', ультра-слабый ПК' : ''})`,
    );

    patchJsonFile(
      gameDir,
      ['config', 'sodium-options.json'],
      {
        quality: {
          weather_quality: 'DEFAULT',
          leaves_quality: 'DEFAULT',
          enable_vignette: true,
        },
        advanced: {
          cpu_render_ahead_limit: 2,
        },
        performance: {
          chunk_builder_threads: isLowThreadCpu ? 1 : 0,
          animate_only_visible_textures: true,
          use_entity_culling: true,
          use_fog_occlusion: true,
          use_block_face_culling: true,
        },
      },
      true,
    );
    appliedAreas.push(isLowThreadCpu ? 'Sodium (1 поток чанков)' : 'Sodium');

    patchTomlKeys(gameDir, ['config', 'lambdynlights.toml'], [
      { key: 'mode', value: '"fast"' },
      { key: 'chunk_rebuild_scheduler', value: '"culling"' },
      { section: 'adaptive_ticking', key: 'slow', value: '4' },
      { section: 'adaptive_ticking', key: 'slower', value: '6' },
    ]);
    patchKeyEqualsFile(
      gameDir,
      ['config', 'sound_physics_remastered', 'soundphysics.properties'],
      {
        environment_evaluation_ray_count: '12',
        environment_evaluation_ray_bounces: '2',
        max_occlusion_rays: '6',
        strict_occlusion: 'true',
        max_sound_processing_distance: '96.0',
      },
      { spaced: false },
    );
    patchJsonFile(gameDir, ['config', 'particlerain', 'config.json'], {
      perf: {
        particleAmount: 350,
        particleStormDensity: 1.0,
        particleDistance: 12,
        surfaceRange: 48,
      },
    });
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'general.toml'], [
      { key: 'particleRenderDistance', value: '3' },
      { key: 'leavesLandOnGround', value: 'false' },
      { key: 'leavesLandOnWater', value: 'false' },
      { key: 'leavesLandingOnWaterRipples', value: 'false' },
      { key: 'dropLandInFluidRipples', value: 'false' },
      { key: 'fallenLeavesLifeTime', value: '15' },
    ]);
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'entities.toml'], [
      { key: 'entityUpdateFrequency', value: '6' },
      { section: 'dustClouds', key: 'playerRunning', value: 'false' },
      { section: 'dustClouds', key: 'mobRunning', value: 'false' },
      { section: 'splashes', key: 'secondarySplash', value: 'false' },
      { section: 'splashes', key: 'secondarySplashRipples', value: 'false' },
    ]);
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'environment.toml'], [
      { section: 'fireflies', key: 'firefliesEnabled', value: 'false' },
      { section: 'fireflies', key: 'onlyAllowInHabitatBiomes', value: 'true' },
      { section: 'waterfalls', key: 'waterfallUpdateFrequency', value: '16' },
      { section: 'waterfalls', key: 'mediumWaterfallParticleDensity', value: '0.4' },
      { section: 'waterfalls', key: 'largeWaterfallParticleDensity', value: '0.4' },
    ]);
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'world-map', 'client.cfg'],
      { update_notifications: 'false', max_loaded_regions: '100' },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'world-map', 'profiles', 'default.cfg'],
      {
        biome_blending: 'true',
        update_chunks: 'true',
        cave_mode_allowed: 'true',
        map_writing_distance: isUltraWeak ? '6' : '8',
        cave_mode_depth: '20',
        terrain_slopes: '2',
        footsteps: 'true',
        adjust_height_for_short_blocks: 'true',
        display_flowers: 'true',
        display_stained_glass: 'true',
      },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'minimap', 'client.cfg'],
      { update_notifications: 'false' },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'minimap', 'profiles', 'default.cfg'],
      {
        minimap_biome_blending: 'true',
        minimap_anti_aliasing: isLowThreadCpu ? 'false' : 'true',
        radar_smooth_dots: 'true',
        minimap_cave_mode_allowed: 'true',
        minimap_cave_mode_depth: '20',
        minimap_terrain_slopes: '2',
        minimap_display_flowers: 'true',
        minimap_block_transparency: 'true',
        minimap_display_stained_glass: 'true',
        minimap_adjust_height_for_short_blocks: 'true',
      },
      { spaced: true },
    );
    patchTomlKeys(gameDir, ['config', 'flywheel-client.toml'], [
      { section: 'flw_backends', key: 'lightSmoothness', value: '"TRI_LINEAR"' },
    ]);
    patchTomlKeys(gameDir, ['config', 'sable-client.toml'], [
      { key: 'sub_level_dynamic_shading', value: 'false' },
      { key: 'sub_level_water_occlusion', value: 'false' },
    ]);
    patchTomlKeys(gameDir, ['config', 'create-client.toml'], [
      { section: 'client', key: 'fanParticleDensity', value: '0.25' },
      { section: 'client', key: 'filterItemRenderDistance', value: '6.0' },
    ]);
    patchJsonFile(gameDir, ['config', 'entityculling.json'], {
      tracingDistance: isUltraWeak ? 48 : 64,
      solidLeaves: false,
    });
    appliedAreas.push('Xaero / Flywheel / Sable / EntityCulling');
  } else if (preset === 'balanced') {
    patchOptionsTxt(
      gameDir,
      {
        enableVsync: 'false',
        maxFps: String(targetMaxFps),
        renderDistance: '10',
        simulationDistance: '8',
        entityDistanceScaling: '1.0',
        graphicsMode: '1',
        renderClouds: '"fast"',
        particles: '0',
        entityShadows: 'true',
        mipmapLevels: '4',
        biomeBlendRadius: '2',
      },
      true,
    );
    appliedAreas.push(`options.txt (RD=10, ${targetMaxFps} FPS, VSync выкл)`);

    patchJsonFile(
      gameDir,
      ['config', 'sodium-options.json'],
      {
        quality: {
          weather_quality: 'DEFAULT',
          leaves_quality: 'DEFAULT',
          enable_vignette: true,
        },
        advanced: {
          cpu_render_ahead_limit: 3,
        },
        performance: {
          chunk_builder_threads: 0,
        },
      },
      true,
    );
    patchTomlKeys(gameDir, ['config', 'lambdynlights.toml'], [
      { key: 'mode', value: '"fast"' },
      { key: 'chunk_rebuild_scheduler', value: '"culling"' },
    ]);
    patchKeyEqualsFile(
      gameDir,
      ['config', 'sound_physics_remastered', 'soundphysics.properties'],
      {
        environment_evaluation_ray_count: '16',
        environment_evaluation_ray_bounces: '2',
        max_occlusion_rays: '8',
        strict_occlusion: 'false',
        max_sound_processing_distance: '128.0',
      },
      { spaced: false },
    );
    patchJsonFile(gameDir, ['config', 'particlerain', 'config.json'], {
      perf: {
        particleAmount: 800,
        particleStormDensity: 1.25,
        particleDistance: 14,
        surfaceRange: 72,
      },
    });
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'general.toml'], [
      { key: 'particleRenderDistance', value: '4' },
      { key: 'leavesLandOnGround', value: 'true' },
      { key: 'leavesLandOnWater', value: 'false' },
      { key: 'leavesLandingOnWaterRipples', value: 'false' },
      { key: 'dropLandInFluidRipples', value: 'true' },
      { key: 'fallenLeavesLifeTime', value: '20' },
    ]);
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'entities.toml'], [
      { key: 'entityUpdateFrequency', value: '10' },
      { section: 'dustClouds', key: 'playerRunning', value: 'true' },
      { section: 'dustClouds', key: 'mobRunning', value: 'false' },
      { section: 'splashes', key: 'secondarySplash', value: 'false' },
      { section: 'splashes', key: 'secondarySplashRipples', value: 'false' },
    ]);
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'environment.toml'], [
      { section: 'fireflies', key: 'firefliesEnabled', value: 'true' },
      { section: 'fireflies', key: 'onlyAllowInHabitatBiomes', value: 'true' },
      { section: 'fireflies', key: 'defaultDensity', value: '2' },
      { section: 'waterfalls', key: 'waterfallUpdateFrequency', value: '12' },
      { section: 'waterfalls', key: 'mediumWaterfallParticleDensity', value: '0.6' },
      { section: 'waterfalls', key: 'largeWaterfallParticleDensity', value: '0.6' },
    ]);
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'world-map', 'client.cfg'],
      { update_notifications: 'false', max_loaded_regions: '150' },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'world-map', 'profiles', 'default.cfg'],
      {
        biome_blending: 'true',
        update_chunks: 'true',
        cave_mode_allowed: 'true',
        map_writing_distance: '10',
        cave_mode_depth: '20',
        terrain_slopes: '2',
        footsteps: 'true',
        adjust_height_for_short_blocks: 'true',
        display_flowers: 'true',
        display_stained_glass: 'true',
      },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'minimap', 'client.cfg'],
      { update_notifications: 'false' },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'minimap', 'profiles', 'default.cfg'],
      {
        minimap_biome_blending: 'true',
        minimap_anti_aliasing: isLowThreadCpu ? 'false' : 'true',
        radar_smooth_dots: 'true',
        minimap_cave_mode_allowed: 'true',
        minimap_cave_mode_depth: '20',
        minimap_terrain_slopes: '2',
        minimap_display_flowers: 'true',
        minimap_block_transparency: 'true',
        minimap_display_stained_glass: 'true',
        minimap_adjust_height_for_short_blocks: 'true',
      },
      { spaced: true },
    );
    patchTomlKeys(gameDir, ['config', 'flywheel-client.toml'], [
      { section: 'flw_backends', key: 'lightSmoothness', value: '"SMOOTH"' },
    ]);
    patchTomlKeys(gameDir, ['config', 'sable-client.toml'], [
      { key: 'sub_level_dynamic_shading', value: 'true' },
      { key: 'sub_level_water_occlusion', value: 'true' },
    ]);
    patchTomlKeys(gameDir, ['config', 'create-client.toml'], [
      { section: 'client', key: 'fanParticleDensity', value: '0.5' },
      { section: 'client', key: 'filterItemRenderDistance', value: '10.0' },
    ]);
    patchJsonFile(gameDir, ['config', 'entityculling.json'], {
      tracingDistance: 128,
      solidLeaves: false,
    });
    appliedAreas.push('оптимизированные конфиги модов');
  } else {
    // shaders
    patchOptionsTxt(
      gameDir,
      {
        enableVsync: 'false',
        maxFps: String(targetMaxFps),
        renderDistance: '12',
        simulationDistance: '8',
        graphicsMode: '1',
        particles: '0',
        mipmapLevels: '4',
      },
      true,
    );
    patchJsonFile(
      gameDir,
      ['config', 'sodium-options.json'],
      {
        quality: {
          weather_quality: 'DEFAULT',
          leaves_quality: 'DEFAULT',
          enable_vignette: true,
        },
        performance: {
          chunk_builder_threads: 0,
        },
      },
      true,
    );
    patchTomlKeys(gameDir, ['config', 'lambdynlights.toml'], [
      { key: 'mode', value: '"fancy"' },
      { key: 'chunk_rebuild_scheduler', value: '"culling"' },
    ]);
    patchJsonFile(gameDir, ['config', 'particlerain', 'config.json'], {
      perf: {
        particleAmount: 1000,
        particleStormDensity: 1.25,
        particleDistance: 16,
        surfaceRange: 80,
      },
    });
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'general.toml'], [
      { key: 'particleRenderDistance', value: '5' },
      { key: 'leavesLandOnGround', value: 'true' },
      { key: 'dropLandInFluidRipples', value: 'true' },
    ]);
    patchTomlKeys(gameDir, ['config', 'subtle_effects', 'environment.toml'], [
      { section: 'fireflies', key: 'firefliesEnabled', value: 'true' },
      { section: 'fireflies', key: 'onlyAllowInHabitatBiomes', value: 'true' },
      { section: 'waterfalls', key: 'waterfallUpdateFrequency', value: '10' },
      { section: 'waterfalls', key: 'mediumWaterfallParticleDensity', value: '0.8' },
      { section: 'waterfalls', key: 'largeWaterfallParticleDensity', value: '0.8' },
    ]);
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'world-map', 'client.cfg'],
      { update_notifications: 'false', max_loaded_regions: '200' },
      { spaced: true },
    );
    patchKeyEqualsFile(
      gameDir,
      ['config', 'xaero', 'world-map', 'profiles', 'default.cfg'],
      {
        biome_blending: 'true',
        update_chunks: 'true',
        cave_mode_allowed: 'true',
        map_writing_distance: '12',
        terrain_slopes: '2',
        footsteps: 'true',
        adjust_height_for_short_blocks: 'true',
        display_flowers: 'true',
        display_stained_glass: 'true',
      },
      { spaced: true },
    );
    patchTomlKeys(gameDir, ['config', 'flywheel-client.toml'], [
      { section: 'flw_backends', key: 'lightSmoothness', value: '"SMOOTH"' },
    ]);
    patchTomlKeys(gameDir, ['config', 'sable-client.toml'], [
      { key: 'sub_level_dynamic_shading', value: 'true' },
      { key: 'sub_level_water_occlusion', value: 'true' },
    ]);
    patchTomlKeys(gameDir, ['config', 'create-client.toml'], [
      { section: 'client', key: 'fanParticleDensity', value: '0.5' },
      { section: 'client', key: 'filterItemRenderDistance', value: '10.0' },
    ]);
    patchJsonFile(gameDir, ['config', 'entityculling.json'], {
      tracingDistance: 128,
      solidLeaves: false,
    });
    appliedAreas.push(`options.txt (RD=12, ${targetMaxFps} FPS) + конфиги шейдеров`);
  }

  // Mark baseline migration done so launch won't overwrite the chosen preset
  const markerPath = assertNoSymlinkSegments(gameDir, [BASELINE_OPT_MARKER]);
  writeAtomicUtf8(markerPath, `preset=${preset}\nappliedAt=${new Date().toISOString()}\n`);
  const xaeroWm = assertNoSymlinkSegments(gameDir, ['config', 'xaero', 'world-map', 'profiles', 'default.cfg']);
  if (fs.existsSync(xaeroWm)) {
    const xaeroMarkerPath = assertNoSymlinkSegments(gameDir, [XAERO_OPT_MARKER]);
    writeAtomicUtf8(xaeroMarkerPath, `preset=${preset}\nappliedAt=${new Date().toISOString()}\n`);
  }
  if (preset === 'low' && isUltraWeak) {
    const ultraMarkerPath = assertNoSymlinkSegments(gameDir, [ULTRA_WEAK_OPT_MARKER]);
    writeAtomicUtf8(
      ultraMarkerPath,
      `preset=low\ntotalRamMb=${totalRamMb}\ncpuThreads=${cpuThreads}\nappliedAt=${new Date().toISOString()}\n`,
    );
  }
  if (
    typeof hw?.displayRefreshHz === 'number' &&
    Number.isFinite(hw.displayRefreshHz) &&
    hw.displayRefreshHz >= 30 &&
    hw.displayRefreshHz <= 480
  ) {
    const displayFpsMarkerPath = assertNoSymlinkSegments(gameDir, [DISPLAY_FPS_CAP_MARKER]);
    writeAtomicUtf8(
      displayFpsMarkerPath,
      `preset=${preset}\ndisplayRefreshHz=${Math.round(hw.displayRefreshHz)}\nmaxFps=${targetMaxFps}\nappliedAt=${new Date().toISOString()}\n`,
    );
  }

  return { appliedAreas, maxFps: targetMaxFps };
}

/**
 * One-time automatic migration for existing <=8 GiB RAM or <=4-thread CPU hosts that are already
 * on the `low` preset (e.g. upgraded from v1.3.2-v1.3.5): updates RD 8->6, Sodium chunk threads=1,
 * and ensures Xaero/EntityCulling match ultra-weak hardware without requiring a manual button click.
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
  applyGraphicsPresetConfigs(gameDir, 'low', {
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
