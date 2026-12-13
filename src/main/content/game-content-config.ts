import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { renameSyncWithRetry } from '../sync/mirror-net';

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function assertSafeSingleSegment(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Некорректное имя файла');
  }
  if (
    !raw ||
    raw === '.' ||
    raw === '..' ||
    raw.includes('/') ||
    raw.includes('\\') ||
    raw.includes('\0') ||
    /[\x00-\x1f]/.test(raw) ||
    WINDOWS_RESERVED_NAMES.test(raw)
  ) {
    throw new Error(`Недопустимое имя файла контента: ${raw}`);
  }
  return raw;
}

export function sanitizeZipFilename(raw: string): string {
  const leaf = assertSafeSingleSegment(raw);
  if (leaf !== leaf.trim() || !leaf.toLowerCase().endsWith('.zip') || leaf.length <= 4) {
    throw new Error(`Допускаются только .zip архивы (получено: ${leaf})`);
  }
  return leaf;
}

export function sanitizeExistingContentEntry(raw: string): string {
  return assertSafeSingleSegment(raw);
}

export function assertNoSymlinkSegments(baseDir: string, relSegments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  if (fs.existsSync(resolvedBase) && fs.lstatSync(resolvedBase).isSymbolicLink()) {
    throw new Error(`Каталог является символической ссылкой: ${resolvedBase}`);
  }
  let cur = resolvedBase;
  for (const seg of relSegments) {
    cur = path.join(cur, seg);
    const resolvedCur = path.resolve(cur);
    if (resolvedCur !== resolvedBase && !resolvedCur.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Выход за пределы каталога экземпляра запрещён: ${seg}`);
    }
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error(`Обнаружена символическая ссылка на пути: ${relSegments.join('/')}`);
    }
  }
  return cur;
}

function writeTextAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.srz-tmp-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    renameSyncWithRetry(tmp, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

function unescapePropertiesValue(val: string): string {
  let out = '';
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (ch === '\\' && i + 1 < val.length) {
      const next = val[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'u' && i + 4 < val.length) {
        const hex = val.slice(i + 1, i + 5);
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          out += String.fromCharCode(code);
          i += 4;
        } else {
          out += 'u';
        }
      } else {
        out += next;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

export function escapePropertiesValue(val: string): string {
  let out = '';
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    const code = val.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === ':' || ch === '=' || ch === '#' || ch === '!') out += `\\${ch}`;
    else if (i === 0 && ch === ' ') out += '\\ ';
    else if (code < 0x20 || code > 0x7e) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += ch;
    }
  }
  return out;
}

export function readActiveShader(gameDir: string, includeDisabled = false): string | null {
  const irisPath = assertNoSymlinkSegments(gameDir, ['config', 'iris.properties']);
  if (!fs.existsSync(irisPath)) return null;

  let raw = '';
  try {
    raw = fs.readFileSync(irisPath, 'utf8');
  } catch {
    return null;
  }

  let enableShaders: boolean | null = null;
  let shaderPack = '';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.replace(/^[ \t\f]+/, '');
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).replace(/^[ \t\f]+/, '');
    if (key === 'enableShaders') {
      enableShaders = rawVal.trim().toLowerCase() === 'true';
    } else if (key === 'shaderPack') {
      shaderPack = unescapePropertiesValue(rawVal);
    }
  }

  if (enableShaders === false && !includeDisabled) return null;
  if (!shaderPack || shaderPack === '(internal)' || shaderPack.trim().toLowerCase() === 'off') {
    return null;
  }
  return shaderPack;
}

export function setActiveShader(gameDir: string, filename: string | null): void {
  const cleanName = filename !== null ? sanitizeExistingContentEntry(filename) : null;
  const irisPath = assertNoSymlinkSegments(gameDir, ['config', 'iris.properties']);

  const existingLines = fs.existsSync(irisPath)
    ? fs.readFileSync(irisPath, 'utf8').split(/\r?\n/)
    : ['# Iris configuration managed with Sredizemye Launcher'];

  let sawEnable = false;
  let sawPack = false;
  const nextLines: string[] = [];

  for (const line of existingLines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#') && !trimmed.startsWith('!')) {
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx).trim();
        if (key === 'enableShaders') {
          if (!sawEnable) {
            nextLines.push(`enableShaders=${cleanName !== null ? 'true' : 'false'}`);
            sawEnable = true;
          }
          continue;
        }
        if (key === 'shaderPack') {
          if (!sawPack) {
            nextLines.push(
              `shaderPack=${cleanName !== null ? escapePropertiesValue(cleanName) : ''}`,
            );
            sawPack = true;
          }
          continue;
        }
      }
    }
    nextLines.push(line);
  }

  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
    nextLines.pop();
  }
  if (!sawEnable) {
    nextLines.push(`enableShaders=${cleanName !== null ? 'true' : 'false'}`);
  }
  if (!sawPack) {
    nextLines.push(`shaderPack=${cleanName !== null ? escapePropertiesValue(cleanName) : ''}`);
  }

  writeTextAtomic(irisPath, nextLines.join('\n') + '\n');
}

function parseResourcePacksLine(rawValue: string): string[] {
  try {
    const parsed = JSON.parse(rawValue.trim());
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // ignore malformed value
  }
  return ['vanilla', 'mod_resources'];
}

export function readActiveResourcePacks(gameDir: string): string[] {
  const optionsPath = assertNoSymlinkSegments(gameDir, ['options.txt']);
  if (!fs.existsSync(optionsPath)) return [];

  let raw = '';
  try {
    raw = fs.readFileSync(optionsPath, 'utf8');
  } catch {
    return [];
  }

  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('resourcePacks:')) {
      const entries = parseResourcePacksLine(line.slice('resourcePacks:'.length));
      return entries
        .filter((item) => item.startsWith('file/'))
        .map((item) => item.slice('file/'.length));
    }
  }
  return [];
}

export function setResourcePackEnabled(
  gameDir: string,
  filename: string,
  enabled: boolean,
): void {
  const cleanName = sanitizeExistingContentEntry(filename);
  const packEntry = `file/${cleanName}`;
  const optionsPath = assertNoSymlinkSegments(gameDir, ['options.txt']);

  const existingLines = fs.existsSync(optionsPath)
    ? fs.readFileSync(optionsPath, 'utf8').split(/\r?\n/)
    : [];

  let foundLine = false;
  const nextLines: string[] = [];

  for (const line of existingLines) {
    if (line.startsWith('resourcePacks:')) {
      if (foundLine) continue;
      foundLine = true;
      const current = parseResourcePacksLine(line.slice('resourcePacks:'.length));
      const filtered = current.filter((item) => item !== packEntry);
      if (enabled) {
        filtered.push(packEntry);
      }
      nextLines.push(`resourcePacks:${JSON.stringify(filtered)}`);
    } else {
      nextLines.push(line);
    }
  }

  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
    nextLines.pop();
  }
  if (!foundLine) {
    const base = ['vanilla', 'mod_resources'];
    if (enabled) base.push(packEntry);
    nextLines.push(`resourcePacks:${JSON.stringify(base)}`);
  }

  writeTextAtomic(optionsPath, nextLines.join('\n') + '\n');
}
