import fs from 'fs';
import path from 'path';
import type { AccountProfile, LoginRequest, LoginResult, RefreshSkinResult } from '../../shared/types';
import { ELY_BY } from '../../shared/constants';
import { formatDashedUuid, offlineUuid, sha256Buffer } from '../../shared/crypto';
import type { LauncherLogger } from '../logger';
import { renameSyncWithRetry } from '../sync/mirror-net';
import type { TokenStore } from './token-store';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const MAX_TEXTURE_BYTES = 2 * 1024 * 1024; // 2 MiB hard cap for skin/cape PNGs

async function readBoundedBuffer(resp: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = resp.headers.get('content-length');
  if (lenHeader) {
    const declared = Number.parseInt(lenHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Текстура превышает допустимый размер (${declared} байт)`);
    }
  }
  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Текстура превышает допустимый размер (${buf.length} байт)`);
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
        throw new Error(`Текстура превышает допустимый размер (${total} байт)`);
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks, total);
}

export function resolveSafeTextureUrl(rawUrl: string, skinsBase: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    if (parsed.protocol === 'http:') {
      try {
        const baseParsed = new URL(skinsBase);
        // Allow http:// ONLY when pointing at the same local mock host used in tests
        if (parsed.origin === baseParsed.origin) {
          return parsed.toString();
        }
      } catch {
        // ignore invalid skinsBase
      }
      const host = parsed.hostname.toLowerCase();
      if (host === 'ely.by' || host.endsWith('.ely.by') || host === 'textures.minecraft.net') {
        if (parsed.port === '80') parsed.port = '';
        parsed.protocol = 'https:';
        return parsed.toString();
      }
    }
    return null;
  } catch {
    return null;
  }
}

interface ElyAuthResponse {
  accessToken: string;
  clientToken: string;
  selectedProfile?: {
    id: string;
    name: string;
  };
  error?: string;
  errorMessage?: string;
}

interface ElySkinTexturePayload {
  SKIN?: {
    url: string;
    metadata?: {
      model?: 'slim' | 'default';
    };
  };
  CAPE?: {
    url: string;
  };
}

export type SessionCheckStatus =
  | { status: 'valid'; account: AccountProfile; accessToken: string }
  | { status: 'offline-cached'; account: AccountProfile; accessToken: string }
  | { status: 'invalid'; reason: string; sessionExpired?: boolean }
  | { status: 'offline-account'; account: AccountProfile };

export class ElyAuthService {
  private authBase: string;
  private skinsBase: string;
  private authlibMetaUrl: string;
  private prefetchedMetaPath: string;
  private inflightSessionCheck: { generation: number; promise: Promise<SessionCheckStatus> } | null = null;
  private cachedAccountMemo: { key: string; profile: AccountProfile } | null = null;

  constructor(
    private tokenStore: TokenStore,
    private skinCacheDir: string,
    stateDir: string,
    private logger: LauncherLogger,
    endpoints?: { authBase?: string; skinsBase?: string; authlibMetaUrl?: string },
  ) {
    this.authBase = (endpoints?.authBase ?? ELY_BY.authBase).replace(/\/$/, '');
    this.skinsBase = (endpoints?.skinsBase ?? ELY_BY.skinsBase).replace(/\/$/, '');
    this.authlibMetaUrl = endpoints?.authlibMetaUrl ?? ELY_BY.authlibMetaUrl;
    this.prefetchedMetaPath = path.join(stateDir, 'ely-authlib-meta.json');
    fs.mkdirSync(this.skinCacheDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });

