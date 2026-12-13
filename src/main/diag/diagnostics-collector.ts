import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import type {
  CrashDiagnosis,
  DiagCrashSnapshot,
  DiagHardwareGpu,
  DiagHardwareInfo,
  DiagLogSignature,
  DiagLogsSnapshot,
  DiagPerformanceSnapshot,
  DiagPreviewInfo,
  DiagReportCategory,
  DiagReportPayload,
  DiagReportTrigger,
  DiagSystemLoadSnapshot,
  LauncherSettings,
  PackManifest,
} from '../../shared/types';
import { redactSecrets, type LauncherLogger } from '../logger';
import { readActiveShader } from '../content/game-content-config';
import { readSavedSystemLoad } from './system-load-monitor';

export const PERF_TELEMETRY_FILENAME = 'sredizemye-perf-telemetry.json';
const SPARK_URL_RE = /https:\/\/spark\.lucko\.me\/[A-Za-z0-9_-]{4,64}/g;
const MAX_LATEST_LOG_SCAN_BYTES = 1024 * 1024; // scan up to last 1 MiB of latest.log
const MAX_MC_TAIL_CHARS = 90_000;
const MAX_LAUNCHER_TAIL_CHARS = 24_000;
const MAX_CRASH_TEXT_CHARS = 36_000;
const MAX_HS_ERR_CHARS = 18_000;
const MAX_CONFIG_FILE_CHARS = 6_000;

const PERF_OPTIONS_KEYS = new Set([
  'renderDistance',
  'simulationDistance',
  'entityDistanceScaling',
  'maxFps',
  'enableVsync',
  'graphicsMode',
  'ao',
  'biomeBlendRadius',
  'mipmapLevels',
  'particles',
  'renderClouds',
  'cloudStatus',
  'fullscreen',
  'overrideWidth',
  'overrideHeight',
  'guiScale',
  'fov',
  'chunkBuilder',
  'prioritizeChunkUpdates',
  'entityShadows',
  'resourcePacks',
  'incompatibleResourcePacks',
]);

const CONFIG_CANDIDATES: string[] = [
  'config/sodium-options.json',
  'config/iris.properties',
  'config/sound_physics_remastered/soundphysics.properties',
  'config/soundphysics.properties',
  'config/particlerain/config.json',
  'config/particlerain.json',
  'config/particlerain.toml',
  'config/lambdynlights.toml',
  'config/create-client.toml',
  'config/moreculling.toml',
  'config/dynamic_fps.json',
  'config/immediatelyfast.json',
  'config/badoptimizations.txt',
  'config/sable-client.toml',
  'config/flywheel-client.toml',
  'config/xaero/world-map/client.cfg',
  'config/xaero/world-map/profiles/default.cfg',
  'config/xaero/minimap/profiles/default.cfg',
];

let cachedPhysicalGpus: { gpus: DiagHardwareGpu[]; fetchedAtMs: number } | null = null;
let inflightGpuDetect: Promise<DiagHardwareGpu[]> | null = null;
const EMPTY_GPU_RETRY_MS = 60_000;

function execFileSafe(
  command: string,
  args: string[],
  timeoutMs = 3500,
): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolve(null);
            return;
          }
          resolve(String(stdout));
        },
      );
    } catch {
      resolve(null);
    }
  });
}

