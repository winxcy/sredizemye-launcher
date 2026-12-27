import { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedVersion } from '@xmcl/core';
import type { InstallFile } from '@xmcl/installer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownloadRate } from '../src/shared/download-rate';
import { LauncherLogger } from '../src/main/logger';
import { LauncherOrchestrator } from '../src/main/orchestrator';
import { findMissingFiles } from '../src/main/runtime/xmcl-engine';
import { type FetchedPackBundle, LauncherUpdateRequiredError, ManifestSecurityError } from '../src/main/sync/manifest';
import * as network from '../src/main/network/server-ping';
import { DEFAULT_SERVER, isAdminAccount, isVoiceBridgeAllowedAccount } from '../src/shared/constants';
import { packForSession } from '../src/main/sync/replay-mod';
import { isFreshPing, isServerFull } from '../src/shared/friends';
import type { LaunchProgress } from '../src/shared/types';

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0)) fn();
});

function launcher() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srz-session-'));
  const app = new LauncherOrchestrator({
    dataDir,
    appVersion: 'test',
    launcherPublicKeyPem: null,
    packPublicKeyPem: null,
    cipher: {
      isAvailable: () => false,
      encrypt: () => {
        throw Error();
      },
      decrypt: () => {
        throw Error();
      },
    },
  });
  cleanup.push(() => {
    app.stopBackgroundPolling();
    app.logger.flushSync();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return app;
}

function prepare(app: LauncherOrchestrator) {
  const server = { ...DEFAULT_SERVER, host: 'play.example.org', port: 12345 };
  const bundle = {
    channel: {},
    profileRef: { manifestSha256: 'a'.repeat(64) },
    engineLock: {},
    manifest: {
      server,
      instanceId: 'test',
      profileId: 'demo',
      minecraft: '1.21.1',
      javaMajor: 21,
      loader: { type: 'neoforge', version: '21.1.268' },
      authMode: 'ely-online',
      files: [],
      version: '1.0.0',
    },
    fromCache: false,
    sourceLabel: 'test',
  } as unknown as FetchedPackBundle;
  app.loginOffline('TestPlayer');
  app.updateSettings({ graphicsAuto: false });
  fs.writeFileSync(path.join(app.getInstanceGameDir('test'), 'options.txt'), '');
  vi.spyOn(app.systemLoadMonitor, 'start').mockImplementation(() => {});
  vi.spyOn(app.javaManager, 'ensureJava').mockResolvedValue({
    executable: 'java',
    major: 21,
    arch: 'arm64',
    rawVersion: '21',
  });
  vi.spyOn(app.gameEngine, 'ensureMinecraftAndLoader').mockResolvedValue({ id: 'test' } as ResolvedVersion);
  vi.spyOn(app.manifestService, 'fetchPackBundle').mockResolvedValue(bundle);
  vi.spyOn(app.syncer, 'sync').mockResolvedValue({
    syncedFiles: 0,
    downloadedFiles: 0,
    removedFiles: 0,
    displacedMods: [],
  });
  const proc = new ChildProcess();
  const launch = vi.spyOn(app.gameEngine, 'launchGame').mockResolvedValue(proc);
  return { launch, proc, bundle };
}

describe('Replay Mod for the two Ely.by players', () => {
  const winxcy = { username: 'winxcy', uuid: 'd859c12d-e361-4242-92c8-c870c010eb02', type: 'ely', skinModel: 'classic' } as const;
  const t0nuki = { ...winxcy, username: 't0nuki', uuid: '24A4FAF341B247B89AEDF61E7D12EE79' };
  const player = { ...winxcy, uuid: '12345678-1234-4321-8123-123456789abc' };
  const valid = { status: 'valid', account: t0nuki, accessToken: 'test' } as const;

  it('requires a live session, the correct UUID and a compatible pack without granting extra privileges', () => {
    const { bundle } = prepare(launcher());
    const manifest = { ...bundle.manifest, packId: 'sredizemye-pack' };
    const [mod] = packForSession(manifest, valid).files;
    expect(mod.path).toMatch(/^mods\/replaymod-.*\.jar$/);
    expect(mod.policy).toBe('managed');
    expect(mod.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(packForSession(manifest, { ...valid, account: winxcy }).files).toEqual([mod]);
    expect(isAdminAccount(t0nuki)).toBe(false);
    expect(isVoiceBridgeAllowedAccount(t0nuki)).toBe(false);
    expect(manifest.files).toEqual([]);
    expect(packForSession(manifest, { ...valid, account: player }).files).toEqual([]);
    expect(packForSession(manifest, { ...valid, status: 'offline-cached' }).files).toEqual([]);
    expect(packForSession(manifest, { status: 'offline-account', account: { ...winxcy, type: 'offline' } }).files).toEqual([]);
    expect(packForSession({ ...manifest, minecraft: '1.21.4' }, valid).files).toEqual([]);
    expect(packForSession({ ...manifest, loader: { type: 'fabric', version: '0.16' } }, valid).files).toEqual([]);
    const duplicate = { ...manifest, files: [mod, { ...mod, path: 'mods/copy.jar' }] };
    expect(packForSession(duplicate, valid).files).toEqual([mod]);
    expect(packForSession(duplicate, { ...valid, account: player }).files).toEqual([]);
  });

  it('removes the managed jar on account switch before launch, preserving recordings and the public update list', async () => {
    const app = launcher();
    const { launch, bundle } = prepare(app);
    bundle.manifest.packId = 'sredizemye-pack';
    const game = app.getInstanceGameDir(bundle.manifest.instanceId);
    vi.mocked(app.syncer.sync).mockRestore();
    const download = vi.spyOn(app.net, 'downloadFile').mockImplementation(async opts => {
      fs.writeFileSync(opts.destPath, 'test jar');
      return { sourceLabel: 'test', sha256: opts.expectedSha256!, size: opts.expectedSize! };
    });
    app.tokenStore.saveNewAccount(t0nuki, 'test');
    vi.spyOn(app.auth, 'ensureSessionForLaunch').mockResolvedValueOnce(valid);
    expect(await app.repairPack()).toEqual({ ok: true });
    const [jar] = fs.readdirSync(path.join(game, 'mods'));
    expect(jar).toMatch(/^replaymod-/);
    expect(download).toHaveBeenCalledOnce();
    expect(bundle.manifest.files).toEqual([]);
    vi.spyOn(app.updater, 'checkForUpdate').mockResolvedValue({ available: false, currentVersion:'1', latestVersion:'1' });
    expect((await app.checkForUpdates()).updateDiff?.available).toBe(false);
    const recordings = path.join(game, 'replay_recordings');
    fs.mkdirSync(recordings);
    fs.writeFileSync(path.join(recordings, 'demo.mcpr'), 'saved');
    expect(app.loginOffline('t0nuki').ok).toBe(true);
    app.updateSettings({ verifyBeforeLaunch: false });
    expect(await app.play()).toEqual({ ok: true });
    expect(launch.mock.calls[0][0].manifest.files).toEqual([]);
    expect(fs.readdirSync(path.join(game, 'mods'))).toEqual([]);
    expect(download).toHaveBeenCalledOnce();
    expect(fs.readFileSync(path.join(recordings, 'demo.mcpr'), 'utf8')).toBe('saved');
    launch.mock.calls[0][0].onExit?.({ code: 0, signal: null });
  });
});

describe('The launcher owns one game session', () => {
  it.each([
    [true, 'menu', undefined],
    [false, 'server', 'play.example.org:12345'],
    [true, undefined, 'play.example.org:12345'],
    [false, undefined, undefined],
  ] as const)(
    'uses saved quick play %s and override %s only for this launch',
    async (saved, destination, expected) => {
      const app = launcher();
      const { launch } = prepare(app);
      app.updateSettings({ quickPlayOnLaunch: saved });
      const progress: LaunchProgress[] = [];
      app.onProgress((p) => progress.push(p));
      expect(await app.play({ destination })).toEqual({ ok: true });
      const params = launch.mock.calls[0][0];
      expect(params.quickPlayMultiplayer).toBe(expected);
      expect(app.getBootstrapState().settings.quickPlayOnLaunch).toBe(saved);
      expect(app.getBootstrapState().isGameWindowReady).toBe(false);
      params.onStartup?.('Подготовка графики');
      expect(app.getBootstrapState().progress.detail).toBe('Подготовка графики');
      params.onWindowReady?.();
      expect(app.getBootstrapState().isGameWindowReady).toBe(true);
      expect(new Set(progress.map((p) => p.startedAt)).size).toBe(1);
      expect(await app.play()).toMatchObject({ ok: false });
      params.onExit?.({ code: 0, signal: null });
      expect(app.getBootstrapState().progress).toEqual({
        stage: 'idle',
        percent: 0,
        message: 'Готов к запуску',
      });
    },
  );

  it('does not lock Play when content preparation fails', async () => {
    const app = launcher();
    vi.spyOn(app.content, 'abortAndWaitAllInstalls').mockRejectedValueOnce(Error('disk'));
    expect(await app.play()).toMatchObject({ ok: false, error: 'disk' });
    expect(app.getBootstrapState().progress.stage).toBe('error');
    expect((await app.play()).error).toContain('Ely.by');
  });

  it('cancels before authentication and shows a single cancellation', async () => {
    const app = launcher();
    let release!: () => void;
    vi.spyOn(app.content, 'abortAndWaitAllInstalls').mockReturnValue(
      new Promise<void>((r) => {
        release = r;
      }),
    );
    const auth = vi.spyOn(app.auth, 'ensureSessionForLaunch');
    const updates: LaunchProgress[] = [];
    app.onProgress((p) => updates.push(p));
    const first = app.play();
    await app.cancelLaunch();
    await app.cancelLaunch();
    release();
    expect(await first).toMatchObject({ cancelled: true });
    expect(auth).not.toHaveBeenCalled();
    expect(updates.filter((p) => p.message.startsWith('Отменяем'))).toHaveLength(1);
    expect(updates.at(-1)?.stage).toBe('idle');
  });

  it('allows a second attempt when the OS refused to signal Minecraft', async () => {
    const app = launcher();
    const { proc, launch } = prepare(app);
    const kill = vi.spyOn(proc, 'kill').mockReturnValueOnce(false).mockReturnValue(true);
    expect((await app.play()).ok).toBe(true);
    const params = launch.mock.calls[0][0];
    params.onWindowReady?.();
    await expect(app.killGame()).rejects.toThrow();
    expect(app.getBootstrapState().progress.stopping).toBeUndefined();
    await app.killGame();
    await app.killGame();
    expect(kill).toHaveBeenCalledTimes(2);
    expect(app.getBootstrapState().progress.stopping).toBe(true);
    params.onExit?.({ code: null, signal: 'SIGTERM' });
    expect(app.getBootstrapState().lastCrash).toBeNull();
    expect(app.getBootstrapState().progress.stage).toBe('idle');
  });

  it.skipIf(process.platform === 'win32')(
    'escalates only a still-running JVM, even after SIGTERM was sent',
    async () => {
      const app = launcher();
      const { proc, launch } = prepare(app);
      const kill = vi.spyOn(proc, 'kill').mockReturnValue(true);
      expect((await app.play()).ok).toBe(true);
      const params = launch.mock.calls[0][0];
      vi.useFakeTimers();
      await app.killGame();
      Object.assign(proc, { killed: true });
      params.onWindowReady?.();
      expect(app.getBootstrapState().isGameWindowReady).toBe(false);
      vi.advanceTimersByTime(3999);
      expect(kill.mock.calls).toEqual([['SIGTERM']]);
      vi.advanceTimersByTime(1);
      expect(kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
      params.onExit?.({ code: null, signal: 'SIGKILL' });
      expect(app.getBootstrapState().lastCrash).toBeNull();
    },
  );

  it('does not spawn Java when repairing', async () => {
    const app = launcher();
    const { launch } = prepare(app);
    const updates: LaunchProgress[] = [];
    app.onProgress((p) => updates.push(p));
    expect(await app.repairPack()).toEqual({ ok: true });
    expect(updates[0].repair).toBe(true);
    expect(updates.at(-1)?.repair).toBeUndefined();
    expect(launch).not.toHaveBeenCalled();
  });

  it('shares in-flight probes without sending the whole bootstrap for each ping', async () => {
    const app = launcher();
    const result = { online: true, playersMax: 25, playersOnline: 1, checkedAt: new Date().toISOString() };
    const ping = vi.spyOn(network, 'pingMinecraftServer').mockResolvedValue(result);
    const notify = vi.fn();
    app.onStateChanged(notify);
    expect(await Promise.all([app.pingServer(), app.pingServer()])).toEqual([result, result]);
    expect(app.getBootstrapState().serverPing).toEqual(result);
    expect(notify).not.toHaveBeenCalled();
    expect(ping).toHaveBeenCalledOnce();
    await app.pingServer();
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it('never reuses an online friend list across logins or resolves an old ping for a different account',async()=>{
    const app=launcher();
    app.loginOffline('One');
    const friend='f'.repeat(32);
    vi.spyOn(app,'getFriends').mockReturnValue({updatedAt:1,friends:[{name:'PrivateFriend',uuid:friend,badge:''}]});
    const data={online:true,playersMax:20,playersOnline:1,checkedAt:new Date().toISOString(),sampleIds:[friend]};
    const ping=vi.spyOn(network,'pingMinecraftServer').mockResolvedValue(data);
    const first=await app.pingServer();
    expect(first.friendsOnline?.[0].name).toBe('PrivateFriend');
    expect(first).not.toHaveProperty('sampleIds');
    let release!:()=>void;
    ping.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve(data);}));
    const pending=app.pingServer();
    await app.logout();
    expect(app.getBootstrapState().serverPing).toBeNull();
    app.loginOffline('Two');
    release();
    expect(await pending).not.toHaveProperty('friendsOnline');
    expect(app.getBootstrapState().serverPing).toBeNull();
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it('shows a verified pack without waiting for the independent launcher check', async () => {
    const app = launcher();
    prepare(app);
    let finish!: () => void;
    vi.spyOn(app.updater, 'checkForUpdate').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ available: true, currentVersion: '1.0.0', latestVersion: '1.1.0' });
        }),
    );
    const states: string[] = [];
    app.onStateChanged((s) =>
      states.push([s.activeManifest?.profileId, s.launcherUpdate?.latestVersion].join('/')),
    );
    const pending = app.checkForUpdates();
    await Promise.resolve();
    expect(states).toEqual(['demo/']);
    finish();
    await pending;
    expect(states).toEqual(['demo/', 'demo/1.1.0']);
  });

  it('distinguishes an incompatible launcher, a rejected manifest and a network failure', async () => {
    const app = launcher();
    prepare(app);
    vi.spyOn(app.updater, 'checkForUpdate').mockResolvedValue({ available: false, currentVersion:'1.8.0', latestVersion:'1.8.0' });
    vi.mocked(app.manifestService.fetchPackBundle)
      .mockRejectedValueOnce(new LauncherUpdateRequiredError('upgrade', '1.8.1', '1.8.0'))
      .mockRejectedValueOnce(new ManifestSecurityError('verification'))
      .mockRejectedValueOnce(new Error('network'));
    expect(await app.checkForUpdates()).toMatchObject({ packProblem:'launcher-required', offlineModeBanner:'upgrade' });
    expect(await app.checkForUpdates()).toMatchObject({ packProblem:'verification', offlineModeBanner:'verification' });
    expect((await app.checkForUpdates()).packProblem).toBeUndefined();
    const ok = await app.checkForUpdates();
    expect(ok.packProblem).toBeUndefined();
    expect(ok.offlineModeBanner).toBeNull();
  });

  it('ignores check results from a previous mirror selection', async () => {
    const app = launcher();
    prepare(app);
    vi.spyOn(app.updater, 'checkForUpdate').mockResolvedValue({
      available: true,
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
    });
    const pending = app.checkForUpdates();
    app.updateSettings({ mirrorMode: 'official' });
    await pending;
    expect(app.getBootstrapState().activeManifest).toBeNull();
    expect(app.getBootstrapState().launcherUpdate).toBeNull();
  });

  it('coalesces only overlapping update checks', async () => {
    const app = launcher();
    const pack = vi.spyOn(app.manifestService, 'fetchPackBundle').mockRejectedValue(Error('offline'));
    const update = vi.spyOn(app.updater, 'checkForUpdate').mockRejectedValue(Error('offline'));
    await Promise.all([app.checkForUpdates(), app.checkForUpdates()]);
    expect(pack).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
    await app.checkForUpdates();
    expect(pack).toHaveBeenCalledTimes(2);
  });

  it('validates the low-effects preference', () => {
    const app = launcher();
    expect(app.updateSettings({ reduceEffects: true }).reduceEffects).toBe(true);
    expect(() => app.updateSettings({ reduceEffects: 1 as unknown as boolean })).toThrow();
  });
});