    // Register any stored access token under its own key for automatic log redaction
    this.logger.setSecret('ely:accessToken', this.tokenStore.getAccessToken());
  }

  private readCachedPngDataUrl(hash?: string): string | undefined {
    if (!hash || !SHA256_HEX_RE.test(hash)) return undefined;
    const p = path.join(this.skinCacheDir, `${hash.toLowerCase()}.png`);
    if (!fs.existsSync(p)) return undefined;
    try {
      const b64 = fs.readFileSync(p).toString('base64');
      return `data:image/png;base64,${b64}`;
    } catch {
      return undefined;
    }
  }

  getCurrentAccount(): AccountProfile | null {
    const meta = this.tokenStore.getMeta();
    const account = meta.account;
    if (!account) {
      this.cachedAccountMemo = null;
      return null;
    }
    const memoKey = `${meta.generation}|${account.uuid}|${account.username}|${account.skinHash ?? ''}|${account.capeHash ?? ''}|${account.skinModel}|${account.lastValidatedAt ?? ''}`;
    if (this.cachedAccountMemo && this.cachedAccountMemo.key === memoKey) {
      return { ...this.cachedAccountMemo.profile };
    }
    const skinDataUrl = this.readCachedPngDataUrl(account.skinHash);
    const capeDataUrl = this.readCachedPngDataUrl(account.capeHash);
    const hydrated: AccountProfile = {
      ...account,
      ...(skinDataUrl ? { skinDataUrl } : {}),
      ...(capeDataUrl ? { capeDataUrl } : {}),
    };
    this.cachedAccountMemo = { key: memoKey, profile: hydrated };
    return { ...hydrated };
  }

  async loginEly(req: LoginRequest): Promise<LoginResult> {
    if (!req || typeof req !== 'object' || typeof req.username !== 'string' || typeof req.password !== 'string') {
      return { ok: false, error: 'Введите логин/email и пароль Ely.by' };
    }
    const username = req.username.trim();
    if (!username || !req.password) {
      return { ok: false, error: 'Введите логин/email и пароль Ely.by' };
    }

    const meta = this.tokenStore.getMeta();
    const totp = typeof req.totpToken === 'string' ? req.totpToken.trim() : '';
    const passwordPayload = totp ? `${req.password}:${totp}` : req.password;

    try {
      const resp = await fetch(`${this.authBase}/auth/authenticate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SredizemyeLauncher/1.0',
        },
        body: JSON.stringify({
          username,
          password: passwordPayload,
          clientToken: meta.clientToken,
          requestUser: true,
        }),
        signal: AbortSignal.timeout(12_000),
      });

      const data = (await resp.json().catch(() => ({}))) as ElyAuthResponse;

      if (!resp.ok) {
        const errMsg = (data.errorMessage || data.error || `HTTP ${resp.status}`).toString();
        const is2fa =
          resp.status === 401 && /two[\s-]?factor|2fa|totp|protect|двухфактор/i.test(errMsg);
        if (is2fa) {
          return {
            ok: false,
            requires2FA: true,
            error: 'Включена двухфакторная защита Ely.by — введите 6-значный код из приложения.',
          };
        }
        return {
          ok: false,
          error:
            resp.status === 401 || resp.status === 403
              ? 'Неверный логин, пароль или код 2FA Ely.by.'
              : `Ошибка Ely.by: ${errMsg}`,
        };
      }

      if (!data.accessToken || !data.selectedProfile?.id || !data.selectedProfile?.name) {
        return { ok: false, error: 'Ely.by вернул неполный профиль игрока.' };
      }

      const account: AccountProfile = {
        uuid: formatDashedUuid(data.selectedProfile.id),
        username: data.selectedProfile.name,
        type: 'ely',
        lastValidatedAt: new Date().toISOString(),
        skinModel: 'classic',
      };

      this.inflightSessionCheck = null;
      this.cachedAccountMemo = null;
      this.logger.setSecret('ely:accessToken', data.accessToken);
      const { persistedToken } = this.tokenStore.saveNewAccount(account, data.accessToken);
      if (!persistedToken) {
        this.logger.warn('auth', 'Хранилище ключей ОС недоступно — токен сохранён только на текущую сессию.');
      } else {
        this.logger.info('auth', `Успешный вход Ely.by: ${account.username} (${account.uuid})`);
      }

      const withSkin = (await this.refreshSkin(true)) ?? account;
      this.refreshPrefetchedAuthlibMeta().catch(() => {});

      return { ok: true, account: withSkin };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error('auth', `Сетевой сбой при входе в Ely.by: ${msg}`);
      return { ok: false, error: `Не удалось подключиться к Ely.by (${msg})` };
    }
  }

  loginOffline(usernameRaw: string): LoginResult {
    const username = usernameRaw.trim();
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(username)) {
      return {
        ok: false,
        error: 'Ник должен быть от 3 до 16 символов (латиница, цифры, _).',
      };
    }
    const account: AccountProfile = {
      uuid: offlineUuid(username),
      username,
      type: 'offline',
      lastValidatedAt: new Date().toISOString(),
      skinModel: 'classic',
    };
    this.inflightSessionCheck = null;
    this.cachedAccountMemo = null;
    this.logger.clearSecret('ely:accessToken');
    this.tokenStore.saveNewAccount(account);
    this.logger.info('auth', `Оффлайн-профиль выбран: ${account.username} (${account.uuid})`);
    return { ok: true, account };
  }

  async logout(): Promise<void> {
    const meta = this.tokenStore.getMeta();
    const token = this.tokenStore.getAccessToken();
    this.inflightSessionCheck = null;
    this.cachedAccountMemo = null;
    // Clear local session FIRST so any concurrent async refreshSkin/launch immediately sees logout!
    this.tokenStore.clear();

    try {
      if (meta.account?.type === 'ely' && token) {
        try {
          await fetch(`${this.authBase}/auth/invalidate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              accessToken: token,
              clientToken: meta.clientToken,
            }),
            signal: AbortSignal.timeout(5_000),
          });
        } catch {
          // ignore network errors during logout
        }
      }
    } finally {
      // Remove ONLY the Ely token secret — never wipe admin GitHub/Pterodactyl secrets!
      this.logger.clearSecret('ely:accessToken');
    }
    this.logger.info('auth', 'Выход из аккаунта выполнен.');
  }

  async ensureSessionForLaunch(): Promise<SessionCheckStatus> {
    const meta = this.tokenStore.getMeta();
    const account = meta.account;
    if (!account) {
      return { status: 'invalid', reason: 'Сначала войдите в аккаунт Ely.by.' };
    }
    if (account.type === 'offline') {
      return { status: 'offline-account', account };
    }

    if (this.inflightSessionCheck && this.inflightSessionCheck.generation === meta.generation) {
      return this.inflightSessionCheck.promise;
    }

    const gen = meta.generation;
    const checkPromise = this.runSessionCheck(meta, account);
    this.inflightSessionCheck = { generation: gen, promise: checkPromise };
    try {
      return await checkPromise;
    } finally {
      if (this.inflightSessionCheck?.promise === checkPromise) {
        this.inflightSessionCheck = null;
      }
    }
  }

  private async runSessionCheck(
    meta: ReturnType<TokenStore['getMeta']>,
    account: AccountProfile,
  ): Promise<SessionCheckStatus> {
    const token = this.tokenStore.getAccessToken();
    if (!token) {
      return {
        status: 'invalid',
        reason: 'Токен сессии недоступен — войдите в Ely.by заново.',
        sessionExpired: true,
      };
    }
    this.logger.setSecret('ely:accessToken', token);

    try {
      const valResp = await fetch(`${this.authBase}/auth/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accessToken: token,
          clientToken: meta.clientToken,
        }),
        signal: AbortSignal.timeout(6_000),
      });

      if (valResp.status === 200 || valResp.status === 204) {
        const updated: AccountProfile = { ...account, lastValidatedAt: new Date().toISOString() };
        this.tokenStore.updateAccountMetaIfGenerationMatches(meta.generation, updated);
        this.cachedAccountMemo = null;
        return { status: 'valid', account: updated, accessToken: token };
      }

      if (valResp.status === 401 || valResp.status === 403) {
        const refResp = await fetch(`${this.authBase}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accessToken: token,
            clientToken: meta.clientToken,
            requestUser: true,
          }),
          signal: AbortSignal.timeout(8_000),
        });

        if (refResp.ok) {
          const data = (await refResp.json()) as ElyAuthResponse;
          if (data.accessToken && data.selectedProfile) {
            const refreshed: AccountProfile = {
              ...account,
              uuid: formatDashedUuid(data.selectedProfile.id),
              username: data.selectedProfile.name,
              lastValidatedAt: new Date().toISOString(),
            };
            this.logger.setSecret('ely:accessToken', data.accessToken);
            const applied = this.tokenStore.updateAccountMetaIfGenerationMatches(
              meta.generation,
              refreshed,
              data.accessToken,
            );
            this.cachedAccountMemo = null;
            if (!applied) {
              return { status: 'invalid', reason: 'Аккаунт был изменён во время проверки сессии.' };
            }
            this.logger.info('auth', `Сессия Ely.by обновлена для ${refreshed.username}`);
            return { status: 'valid', account: refreshed, accessToken: data.accessToken };
          }
        }
        return {
          status: 'invalid',
          reason: 'Сессия Ely.by истекла — выполните вход заново.',
          sessionExpired: true,
        };
      }

      this.logger.warn('auth', `Ely.by вернул HTTP ${valResp.status} — используем кэшированную сессию.`);
      return { status: 'offline-cached', account, accessToken: token };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('auth', `Ely.by недоступен (${msg}) — используем кэшированный профиль.`);
      return { status: 'offline-cached', account, accessToken: token };
    }
  }

  /**
   * Fetch and cache Ely.by skin PNG; discards result if user logged out or switched accounts mid-request.
   */
  async refreshSkin(force = false): Promise<AccountProfile | null> {
    const res = await this.refreshSkinWithStatus(force);
    return res.account;
  }

  async refreshSkinWithStatus(force = false): Promise<RefreshSkinResult> {
    const startMeta = this.tokenStore.getMeta();
    const account = this.getCurrentAccount();
    if (!account || !startMeta.account) {
      return { ok: false, account: null, error: 'Аккаунт не подключён' };
    }

    const expectedGen = startMeta.generation;
    const bust = force ? `?t=${Date.now()}` : '';
    let fetchedFresh = false;
    try {
      const texResp = await fetch(
        `${this.skinsBase}/textures/${encodeURIComponent(account.username)}${bust}`,
        {
          headers: {
            'User-Agent': 'SredizemyeLauncher/1.0',
            ...(force ? { 'Cache-Control': 'no-cache' } : {}),
          },
          signal: AbortSignal.timeout(8_000),
        },
      );

      let skinUrl: string | null = null;
      let skinModel: 'classic' | 'slim' = account.skinModel || 'classic';
      let capeUrl: string | null = null;
      let explicitDefaultSkin = false;

      if (texResp.ok) {
        const payload = (await texResp.json()) as ElySkinTexturePayload;
        if (payload.SKIN?.url) {
          skinUrl = payload.SKIN.url;
          skinModel = payload.SKIN.metadata?.model === 'slim' ? 'slim' : 'classic';
        } else {
          explicitDefaultSkin = true;
        }
        if (payload.CAPE?.url) {
          capeUrl = payload.CAPE.url;
        }
      } else {
        skinUrl = `${this.skinsBase}/skins/${encodeURIComponent(account.username)}.png${bust}`;
      }

      let skinHash = explicitDefaultSkin ? undefined : account.skinHash;
      let skinDataUrl = explicitDefaultSkin ? undefined : account.skinDataUrl;
      let capeHash = texResp.ok ? undefined : account.capeHash;
      let capeDataUrl = texResp.ok ? undefined : account.capeDataUrl;
      let skinError: string | undefined;

      if (explicitDefaultSkin) {
        fetchedFresh = true;
      } else if (skinUrl) {
        const safeSkinUrl = resolveSafeTextureUrl(skinUrl, this.skinsBase);
        if (!safeSkinUrl) {
          skinError = `Недопустимый URL скина: ${skinUrl}`;
          this.logger.warn('auth', `Отклонён недоверенный URL скина: ${skinUrl}`);
        } else {
          const imgResp = await fetch(safeSkinUrl, {
            headers: force ? { 'Cache-Control': 'no-cache' } : undefined,
            signal: AbortSignal.timeout(8_000),
          });
          if (imgResp.ok) {
            const buf = await readBoundedBuffer(imgResp, MAX_TEXTURE_BYTES);
            if (buf.length > 64 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
              fetchedFresh = true;
              skinHash = sha256Buffer(buf);
              const cacheFile = path.join(this.skinCacheDir, `${skinHash}.png`);
              if (!fs.existsSync(cacheFile)) {
                const tmp = `${cacheFile}.tmp-${process.pid}`;
                fs.writeFileSync(tmp, buf);
                renameSyncWithRetry(tmp, cacheFile);
              }
              skinDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
            } else {
              skinError = 'Сервер скинов вернул некорректный PNG';
            }
          } else {
            skinError = `Не удалось загрузить скин (HTTP ${imgResp.status})`;
          }
        }
      }

      if (capeUrl) {
        const safeCapeUrl = resolveSafeTextureUrl(capeUrl, this.skinsBase);
        if (safeCapeUrl) {
          try {
            const capeResp = await fetch(safeCapeUrl, { signal: AbortSignal.timeout(6_000) });
            if (capeResp.ok) {
              const cbuf = await readBoundedBuffer(capeResp, MAX_TEXTURE_BYTES);
              if (cbuf.length > 64 && cbuf[0] === 0x89 && cbuf[1] === 0x50 && cbuf[2] === 0x4e && cbuf[3] === 0x47) {
                capeHash = sha256Buffer(cbuf);
                const capeFile = path.join(this.skinCacheDir, `${capeHash}.png`);
                if (!fs.existsSync(capeFile)) {
                  const tmp = `${capeFile}.tmp-${process.pid}`;
                  fs.writeFileSync(tmp, cbuf);
                  renameSyncWithRetry(tmp, capeFile);
                }
                capeDataUrl = `data:image/png;base64,${cbuf.toString('base64')}`;
              }
            }
          } catch {
            // ignore optional cape errors
          }
        }
      }

      const { skinDataUrl: _s, capeDataUrl: _c, ...metaOnly } = {
        ...account,
        skinHash,
        capeHash,
        skinModel,
      };

      // Guard against resurrecting a logged-out or switched account!
      const applied = this.tokenStore.updateAccountMetaIfGenerationMatches(expectedGen, metaOnly);
      this.cachedAccountMemo = null;
      if (!applied) {
        return { ok: false, fromCache: true, account: this.getCurrentAccount() };
      }

      const updated: AccountProfile = {
        ...metaOnly,
        skinDataUrl,
        capeDataUrl,
      };
      return {
        ok: fetchedFresh,
        fromCache: !fetchedFresh,
        account: updated,
        ...(skinError ? { error: skinError } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('auth', `Не удалось обновить скин Ely.by (${msg}) — показан кэш.`);
      return {
        ok: false,
        fromCache: true,
        account: this.getCurrentAccount(),
        error: msg,
      };
    }
  }

  async joinMinecraftSessionServer(
    serverId: string,
  ): Promise<{ ok: boolean; username?: string; uuid?: string; error?: string }> {
    const session = await this.ensureSessionForLaunch();
    if (session.status !== 'valid' && session.status !== 'offline-cached') {
      return {
        ok: false,
        error: session.status === 'invalid' ? session.reason : 'Требуется аккаунт Ely.by.',
      };
    }

    const selectedProfile = session.account.uuid.replace(/-/g, '').toLowerCase();
    try {
      const resp = await fetch(`${this.authlibMetaUrl}/sessionserver/session/minecraft/join`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SredizemyeLauncher/1.0',
        },
        body: JSON.stringify({
          accessToken: session.accessToken,
          selectedProfile,
          serverId,
        }),
        signal: AbortSignal.timeout(8_000),
      });

      if (resp.status === 204 || resp.status === 200) {
        return {
          ok: true,
          username: session.account.username,
          uuid: session.account.uuid,
        };
      }

      const errText = await resp.text().catch(() => '');
      return {
        ok: false,
        error: `Ely.by session join отклонён (HTTP ${resp.status}${errText ? `: ${errText.slice(0, 120)}` : ''})`,
      };
    } catch (err) {
      return {
        ok: false,
        error: `Не удалось подтвердить сессию Ely.by: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async refreshPrefetchedAuthlibMeta(): Promise<string | null> {
    try {
      const resp = await fetch(this.authlibMetaUrl, {
        headers: { 'User-Agent': 'SredizemyeLauncher/1.0' },
        signal: AbortSignal.timeout(6_000),
      });
      if (resp.ok) {
        const text = await resp.text();
        JSON.parse(text);
        const tmp = `${this.prefetchedMetaPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, text, 'utf8');
        renameSyncWithRetry(tmp, this.prefetchedMetaPath);
        return Buffer.from(text, 'utf8').toString('base64');
      }
    } catch {
      // fall back to disk cache below
    }
    return this.getCachedPrefetchedAuthlibMeta();
  }

  getCachedPrefetchedAuthlibMeta(): string | null {
    try {
      if (fs.existsSync(this.prefetchedMetaPath)) {
        const text = fs.readFileSync(this.prefetchedMetaPath, 'utf8');
        JSON.parse(text);
        return Buffer.from(text, 'utf8').toString('base64');
      }
    } catch {
      // ignore corrupted cache
    }
    return null;
  }
}