async function detectPhysicalGpusUncached(): Promise<DiagHardwareGpu[]> {
  if (process.platform === 'win32') {
    // Query Win32_VideoController + 64-bit qwMemorySize from Display adapter registry (avoids 32-bit 4GB AdapterRAM cap!)
    const psScript = [
      '$reg = @{};',
      'Get-ItemProperty "HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*" -ErrorAction SilentlyContinue | ForEach-Object {',
      '  if ($_.DriverDesc -and $_."HardwareInformation.qwMemorySize") { $reg[$_.DriverDesc.Trim()] = [int64]$_."HardwareInformation.qwMemorySize" }',
      '};',
      'Get-CimInstance Win32_VideoController | ForEach-Object {',
      '  $n = if ($_.Name) { $_.Name.Trim() } else { "" };',
      '  $mem = if ($n -and $reg.ContainsKey($n)) { $reg[$n] } else { [int64]$_.AdapterRAM };',
      '  [PSCustomObject]@{ Name = $n; DriverVersion = $_.DriverVersion; AdapterRAM = $mem }',
      '} | ConvertTo-Json -Compress',
    ].join(' ');
    const psOut = await execFileSafe('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      psScript,
    ]);
    if (psOut) {
      try {
        const parsed = JSON.parse(psOut.trim());
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const gpus: DiagHardwareGpu[] = [];
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const name = typeof item.Name === 'string' ? item.Name.trim() : '';
          if (!name) continue;
          const driverVersion =
            typeof item.DriverVersion === 'string' && item.DriverVersion.trim()
              ? item.DriverVersion.trim()
              : undefined;
          const rawRam = Number(item.AdapterRAM);
          const vramMb =
            Number.isFinite(rawRam) && rawRam > 0 ? Math.round(rawRam / (1024 * 1024)) : undefined;
          gpus.push({ name, driverVersion, vramMb });
        }
        if (gpus.length > 0) return gpus;
      } catch {
        // fall through to wmic
      }
    }
    const wmicOut = await execFileSafe('wmic', [
      'path',
      'win32_VideoController',
      'get',
      'Name,DriverVersion,AdapterRAM',
      '/format:list',
    ]);
    if (wmicOut) {
      const blocks = wmicOut.split(/\r?\n\r?\n+/);
      const gpus: DiagHardwareGpu[] = [];
      for (const blk of blocks) {
        const map: Record<string, string> = {};
        for (const line of blk.split(/\r?\n/)) {
          const idx = line.indexOf('=');
          if (idx > 0) {
            map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
          }
        }
        if (!map.Name) continue;
        const ram = Number(map.AdapterRAM);
        gpus.push({
          name: map.Name,
          driverVersion: map.DriverVersion || undefined,
          vramMb: Number.isFinite(ram) && ram > 0 ? Math.round(ram / (1024 * 1024)) : undefined,
        });
      }
      if (gpus.length > 0) return gpus;
    }
    return [];
  }

  if (process.platform === 'darwin') {
    const spOut = await execFileSafe('system_profiler', ['SPDisplaysDataType', '-json'], 4000);
    if (spOut) {
      try {
        const parsed = JSON.parse(spOut) as { SPDisplaysDataType?: Array<Record<string, unknown>> };
        const items = Array.isArray(parsed.SPDisplaysDataType) ? parsed.SPDisplaysDataType : [];
        const gpus: DiagHardwareGpu[] = [];
        for (const item of items) {
          const name = String(item.sppci_model || item._name || '').trim();
          if (!name) continue;
          const vramRaw = String(item.spdisplays_vram || item.spdisplays_vram_shared || '');
          let vramMb: number | undefined;
          const gbMatch = vramRaw.match(/(\d+(?:\.\d+)?)\s*GB/i);
          const mbMatch = vramRaw.match(/(\d+)\s*MB/i);
          if (gbMatch) vramMb = Math.round(Number(gbMatch[1]) * 1024);
          else if (mbMatch) vramMb = Number(mbMatch[1]);
          const cores = item.sppci_cores ? ` (${item.sppci_cores} cores)` : '';
          gpus.push({
            name: `${name}${cores}`,
            driverVersion: typeof item.spdisplays_mtlgpufamilysupport === 'string'
              ? item.spdisplays_mtlgpufamilysupport
              : undefined,
            vramMb,
          });
        }
        if (gpus.length > 0) return gpus;
      } catch {
        // ignore
      }
    }
    return [];
  }

  // Linux best-effort via lspci
  const lspciOut = await execFileSafe('lspci', ['-mm'], 2500);
  if (lspciOut) {
    const gpus: DiagHardwareGpu[] = [];
    for (const line of lspciOut.split('\n')) {
      if (!/VGA compatible controller|3D controller|Display controller/i.test(line)) continue;
      const quoted = Array.from(line.matchAll(/"([^"]+)"/g)).map((m) => m[1]);
      if (quoted.length >= 3) {
        gpus.push({ name: `${quoted[1]} ${quoted[2]}`.trim() });
      }
    }
    return gpus;
  }
  return [];
}

