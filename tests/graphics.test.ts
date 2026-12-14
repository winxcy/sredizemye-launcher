import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphicsProfile } from '../src/main/content/graphics-profile';
import { BASELINE_OPT_MARKER, editConfig, evaluateWeakPcHardware, graphicsPlan, IRIS, SODIUM } from '../src/main/content/graphics-presets';
import { readActiveShader, setActiveShader } from '../src/main/content/game-content-config';
import { matchingSystemLoad, PERF_TELEMETRY_FILENAME } from '../src/main/diag/diagnostics-collector';
import { LauncherOrchestrator } from '../src/main/orchestrator';
import { createDefaultSettings } from '../src/shared/constants';
import { detectBottleneck } from '../src/shared/diag-formatter';
import { GRAPHICS_PRESETS, recommendGraphics } from '../src/shared/graphics';
import { presetMemoryMb } from '../src/shared/memory';
import type { DiagPerformanceSnapshot, DiagReportPayload, DiagSystemLoadSnapshot, GraphicsPreset, LauncherSettings } from '../src/shared/types';

const hw = { totalRamMb: 16384, cpuThreads: 8, displayRefreshHz: 144 };
const temp: string[] = [];
const create = 'config/create-client.toml';
const flywheel = 'config/flywheel-client.toml';
const map = 'config/xaero/world-map/profiles/default.cfg';

afterEach(() => {
  vi.useRealTimers();
  for (const folder of temp.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

function sample(fallback: GraphicsPreset = 'balanced') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srz-graphics-'));
  temp.push(dir);
  const root = path.join(dir, 'game');
  const profile = new GraphicsProfile(root, path.join(dir, 'state'), hw, fallback);
  const file = (name: string) => path.join(root, name);
  const write = (name: string, value: string) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), value);
  };
  const read = (name: string) => fs.readFileSync(file(name), 'utf8');
  let settings = createDefaultSettings(hw.totalRamMb);
  const save = (next: LauncherSettings) => { settings = next; };
  const apply = (preset: GraphicsPreset, shaderChoice?: string) =>
    profile.apply(settings, { ...settings, graphicsPreset: preset, ramMb: presetMemoryMb(hw.totalRamMb, preset) }, save, { shaderChoice });
  const toggle = (createOptimized: boolean) => profile.apply(settings, { ...settings, createOptimized }, save, { createOnly: true });
  return { root, dir, profile, read, write, apply, file, toggle, save,
    settings: () => settings, restore: () => profile.restore(settings, save), launch: () => profile.prepareForLaunch(settings, save) };
}

function openLauncher(dataDir: string) {
  return new LauncherOrchestrator({
    dataDir, appVersion: 'test', launcherPublicKeyPem: null, packPublicKeyPem: null,
    cipher: { isAvailable: () => false, encrypt: () => { throw Error(); }, decrypt: () => { throw Error(); } },
  });
}

function perf(avgFps = 32, count = 3): DiagPerformanceSnapshot {
  return {
    avgFps, capturedAtMs: Date.now(), sessionStartedAtMs: Date.now() - count * 60_000, totalFrames: 5800,
    maxFpsLimit: 150, onePercentLowFps: avgFps * 0.8, renderDistance: 10, shaderPack: 'off',
    timeline: Array.from({ length: count }, (_, i) => ({
      tsMs: Date.now() - (count - 1 - i) * 60_000, avgFps, onePercentLowFps: avgFps * 0.8,
      stutter100ms: 0, serverMspt: 25, serverTps: 20, pingMs: 55, dimension: 'overworld',
      heapUsedMb: 3100, entityCount: 43, particleCount: 220,
    })),
  } as DiagPerformanceSnapshot;
}

