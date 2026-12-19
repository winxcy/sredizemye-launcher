import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import type { MirrorMode } from '../../shared/types';
import { MIRRORS, NETWORK_TIMEOUTS } from '../../shared/constants';
import type { LauncherLogger } from '../logger';

const MAX_UNKNOWN_DOWNLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB hard safety cap
const MAX_TEXT_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MiB cap for JSON/sig text responses
const AUTO_RESUME_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MiB threshold for Range/If-Range resume

interface ResumeMeta {
  url: string;
  etag?: string;
  lastModified?: string;
  expectedSize?: number;
  expectedSha256?: string;
  expectedSha1?: string;
  expectedSha512?: string;
}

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
  resumable?: boolean;
  signal?: AbortSignal;
  /** 'received' excludes any prefix already on disk and resets after each callback. */
  onProgress?: (downloaded: number, total: number, sourceLabel: string, received?: number) => void;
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

export function unlinkSyncWithRetry(targetPath: string, maxAttempts = 6): void {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!retryable || attempt === maxAttempts) throw err;
      const delayMs = Math.min(400, 30 * Math.pow(2, attempt - 1));
      const sab = new SharedArrayBuffer(4);
      Atomics.wait(new Int32Array(sab), 0, 0, delayMs);
    }
  }
}

async function readBoundedTextBuffer(resp: Response, maxBytes: number): Promise<Buffer> {
  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Слишком большой текстовый ответ (${buf.length} байт)`);
    }
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Слишком большой текстовый ответ (${total} байт)`);
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks, total);
}

async function hashFileMulti(
  filePath: string,
  includeSha512: boolean,
): Promise<{ sha256: string; sha1: string; sha512?: string; size: number }> {
  return new Promise((resolve, reject) => {
    const h256 = crypto.createHash('sha256');
    const h1 = crypto.createHash('sha1');
    const h512 = includeSha512 ? crypto.createHash('sha512') : null;
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      h256.update(buf);
      h1.update(buf);
      h512?.update(buf);
    });
    stream.on('end', () =>
      resolve({
        sha256: h256.digest('hex'),
        sha1: h1.digest('hex'),
        sha512: h512?.digest('hex'),
        size,
      }),
    );
    stream.on('error', reject);
  });
}

