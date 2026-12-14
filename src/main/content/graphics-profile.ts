import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GRAPHICS, graphicsAutoEnabled, isGraphicsPreset, recommendGraphics, type GraphicsStatus } from '../../shared/graphics';
import { memoryBudget, presetMemoryMb } from '../../shared/memory';
import type { GraphicsPreset, LauncherSettings } from '../../shared/types';
import { readClientPerfTelemetry } from '../diag/diagnostics-collector';
import { escapePropertiesValue, readActiveShader, sanitizeExistingContentEntry } from './game-content-config';
import {
  BASELINE_OPT_MARKER, configPath, createPlan, editConfig, graphicsPlan, IRIS, SEED_FILES, SODIUM, writeAtomicUtf8, type GraphicsPlan,
} from './graphics-presets';

type Hardware = { totalRamMb: number; cpuThreads: number; displayRefreshHz?: number };
type Save = (settings: LauncherSettings) => void;
type Preferences = Pick<LauncherSettings, 'graphicsPreset' | 'ramMb' | 'graphicsAuto' | 'createOptimized'>;
interface Applied {
  pending: GraphicsPlan;
  appliedAt: number;
  lastAdjustment?: string;
  beforeCreate?: GraphicsPlan;
  initialPresetPending?: boolean;
  priorCreatePending?: GraphicsPlan;
}
interface History {
  current?: Applied;
  undo?: {
    previous?: Applied;
    settings: Preferences;
    values: GraphicsPlan;
    scope: string[];
    created: string[];
  };
}

function read(file: string) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function preferences(settings: Preferences): Preferences {
  const { graphicsPreset, ramMb, createOptimized = false } = settings;
  return { graphicsPreset, ramMb, graphicsAuto: graphicsAutoEnabled(settings.graphicsAuto), createOptimized };
}

const fieldNames: Record<string, string> = {
  ao: 'плавное освещение', enableVsync: 'VSync', maxFps: 'лимит FPS', renderDistance: 'прорисовка', simulationDistance: 'симуляция',
  entityDistanceScaling: 'дальность сущностей', graphicsMode: 'качество графики', renderClouds: 'облака',
  particles: 'частицы', entityShadows: 'тени сущностей', mipmapLevels: 'мипмапы', biomeBlendRadius: 'смешивание биомов',
  map_writing_distance: 'дальность записи карты', max_loaded_regions: 'кэш карты',
  max_sound_processing_distance: 'дальность обработки звука',
};
const modNames: Record<string, string> = {
  [SODIUM]: 'Sodium', 'config/particlerain/config.json': 'Particle Rain',
  'config/lambdynlights.toml': 'динамический свет', 'config/create-client.toml': 'Create',
  'config/sound_physics_remastered/soundphysics.properties': 'Sound Physics',
  'config/flywheel-client.toml': 'Flywheel', 'config/sable-client.toml': 'Sable',
};

function sameValue(actual: unknown, expected: unknown) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return actual === expected;
  // Minecraft and mods rewrite some decimals (e.g. 1.0 as 1).
  return actual.trim() === expected || (actual.trim() !== '' && Number(actual) === Number(expected));
}

