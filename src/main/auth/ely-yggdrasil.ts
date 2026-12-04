import fs from 'fs';
import path from 'path';
import type { AccountProfile, LoginRequest, LoginResult, RefreshSkinResult } from '../../shared/types';
import { ELY_BY } from '../../shared/constants';
import { formatDashedUuid, offlineUuid, sha256Buffer } from '../../shared/crypto';
import type { LauncherLogger } from '../logger';
import type { TokenStore } from './token-store';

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

    // Register any stored access token for automatic log redaction
    this.logger.registerSecret(this.tokenStore.getAccessToken());
  }

  getCurrentAccount(): AccountProfile | null {
    const account = this.tokenStore.getMeta().account;
    if (!account) return null;
    if (account.skinHash) {
      const p = path.join(this.skinCacheDir, `${account.skinHash}.png`);
      if (fs.existsSync(p)) {
        const b64 = fs.readFileSync(p).toString('base64');
        return { ...account, skinDataUrl: `data:image/png;base64,${b64}` };
      }
    }
    return account;
  }

  async loginEly(req: LoginRequest): Promise<LoginResult> {
    const username = req.username.trim();
    if (!username || !req.password) {
      return { ok: false, error: 'Введите логин/email и пароль Ely.by' };
    }

    const meta = this.tokenStore.getMeta();
    const passwordPayload = req.totpToken?.trim()
      ? `${req.password}:${req.totpToken.trim()}`
      : req.password;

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

      this.logger.registerSecret(data.accessToken);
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
    this.tokenStore.saveNewAccount(account);
    this.logger.info('auth', `Оффлайн-профиль выбран: ${account.username} (${account.uuid})`);
    return { ok: true, account };
  }

  async logout(): Promise<void> {
    const meta = this.tokenStore.getMeta();
    const token = this.tokenStore.getAccessToken();
    // Clear local session FIRST so any concurrent async refreshSkin/launch immediately sees logout!
    this.tokenStore.clear();
    this.logger.clearSecrets();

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

    const token = this.tokenStore.getAccessToken();
    if (!token) {
      return {
        status: 'invalid',
        reason: 'Токен сессии недоступен — войдите в Ely.by заново.',
        sessionExpired: true,
      };
    }
    this.logger.registerSecret(token);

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
            this.logger.registerSecret(data.accessToken);
            const applied = this.tokenStore.updateAccountMetaIfGenerationMatches(
              meta.generation,
              refreshed,
              data.accessToken,
            );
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

      if (texResp.ok) {
        const payload = (await texResp.json()) as ElySkinTexturePayload;
        fetchedFresh = true;
        if (payload.SKIN?.url) {
          skinUrl = payload.SKIN.url;
          skinModel = payload.SKIN.metadata?.model === 'slim' ? 'slim' : 'classic';
        }
        if (payload.CAPE?.url) {
          capeUrl = payload.CAPE.url;
        }
      } else {
        skinUrl = `${this.skinsBase}/skins/${encodeURIComponent(account.username)}.png${bust}`;
      }

      let skinHash = account.skinHash;
      let skinDataUrl = account.skinDataUrl;

      if (skinUrl) {
        const imgResp = await fetch(skinUrl, {
          headers: force ? { 'Cache-Control': 'no-cache' } : undefined,
          signal: AbortSignal.timeout(8_000),
        });
        if (imgResp.ok) {
          const buf = Buffer.from(await imgResp.arrayBuffer());
          if (buf.length > 64 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
            fetchedFresh = true;
            skinHash = sha256Buffer(buf);
            const cacheFile = path.join(this.skinCacheDir, `${skinHash}.png`);
            if (!fs.existsSync(cacheFile)) {
              fs.writeFileSync(cacheFile, buf);
            }
            skinDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
          }
        }
      }

      let capeDataUrl: string | undefined;
      if (capeUrl) {
        try {
          const capeResp = await fetch(capeUrl, { signal: AbortSignal.timeout(6_000) });
          if (capeResp.ok) {
            const cbuf = Buffer.from(await capeResp.arrayBuffer());
            if (cbuf.length > 64 && cbuf[0] === 0x89 && cbuf[1] === 0x50) {
              capeDataUrl = `data:image/png;base64,${cbuf.toString('base64')}`;
            }
          }
        } catch {
          // ignore optional cape errors
        }
      }

      const { skinDataUrl: _s, capeDataUrl: _c, ...metaOnly } = {
        ...account,
        skinHash,
        skinModel,
      };

      // Guard against resurrecting a logged-out or switched account!
      const applied = this.tokenStore.updateAccountMetaIfGenerationMatches(expectedGen, metaOnly);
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
        fs.writeFileSync(this.prefetchedMetaPath, text, 'utf8');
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
