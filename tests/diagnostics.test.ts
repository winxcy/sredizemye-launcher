import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import zlib from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { LauncherLogger } from '../src/main/logger';
import {
  analyzeMinecraftLog,
  buildDiagnosticsPreview,
  collectDiagnosticsReport,
  PERF_TELEMETRY_FILENAME,
  redactDiagnosticsText,
} from '../src/main/diag/diagnostics-collector';
import { deriveDiagBaseUrl, uploadDiagnosticsReport } from '../src/main/diag/diag-uploader';
import {
  detectHardwareRedFlags,
  formatBatchDiagSummaryForAi,
  formatDiagReportForAi,
} from '../src/shared/diag-formatter';
import { createDefaultSettings } from '../src/shared/constants';
import type { DiagReportPayload, DiagReportSummary } from '../src/shared/types';
import type { ElyAuthService } from '../src/main/auth/ely-yggdrasil';

const tmpDirs: string[] = [];
function mkTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('BT Diagnostics collector, redaction, AI formatter & uploader', () => {
  it('redacts secrets, tokens, JWTs, and OS usernames in paths', () => {
    const raw = [
      'Launch --accessToken super_secret_ely_token_123456 --username t0nuki',
      'Win path: C:\\Users\\IvanPetrov\\AppData\\Roaming\\SredizemyeLauncher',
      'Win fwd path: C:/Users/IvanPetrov/AppData/Roaming/SredizemyeLauncher/logs/latest.log',
      'Mac path: /Users/ivanpetrov/Library/Application Support/Sredizemye',
      'Linux path: /home/ivan/minecraft/logs/latest.log',
      'Token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      'Custom secret value: MY_LIVE_SECRET_9999',
    ].join('\n');

    const cleaned = redactDiagnosticsText(raw, ['MY_LIVE_SECRET_9999']);
    expect(cleaned).not.toContain('super_secret_ely_token_123456');
    expect(cleaned).not.toContain('IvanPetrov');
    expect(cleaned).not.toContain('ivanpetrov');
    expect(cleaned).not.toContain('/home/ivan/');
    expect(cleaned).not.toContain('eyJhbGciOiJIUzI1Ni');
    expect(cleaned).not.toContain('MY_LIVE_SECRET_9999');
    expect(cleaned).toContain('C:\\Users\\<USER>\\AppData');
    expect(cleaned).toContain('C:/Users/<USER>/AppData');
    expect(cleaned).toContain('/Users/<USER>/Library');
    expect(cleaned).toContain('/home/<USER>/minecraft');
    expect(cleaned).toContain('[REDACTED_JWT]');
  });

  it('analyzes latest.log for counts, deduplicated signatures, timings, and Spark URL', () => {
    const sampleLog = [
      '[12:00:01] [main/INFO]: Loaded 55 mods via NeoForge',
      '[12:00:04] [Render thread/INFO]: Backend library: LWJGL version 3.3.3',
      ...Array.from(
        { length: 30 },
        (_, i) => `[12:01:${String(i).padStart(2, '0')}] [SoundThread/WARN]: [soundphysics] Raycast hit limit at ${i * 10} 64 -20`,
      ),
      '[12:02:00] [Render thread/ERROR]: [SubtleEffects] Failed to spawn particle 42',
      '[12:02:01] [Render thread/ERROR]: [SubtleEffects] Failed to spawn particle 99',
      '[12:02:10] [Render thread/INFO]: [CHAT] [⚡] Profiler results: https://spark.lucko.me/TestFlame99',
    ].join('\n');

    const { logs, sparkUrlFromLog } = analyzeMinecraftLog(sampleLog, '[launcher] started');
    expect(logs.errorCount).toBe(2);
    expect(logs.warnCount).toBe(30);
    expect(sparkUrlFromLog).toBe('https://spark.lucko.me/TestFlame99');
    expect(logs.startupTimings.length).toBeGreaterThanOrEqual(2);
    expect(logs.topSignatures[0]).toMatchObject({ level: 'ERROR', count: 2 });
    expect(logs.topSignatures[1]).toMatchObject({ level: 'WARN', count: 30 });
  });

  it('collects telemetry, filtered options, mod configs, and detects hardware red flags', async () => {
    const gameDir = mkTmpDir('srz-diag-game-');
    const logsDir = mkTmpDir('srz-diag-logs-');
    fs.mkdirSync(path.join(gameDir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'logs'), { recursive: true });

    fs.writeFileSync(
      path.join(gameDir, 'options.txt'),
      ['renderDistance:16', 'simulationDistance:12', 'key_key.jump:key.keyboard.space', 'particles:0'].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'config', 'iris.properties'),
      'enableShaders=true\nshaderPack=ComplementaryUnbound.zip\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, PERF_TELEMETRY_FILENAME),
      JSON.stringify({
        schema: 1,
        avgFps: 24.5,
        onePercentLowFps: 9.8,
        p99FrameMs: 102.0,
        stutter100msCount: 15,
        stutter250msCount: 3,
        gcPauseCount: 12,
        gcPauseMs: 2100,
        heapUsedMb: 3900,
        heapMaxMb: 4096,
        peakHeapMb: 3950,
        gpuRenderer: 'Intel(R) UHD Graphics 630',
        renderDistance: 16,
        shaderPack: 'ComplementaryUnbound.zip',
        shadersEnabled: true,
        dimension: 'minecraft:overworld',
        entityCount: 140,
        particleCount: 820,
        sparkUrl: 'https://spark.lucko.me/PerfCase1',
        timeline: [
          {
            tsMs: 1700000000000,
            avgFps: 24.5,
            onePercentLowFps: 9.8,
            stutter100ms: 5,
            heapUsedMb: 3800,
            entityCount: 140,
            particleCount: 820,
            dimension: 'minecraft:overworld',
          },
        ],
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'logs', 'latest.log'),
      '[12:00:00] [Render thread/INFO]: Loaded 55 mods\n',
      'utf8',
    );

    const logger = new LauncherLogger(logsDir);
    const settings = { ...createDefaultSettings(8192), ramMb: 4096, graphicsPreset: 'low' as const };

    const preview = await buildDiagnosticsPreview({
      gameDir,
      settings,
      lastCrash: null,
      account: { type: 'ely', username: 't0nuki' },
      hasServerEndpoint: true,
    });
    expect(preview.canUpload).toBe(true);
    expect(preview.hasTelemetry).toBe(true);
    expect(preview.avgFps).toBe(24.5);
    expect(preview.sparkUrl).toBe('https://spark.lucko.me/PerfCase1');

    // Verify Spark activity.json fallback when telemetry & log have no spark URL
    const sparkGameDir = mkTmpDir('srz-spark-act-');
    fs.mkdirSync(path.join(sparkGameDir, 'config', 'spark'), { recursive: true });
    fs.writeFileSync(
      path.join(sparkGameDir, 'config', 'spark', 'activity.json'),
      JSON.stringify([
        {
          type: 'Profiler',
          data: { type: 'url', value: 'https://spark.lucko.me/FromActivity99' },
        },
      ]),
      'utf8',
    );
    const sparkPreview = await buildDiagnosticsPreview({
      gameDir: sparkGameDir,
      settings,
      lastCrash: null,
      account: { type: 'ely', username: 't0nuki' },
      hasServerEndpoint: true,
    });
    expect(sparkPreview.sparkUrl).toBe('https://spark.lucko.me/FromActivity99');

    const report = await collectDiagnosticsReport({
      gameDir,
      logger,
      appVersion: '1.3.0',
      settings,
      manifest: null,
      lastCrash: null,
      trigger: 'manual',
      category: 'low-fps',
      note: 'Очень тормозит в лесу',
    });

    // Inject discrete GPU alongside Intel UHD OpenGL renderer to verify integrated-GPU red flag
    const withHybridGpu: DiagReportPayload = {
      ...report,
      hardware: {
        ...report.hardware,
        gpus: [{ name: 'Intel(R) UHD Graphics 630' }, { name: 'NVIDIA GeForce RTX 3060 Laptop GPU' }],
        physicalGpusSummary: 'Intel(R) UHD Graphics 630 + NVIDIA GeForce RTX 3060 Laptop GPU',
      },
    };

    expect(report.configs['options.txt']).toContain('renderDistance:16');
    expect(report.configs['options.txt']).not.toContain('key_key.jump');
    expect(report.sparkUrl).toBe('https://spark.lucko.me/PerfCase1');

    const flags = detectHardwareRedFlags(withHybridGpu);
    expect(flags.some((f) => f.includes('встроенной графике'))).toBe(true);
    expect(flags.some((f) => f.includes('шейдеры Iris'))).toBe(true);
    expect(flags.some((f) => f.includes('пауз GC'))).toBe(true);
    expect(flags.some((f) => f.includes('частиц'))).toBe(true);

    const md = formatDiagReportForAi(withHybridGpu, {
      id: 'diag-test-1234',
      receivedAtMs: 1700000000000,
      username: 't0nuki',
      uuid: '24a4faf3-41b2-47b8-9aed-f61e7d12ee79',
    } as DiagReportSummary);
    expect(md).toContain('# БТ-отчёт производительности СРЕДИЗЕМЬЕ — t0nuki (diag-test-1234)');
    expect(md).toContain('https://spark.lucko.me/PerfCase1');
    expect(md).toContain('1% low: 9.8');

    const batchMd = formatBatchDiagSummaryForAi([
      {
        id: 'diag-1',
        receivedAtMs: 1700000000000,
        username: 't0nuki',
        uuid: '24a4faf3-41b2-47b8-9aed-f61e7d12ee79',
        trigger: 'manual',
        category: 'low-fps',
        note: 'Тормозит',
        appVersion: '1.3.0',
        packVersion: '1.0.21',
        profileId: 'aeronautics-s1',
        platform: 'win32',
        arch: 'x64',
        cpuModel: 'i5-8400',
        cpuCores: 6,
        gpuRenderer: 'Intel UHD 630',
        physicalGpus: 'Intel UHD 630',
        ramTotalMb: 8192,
        ramAllocatedMb: 4096,
        graphicsPreset: 'low',
        shaderPack: 'off',
        avgFps: 24.5,
        onePercentLowFps: 9.8,
        p99FrameMs: 102,
        stutter100msCount: 15,
        gcPauseMs: 2100,
        peakHeapMb: 3950,
        entityCount: 140,
        particleCount: 820,
        renderDistance: 16,
        dimension: 'minecraft:overworld',
        hasCrash: false,
        crashCause: '',
        sparkUrl: 'https://spark.lucko.me/PerfCase1',
        errorCount: 0,
        warnCount: 0,
        sizeBytes: 2048,
      },
    ]);
    expect(batchMd).toContain('| t0nuki |');
    expect(batchMd).toContain('Intel UHD 630');
  });

  it('uploads gzipped report with challenge + Ely.by session auth to /_diag/report', async () => {
    expect(deriveDiagBaseUrl('http://89.248.236.145:27179/')).toBe('http://89.248.236.145:27179');
    expect(deriveDiagBaseUrl('invalid')).toBeNull();

    const issuedChallenge = 'a'.repeat(32);
    let receivedHeaderChallenge = '';
    let receivedUsername = '';
    let receivedDecoded: DiagReportPayload | null = null;

    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/_diag/challenge') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, challenge: issuedChallenge, expiresInSec: 60 }));
        return;
      }
      if (req.method === 'POST' && req.url === '/_diag/report') {
        receivedHeaderChallenge = String(req.headers['x-diag-challenge'] || '');
        receivedUsername = String(req.headers['x-diag-username'] || '');
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.from(c)));
        req.on('end', () => {
          const raw = Buffer.concat(chunks);
          const plain =
            req.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw;
          receivedDecoded = JSON.parse(plain.toString('utf8')) as DiagReportPayload;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              id: 'diag-20261211-000000-abcdef01',
              receivedAtMs: 1700000000000,
              sizeBytes: plain.length,
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address() as { port: number };

    try {
      let joinedServerId = '';
      const fakeAuth = {
        getCurrentAccount: () => ({
          type: 'ely' as const,
          username: 't0nuki',
          uuid: '24a4faf3-41b2-47b8-9aed-f61e7d12ee79',
          skinModel: 'classic' as const,
        }),
        joinMinecraftSessionServer: async (sid: string) => {
          joinedServerId = sid;
          return {
            ok: true,
            username: 't0nuki',
            uuid: '24a4faf3-41b2-47b8-9aed-f61e7d12ee79',
          };
        },
      } as unknown as ElyAuthService;

      const logger = new LauncherLogger();
      const report: DiagReportPayload = {
        schema: 1,
        createdAt: '2026-12-11T00:00:00.000Z',
        trigger: 'manual',
        category: 'stutters',
        note: 'Тестовый отчёт',
        sparkUrl: '',
        meta: {
          appVersion: '1.3.0',
          packVersion: '1.0.21',
          profileId: 'aeronautics-s1',
          instanceId: 'sredizemye-s1-1.21.1',
          minecraft: '1.21.1',
          loader: 'neoforge 21.1.268',
          graphicsPreset: 'low',
          customJvmArgs: '',
          activeShader: 'off',
        },
        hardware: {
          platform: 'win32',
          release: '10.0',
          arch: 'x64',
          cpuModel: 'i5-8400',
          cpuCores: 6,
          cpuSpeedMhz: 2800,
          ramTotalMb: 8192,
          ramFreeMb: 2048,
          ramAllocatedMb: 4096,
          gpus: [],
          primaryGpu: '',
          physicalGpusSummary: '',
        },
        performance: null,
        configs: {},
        crash: { hasCrash: false },
        logs: {
          errorCount: 0,
          warnCount: 0,
          topSignatures: [],
          startupTimings: [],
          mcLatestTail: '',
          launcherTail: '',
        },
      };

      const res = await uploadDiagnosticsReport({
        bluemapUrl: `http://127.0.0.1:${addr.port}/`,
        auth: fakeAuth,
        logger,
        report,
      });

      expect(res.ok).toBe(true);
      expect(res.reportId).toBe('diag-20261211-000000-abcdef01');
      expect(joinedServerId).toBe(issuedChallenge);
      expect(receivedHeaderChallenge).toBe(issuedChallenge);
      expect(receivedUsername).toBe('t0nuki');
      expect((receivedDecoded as DiagReportPayload | null)?.note).toBe('Тестовый отчёт');
    } finally {
      srv.close();
    }
  });
});
