import net from 'net';
import type { ServerPingResult } from '../../shared/types';
import { NETWORK_TIMEOUTS } from '../../shared/constants';

const MAX_SLP_FRAME_BYTES = 64 * 1024; // 64 KiB cap against malicious/broken endpoints

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function decodeVarInt(buf: Buffer, offset: number): { value: number; nextOffset: number } | null {
  let numRead = 0;
  let result = 0;
  while (true) {
    if (offset + numRead >= buf.length) return null;
    const read = buf[offset + numRead];
    result |= (read & 0x7f) << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error('VarInt too big');
    if ((read & 0x80) === 0) {
      return { value: result, nextOffset: offset + numRead };
    }
  }
}

const MAX_MOTD_DEPTH = 16;

function flattenMotd(desc: unknown, depth = 0): string {
  if (depth > MAX_MOTD_DEPTH) return '';
  if (typeof desc === 'string') return desc.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (desc && typeof desc === 'object') {
    const obj = desc as { text?: string; extra?: unknown[] };
    const parts: string[] = [];
    if (typeof obj.text === 'string') parts.push(obj.text);
    if (Array.isArray(obj.extra)) {
      for (const item of obj.extra) parts.push(flattenMotd(item, depth + 1));
    }
    return parts.join('').replace(/§[0-9a-fk-or]/gi, '').trim();
  }
  return '';
}

function formatPingError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('timeout') || lower.includes('etimedout')) {
    return 'Сервер не ответил';
  }
  if (lower.includes('econnrefused')) {
    return 'Сервер выключен или перезагружается';
  }
  if (lower.includes('enotfound') || lower.includes('eai_again')) {
    return 'Нет подключения к сети';
  }
  if (lower.includes('ehostunreach') || lower.includes('enetunreach') || lower.includes('econnreset')) {
    return 'Сервер недоступен';
  }
  return 'Сервер не ответил';
}

/**
 * Perform a non-blocking Minecraft Server List Ping (SLP, protocol 767 for MC 1.21.1)
 * with an absolute deadline, frame size cap, and clean settlement on early EOF/close.
 */
export async function pingMinecraftServer(
  host: string,
  port: number,
  timeoutMs = NETWORK_TIMEOUTS.pingMs,
): Promise<ServerPingResult> {
  const checkedAt = new Date().toISOString();
  const startedAt = Date.now();
  const cleanHost = typeof host === 'string' ? host.trim() : '';
  if (!cleanHost || !Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      online: false,
      playersOnline: 0,
      playersMax: 0,
      checkedAt,
      error: 'Некорректный адрес сервера',
    };
  }

  return new Promise<ServerPingResult>((resolve) => {
    let done = false;
    let socket: net.Socket;
    try {
      socket = net.createConnection({ host: cleanHost, port });
    } catch {
      resolve({
        online: false,
        playersOnline: 0,
        playersMax: 0,
        checkedAt,
        error: 'Некорректный адрес сервера',
      });
      return;
    }

    const finish = (res: ServerPingResult) => {
      if (done) return;
      done = true;
      clearTimeout(deadlineTimer);
      socket.destroy();
      resolve(res);
    };

    const deadlineTimer = setTimeout(() => {
      finish({
        online: false,
        playersOnline: 0,
        playersMax: 0,
        checkedAt,
        error: 'Сервер не ответил',
      });
    }, timeoutMs);

    socket.setTimeout(timeoutMs);
    let buffer = Buffer.alloc(0);

    socket.on('connect', () => {
      const hostBuf = Buffer.from(host, 'utf8');
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);

      const handshakeData = Buffer.concat([
        encodeVarInt(0x00),
        encodeVarInt(767),
        encodeVarInt(hostBuf.length),
        hostBuf,
        portBuf,
        encodeVarInt(1),
      ]);
      const handshakePacket = Buffer.concat([encodeVarInt(handshakeData.length), handshakeData]);
      const statusRequest = Buffer.from([0x01, 0x00]);
      socket.write(Buffer.concat([handshakePacket, statusRequest]));
    });

    socket.on('data', (chunk) => {
      if (buffer.length + chunk.length > MAX_SLP_FRAME_BYTES) {
        finish({
          online: false,
          playersOnline: 0,
          playersMax: 0,
          checkedAt,
          error: 'Ответ сервера превысил допустимый размер SLP',
        });
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      try {
        const pktLen = decodeVarInt(buffer, 0);
        if (!pktLen) return;
        if (pktLen.value < 0 || pktLen.value > MAX_SLP_FRAME_BYTES) {
          throw new Error('Некорректная длина SLP-пакета');
        }
        if (buffer.length < pktLen.nextOffset + pktLen.value) return;

        const pktId = decodeVarInt(buffer, pktLen.nextOffset);
        if (!pktId || pktId.value !== 0x00) {
          throw new Error('Unexpected SLP packet ID');
        }
        const jsonLen = decodeVarInt(buffer, pktId.nextOffset);
        if (!jsonLen) return;
        if (jsonLen.value < 0 || jsonLen.nextOffset + jsonLen.value > buffer.length) {
          throw new Error('Некорректная длина JSON в SLP');
        }
        const jsonStr = buffer
          .subarray(jsonLen.nextOffset, jsonLen.nextOffset + jsonLen.value)
          .toString('utf8');

        const payload = JSON.parse(jsonStr) as {
          version?: { name?: string };
          players?: {
            online?: number;
            max?: number;
            sample?: Array<{ name?: string; id?: string }>;
          };
          description?: unknown;
        };

        const playersSample = Array.isArray(payload.players?.sample)
          ? payload.players!.sample
              .filter((p) => typeof p?.name === 'string' && p.name.trim().length > 0)
              .slice(0, 100)
              .map((p) => ({
                name: p.name!.trim(),
                id: typeof p.id === 'string' ? p.id : '',
              }))
          : undefined;

        finish({
          online: true,
          playerCountKnown: Number.isSafeInteger(payload.players?.online) && (payload.players?.online ?? -1) >= 0,
          playersOnline: payload.players?.online ?? 0,
          playersMax: payload.players?.max ?? 0,
          playersSample,
          version: payload.version?.name,
          motd: flattenMotd(payload.description),
          latencyMs: Date.now() - startedAt,
          checkedAt,
        });
      } catch (err) {
        finish({
          online: false,
          playersOnline: 0,
          playersMax: 0,
          checkedAt,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    socket.on('timeout', () => {
      finish({
        online: false,
        playersOnline: 0,
        playersMax: 0,
        checkedAt,
        error: 'Сервер не ответил',
      });
    });

    socket.on('end', () => {
      finish({
        online: false,
        playersOnline: 0,
        playersMax: 0,
        checkedAt,
        error: 'Сервер закрыл соединение до ответа',
      });
    });

    socket.on('close', () => {
      finish({
        online: false,
        playersOnline: 0,
        playersMax: 0,
        checkedAt,
        error: 'Сервер не ответил',
      });
    });

    socket.on('error', (err) => {
      finish({
        online: false,
        playersOnline: 0,
        playersMax: 0,
        checkedAt,
        error: formatPingError(err.message),
      });
    });
  });
}
