import type { AccountProfile, VoiceBridgeState, VoiceGroupInfo, VoiceGroupMember } from '../../shared/types';
import { DEFAULT_SERVER, isVoiceBridgeAllowedAccount } from '../../shared/constants';
import type { ElyAuthService } from '../auth/ely-yggdrasil';
import type { LauncherLogger } from '../logger';

export const VOICE_PCM_FRAME_BYTES = 960 * 2; // 20ms @ 48kHz mono PCM16 LE
const MAX_OUTBOUND_BUFFERED_BYTES = 64 * 1024;

export function deriveVoiceWsUrl(bluemapUrl?: string): string | null {
  const raw = (bluemapUrl || DEFAULT_SERVER.bluemapUrl || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${proto}//${parsed.host}${basePath}/_voice`;
  } catch {
    return null;
  }
}

export function parseIncomingVoiceFrame(
  data: Uint8Array,
): { senderUuid: string; pcm: Uint8Array } | null {
  if (data.byteLength <= 17 || data[0] !== 0x01) return null;
  const hex = Buffer.from(data.subarray(1, 17)).toString('hex');
  const senderUuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const pcm = data.subarray(17);
  if ((pcm.byteLength & 1) !== 0) return null;
  return { senderUuid, pcm: Uint8Array.from(pcm) };
}

export function buildOutboundVoiceFrame(pcm: Uint8Array): Uint8Array {
  const frame = new Uint8Array(1 + pcm.byteLength);
  frame[0] = 0x01;
  frame.set(pcm, 1);
  return frame;
}

export function buildOutboundFlushFrame(): Uint8Array {
  return new Uint8Array([0x02]);
}

export function sanitizeVoiceGroups(raw: unknown): VoiceGroupInfo[] {
  if (!Array.isArray(raw)) return [];
  const groups: VoiceGroupInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id || typeof obj.name !== 'string') continue;

    const rawType = obj.groupType;
    const groupType: VoiceGroupInfo['groupType'] =
      rawType === 'OPEN' || rawType === 'ISOLATED' ? rawType : 'NORMAL';

    const members: VoiceGroupMember[] = [];
    if (Array.isArray(obj.members)) {
      for (const m of obj.members) {
        if (!m || typeof m !== 'object') continue;
        const mObj = m as Record<string, unknown>;
        if (typeof mObj.uuid === 'string' && mObj.uuid && typeof mObj.name === 'string') {
          members.push({ uuid: mObj.uuid, name: mObj.name });
        }
      }
    }

    groups.push({
      id: obj.id,
      name: obj.name,
      groupType,
      hasPassword: Boolean(obj.hasPassword),
      members,
    });
  }
  return groups;
}

export class VoiceBridgeClient {
  private ws: WebSocket | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private pendingConnectSettle: ((res: { ok: boolean; error?: string }) => void) | null = null;

  private state: VoiceBridgeState = {
    status: 'disconnected',
    error: null,
    joinedGroupId: null,
    groups: [],
  };
  private stateListeners = new Set<(state: VoiceBridgeState) => void>();
  private audioListeners = new Set<(senderUuid: string, pcm: Uint8Array) => void>();

  constructor(
    private readonly auth: ElyAuthService,
    private readonly logger: LauncherLogger,
    private readonly getEndpointUrl: () => string | undefined,
    private readonly getAccount: () => AccountProfile | null,
  ) {}

  getState(): VoiceBridgeState {
    return this.state;
  }