describe('graphics profiles', () => {
  const transitions = GRAPHICS_PRESETS.flatMap(from => GRAPHICS_PRESETS.filter(to => to !== from).map(to => [from, to] as const));
  it.each(transitions)('applies every managed value on %s → %s', (from, to) => {
    const s = sample();
    for (const rel of Object.keys(graphicsPlan(to, hw))) {
      const source = path.resolve('pack/seed-once', rel);
      if (fs.existsSync(source)) s.write(rel, fs.readFileSync(source, 'utf8'));
    }
    s.write(flywheel, '[flw_backends]\nlightSmoothness = "FLAT"\n');
    s.write('config/sable-client.toml', 'sub_level_dynamic_shading = false\nsub_level_water_occlusion = true\n');
    s.write(map, 'terrain_slopes = 0\n');
    s.write('config/xaero/world-map/client.cfg', 'max_loaded_regions = 300\n');
    s.write('shaderpacks/Свет.zip', 'test');
    s.write('options.txt', 'key_key.jump:key.keyboard.p\nlang:ru_ru\n');
    s.apply(from);
    s.apply(to);
    for (const [rel, values] of Object.entries(graphicsPlan(to, hw))) {
      const current = s.read(rel);
      expect(editConfig(rel, current, values).before, rel).toEqual(values);
    }
    expect(s.profile.status(s.settings()).differences).toEqual([]);
    expect(s.read(map)).toContain('terrain_slopes = 0');
    expect(s.read('options.txt')).toContain('key_key.jump:key.keyboard.p');
    expect(readActiveShader(s.root)).toBe(to === 'shaders' ? 'Свет.zip' : null);
  });

  it('detects the reported economy mismatch, keeps it on launch, and can reapply and undo', () => {
    const s = sample('economy');
    const original = 'enableVsync:true\nrenderDistance:6\nrenderClouds:"true"\nparticles:0\nkey_key.jump:key.keyboard.p\n';
    s.save({ ...s.settings(), graphicsPreset: 'economy', graphicsAuto: true, ramMb: 3072 });
    s.write('options.txt', original);
    s.write(map, 'map_writing_distance = 6\nupdate_chunks = true\n');
    s.write(PERF_TELEMETRY_FILENAME, JSON.stringify(perf(41, 2)));
    s.launch();
    expect(s.read('options.txt')).toBe(original);
    const status = s.profile.status(s.settings());
    expect(status.differences).toEqual(['VSync', 'облака', 'частицы', 'дальность записи карты']);
    expect(status.decision.shouldApply).toBe(false);
    s.apply('economy');
    s.launch();
    expect(s.profile.status(s.settings()).differences).toEqual([]);
    expect(s.read('options.txt')).toContain('enableVsync:false');
    expect(s.read('options.txt')).toContain('particles:2');
    expect(s.read('options.txt')).toContain('renderClouds:"false"');
    expect(s.read(map)).toBe('map_writing_distance = 3\nupdate_chunks = true\n');
    s.restore();
    expect(s.read('options.txt')).toBe(original);
    expect(s.read(map)).toContain('map_writing_distance = 6');
    expect(s.profile.status(s.settings()).differences).toContain('облака');
  });

  it('preserves manual mod changes even when a downshift would otherwise apply', () => {
    vi.useFakeTimers();
    const s = sample();
    s.apply('balanced');
    vi.advanceTimersByTime(240_000);
    s.write(PERF_TELEMETRY_FILENAME, JSON.stringify(perf(25)));
    s.write('options.txt', s.read('options.txt').replace('entityDistanceScaling:1.0', 'entityDistanceScaling:1') + 'lang:ru_ru\n');
    expect(s.profile.status(s.settings()).decision.shouldApply).toBe(true);
    const sodium = JSON.parse(s.read(SODIUM));
    sodium.quality.leaves_quality = 'FAST';
    const manual = JSON.stringify(sodium);
    s.write(SODIUM, manual);
    expect(s.profile.status(s.settings()).differences).toEqual(['Sodium']);
    s.launch();
    expect(s.settings().graphicsPreset).toBe('balanced');
    expect(s.read(SODIUM)).toBe(manual);
    expect(s.profile.status(s.settings()).decision.shouldApply).toBe(false);
    s.apply('balanced');
    expect(s.profile.status(s.settings()).differences).toEqual([]);
    s.restore();
    expect(JSON.parse(s.read(SODIUM))).toEqual(sodium);
  });

  it('keeps Fancy visuals on low while limiting background processing and preserving radar preferences', () => {
    const s = sample();
    const sound = 'config/sound_physics_remastered/soundphysics.properties';
    const minimap = 'config/xaero/minimap/profiles/default.cfg';
    s.write(sound, 'enabled=true\nmax_sound_processing_distance=128.0\n');
    s.write(minimap, 'display_radar = true\nminimap_anti_aliasing = false\n');
    s.write('options.txt', 'ao:false\n');
    s.apply('low');
    expect(s.read('options.txt')).toContain('ao:true');
    expect(s.read('options.txt')).toContain('graphicsMode:1');
    expect(s.read('options.txt')).toContain('renderDistance:8');
    expect(s.read('options.txt')).toContain('simulationDistance:5');
    expect(s.read(sound)).toContain('max_sound_processing_distance=80.0');
    s.write(map, 'map_writing_distance = -1\n');
    expect(s.profile.status(s.settings()).differences).toEqual([]);
    s.launch();
    expect(s.read(map)).toContain('map_writing_distance = 4');
    expect(s.read(minimap)).toBe('display_radar = true\nminimap_anti_aliasing = false\n');
    s.write(map, 'map_writing_distance = 7\n');
    expect(s.profile.status(s.settings()).differences).toEqual(['дальность записи карты']);
    s.launch();
    expect(s.read(map)).toContain('map_writing_distance = 7');
  });

  it('reports missing options, shader changes and broken configs without rewriting files', () => {
    const s = sample();
    s.apply('low');
    s.write('options.txt', s.read('options.txt').replace('particles:1\n', ''));
    s.write('shaderpacks/Test.zip', '');
    setActiveShader(s.root, 'Test.zip');
    expect(s.profile.status(s.settings()).differences).toEqual(['частицы', 'шейдеры Iris']);
    s.write(SODIUM, '{broken');
    expect(s.profile.status(s.settings()).warning).toContain('sodium-options.json');
    expect(() => s.launch()).toThrow(/sodium-options/);
    expect(s.read(SODIUM)).toBe('{broken');
  });

  it('updates deferred values from a prior launcher when a mod file first appears', () => {
    const s = sample();
    s.apply('low');
    const dir = path.join(s.dir, 'state');
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.current.pending[map].map_writing_distance = '8';
    fs.writeFileSync(file, JSON.stringify(state));
    s.write(map, 'map_writing_distance = -1\n');
    s.launch();
    expect(s.read(map)).toBe('map_writing_distance = 4\n');
    expect(s.profile.status(s.settings()).differences).toEqual([]);
    s.restore();
    expect(s.read(map)).toBe('map_writing_distance = -1\n');
  });

  it('handles first launch after sync, completes late files once, and keeps new bindings on undo', () => {
    const s = sample('economy');
    s.launch();
    expect(s.settings()).toMatchObject({ graphicsPreset: 'economy', ramMb: 3072 });
    expect(s.read('options.txt')).toContain('renderDistance:6');
    s.write('options.txt', s.read('options.txt').replace('renderDistance:6', 'renderDistance:7') + 'key_key.jump:key.keyboard.v\nsoundCategory_music:0.0\n');
    s.write(map, 'terrain_slopes = 0\nmap_writing_distance = 14\n');
    s.launch();
    expect(s.read(map)).toContain('map_writing_distance = 3');
    expect(s.read('options.txt')).toContain('renderDistance:7');
    s.write(map, 'terrain_slopes = 1\nmap_writing_distance = 9\n');
    s.launch();
    expect(s.read(map)).toContain('map_writing_distance = 9');
    s.restore();
    expect(s.read('options.txt')).toEqual('key_key.jump:key.keyboard.v\nsoundCategory_music:0.0\n');
    expect(s.read(map)).toEqual('terrain_slopes = 1\nmap_writing_distance = 14\n');
    expect(fs.existsSync(s.file(SODIUM))).toBe(false);
    expect(fs.existsSync(s.file(IRIS))).toBe(false);
    expect(s.profile.status(s.settings()).canRestore).toBe(false);
    expect(() => s.restore()).toThrow();
  });

  it('survives a restart and restores RAM without overwriting later unrelated preferences', () => {
    const { dir } = sample();
    const restart = () => openLauncher(dir);
    const app = restart();
    const game = app.getInstanceGameDir();
    const options = path.join(game, 'options.txt');
    fs.writeFileSync(options, 'renderDistance:18\nlang:ru_ru\n');
    const old = app.updateSettings({ graphicsAuto: false });
    app.updateSettings({ graphicsPreset: 'low', ramMb: 2048, graphicsAuto: true });
    fs.appendFileSync(options, 'fov:0.6\n');
    const second = restart();
    second.updateSettings({ quickPlayOnLaunch: true });
    expect(second.getGraphicsStatus().canRestore).toBe(true);
    expect(second.restoreGraphics()).toMatchObject({ ramMb: old.ramMb, graphicsPreset: 'balanced', graphicsAuto: false, quickPlayOnLaunch: true });
    expect(fs.readFileSync(options, 'utf8')).toBe('renderDistance:18\nlang:ru_ru\nfov:0.6\n');
  });

  it('refuses missing and ambiguous packs, remembers a choice and accepts unpacked packs', () => {
    const s = sample();
    expect(() => s.apply('shaders')).toThrow(/пакет/);
    expect(fs.existsSync(s.file('options.txt'))).toBe(false);
    s.write('shaderpacks/A.zip', '');
    s.write('shaderpacks/Свет = 2/shaders/test.fsh', '');
    s.write('shaderpacks/invalid/README', '');
    expect(() => s.apply('shaders')).toThrow(/пакет/);
    expect(() => s.apply('shaders', '../invalid.zip')).toThrow();
    s.apply('shaders', 'Свет = 2');
    expect(readActiveShader(s.root)).toBe('Свет = 2');
    s.apply('low');
    expect(readActiveShader(s.root)).toBeNull();
    s.apply('shaders');
    expect(readActiveShader(s.root)).toBe('Свет = 2');
    s.restore();
    expect(readActiveShader(s.root)).toBeNull();
    expect(s.profile.status(s.settings()).selectedShader).toBe('Свет = 2');
  });

  it('keeps a custom Create configuration when the independent switch is turned off', () => {
    const s = sample();
    const original = '[client]\nfanParticleDensity = 0.7 # mine\nfilterItemRenderDistance = 19.0\n[other]\nfanParticleDensity = 1\n';
    s.write(create, original);
    s.write('options.txt', 'renderDistance:15\n');
    s.toggle(true);
    expect(s.read(create)).toContain('0.125 # mine');
    expect(s.read(create)).toContain('fanParticleDensity = 1');
    s.write(flywheel, '[flw_backends]\nlightSmoothness = "FLAT"\n');
    s.launch();
    expect(s.read(flywheel)).toContain('"TRI_LINEAR"');
    s.toggle(false);
    expect(s.read('options.txt')).toBe('renderDistance:15\n');
    expect(s.read(create)).toBe(original);
    expect(s.read(flywheel)).toContain('"FLAT"');
    s.restore();
    expect(s.read(create)).toContain('0.125');
    expect(s.settings().createOptimized).toBe(true);
  });

  it('applies the first preset even if the Create switch came first', () => {
    const s = sample('low');
    s.toggle(true);
    s.write(create, '[client]\nfanParticleDensity = 0.5\n');
    s.launch();
    expect(s.read('options.txt')).toContain('renderDistance:8');
    expect(s.read(create)).toContain('0.125');
  });

  it('repairs only default seed values from a legacy low installation and allows undo', () => {
    const s = sample();
    s.save({ ...s.settings(), graphicsPreset: 'low' });
    s.write(BASELINE_OPT_MARKER, 'preset=low\nappliedAt=2026-11-01\n');
    s.write('options.txt', 'renderDistance:7\n');
    s.write(SODIUM, '{"advanced":{"cpu_render_ahead_limit":1}}');
    s.write(create, '[client]\nfanParticleDensity = 0.5\nfilterItemRenderDistance = 23.0\n');
    s.launch();
    expect(s.read(create)).toContain('fanParticleDensity = 0.25');
    expect(s.read(create)).toContain('filterItemRenderDistance = 23.0');
    expect(s.read('options.txt')).toBe('renderDistance:7\n');
    expect(JSON.parse(s.read(SODIUM)).advanced.cpu_render_ahead_limit).toBe(1);
    s.restore();
    s.launch();
    expect(s.read(create)).toContain('fanParticleDensity = 0.5');
    expect(s.profile.status(s.settings()).canRestore).toBe(false);
  });

  it('cancels pending Create-only writes when the player switches off before the mod starts', () => {
    const s = sample();
    s.write('options.txt', 'renderDistance:17\n');
    s.toggle(true);
    s.toggle(false);
    const original = '[client]\nfanParticleDensity = 0.8\n';
    s.write(create, original);
    s.launch();
    expect(s.read(create)).toBe(original);
  });

  it('isolates undo by instance and rejects links in config paths', () => {
    const s = sample();
    s.apply('low');
    const other = path.join(s.dir, 'other');
    const profile = new GraphicsProfile(other, path.join(s.dir, 'state'), hw, 'balanced');
    expect(profile.status(s.settings()).canRestore).toBe(false);
    fs.mkdirSync(other);
    fs.symlinkSync(path.join(s.root, 'config'), path.join(other, 'config'), 'junction');
    expect(() => profile.prepareForLaunch(s.settings(), s.save)).toThrow(/ссылк/);
    expect(fs.existsSync(path.join(other, 'options.txt'))).toBe(false);
  });

  it('rejects malformed mod files without partially updating earlier files', () => {
    const s = sample();
    s.write('options.txt', 'renderDistance:15\n');
    s.write('config/particlerain/config.json', '{"broken":');
    expect(() => s.apply('quality')).toThrow(/particlerain/);
    expect(s.read('options.txt')).toBe('renderDistance:15\n');
    expect(fs.existsSync(s.file(SODIUM))).toBe(false);
    expect(s.read('config/particlerain/config.json')).toBe('{"broken":');
    expect(s.profile.status(s.settings()).canRestore).toBe(false);
  });

  it('rolls back all files and retains the previous undo when saving settings fails', () => {
    const s = sample();
    s.write('options.txt', 'renderDistance:15\n');
    setActiveShader(s.root, 'Z.zip');
    s.apply('quality');
    const before = ['options.txt', SODIUM, IRIS].map(s.read);
    expect(() => s.profile.apply(s.settings(), { ...s.settings(), graphicsPreset: 'low' }, () => { throw Error('save'); })).toThrow(/save/);
    expect(['options.txt', SODIUM, IRIS].map(s.read)).toEqual(before);
    s.restore();
    expect(s.read('options.txt')).toBe('renderDistance:15\n');
    expect(readActiveShader(s.root)).toBe('Z.zip');
  });
});