describe('Transfers', () => {
  it('waits for enough data to show a speed and drops stale speed after a pause', () => {
    const rate = new DownloadRate(0);
    expect(rate.record(1000, 200)).toBeUndefined();
    expect(rate.record(7000, 800)).toBe(10_000);
    expect(rate.record(3000, 7000)).toBeUndefined();
    expect(rate.record(1500, 8000)).toBe(1500);
  });

  it('tracks a large file in-flight and accounts for mirrors restarting a transfer', async () => {
    const app = launcher();
    const updates: LaunchProgress[] = [];
    const runtime = app.gameEngine['createMirroredRuntime'](
      'installing-minecraft',
      'Assets',
      undefined,
      (update) => updates.push(update),
    );
    const download = vi.spyOn(app.net, 'downloadFile').mockImplementation(async ({ onProgress }) => {
      onProgress?.(800, 1000, 'A', 800);
      onProgress?.(200, 1000, 'B', 200);
      onProgress?.(1000, 1000, 'B', 800);
      return { sourceLabel: 'B', size: 1000, sha256: 'x' };
    });
    const file = { path: 'asset.jar', urls: ['https://example.org/asset.jar'], size: 1000 } as InstallFile;
    await runtime.download([file, file]);
    expect(download).toHaveBeenCalledOnce();
    expect(updates.map((p) => p.percent)).toEqual([80, 20, 99, 100]);
    expect(updates.map((p) => p.bytesDownloaded)).toEqual([800, 200, 1000, 1000]);
    expect(updates[1].source).toBe('B');
  });
});