  onState(cb: (state: VoiceBridgeState) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  onAudio(cb: (senderUuid: string, pcm: Uint8Array) => void): () => void {
    this.audioListeners.add(cb);
    return () => this.audioListeners.delete(cb);
  }

  private setState(patch: Partial<VoiceBridgeState>): void {
    this.state = { ...this.state, ...patch };
    for (const cb of this.stateListeners) {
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
    fn?.(res);
  }

  async connect(): Promise<{ ok: boolean; error?: string }> {
    const account = this.getAccount();
    if (!isVoiceBridgeAllowedAccount(account)) {
      const error = 'Голосовой чат в лаунчере доступен только для winxcy';
      this.setState({ status: 'error', error, joinedGroupId: null, groups: [] });
      return { ok: false, error };
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.state.status === 'connected') {
      this.ws.send(JSON.stringify({ type: 'refresh' }));
      return { ok: true };
    }

    this.disconnect(false);

    const wsUrl = deriveVoiceWsUrl(this.getEndpointUrl());
    if (!wsUrl) {
      const error = 'Адрес голосового моста не настроен';
      this.setState({ status: 'error', error });
      return { ok: false, error };
    }

    this.setState({ status: 'connecting', error: null, joinedGroupId: null, groups: [] });
    this.logger.info('voice', `Подключение к голосовому мосту ${wsUrl}…`);

    return new Promise((resolve) => {
      this.pendingConnectSettle = resolve;

      let sock: WebSocket;
      try {
        sock = new WebSocket(wsUrl);
        sock.binaryType = 'arraybuffer';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.setState({ status: 'error', error: msg });
        this.settlePendingConnect({ ok: false, error: msg });
        return;
      }

      this.ws = sock;

      this.connectTimer = setTimeout(() => {
        if (this.ws !== sock) return;
        const err = 'Превышено время ожидания ответа от голосового сервера';
        this.logger.warn('voice', err);
        this.disconnect(false);
        this.setState({ status: 'error', error: err });
        this.settlePendingConnect({ ok: false, error: err });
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
        if (this.ws !== sock) return;
        if (typeof ev.data === 'string') {
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(ev.data) as Record<string, unknown>;
          } catch {
            return;
          }

          if (msg.type === 'challenge' && typeof msg.serverId === 'string') {
            const joinRes = await this.auth.joinMinecraftSessionServer(msg.serverId);
            if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) {
              this.settlePendingConnect({ ok: false, error: 'Соединение закрыто во время проверки Ely.by' });
              return;
            }
            if (!joinRes.ok || !joinRes.username || !joinRes.uuid) {
              const err = joinRes.error || 'Не удалось подтвердить сессию Ely.by';
              this.disconnect(false);
              this.setState({ status: 'error', error: err });
              this.settlePendingConnect({ ok: false, error: err });
              return;
            }
            sock.send(
              JSON.stringify({
                type: 'auth',
                username: joinRes.username,
                uuid: joinRes.uuid,
              }),
            );
            return;
          }

          if (msg.type === 'auth_ok') {
            this.logger.info('voice', 'Голосовой мост авторизован и подключён.');
            this.setState({ status: 'connected', error: null });
            this.settlePendingConnect({ ok: true });
            return;
          }

          if (msg.type === 'auth_error') {
            const err = typeof msg.error === 'string' ? msg.error : 'Доступ к голосовому мосту отклонён';
            this.logger.warn('voice', err);
            this.disconnect(false);
            this.setState({ status: 'error', error: err });
            this.settlePendingConnect({ ok: false, error: err });
            return;
          }

          if (msg.type === 'state') {
            const joinedGroupId = typeof msg.joinedGroupId === 'string' ? msg.joinedGroupId : null;
            const groups = sanitizeVoiceGroups(msg.groups);
            this.setState({
              status: 'connected',
              error: null,
              joinedGroupId,
              groups,
            });
            return;
          }

          if (msg.type === 'error' && typeof msg.error === 'string') {
            this.setState({ error: msg.error });
          }
          return;
        }

        const raw =
          ev.data instanceof ArrayBuffer
            ? new Uint8Array(ev.data)
            : ArrayBuffer.isView(ev.data)
              ? new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength)
              : null;
        if (!raw) return;
        const parsed = parseIncomingVoiceFrame(raw);
        if (!parsed) return;
        for (const cb of this.audioListeners) {
          cb(parsed.senderUuid, parsed.pcm);
        }
      });

      sock.addEventListener('error', () => {
        if (this.ws !== sock) return;
        const err = 'Не удалось подключиться к голосовому мосту сервера';
        this.logger.warn('voice', err);
        this.cleanupSocket();
        this.setState({ status: 'error', error: err, joinedGroupId: null, groups: [] });
        this.settlePendingConnect({ ok: false, error: err });
      });

      sock.addEventListener('close', () => {
        if (this.ws !== sock) return;
        const wasConnecting = this.pendingConnectSettle !== null;
        const prevError = this.state.error;
        this.cleanupSocket();
        if (wasConnecting) {
          const err = prevError || 'Сервер закрыл голосовое соединение';
          this.setState({ status: 'error', error: err, joinedGroupId: null, groups: [] });
          this.settlePendingConnect({ ok: false, error: err });
        } else if (this.state.status !== 'error') {
          this.setState({ status: 'disconnected', joinedGroupId: null, groups: [] });
        }
      });
    });
  }

  async joinGroup(groupId: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.state.status !== 'connected') {
      const connRes = await this.connect();
      if (!connRes.ok) return connRes;
    }
    this.ws!.send(JSON.stringify({ type: 'join_group', groupId }));
    return { ok: true };
  }

  async leaveGroup(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'leave_group' }));
    }
    this.setState({ joinedGroupId: null });
  }

  sendPcm(pcm: Uint8Array): void {
    if (
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN ||
      this.state.status !== 'connected' ||
      !this.state.joinedGroupId ||
      pcm.byteLength !== VOICE_PCM_FRAME_BYTES
    ) {
      return;
    }
    if (this.ws.bufferedAmount > MAX_OUTBOUND_BUFFERED_BYTES) {
      return;
    }
    this.ws.send(buildOutboundVoiceFrame(pcm));
  }

  flush(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.state.status !== 'connected') {
      return;
    }
    this.ws.send(buildOutboundFlushFrame());
  }

  disconnect(emitDisconnected = true): void {
    const sock = this.ws;
    this.cleanupSocket();
    if (sock) {
      try {
        sock.close(1000, 'bye');
      } catch {
        // ignore
      }
    }
    this.settlePendingConnect({ ok: false, error: 'Подключение отменено' });
    if (emitDisconnected) {
      this.setState({ status: 'disconnected', error: null, joinedGroupId: null, groups: [] });
    }
  }

  private cleanupSocket(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.ws = null;
  }
}
