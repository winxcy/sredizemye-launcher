import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import type { MirrorMode } from '../../shared/types';
import { MIRRORS, NETWORK_TIMEOUTS } from '../../shared/constants';
import type { LauncherLogger } from '../logger';

const MAX_UNKNOWN_DOWNLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB hard safety cap
const MAX_TEXT_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MiB cap for JSON/sig text responses

export interface FetchTextResult {
  status: number;
  notModified: boolean;
  text: string;
  etag?: string;
  sourceUrl: string;
  sourceLabel: string;
}

export interface DownloadOptions {
  urls: string[];
  destPath: string;
  expectedSize?: number;
  expectedSha256?: string;
  expectedSha1?: string;
  expectedSha512?: string;
  allowedRedirectOrigin?: string;
  signal?: AbortSignal;
  onProgress?: (downloaded: number, total: number, sourceLabel: string) => void;
}

/**
 * Windows-safe atomic rename with bounded backoff for transient EPERM / EBUSY / EACCES
 * caused by Windows Defender or antivirus scanners briefly holding a file handle.
 */
export function renameSyncWithRetry(src: string, dest: string, maxAttempts = 6): void {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY';
      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      // Bounded synchronous sleep (30ms, 60ms, 120ms, ...)
      const delayMs = Math.min(400, 30 * Math.pow(2, attempt - 1));
      const sab = new SharedArrayBuffer(4);
      Atomics.wait(new Int32Array(sab), 0, 0, delayMs);
    }
  }
  throw lastErr;
}

export function labelForUrl(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('bmclapi')) return 'BMCLAPI';
    if (host.includes('modrinth')) return 'Modrinth';
    if (host.includes('tuna.tsinghua')) return 'TUNA (Tsinghua)';
    if (host.includes('adoptium')) return 'Adoptium';
    if (host.includes('github')) return 'GitHub';
    if (host.includes('pages.dev') || host.includes('r2.dev')) return 'Cloudflare';
    if (host.includes('neoforged')) return 'NeoForge';
    if (host.includes('mojang') || host.includes('minecraft.net')) return 'Mojang';
    if (host.includes('ely.by')) return 'Ely.by';
    if (host === '127.0.0.1' || host === 'localhost') return 'Local';
    return host;
  } catch {
    return 'HTTPS';
  }
}