export async function detectPhysicalGpus(): Promise<DiagHardwareGpu[]> {
  if (
    cachedPhysicalGpus !== null &&
    (cachedPhysicalGpus.gpus.length > 0 ||
      Date.now() - cachedPhysicalGpus.fetchedAtMs < EMPTY_GPU_RETRY_MS)
  ) {
    return cachedPhysicalGpus.gpus;
  }
  if (!inflightGpuDetect) {
    inflightGpuDetect = detectPhysicalGpusUncached()
      .catch(() => [])
      .then((res) => {
        cachedPhysicalGpus = { gpus: res, fetchedAtMs: Date.now() };
        inflightGpuDetect = null;
        return res;
      });
  }
  return inflightGpuDetect;
}

export async function collectHardwareInfo(
  ramAllocatedMb: number,
  displayRefreshHz?: number,
): Promise<DiagHardwareInfo> {
  const cpus = os.cpus() || [];
  const firstCpu = cpus[0];
  const gpus = await detectPhysicalGpus();
  const ramTotalMb = Math.floor(os.totalmem() / (1024 * 1024));
  const ramFreeMb = Math.floor(os.freemem() / (1024 * 1024));
  const validRefreshHz =
    typeof displayRefreshHz === 'number' &&
    Number.isFinite(displayRefreshHz) &&
    displayRefreshHz >= 30 &&
    displayRefreshHz <= 480
      ? Math.round(displayRefreshHz)
      : undefined;

  return {
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    cpuModel: (firstCpu?.model || 'Unknown CPU').replace(/\s+/g, ' ').trim(),
    cpuCores: cpus.length,
    cpuSpeedMhz: firstCpu?.speed || 0,
    ramTotalMb,
    ramFreeMb,
    ramAllocatedMb,
    gpus,
    primaryGpu: gpus[0]?.name || '',
    physicalGpusSummary: gpus.map((g) => g.name).join(' + '),
    ...(validRefreshHz !== undefined ? { displayRefreshHz: validRefreshHz } : {}),
  };
}

