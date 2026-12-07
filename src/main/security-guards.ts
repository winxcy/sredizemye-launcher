import path from 'path';

export const APP_PROTOCOL_SCHEME = 'app';
export const APP_PROTOCOL_HOST = 'sredizemye';
export const APP_PROTOCOL_ORIGIN = `${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}`;

/**
 * Strict exact-origin comparison (immune to `.startsWith()` prefix confusion, broad `file://` matching,
 * and WHATWG URL returning `'null'` as `.origin` for custom `app://` schemes in Node.js).
 */
export function isExactAllowedOrigin(targetUrl: string, allowedOrigin: string): boolean {
  if (!targetUrl || !allowedOrigin) return false;
  try {
    const target = new URL(targetUrl);
    const allowed = new URL(allowedOrigin);
    if (target.protocol !== allowed.protocol) return false;
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      return target.origin === allowed.origin;
    }
    if (target.protocol === `${APP_PROTOCOL_SCHEME}:`) {
      return (
        target.hostname === allowed.hostname &&
        target.port === allowed.port &&
        target.username === '' &&
        target.password === ''
      );
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Strictly validate an external HTTP(S) URL using `new URL()` (rejecting control characters
 * and non-http(s) schemes such as `file:`, `javascript:`, `smb:`, `ms-msdt:`, etc.).
 */
export function parseSafeExternalHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Resolve an `app://sredizemye/...` request URL strictly inside `rendererRoot`.
 * Returns `null` on wrong host, malformed encoding, or path traversal outside `rendererRoot`.
 */
export function resolveAppProtocolFilePath(requestUrl: string, rendererRoot: string): string | null {
  if (typeof requestUrl !== 'string' || /(?:^|[/\\])(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:[/\\]|$)/i.test(requestUrl)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${APP_PROTOCOL_SCHEME}:` || parsed.hostname !== APP_PROTOCOL_HOST) {
    return null;
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname || '/');
  } catch {
    return null;
  }
  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    return null;
  }
  const segments = decodedPath.split('/').filter(Boolean);
  if (segments.some((s) => s === '.' || s === '..')) {
    return null;
  }
  const rel = segments.length === 0 ? 'index.html' : segments.join('/');
  const resolvedRoot = path.resolve(rendererRoot);
  const resolved = path.resolve(resolvedRoot, rel);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return resolved;
}

export function buildAppCspHeader(isPackaged: boolean): string {
  const localDevMedia = isPackaged ? '' : ' http://127.0.0.1:* http://localhost:*';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https: http://ely.by http://*.ely.by${localDevMedia}`,
    `media-src 'self' data: blob: https:${localDevMedia}`,
    `connect-src 'self' data: blob: https:${localDevMedia}`,
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ') + ';';
}