describe('automatic selection and diagnostics', () => {
  const recommend = (p: DiagPerformanceSnapshot) => recommendGraphics({ ...hw, fallback: 'balanced', current: 'balanced', perf: p });
  it('enables local FPS adjustment on new and legacy installs and remembers an explicit opt-out', () => {
    const { dir } = sample();
    const fresh = openLauncher(dir);
    expect(fresh.getBootstrapState().settings).toMatchObject({ graphicsAuto: true, btTelemetryAutoSend: false });
    fs.writeFileSync(path.join(dir, 'state', 'settings.json'), JSON.stringify({ graphicsPreset: 'low', ramMb: 2048 }));
    const upgraded = openLauncher(dir);
    expect(upgraded.getBootstrapState().settings).toMatchObject({
      graphicsAuto: true, graphicsPreset: 'low', ramMb: 2048, btTelemetryAutoSend: false,
    });
    upgraded.updateSettings({ graphicsAuto: false });
    const reopened = openLauncher(dir);
    expect(reopened.getBootstrapState().settings.graphicsAuto).toBe(false);
    reopened.updateSettings({ quickPlayOnLaunch: true });
    expect(openLauncher(dir).getBootstrapState().settings.graphicsAuto).toBe(false);
  });

  it('responds to repeated stutters by default even when average FPS is healthy', () => {
    vi.useFakeTimers();
    const s = sample();
    s.launch();
    expect(s.settings()).toMatchObject({ graphicsAuto: true, graphicsPreset: 'balanced' });
    vi.advanceTimersByTime(240_000);
    const data = perf(60);
    data.timeline = data.timeline!.map(point => ({ ...point, onePercentLowFps: 16, stutter100ms: 4 }));
    s.write(PERF_TELEMETRY_FILENAME, JSON.stringify(data));
    s.launch();
    expect(s.settings()).toMatchObject({ graphicsAuto: true, graphicsPreset: 'low', ramMb: 4096 });
    expect(s.read('options.txt')).toContain('renderDistance:8');
    s.restore();
    expect(s.settings()).toMatchObject({ graphicsAuto: true, graphicsPreset: 'balanced' });
  });

  it.each([25, 60])('keeps custom settings at %i FPS when migrating without an auto flag', fps => {
    const s = sample();
    s.save({ ...s.settings(), graphicsPreset: 'custom', ramMb: 3072, graphicsAuto: undefined });
    s.write('options.txt', 'renderDistance:9\n');
    s.write(PERF_TELEMETRY_FILENAME, JSON.stringify(perf(fps)));
    s.launch();
    expect(s.settings()).toMatchObject({ graphicsPreset: 'custom', ramMb: 3072 });
    expect(s.read('options.txt')).toBe('renderDistance:9\n');
  });

  it('uses sustained performance and excludes stale, partial, capped and server-bound minutes', () => {
    expect(recommend(perf()).preset).toBe('low');
    expect(recommend(perf(105)).preset).toBe('quality');
    expect(recommend(perf(105, 2)).preset).toBe('balanced');
    expect(recommend({ ...perf(), totalFrames: 0 }).measured).toBe(false);
    expect(recommend({ ...perf(), capturedAtMs: Date.now() - 8 * 86400_000 }).measured).toBe(false);
    expect(recommend({ ...perf(30), maxFpsLimit: 30 }).preset).toBe('balanced');
    for (const skip of [{ partial: true }, { serverTps: 14 }, { serverMspt: 58 }, { pingMs: 440 }]) {
      const p = perf();
      p.timeline = p.timeline!.map(point => ({ ...point, ...skip }));
      expect(recommend(p).measured).toBe(false);
    }
  });

  it('recovers one level after five smooth minutes with a cooldown against oscillation', () => {
    const params = { ...hw, current: 'low' as const, fallback: 'balanced' as const, perf: perf(60, 5) };
    expect(recommendGraphics(params).preset).toBe('balanced');
    expect(recommendGraphics({ ...params, lastAutomaticMs: Date.now() - 3600000 }).preset).toBe('low');
    expect(recommendGraphics({ ...params, fallback: 'low' }).preset).toBe('low');
    expect(recommendGraphics({ ...params, perf: perf(60, 4) }).preset).toBe('low');
  });

  it('uses a completed session once, only when enabled, and can undo the change', () => {
    vi.useFakeTimers();
    const s = sample();
    s.apply('balanced');
    vi.advanceTimersByTime(240_000);
    s.write(PERF_TELEMETRY_FILENAME, JSON.stringify(perf()));
    s.save({ ...s.settings(), graphicsAuto: false });
    s.launch();
    expect(s.settings().graphicsPreset).toBe('balanced');
    s.save({ ...s.settings(), graphicsAuto: true });
    s.launch();
    expect(s.settings()).toMatchObject({ graphicsPreset: 'low', ramMb: 4096 });
    expect(s.profile.status(s.settings()).lastAdjustment).toContain('32 FPS');
    s.launch();
    expect(s.settings().graphicsPreset).toBe('low');
    s.restore();
    s.launch();
    expect(s.settings()).toMatchObject({ graphicsPreset: 'balanced', ramMb: 6144 });
  });

  it('preserves a player cap and VSync on automatic downshift', () => {
    vi.useFakeTimers();
    const s = sample();
    s.apply('balanced');
    vi.advanceTimersByTime(240_000);
    s.write('options.txt', 'maxFps:30\nenableVsync:true\nrenderDistance:10\n');
    s.write(PERF_TELEMETRY_FILENAME, JSON.stringify({ ...perf(18), maxFpsLimit: 30, vsync: true }));
    s.launch();
    expect(s.settings().graphicsPreset).toBe('low');
    expect(s.read('options.txt')).toContain('maxFps:30');
    expect(s.read('options.txt')).toContain('enableVsync:true');
  });

  it('distinguishes no frames, server lag, VSync, and a 30 FPS cap from CPU pressure', () => {
    const p = perf(30);
    const load = { sampleCount: 5, sysCpuAvgPct: 15, gpuAvgPct: 15, startedAtMs: 100, endedAtMs: 200 } as DiagSystemLoadSnapshot;
    const check = (patch: Partial<DiagPerformanceSnapshot>) => detectBottleneck({
      performance: { ...p, ...patch }, systemLoad: load, hardware: { displayRefreshHz: 30 },
    } as DiagReportPayload);
    expect(check({ totalFrames: 0 }).kind).toBe('unknown');
    expect(check({ maxFpsLimit: 30 }).label).toContain('лимит');
    expect(check({ vsync: true }).label).toContain('лимит');
    expect(check({ timeline: [{ ...p.timeline![0], serverTps: 10 }] }).label).toContain('сервер');
    expect(matchingSystemLoad(p, load)).toBeNull();
    expect(matchingSystemLoad({ ...p, sessionStartedAtMs: 50, capturedAtMs: 90 }, load)).toBeNull();
    expect(matchingSystemLoad({ ...p, sessionStartedAtMs: 120, capturedAtMs: 180 }, load)).toBe(load);
  });

  it('recognizes both Intel Arc names and respects low host RAM and CPU limits', () => {
    for (const name of ['Intel Arc A770 Graphics', 'Intel(R) Arc(TM) A770 Graphics']) {
      const machine = { platform: 'win32' as const, totalRamMb: 16384, cpuCores: 12, gpus: [{ name }] };
      expect(evaluateWeakPcHardware(machine)).toBeNull();
      expect(evaluateWeakPcHardware({ ...machine, cpuCores: 4 })?.recommendedPreset).toBe('economy');
    }
    for (const preset of GRAPHICS_PRESETS) expect(presetMemoryMb(8192, preset)).toBeLessThanOrEqual(3072);
  });
});
