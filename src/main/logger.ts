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
  [/(--accessToken\s+)(\S+)/gi, '$1[REDACTED]'],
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

export function redactSecrets(input: string, dynamicSecrets: Iterable<string> = []): string {
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  for (const sec of dynamicSecrets) {
    if (sec && sec.length >= 8 && out.includes(sec)) {
      out = out.split(sec).join('[REDACTED]');
    }
  }
  return out;
}

export class LauncherLogger {
  private entries: LogEntry[] = [];
  private listeners = new Set<(entry: LogEntry) => void>();
  private logFilePath: string | null = null;
  private logsDir: string | null = null;
  private writesSinceRotateCheck = 0;
  private dynamicSecrets = new Set<string>();
  private keyedSecrets = new Map<string, string>();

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
    return [...this.dynamicSecrets, ...this.keyedSecrets.values()];
  }

  registerSecret(secret: string | null | undefined): void {
    if (secret && secret.length >= 8) {
      this.dynamicSecrets.add(secret);
    }
  }

  setSecret(key: string, secret: string | null | undefined): void {
    if (secret && secret.length >= 8) {
      this.keyedSecrets.set(key, secret);
    } else {
      this.keyedSecrets.delete(key);
    }
  }

  clearSecret(key: string): void {
    this.keyedSecrets.delete(key);
  }

  clearSecrets(): void {
    this.dynamicSecrets.clear();
  }

  onLog(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getRecent(): LogEntry[] {
    return [...this.entries];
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
    if (this.entries.length > MAX_MEMORY_LOGS) {
      this.entries.shift();
    }
    if (this.logFilePath) {
      try {
        this.writesSinceRotateCheck++;
        if (this.writesSinceRotateCheck >= ROTATE_CHECK_EVERY) {
          this.writesSinceRotateCheck = 0;
          this.maybeRotateLog();
        }
        fs.appendFileSync(this.logFilePath, `[${entry.ts}] [${level.toUpperCase()}] [${source}] ${safe}\n`, 'utf8');
      } catch {
        // best effort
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
    const zip = new AdmZip();
    const secrets = this.allSecrets();
    const summaryText = redactSecrets(JSON.stringify(extraSummary, null, 2), secrets);
    zip.addFile('summary.json', Buffer.from(summaryText, 'utf8'));

    if (this.logFilePath && fs.existsSync(this.logFilePath)) {
      const content = redactSecrets(readTailUtf8(this.logFilePath, MAX_DIAGNOSTICS_LOG_BYTES), secrets);
      zip.addFile('launcher.log', Buffer.from(content, 'utf8'));
    } else {
      const mem = this.entries.map((e) => `[${e.ts}] [${e.level}] [${e.source}] ${e.text}`).join('\n');
      zip.addFile('launcher.log', Buffer.from(redactSecrets(mem, secrets), 'utf8'));
    }

    const mcLatestLog = path.join(gameDir, 'logs', 'latest.log');
    if (fs.existsSync(mcLatestLog)) {
      const raw = readTailUtf8(mcLatestLog, MAX_DIAGNOSTICS_LOG_BYTES);
      zip.addFile('minecraft-latest.log', Buffer.from(redactSecrets(raw, secrets), 'utf8'));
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
