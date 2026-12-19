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
  ...(await original<typeof import('@xmcl/core')>()),
  launch: vi.fn(),
}));

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function start(platform: NodeJS.Platform, withWindowMod: boolean, customJvmArgs?: string) {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srz-window-'));
  roots.push(gameDir);
  const logger = new LauncherLogger();
  const engine = new XmclGameEngine(gameDir, new MirrorNetworkClient(logger), logger);
  const proc = Object.assign(new ChildProcess(), {
    pid: 42,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  vi.mocked(launch).mockResolvedValueOnce(proc);
  const onWindowReady = vi.fn();
  const onStartup = vi.fn();
  const onExit = vi.fn();
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  await engine.launchGame({
    gameDir,
    customJvmArgs,
    javaPath: 'java',
    ramMb: 4096,
    accessToken: '0',
    onWindowReady,
    onStartup,
    onExit,
    account: {
      username: 'Test',
      uuid: '00000000-0000-4000-8000-000000000000',
      skinModel: 'classic',
      type: 'offline',
    },
    resolvedVersion: { id: 'neoforge-21.1.268' } as ResolvedVersion,
    manifest: {
      profileId: 'test',
      javaMajor: 21,
      authMode: 'offline',
      server: { host: 'localhost', port: 25565 },
      loader: { type: 'neoforge', version: '21.1.268' },
      files: withWindowMod ? [{ path: 'mods/sredizemye-window.jar', policy: 'managed' }] : [],
    } as PackManifest,
  });
  return { proc, onWindowReady, onExit, onStartup, logger };
}

const reload =
  '[Render thread/INFO] [minecraft/ReloadableResourceManager]: Reloading ResourceManager: vanilla\r\n';
const shown = '[Render thread/INFO] [sredizemye_window/]: SREDIZEMYE_WINDOW_SHOWN\r\n';

describe('Launcher handoff to the Minecraft window', () => {
  it.each(['win32', 'darwin'] as const)(
    'keeps the launcher visible on %s until first frame, then switches once',
    async (platform) => {
      const { proc, onWindowReady } = await start(platform, true);
      const args = vi.mocked(launch).mock.calls.at(-1)?.[0].extraJVMArgs ?? [];
      expect(args.includes('-Dsredizemye.deferWindow=true')).toBe(platform === 'darwin');
      proc.stdout.write(reload + shown.slice(0, -7));
      expect(onWindowReady).not.toHaveBeenCalled();
      proc.stdout.write(shown.slice(-7));
      expect(onWindowReady).toHaveBeenCalledOnce();
      proc.stdout.write(shown + reload);
      expect(onWindowReady).toHaveBeenCalledOnce();
      proc.emit('close', 0, null);
    },
  );

  it('reports only advancing milestones from complete lines without triggering early handoff', async () => {
    const { proc, onStartup, onWindowReady } = await start('win32', true);
    proc.stdout.write('ModLaun');
    expect(onStartup).not.toHaveBeenCalled();
    proc.stdout.write('cher running: example\nFound mod file example.jar\nFound mod file second.jar\n');
    proc.stderr.write('GL info: example\n');
    proc.stdout.write('Loading mod list\n' + reload + 'Sound engine started\n');
    expect(onStartup.mock.calls.flat()).toEqual([
      'Загружается NeoForge',
      'Загружаются моды',
      'Подготовка графики',
      'Загружаются ресурсы игры',
      'Подготовка окна игры',
    ]);
    expect(onWindowReady).not.toHaveBeenCalled();
    proc.stdout.write(shown);
    expect(onWindowReady).toHaveBeenCalledOnce();
    proc.emit('close', 0, null);
  });

  it('keeps Log4j severity and Cyrillic text when chunks split a character', async () => {
    const { proc, logger } = await start('win32', true);
    const event = Buffer.from(
      '  <log4j:Event logger="example" timestamp="42" level="ERROR" thread="main">\r\n' +
        '    <log4j:Message><![CDATA[Пример --accessToken, hidden_value, test]]></log4j:Message>\r\n' +
        '  </log4j:Event>\r\nPlain text\r\n',
    );
    const split = event.indexOf('Пример') + 1;
    proc.stdout.write(event.subarray(0, split));
    proc.stdout.write(event.subarray(split));
    const game = logger.getRecent().filter((entry) => entry.source === 'minecraft');
    expect(game).toMatchObject([
      { level: 'error', text: '[main/ERROR] [example] Пример --accessToken, [REDACTED], test' },
      { level: 'game', text: 'Plain text' },
    ]);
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

  it.each([
    ['win32', true],
    ['darwin', false],
  ] as const)('respects manual driver settings on %s', async (platform, waitsForFrame) => {
    const property = '-Dsredizemye.deferWindow=false';
    const { proc, onWindowReady } = await start(platform, true, property);
    const args = vi.mocked(launch).mock.calls.at(-1)?.[0].extraJVMArgs ?? [];
    expect(args.filter((arg) => arg.startsWith('-Dsredizemye.deferWindow'))).toEqual([property]);
    proc.stdout.write(reload);
    expect(onWindowReady).toHaveBeenCalledTimes(waitsForFrame ? 0 : 1);
    proc.stdout.write(shown);
    expect(onWindowReady).toHaveBeenCalledOnce();
    proc.emit('close', 0, null);
  });

  it.each([
    ['win32', false],
    ['darwin', false],
    ['linux', true],
  ] as const)('retains XMCL readiness for %s with window mod = %s', async (platform, withMod) => {
    const { proc, onWindowReady } = await start(platform, withMod);
    expect(vi.mocked(launch).mock.calls.at(-1)?.[0].extraJVMArgs).not.toContain(
      '-Dsredizemye.deferWindow=true',
    );
    proc.stdout.write(reload);
    expect(onWindowReady).toHaveBeenCalledOnce();
    proc.emit('close', 0, null);
  });
});