export function redactDiagnosticsText(
  input: string,
  extraSecrets: Iterable<string> = [],
): string {
  let out = redactSecrets(input, extraSecrets);

  // Strip OS home path and OS username so beta testers never leak local machine identity
  try {
    const home = os.homedir();
    if (home && home.length >= 4) {
      out = out.split(home).join('<USER_HOME>');
      const forwardHome = home.replace(/\\/g, '/');
      if (forwardHome !== home) {
        out = out.split(forwardHome).join('<USER_HOME>');
      }
    }
  } catch {
    // ignore
  }

  out = out.replace(/([A-Za-z]:[\\/]+Users[\\/]+)([^\\/:*?"<>|\r\n]+)/gi, '$1<USER>');
  out = out.replace(/(\/(?:Users|home)\/)([^/\s:"'<>|\r\n]+)/g, '$1<USER>');
  // Redact JWT-looking tokens if any slipped into logs
  out = out.replace(/\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_JWT]');
  return out;
}

function readTailText(filePath: string, maxBytes: number): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    if (st.size <= maxBytes) {
      return fs.readFileSync(filePath, 'utf8');
    }
    const fd = fs.openSync(filePath, 'r');
    try {
      const start = Math.max(0, st.size - maxBytes);
      const len = st.size - start;
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(fd, buf, 0, len, start);
      let text = buf.subarray(0, n).toString('utf8');
      // Align to the first clean newline so we never split a multi-byte UTF-8 Cyrillic character or line
      const firstNl = text.indexOf('\n');
      if (firstNl >= 0 && firstNl < 4096) {
        text = text.slice(firstNl + 1);
      }
      return `[... truncated first ${start} bytes ...]\n` + text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function readClientPerfTelemetry(gameDir: string): DiagPerformanceSnapshot | null {
  try {
    const file = path.join(gameDir, PERF_TELEMETRY_FILENAME);
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0 || st.size > 512 * 1024) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DiagPerformanceSnapshot>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      ...parsed,
      timeline: Array.isArray(parsed.timeline)
        ? parsed.timeline.slice(-20).filter(p => p && Number.isSafeInteger(p.tsMs) && p.tsMs > 0 && p.tsMs < 8.64e15)
        : undefined,
      avgFps: typeof parsed.avgFps === 'number' ? parsed.avgFps : -1,
      onePercentLowFps: typeof parsed.onePercentLowFps === 'number' ? parsed.onePercentLowFps : -1,
      p99FrameMs: typeof parsed.p99FrameMs === 'number' ? parsed.p99FrameMs : -1,
      stutter100msCount: typeof parsed.stutter100msCount === 'number' ? parsed.stutter100msCount : 0,
      gcPauseMs: typeof parsed.gcPauseMs === 'number' ? parsed.gcPauseMs : 0,
      peakHeapMb: typeof parsed.peakHeapMb === 'number' ? parsed.peakHeapMb : 0,
      gpuRenderer: typeof parsed.gpuRenderer === 'string' ? parsed.gpuRenderer : '',
      renderDistance: typeof parsed.renderDistance === 'number' ? parsed.renderDistance : 0,
      shaderPack: typeof parsed.shaderPack === 'string' ? parsed.shaderPack : 'off',
      dimension: typeof parsed.dimension === 'string' ? parsed.dimension : '',
      entityCount: typeof parsed.entityCount === 'number' ? parsed.entityCount : 0,
      particleCount: typeof parsed.particleCount === 'number' ? parsed.particleCount : 0,
    };
  } catch {
    return null;
  }
}

export function extractLatestSparkUrl(text: string): string | null {
  if (!text) return null;
  const matches = text.match(SPARK_URL_RE);
  if (!matches || matches.length === 0) return null;
  return matches[matches.length - 1];
}

export function readRecentSparkActivityUrl(gameDir: string): string | null {
  try {
    const file = path.join(gameDir, 'config', 'spark', 'activity.json');
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0 || st.size > 256 * 1024) return null;
    // Only pick up Spark reports generated within the last 6 hours
    if (Date.now() - st.mtimeMs > 6 * 60 * 60 * 1000) return null;
    const raw = fs.readFileSync(file, 'utf8');
    // Spark writes newest entries at index 0 in activity.json; inspect parsed array first
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (!entry || typeof entry !== 'object') continue;
          const data = (entry as Record<string, unknown>).data as Record<string, unknown> | undefined;
          const val = typeof data?.value === 'string' ? data.value : '';
          const norm = normalizeSparkUrl(val);
          if (norm) return norm;
        }
      }
    } catch {
      // fall back to regex scan
    }
    return extractLatestSparkUrl(raw);
  } catch {
    return null;
  }
}

export function normalizeSparkUrl(raw?: string | null): string {
  if (!raw) return '';
  const m = raw.trim().match(/^https:\/\/spark\.lucko\.me\/[A-Za-z0-9_-]{4,64}$/);
  return m ? m[0] : '';
}

function normalizeLogSignature(line: string): string {
  return line
    .replace(/^\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*/, '')
    .replace(/\b-?\d+(?:\.\d+)?\b/g, '#')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/@[0-9a-f]{4,16}\b/gi, '@<HEX>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function analyzeMinecraftLog(
  rawMcLog: string | null,
  launcherTail: string,
  extraSecrets: Iterable<string> = [],
): { logs: DiagLogsSnapshot; sparkUrlFromLog: string | null } {
  const sanitizedLauncher = redactDiagnosticsText(launcherTail, extraSecrets).slice(-MAX_LAUNCHER_TAIL_CHARS);
  if (!rawMcLog) {
    return {
      logs: {
        errorCount: 0,
        warnCount: 0,
        topSignatures: [],
        startupTimings: [],
        mcLatestTail: '',
        launcherTail: sanitizedLauncher,
      },
      sparkUrlFromLog: null,
    };
  }

  const sanitizedMc = redactDiagnosticsText(rawMcLog, extraSecrets);
  const sparkUrlFromLog = extractLatestSparkUrl(sanitizedMc);

  let errorCount = 0;
  let warnCount = 0;
  const sigMap = new Map<string, { level: 'ERROR' | 'WARN'; count: number; sample: string }>();
  const startupTimings: string[] = [];

  for (const rawLine of sanitizedMc.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const isError = /\/(?:ERROR|FATAL)\]/i.test(line);
    const isWarn = !isError && /\/WARN\]/i.test(line);
    if (isError || isWarn) {
      if (isError) errorCount++;
      else warnCount++;

      const key = `${isError ? 'E' : 'W'}:${normalizeLogSignature(line)}`;
      const existing = sigMap.get(key);
      if (existing) {
        existing.count++;
      } else if (sigMap.size < 400) {
        sigMap.set(key, {
          level: isError ? 'ERROR' : 'WARN',
          count: 1,
          sample: line.slice(0, 220),
        });
      }
    }

    if (
      startupTimings.length < 30 &&
      /Loaded\s+\d+\s+mods|ModLauncher|ModernFix|Created:\s+\d+x\d+|Reloading ResourceManager|OpenAL initialized|Backend library:|Sodium|Iris|Flywheel|Colorwheel|Create: Aeronautics|Sable|Sound engine started/i.test(
        line,
      )
    ) {
      startupTimings.push(line.slice(0, 220));
    }
  }

  const topSignatures: DiagLogSignature[] = Array.from(sigMap.values())
    .sort((a, b) => {
      if (a.level !== b.level) return a.level === 'ERROR' ? -1 : 1;
      return b.count - a.count;
    })
    .slice(0, 20);

  return {
    logs: {
      errorCount,
      warnCount,
      topSignatures,
      startupTimings,
      mcLatestTail: sanitizedMc.slice(-MAX_MC_TAIL_CHARS),
      launcherTail: sanitizedLauncher,
    },
    sparkUrlFromLog,
  };
}