export function orderUrlsForMode(
  urls: string[],
  mode: MirrorMode,
  hostCooldowns: Map<string, number>,
): string[] {
  const unique = Array.from(new Set(urls.filter((u) => /^https?:\/\//i.test(u))));
  const now = Date.now();

  const score = (url: string, idx: number): number => {
    let s = idx * 10;
    try {
      const host = new URL(url).hostname.toLowerCase();
      const isChinaMirror =
        host.includes('bmclapi') || host.includes('tuna.tsinghua') || host.includes('npmmirror');

      if (mode === 'china') {
        s += isChinaMirror ? -100 : 0;
      } else if (mode === 'official') {
        s += isChinaMirror ? 100 : -50;
      }

      const cooldownUntil = hostCooldowns.get(host) ?? 0;
      if (cooldownUntil > now) {
        s += 500;
      }
    } catch {
      s += 1000;
    }
    return s;
  };

  return unique
    .map((url, idx) => ({ url, s: score(url, idx) }))
    .sort((a, b) => a.s - b.s)
    .map((x) => x.url);
}

export function buildCategoryMirrorUrls(originalUrl: string, mode: MirrorMode): string[] {
  const list = [originalUrl];
  const B = MIRRORS.bmclapi;

  if (originalUrl.startsWith('https://piston-meta.mojang.com/')) {
    list.push(originalUrl.replace('https://piston-meta.mojang.com/', `${B}/`));
  } else if (originalUrl.startsWith('https://launchermeta.mojang.com/')) {
    list.push(originalUrl.replace('https://launchermeta.mojang.com/', `${B}/`));
  } else if (originalUrl.startsWith('https://launcher.mojang.com/')) {
    list.push(originalUrl.replace('https://launcher.mojang.com/', `${B}/`));
  } else if (originalUrl.startsWith('https://piston-data.mojang.com/')) {
    list.push(originalUrl.replace('https://piston-data.mojang.com/', `${B}/`));
  } else if (originalUrl.startsWith('https://resources.download.minecraft.net/')) {
    list.push(originalUrl.replace('https://resources.download.minecraft.net/', `${B}/assets/`));
  } else if (originalUrl.startsWith('https://libraries.minecraft.net/')) {
    list.push(originalUrl.replace('https://libraries.minecraft.net/', `${B}/maven/`));
  } else if (originalUrl.startsWith('https://maven.neoforged.net/releases/')) {
    list.push(originalUrl.replace('https://maven.neoforged.net/releases/', `${B}/maven/`));
  } else if (originalUrl.startsWith('https://maven.minecraftforge.net/')) {
    list.push(originalUrl.replace('https://maven.minecraftforge.net/', `${B}/maven/`));
  }

  return orderUrlsForMode(list, mode, new Map());
}

export class MirrorNetworkClient {
  private hostCooldowns = new Map<string, number>();
  private mode: MirrorMode = 'auto';

  constructor(
    private logger: LauncherLogger,
    initialMode: MirrorMode = 'auto',
  ) {
    this.mode = initialMode;
  }

  setMode(mode: MirrorMode): void {
    this.mode = mode;
  }

  getMode(): MirrorMode {
    return this.mode;
  }

  private markHostUnhealthy(url: string, durationMs = 60_000): void {
    try {
      const host = new URL(url).hostname.toLowerCase();
      this.hostCooldowns.set(host, Date.now() + durationMs);
    } catch {
      // ignore
    }
  }

  async fetchTextWithFallback(
    urls: string[],
    opts: {
      timeoutMs?: number;
      etag?: string;
      expectJson?: boolean;
      signal?: AbortSignal;
      headers?: Record<string, string>;
    } = {},
  ): Promise<FetchTextResult> {
    const ordered = orderUrlsForMode(urls, this.mode, this.hostCooldowns);
    if (ordered.length === 0) {
      throw new Error('Нет доступных URL для загрузки');
    }
    const timeoutMs = opts.timeoutMs ?? NETWORK_TIMEOUTS.manifestTotalMs;
    const errors: string[] = [];

    for (const url of ordered) {
      if (opts.signal?.aborted) {
        throw new Error('Загрузка отменена пользователем');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onOuterAbort = () => controller.abort();
      opts.signal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const headers: Record<string, string> = {
          'User-Agent': 'SredizemyeLauncher/1.0',
          ...(opts.headers ?? {}),
        };
        if (opts.etag) {
          headers['If-None-Match'] = opts.etag;
        }
        const resp = await fetch(url, {
          headers,
          redirect: 'follow',
          signal: controller.signal,
        });

        if (resp.status === 304) {
          return {
            status: 304,
            notModified: true,
            text: '',
            etag: resp.headers.get('etag') ?? opts.etag,
            sourceUrl: url,
            sourceLabel: labelForUrl(url),
          };
        }

        if (resp.status === 429) {
          const retryAfter = Number(resp.headers.get('retry-after') || '5');
          this.markHostUnhealthy(url, Math.min(Math.max(retryAfter, 5), 120) * 1000);
          throw new Error('HTTP 429 (rate limited)');
        }

        if (!resp.ok) {
          if (resp.status >= 500) this.markHostUnhealthy(url);
          throw new Error(`HTTP ${resp.status}`);
        }

        const contentLen = Number(resp.headers.get('content-length') || '0');
        if (contentLen > MAX_TEXT_RESPONSE_BYTES) {
          throw new Error(`Слишком большой текстовый ответ (${contentLen} байт)`);
        }

        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > MAX_TEXT_RESPONSE_BYTES) {
          throw new Error(`Слишком большой текстовый ответ (${buf.length} байт)`);
        }
        const text = buf.toString('utf8');

        const trimmed = text.trimStart().toLowerCase();
        if (
          contentType.includes('text/html') ||
          trimmed.startsWith('<!doctype html') ||
          trimmed.startsWith('<html')
        ) {
          this.markHostUnhealthy(url);
          throw new Error('Получена HTML-страница вместо данных (возможна блокировка/заглушка)');
        }

        if (opts.expectJson) {
          JSON.parse(text);
        }

        return {
          status: resp.status,
          notModified: false,
          text,
          etag: resp.headers.get('etag') ?? undefined,
          sourceUrl: url,
          sourceLabel: labelForUrl(url),
        };
      } catch (err) {
        if (opts.signal?.aborted) {
          throw new Error('Загрузка отменена пользователем');
        }
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${labelForUrl(url)}: ${msg}`);
        this.markHostUnhealthy(url, 45_000);
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onOuterAbort);
      }
    }

    throw new Error(`Все зеркала недоступны (${errors.join('; ')})`);
  }

  /**
   * Stream-download a binary artifact to a unique per-attempt temp file, enforcing byte limits
   * DURING transfer (preventing disk exhaustion), checking MIME + size + SHA-256/SHA-1, and
   * atomically renaming with Windows Defender retry backoff.
   */
  async downloadFile(opts: DownloadOptions): Promise<{ sourceLabel: string; sha256: string; size: number }> {
    const ordered = orderUrlsForMode(opts.urls, this.mode, this.hostCooldowns);
    if (ordered.length === 0) {
      throw new Error(`Нет URL для скачивания ${path.basename(opts.destPath)}`);
    }

    // Normalize negative/unknown sizes (e.g. XMCL Fabric entries with size: -1) to undefined
    const expectedSize =
      typeof opts.expectedSize === 'number' && opts.expectedSize > 0 ? opts.expectedSize : undefined;
    const maxAllowedBytes = expectedSize ?? MAX_UNKNOWN_DOWNLOAD_BYTES;

    fs.mkdirSync(path.dirname(opts.destPath), { recursive: true });
    const errors: string[] = [];

    for (const url of ordered) {
      if (opts.signal?.aborted) {
        throw new Error('Загрузка отменена пользователем');
      }

      const sourceLabel = labelForUrl(url);
      // Exclusive per-attempt temp file so concurrent workers/retries can never clobber each other
      const partPath = `${opts.destPath}.part-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      opts.signal?.addEventListener('abort', onOuterAbort, { once: true });

      let stallTimer: NodeJS.Timeout | null = null;
      const resetStall = (ms: number) => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => controller.abort(), ms);
      };

      try {
        resetStall(NETWORK_TIMEOUTS.ttfbMs);
        let currentUrl = url;
        let resp: Response;
        if (opts.allowedRedirectOrigin) {
          let hops = 0;
          while (true) {
            resp = await fetch(currentUrl, {
              headers: { 'User-Agent': 'SredizemyeLauncher/1.0' },
              redirect: 'manual',
              signal: controller.signal,
            });
            if (resp.status >= 300 && resp.status < 400) {
              const loc = resp.headers.get('location');
              if (!loc || ++hops > 5) {
                throw new Error('Слишком много перенаправлений или отсутствует Location');
              }
              const nextUrl = new URL(loc, currentUrl);
              if (nextUrl.origin !== opts.allowedRedirectOrigin) {
                throw new Error(`Перенаправление на недоверенный источник: ${nextUrl.origin}`);
              }
              currentUrl = nextUrl.toString();
              continue;
            }
            break;
          }
        } else {
          resp = await fetch(url, {
            headers: { 'User-Agent': 'SredizemyeLauncher/1.0' },
            redirect: 'follow',
            signal: controller.signal,
          });
        }

        if (resp.status === 429) {
          const retryAfter = Number(resp.headers.get('retry-after') || '5');
          this.markHostUnhealthy(url, Math.min(Math.max(retryAfter, 5), 120) * 1000);
          throw new Error('HTTP 429');
        }
        if (!resp.ok) {
          if (resp.status >= 500) this.markHostUnhealthy(url);
          throw new Error(`HTTP ${resp.status}`);
        }

        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html')) {
          this.markHostUnhealthy(url);
          throw new Error('Зеркало вернуло HTML вместо файла');
        }
        if (!resp.body) {
          throw new Error('Пустое тело ответа');
        }

        const headerTotal = Number(resp.headers.get('content-length') || '0');
        if (headerTotal > maxAllowedBytes) {
          throw new Error(`Размер ответа (${headerTotal}) превышает допустимый лимит (${maxAllowedBytes})`);
        }
        const total = expectedSize ?? (headerTotal > 0 ? headerTotal : 0);

        const hash256 = crypto.createHash('sha256');
        const hash1 = crypto.createHash('sha1');
        const hash512 = opts.expectedSha512 ? crypto.createHash('sha512') : null;
        let downloaded = 0;

        const outStream = fs.createWriteStream(partPath, { flags: 'wx' });
        const nodeStream = Readable.fromWeb(resp.body as import('stream/web').ReadableStream);

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            controller.abort();
            nodeStream.destroy();
            outStream.destroy();
            reject(err);
          };

          nodeStream.on('data', (chunk: Buffer) => {
            resetStall(NETWORK_TIMEOUTS.stallMs);
            downloaded += chunk.length;
            if (downloaded > maxAllowedBytes) {
              fail(new Error(`Превышен ожидаемый размер файла (${downloaded} > ${maxAllowedBytes})`));
              return;
            }
            hash256.update(chunk);
            hash1.update(chunk);
            hash512?.update(chunk);
            opts.onProgress?.(downloaded, total, sourceLabel);
            if (!outStream.write(chunk)) {
              nodeStream.pause();
              outStream.once('drain', () => nodeStream.resume());
            }
          });
          nodeStream.on('error', (err) => fail(err));
          outStream.on('error', (err) => fail(err));
          nodeStream.on('end', () => {
            outStream.end(() => {
              if (!settled) {
                settled = true;
                resolve();
              }
            });
          });
        });

        const actualSha256 = hash256.digest('hex');
        const actualSha1 = hash1.digest('hex');
        const actualSha512 = hash512?.digest('hex');

        if (expectedSize !== undefined && downloaded !== expectedSize) {
          throw new Error(`Несовпадение размера: получено ${downloaded}, ожидалось ${expectedSize}`);
        }
        if (opts.expectedSha256 && actualSha256 !== opts.expectedSha256.toLowerCase()) {
          throw new Error(`Несовпадение SHA-256 (${actualSha256.slice(0, 12)} != ${opts.expectedSha256.slice(0, 12)})`);
        }
        if (opts.expectedSha1 && actualSha1 !== opts.expectedSha1.toLowerCase()) {
          throw new Error('Несовпадение SHA-1');
        }
        if (opts.expectedSha512 && actualSha512 !== opts.expectedSha512.toLowerCase()) {
          throw new Error('Несовпадение SHA-512');
        }

        renameSyncWithRetry(partPath, opts.destPath);
        return { sourceLabel, sha256: actualSha256, size: downloaded };
      } catch (err) {
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {
          // ignore cleanup error
        }
        if (opts.signal?.aborted) {
          throw new Error('Загрузка отменена пользователем');
        }
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${sourceLabel}: ${msg}`);
        this.logger.warn('net', `Ошибка скачивания ${path.basename(opts.destPath)} с ${sourceLabel}: ${msg}`);
        this.markHostUnhealthy(url, 45_000);
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
        opts.signal?.removeEventListener('abort', onOuterAbort);
      }
    }

    throw new Error(`Не удалось скачать ${path.basename(opts.destPath)}: ${errors.join('; ')}`);
  }
}
