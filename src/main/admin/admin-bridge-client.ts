import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import type {
  AccountProfile,
  AdminBridgeState,
  AdminServerModEntry,
  AdminServerSnapshot,
  DiagReportPayload,
  DiagReportSummary,
} from '../../shared/types';
import { isAdminAccount } from '../../shared/constants';
import type { ElyAuthService } from '../auth/ely-yggdrasil';
import type { LauncherLogger } from '../logger';

const UPLOAD_CHUNK_BYTES = 96 * 1024; // 96 KB raw -> ~128 KB base64 (< 512 KB /_admin limit)
const MAX_MOD_UPLOAD_BYTES = 80 * 1024 * 1024;
const DIR_C2S = 0x01;
const DIR_S2C = 0x02;

export function deriveAdminWsUrl(bluemapUrl?: string): string | null {
  const raw = (bluemapUrl || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${proto}//${parsed.host}${basePath}/_admin`;
  } catch {
    return null;
  }
}

export function verifyAdminBridgeChallengeSignature(
  spkiBase64: string,
  nonceHex: string,
  serverEphemeralPubB64: string,
  sigB64: string,
): boolean {
  if (!spkiBase64 || !nonceHex || !serverEphemeralPubB64 || !sigB64) return false;
  try {
    const pubKey = crypto.createPublicKey({
      key: Buffer.from(spkiBase64.trim(), 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (pubKey.asymmetricKeyType !== 'ed25519') return false;
    const payload = Buffer.from(`srz-admin-id-v1:${nonceHex}:${serverEphemeralPubB64}`, 'utf8');
    return crypto.verify(null, payload, pubKey, Buffer.from(sigB64, 'base64'));
  } catch {
    return false;
  }
}

export function deriveAdminSessionKeys(params: {
  localPrivateKey: crypto.KeyObject;
  localSpkiDer: Buffer;
  remoteSpkiDer: Buffer;
  serverSpkiDer: Buffer;
  clientSpkiDer: Buffer;
  nonceHex: string;
}): { boundServerId: string; c2sKey: Buffer; s2cKey: Buffer } {
  const remotePub = crypto.createPublicKey({ key: params.remoteSpkiDer, format: 'der', type: 'spki' });
  const sharedSecret = crypto.diffieHellman({
    privateKey: params.localPrivateKey,
    publicKey: remotePub,
  });
  const nonceBytes = Buffer.from(params.nonceHex, 'utf8');

  const sha1 = crypto.createHash('sha1');
  sha1.update(nonceBytes);
  sha1.update(sharedSecret);
  sha1.update(params.serverSpkiDer);
  sha1.update(params.clientSpkiDer);
  const boundServerId = sha1.digest('hex');

  const c2sKey = crypto
    .createHash('sha256')
    .update(Buffer.from('srz-admin-c2s-v1:', 'utf8'))
    .update(nonceBytes)
    .update(sharedSecret)
    .digest();

  const s2cKey = crypto
    .createHash('sha256')
    .update(Buffer.from('srz-admin-s2c-v1:', 'utf8'))
    .update(nonceBytes)
    .update(sharedSecret)
    .digest();

  return { boundServerId, c2sKey, s2cKey };
}

function buildAdminIv(dirByte: number, seq: number): Buffer {
  const iv = Buffer.alloc(12);
  iv.writeUInt8(dirByte & 0xff, 0);
  iv.writeBigInt64BE(BigInt(seq), 4);
  return iv;
}

function buildAdminAad(dirByte: number, seq: number): Buffer {
  return Buffer.from(`srz-admin-v1:${dirByte & 0xff}:${seq}`, 'utf8');
}

export function encryptAdminEnvelope(
  key: Buffer,
  dirByte: number,
  seq: number,
  plaintextJson: string,
): string {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, buildAdminIv(dirByte, seq));
  cipher.setAAD(buildAdminAad(dirByte, seq));
  const encrypted = Buffer.concat([cipher.update(plaintextJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([encrypted, tag]).toString('base64');
}

export function decryptAdminEnvelope(
  key: Buffer,
  dirByte: number,
  seq: number,
  ctBase64: string,
): string {
  const raw = Buffer.from(ctBase64, 'base64');
  if (raw.length < 16) {
    throw new Error('Зашифрованный пакет повреждён');
  }
  const ciphertext = raw.subarray(0, raw.length - 16);
  const tag = raw.subarray(raw.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buildAdminIv(dirByte, seq));
  decipher.setAAD(buildAdminAad(dirByte, seq));
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return pt.toString('utf8');
}

interface PendingReq {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface SessionCryptoState {
  c2sKey: Buffer;
  s2cKey: Buffer;
  c2sSeq: number;
  expectedS2cSeq: number;
}

export interface AdminBridgeTarget {
  profileId: string | null;
  bluemapUrl?: string;
  adminBridgePublicKey?: string;
}

export class AdminBridgeClient {
  private ws: WebSocket | null = null;
  private connectedUrl: string | null = null;
  private connectedProfileId: string | null = null;
  private authenticated = false;
  private cryptoState: SessionCryptoState | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private inflightConnect: Promise<{ ok: boolean; error?: string }> | null = null;
  private inflightUrl: string | null = null;
  private inflightProfileId: string | null = null;
  private pendingConnectSettle: ((res: { ok: boolean; error?: string }) => void) | null = null;
  private pendingRequests = new Map<string, PendingReq>();

  private state: AdminBridgeState = {
    status: 'disconnected',
    error: null,
    targetProfileId: null,
    snapshot: null,
  };
  private listeners = new Set<(state: AdminBridgeState) => void>();

  constructor(
    private readonly auth: ElyAuthService,
    private readonly logger: LauncherLogger,
    private readonly getTarget: () => AdminBridgeTarget | null,
    private readonly getAccount: () => AccountProfile | null,
  ) {}

  getState(): AdminBridgeState {
    return this.state;
  }

  onState(cb: (state: AdminBridgeState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private setState(patch: Partial<AdminBridgeState>): void {
    this.state = { ...this.state, ...patch };
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  private settlePendingConnect(res: { ok: boolean; error?: string }): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    const fn = this.pendingConnectSettle;
    this.pendingConnectSettle = null;
    this.inflightConnect = null;
    this.inflightUrl = null;
    this.inflightProfileId = null;
    fn?.(res);
  }

  private rejectAllPendingRequests(reason: string): void {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pendingRequests.delete(id);
    }
  }

  private closeSocketResources(reason: string): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.rejectAllPendingRequests(reason);

    const sock = this.ws;
    this.ws = null;
    this.connectedUrl = null;
    this.connectedProfileId = null;
    this.authenticated = false;
    this.cryptoState = null;
    if (sock) {
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
  }

  private failConnect(errorMsg: string, targetProfileId: string | null): void {
    this.closeSocketResources(errorMsg);
    this.setState({
      status: 'error',
      error: errorMsg,
      targetProfileId,
      snapshot: null,
    });
    this.settlePendingConnect({ ok: false, error: errorMsg });
  }

  async connect(expectedProfileId?: string): Promise<{ ok: boolean; error?: string }> {
    const target = this.getTarget();
    const targetProfileId = target?.profileId ?? null;

    const account = this.getAccount();
    if (!isAdminAccount(account)) {
      const error = 'Админ-мост доступен только для winxcy';
      this.disconnect(true);
      this.setState({ status: 'error', error, targetProfileId, snapshot: null });
      return { ok: false, error };
    }

    if (expectedProfileId && targetProfileId && expectedProfileId !== targetProfileId) {
      return { ok: false, error: 'Активный профиль сборки изменился — обновите вкладку' };
    }

    const wsUrl = deriveAdminWsUrl(target?.bluemapUrl);
    if (!wsUrl) {
      const error = 'Для выбранного профиля не настроен адрес админ-моста (bluemapUrl)';
      this.disconnect(true);
      this.setState({ status: 'error', error, targetProfileId, snapshot: null });
      return { ok: false, error };
    }

    const pinnedPubKey = target?.adminBridgePublicKey?.trim() || null;
    if (wsUrl.startsWith('ws://')) {
      if (!pinnedPubKey) {
        const error =
          'Для подключения по ws:// требуется закреплённый Ed25519-ключ сервера в подписанном профиле (или wss://)';
        this.disconnect(true);
        this.setState({ status: 'error', error, targetProfileId, snapshot: null });
        return { ok: false, error };
      }
      try {
        const parsedKey = crypto.createPublicKey({
          key: Buffer.from(pinnedPubKey, 'base64'),
          format: 'der',
          type: 'spki',
        });
        if (parsedKey.asymmetricKeyType !== 'ed25519') {
          throw new Error('not ed25519');
        }
      } catch {
        const error = 'Закреплённый публичный ключ сервера (adminBridgePublicKey) некорректен';
        this.disconnect(true);
        this.setState({ status: 'error', error, targetProfileId, snapshot: null });
        return { ok: false, error };
      }
    }

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      this.state.status === 'connected' &&
      this.cryptoState &&
      this.connectedUrl === wsUrl &&
      this.connectedProfileId === targetProfileId
    ) {
      return { ok: true };
    }

    if (this.inflightConnect && this.inflightUrl === wsUrl && this.inflightProfileId === targetProfileId) {
      return this.inflightConnect;
    }

    // Endpoint changed or stale socket exists: settle any prior attempt and clear stale snapshot
    this.disconnect(true);
    this.setState({ status: 'connecting', error: null, targetProfileId, snapshot: null });
    this.logger.info('admin', `Подключение к защищённому админ-мосту ${wsUrl}…`);

    const promise = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      this.pendingConnectSettle = resolve;

      let sock: WebSocket;
      try {
        sock = new WebSocket(wsUrl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.failConnect(msg, targetProfileId);
        return;
      }

      this.ws = sock;
      this.connectedUrl = wsUrl;
      this.connectedProfileId = targetProfileId;

      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const clientSpkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;

      this.connectTimer = setTimeout(() => {
        if (this.ws !== sock) return;
        const err =
          'Сервер не ответил на подключение админ-моста (возможно, ещё не обновлён серверный JAR или сервер выключен)';
        this.logger.warn('admin', err);
        this.failConnect(err, targetProfileId);
      }, 10_000);

      sock.addEventListener('open', () => {
        if (this.ws !== sock) return;
        this.pingTimer = setInterval(() => {
          if (this.ws === sock && sock.readyState === WebSocket.OPEN) {
            sock.send(JSON.stringify({ type: 'ping' }));
          }
        }, 15_000);
      });

      sock.addEventListener('message', async (ev) => {
        if (this.ws !== sock || typeof ev.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.type === 'pong') return;

        if (!this.cryptoState) {
          if (msg.type === 'challenge' && typeof msg.nonce === 'string' && typeof msg.serverPub === 'string') {
            try {
              if (pinnedPubKey) {
                const sig = typeof msg.serverIdSig === 'string' ? msg.serverIdSig : '';
                if (!verifyAdminBridgeChallengeSignature(pinnedPubKey, msg.nonce, msg.serverPub, sig)) {
                  const err = 'Подлинность сервера админ-моста не подтверждена (неверная Ed25519-подпись)';
                  this.logger.warn('admin', err);
                  this.failConnect(err, targetProfileId);
                  return;
                }
              }

              const serverSpkiDer = Buffer.from(msg.serverPub, 'base64');
              const derived = deriveAdminSessionKeys({
                localPrivateKey: privateKey,
                localSpkiDer: clientSpkiDer,
                remoteSpkiDer: serverSpkiDer,
                serverSpkiDer,
                clientSpkiDer,
                nonceHex: msg.nonce,
              });
              const joinRes = await this.auth.joinMinecraftSessionServer(derived.boundServerId);
              if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) {
                return;
              }
              if (!joinRes.ok || !joinRes.username || !joinRes.uuid) {
                const err = joinRes.error || 'Не удалось подтвердить сессию Ely.by';
                this.failConnect(err, targetProfileId);
                return;
              }
              this.cryptoState = {
                c2sKey: derived.c2sKey,
                s2cKey: derived.s2cKey,
                c2sSeq: 0,
                expectedS2cSeq: 0,
              };
              sock.send(
                JSON.stringify({
                  type: 'auth',
                  username: joinRes.username,
                  uuid: joinRes.uuid,
                  clientPub: clientSpkiDer.toString('base64'),
                }),
              );
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : 'Ошибка ECDH-рукопожатия';
              this.failConnect(errMsg, targetProfileId);
            }
            return;
          }

          if (msg.type === 'auth_error') {
            const err = typeof msg.error === 'string' ? msg.error : 'Доступ к админ-мосту отклонён';
            this.failConnect(err, targetProfileId);
          }
          return;
        }

        // Before auth_ok completes, server may reply with plaintext auth_error when Ely.by check fails (S5)
        if (!this.authenticated && msg.type === 'auth_error') {
          const err = typeof msg.error === 'string' ? msg.error : 'Доступ к админ-мосту отклонён';
          this.failConnect(err, targetProfileId);
          return;
        }

        // After ECDH session keys are installed, accept ONLY verified AES-256-GCM envelopes
        if (msg.type !== 'enc' || typeof msg.seq !== 'number' || typeof msg.data !== 'string') {
          this.failConnect('Получен незашифрованный ответ от сервера', targetProfileId);
          return;
        }

        if (msg.seq !== this.cryptoState.expectedS2cSeq) {
          this.failConnect('Нарушена последовательность шифрованных кадров', targetProfileId);
          return;
        }

        let inner: Record<string, unknown>;
        try {
          const plaintext = decryptAdminEnvelope(
            this.cryptoState.s2cKey,
            DIR_S2C,
            msg.seq,
            msg.data,
          );
          this.cryptoState.expectedS2cSeq++;
          inner = JSON.parse(plaintext) as Record<string, unknown>;
        } catch {
          this.failConnect('Ошибка проверки подлинности шифрованного кадра', targetProfileId);
          return;
        }

        if (inner.type === 'auth_ok') {
          this.authenticated = true;
          this.logger.info('admin', 'Админ-мост (Ed25519 + ECDH + AES-256-GCM) подключён.');
          this.setState({ status: 'connected', error: null, targetProfileId });
          this.settlePendingConnect({ ok: true });
          return;
        }

        if (inner.type === 'auth_error') {
          const err = typeof inner.error === 'string' ? inner.error : 'Доступ к админ-мосту отклонён';
          this.failConnect(err, targetProfileId);
          return;
        }

        if (inner.type === 'snapshot' && inner.snapshot && typeof inner.snapshot === 'object') {
          this.setState({
            status: 'connected',
            error: null,
            targetProfileId,
            snapshot: inner.snapshot as AdminServerSnapshot,
          });
          return;
        }

        if (inner.type === 'resp' && typeof inner.reqId === 'string') {
          const pending = this.pendingRequests.get(inner.reqId);
          if (!pending) return;
          this.pendingRequests.delete(inner.reqId);
          clearTimeout(pending.timer);
          if (inner.snapshot && typeof inner.snapshot === 'object') {
            this.setState({ targetProfileId, snapshot: inner.snapshot as AdminServerSnapshot });
          }
          if (inner.ok) {
            pending.resolve(inner);
          } else {
            pending.reject(new Error(typeof inner.error === 'string' ? inner.error : 'Ошибка выполнения команды'));
          }
        }
      });

      sock.addEventListener('error', () => {
        if (this.ws !== sock) return;
        const err = 'Ошибка соединения с админ-мостом сервера';
        this.logger.warn('admin', err);
        this.failConnect(err, targetProfileId);
      });

      sock.addEventListener('close', () => {
        if (this.ws !== sock) return;
        const wasConnected = this.state.status === 'connected';
        if (wasConnected) {
          this.closeSocketResources('Соединение с админ-мостом закрыто');
          this.setState({ status: 'disconnected', error: null, targetProfileId });
        } else {
          this.failConnect('Не удалось подключиться к админ-мосту (/_admin)', targetProfileId);
        }
      });
    });

    this.inflightConnect = promise;
    this.inflightUrl = wsUrl;
    this.inflightProfileId = targetProfileId;
    return promise;
  }

  disconnect(updateState = true): void {
    if (this.pendingConnectSettle) {
      this.settlePendingConnect({ ok: false, error: 'Подключение отменено' });
    }
    this.closeSocketResources('Соединение с админ-мостом закрыто');

    if (updateState) {
      const targetProfileId = this.getTarget()?.profileId ?? null;
      this.setState({ status: 'disconnected', error: null, targetProfileId, snapshot: null });
    }
  }

  private async ensureConnected(expectedProfileId?: string): Promise<void> {
    const target = this.getTarget();
    const currentProfileId = target?.profileId ?? null;
    if (expectedProfileId && currentProfileId && expectedProfileId !== currentProfileId) {
      throw new Error('Активный профиль изменился — обновите админ-панель перед выполнением действия');
    }
    const desiredUrl = deriveAdminWsUrl(target?.bluemapUrl);
    if (!desiredUrl) {
      throw new Error('Для выбранного профиля не настроен адрес админ-моста (bluemapUrl)');
    }
    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      this.state.status === 'connected' &&
      this.cryptoState &&
      this.connectedUrl === desiredUrl &&
      this.connectedProfileId === currentProfileId
    ) {
      return;
    }
    const res = await this.connect(expectedProfileId);
    if (!res.ok) {
      throw new Error(res.error || 'Админ-мост не подключён');
    }
  }

  async request(
    payload: Record<string, unknown>,
    timeoutMs = 12_000,
    expectedProfileId?: string,
  ): Promise<Record<string, unknown>> {
    if (!isAdminAccount(this.getAccount())) {
      throw new Error('Админ-панель доступна только для winxcy');
    }
    await this.ensureConnected(expectedProfileId);
    const currentProfileId = this.getTarget()?.profileId ?? null;
    if (expectedProfileId && currentProfileId && expectedProfileId !== currentProfileId) {
      throw new Error('Активный профиль изменился во время подключения');
    }
    const sock = this.ws;
    const cs = this.cryptoState;
    if (!sock || sock.readyState !== WebSocket.OPEN || !cs) {
      throw new Error('Нет активного защищённого соединения с сервером');
    }

    const reqId = crypto.randomUUID();
    const seq = cs.c2sSeq++;
    const ctB64 = encryptAdminEnvelope(cs.c2sKey, DIR_C2S, seq, JSON.stringify({ ...payload, reqId }));

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error('Таймаут ожидания ответа сервера'));
      }, timeoutMs);
      this.pendingRequests.set(reqId, { resolve, reject, timer });
      try {
        sock.send(JSON.stringify({ type: 'enc', seq, data: ctB64 }));
      } catch (sendErr) {
        clearTimeout(timer);
        this.pendingRequests.delete(reqId);
        const msg = sendErr instanceof Error ? sendErr.message : String(sendErr);
        this.closeSocketResources(`Ошибка отправки кадра админ-моста: ${msg}`);
        reject(new Error(`Ошибка отправки кадра админ-моста: ${msg}`));
      }
    });
  }

  async refreshSnapshot(expectedProfileId?: string): Promise<AdminServerSnapshot> {
    const resp = await this.request({ type: 'snapshot' }, 12_000, expectedProfileId);
    return resp.snapshot as AdminServerSnapshot;
  }

  async banPlayer(req: { name?: string; uuid?: string; reason?: string; expectedProfileId?: string }): Promise<string[]> {
    const { expectedProfileId, ...rest } = req;
    const resp = await this.request({ type: 'ban', ...rest }, 12_000, expectedProfileId);
    return Array.isArray(resp.output) ? (resp.output as string[]) : [];
  }

  async unbanPlayer(req: { name?: string; uuid?: string; expectedProfileId?: string }): Promise<string[]> {
    const { expectedProfileId, ...rest } = req;
    const resp = await this.request({ type: 'unban', ...rest }, 12_000, expectedProfileId);
    return Array.isArray(resp.output) ? (resp.output as string[]) : [];
  }

  async kickPlayer(name: string, reason?: string, expectedProfileId?: string): Promise<string[]> {
    const resp = await this.request({ type: 'kick', name, reason }, 12_000, expectedProfileId);
    return Array.isArray(resp.output) ? (resp.output as string[]) : [];
  }

  async setWhitelist(req: {
    enabled?: boolean;
    addName?: string;
    removeName?: string;
    expectedProfileId?: string;
  }): Promise<string[]> {
    if (req.enabled !== undefined) {
      const resp = await this.request({ type: 'whitelist_toggle', enabled: req.enabled }, 12_000, req.expectedProfileId);
      return Array.isArray(resp.output) ? (resp.output as string[]) : [];
    }
    if (req.addName) {
      const resp = await this.request({ type: 'whitelist_add', name: req.addName }, 12_000, req.expectedProfileId);
      return Array.isArray(resp.output) ? (resp.output as string[]) : [];
    }
    if (req.removeName) {
      const resp = await this.request({ type: 'whitelist_remove', name: req.removeName }, 12_000, req.expectedProfileId);
      return Array.isArray(resp.output) ? (resp.output as string[]) : [];
    }
    return [];
  }

  async setOp(name: string, op: boolean, expectedProfileId?: string): Promise<string[]> {
    const resp = await this.request({ type: op ? 'op' : 'deop', name }, 12_000, expectedProfileId);
    return Array.isArray(resp.output) ? (resp.output as string[]) : [];
  }

  async broadcast(message: string, expectedProfileId?: string): Promise<string[]> {
    const resp = await this.request({ type: 'broadcast', message }, 12_000, expectedProfileId);
    return Array.isArray(resp.output) ? (resp.output as string[]) : [];
  }

  async runCommand(command: string, expectedProfileId?: string): Promise<string[]> {
    const resp = await this.request({ type: 'command', command }, 12_000, expectedProfileId);
    return Array.isArray(resp.output) ? (resp.output as string[]) : [];
  }

  async logsTail(lines = 180, expectedProfileId?: string): Promise<string[]> {
    const resp = await this.request({ type: 'logs_tail', lines }, 12_000, expectedProfileId);
    return Array.isArray(resp.lines) ? (resp.lines as string[]) : [];
  }

  async stopServer(expectedProfileId?: string, force = false): Promise<void> {
    await this.request({ type: 'stop_server', force: Boolean(force) }, 12_000, expectedProfileId);
  }

  async listServerMods(expectedProfileId?: string): Promise<AdminServerModEntry[]> {
    const resp = await this.request({ type: 'list_mods' }, 20_000, expectedProfileId);
    return Array.isArray(resp.mods) ? (resp.mods as AdminServerModEntry[]) : [];
  }

  async deleteServerMod(filename: string, expectedProfileId?: string): Promise<AdminServerModEntry[]> {
    const resp = await this.request({ type: 'delete_mod', filename }, 12_000, expectedProfileId);
    return Array.isArray(resp.mods) ? (resp.mods as AdminServerModEntry[]) : [];
  }

  async uploadServerModFile(
    absFilePath: string,
    targetFilename?: string,
    expectedProfileId?: string,
  ): Promise<{
    filename: string;
    sha1: string;
    sha256: string;
    size: number;
    mods: AdminServerModEntry[];
  }> {
    const stat = fs.statSync(absFilePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_MOD_UPLOAD_BYTES) {
      throw new Error('Размер .jar должен быть от 1 Б до 80 МБ');
    }
    const buf = fs.readFileSync(absFilePath);
    return this.uploadServerModBuffer(buf, targetFilename || absFilePath, expectedProfileId);
  }

  async uploadServerModBuffer(
    buf: Buffer,
    targetFilename: string,
    expectedProfileId?: string,
  ): Promise<{
    filename: string;
    sha1: string;
    sha256: string;
    size: number;
    mods: AdminServerModEntry[];
  }> {
    const filename = path.basename(targetFilename);
    if (!filename.toLowerCase().endsWith('.jar')) {
      throw new Error('Можно загружать только файлы .jar');
    }
    if (buf.length <= 0 || buf.length > MAX_MOD_UPLOAD_BYTES) {
      throw new Error('Размер .jar должен быть от 1 Б до 80 МБ');
    }

    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    const beginResp = await this.request(
      {
        type: 'upload_mod_begin',
        filename,
        size: buf.length,
        sha256,
      },
      12_000,
      expectedProfileId,
    );
    const uploadId = typeof beginResp.uploadId === 'string' ? beginResp.uploadId : null;
    if (!uploadId) {
      throw new Error('Сервер не выдал идентификатор загрузки');
    }

    for (let offset = 0; offset < buf.length; offset += UPLOAD_CHUNK_BYTES) {
      const slice = buf.subarray(offset, Math.min(buf.length, offset + UPLOAD_CHUNK_BYTES));
      await this.request(
        {
          type: 'upload_mod_chunk',
          uploadId,
          dataBase64: slice.toString('base64'),
        },
        15_000,
        expectedProfileId,
      );
    }

    const commitResp = await this.request({ type: 'upload_mod_commit', uploadId }, 25_000, expectedProfileId);
    return {
      filename,
      sha1,
      sha256,
      size: buf.length,
      mods: Array.isArray(commitResp.mods) ? (commitResp.mods as AdminServerModEntry[]) : [],
    };
  }

  async listDiagReports(
    limit = 100,
    expectedProfileId?: string,
  ): Promise<{ reports: DiagReportSummary[]; totalCount: number }> {
    const resp = await this.request({ type: 'diag_list', limit }, 15_000, expectedProfileId);
    const reports = Array.isArray(resp.reports) ? (resp.reports as DiagReportSummary[]) : [];
    const totalCount = typeof resp.totalCount === 'number' ? resp.totalCount : reports.length;
    return { reports, totalCount };
  }

  async getDiagReport(
    id: string,
    expectedProfileId?: string,
  ): Promise<{ summary?: DiagReportSummary; report: DiagReportPayload }> {
    const resp = await this.request({ type: 'diag_get', id }, 20_000, expectedProfileId);
    const b64 = typeof resp.reportGzipBase64 === 'string' ? resp.reportGzipBase64 : '';
    if (!b64) {
      throw new Error('Сервер вернул пустой файл отчёта');
    }
    const gzBuf = Buffer.from(b64, 'base64');
    const plain = zlib.gunzipSync(gzBuf, { maxOutputLength: 2 * 1024 * 1024 });
    const report = JSON.parse(plain.toString('utf8')) as DiagReportPayload;
    const summary =
      resp.summary && typeof resp.summary === 'object'
        ? (resp.summary as DiagReportSummary)
        : undefined;
    return { summary, report };
  }

  async deleteDiagReport(
    id: string,
    expectedProfileId?: string,
  ): Promise<{ reports: DiagReportSummary[]; totalCount: number }> {
    const resp = await this.request({ type: 'diag_delete', id }, 12_000, expectedProfileId);
    const reports = Array.isArray(resp.reports) ? (resp.reports as DiagReportSummary[]) : [];
    const totalCount = typeof resp.totalCount === 'number' ? resp.totalCount : reports.length;
    return { reports, totalCount };
  }
}
