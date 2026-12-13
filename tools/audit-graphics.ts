/**
 * Offline probe for preset transitions. Run from launcher with
 * node --import tsx tools/audit-graphics.ts
 * Only writes to a disposable instance. Does not start Minecraft or measure FPS.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { LauncherOrchestrator } from '../src/main/orchestrator';
import { readActiveShader, setActiveShader } from '../src/main/content/game-content-config';
import assert from 'node:assert/strict';
import { GraphicsProfile } from '../src/main/content/graphics-profile';
import { computeTargetMaxFps, evaluateWeakPcHardware } from '../src/main/content/graphics-presets';
import { GRAPHICS, GRAPHICS_PRESETS, presetFps } from '../src/shared/graphics';
import { createDefaultSettings } from '../src/shared/constants';
import { buildJvmGcArgs } from '../src/main/runtime/xmcl-engine';
import { DEFAULT_PACK_ID, DEFAULT_PROFILE_ID, DEFAULT_SERVER } from '../src/shared/constants';
import { presetMemoryMb } from '../src/shared/memory';
import type { PackManifest } from '../src/shared/types';

const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const seedRoot = path.resolve('pack/seed-once');

const machines = [
  { gb: 8, threads: 4, hz: 60, gpu: 'Intel UHD Graphics 620' },
  { gb: 8, threads: 8, hz: 144, gpu: 'NVIDIA GeForce RTX 3060' },
  { gb: 12, threads: 8, hz: 75, gpu: 'AMD Radeon(TM) Graphics' },
  { gb: 16, threads: 4, hz: 60, gpu: 'Intel HD Graphics 630' },
  { gb: 16, threads: 10, hz: 120, gpu: 'Apple M4' },
  { gb: 32, threads: 16, hz: 165, gpu: 'NVIDIA GeForce RTX 4070' },
];

function fixture(dir: string, rel: string, value: string) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}

function field(dir: string, rel: string, key: string) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8').match(new RegExp('^\\s*' + key + '\\s*[:=]\\s*(.+)$', 'm'))?.[1] ?? null;
}

async function seed(app: LauncherOrchestrator, root: string, game: string) {
  const files = fs.readdirSync(seedRoot, { recursive: true, encoding: 'utf8' })
    .filter(rel => rel.startsWith('config' + path.sep) && fs.statSync(path.join(seedRoot, rel)).isFile())
    .map(rel => {
      const bytes = fs.readFileSync(path.join(seedRoot, rel));
      const sha256 = hash(bytes);
      fs.writeFileSync(path.join(root, 'cache', 'objects', sha256), bytes);
      return { path: rel.split(path.sep).join('/'), size: bytes.length, policy: 'seed-once' as const, sha256, urls: [] };
    });
  const manifest: PackManifest = {
    schema: 1, packId: DEFAULT_PACK_ID, profileId: DEFAULT_PROFILE_ID, instanceId: path.basename(game),
    displayName: 'Offline audit', sequence: 1, version: '1.0.0', minLauncher: '1.0.0', minecraft: '1.21.1',
    loader: { type: 'neoforge', version: '21.1.268' }, javaMajor: 21, authMode: 'ely-online',
    recommendedRamMb: 6144, server: DEFAULT_SERVER, engineLockSha256: hash('test'), engineLockUrls: [],
    userPreserved: [], files,
  };
  await app.syncer.sync(manifest, hash(JSON.stringify(manifest)), game);
}

function state(game: string) {
  const rain = JSON.parse(fs.readFileSync(path.join(game, 'config/particlerain/config.json'), 'utf8'));
  return {
    rd: field(game, 'options.txt', 'renderDistance'),
    rain: rain.perf.particleAmount,
    sound: field(game, 'config/sound_physics_remastered/soundphysics.properties', 'environment_evaluation_ray_count'),
    fan: field(game, 'config/create-client.toml', 'fanParticleDensity'),
    filters: field(game, 'config/create-client.toml', 'filterItemRenderDistance'),
    light: field(game, 'config/lambdynlights.toml', 'mode'),
    map: field(game, 'config/xaero/world-map/profiles/default.cfg', 'map_writing_distance'),
  };
}

async function audit(root: string) {
  function instance(label: string) {
    const dataDir = path.join(root, label);
    const app = new LauncherOrchestrator({
      dataDir, appVersion: '1.3.12', launcherPublicKeyPem: null, packPublicKeyPem: null,
      cipher: { isAvailable: () => false, encrypt: () => { throw Error(); }, decrypt: () => { throw Error(); } },
    });
    return { app, dataDir, game: app.getInstanceGameDir() };
  }

  const rows = [];
  for (const m of machines) {
    const hw = { totalRamMb: m.gb * 1024, cpuThreads: m.threads, displayRefreshHz: m.hz };
    const platform = m.gpu.startsWith('Apple') ? 'darwin' : 'win32';
    const advice = evaluateWeakPcHardware({ platform, totalRamMb: hw.totalRamMb, cpuCores: m.threads, gpus: [{ name: m.gpu }] });
    for (const preset of GRAPHICS_PRESETS) {
      const dir = path.join(root, [m.gb, m.threads, preset].join('-'));
      const ramMb = presetMemoryMb(hw.totalRamMb, preset);
      const args = buildJvmGcArgs({ javaMajor: 21, ramMb, hostTotalRamMb: hw.totalRamMb, hostCpuThreads: hw.cpuThreads });
      const previous = createDefaultSettings(hw.totalRamMb);
      const next = { ...previous, ramMb, graphicsPreset: preset };
      const profile = new GraphicsProfile(dir, path.join(root, 'state'), hw, advice?.recommendedPreset ?? 'balanced');
      if (preset === 'shaders') fixture(dir, 'shaderpacks/Test.zip', '');
      profile.apply(previous, next, () => {});
      assert.equal(Number(field(dir, 'options.txt', 'renderDistance')), GRAPHICS[preset].distance);
      assert.equal(Number(field(dir, 'options.txt', 'maxFps')), presetFps(preset, hw.cpuThreads, hw.displayRefreshHz));
      assert.equal(readActiveShader(dir), preset === 'shaders' ? 'Test.zip' : null);
      const sodium = JSON.parse(fs.readFileSync(path.join(dir, 'config/sodium-options.json'), 'utf8'));
      rows.push({ ram: m.gb, cpu: m.threads, hz: m.hz, gpu: m.gpu, advice: advice?.recommendedPreset ?? null, preset,
        heap: ramMb / 1024, gc: args.gcArgs.find(f => f.includes('UseG1GC') || f.includes('UseZGC')),
        rd: field(dir, 'options.txt', 'renderDistance'), cap: field(dir, 'options.txt', 'maxFps'),
        clouds: field(dir, 'options.txt', 'renderClouds'), entityScale: field(dir, 'options.txt', 'entityDistanceScaling'),
        chunkThreads: sodium.performance.chunk_builder_threads });
    }
  }
  const arc = ['Intel Arc A770 Graphics', 'Intel(R) Arc(TM) A770 Graphics'].map(name => ({
    name,
    advice: evaluateWeakPcHardware({ platform: 'win32', totalRamMb: 16384, cpuCores: 16, gpus: [{ name }] })?.reason ?? null,
  }));
  const fresh = instance('default');
  await seed(fresh.app, fresh.dataDir, fresh.game);
  const normal = new GraphicsProfile(fresh.game, path.join(fresh.dataDir, 'state'), {totalRamMb: 16384, cpuThreads: 8}, 'balanced');
  normal.prepareForLaunch(createDefaultSettings(16384), () => {});
  const defaultPreset = { selected: fresh.app.getBootstrapState().settings.graphicsPreset, ...state(fresh.game) };

  const weak = { totalRamMb: 8192, cpuThreads: 4, displayRefreshHz: 60 };
  const { game, dataDir, app } = instance('before-sync');
  const profile = new GraphicsProfile(game, path.join(dataDir, 'state'), weak, 'economy');
  const prev = createDefaultSettings(8192);
  const settings = { ...prev, graphicsPreset: 'low' as const };
  profile.apply(prev, settings, () => {});
  await seed(app, dataDir, game);
  profile.prepareForLaunch(settings, () => {});

  const before = state(game);
  // Stand-ins for files that are only created after the mods have started.
  fixture(game, 'config/xaero/world-map/profiles/default.cfg', 'biome_blending = false\nterrain_slopes = 0\n');
  fixture(game, 'config/xaero/minimap/profiles/default.cfg', 'minimap_anti_aliasing = false\n');
  profile.prepareForLaunch(settings, () => {});
  const secondLaunch = { ...state(game), slopes: field(game, 'config/xaero/world-map/profiles/default.cfg', 'terrain_slopes') };
  profile.apply(settings, settings, () => {});
  const reapplied = state(game);
  const shaderNoPack = await app.applyGraphicsPreset('shaders');
  const emptyPack = { ok: shaderNoPack.ok, selected: app.getBootstrapState().settings.graphicsPreset, active: readActiveShader(game) };

  for (const pack of ['A.zip', 'Z.zip']) fixture(game, 'shaderpacks/' + pack, '');
  setActiveShader(game, 'Z.zip');
  await app.applyGraphicsPreset('balanced');
  await app.applyGraphicsPreset('shaders');
  const reactivated = readActiveShader(game);
  const inherited = { ...state(game), entityScale: field(game, 'options.txt', 'entityDistanceScaling') };

  const broken = instance('invalid-json');
  fixture(broken.game, 'config/sodium-options.json', '{"auditMarker":42,');
  const patched = await broken.app.applyGraphicsPreset('balanced');
  const brokenFile = path.join(broken.game, 'config/sodium-options.json');
  const markerPreserved = fs.readFileSync(brokenFile, 'utf8').includes('auditMarker');
  fixture(broken.game, 'config/sodium-options.json', '{"advanced":{"cpu_render_ahead_limit":1}}');
  fixture(broken.game, 'options.txt', 'renderDistance:7\n');
  new GraphicsProfile(broken.game, path.join(broken.dataDir, 'state'), weak, 'economy').prepareForLaunch(settings, () => {});
  const rewritten = JSON.parse(fs.readFileSync(brokenFile, 'utf8')).advanced.cpu_render_ahead_limit !== 1;
  assert.equal(defaultPreset.rd, '10');
  assert.deepEqual({ ...before, map: '8' }, reapplied);
  assert.deepEqual(secondLaunch, { ...reapplied, slopes: '0' });
  assert.equal(before.rain, 350);
  assert.equal(before.sound, '12');
  assert.equal(before.fan, '0.25');
  assert.equal(reactivated, 'Z.zip');
  assert.equal(emptyPack.ok, false);
  assert.equal(patched.ok, false);
  assert.equal(markerPreserved, true);
  assert.equal(rewritten, false);
  assert.equal(rows.length, 30);
  console.log(JSON.stringify({ rows, arc, defaultPreset, before, secondLaunch, reapplied, emptyPack,
    inherited, reactivated, invalidJson: { ok: patched.ok, markerPreserved }, rewritten, unknownDisplay: computeTargetMaxFps() }, null, 2));
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'srz-preset-probe-'));
audit(root).finally(() => fs.rmSync(root, { recursive: true, force: true }));