function collectPerformanceConfigs(
  gameDir: string,
  extraSecrets: Iterable<string> = [],
): Record<string, string> {
  const configs: Record<string, string> = {};

  // Filter options.txt to performance/rendering-relevant keys only
  const optionsPath = path.join(gameDir, 'options.txt');
  if (fs.existsSync(optionsPath)) {
    try {
      const raw = fs.readFileSync(optionsPath, 'utf8');
      const filtered: string[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        const key = line.slice(0, idx).trim();
        if (PERF_OPTIONS_KEYS.has(key)) {
          filtered.push(line.trim());
        }
      }
      if (filtered.length > 0) {
        configs['options.txt'] = redactDiagnosticsText(filtered.join('\n'), extraSecrets).slice(
          0,
          MAX_CONFIG_FILE_CHARS,
        );
      }
    } catch {
      // ignore
    }
  }

  for (const rel of CONFIG_CANDIDATES) {
    const abs = path.join(gameDir, ...rel.split('/'));
    if (!fs.existsSync(abs)) continue;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024) continue;
      const content = redactDiagnosticsText(fs.readFileSync(abs, 'utf8'), extraSecrets);
      configs[rel] = content.slice(0, MAX_CONFIG_FILE_CHARS);
    } catch {
      // ignore unreadable config
    }
  }

  return configs;
}

