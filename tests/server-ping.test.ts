import net from 'node:net';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { pingMinecraftServer } from '../src/main/network/server-ping';

function statusFrame(players: unknown) {
  const json = Buffer.from(JSON.stringify({ players }));
  if (json.length > 125) throw Error('Test packet requires multi-byte lengths');
  return Buffer.concat([Buffer.from([json.length + 2, 0, json.length]), json]);
}

async function probe(reply: (socket: net.Socket, ping: Buffer) => void, statusDelay = 0, timeout = 2000,
  players: unknown = { online: 2, max: 25 }) {
  const status = statusFrame(players);
  let request: Buffer | undefined;
  const server = net.createServer(socket => {
    let received = Buffer.alloc(0);
    let sentStatus = false;
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      if (!sentStatus) {
        // The loopback handshake length fits in one byte, followed by a two-byte status request.
        if (received.length < 1 + received[0] + 2) return;
        received = Buffer.alloc(0);
        sentStatus = true;
        socket.write(status.subarray(0, 2));
        setTimeout(() => socket.write(status.subarray(2)), statusDelay);
      } else if (received.length >= 10) {
        request = received;
        reply(socket, Buffer.from(request));
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const start = performance.now();
    const result = await pingMinecraftServer('127.0.0.1', (server.address() as net.AddressInfo).port, timeout);
    return { result, request, elapsed: performance.now() - start };
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('Minecraft server list latency', () => {
  it('excludes slow status delivery and waits for the full matching Pong', async () => {
    const { result, request, elapsed } = await probe((socket, ping) => {
      socket.write(ping.subarray(0, 4));
      setTimeout(() => socket.end(ping.subarray(4)), 30);
    }, 150);
    expect(request).toHaveLength(10);
    expect(request?.subarray(0, 2)).toEqual(Buffer.from([9, 1]));
    expect(result).toMatchObject({ online: true, playersOnline: 2, playersMax: 25 });
    expect(result.latencyMs).toBeGreaterThanOrEqual(20);
    expect(elapsed - result.latencyMs!).toBeGreaterThan(110);
  });

  it('keeps unknown counts distinct from zero and filters duplicate or missing players', async () => {
    const {result} = await probe((socket, ping) => socket.end(ping), 0, 2000, {
      online: '2', max: -1, sample: [null, {}, { name:' Test ' }, { name:'Test' }],
    });
    expect(result).toMatchObject({
      online: true, playersOnline:0, playerCountKnown:false, playersMax:0, sampleIds:[],
    });
  });

  it.each(['wrong echo', 'wrong ID', 'short packet', 'timeout'])('preserves status without a latency on %s', async kind => {
    const { result, request } = await probe((socket, ping) => {
      if (kind === 'timeout') return;
      if (kind === 'wrong echo') ping[9] ^= 1;
      if (kind === 'wrong ID') ping[1] = 0;
      if (kind === 'short packet') ping[0] = 8;
      socket.end(ping);
    }, 0, kind === 'timeout' ? 350 : 2000);
    expect(request).toHaveLength(10);
    expect(result).toMatchObject({ online: true, playersOnline: 2, playersMax: 25 });
    expect(result.latencyMs).toBeUndefined();
    expect(result.error).toBeUndefined();
  });
});
