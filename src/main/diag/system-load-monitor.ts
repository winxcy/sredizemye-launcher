import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile, spawn, type ChildProcess } from 'child_process';
import type {
  DiagBackgroundApp,
  DiagSystemLoadPoint,
  DiagSystemLoadSnapshot,
} from '../../shared/types';
import { renameSyncWithRetry } from '../sync/mirror-net';

export const SYSTEM_LOAD_FILENAME = 'sredizemye-sysload.json';
const SAMPLE_INTERVAL_MS = 15_000;
const MAX_TIMELINE_POINTS = 40; // ~10 min at 15s, or downsampled cleanly

interface CpuTimesSnapshot {
  idle: number;
  total: number;
}

interface RawSample {
  tsMs: number;
  sysCpuPct: number;
  mcCpuPct: number;
  gpuPct: number;
  gpuTempC: number;
  vramUsedMb: number;
  sysRamUsedMb: number;
  sysRamFreeMb: number;
  sysRamTotalMb: number;
  mcRssMb: number;
  topApps?: DiagBackgroundApp[];
}

function readCpuTimes(): CpuTimesSnapshot {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

export function computeCpuPercentDelta(prev: CpuTimesSnapshot, next: CpuTimesSnapshot): number {
  const totalDiff = next.total - prev.total;
  const idleDiff = next.idle - prev.idle;
  if (totalDiff <= 0) return -1;
  const busy = Math.max(0, Math.min(100, ((totalDiff - idleDiff) / totalDiff) * 100));
  return Math.round(busy * 10) / 10;
}

function execFileQuiet(command: string, args: string[], timeoutMs = 3000): Promise<string | null> {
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

/**
 * Pure aggregator for system load samples (easy to unit-test independently of OS tools).
 */
export class SystemLoadAggregator {
  private readonly startedAtMs: number;
  private readonly ramTotalMb: number;
  private endedAtMs: number;
  private sampleCount = 0;

  private sysCpuSum = 0;
  private sysCpuCount = 0;
  private sysCpuPeak = -1;

  private mcCpuSum = 0;
  private mcCpuCount = 0;
  private mcCpuPeak = -1;

  private gpuSum = 0;
  private gpuCount = 0;
  private gpuPeak = -1;
  private gpuTempPeak = -1;
  private vramPeak = -1;

  private sysRamUsedSum = 0;
  private sysRamUsedPeak = 0;
  private sysRamPeakPct = 0;
  private sysRamMinFree = Number.POSITIVE_INFINITY;

  private mcRssSum = 0;
  private mcRssCount = 0;
  private mcRssPeak = -1;

  private topApps: DiagBackgroundApp[] = [];
  private timeline: DiagSystemLoadPoint[] = [];

  constructor(startedAtMs: number, ramTotalMb: number) {
    this.startedAtMs = startedAtMs;
    this.endedAtMs = startedAtMs;
    this.ramTotalMb = Math.max(1, Math.round(ramTotalMb));
  }

  record(sample: RawSample): void {
    this.sampleCount++;
    this.endedAtMs = Math.max(this.endedAtMs, sample.tsMs);

    if (Number.isFinite(sample.sysCpuPct) && sample.sysCpuPct >= 0) {
      this.sysCpuSum += sample.sysCpuPct;
      this.sysCpuCount++;
      if (sample.sysCpuPct > this.sysCpuPeak) this.sysCpuPeak = sample.sysCpuPct;
    }

    if (Number.isFinite(sample.mcCpuPct) && sample.mcCpuPct >= 0) {
      this.mcCpuSum += sample.mcCpuPct;
      this.mcCpuCount++;
      if (sample.mcCpuPct > this.mcCpuPeak) this.mcCpuPeak = sample.mcCpuPct;
    }

    if (Number.isFinite(sample.gpuPct) && sample.gpuPct >= 0) {
      this.gpuSum += sample.gpuPct;
      this.gpuCount++;
      if (sample.gpuPct > this.gpuPeak) this.gpuPeak = sample.gpuPct;
    }

    if (Number.isFinite(sample.gpuTempC) && sample.gpuTempC > 0 && sample.gpuTempC < 130) {
      if (sample.gpuTempC > this.gpuTempPeak) this.gpuTempPeak = Math.round(sample.gpuTempC);
    }

    if (Number.isFinite(sample.vramUsedMb) && sample.vramUsedMb >= 0) {
      if (sample.vramUsedMb > this.vramPeak) this.vramPeak = Math.round(sample.vramUsedMb);
    }

    const totalMb = sample.sysRamTotalMb > 0 ? sample.sysRamTotalMb : this.ramTotalMb;
    const usedMb = Math.max(0, Math.round(sample.sysRamUsedMb));
    const freeMb = Math.max(0, Math.round(sample.sysRamFreeMb));
    const ramPct = Math.round((usedMb / Math.max(1, totalMb)) * 1000) / 10;

    this.sysRamUsedSum += usedMb;
    if (usedMb > this.sysRamUsedPeak) this.sysRamUsedPeak = usedMb;
    if (ramPct > this.sysRamPeakPct) this.sysRamPeakPct = ramPct;
    if (freeMb < this.sysRamMinFree) this.sysRamMinFree = freeMb;

    if (Number.isFinite(sample.mcRssMb) && sample.mcRssMb > 0) {
      this.mcRssSum += sample.mcRssMb;
      this.mcRssCount++;
      if (sample.mcRssMb > this.mcRssPeak) this.mcRssPeak = Math.round(sample.mcRssMb);
    }

    if (sample.topApps && sample.topApps.length > 0) {
      this.topApps = sample.topApps.slice(0, 5);
    }

    this.timeline.push({
      tsMs: sample.tsMs,
      sysCpuPct: sample.sysCpuPct >= 0 ? Math.round(sample.sysCpuPct * 10) / 10 : -1,
      mcCpuPct: sample.mcCpuPct >= 0 ? Math.round(sample.mcCpuPct * 10) / 10 : -1,
      gpuPct: sample.gpuPct >= 0 ? Math.round(sample.gpuPct * 10) / 10 : -1,
      vramUsedMb: sample.vramUsedMb >= 0 ? Math.round(sample.vramUsedMb) : -1,
      sysRamUsedMb: usedMb,
      sysRamPct: ramPct,
      mcRssMb: sample.mcRssMb > 0 ? Math.round(sample.mcRssMb) : -1,
    });
    if (this.timeline.length > MAX_TIMELINE_POINTS) {
      this.timeline.shift();
    }
  }

  getSampleCount(): number {
    return this.sampleCount;
  }

  buildSnapshot(): DiagSystemLoadSnapshot {
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return {
      schema: 1,
      startedAtMs: this.startedAtMs,
      endedAtMs: this.endedAtMs,
      durationSec: Math.max(0, Math.round((this.endedAtMs - this.startedAtMs) / 1000)),
      sampleCount: this.sampleCount,
      sysCpuAvgPct: this.sysCpuCount > 0 ? r1(this.sysCpuSum / this.sysCpuCount) : -1,
      sysCpuPeakPct: this.sysCpuPeak >= 0 ? r1(this.sysCpuPeak) : -1,
      mcCpuAvgPct: this.mcCpuCount > 0 ? r1(this.mcCpuSum / this.mcCpuCount) : -1,
      mcCpuPeakPct: this.mcCpuPeak >= 0 ? r1(this.mcCpuPeak) : -1,
      gpuAvgPct: this.gpuCount > 0 ? r1(this.gpuSum / this.gpuCount) : -1,
      gpuPeakPct: this.gpuPeak >= 0 ? r1(this.gpuPeak) : -1,
      gpuTempPeakC: this.gpuTempPeak,
      vramPeakMb: this.vramPeak,
      sysRamTotalMb: this.ramTotalMb,
      sysRamUsedAvgMb: this.sampleCount > 0 ? Math.round(this.sysRamUsedSum / this.sampleCount) : 0,
      sysRamUsedPeakMb: this.sysRamUsedPeak,
      sysRamPeakPct: this.sysRamPeakPct,
      sysRamMinFreeMb: Number.isFinite(this.sysRamMinFree) ? this.sysRamMinFree : 0,
      mcRssAvgMb: this.mcRssCount > 0 ? Math.round(this.mcRssSum / this.mcRssCount) : -1,
      mcRssPeakMb: this.mcRssPeak,
      topBackgroundApps: [...this.topApps],
      timeline: [...this.timeline],
    };
  }
}

/**
 * Sanitize process names so we only ever record short binary names (no paths, args, or PII).
 */
export function sanitizeProcessName(raw: string): string {
  const leaf = raw.trim().split(/[\\/]/).pop() || '';
  const base = leaf.replace(/\.(exe|bin|app)$/i, '');
  return base.replace(/[^A-Za-z0-9._ -]/g, '').trim().slice(0, 32) || 'process';
}

export function parseLinuxMemAvailableMb(meminfoText: string): { totalMb: number; freeMb: number } | null {
  const totalM = meminfoText.match(/^MemTotal:\s+(\d+)\s+kB/m);
  const availM = meminfoText.match(/^MemAvailable:\s+(\d+)\s+kB/m);
  if (!totalM || !availM) return null;
  return {
    totalMb: Math.floor(Number.parseInt(totalM[1], 10) / 1024),
    freeMb: Math.floor(Number.parseInt(availM[1], 10) / 1024),
  };
}

export function parseDarwinVmStatAvailableMb(vmStatText: string): number | null {
  const pageSizeM = vmStatText.match(/page size of (\d+) bytes/i);
  const pageSize = pageSizeM ? Number.parseInt(pageSizeM[1], 10) : 4096;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  const readPages = (label: string): number => {
    const m = vmStatText.match(new RegExp(`${label}:\\s+(\\d+)\\.`));
    return m ? Number.parseInt(m[1], 10) : 0;
  };
  const availPages =
    readPages('Pages free') +
    readPages('Pages speculative') +
    readPages('Pages inactive') +
    readPages('Pages purgeable');
  if (availPages <= 0) return null;
  return Math.floor((availPages * pageSize) / (1024 * 1024));
}

const IGNORED_BG_PROCS = new Set([
  'idle',
  'system',
  'memory compression',
  'svchost',
  'dwm',
  'csrss',
  'wininit',
  'services',
  'lsass',
  'registry',
  'smss',
  'kernel_task',
  'launchd',
  'windowserver',
  'mds_stores',
]);

/**
 * Windows single persistent BelowNormal PowerShell script:
 * - Zero repeated powershell.exe startup cost (<0.2% steady-state CPU!)
 * - Samples MC PID CPU% + WorkingSet MB, Windows GPU 3D % + Dedicated VRAM (works on Intel/AMD/NVIDIA),
 *   optional nvidia-smi temp/VRAM, and top-5 non-system background apps once every 4 ticks (60s).
 */
function buildWindowsPersistentScript(mcPid: number, intervalSec: number): string {
  return [
    'try { [System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = "BelowNormal" } catch {}',
    `$mcPid = ${Math.floor(mcPid)};`,
    '$cores = [Math]::Max(1, [Environment]::ProcessorCount);',
    '$inv = [System.Globalization.CultureInfo]::InvariantCulture;',
    '$numStyle = [System.Globalization.NumberStyles]::Float;',
    '$hasNv = $null -ne (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue);',
    '$gpuCounterFails = 0; $vramCounterFails = 0;',
    '$prevCpu = -1.0; $prevTs = [DateTime]::UtcNow; $tick = 0;',
    'try { $p0 = Get-Process -Id $mcPid -ErrorAction Stop; if ($null -ne $p0.CPU) { $prevCpu = [double]$p0.CPU }; $prevTs = [DateTime]::UtcNow } catch { exit 0 }',
    'Start-Sleep -Seconds 4;',
    'while ($true) {',
    '  $now = [DateTime]::UtcNow;',
    '  $mcRss = -1; $mcCpu = -1.0;',
    '  try {',
    '    $p = Get-Process -Id $mcPid -ErrorAction Stop;',
    '    $mcRss = [int][Math]::Round($p.WorkingSet64 / 1MB);',
    '    if ($null -ne $p.CPU) {',
    '      $curCpu = [double]$p.CPU;',
    '      if ($prevCpu -ge 0) {',
    '        $dt = ($now - $prevTs).TotalSeconds;',
    '        if ($dt -gt 0.5) { $mcCpu = [Math]::Round([Math]::Min(100.0, [Math]::Max(0.0, (($curCpu - $prevCpu) / ($dt * $cores)) * 100.0)), 1) }',
    '      }',
    '      $prevCpu = $curCpu; $prevTs = $now;',
    '    }',
    '  } catch { break }',
    '  $gpuPct = -1.0; $vramMb = -1; $gpuTemp = -1;',
    '  if ($hasNv) {',
    '    try {',
    '      $nv = (& nvidia-smi.exe --query-gpu=utilization.gpu,memory.used,temperature.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1);',
    '      if ($nv) {',
    '        $parts = $nv.Split(",");',
    '        $tmp = 0.0;',
    '        if ($parts.Length -ge 1 -and [double]::TryParse($parts[0].Trim(), $numStyle, $inv, [ref]$tmp)) { $gpuPct = [Math]::Round([Math]::Min(100.0, [Math]::Max(0.0, $tmp)), 1) }',
    '        if ($parts.Length -ge 2 -and [double]::TryParse($parts[1].Trim(), $numStyle, $inv, [ref]$tmp)) { $vramMb = [int][Math]::Round($tmp) }',
    '        if ($parts.Length -ge 3 -and [double]::TryParse($parts[2].Trim(), $numStyle, $inv, [ref]$tmp)) { $gpuTemp = [int][Math]::Round($tmp) }',
    '      }',
    '    } catch {}',
    '  }',
    '  if ($gpuCounterFails -lt 2 -and ($gpuPct -lt 0 -or ($gpuPct -le 1.0 -and $vramMb -lt 250))) {',
    '    try {',
    '      $c = Get-Counter "\\GPU Engine(*engtype_3D)\\Utilization Percentage" -ErrorAction Stop;',
    '      $sum = ($c.CounterSamples | Measure-Object -Property CookedValue -Sum).Sum;',
    '      if ($null -ne $sum) {',
    '        $cPct = [Math]::Round([Math]::Min(100.0, [Math]::Max(0.0, [double]$sum)), 1);',
    '        if ($cPct -gt $gpuPct) { $gpuPct = $cPct }',
    '      }',
    '      $gpuCounterFails = 0;',
    '    } catch { $gpuCounterFails++ }',
    '  }',
    '  if ($vramMb -lt 0 -and $vramCounterFails -lt 2) {',
    '    try {',
    '      $vc = Get-Counter "\\GPU Adapter Memory(*)\\Dedicated Usage" -ErrorAction Stop;',
    '      $vsum = ($vc.CounterSamples | Measure-Object -Property CookedValue -Sum).Sum;',
    '      if ($null -ne $vsum -and $vsum -gt 0) { $vramMb = [int][Math]::Round([double]$vsum / 1MB) }',
    '      $vramCounterFails = 0;',
    '    } catch { $vramCounterFails++ }',
    '  }',
    '  $apps = $null;',
    '  if (($tick % 4) -eq 0) {',
    '    try {',
    '      $apps = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $mcPid -and $_.Id -ne $PID -and $_.WorkingSet64 -gt 80MB } | Group-Object ProcessName | ForEach-Object {',
    '        $mb = [int][Math]::Round((($_.Group | Measure-Object -Property WorkingSet64 -Sum).Sum) / 1MB);',
    '        [PSCustomObject]@{ name = $_.Name; ramMb = $mb }',
    '      } | Sort-Object ramMb -Descending | Select-Object -First 8);',
    '    } catch {}',
    '  }',
    '  $obj = [PSCustomObject]@{ mcRss = $mcRss; mcCpu = $mcCpu; gpuPct = $gpuPct; vramMb = $vramMb; gpuTemp = $gpuTemp; apps = $apps };',
    '  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 3));',
    '  [Console]::Out.Flush();',
    '  $tick++;',
    `  Start-Sleep -Seconds ${Math.max(5, Math.floor(intervalSec))};`,
    '}',
  ].join('\n');
}

/**
 * Low-overhead system load sampler bound to a single Minecraft launch lifecycle.
 * Writes atomic `sredizemye-sysload.json` inside `gameDir` so the last session's load
 * survives even if Minecraft crashes or closes before the player clicks "Отчёт БТ".
 */
export class SystemLoadMonitor {
  private active = false;
  private gameDir: string | null = null;
  private mcPid: number | null = null;
  private aggregator: SystemLoadAggregator | null = null;
  private prevCpuTimes: CpuTimesSnapshot | null = null;
  private prevCpuTimesAtMs = 0;
  private timer: NodeJS.Timeout | null = null;
  private firstUnixTimer: NodeJS.Timeout | null = null;
  private winHelper: ChildProcess | null = null;
  private winLineBuf = '';
  private tickIndex = 0;
  private sampling = false;

  // Linux per-PID CPU tracking
  private prevLinuxProcTicks = -1;
  private prevLinuxWallMs = 0;

  start(mcPid: number | undefined, gameDir: string): void {
    this.stop();
    if (!mcPid || mcPid <= 0) return;

    this.active = true;
    this.mcPid = mcPid;
    this.gameDir = gameDir;
    this.tickIndex = 0;
    this.prevCpuTimes = readCpuTimes();
    this.prevCpuTimesAtMs = Date.now();
    this.prevLinuxProcTicks = -1;
    this.prevLinuxWallMs = 0;
    const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
    this.aggregator = new SystemLoadAggregator(Date.now(), totalRamMb);

    // Clear stale previous-session load snapshot so an instant startup crash never attaches yesterday's metrics
    try {
      const stale = path.join(gameDir, SYSTEM_LOAD_FILENAME);
      if (fs.existsSync(stale)) fs.unlinkSync(stale);
    } catch {
      // ignore
    }

    if (process.platform === 'win32') {
      this.startWindowsHelper(mcPid);
    } else {
      // Take an initial sample after 4s so short sessions still capture real load, then every 15s
      this.firstUnixTimer = setTimeout(() => {
        this.firstUnixTimer = null;
        this.sampleUnix().catch(() => {});
      }, 4_000);
      this.firstUnixTimer.unref?.();

      this.timer = setInterval(() => {
        this.sampleUnix().catch(() => {});
      }, SAMPLE_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  stop(): void {
    this.active = false;
    if (this.firstUnixTimer) {
      clearTimeout(this.firstUnixTimer);
      this.firstUnixTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.winHelper) {
      try {
        this.winHelper.kill();
      } catch {
        // ignore
      }
      this.winHelper = null;
      this.winLineBuf = '';
    }
    this.flushToDisk();
    this.mcPid = null;
  }

  getLatestSnapshot(forGameDir?: string): DiagSystemLoadSnapshot | null {
    if (forGameDir && this.gameDir && this.gameDir !== forGameDir) return null;
    if (!this.aggregator || this.aggregator.getSampleCount() === 0) return null;
    return this.aggregator.buildSnapshot();
  }

  private startWindowsHelper(mcPid: number): void {
    const script = buildWindowsPersistentScript(mcPid, SAMPLE_INTERVAL_MS / 1000);
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      this.winHelper = child;
      child.stdout?.on('data', (chunk: Buffer) => {
        if (!this.active || this.winHelper !== child) return;
        this.winLineBuf += chunk.toString('utf8');
        if (this.winLineBuf.length > 64 * 1024) {
          this.winLineBuf = '';
          return;
        }
        let nl: number;
        while ((nl = this.winLineBuf.indexOf('\n')) >= 0) {
          const line = this.winLineBuf.slice(0, nl).trim();
          this.winLineBuf = this.winLineBuf.slice(nl + 1);
          if (line.startsWith('{')) {
            this.handleWindowsJsonLine(line);
          }
        }
      });
      child.on('exit', () => {
        if (this.winHelper === child) {
          this.winHelper = null;
        }
      });
      child.on('error', () => {
        if (this.winHelper === child) {
          this.winHelper = null;
        }
      });
    } catch {
      // Fallback: pure Node.js CPU/RAM timer without PowerShell
      this.timer = setInterval(() => {
        this.recordBasicCpuRamSample();
      }, SAMPLE_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  private handleWindowsJsonLine(line: string): void {
    if (!this.aggregator) return;
    try {
      const parsed = JSON.parse(line) as {
        mcRss?: number;
        mcCpu?: number;
        gpuPct?: number;
        vramMb?: number;
        gpuTemp?: number;
        apps?: Array<{ name?: string; ramMb?: number }> | { name?: string; ramMb?: number } | null;
      };
      const nowMs = Date.now();
      const curCpu = readCpuTimes();
      const sysCpuPct =
        this.prevCpuTimes && nowMs - this.prevCpuTimesAtMs >= 2_000
          ? computeCpuPercentDelta(this.prevCpuTimes, curCpu)
          : -1;
      this.prevCpuTimes = curCpu;
      this.prevCpuTimesAtMs = nowMs;

      const totalMb = Math.floor(os.totalmem() / (1024 * 1024));
      const freeMb = Math.floor(os.freemem() / (1024 * 1024));
      const usedMb = Math.max(0, totalMb - freeMb);

      let topApps: DiagBackgroundApp[] | undefined;
      if (parsed.apps) {
        const arr = Array.isArray(parsed.apps) ? parsed.apps : [parsed.apps];
        topApps = arr
          .filter((a) => a && typeof a.name === 'string' && typeof a.ramMb === 'number')
          .map((a) => ({
            name: sanitizeProcessName(a.name!),
            ramMb: Math.round(a.ramMb!),
          }))
          .filter((a) => a.ramMb >= 80 && !IGNORED_BG_PROCS.has(a.name.toLowerCase()))
          .slice(0, 5);
      }

      this.aggregator.record({
        tsMs: Date.now(),
        sysCpuPct,
        mcCpuPct: typeof parsed.mcCpu === 'number' ? parsed.mcCpu : -1,
        gpuPct: typeof parsed.gpuPct === 'number' ? parsed.gpuPct : -1,
        gpuTempC: typeof parsed.gpuTemp === 'number' ? parsed.gpuTemp : -1,
        vramUsedMb: typeof parsed.vramMb === 'number' ? parsed.vramMb : -1,
        sysRamUsedMb: usedMb,
        sysRamFreeMb: freeMb,
        sysRamTotalMb: totalMb,
        mcRssMb: typeof parsed.mcRss === 'number' ? parsed.mcRss : -1,
        topApps,
      });
      this.flushToDisk();
    } catch {
      // ignore malformed line
    }
  }

  private recordBasicCpuRamSample(): void {
    if (!this.aggregator) return;
    const nowMs = Date.now();
    const curCpu = readCpuTimes();
    const sysCpuPct =
      this.prevCpuTimes && nowMs - this.prevCpuTimesAtMs >= 2_000
        ? computeCpuPercentDelta(this.prevCpuTimes, curCpu)
        : -1;
    this.prevCpuTimes = curCpu;
    this.prevCpuTimesAtMs = nowMs;
    const totalMb = Math.floor(os.totalmem() / (1024 * 1024));
    const freeMb = Math.floor(os.freemem() / (1024 * 1024));
    this.aggregator.record({
      tsMs: Date.now(),
      sysCpuPct,
      mcCpuPct: -1,
      gpuPct: -1,
      gpuTempC: -1,
      vramUsedMb: -1,
      sysRamUsedMb: Math.max(0, totalMb - freeMb),
      sysRamFreeMb: freeMb,
      sysRamTotalMb: totalMb,
      mcRssMb: -1,
    });
    this.flushToDisk();
  }

  private async sampleUnix(): Promise<void> {
    if (!this.active || !this.aggregator || !this.mcPid || this.sampling) return;
    this.sampling = true;
    try {
      const nowMs = Date.now();
      const curCpu = readCpuTimes();
      const sysCpuPct =
        this.prevCpuTimes && nowMs - this.prevCpuTimesAtMs >= 2_000
          ? computeCpuPercentDelta(this.prevCpuTimes, curCpu)
          : -1;
      this.prevCpuTimes = curCpu;
      this.prevCpuTimesAtMs = nowMs;

      let totalMb = Math.floor(os.totalmem() / (1024 * 1024));
      let freeMb = Math.floor(os.freemem() / (1024 * 1024));
      const cores = Math.max(1, (os.cpus() || []).length);

      let mcCpuPct = -1;
      let mcRssMb = -1;
      let gpuPct = -1;
      let gpuTempC = -1;
      let vramUsedMb = -1;
      let topApps: DiagBackgroundApp[] | undefined;

      if (process.platform === 'darwin') {
        const vmOut = await execFileQuiet('vm_stat', [], 1500);
        if (vmOut) {
          const availMb = parseDarwinVmStatAvailableMb(vmOut);
          if (availMb !== null) {
            freeMb = Math.min(totalMb, Math.max(0, availMb));
          }
        }
        const psOut = await execFileQuiet('ps', ['-ax', '-o', 'pid=,pcpu=,rss=,comm='], 2500);
        if (psOut) {
          const appAgg = new Map<string, number>();
          for (const rawLine of psOut.split('\n')) {
            const m = rawLine.trim().match(/^(\d+)\s+([0-9.,]+)\s+(\d+)\s+(.+)$/);
            if (!m) continue;
            const pid = Number.parseInt(m[1], 10);
            const pcpu = Number.parseFloat(m[2].replace(',', '.'));
            const rssKb = Number.parseInt(m[3], 10);
            const rssMb = Math.round(rssKb / 1024);
            if (pid === this.mcPid) {
              mcCpuPct = Number.isFinite(pcpu) ? Math.min(100, Math.round((pcpu / cores) * 10) / 10) : -1;
              mcRssMb = rssMb;
            } else if (this.tickIndex % 4 === 0 && rssMb >= 80) {
              const name = sanitizeProcessName(m[4]);
              if (!IGNORED_BG_PROCS.has(name.toLowerCase())) {
                appAgg.set(name, (appAgg.get(name) ?? 0) + rssMb);
              }
            }
          }
          if (this.tickIndex % 4 === 0 && appAgg.size > 0) {
            topApps = Array.from(appAgg.entries())
              .map(([name, ramMb]) => ({ name, ramMb }))
              .sort((a, b) => b.ramMb - a.ramMb)
              .slice(0, 5);
          }
        }

        const ioregOut = await execFileQuiet('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], 2000);
        if (ioregOut) {
          const utilMatch = ioregOut.match(/"Device Utilization %"\s*=\s*(\d+)/);
          if (utilMatch) gpuPct = Math.min(100, Number.parseInt(utilMatch[1], 10));
          const memMatch = ioregOut.match(/"In use system memory"\s*=\s*(\d+)/);
          if (memMatch) vramUsedMb = Math.round(Number.parseInt(memMatch[1], 10) / (1024 * 1024));
        }
      } else {
        // Linux: accurate MemAvailable from /proc/meminfo (avoids counting page cache as used RAM)
        try {
          const memInfo = fs.readFileSync('/proc/meminfo', 'utf8');
          const parsedMem = parseLinuxMemAvailableMb(memInfo);
          if (parsedMem) {
            totalMb = parsedMem.totalMb;
            freeMb = parsedMem.freeMb;
          }
        } catch {
          // ignore
        }
        // Linux: zero-spawn /proc read for MC process
        try {
          const statusTxt = fs.readFileSync(`/proc/${this.mcPid}/status`, 'utf8');
          const rssM = statusTxt.match(/^VmRSS:\s+(\d+)\s+kB/m);
          if (rssM) mcRssMb = Math.round(Number.parseInt(rssM[1], 10) / 1024);
        } catch {
          // process exited
        }
        try {
          const statTxt = fs.readFileSync(`/proc/${this.mcPid}/stat`, 'utf8');
          const afterComm = statTxt.slice(statTxt.lastIndexOf(')') + 2).split(/\s+/);
          const utime = Number.parseInt(afterComm[11] || '0', 10);
          const stime = Number.parseInt(afterComm[12] || '0', 10);
          const totalTicks = utime + stime;
          const now = Date.now();
          if (this.prevLinuxProcTicks >= 0 && now - this.prevLinuxWallMs > 500) {
            const dtSec = (now - this.prevLinuxWallMs) / 1000;
            // Standard Linux USER_HZ = 100
            const cpuSec = (totalTicks - this.prevLinuxProcTicks) / 100;
            mcCpuPct = Math.min(100, Math.max(0, Math.round((cpuSec / (dtSec * cores)) * 1000) / 10));
          }
          this.prevLinuxProcTicks = totalTicks;
          this.prevLinuxWallMs = now;
        } catch {
          // ignore
        }

        // AMD/Intel DRM sysfs GPU busy %
        try {
          const busyPath = '/sys/class/drm/card0/device/gpu_busy_percent';
          if (fs.existsSync(busyPath)) {
            gpuPct = Number.parseInt(fs.readFileSync(busyPath, 'utf8').trim(), 10);
          }
          const vramPath = '/sys/class/drm/card0/device/mem_info_vram_used';
          if (fs.existsSync(vramPath)) {
            vramUsedMb = Math.round(Number.parseInt(fs.readFileSync(vramPath, 'utf8').trim(), 10) / (1024 * 1024));
          }
        } catch {
          // ignore
        }
        if (gpuPct < 0) {
          const nvOut = await execFileQuiet('nvidia-smi', [
            '--query-gpu=utilization.gpu,memory.used,temperature.gpu',
            '--format=csv,noheader,nounits',
          ], 1500);
          if (nvOut) {
            const parts = nvOut.trim().split('\n')[0].split(',');
            if (parts.length >= 3) {
              gpuPct = Number.parseFloat(parts[0].trim());
              vramUsedMb = Math.round(Number.parseFloat(parts[1].trim()));
              gpuTempC = Math.round(Number.parseFloat(parts[2].trim()));
            }
          }
        }
      }

      this.tickIndex++;
      if (!this.active || !this.aggregator) return;
      const usedMb = Math.max(0, totalMb - freeMb);
      this.aggregator.record({
        tsMs: Date.now(),
        sysCpuPct,
        mcCpuPct,
        gpuPct: Number.isFinite(gpuPct) ? gpuPct : -1,
        gpuTempC: Number.isFinite(gpuTempC) ? gpuTempC : -1,
        vramUsedMb: Number.isFinite(vramUsedMb) ? vramUsedMb : -1,
        sysRamUsedMb: usedMb,
        sysRamFreeMb: freeMb,
        sysRamTotalMb: totalMb,
        mcRssMb,
        topApps,
      });
      this.flushToDisk();
    } finally {
      this.sampling = false;
    }
  }

  private flushToDisk(): void {
    if (!this.gameDir || !this.aggregator || this.aggregator.getSampleCount() === 0) return;
    try {
      fs.mkdirSync(this.gameDir, { recursive: true });
      const target = path.join(this.gameDir, SYSTEM_LOAD_FILENAME);
      const tmp = `${target}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.aggregator.buildSnapshot()), 'utf8');
      renameSyncWithRetry(tmp, target);
    } catch {
      // best effort
    }
  }
}

export function readSavedSystemLoad(gameDir: string): DiagSystemLoadSnapshot | null {
  try {
    const file = path.join(gameDir, SYSTEM_LOAD_FILENAME);
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0 || st.size > 512 * 1024) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DiagSystemLoadSnapshot>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.sampleCount !== 'number') return null;
    return {
      schema: 1,
      startedAtMs: parsed.startedAtMs ?? 0,
      endedAtMs: parsed.endedAtMs ?? 0,
      durationSec: parsed.durationSec ?? 0,
      sampleCount: parsed.sampleCount,
      sysCpuAvgPct: typeof parsed.sysCpuAvgPct === 'number' ? parsed.sysCpuAvgPct : -1,
      sysCpuPeakPct: typeof parsed.sysCpuPeakPct === 'number' ? parsed.sysCpuPeakPct : -1,
      mcCpuAvgPct: typeof parsed.mcCpuAvgPct === 'number' ? parsed.mcCpuAvgPct : -1,
      mcCpuPeakPct: typeof parsed.mcCpuPeakPct === 'number' ? parsed.mcCpuPeakPct : -1,
      gpuAvgPct: typeof parsed.gpuAvgPct === 'number' ? parsed.gpuAvgPct : -1,
      gpuPeakPct: typeof parsed.gpuPeakPct === 'number' ? parsed.gpuPeakPct : -1,
      gpuTempPeakC: typeof parsed.gpuTempPeakC === 'number' ? parsed.gpuTempPeakC : -1,
      vramPeakMb: typeof parsed.vramPeakMb === 'number' ? parsed.vramPeakMb : -1,
      sysRamTotalMb: parsed.sysRamTotalMb ?? 0,
      sysRamUsedAvgMb: parsed.sysRamUsedAvgMb ?? 0,
      sysRamUsedPeakMb: parsed.sysRamUsedPeakMb ?? 0,
      sysRamPeakPct: parsed.sysRamPeakPct ?? 0,
      sysRamMinFreeMb: parsed.sysRamMinFreeMb ?? 0,
      mcRssAvgMb: typeof parsed.mcRssAvgMb === 'number' ? parsed.mcRssAvgMb : -1,
      mcRssPeakMb: typeof parsed.mcRssPeakMb === 'number' ? parsed.mcRssPeakMb : -1,
      topBackgroundApps: Array.isArray(parsed.topBackgroundApps) ? parsed.topBackgroundApps : [],
      timeline: Array.isArray(parsed.timeline) ? parsed.timeline : [],
    };
  } catch {
    return null;
  }
}
