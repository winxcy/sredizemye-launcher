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
  computeCpuPercentDelta,
  parseDarwinVmStatAvailableMb,
  parseLinuxMemAvailableMb,
  readSavedSystemLoad,
  sanitizeProcessName,
  SYSTEM_LOAD_FILENAME,
  SystemLoadAggregator,
} from '../src/main/diag/system-load-monitor';
import {
  detectBottleneck,
  detectHardwareRedFlags,
  formatBatchDiagSummaryForAi,
  formatDiagReportForAi,
} from '../src/shared/diag-formatter';
import { createDefaultSettings, BUILTIN_USER_PRESERVED } from '../src/shared/constants';
import { isUserPreservedPath } from '../src/main/sync/manifest';
import {
  applyBaselineWeakPcTuningOnce,
  applyDisplayFpsCapOnce,
  applyGraphicsPresetConfigs,
  applyUltraWeakMigrationOnce,
  BASELINE_OPT_MARKER,
  computeTargetMaxFps,
  DISPLAY_FPS_CAP_MARKER,
  evaluateWeakPcHardware,
  healSodiumRenderAheadLimit,
  patchJsonFile,
  patchOptionsTxt,
  patchTomlKeys,
  ULTRA_WEAK_OPT_MARKER,
  XAERO_OPT_MARKER,
} from '../src/main/content/graphics-presets';
import { buildJvmGcArgs } from '../src/main/runtime/xmcl-engine';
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
            gcPauseMs: 438,
            pingMs: 63,
            serverTps: 17.4,
            serverMspt: 57.1,
            serverSamples: 10,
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
    expect(preview.timeline?.[0]).toMatchObject({ serverTps: 17.4, serverMspt: 57.1, gcPauseMs: 438, pingMs: 63 });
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
      meta: { ...report.meta, graphicsDifferences: ['облака', 'частицы'] },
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
    expect(md).toContain('От пресета отличаются облака, частицы');
    expect(md).toContain('3800 | 438 | 63 | 17.4 | 57.1 | 10 |');
    const older = { ...report.performance!, timeline: preview.timeline?.map(pt => ({
      ...pt, serverTps: undefined, serverMspt: undefined, serverSamples: undefined,
    })) };
    expect(formatDiagReportForAi({ ...report, performance: older })).toContain('Данные тиков сервера недоступны');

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

  it('aggregates PC system load samples, parses OS memory, detects all bottleneck types & formats AI output', async () => {
    // 1. CPU delta & process name sanitization
    expect(computeCpuPercentDelta({ idle: 100, total: 200 }, { idle: 120, total: 300 })).toBe(80);
    expect(computeCpuPercentDelta({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBe(-1);
    expect(sanitizeProcessName('C:\\Program Files\\Google\\Chrome\\chrome.exe')).toBe('chrome');
    expect(sanitizeProcessName('/Applications/Discord.app/Contents/MacOS/Discord')).toBe('Discord');
    expect(sanitizeProcessName('   ')).toBe('process');

    // 2. Linux /proc/meminfo & macOS vm_stat parsers
    const linuxMem = parseLinuxMemAvailableMb(
      'MemTotal:       16384000 kB\nMemFree:         1024000 kB\nMemAvailable:    8192000 kB\n',
    );
    expect(linuxMem).toEqual({ totalMb: 16000, freeMb: 8000 });
    const darwinAvail = parseDarwinVmStatAvailableMb(
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 65536.\nPages inactive: 131072.\nPages speculative: 0.\nPages purgeable: 65536.\n',
    );
    expect(darwinAvail).toBe(4096);

    // 3. SystemLoadAggregator rolling timeline & peak/avg calculations
    const agg = new SystemLoadAggregator(1700000000000, 16384);
    for (let i = 0; i < 45; i++) {
      agg.record({
        tsMs: 1700000000000 + i * 15_000,
        sysCpuPct: 40 + (i % 20),
        mcCpuPct: 25 + (i % 10),
        gpuPct: 90,
        gpuTempC: i === 10 ? 91 : 74,
        vramUsedMb: 3200 + i * 10,
        sysRamUsedMb: 12000 + (i === 5 ? 3200 : 0),
        sysRamFreeMb: i === 5 ? 600 : 4384,
        sysRamTotalMb: 16384,
        mcRssMb: 6400,
        topApps: [
          { name: 'chrome', ramMb: 2100 },
          { name: 'discord', ramMb: 650 },
        ],
      });
    }
    const snap = agg.buildSnapshot();
    expect(snap.sampleCount).toBe(45);
    expect(snap.timeline.length).toBe(40); // capped to latest 40 points
    expect(snap.gpuAvgPct).toBe(90);
    expect(snap.gpuTempPeakC).toBe(91);
    expect(snap.vramPeakMb).toBe(3640);
    expect(snap.sysRamMinFreeMb).toBe(600);
    expect(snap.mcRssPeakMb).toBe(6400);
    expect(snap.topBackgroundApps[0]).toEqual({ name: 'chrome', ramMb: 2100 });

    // 4. Persistence & collector/preview integration
    const gameDir = mkTmpDir('srz-sysload-');
    const logsDir = mkTmpDir('srz-sysload-logs-');
    fs.writeFileSync(path.join(gameDir, SYSTEM_LOAD_FILENAME), JSON.stringify(snap), 'utf8');
    const loaded = readSavedSystemLoad(gameDir);
    expect(loaded?.sampleCount).toBe(45);
    expect(loaded?.gpuTempPeakC).toBe(91);

    const settings = { ...createDefaultSettings(16384), ramMb: 4096 };
    const preview = await buildDiagnosticsPreview({
      gameDir,
      settings,
      lastCrash: null,
      account: { type: 'ely', username: 't0nuki' },
      hasServerEndpoint: true,
    });
    expect(preview.hasSystemLoad).toBe(true);
    expect(preview.gpuAvgPct).toBe(90);
    expect(preview.mcRssPeakMb).toBe(6400);

    const logger = new LauncherLogger(logsDir);
    const baseReport = await collectDiagnosticsReport({
      gameDir,
      logger,
      appVersion: '1.3.1',
      settings,
      manifest: null,
      lastCrash: null,
      trigger: 'manual',
      category: 'low-fps',
      note: 'Проверка нагрузки',
    });
    expect(baseReport.systemLoad?.sampleCount).toBe(45);

    // 5. Bottleneck verdicts across all kinds
    const mkReport = (
      loadPatch: Partial<NonNullable<DiagReportPayload['systemLoad']>> | null,
      perfPatch: Partial<NonNullable<DiagReportPayload['performance']>> | null,
    ): DiagReportPayload => ({
      ...baseReport,
      systemLoad: loadPatch
        ? {
            ...snap,
            sysRamPeakPct: 65,
            sysRamMinFreeMb: 4500,
            gpuAvgPct: 50,
            gpuPeakPct: 60,
            sysCpuAvgPct: 45,
            sysCpuPeakPct: 60,
            gpuTempPeakC: 68,
            ...loadPatch,
          }
        : null,
      performance: perfPatch
        ? {
            avgFps: 65,
            onePercentLowFps: 45,
            p99FrameMs: 22,
            stutter100msCount: 0,
            gcPauseMs: 120,
            peakHeapMb: 2500,
            heapMaxMb: 4096,
            gpuRenderer: 'RTX 3060',
            renderDistance: 12,
            shaderPack: 'off',
            dimension: 'minecraft:overworld',
            entityCount: 50,
            particleCount: 100,
            ...perfPatch,
          }
        : null,
    });

    expect(detectBottleneck(mkReport({ sysRamPeakPct: 95, sysRamMinFreeMb: 500 }, { avgFps: 30 })).kind).toBe('ram-swap');
    expect(detectBottleneck(mkReport({}, { gcPauseMs: 2200, avgFps: 40 })).kind).toBe('gc');
    expect(detectBottleneck(mkReport({ gpuAvgPct: 94, gpuPeakPct: 99 }, { avgFps: 35 })).kind).toBe('gpu');
    expect(detectBottleneck(mkReport({ sysCpuAvgPct: 91, sysCpuPeakPct: 98, gpuAvgPct: 40 }, { avgFps: 35 })).kind).toBe('cpu-all-core');
    expect(detectBottleneck(mkReport({ sysCpuAvgPct: 38, gpuAvgPct: 32 }, { avgFps: 28, onePercentLowFps: 14 })).kind).toBe('cpu-render-thread');
    expect(detectBottleneck(mkReport({ sysCpuAvgPct: 45, gpuAvgPct: 55 }, { avgFps: 75 })).kind).toBe('balanced');
    expect(detectBottleneck(mkReport(null, null)).kind).toBe('unknown');

    // 6. Red flags & AI Markdown include systemLoad details + backward compatibility when systemLoad is omitted
    const flags = detectHardwareRedFlags(baseReport);
    expect(flags.some((f) => f.includes('давление на ОЗУ ПК'))).toBe(true);
    expect(flags.some((f) => f.includes('реально занял 6400 МБ'))).toBe(true);
    expect(flags.some((f) => f.includes('Перегрев видеокарты'))).toBe(true);
    expect(flags.some((f) => f.includes('chrome (2100 МБ ОЗУ)'))).toBe(true);

    const aiMd = formatDiagReportForAi(baseReport);
    expect(aiMd).toContain('## Нагрузка на ПК во время игры (System Load)');
    expect(aiMd).toContain('Упор в RAM / свопинг ОС');
    expect(aiMd).toContain('chrome (2100 МБ)');
    expect(aiMd).toContain('| Время | CPU ПК | CPU MC | GPU 3D | VRAM МБ | RAM ПК | MC RSS |');

    const legacyMd = formatDiagReportForAi({ ...baseReport, systemLoad: undefined });
    expect(legacyMd).toContain('Замеры нагрузки ПК отсутствуют');
  });

  it('prefers newest Spark URL from latest.log over stale telemetry sparkUrl', async () => {
    const gameDir = mkTmpDir('srz-spark-prio-');
    const logsDir = mkTmpDir('srz-spark-prio-logs-');
    fs.mkdirSync(path.join(gameDir, 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(gameDir, PERF_TELEMETRY_FILENAME),
      JSON.stringify({ avgFps: 40, sparkUrl: 'https://spark.lucko.me/OldFirst01' }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'logs', 'latest.log'),
      [
        '[22:06:38] [CHAT] https://spark.lucko.me/OldFirst01',
        '[22:09:16] [CHAT] https://spark.lucko.me/NewSecond2',
      ].join('\n'),
      'utf8',
    );

    const logger = new LauncherLogger(logsDir);
    const settings = createDefaultSettings(16384);
    const preview = await buildDiagnosticsPreview({
      gameDir,
      settings,
      lastCrash: null,
      account: { type: 'ely', username: 't0nuki' },
      hasServerEndpoint: true,
    });
    expect(preview.sparkUrl).toBe('https://spark.lucko.me/NewSecond2');

    const report = await collectDiagnosticsReport({
      gameDir,
      logger,
      appVersion: '1.3.2',
      settings,
      manifest: null,
      lastCrash: null,
      trigger: 'manual',
      category: 'stutters',
      note: '',
    });
    expect(report.sparkUrl).toBe('https://spark.lucko.me/NewSecond2');
  });

  it('patches graphics presets, runs one-time baseline tuning safely, and keeps seed-once clear of userPreserved', () => {
    const gameDir = mkTmpDir('srz-preset-opt-');
    fs.mkdirSync(path.join(gameDir, 'config', 'subtle_effects'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'config', 'sound_physics_remastered'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'config', 'particlerain'), { recursive: true });

    // Preserve user keybinds and language when patching options.txt
    fs.writeFileSync(
      path.join(gameDir, 'options.txt'),
      'lang:ru_ru\nkey_key.jump:key.keyboard.space\nenableVsync:true\nrenderDistance:16\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'config', 'subtle_effects', 'entities.toml'),
      'entityUpdateFrequency = 20\n\n[dustClouds]\nplayerRunning = true\nmobRunning = true\n\n[splashes]\nsecondarySplash = true\nsecondarySplashRipples = true\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'config', 'sound_physics_remastered', 'soundphysics.properties'),
      'environment_evaluation_ray_count=32\nenvironment_evaluation_ray_bounces=4\nmax_occlusion_rays=16\nmax_sound_processing_distance=512.0\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'config', 'particlerain', 'config.json'),
      JSON.stringify({ configVersion: 8, perf: { particleAmount: 1500, particleDistance: 16 } }),
      'utf8',
    );

    // 1. Baseline tuning patches mods without touching options.txt, and defers Xaero marker until Xaero configs exist
    expect(applyBaselineWeakPcTuningOnce(gameDir)).toBe(true);
    expect(fs.existsSync(path.join(gameDir, BASELINE_OPT_MARKER))).toBe(true);
    expect(fs.existsSync(path.join(gameDir, XAERO_OPT_MARKER))).toBe(false);
    expect(fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8')).toContain('renderDistance:16');
    expect(fs.readFileSync(path.join(gameDir, 'config', 'subtle_effects', 'entities.toml'), 'utf8')).toContain('mobRunning = true');
    expect(fs.readFileSync(path.join(gameDir, 'config', 'sound_physics_remastered', 'soundphysics.properties'), 'utf8')).toContain('environment_evaluation_ray_count=16');
    expect(JSON.parse(fs.readFileSync(path.join(gameDir, 'config', 'particlerain', 'config.json'), 'utf8')).perf.particleAmount).toBe(800);

    // Second call before Xaero configs exist is a no-op
    expect(applyBaselineWeakPcTuningOnce(gameDir)).toBe(false);

    // Once Xaero creates its profile, next launch patches Xaero once and stamps XAERO_OPT_MARKER
    fs.mkdirSync(path.join(gameDir, 'config', 'xaero', 'world-map', 'profiles'), { recursive: true });
    fs.writeFileSync(
      path.join(gameDir, 'config', 'xaero', 'world-map', 'client.cfg'),
      'update_notifications = true\nmax_loaded_regions = 300\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(gameDir, 'config', 'xaero', 'world-map', 'profiles', 'default.cfg'),
      'biome_blending = true\nmap_writing_distance = -1\n',
      'utf8',
    );
    expect(applyBaselineWeakPcTuningOnce(gameDir)).toBe(true);
    expect(fs.existsSync(path.join(gameDir, XAERO_OPT_MARKER))).toBe(true);
    expect(fs.readFileSync(path.join(gameDir, 'config', 'xaero', 'world-map', 'profiles', 'default.cfg'), 'utf8')).not.toContain('terrain_slopes');
    expect(fs.readFileSync(path.join(gameDir, 'config', 'xaero', 'world-map', 'profiles', 'default.cfg'), 'utf8')).toContain('biome_blending = true');
    expect(applyBaselineWeakPcTuningOnce(gameDir)).toBe(false);

    // 2. Low preset tunes options.txt (keeping keybinds/lang + Fancy visuals) + Sodium + mods
    const lowRes = applyGraphicsPresetConfigs(gameDir, 'low', { totalRamMb: 16384, cpuThreads: 12 });
    expect(lowRes.appliedAreas.length).toBeGreaterThanOrEqual(2);
    const optsAfterLow = fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8');
    expect(optsAfterLow).toContain('lang:ru_ru');
    expect(optsAfterLow).toContain('key_key.jump:key.keyboard.space');
    expect(optsAfterLow).toContain('enableVsync:false');
    expect(optsAfterLow).toContain('renderDistance:8');
    expect(optsAfterLow).toContain('graphicsMode:1');
    expect(optsAfterLow).toContain('entityShadows:true');
    expect(optsAfterLow).toContain('mipmapLevels:4');
    expect(JSON.parse(fs.readFileSync(path.join(gameDir, 'config', 'particlerain', 'config.json'), 'utf8')).perf.particleAmount).toBe(350);
    expect(JSON.parse(fs.readFileSync(path.join(gameDir, 'config', 'sodium-options.json'), 'utf8')).quality.leaves_quality).toBe('DEFAULT');

    // 3. Direct helper edge cases
    expect(patchOptionsTxt(gameDir, { maxFps: '90' }, false)).toBe(true);
    const untouched = fs.readFileSync(path.join(gameDir, 'config', 'subtle_effects', 'entities.toml'), 'utf8');
    expect(untouched).toContain('playerRunning = true');
    expect(untouched).toContain('mobRunning = true');
    fs.writeFileSync(path.join(gameDir, 'config', 'example.toml'), '[section]\nflag = false\n');
    expect(patchTomlKeys(gameDir, ['config', 'example.toml'], [{ section: 'section', key: 'flag', value: 'true' }])).toBe(true);
    expect(patchJsonFile(gameDir, ['config', 'sodium-options.json'], { advanced: { cpu_render_ahead_limit: 1 } })).toBe(true);

    // 4. Verify NO file under pack/seed-once or pack/managed collides with BUILTIN_USER_PRESERVED!
    const seedRoot = path.resolve(__dirname, '..', 'pack', 'seed-once');
    const managedRoot = path.resolve(__dirname, '..', 'pack', 'managed');
    const walk = (dir: string, relBase = ''): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
        else out.push(rel);
      }
      return out;
    };
    const seedFiles = walk(seedRoot);
    expect(seedFiles.length).toBeGreaterThanOrEqual(5);
    for (const rel of seedFiles) {
      expect(isUserPreservedPath(rel, BUILTIN_USER_PRESERVED)).toBe(false);
    }
    const managedFiles = walk(managedRoot);
    expect(managedFiles).toContain('config/moreculling.toml');
    for (const rel of managedFiles) {
      expect(isUserPreservedPath(rel, BUILTIN_USER_PRESERVED)).toBe(false);
    }
  });

  it('auto-detects weak PCs / integrated GPUs accurately without false positives on Apple Silicon or discrete GPUs', () => {
    // 1. t0nuki's exact laptop (Ryzen 5 5500U + AMD Radeon Graphics 512MB + Honor Virtual Display, 16GB RAM)
    const t0nuki = evaluateWeakPcHardware({
      platform: 'win32',
      totalRamMb: 15706,
      cpuCores: 12,
      gpus: [
        { name: 'AMD Radeon(TM) Graphics', vramMb: 512 },
        { name: 'Honor Virtual Display Device' },
      ],
    });
    expect(t0nuki?.recommendedPreset).toBe('low');
    expect(t0nuki?.reason).toContain('Встроенная');
    expect(t0nuki?.gpuName).toBe('AMD Radeon(TM) Graphics');

    // 2. winxcy's exact MacBook (Apple M4 10 cores, 16GB RAM) -> must NOT trigger weak PC
    const winxcy = evaluateWeakPcHardware({
      platform: 'darwin',
      totalRamMb: 16384,
      cpuCores: 10,
      gpus: [{ name: 'Apple M4 (10 cores)' }],
    });
    expect(winxcy).toBeNull();

    // 3. Optimus gaming laptop (Intel UHD + RTX 3060, 16GB RAM) -> must NOT trigger weak PC
    const gamingLaptop = evaluateWeakPcHardware({
      platform: 'win32',
      totalRamMb: 16384,
      cpuCores: 12,
      gpus: [
        { name: 'Intel(R) UHD Graphics', vramMb: 128 },
        { name: 'NVIDIA GeForce RTX 3060 Laptop GPU', vramMb: 6144 },
      ],
    });
    expect(gamingLaptop).toBeNull();

    // 4. 8 GB RAM PC even with GTX 1650 -> triggers low RAM advice
    const lowRamPc = evaluateWeakPcHardware({
      platform: 'win32',
      totalRamMb: 8192,
      cpuCores: 8,
      gpus: [{ name: 'NVIDIA GeForce GTX 1650', vramMb: 4096 }],
    });
    expect(lowRamPc?.recommendedPreset).toBe('economy');
    expect(lowRamPc?.reason).toContain('8 ГБ');

    // 5. Ultra-entry GT 730 office GPU on 16GB RAM -> triggers weak GPU advice
    const gt730 = evaluateWeakPcHardware({
      platform: 'win32',
      totalRamMb: 16384,
      cpuCores: 8,
      gpus: [{ name: 'NVIDIA GeForce GT 730', vramMb: 2048 }],
    });
    expect(gt730?.recommendedPreset).toBe('low');
    expect(gt730?.reason).toContain('Слабая видеокарта');
  });

  it('adapts JVM GC, RAM defaults, and Sodium/Xaero low preset for <=8 GB RAM / <=4-thread CPUs without degrading 16 GB PCs', async () => {
    // 1. Default RAM sizing prevents swapping on 8 GB Windows 11 laptops
    expect(createDefaultSettings(7885).ramMb).toBe(3072);
    expect(createDefaultSettings(12288).ramMb).toBe(4096);
    expect(createDefaultSettings(16384).ramMb).toBe(6144);

    // 2. JVM GC args: Malanq (8 GB RAM, 4 threads, 3 GB heap)
    const malanqGc = buildJvmGcArgs({
      javaMajor: 21,
      ramMb: 3072,
      hostTotalRamMb: 7885,
      hostCpuThreads: 4,
    });
    expect(malanqGc.minMemory).toBe(1024);
    expect(malanqGc.gcArgs).toContain('-XX:+UseG1GC');
    expect(malanqGc.gcArgs).toContain('-XX:G1HeapRegionSize=8M');
    expect(malanqGc.gcArgs).toContain('-XX:G1PeriodicGCInterval=30000');
    expect(malanqGc.gcArgs).toContain('-XX:ParallelGCThreads=2');
    expect(malanqGc.gcArgs).toContain('-XX:ConcGCThreads=1');

    // 3. JVM GC args: t0nuki (16 GB RAM, 12 threads, 4 GB heap)
    const tonukiGc = buildJvmGcArgs({
      javaMajor: 21,
      ramMb: 4096,
      hostTotalRamMb: 15706,
      hostCpuThreads: 12,
    });
    expect(tonukiGc.minMemory).toBe(2048);
    expect(tonukiGc.gcArgs).toContain('-XX:+UseG1GC');
    expect(tonukiGc.gcArgs).toContain('-XX:G1HeapRegionSize=8M');
    expect(tonukiGc.gcArgs).not.toContain('-XX:ConcGCThreads=1');
    expect(tonukiGc.gcArgs).not.toContain('-XX:G1PeriodicGCInterval=30000');

    // 4. JVM GC args: 32 GB RAM / 8 GB heap -> Generational ZGC
    const highEndGc = buildJvmGcArgs({
      javaMajor: 21,
      ramMb: 8192,
      hostTotalRamMb: 32768,
      hostCpuThreads: 16,
    });
    expect(highEndGc.minMemory).toBe(4096);
    expect(highEndGc.gcArgs).toContain('-XX:+UseZGC');
    expect(highEndGc.gcArgs).toContain('-XX:+ZGenerational');

    // 5. User custom GC override is respected
    const customGc = buildJvmGcArgs({
      javaMajor: 21,
      ramMb: 4096,
      hostTotalRamMb: 7885,
      hostCpuThreads: 4,
      userJvmArgs: ['-XX:+UseParallelGC'],
    });
    expect(customGc.gcArgs).toEqual([]);

    // 6. Preset configs: ultra-weak (7885 MB / 4 threads) gets RD 6 + chunk_builder_threads=1 with fast graphics and original map preferences
    const ultraDir = mkTmpDir('srz-ultra-');
    fs.mkdirSync(path.join(ultraDir, 'config', 'xaero', 'world-map', 'profiles'), { recursive: true });
    fs.mkdirSync(path.join(ultraDir, 'config', 'xaero', 'minimap', 'profiles'), { recursive: true });
    fs.writeFileSync(path.join(ultraDir, 'options.txt'), 'renderDistance:8\ngraphicsMode:1\n', 'utf8');
    fs.writeFileSync(
      path.join(ultraDir, 'config', 'xaero', 'world-map', 'profiles', 'default.cfg'),
      'terrain_slopes = 2\nmap_writing_distance = 8\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(ultraDir, 'config', 'xaero', 'minimap', 'profiles', 'default.cfg'),
      'minimap_terrain_slopes = 2\nminimap_anti_aliasing = true\n',
      'utf8',
    );

    expect(applyUltraWeakMigrationOnce(ultraDir, { totalRamMb: 7885, cpuThreads: 4 })).toBe(true);
    expect(fs.existsSync(path.join(ultraDir, ULTRA_WEAK_OPT_MARKER))).toBe(true);
    expect(applyUltraWeakMigrationOnce(ultraDir, { totalRamMb: 7885, cpuThreads: 4 })).toBe(false);

    const ultraOpts = fs.readFileSync(path.join(ultraDir, 'options.txt'), 'utf8');
    expect(ultraOpts).toContain('renderDistance:6');
    expect(ultraOpts).toContain('simulationDistance:5');
    expect(ultraOpts).toContain('graphicsMode:0');
    expect(ultraOpts).toContain('maxFps:40');
    expect(ultraOpts).toContain('mipmapLevels:4');
    const ultraSodium = JSON.parse(fs.readFileSync(path.join(ultraDir, 'config', 'sodium-options.json'), 'utf8'));
    expect(ultraSodium.performance.chunk_builder_threads).toBe(1);
    expect(ultraSodium.advanced.cpu_render_ahead_limit).toBe(2);
    expect(ultraSodium.quality.leaves_quality).toBe('FAST');
    expect(fs.readFileSync(path.join(ultraDir, 'config', 'xaero', 'world-map', 'profiles', 'default.cfg'), 'utf8')).toContain('terrain_slopes = 2');
    expect(fs.readFileSync(path.join(ultraDir, 'config', 'xaero', 'minimap', 'profiles', 'default.cfg'), 'utf8')).toContain('minimap_anti_aliasing = true');

    // healSodiumRenderAheadLimit heals 1 -> 2 and is idempotent
    patchJsonFile(ultraDir, ['config', 'sodium-options.json'], { advanced: { cpu_render_ahead_limit: 1 } });
    expect(healSodiumRenderAheadLimit(ultraDir)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(ultraDir, 'config', 'sodium-options.json'), 'utf8')).advanced.cpu_render_ahead_limit).toBe(2);
    expect(healSodiumRenderAheadLimit(ultraDir)).toBe(false);

    // 8 GB RAM red-flag logic: 3072 MB is optimal (no false low-RAM flag), >=4096 MB flags swapping risk
    const diagLogsDir = mkTmpDir('srz-8gb-logs-');
    const collected8gb = await collectDiagnosticsReport({
      gameDir: ultraDir,
      logger: new LauncherLogger(diagLogsDir),
      appVersion: '1.3.7',
      settings: { ...createDefaultSettings(7885), ramMb: 3072 },
      manifest: null,
      lastCrash: null,
      trigger: 'manual',
      category: 'low-fps',
      note: '',
    });
    const report3gb: DiagReportPayload = {
      ...collected8gb,
      hardware: { ...collected8gb.hardware, ramTotalMb: 7885, ramFreeMb: 2000, ramAllocatedMb: 3072 },
    };
    const flags3gb = detectHardwareRedFlags(report3gb);
    expect(flags3gb.some((f) => f.includes('Выделено мало RAM'))).toBe(false);
    expect(flags3gb.some((f) => f.includes('Выделено слишком много RAM'))).toBe(false);
    const flags5gb = detectHardwareRedFlags({
      ...report3gb,
      hardware: { ...report3gb.hardware, ramAllocatedMb: 5120 },
    });
    expect(flags5gb.some((f) => f.includes('≤8 ГБ ОЗУ'))).toBe(true);

    // Switching back to balanced resets chunk_builder_threads to 0
    applyGraphicsPresetConfigs(ultraDir, 'balanced', { totalRamMb: 7885, cpuThreads: 4 });
    const balSodium = JSON.parse(fs.readFileSync(path.join(ultraDir, 'config', 'sodium-options.json'), 'utf8'));
    expect(balSodium.performance.chunk_builder_threads).toBe(0);

    // 7. 16 GB / 12-thread weak GPU (t0nuki) keeps RD 8 & chunk_builder_threads=0 and does NOT run ultra-weak migration
    const tonukiDir = mkTmpDir('srz-tonuki-');
    expect(applyUltraWeakMigrationOnce(tonukiDir, { totalRamMb: 15706, cpuThreads: 12 })).toBe(false);
    applyGraphicsPresetConfigs(tonukiDir, 'low', { totalRamMb: 15706, cpuThreads: 12 });
    expect(fs.readFileSync(path.join(tonukiDir, 'options.txt'), 'utf8')).toContain('renderDistance:8');
    const tonukiSodium = JSON.parse(fs.readFileSync(path.join(tonukiDir, 'config', 'sodium-options.json'), 'utf8'));
    expect(tonukiSodium.performance.chunk_builder_threads).toBe(0);
  });

  it('auto-caps maxFps from display refresh rate and normalizes multi-hour GC/stutter diagnostics', async () => {
    // 1. computeTargetMaxFps maps common monitor refresh rates to Minecraft 10-FPS slider steps
    expect(computeTargetMaxFps(59)).toBe(60);
    expect(computeTargetMaxFps(59.94)).toBe(60);
    expect(computeTargetMaxFps(60)).toBe(60);
    expect(computeTargetMaxFps(75)).toBe(80);
    expect(computeTargetMaxFps(90)).toBe(90);
    expect(computeTargetMaxFps(119.88)).toBe(120);
    expect(computeTargetMaxFps(120)).toBe(120);
    expect(computeTargetMaxFps(143.98)).toBe(150);
    expect(computeTargetMaxFps(144)).toBe(150);
    expect(computeTargetMaxFps(165)).toBe(170);
    expect(computeTargetMaxFps(240)).toBe(240);
    expect(computeTargetMaxFps(360)).toBe(240);
    expect(computeTargetMaxFps(48)).toBe(60);
    expect(computeTargetMaxFps(undefined)).toBe(120);
    expect(computeTargetMaxFps(0)).toBe(120);

    // Marker is protected from PackSyncer deletion
    expect(isUserPreservedPath(DISPLAY_FPS_CAP_MARKER, BUILTIN_USER_PRESERVED)).toBe(true);

    // 2. Presets apply refresh-rate-matched maxFps
    const dir60 = mkTmpDir('srz-hz60-');
    const res60 = applyGraphicsPresetConfigs(dir60, 'low', {
      totalRamMb: 15706,
      cpuThreads: 12,
      displayRefreshHz: 60,
    });
    expect(res60.maxFps).toBe(60);
    expect(fs.readFileSync(path.join(dir60, 'options.txt'), 'utf8')).toContain('maxFps:60');
    expect(fs.existsSync(path.join(dir60, DISPLAY_FPS_CAP_MARKER))).toBe(true);

    const dir144 = mkTmpDir('srz-hz144-');
    const res144 = applyGraphicsPresetConfigs(dir144, 'balanced', {
      totalRamMb: 16384,
      cpuThreads: 12,
      displayRefreshHz: 144,
    });
    expect(res144.maxFps).toBe(150);
    expect(fs.readFileSync(path.join(dir144, 'options.txt'), 'utf8')).toContain('maxFps:150');

    // 3. One-time migration updates old hardcoded maxFps:120 -> 60 on 60 Hz display without touching RD
    const existingDir = mkTmpDir('srz-fps-mig-');
    fs.writeFileSync(path.join(existingDir, 'options.txt'), 'renderDistance:12\nmaxFps:120\n', 'utf8');
    // Invalid Hz does not write marker so it can retry later
    expect(applyDisplayFpsCapOnce(existingDir, undefined).applied).toBe(false);
    expect(fs.existsSync(path.join(existingDir, DISPLAY_FPS_CAP_MARKER))).toBe(false);
    // Valid 60 Hz updates 120 -> 60 and keeps renderDistance:12
    const mig = applyDisplayFpsCapOnce(existingDir, 60);
    expect(mig).toMatchObject({ applied: true, targetMaxFps: 60, previousMaxFps: 120 });
    const migOpts = fs.readFileSync(path.join(existingDir, 'options.txt'), 'utf8');
    expect(migOpts).toContain('maxFps:60');
    expect(migOpts).toContain('renderDistance:12');
    // Idempotent on subsequent launches
    expect(applyDisplayFpsCapOnce(existingDir, 60).applied).toBe(false);

    // 4. Custom user maxFps (e.g. 80) is preserved by one-time migration
    const customDir = mkTmpDir('srz-fps-custom-');
    fs.writeFileSync(path.join(customDir, 'options.txt'), 'maxFps:80\n', 'utf8');
    expect(applyDisplayFpsCapOnce(customDir, 60).applied).toBe(false);
    expect(fs.readFileSync(path.join(customDir, 'options.txt'), 'utf8')).toContain('maxFps:80');
    expect(fs.existsSync(path.join(customDir, DISPLAY_FPS_CAP_MARKER))).toBe(true);

    // 5. Unlimited (260) on 60 Hz is capped to 60
    const unlimDir = mkTmpDir('srz-fps-unlim-');
    fs.writeFileSync(path.join(unlimDir, 'options.txt'), 'maxFps:260\n', 'utf8');
    expect(applyDisplayFpsCapOnce(unlimDir, 60)).toMatchObject({
      applied: true,
      targetMaxFps: 60,
      previousMaxFps: 260,
    });

    // 6. Diagnostics report records displayRefreshHz and normalizes multi-hour GC & stutter metrics
    const logsDir = mkTmpDir('srz-long-logs-');
    const baseLong = await collectDiagnosticsReport({
      gameDir: existingDir,
      logger: new LauncherLogger(logsDir),
      appVersion: '1.3.8',
      settings: { ...createDefaultSettings(15706), ramMb: 4096, graphicsPreset: 'low' },
      manifest: null,
      lastCrash: null,
      trigger: 'auto-session',
      category: 'other',
      note: '',
      displayRefreshHz: 60,
    });
    expect(baseLong.hardware.displayRefreshHz).toBe(60);

    // 4.5-hour clean t0nuki session: 46.6s total GC over 4.5h (0.28%, 12ms avg) & 41 stutters / 1.4M frames (0.003%)
    const longClean: DiagReportPayload = {
      ...baseLong,
      hardware: {
        ...baseLong.hardware,
        ramTotalMb: 15706,
        ramFreeMb: 9000,
        ramAllocatedMb: 4096,
      },
      systemLoad: {
        schema: 1,
        startedAtMs: 0,
        endedAtMs: 16_488_000,
        durationSec: 16488,
        sampleCount: 966,
        sysCpuAvgPct: 30.9,
        sysCpuPeakPct: 51.4,
        mcCpuAvgPct: 20.9,
        mcCpuPeakPct: 48,
        gpuAvgPct: 86.4,
        gpuPeakPct: 100,
        gpuTempPeakC: 0,
        vramPeakMb: 489,
        sysRamTotalMb: 15706,
        sysRamUsedAvgMb: 9297,
        sysRamUsedPeakMb: 10564,
        sysRamPeakPct: 67.3,
        sysRamMinFreeMb: 5142,
        mcRssAvgMb: 3269,
        mcRssPeakMb: 4371,
        topBackgroundApps: [],
        timeline: [],
      },
      performance: {
        sessionDurationSec: 16464,
        totalFrames: 1_395_036,
        avgFps: 94.7,
        onePercentLowFps: 58.1,
        p99FrameMs: 17.2,
        stutter100msCount: 41,
        stutter250msCount: 9,
        gcPauseCount: 3837,
        gcPauseMs: 46628,
        peakHeapMb: 1868,
        heapMaxMb: 4096,
        gpuRenderer: 'AMD Radeon(TM) Graphics',
        renderDistance: 12,
        shaderPack: 'off',
        dimension: 'minecraft:overworld',
        entityCount: 120,
        particleCount: 150,
      },
    };
    expect(detectBottleneck(longClean).kind).toBe('balanced');
    const cleanFlags = detectHardwareRedFlags(longClean);
    expect(cleanFlags.some((f) => f.includes('пауз GC'))).toBe(false);
    expect(cleanFlags.some((f) => f.includes('статтеры'))).toBe(false);

    const longMd = formatDiagReportForAi(longClean);
    expect(longMd).toContain('Монитор (частота обновления):** 60 Гц');

    // Genuine severe GC thrashing & frequent stutters in a 20-minute session MUST still trigger
    const longBad: DiagReportPayload = {
      ...longClean,
      performance: {
        ...longClean.performance!,
        sessionDurationSec: 1200,
        totalFrames: 45_000,
        avgFps: 37.5,
        gcPauseCount: 240,
        gcPauseMs: 32_000,
        stutter100msCount: 120,
        stutter250msCount: 35,
      },
    };
    expect(detectBottleneck(longBad).kind).toBe('gc');
    const badFlags = detectHardwareRedFlags(longBad);
    expect(badFlags.some((f) => f.includes('пауз GC'))).toBe(true);
    expect(badFlags.some((f) => f.includes('статтеры'))).toBe(true);
  });
});