function waitStreamClosed(stream: fs.WriteStream): Promise<void> {
  if (stream.closed || stream.destroyed) {
    return new Promise((resolve) => {
      if (stream.closed) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 250);
      stream.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 250);
    stream.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    stream.destroy();
  });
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
        const hasEncoding = Boolean(
          resp.headers.get('content-encoding') &&
            resp.headers.get('content-encoding')!.toLowerCase() !== 'identity',
        );
        if (!hasEncoding && contentLen > MAX_TEXT_RESPONSE_BYTES) {
          throw new Error(`Слишком большой текстовый ответ (${contentLen} байт)`);
        }

        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        const buf = await readBoundedTextBuffer(resp, MAX_TEXT_RESPONSE_BYTES);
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
   * Stream-download a binary artifact to a temp file, enforcing byte limits DURING transfer
   * (preventing disk exhaustion), checking MIME + size + SHA-256/SHA-1/SHA-512, supporting
   * HTTP Range + If-Range/ETag resume for large checksummed artifacts, and atomically renaming
   * with Windows Defender retry backoff.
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
    const hasIntegrityHash = Boolean(opts.expectedSha256 || opts.expectedSha1 || opts.expectedSha512);
    const useResume =
      hasIntegrityHash &&
      (opts.resumable === true ||
        (opts.resumable !== false &&
          expectedSize !== undefined &&
          expectedSize >= AUTO_RESUME_THRESHOLD_BYTES));

    fs.mkdirSync(path.dirname(opts.destPath), { recursive: true });
    const errors: string[] = [];

    const resumePath = `${opts.destPath}.resume`;
    const resumeMetaPath = `${opts.destPath}.resume.meta.json`;
    const readResumeMeta = (): ResumeMeta | null => {
      try {
        if (!fs.existsSync(resumeMetaPath)) return null;
        return JSON.parse(fs.readFileSync(resumeMetaPath, 'utf8')) as ResumeMeta;
      } catch {
        return null;
      }
    };
    const writeResumeMeta = (meta: ResumeMeta): void => {
      try {
        const tmp = `${resumeMetaPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(meta), 'utf8');
        renameSyncWithRetry(tmp, resumeMetaPath);
      } catch {
        // non-fatal
      }
    };
    const cleanupResumeArtifacts = () => {
      try {
        unlinkSyncWithRetry(resumePath);
      } catch {
        // ignore
      }
      try {
        unlinkSyncWithRetry(resumeMetaPath);
      } catch {
        // ignore
      }
    };

    const verifyChecksums = (digests: { sha256: string; sha1: string; sha512?: string; size: number }) => {
      if (expectedSize !== undefined && digests.size !== expectedSize) {
        throw new Error(`Несовпадение размера: получено ${digests.size}, ожидалось ${expectedSize}`);
      }
      if (opts.expectedSha256 && digests.sha256 !== opts.expectedSha256.toLowerCase()) {
        throw new Error(
          `Несовпадение SHA-256 (${digests.sha256.slice(0, 12)} != ${opts.expectedSha256.slice(0, 12)})`,
        );
      }
      if (opts.expectedSha1 && digests.sha1 !== opts.expectedSha1.toLowerCase()) {
        throw new Error('Несовпадение SHA-1');
      }
      if (opts.expectedSha512 && digests.sha512 !== opts.expectedSha512.toLowerCase()) {
        throw new Error('Несовпадение SHA-512');
      }
    };

    for (const url of ordered) {
      if (opts.signal?.aborted) {
        throw new Error('Загрузка отменена пользователем');
      }

      const sourceLabel = labelForUrl(url);
      // Exclusive per-attempt temp file when non-resumable; deterministic `.resume` when resumable
      const partPath = useResume
        ? resumePath
        : `${opts.destPath}.part-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      opts.signal?.addEventListener('abort', onOuterAbort, { once: true });

      let stallTimer: NodeJS.Timeout | null = null;
      let stallInterval: NodeJS.Timeout | null = null;
      let lastChunkAt = Date.now();
      const resetStall = (ms: number) => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => controller.abort(), ms);
      };
      const startStreamStallWatch = (ms: number) => {
        if (stallTimer) {
          clearTimeout(stallTimer);
          stallTimer = null;
        }
        lastChunkAt = Date.now();
        const checkEvery = Math.min(2000, Math.max(250, Math.floor(ms / 4)));
        stallInterval = setInterval(() => {
          if (Date.now() - lastChunkAt >= ms) {
            controller.abort();
          }
        }, checkEvery);
        stallInterval.unref?.();
      };

      let outStream: fs.WriteStream | null = null;
      let shouldDiscardResumeOnError = false;
      let downloaded = 0;
      let hasSavedPartial = false;

      try {
        let resumeOffset = 0;
        let ifRangeHeader: string | undefined;
        if (useResume && fs.existsSync(resumePath)) {
          const meta = readResumeMeta();
          const st = fs.statSync(resumePath);
          const metaMatches =
            meta &&
            meta.expectedSize === expectedSize &&
            meta.expectedSha256 === opts.expectedSha256?.toLowerCase() &&
            meta.expectedSha1 === opts.expectedSha1?.toLowerCase() &&
            meta.expectedSha512 === opts.expectedSha512?.toLowerCase();
          if (metaMatches && st.size > 0 && (expectedSize === undefined || st.size <= expectedSize)) {
            if (expectedSize !== undefined && st.size === expectedSize) {
              // Already downloaded in full on a previous run — verify directly!
              const existingDigests = await hashFileMulti(resumePath, Boolean(opts.expectedSha512));
              try {
                verifyChecksums(existingDigests);
                renameSyncWithRetry(resumePath, opts.destPath);
                try {
                  unlinkSyncWithRetry(resumeMetaPath);
                } catch {
                  // ignore
                }
                return { sourceLabel: 'Кэш (докачка)', sha256: existingDigests.sha256, size: existingDigests.size };
              } catch {
                cleanupResumeArtifacts();
              }
            } else {
              resumeOffset = st.size;
              hasSavedPartial = true;
              if (meta.url === url) {
                ifRangeHeader = meta.etag || meta.lastModified;
              }
            }
          } else {
            cleanupResumeArtifacts();
          }
        }

        const reqHeaders: Record<string, string> = { 'User-Agent': 'SredizemyeLauncher/1.0' };
        if (resumeOffset > 0) {
          reqHeaders.Range = `bytes=${resumeOffset}-`;
          if (ifRangeHeader) {
            reqHeaders['If-Range'] = ifRangeHeader;
          }
        }

        resetStall(NETWORK_TIMEOUTS.ttfbMs);
        let currentUrl = url;
        let resp: Response;
        if (opts.allowedRedirectOrigin) {
          let hops = 0;
          while (true) {
            resp = await fetch(currentUrl, {
              headers: reqHeaders,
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
            headers: reqHeaders,
            redirect: 'follow',
            signal: controller.signal,
          });
        }

        // If server returns 416 on a Range request, clear stale partial and retry full GET on same URL
        if (resp.status === 416 && resumeOffset > 0) {
          cleanupResumeArtifacts();
          resumeOffset = 0;
          delete reqHeaders.Range;
          delete reqHeaders['If-Range'];
          resetStall(NETWORK_TIMEOUTS.ttfbMs);
          resp = await fetch(currentUrl, {
            headers: reqHeaders,
            redirect: opts.allowedRedirectOrigin ? 'manual' : 'follow',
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

        let appendingResume = false;
        if (resumeOffset > 0 && resp.status === 206) {
          const contentRange = resp.headers.get('content-range') || '';
          const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim());
          if (match && Number(match[1]) === resumeOffset) {
            appendingResume = true;
          } else {
            // Unexpected range response — restart cleanly
            cleanupResumeArtifacts();
            resumeOffset = 0;
            throw new Error(`Некорректный заголовок Content-Range: ${contentRange}`);
          }
        } else if (resumeOffset > 0 && resp.status === 200) {
          // Server ignored Range or If-Range did not match -> restart from 0
          resumeOffset = 0;
        }

        const hasContentEncoding = Boolean(
          resp.headers.get('content-encoding') &&
            resp.headers.get('content-encoding')!.toLowerCase() !== 'identity',
        );
        const headerTotal = Number(resp.headers.get('content-length') || '0');
        const effectiveHeaderTotal = appendingResume ? resumeOffset + headerTotal : headerTotal;
        if (!hasContentEncoding && effectiveHeaderTotal > maxAllowedBytes) {
          shouldDiscardResumeOnError = true;
          throw new Error(
            `Размер ответа (${effectiveHeaderTotal}) превышает допустимый лимит (${maxAllowedBytes})`,
          );
        }
        // fetch streams decoded bytes. A compressed wire length or a missing
        // Range length cannot serve as the denominator for decoded progress.
        const total = expectedSize ?? (!hasContentEncoding && headerTotal > 0 ? effectiveHeaderTotal : 0);

        if (useResume) {
          writeResumeMeta({
            url,
            etag: resp.headers.get('etag') ?? undefined,
            lastModified: resp.headers.get('last-modified') ?? undefined,
            expectedSize,
            expectedSha256: opts.expectedSha256?.toLowerCase(),
            expectedSha1: opts.expectedSha1?.toLowerCase(),
            expectedSha512: opts.expectedSha512?.toLowerCase(),
          });
        }

        const hash256 = appendingResume ? null : crypto.createHash('sha256');
        const hash1 = !appendingResume && opts.expectedSha1 ? crypto.createHash('sha1') : null;
        const hash512 = !appendingResume && opts.expectedSha512 ? crypto.createHash('sha512') : null;
        downloaded = appendingResume ? resumeOffset : 0;

        outStream = fs.createWriteStream(partPath, {
          flags: useResume ? (appendingResume ? 'a' : 'w') : 'wx',
        });
        const activeOutStream = outStream;
        const nodeStream = Readable.fromWeb(resp.body as import('stream/web').ReadableStream);
        startStreamStallWatch(NETWORK_TIMEOUTS.stallMs);
        let lastProgressAt = 0;
        let lastReported = downloaded;
        const reportProgress = () => {
          opts.onProgress?.(downloaded, total, sourceLabel, downloaded - lastReported);
          lastReported = downloaded;
        };

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            controller.abort();
            nodeStream.destroy();
            waitStreamClosed(activeOutStream).finally(() => reject(err));
          };

          nodeStream.on('data', (chunk: Buffer) => {
            lastChunkAt = Date.now();
            downloaded += chunk.length;
            if (downloaded > maxAllowedBytes) {
              shouldDiscardResumeOnError = true;
              fail(new Error(`Превышен ожидаемый размер файла (${downloaded} > ${maxAllowedBytes})`));
              return;
            }
            hash256?.update(chunk);
            hash1?.update(chunk);
            hash512?.update(chunk);
            if (opts.onProgress) {
              const now = Date.now();
              if (now - lastProgressAt >= 80 || (total > 0 && downloaded >= total)) {
                lastProgressAt = now;
                reportProgress();
              }
            }
            if (!activeOutStream.write(chunk)) {
              nodeStream.pause();
              activeOutStream.once('drain', () => nodeStream.resume());
            }
          });
          nodeStream.on('error', (err) => fail(err));
          activeOutStream.on('error', (err) => fail(err));
          nodeStream.on('end', () => {
            reportProgress();
            activeOutStream.end(() => {
              if (!settled) {
                settled = true;
                resolve();
              }
            });
          });
          nodeStream.on('close', () => {
            if (!settled && !nodeStream.readableEnded) {
              fail(new Error('Соединение прервано до завершения загрузки'));
            }
          });
        });

        // Ensure FD is fully closed before hashing/renaming on Windows
        await waitStreamClosed(outStream);
        outStream = null;

        let finalDigests: { sha256: string; sha1: string; sha512?: string; size: number };
        if (appendingResume) {
          finalDigests = await hashFileMulti(partPath, Boolean(opts.expectedSha512));
        } else {
          finalDigests = {
            sha256: hash256!.digest('hex'),
            sha1: hash1 ? hash1.digest('hex') : '',
            sha512: hash512?.digest('hex'),
            size: downloaded,
          };
        }

        try {
          verifyChecksums(finalDigests);
        } catch (verifyErr) {
          shouldDiscardResumeOnError = true;
          throw verifyErr;
        }

        renameSyncWithRetry(partPath, opts.destPath);
        if (useResume) {
          try {
            unlinkSyncWithRetry(resumeMetaPath);
          } catch {
            // ignore
          }
        }
        return { sourceLabel, sha256: finalDigests.sha256, size: finalDigests.size };
      } catch (err) {
        if (outStream) {
          await waitStreamClosed(outStream);
          outStream = null;
        }
        // A mirror may fail before the first byte (HTTP error, timeout, cancellation).
        // Keep the previously validated partial and its validators for the next attempt.
        if (!useResume || shouldDiscardResumeOnError || (!hasSavedPartial && downloaded === 0)) {
          try {
            unlinkSyncWithRetry(partPath);
          } catch {
            // ignore cleanup error
          }
          if (useResume) {
            try {
              unlinkSyncWithRetry(resumeMetaPath);
            } catch {
              // ignore
            }
          }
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
        if (stallInterval) clearInterval(stallInterval);
        opts.signal?.removeEventListener('abort', onOuterAbort);
      }
    }

    throw new Error(`Не удалось скачать ${path.basename(opts.destPath)}: ${errors.join('; ')}`);
  }
}
