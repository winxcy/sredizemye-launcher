import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import type { LogEntry } from '../shared/types';

const MAX_MEMORY_LOGS = 800;
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DIAGNOSTICS_LOG_BYTES = 2 * 1024 * 1024;
const ROTATE_CHECK_EVERY = 200;

function readTailUtf8(filePath: string, maxBytes: number): string {
  const st = fs.statSync(filePath);
  if (st.size <= maxBytes) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    return `[... truncated first ${start} bytes ...]\n` + buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(--(?:accessToken|clientToken|totpToken|password)(?:,\s*|=|\s+))([^\s,\]]+)/gi, '$1[REDACTED]'],
  [/("accessToken"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
  [/("password"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
  [/("totpToken"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
  [/("clientToken"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
  [/("githubToken"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
  [/("pterodactylApiKey"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3'],
  [/(Authorization:\s*Bearer\s+)(\S+)/gi, '$1[REDACTED]'],
  [/\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]'],
  [/\bptl[ca]_[A-Za-z0-9]{10,}\b/g, '[REDACTED_PTERO_KEY]'],
];

const SECRET_PRECHECK_RE =
  /accessToken|password|totpToken|clientToken|githubToken|pterodactylApiKey|Authorization|gh[pous]_|github_pat_|ptl[ca]_/i;

export function redactSecrets(input: string, dynamicSecrets: Iterable<string> = []): string {
  let out = input;
  if (SECRET_PRECHECK_RE.test(out)) {
    for (const [pattern, replacement] of SECRET_PATTERNS) {
      out = out.replace(pattern, replacement);
    }
  }
  for (const sec of dynamicSecrets) {
    if (sec && sec.length >= 8 && out.includes(sec)) {
      out = out.split(sec).join('[REDACTED]');
    }
  }
  return out;
}

const LOG_FLUSH_INTERVAL_MS = 200;
const LOG_FLUSH_MAX_BYTES = 16 * 1024;

export class LauncherLogger {
  private entries: LogEntry[] = [];
  private entriesHead = 0;
  private listeners = new Set<(entry: LogEntry) => void>();
  private cursor = 0;
  private logFilePath: string | null = null;
  private logsDir: string | null = null;
  private writesSinceRotateCheck = 0;
  private dynamicSecrets = new Set<string>();
  private keyedSecrets = new Map<string, string>();
  private cachedSecrets: string[] | null = [];
  private pendingChunks: string[] = [];
  private pendingBytes = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushingAsync = false;

  constructor(logsDir?: string) {
    if (logsDir) {
      fs.mkdirSync(logsDir, { recursive: true });
      this.logsDir = logsDir;
      this.logFilePath = path.join(logsDir, 'launcher.log');
      this.maybeRotateLog();
    }
  }

  private maybeRotateLog(): void {
    if (!this.logFilePath || !this.logsDir) return;
    try {
      if (fs.existsSync(this.logFilePath) && fs.statSync(this.logFilePath).size > MAX_LOG_FILE_BYTES) {
        const prev = path.join(this.logsDir, 'launcher.prev.log');
        fs.renameSync(this.logFilePath, prev);
      }
    } catch {
      // ignore rotation failure
    }
  }

  private allSecrets(): string[] {
    if (this.cachedSecrets === null) {
      this.cachedSecrets = [...this.dynamicSecrets, ...this.keyedSecrets.values()];
    }
    return this.cachedSecrets;
  }

  registerSecret(secret: string | null | undefined): void {
    if (secret && secret.length >= 8) {
      this.dynamicSecrets.add(secret);
      this.cachedSecrets = null;
    }
  }

  setSecret(key: string, secret: string | null | undefined): void {
    if (secret && secret.length >= 8) {
      this.keyedSecrets.set(key, secret);
    } else {
      this.keyedSecrets.delete(key);
    }
    this.cachedSecrets = null;
  }

  clearSecret(key: string): void {
    this.keyedSecrets.delete(key);
    this.cachedSecrets = null;
  }

  clearSecrets(): void {
    this.dynamicSecrets.clear();
    this.cachedSecrets = null;
  }

  onLog(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getRecent(): LogEntry[] {
    return this.entriesHead > 0 ? this.entries.slice(this.entriesHead) : [...this.entries];
  }

  // Only the visible log drawer requests deltas. No renderer traffic while Minecraft runs.
  readSince(after?: unknown) {
    const known = typeof after === 'number' && Number.isSafeInteger(after) && after >= 0 && after <= this.cursor;
    const count = Math.min(500, known ? this.cursor - after : this.cursor);
    return { cursor: this.cursor, entries: count ? this.entries.slice(-count) : [] };
  }

  private scheduleAsyncFlush(): void {
    if (this.flushTimer || !this.logFilePath) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushAsync();
    }, LOG_FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  private flushAsync(): void {
    if (this.flushingAsync || !this.logFilePath || this.pendingChunks.length === 0) return;
    const payload = this.pendingChunks.join('');
    this.pendingChunks.length = 0;
    this.pendingBytes = 0;
    this.flushingAsync = true;
    const target = this.logFilePath;
    if (this.writesSinceRotateCheck >= ROTATE_CHECK_EVERY) {
      this.writesSinceRotateCheck = 0;
      this.maybeRotateLog();
    }
    fs.promises
      .appendFile(target, payload, 'utf8')
      .catch(() => {
        // best effort
      })
      .finally(() => {
        this.flushingAsync = false;
        if (this.pendingChunks.length > 0) {
          this.scheduleAsyncFlush();
        }
      });
  }

  flushSync(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.logFilePath || this.pendingChunks.length === 0) return;
    const payload = this.pendingChunks.join('');
    this.pendingChunks.length = 0;
    this.pendingBytes = 0;
    try {
      if (this.writesSinceRotateCheck >= ROTATE_CHECK_EVERY) {
        this.writesSinceRotateCheck = 0;
        this.maybeRotateLog();
      }
      fs.appendFileSync(this.logFilePath, payload, 'utf8');
    } catch {
      // best effort
    }
  }

  log(level: LogEntry['level'], source: string, text: string): void {
    const safe = redactSecrets(text, this.allSecrets());
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      source,
      text: safe,
    };
    this.entries.push(entry);
    this.cursor++;
    if (this.entries.length - this.entriesHead > MAX_MEMORY_LOGS) {
      this.entriesHead++;
      if (this.entriesHead >= MAX_MEMORY_LOGS) {
        this.entries = this.entries.slice(this.entriesHead);
        this.entriesHead = 0;
      }
    }
    if (this.logFilePath) {
      const line = `[${entry.ts}] [${level.toUpperCase()}] [${source}] ${safe}\n`;
      this.writesSinceRotateCheck++;
      this.pendingChunks.push(line);
      this.pendingBytes += line.length;
      if (this.pendingBytes >= LOG_FLUSH_MAX_BYTES) {
        if (this.flushTimer) {
          clearTimeout(this.flushTimer);
          this.flushTimer = null;
        }
        this.flushAsync();
      } else {
        this.scheduleAsyncFlush();
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // ignore
      }
    }
  }

  info(source: string, text: string): void {
    this.log('info', source, text);
  }

  warn(source: string, text: string): void {
    this.log('warn', source, text);
  }

  error(source: string, text: string): void {
    this.log('error', source, text);
  }

  game(text: string, isStderr = false): void {
    const level: LogEntry['level'] =
      isStderr || /\/(?:ERROR|FATAL)\]|(?:^|\s)(?:Exception|Crash):|Caused by:/i.test(text)
        ? 'error'
        : /\/WARN\]/i.test(text)
          ? 'warn'
          : 'game';
    this.log(level, 'minecraft', text);
  }

  exportDiagnosticsZip(outputPath: string, gameDir: string, extraSummary: Record<string, unknown>): string {
    this.flushSync();
    const zip = new AdmZip();
    const secrets = this.allSecrets();
    const summaryText = redactSecrets(JSON.stringify(extraSummary, null, 2), secrets);
    zip.addFile('summary.json', Buffer.from(summaryText, 'utf8'));

    if (this.logFilePath && fs.existsSync(this.logFilePath)) {
      const content = redactSecrets(readTailUtf8(this.logFilePath, MAX_DIAGNOSTICS_LOG_BYTES), secrets);
      zip.addFile('launcher.log', Buffer.from(content, 'utf8'));
    } else {
      const mem = this.getRecent().map((e) => `[${e.ts}] [${e.level}] [${e.source}] ${e.text}`).join('\n');
      zip.addFile('launcher.log', Buffer.from(redactSecrets(mem, secrets), 'utf8'));
    }

    const mcLatestLog = path.join(gameDir, 'logs', 'latest.log');
    if (fs.existsSync(mcLatestLog)) {
      const raw = readTailUtf8(mcLatestLog, MAX_DIAGNOSTICS_LOG_BYTES);
      zip.addFile('minecraft-latest.log', Buffer.from(redactSecrets(raw, secrets), 'utf8'));
    }

    const perfTelemetry = path.join(gameDir, 'sredizemye-perf-telemetry.json');
    if (fs.existsSync(perfTelemetry)) {
      try {
        const raw = readTailUtf8(perfTelemetry, 512 * 1024);
        zip.addFile('sredizemye-perf-telemetry.json', Buffer.from(redactSecrets(raw, secrets), 'utf8'));
      } catch {
        // ignore unreadable telemetry
      }
    }

    const sysLoadFile = path.join(gameDir, 'sredizemye-sysload.json');
    if (fs.existsSync(sysLoadFile)) {
      try {
        const raw = readTailUtf8(sysLoadFile, 512 * 1024);
        zip.addFile('sredizemye-sysload.json', Buffer.from(redactSecrets(raw, secrets), 'utf8'));
      } catch {
        // ignore unreadable sysload
      }
    }

    const crashDir = path.join(gameDir, 'crash-reports');
    if (fs.existsSync(crashDir)) {
      const crashes = fs
        .readdirSync(crashDir)
        .filter((f) => f.endsWith('.txt'))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(crashDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 3);
      for (const c of crashes) {
        const raw = readTailUtf8(path.join(crashDir, c.name), MAX_DIAGNOSTICS_LOG_BYTES);
        zip.addFile(`crash-reports/${c.name}`, Buffer.from(redactSecrets(raw, secrets), 'utf8'));
      }
    }

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    zip.writeZip(outputPath);
    return outputPath;
  }
}
