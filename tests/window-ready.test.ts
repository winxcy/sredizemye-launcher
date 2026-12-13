import { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { launch, type ResolvedVersion } from '@xmcl/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LauncherLogger } from '../src/main/logger';
import { XmclGameEngine } from '../src/main/runtime/xmcl-engine';
import { MirrorNetworkClient } from '../src/main/sync/mirror-net';
import type { PackManifest } from '../src/shared/types';

// Keep XMCL's real stdout watcher. Only replace the JVM process.
vi.mock('@xmcl/core', async (original) => ({
  ...await original<typeof import('@xmcl/core')>(),
  launch: vi.fn(),
}));

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function start(platform: NodeJS.Platform, withWindowMod: boolean) {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srz-window-'));
  roots.push(gameDir);
  const logger = new LauncherLogger();
  const engine = new XmclGameEngine(gameDir, new MirrorNetworkClient(logger), logger);
  const proc = Object.assign(new ChildProcess(), { pid: 42, stdout: new PassThrough(), stderr: new PassThrough() });
  vi.mocked(launch).mockResolvedValueOnce(proc);
  const onWindowReady = vi.fn();
  const onExit = vi.fn();
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  await engine.launchGame({
    gameDir, javaPath: 'java', ramMb: 4096, accessToken: '0', onWindowReady, onExit,
    account: { username: 'Test', uuid: '00000000-0000-4000-8000-000000000000', skinModel: 'classic', type: 'offline' },
    resolvedVersion: { id: 'neoforge-21.1.268' } as ResolvedVersion,
    manifest: {
      profileId: 'test', javaMajor: 21, authMode: 'offline', server: { host: 'localhost', port: 25565 },
      loader: { type: 'neoforge', version: '21.1.268' },
      files: withWindowMod ? [{ path: 'mods/sredizemye-window.jar', policy: 'managed' }] : [],
    } as PackManifest,
  });
  return { proc, onWindowReady, onExit };
}

const reload = '[Render thread/INFO] [minecraft/ReloadableResourceManager]: Reloading ResourceManager: vanilla\r\n';
const shown = '[Render thread/INFO] [sredizemye_window/]: SREDIZEMYE_WINDOW_SHOWN\r\n';

describe('Launcher handoff to the Minecraft window', () => {
  it('keeps the Windows launcher visible through resource reload, then switches exactly once', async () => {
    const { proc, onWindowReady } = await start('win32', true);
    proc.stdout.write(reload + shown.slice(0, -7));
    expect(onWindowReady).not.toHaveBeenCalled();
    proc.stdout.write(shown.slice(-7));
    expect(onWindowReady).toHaveBeenCalledOnce();
    proc.stdout.write(shown + reload);
    expect(onWindowReady).toHaveBeenCalledOnce();
    proc.emit('close', 0, null);
  });

  it('ignores pending output after a startup crash', async () => {
    const { proc, onWindowReady, onExit } = await start('win32', true);
    proc.stdout.write(reload);
    Object.assign(proc, { exitCode: 1 });
    proc.emit('exit', 1, null);
    proc.stdout.write(shown);
    proc.emit('close', 1, null);
    expect(onWindowReady).not.toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it.each([['win32', false], ['darwin', true], ['linux', true]] as const)(
    'retains XMCL readiness for %s with window mod = %s', async (platform, withMod) => {
      const { proc, onWindowReady } = await start(platform, withMod);
      proc.stdout.write(reload);
      expect(onWindowReady).toHaveBeenCalledOnce();
      proc.emit('close', 0, null);
    },
  );
});
