import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import type { LogEntry } from '../shared/types';

const MAX_MEMORY_LOGS = 800;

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
  private dynamicSecrets = new Set<string>();

  constructor(logsDir?: string) {
    if (logsDir) {
      fs.mkdirSync(logsDir, { recursive: true });
      this.logFilePath = path.join(logsDir, 'launcher.log');
      try {
        if (fs.existsSync(this.logFilePath) && fs.statSync(this.logFilePath).size > 5 * 1024 * 1024) {
          const prev = path.join(logsDir, 'launcher.prev.log');
          fs.renameSync(this.logFilePath, prev);
        }
      } catch {
        // ignore rotation failure
      }
    }
  }

  registerSecret(secret: string | null | undefined): void {
    if (secret && secret.length >= 8) {
      this.dynamicSecrets.add(secret);
    }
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
    const safe = redactSecrets(text, this.dynamicSecrets);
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
    const summaryText = redactSecrets(JSON.stringify(extraSummary, null, 2), this.dynamicSecrets);
    zip.addFile('summary.json', Buffer.from(summaryText, 'utf8'));

    if (this.logFilePath && fs.existsSync(this.logFilePath)) {
      const content = redactSecrets(fs.readFileSync(this.logFilePath, 'utf8'), this.dynamicSecrets);
      zip.addFile('launcher.log', Buffer.from(content, 'utf8'));
    } else {
      const mem = this.entries.map((e) => `[${e.ts}] [${e.level}] [${e.source}] ${e.text}`).join('\n');
      zip.addFile('launcher.log', Buffer.from(redactSecrets(mem, this.dynamicSecrets), 'utf8'));
    }

    const mcLatestLog = path.join(gameDir, 'logs', 'latest.log');
    if (fs.existsSync(mcLatestLog)) {
      const raw = fs.readFileSync(mcLatestLog, 'utf8');
      zip.addFile('minecraft-latest.log', Buffer.from(redactSecrets(raw, this.dynamicSecrets), 'utf8'));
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
        const raw = fs.readFileSync(path.join(crashDir, c.name), 'utf8');
        zip.addFile(`crash-reports/${c.name}`, Buffer.from(redactSecrets(raw, this.dynamicSecrets), 'utf8'));
      }
    }

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    zip.writeZip(outputPath);
    return outputPath;
  }
}