describe('Bounded background work', () => {
  it('sends only new, redacted lines and survives ring compaction and pauses', () => {
    const logger = new LauncherLogger();
    logger.setSecret('example', 'sample-private-value');
    for (let i = 0; i < 1850; i++) logger.info('test', String(i));
    const snapshot = logger.readSince();
    expect(snapshot.entries).toHaveLength(500);
    expect(snapshot.entries[0].text).toBe('1350');
    expect(logger.readSince(snapshot.cursor).entries).toHaveLength(0);
    logger.game('test sample-private-value');
    const next = logger.readSince(snapshot.cursor);
    expect(next.entries).toHaveLength(1);
    expect(next.entries[0].text).not.toContain('sample-private-value');
    expect(logger.readSince(-1).entries).toHaveLength(500);
  });

  it('preserves manifest order and limits concurrent disk checks', async () => {
    let current = 0,
      peak = 0;
    const files = Array.from({ length: 35 }, (_, i) => ({ path: String(i), urls: [] }) as InstallFile);
    const missing = await findMissingFiles(files, async (f) => {
      peak = Math.max(peak, ++current);
      await Promise.resolve();
      current--;
      return Number(f.path) % 2 === 0;
    });
    expect(peak).toBe(8);
    expect(missing).toEqual(files.filter((_, i) => i % 2));
  });

  it('stops a cancelled runtime search before probing or downloading Java', async () => {
    const app = launcher();
    const abort = new AbortController();
    abort.abort();
    await expect(app.javaManager.ensureJava(21, null, { signal: abort.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('stops scheduling disk checks after cancellation', async () => {
    const controller = new AbortController();
    const check = vi.fn(async () => {
      controller.abort();
      return true;
    });
    await expect(findMissingFiles(Array(100).fill({}), check, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(check.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it('expires the sample and only considers a known positive capacity full', () => {
    const ping = { online: true, playersOnline: 25, playersMax: 25, checkedAt: new Date(0).toISOString() };
    expect(isFreshPing(ping, 44_999)).toBe(true);
    expect(isFreshPing(ping, 45_000)).toBe(false);
    expect(isServerFull(ping)).toBe(true);
    expect(isServerFull({ ...ping, playersMax: 0 })).toBe(false);
    expect(isServerFull({ ...ping, playerCountKnown: false })).toBe(false);
  });
});
