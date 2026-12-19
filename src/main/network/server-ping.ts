import net from 'net';
import type { ServerProbe } from '../../shared/types';
import { playerId } from '../../shared/friends';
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
): Promise<ServerProbe> {
  const checkedAt = new Date().toISOString();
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

  return new Promise<ServerProbe>((resolve) => {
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

    const finish = (res: ServerProbe) => {
      if (done) return;
      done = true;
      clearTimeout(deadlineTimer);
      socket.destroy();
      resolve(res);
    };

    // A valid status and a measured RTT are independent. Some proxies close
    // after the status or omit the optional ping exchange entirely.
    let pending: { status: ServerProbe; sentAt: bigint } | undefined;
    const fail = (error: string) => finish(pending?.status ?? {
      online: false, playersOnline: 0, playersMax: 0, checkedAt, error,
    });
    const deadlineTimer = setTimeout(() => fail('Сервер не ответил'), timeoutMs);

    socket.setNoDelay(true);
    let buffer = Buffer.alloc(0);

    socket.on('connect', () => {
      const hostBuf = Buffer.from(cleanHost, 'utf8');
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
      if (done) return;
      if (buffer.length + chunk.length > MAX_SLP_FRAME_BYTES) {
        fail('Ответ сервера превысил допустимый размер SLP');
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      try {
        const pktLen = decodeVarInt(buffer, 0);
        if (!pktLen) return;
        if (pktLen.value < 0 || pktLen.value > MAX_SLP_FRAME_BYTES) {
          throw new Error('Некорректная длина SLP-пакета');
        }
        const frameEnd = pktLen.nextOffset + pktLen.value;
        if (buffer.length < frameEnd) return;

        const frame = buffer.subarray(pktLen.nextOffset, frameEnd);
        const pktId = decodeVarInt(frame, 0);
        if (pending) {
          if (pktId?.value !== 0x01 || frame.length !== pktId.nextOffset + 8 ||
              frame.readBigInt64BE(pktId.nextOffset) !== pending.sentAt) {
            finish(pending.status);
            return;
          }
          const latencyMs = Math.round(Number(process.hrtime.bigint() - pending.sentAt) / 1e6);
          finish({ ...pending.status, latencyMs });
          return;
        }
        if (!pktId || pktId.value !== 0x00) {
          throw new Error('Unexpected SLP packet ID');
        }
        const jsonLen = decodeVarInt(frame, pktId.nextOffset);
        if (!jsonLen || jsonLen.value < 0 || jsonLen.nextOffset + jsonLen.value !== frame.length) {
          throw new Error('Некорректная длина JSON в SLP');
        }
        const jsonStr = frame.subarray(jsonLen.nextOffset).toString('utf8');

        const payload = JSON.parse(jsonStr) as {
          version?: { name?: string };
          players?: {
            online?: number;
            max?: number;
            sample?: Array<{ id?: string }>;
          };
        };

        // Never retain third-party display names, badges or MOTD in the probe.
        // Only normalised IDs are needed for a transient local friend lookup.
        const sampleIds = Array.isArray(payload.players?.sample)
          ? [...new Set(payload.players.sample.map(entry => playerId(entry?.id)).filter(Boolean))]
          : undefined;
        const status: ServerProbe = {
          online: true,
          playerCountKnown: Number.isSafeInteger(payload.players?.online) && (payload.players?.online ?? -1) >= 0,
          playersOnline: Number.isSafeInteger(payload.players?.online) ? Math.max(0, payload.players!.online!) : 0,
          playersMax: Number.isSafeInteger(payload.players?.max) ? Math.max(0, payload.players!.max!) : 0,
          sampleIds,
          version: typeof payload.version?.name === 'string' && /^\d+(?:\.\d+){1,3}$/.test(payload.version.name)
            ? payload.version.name : undefined,
          checkedAt,
        };

        // Match Minecraft's server list: exclude the connection, handshake,
        // status download and JSON parsing. The server echoes this opaque long.
        buffer = Buffer.alloc(0);
        const ping = Buffer.alloc(10);
        ping[0] = 9;
        ping[1] = 0x01;
        pending = { status, sentAt: process.hrtime.bigint() };
        ping.writeBigInt64BE(pending.sentAt, 2);
        socket.write(ping);
      } catch (err) {
        fail('Не удалось прочитать ответ сервера');
      }
    });

    socket.on('end', () => fail('Сервер закрыл соединение до ответа'));
    socket.on('close', () => fail('Сервер не ответил'));
    socket.on('error', (err) => fail(formatPingError(err.message)));
  });
}