function collectCrashSnapshot(
  gameDir: string,
  lastCrash: CrashDiagnosis | null,
  extraSecrets: Iterable<string> = [],
): DiagCrashSnapshot {
  let latestCrashFile: { name: string; fullPath: string; mtimeMs: number } | null = null;
  const crashDir = path.join(gameDir, 'crash-reports');
  if (fs.existsSync(crashDir)) {
    try {
      const files = fs
        .readdirSync(crashDir)
        .filter((f) => f.endsWith('.txt'))
        .map((f) => {
          const fullPath = path.join(crashDir, f);
          return { name: f, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (files.length > 0) latestCrashFile = files[0];
    } catch {
      // ignore
    }
  }

  let latestHsErr: { name: string; fullPath: string; mtimeMs: number } | null = null;
  if (fs.existsSync(gameDir)) {
    try {
      const files = fs
        .readdirSync(gameDir)
        .filter((f) => /^hs_err_pid\d+\.log$/i.test(f))
        .map((f) => {
          const fullPath = path.join(gameDir, f);
          return { name: f, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (files.length > 0) latestHsErr = files[0];
    } catch {
      // ignore
    }
  }

  // Only treat a crash file on disk as active crash if lastCrash is set OR crash file is recent (< 24h)
  const now = Date.now();
  const recentCrashOnDisk =
    latestCrashFile && now - latestCrashFile.mtimeMs < 24 * 60 * 60 * 1000 ? latestCrashFile : null;
  const recentHsErr =
    latestHsErr && now - latestHsErr.mtimeMs < 24 * 60 * 60 * 1000 ? latestHsErr : null;

  const hasCrash = Boolean(lastCrash || recentCrashOnDisk || recentHsErr);
  if (!hasCrash) {
    return { hasCrash: false };
  }

  let crashReportText: string | undefined;
  const targetCrashPath =
    lastCrash?.crashFile && fs.existsSync(path.join(crashDir, lastCrash.crashFile))
      ? path.join(crashDir, lastCrash.crashFile)
      : recentCrashOnDisk?.fullPath;
  if (targetCrashPath) {
    const raw = readTailText(targetCrashPath, MAX_CRASH_TEXT_CHARS);
    if (raw) {
      crashReportText = redactDiagnosticsText(raw, extraSecrets).slice(0, MAX_CRASH_TEXT_CHARS);
    }
  }

  let hsErrText: string | undefined;
  if (recentHsErr) {
    const raw = readTailText(recentHsErr.fullPath, MAX_HS_ERR_CHARS);
    if (raw) {
      hsErrText = redactDiagnosticsText(raw, extraSecrets).slice(0, MAX_HS_ERR_CHARS);
    }
  }

  return {
    hasCrash: true,
    exitCode: lastCrash?.exitCode,
    title: lastCrash?.title,
    probableCause: lastCrash?.probableCause,
    crashFile: lastCrash?.crashFile ?? recentCrashOnDisk?.name,
    occurredAt: lastCrash?.occurredAt ?? (recentCrashOnDisk ? new Date(recentCrashOnDisk.mtimeMs).toISOString() : undefined),
    crashReportText,
    hsErrText,
  };
}

export function matchingSystemLoad(perf: DiagPerformanceSnapshot | null, load: DiagSystemLoadSnapshot | null) {
  if (!perf || !load) return load;
  if (perf.capturedAtMs && perf.capturedAtMs < load.startedAtMs) return null;
  if (perf.sessionStartedAtMs && perf.sessionStartedAtMs > load.endedAtMs) return null;
  return load;
}

export interface CollectReportContext {
  gameDir: string;
  logger: LauncherLogger;
  appVersion: string;
  settings: LauncherSettings;
  manifest: PackManifest | null;
  lastCrash: CrashDiagnosis | null;
  trigger: DiagReportTrigger;
  category: DiagReportCategory;
  note: string;
  sparkUrlOverride?: string;
  extraSecrets?: Iterable<string>;
  liveSystemLoad?: DiagSystemLoadSnapshot | null;
  displayRefreshHz?: number;
}

export async function collectDiagnosticsReport(
  ctx: CollectReportContext,
): Promise<DiagReportPayload> {
  ctx.logger.flushSync();
  const secrets = ctx.extraSecrets ?? [];
  const hardware = await collectHardwareInfo(ctx.settings.ramMb, ctx.displayRefreshHz);
  const performance = readClientPerfTelemetry(ctx.gameDir);
  const systemLoad = matchingSystemLoad(performance, ctx.liveSystemLoad ?? readSavedSystemLoad(ctx.gameDir));
  const configs = collectPerformanceConfigs(ctx.gameDir, secrets);
  const crash = collectCrashSnapshot(ctx.gameDir, ctx.lastCrash, secrets);

  const mcLatestPath = path.join(ctx.gameDir, 'logs', 'latest.log');
  const rawMcLog = readTailText(mcLatestPath, MAX_LATEST_LOG_SCAN_BYTES);
  const launcherTail = ctx.logger
    .getRecent()
    .slice(-200)
    .map((e) => `[${e.ts}] [${e.level.toUpperCase()}] [${e.source}] ${e.text}`)
    .join('\n');

  const { logs, sparkUrlFromLog } = analyzeMinecraftLog(rawMcLog, launcherTail, secrets);

  const sparkUrl =
    normalizeSparkUrl(ctx.sparkUrlOverride) ||
    normalizeSparkUrl(sparkUrlFromLog) ||
    readRecentSparkActivityUrl(ctx.gameDir) ||
    normalizeSparkUrl(performance?.sparkUrl) ||
    '';

  let activeShader = 'off';
  try {
    activeShader = readActiveShader(ctx.gameDir) || 'off';
  } catch {
    // ignore
  }

  const loaderStr = ctx.manifest?.loader
    ? `${ctx.manifest.loader.type} ${ctx.manifest.loader.version}`.trim()
    : 'neoforge';

  return {
    schema: 1,
    createdAt: new Date().toISOString(),
    trigger: ctx.trigger,
    category: ctx.category,
    note: redactDiagnosticsText(ctx.note.trim(), secrets).slice(0, 600),
    sparkUrl,
    meta: {
      appVersion: ctx.appVersion,
      packVersion: ctx.manifest?.version ?? 'unknown',
      profileId: ctx.manifest?.profileId ?? ctx.settings.selectedProfileId,
      instanceId: ctx.manifest?.instanceId ?? 'sredizemye-s1-1.21.1',
      minecraft: ctx.manifest?.minecraft ?? '1.21.1',
      loader: loaderStr,
      graphicsPreset: ctx.settings.graphicsPreset ?? 'custom',
      customJvmArgs: redactDiagnosticsText(ctx.settings.customJvmArgs || '', secrets).slice(0, 300),
      activeShader,
    },
    hardware,
    performance,
    systemLoad,
    configs,
    crash,
    logs,
  };
}

export async function buildDiagnosticsPreview(params: {
  gameDir: string;
  settings: LauncherSettings;
  lastCrash: CrashDiagnosis | null;
  account: { type: 'ely' | 'offline'; username: string } | null;
  hasServerEndpoint: boolean;
  liveSystemLoad?: DiagSystemLoadSnapshot | null;
  displayRefreshHz?: number;
}): Promise<DiagPreviewInfo> {
  const hardware = await collectHardwareInfo(params.settings.ramMb, params.displayRefreshHz);
  const perf = readClientPerfTelemetry(params.gameDir);
  const sysLoad = matchingSystemLoad(perf, params.liveSystemLoad ?? readSavedSystemLoad(params.gameDir));
  const mcLatestPath = path.join(params.gameDir, 'logs', 'latest.log');
  const rawMcLog = readTailText(mcLatestPath, 256 * 1024);
  const { logs, sparkUrlFromLog } = analyzeMinecraftLog(rawMcLog, '');

  let canUpload = true;
  let cannotUploadReason: string | undefined;
  if (!params.hasServerEndpoint) {
    canUpload = false;
    cannotUploadReason = 'Для выбранного профиля не настроен адрес сервера диагностики.';
  } else if (!params.account) {
    canUpload = false;
    cannotUploadReason = 'Войдите в аккаунт Ely.by, чтобы отправить отчёт напрямую разработчику.';
  } else if (params.account.type !== 'ely') {
    canUpload = false;
    cannotUploadReason = 'Прямая отправка доступна только с аккаунтом Ely.by (можно сохранить ZIP локально).';
  }

  let activeShader: string | null = perf?.shaderPack && perf.shaderPack !== 'off' ? perf.shaderPack : null;
  if (!activeShader) {
    try {
      activeShader = readActiveShader(params.gameDir) || null;
    } catch {
      // ignore
    }
  }

  return {
    canUpload,
    cannotUploadReason,
    username: params.account?.username ?? null,
    hardware,
    timeline: perf?.timeline,
    hasTelemetry: Boolean(perf && (perf.avgFps >= 0 || (perf.totalFrames ?? 0) > 0)),
    avgFps: perf && perf.avgFps >= 0 ? perf.avgFps : null,
    onePercentLowFps: perf && perf.onePercentLowFps >= 0 ? perf.onePercentLowFps : null,
    gpuRenderer: perf?.gpuRenderer || hardware.primaryGpu || null,
    shaderPack: activeShader,
    sparkUrl:
      normalizeSparkUrl(sparkUrlFromLog) ||
      readRecentSparkActivityUrl(params.gameDir) ||
      normalizeSparkUrl(perf?.sparkUrl) ||
      null,
    hasCrash: Boolean(params.lastCrash),
    crashCause: params.lastCrash?.probableCause ?? null,
    errorCount: logs.errorCount,
    warnCount: logs.warnCount,
    hasSystemLoad: Boolean(sysLoad && sysLoad.sampleCount > 0),
    sysCpuAvgPct: sysLoad && sysLoad.sysCpuAvgPct >= 0 ? sysLoad.sysCpuAvgPct : null,
    gpuAvgPct: sysLoad && sysLoad.gpuAvgPct >= 0 ? sysLoad.gpuAvgPct : null,
    mcRssPeakMb: sysLoad && sysLoad.mcRssPeakMb > 0 ? sysLoad.mcRssPeakMb : null,
    sysRamPeakPct: sysLoad && sysLoad.sysRamPeakPct > 0 ? sysLoad.sysRamPeakPct : null,
  };
}