export class GraphicsProfile {
  private readonly stateFile: string;
  constructor(
    private readonly root: string,
    stateDir: string,
    private readonly hw: Hardware,
    private readonly fallback: GraphicsPreset,
  ) {
    const id = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 24);
    this.stateFile = configPath(stateDir, 'graphics-' + id + '.json');
  }

  private history(): History {
    const text = read(this.stateFile);
    if (text === null) return {};
    const state: History = JSON.parse(text);
    if (!state.current?.pending || !Number.isFinite(state.current.appliedAt)) {
      throw new Error('Повреждена история графики. Конфиги оставлены без изменений.');
    }
    return state;
  }

  private packs() {
    const dir = configPath(this.root, 'shaderpacks');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) return false;
      try {
        if (sanitizeExistingContentEntry(entry.name) !== entry.name) return false;
        if (entry.isFile()) return /\.zip$/i.test(entry.name);
        return entry.isDirectory() && fs.statSync(configPath(this.root, 'shaderpacks/' + entry.name + '/shaders')).isDirectory();
      } catch { return false; }
    }).map(entry => entry.name).sort();
  }

  // Compare only preset-owned settings. Keep the saved preset as the target for reapplying.
  private inspect(settings: LauncherSettings, current: Applied | undefined, activeShader: string | null) {
    const preset = settings.graphicsPreset;
    const differences = new Set<string>();
    let pauseAuto = preset === 'custom';
    if (isGraphicsPreset(preset)) {
      const plan = graphicsPlan(preset, { ...this.hw, createOptimized: settings.createOptimized });
      for (const [rel, expected] of Object.entries(plan)) {
        if (current?.pending[rel]) continue;
        const original = read(configPath(this.root, rel));
        if (original === null) {
          if (current && !current.initialPresetPending && (rel === 'options.txt' || rel === SODIUM)) {
            differences.add(modNames[rel] ?? rel);
            pauseAuto = true;
          }
          continue;
        }
        const { before } = editConfig(rel, original, expected);
        for (const [key, actual] of Object.entries(before)) {
          if (sameValue(actual, expected[key])) continue;
          if (actual === null) {
            // No player value to overwrite. Older profiles can have partial config files.
            if (current) differences.add(fieldNames[key] ?? modNames[rel] ?? key);
            continue;
          }
          differences.add(fieldNames[key] ?? modNames[rel] ?? key);
          // Automatic adjustments already preserve VSync and lower frame caps.
          if (key !== 'enableVsync' && !(key === 'maxFps' && Number(actual) > 0 && Number(actual) < Number(expected[key]))) {
            pauseAuto = true;
          }
        }
      }
      if ((preset === 'shaders') !== Boolean(activeShader)) {
        differences.add('шейдеры Iris');
        pauseAuto = true;
      }
    }
    return { differences: [...differences], pauseAuto };
  }

  status(settings: LauncherSettings): GraphicsStatus {
    const { current, undo } = this.history();
    const shaders = this.packs();
    const remembered = readActiveShader(this.root, true);
    const active = readActiveShader(this.root);
    const { cpuThreads, displayRefreshHz: displayHz, totalRamMb } = this.hw;
    const activeShader = active && shaders.includes(active) ? active : null;
    let differences: string[] = [];
    let pauseAuto = false;
    let warning: string | undefined;
    try {
      ({ differences, pauseAuto } = this.inspect(settings, current, activeShader));
    } catch (err) {
      warning = err instanceof Error ? err.message : 'Не удалось проверить графику.';
      pauseAuto = true;
    }
    const decision = recommendGraphics({
      current: settings.graphicsPreset, fallback: this.fallback, cpuThreads, displayHz, totalRamMb,
      perf: readClientPerfTelemetry(this.root), sinceMs: current?.appliedAt,
      lastAutomaticMs: current?.lastAdjustment ? current.appliedAt : undefined,
    });
    if (pauseAuto) {
      decision.shouldApply = false;
      decision.reason = warning ? 'Автоподбор приостановлен до исправления конфигурации.'
        : 'Автоподбор приостановлен, чтобы сохранить ваши настройки. Выберите режим, чтобы продолжить.';
    }
    return {
      decision, differences, warning,
      selectedShader: remembered ? (shaders.includes(remembered) ? remembered : null) : shaders.length === 1 ? shaders[0] : null,
      activeShader,
      shaders, cpuThreads, displayHz, canRestore: Boolean(undo), lastAdjustment: current?.lastAdjustment,
    };
  }

  // Stage every edit before the first write. History is outside the synced instance.
  private commit(state: History, plan: GraphicsPlan, persist: () => void, restoring?: string[]) {
    const allowed: GraphicsPlan = { ...graphicsPlan('balanced', this.hw), [IRIS]: { enableShaders: '', shaderPack: '' } };
    const changes: { file: string; original: string | null; text: string | null }[] = [];
    const current = state.current!;
    for (const [rel, patch] of Object.entries(plan)) {
      if (!Object.hasOwn(allowed, rel) || Object.entries(patch).some(([key, value]) =>
        !Object.hasOwn(allowed[rel], key) || (value !== null && !['boolean', 'number', 'string'].includes(typeof value)) ||
        (typeof value === 'string' && /[\r\n]/.test(value)))) {
        throw new Error('Неверные параметры графики в истории.');
      }
      const file = configPath(this.root, rel);
      const original = read(file);
      if (original === null && (restoring || !['options.txt', SODIUM, IRIS].includes(rel))) {
        if (!restoring) current.pending[rel] = patch;
        continue;
      }
      const { text, before } = editConfig(rel, original, patch);
      if (!restoring) {
        delete current.pending[rel];
        if (state.undo?.scope.includes(rel)) {
          state.undo.values[rel] = before;
          if (original === null) state.undo.created.push(rel);
        }
        if (current.beforeCreate && Object.hasOwn(createPlan('balanced', this.hw), rel)) {
          current.beforeCreate[rel] ??= before;
        }
      }
      const empty = rel === SODIUM ? Object.keys(JSON.parse(text)).length === 0 : !text.trim();
      const next = restoring?.includes(rel) && empty ? null : text;
      if (next !== original) changes.push({ file, original, text: next });
    }
    changes.push({ file: this.stateFile, original: read(this.stateFile), text: JSON.stringify(state, null, 2) + '\n' });
    const written = [];
    try {
      for (const change of changes) {
        if (change.text === null) fs.unlinkSync(change.file);
        else writeAtomicUtf8(change.file, change.text);
        written.push(change);
      }
      persist();
    } catch (error) {
      const failures: unknown[] = [error];
      for (const { file, original } of written.reverse()) {
        try {
          if (original === null) fs.unlinkSync(file);
          else writeAtomicUtf8(file, original);
        } catch (rollbackError) { failures.push(rollbackError); }
      }
      if (failures.length > 1) throw new AggregateError(failures, 'Не удалось полностью восстановить конфиги графики.');
      throw error;
    }
  }

  apply(previous: LauncherSettings, next: LauncherSettings, save: Save,
    options: { createOnly?: boolean; shaderChoice?: string; adjustment?: string } = {}) {
    const old = this.history().current;
    const preset = isGraphicsPreset(next.graphicsPreset) ? next.graphicsPreset : this.fallback;
    const hw = { ...this.hw, createOptimized: next.createOptimized };
    const plan = options.createOnly ? createPlan(preset, hw) : graphicsPlan(preset, hw);
    const current: Applied = {
      appliedAt: Date.now(), pending: options.createOnly ? { ...old?.pending } : {},
      lastAdjustment: options.adjustment,
    };
    if (options.createOnly) {
      current.initialPresetPending = old?.initialPresetPending ?? (!old && !fs.existsSync(configPath(this.root, 'options.txt')));
      if (next.createOptimized) {
        current.beforeCreate = {};
        current.priorCreatePending = Object.fromEntries(Object.entries(old?.pending ?? {}).filter(([key]) => Object.hasOwn(plan, key)));
      } else if (old?.beforeCreate) {
        for (const key of Object.keys(plan)) {
          if (old.beforeCreate[key]) plan[key] = old.beforeCreate[key];
          else if (old.priorCreatePending?.[key]) plan[key] = old.priorCreatePending[key];
          else delete plan[key];
          delete current.pending[key];
        }
      }
    } else if (preset === 'shaders') {
      const { shaders, selectedShader } = this.status(previous);
      const choice = options.shaderChoice ?? selectedShader;
      if (!choice || !shaders.includes(choice)) throw new Error('Выберите установленный пакет в разделе «Шейдеры и текстуры».');
      plan[IRIS] = { enableShaders: 'true', shaderPack: escapePropertiesValue(choice) };
    } else {
      // Iris keeps the pack name even while rendering is disabled.
      plan[IRIS] = { enableShaders: 'false' };
    }
    // An automatic adjustment must not raise a manually limited frame rate or turn off VSync.
    if (options.adjustment && plan['options.txt']) {
      const input = read(configPath(this.root, 'options.txt'));
      const { before } = editConfig('options.txt', input, plan['options.txt']);
      const limit = Number(before.maxFps);
      if (String(before.enableVsync).trim() === 'true') delete plan['options.txt'].enableVsync;
      if (limit > 0 && limit < Number(plan['options.txt'].maxFps)) delete plan['options.txt'].maxFps;
    }
    const undo = { previous: old, settings: preferences(previous), values: {}, scope: Object.keys(plan), created: [] };
    this.commit({ current, undo }, plan, () => save(next));
  }

  restore(settings: LauncherSettings, save: Save) {
    const undo = this.history().undo;
    if (!undo) throw new Error('Нет настроек для восстановления.');
    const previous = undo.settings;
    if (!Number.isFinite(previous.ramMb) || (previous.graphicsPreset !== 'custom' && !isGraphicsPreset(previous.graphicsPreset))) {
      throw new Error('Недопустимые настройки в истории графики.');
    }
    const next = { ...settings, ...preferences(previous),
      ramMb: Math.max(2048, Math.min(memoryBudget(this.hw.totalRamMb).maxMb, previous.ramMb)) };
    const current = { pending: {}, ...undo.previous, appliedAt: Date.now() };
    this.commit({ current }, undo.values, () => save(next), undo.created);
  }

  // Older launchers marked a preset complete before seed-once files arrived.
  // Only repair seed fields still equal to their shipped defaults, once per instance.
  private migrateLegacySeeds(settings: LauncherSettings) {
    const preset = settings.graphicsPreset;
    if (preset !== 'low') return;
    const marker = read(configPath(this.root, BASELINE_OPT_MARKER));
    if (!marker?.split(/\r?\n/).includes('preset=' + preset)) return;
    const plan: GraphicsPlan = {};
    const defaults = graphicsPlan('balanced', this.hw);
    const desired = graphicsPlan(preset, { ...this.hw, createOptimized: settings.createOptimized });
    for (const rel of SEED_FILES) {
      const original = read(configPath(this.root, rel));
      if (original === null) continue;
      const { before } = editConfig(rel, original, defaults[rel]);
      const patch = Object.entries(desired[rel]).filter(([key, value]) =>
        before[key] === defaults[rel][key] && value !== before[key]);
      if (patch.length) plan[rel] = Object.fromEntries(patch);
    }
    const scope = Object.keys(plan);
    const current = { pending: {}, appliedAt: Date.now() };
    const undo = scope.length ? { settings: preferences(settings), values: {}, scope, created: [] } : undefined;
    this.commit({ current, undo }, plan, () => {});
  }

  prepareForLaunch(settings: LauncherSettings, save: Save) {
    const state = this.history();
    const fresh = !fs.existsSync(configPath(this.root, 'options.txt')) && (!state.current || state.current.initialPresetPending);
    if (fresh && settings.graphicsPreset !== 'custom') {
      const preset = isGraphicsPreset(settings.graphicsPreset) && settings.graphicsPreset !== 'balanced'
        ? settings.graphicsPreset : this.fallback;
      this.apply(settings, { ...settings, graphicsPreset: preset, ramMb: presetMemoryMb(this.hw.totalRamMb, preset) }, save);
      return;
    }
    const { decision, warning } = this.status(settings);
    if (warning) throw new Error(warning);
    if (graphicsAutoEnabled(settings.graphicsAuto) && decision.shouldApply) {
      const preset = decision.preset;
      this.apply(settings, { ...settings, graphicsPreset: preset, ramMb: presetMemoryMb(this.hw.totalRamMb, preset) },
        save, { adjustment: GRAPHICS[preset].label + ' · ' + decision.reason });
      return;
    }
    if (!state.current) return this.migrateLegacySeeds(settings);
    const pending = state.current.pending;
    if (Object.keys(pending).length) {
      const ready = Object.fromEntries(Object.entries(pending).filter(([rel]) => fs.existsSync(configPath(this.root, rel))));
      // A file may first appear after a launcher upgrade. Use today's settings for delayed map and sound edits.
      if (isGraphicsPreset(settings.graphicsPreset)) {
        const plan = graphicsPlan(settings.graphicsPreset, this.hw);
        for (const [rel, patch] of Object.entries(ready)) {
          for (const key of ['map_writing_distance', 'max_sound_processing_distance']) {
            if (Object.hasOwn(patch, key) && plan[rel]?.[key] !== undefined) patch[key] = plan[rel][key];
          }
        }
      }
      if (Object.keys(ready).length) {
        state.current.appliedAt = Date.now();
        this.commit(state, ready, () => {});
      }
    }
  }
}
