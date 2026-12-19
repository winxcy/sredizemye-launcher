import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import net from 'net';
import zlib from 'zlib';
import crypto from 'crypto';
import { describe, it, expect, afterAll } from 'vitest';
import {
  canonicalJson,
  generateEd25519KeyPair,
  sha1Buffer,
  sha256Buffer,
  signEd25519,
} from '../src/shared/crypto';
import { diagnoseInstallation } from '@xmcl/installer';
import type { ChannelPointer, EngineLock, LauncherReleaseManifest, PackManifest } from '../src/shared/types';
import { LauncherLogger } from '../src/main/logger';
import { MirrorNetworkClient } from '../src/main/sync/mirror-net';
import {
  LauncherUpdateRequiredError,
  ManifestService,
  validateEngineLock,
} from '../src/main/sync/manifest';
import { PackSyncer } from '../src/main/sync/pack-syncer';
import { buildServersDat, ensureServerEntryName, readServerEntriesFromBuffer } from '../src/main/sync/servers-dat';
import { TokenStore, type SecretCipher } from '../src/main/auth/token-store';
import { ElyAuthService, resolveSafeTextureUrl } from '../src/main/auth/ely-yggdrasil';
import { EventEmitter } from 'events';
import type { ChildProcess, spawn } from 'child_process';
import {
  Ed25519LauncherUpdater,
  MAC_ATOMIC_SWAP_SCRIPT,
  buildWindowsNsisUpdateArgs,
  cleanupOldInstallers,
  currentPlatformKey,
  parseHdiutilMountPoints,
  resolveMacUpdateTarget,
} from '../src/main/updater/ed25519-updater';
import { pingMinecraftServer } from '../src/main/network/server-ping';
import {
  diagnoseMinecraftCrash,
  LauncherOrchestrator,
} from '../src/main/orchestrator';
import { splitJvmArgs, validateCustomJvmArgs, XmclGameEngine } from '../src/main/runtime/xmcl-engine';
import { AdminSecretsStore } from '../src/main/admin/admin-secrets';
import { AdminBridgeClient } from '../src/main/admin/admin-bridge-client';
import { AdminGitHubPublisher, classifyServerMods } from '../src/main/admin/admin-github-publisher';
import { readActiveShader, setActiveShader } from '../src/main/content/game-content-config';
import {
  assertSafeScreenshotFilename,
  listScreenshotsInGameDir,
  resolveSafeScreenshotPath,
} from '../src/main/screenshots';
import {
  APP_PROTOCOL_ORIGIN,
  buildAppCspHeader,
  isExactAllowedOrigin,
  parseSafeExternalHttpUrl,
  resolveAppProtocolFilePath,
} from '../src/main/security-guards';

const tempDirs: string[] = [];
function mkTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterAll(() => {
  for (const d of tempDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

const mockCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
  decrypt: (blob) => {
    const s = blob.toString('utf8');
    if (!s.startsWith('ENC:')) throw new Error('bad cipher');
    return s.slice(4);
  },
};

const VALID_PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex'),
  Buffer.alloc(64, 0x42),
]);

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeWsClientFrame(buf: Buffer): { text: string; consumed: number } | null {
  if (buf.length < 2) return null;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + len) return null;
  const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
  if (masked) {
    const mask = buf.subarray(offset, offset + 4);
    for (let i = 0; i < payload.length; i++) {
      payload[i] ^= mask[i % 4];
    }
  }
  return { text: payload.toString('utf8'), consumed: offset + maskLen + len };
}

describe('Core Security, Hardening & Feature Upgrades', () => {
  it('enforces exact origin checks, app:// protocol containment, safe external URLs, and CSP (H1 + H2 + M3)', () => {
    expect(isExactAllowedOrigin(`${APP_PROTOCOL_ORIGIN}/index.html`, APP_PROTOCOL_ORIGIN)).toBe(true);
    expect(isExactAllowedOrigin('file:///Users/victim/Downloads/evil.html', APP_PROTOCOL_ORIGIN)).toBe(false);
    expect(isExactAllowedOrigin('http://localhost:5173.evil.tld/index.html', 'http://localhost:5173')).toBe(false);
    expect(isExactAllowedOrigin('http://localhost:5173/index.html', 'http://localhost:5173')).toBe(true);

    const root = '/opt/sredizemye/dist/renderer';
    expect(resolveAppProtocolFilePath('app://sredizemye/', root)).toBe(path.resolve(root, 'index.html'));
    expect(resolveAppProtocolFilePath('app://sredizemye/assets/app.js', root)).toBe(
      path.resolve(root, 'assets/app.js'),
    );
    expect(resolveAppProtocolFilePath('app://sredizemye/../../etc/passwd', root)).toBeNull();
    expect(resolveAppProtocolFilePath('app://evil.host/index.html', root)).toBeNull();
    expect(resolveAppProtocolFilePath('app://sredizemye/%2e%2e/secret', root)).toBeNull();

    expect(parseSafeExternalHttpUrl('https://ely.by/skins')).toBe('https://ely.by/skins');
    expect(parseSafeExternalHttpUrl('javascript:alert(1)')).toBeNull();
    expect(parseSafeExternalHttpUrl('file:///etc/passwd')).toBeNull();
    expect(parseSafeExternalHttpUrl('https://example.com/\r\nbad')).toBeNull();

    const prodCsp = buildAppCspHeader(true);
    expect(prodCsp).toContain("script-src 'self'");
    expect(prodCsp).not.toContain('unsafe-eval');
    expect(prodCsp).not.toContain('127.0.0.1');
    // v1.2.1 hotfix: allow Ely.by http:// 301 skin redirects in img-src ONLY, never script-src/connect-src
    expect(prodCsp).toContain("img-src 'self' data: blob: https: http://ely.by http://*.ely.by;");
    expect(prodCsp).toContain("connect-src 'self' data: blob: https:;");
  });

  it('upgrades http://ely.by skin URLs to https://, rejects untrusted http://, and reports failure accurately (v1.2.1)', async () => {
    expect(
      resolveSafeTextureUrl('http://ely.by/storage/skins/0b05ba1f.png', 'https://skinsystem.ely.by'),
    ).toBe('https://ely.by/storage/skins/0b05ba1f.png');
    expect(
      resolveSafeTextureUrl('http://skinsystem.ely.by/skins/winxcy.png', 'https://skinsystem.ely.by'),
    ).toBe('https://skinsystem.ely.by/skins/winxcy.png');
    expect(
      resolveSafeTextureUrl('http://textures.minecraft.net/texture/abc', 'https://skinsystem.ely.by'),
    ).toBe('https://textures.minecraft.net/texture/abc');
    expect(
      resolveSafeTextureUrl('https://cdn.example.com/skin.png', 'https://skinsystem.ely.by'),
    ).toBe('https://cdn.example.com/skin.png');
    expect(
      resolveSafeTextureUrl('http://evil.example/skin.png', 'https://skinsystem.ely.by'),
    ).toBeNull();
    expect(
      resolveSafeTextureUrl('http://notely.by/skin.png', 'https://skinsystem.ely.by'),
    ).toBeNull();

    // Verify refreshSkinWithStatus upgrades http://ely.by -> https://ely.by when fetching AND
    // returns ok: false when skin download fails or URL is untrusted
    const tmp = mkTempDir('srz-skin-hotfix-');
    const logger = new LauncherLogger();
    const store = new TokenStore(path.join(tmp, 'state'), mockCipher);
    store.saveNewAccount(
      {
        uuid: 'd859c12d-e361-4242-92c8-c870c010eb02',
        username: 'winxcy',
        type: 'ely',
        skinModel: 'classic',
      },
      'tok_skin_test_1234',
    );

    const origFetch = globalThis.fetch;
    const seenUrls: string[] = [];
    try {
      let mode: 'upgrade-ok' | 'untrusted-http' | 'download-500' = 'upgrade-ok';
      globalThis.fetch = (async (input: string | URL | Request) => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        seenUrls.push(u);
        if (u.startsWith('https://skinsystem.ely.by/textures/winxcy')) {
          const skinUrl =
            mode === 'untrusted-http'
              ? 'http://evil.example/skin.png'
              : 'http://ely.by/storage/skins/0b05ba1f.png';
          return new Response(
            JSON.stringify({ SKIN: { url: skinUrl, metadata: { model: 'slim' } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u === 'https://ely.by/storage/skins/0b05ba1f.png') {
          if (mode === 'download-500') {
            return new Response('err', { status: 500 });
          }
          return new Response(VALID_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const auth = new ElyAuthService(store, path.join(tmp, 'skins'), path.join(tmp, 'state'), logger);

      // 1. http://ely.by upgraded to https://ely.by and skin downloaded
      mode = 'upgrade-ok';
      const r1 = await auth.refreshSkinWithStatus(true);
      expect(r1.ok).toBe(true);
      expect(r1.fromCache).toBe(false);
      expect(r1.account?.skinModel).toBe('slim');
      expect(r1.account?.skinDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
      expect(seenUrls).toContain('https://ely.by/storage/skins/0b05ba1f.png');
      expect(seenUrls).not.toContain('http://ely.by/storage/skins/0b05ba1f.png');

      // 2. Untrusted http://evil.example/skin.png rejected and MUST NOT report ok: true
      mode = 'untrusted-http';
      const r2 = await auth.refreshSkinWithStatus(true);
      expect(r2.ok).toBe(false);
      expect(r2.fromCache).toBe(true);
      expect(seenUrls).not.toContain('http://evil.example/skin.png');

      // 3. HTTP 500 on skin PNG fetch MUST NOT falsely report ok: true
      mode = 'download-500';
      const r3 = await auth.refreshSkinWithStatus(true);
      expect(r3.ok).toBe(false);
      expect(r3.fromCache).toBe(true);
      expect(r3.error).toMatch(/500/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('never swallows minLauncher upgrade errors into stale offline cache fallback and validates EngineLock (H4 + L2)', async () => {
    const tmp = mkTempDir('srz-h4-');
    const keys = generateEd25519KeyPair();
    const logger = new LauncherLogger(path.join(tmp, 'logs'));
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const manifestSvc = new ManifestService(
      path.join(tmp, 'state'),
      netClient,
      logger,
      keys.publicKeyPem,
      '1.1.0',
      true,
    );

    const routes = new Map<string, { status: number; body: string; contentType: string }>();
    const srv = http.createServer((req, res) => {
      const p = (req.url || '/').split('?')[0];
      const hit = routes.get(p);
      if (!hit) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(hit.status, { 'Content-Type': hit.contentType });
      res.end(hit.body);
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const lock: EngineLock = {
        schema: 1,
        generatedAt: new Date().toISOString(),
        minecraft: '1.21.1',
        loader: { type: 'neoforge', version: '21.1.268' },
        javaMajor: 21,
        javaRuntimes: {},
        authlibInjector: {
          version: '1.2.8',
          filename: 'authlib-injector-1.2.8.jar',
          size: 10,
          sha256: 'c'.repeat(64),
          urls: [`${baseUrl}/authlib.jar`],
        },
      };
      const lockJson = JSON.stringify(lock);
      const lockSha = sha256Buffer(lockJson);
      routes.set(`/locks/${lockSha}.json`, { status: 200, body: lockJson, contentType: 'application/json' });

      const publish = (seq: number, minLauncher: string, version: string) => {
        const m: PackManifest = {
          schema: 1,
          packId: 'srz',
          profileId: 'main',
          displayName: 'Test',
          instanceId: 's1',
          sequence: seq,
          version,
          minLauncher,
          minecraft: '1.21.1',
          loader: { type: 'neoforge', version: '21.1.268' },
          javaMajor: 21,
          recommendedRamMb: 4096,
          authMode: 'ely-online',
          server: { name: 'Srz', host: '127.0.0.1', port: 27100 },
          engineLockSha256: lockSha,
          engineLockUrls: [`${baseUrl}/locks/${lockSha}.json`],
          userPreserved: [],
          files: [
            {
              path: 'mods/a.jar',
              policy: 'managed',
              size: 5,
              sha256: 'a'.repeat(64),
              urls: [`${baseUrl}/a.jar`],
            },
          ],
        };
        const mJson = JSON.stringify(m);
        const mSha = sha256Buffer(mJson);
        routes.set(`/manifests/${mSha}.json`, { status: 200, body: mJson, contentType: 'application/json' });
        const ch: ChannelPointer = {
          schema: 1,
          channel: 'stable',
          sequence: seq,
          publishedAt: new Date().toISOString(),
          minLauncher,
          activeProfileId: 'main',
          profiles: [
            {
              profileId: 'main',
              displayName: 'Test',
              minecraft: '1.21.1',
              loader: m.loader,
              version,
              sequence: seq,
              server: m.server,
              authMode: m.authMode,
              recommendedRamMb: 4096,
              manifestSha256: mSha,
              manifestUrls: [`${baseUrl}/manifests/${mSha}.json`],
            },
          ],
        };
        const chJson = JSON.stringify(ch);
        routes.set('/channels/stable.json', { status: 200, body: chJson, contentType: 'application/json' });
        routes.set('/channels/stable.json.sig', {
          status: 200,
          body: signEd25519(canonicalJson(ch), keys.privateKeyPem),
          contentType: 'text/plain',
        });
      };

      // Warm the cache with seq 1 (compatible minLauncher 1.0.0)
      publish(1, '1.0.0', '1.0.0');
      const b1 = await manifestSvc.fetchPackBundle([baseUrl], 'main', { allowCacheFallback: true });
      expect(b1.fromCache).toBe(false);

      // Now publish seq 2 requiring launcher 2.0.0 -> MUST throw LauncherUpdateRequiredError, NOT fall back to cache!
      publish(2, '2.0.0', '2.0.0');
      await expect(
        manifestSvc.fetchPackBundle([baseUrl], 'main', { allowCacheFallback: true }),
      ).rejects.toBeInstanceOf(LauncherUpdateRequiredError);

      // validateEngineLock rejects path traversal in authlibInjector.filename
      expect(() =>
        validateEngineLock({
          ...lock,
          authlibInjector: { ...lock.authlibInjector, filename: '../evil.jar' },
        }),
      ).toThrow();
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('deduplicates concurrent Ely.by refreshes (H6), preserves admin secrets on logout (M7), and persists capes (L1)', async () => {
    const tmp = mkTempDir('srz-h6-');
    const logger = new LauncherLogger(path.join(tmp, 'logs'));
    const adminSecrets = new AdminSecretsStore(path.join(tmp, 'state'), mockCipher, logger);
    adminSecrets.update({
      githubToken: 'custom_nonstandard_admin_secret_987654',
      pterodactylApiKey: 'custom_ptero_secret_123456',
    });

    let refreshCount = 0;
    const srv = http.createServer((req, res) => {
      if (req.url === '/auth/authenticate') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accessToken: 'ely_tok_initial_1111',
            clientToken: 'ct',
            selectedProfile: { id: 'd859c12de361424292c8c870c010eb02', name: 'winxcy' },
          }),
        );
        return;
      }
      if (req.url === '/auth/validate') {
        res.writeHead(401);
        res.end();
        return;
      }
      if (req.url === '/auth/refresh') {
        refreshCount++;
        setTimeout(() => {
          if (refreshCount === 1) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                accessToken: 'ely_tok_rotated_2222',
                clientToken: 'ct',
                selectedProfile: { id: 'd859c12de361424292c8c870c010eb02', name: 'winxcy' },
              }),
            );
          } else {
            // Second concurrent refresh with revoked token would fail 401
            res.writeHead(401);
            res.end();
          }
        }, 30);
        return;
      }
      if (req.url?.startsWith('/textures/winxcy')) {
        const port = (srv.address() as net.AddressInfo).port;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            SKIN: { url: `http://127.0.0.1:${port}/skin.png`, metadata: { model: 'classic' } },
            CAPE: { url: `http://127.0.0.1:${port}/cape.png` },
          }),
        );
        return;
      }
      if (req.url === '/skin.png' || req.url === '/cape.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(VALID_PNG);
        return;
      }
      if (req.url === '/auth/invalidate') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const store = new TokenStore(path.join(tmp, 'state'), mockCipher);
      const auth = new ElyAuthService(store, path.join(tmp, 'skins'), path.join(tmp, 'state'), logger, {
        authBase: baseUrl,
        skinsBase: baseUrl,
        authlibMetaUrl: `${baseUrl}/api/authlib-injector`,
      });

      const login = await auth.loginEly({ username: 'winxcy', password: 'pw' });
      expect(login.ok).toBe(true);

      // L1: cape MUST survive getCurrentAccount() (simulating emitState()!)
      const current = auth.getCurrentAccount();
      expect(current?.capeDataUrl?.startsWith('data:image/png;base64,')).toBe(true);

      // H6: 5 parallel ensureSessionForLaunch() calls must trigger ONLY ONE /auth/refresh
      const results = await Promise.all([
        auth.ensureSessionForLaunch(),
        auth.ensureSessionForLaunch(),
        auth.ensureSessionForLaunch(),
        auth.ensureSessionForLaunch(),
        auth.ensureSessionForLaunch(),
      ]);
      expect(refreshCount).toBe(1);
      for (const r of results) {
        expect(r.status).toBe('valid');
        if (r.status === 'valid') expect(r.accessToken).toBe('ely_tok_rotated_2222');
      }

      // M7: logout must NOT clear admin secrets registered with LauncherLogger
      await auth.logout();
      logger.info('test', 'leak check custom_nonstandard_admin_secret_987654 custom_ptero_secret_123456');
      const lastLog = logger.getRecent().at(-1)?.text ?? '';
      expect(lastLog).not.toContain('custom_nonstandard_admin_secret_987654');
      expect(lastLog).not.toContain('custom_ptero_secret_123456');
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('preserves files transitioned from managed to seed-once (M4) and migrates Xaero data (L5)', async () => {
    const tmp = mkTempDir('srz-m4-');
    const logger = new LauncherLogger(path.join(tmp, 'logs'));
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const syncer = new PackSyncer(tmp, netClient, logger);
    const gameDir = path.join(tmp, 'instances', 's1');
    const cfgBytes = Buffer.from('renderDistance = 48\n');
    const cfgSha = sha256Buffer(cfgBytes);

    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(cfgBytes);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const baseManifest: PackManifest = {
        schema: 1,
        packId: 'srz',
        profileId: 'main',
        displayName: 'Srz',
        instanceId: 's1',
        sequence: 1,
        version: '1.0.0',
        minLauncher: '1.0.0',
        minecraft: '1.21.1',
        loader: { type: 'neoforge', version: '21.1.268' },
        javaMajor: 21,
        recommendedRamMb: 4096,
        authMode: 'ely-online',
        server: { name: 'Srz', host: '127.0.0.1', port: 27100 },
        engineLockSha256: 'a'.repeat(64),
        engineLockUrls: [`${baseUrl}/lock`],
        userPreserved: [],
        files: [
          {
            path: 'config/create-client.toml',
            policy: 'managed',
            size: cfgBytes.length,
            sha256: cfgSha,
            urls: [`${baseUrl}/cfg`],
          },
        ],
      };

      await syncer.sync(baseManifest, 'sha1', gameDir);
      const cfgPath = path.join(gameDir, 'config', 'create-client.toml');
      expect(fs.existsSync(cfgPath)).toBe(true);

      // Player customizes file, then release 2 changes policy from managed -> seed-once
      fs.writeFileSync(cfgPath, 'playerCustom = true\n', 'utf8');
      const m2: PackManifest = {
        ...baseManifest,
        sequence: 2,
        version: '1.0.1',
        files: [{ ...baseManifest.files[0], policy: 'seed-once' }],
      };
      const res2 = await syncer.sync(m2, 'sha2', gameDir);
      expect(res2.removedFiles).toBe(0);
      expect(fs.existsSync(cfgPath)).toBe(true);
      expect(fs.readFileSync(cfgPath, 'utf8')).toBe('playerCustom = true\n');

      // L5: Xaero folder + config/xaero*.txt migration
      fs.mkdirSync(path.join(gameDir, 'xaero', 'minimap'), { recursive: true });
      fs.writeFileSync(path.join(gameDir, 'xaero', 'minimap', 'waypoints.txt'), 'home:0:64:0\n');
      fs.writeFileSync(path.join(gameDir, 'config', 'xaerominimap.txt'), 'zoom:2\n');
      const s2Dir = path.join(tmp, 'instances', 's2');
      fs.mkdirSync(s2Dir, { recursive: true });
      syncer.migrateUserPrefsIfNewInstance(gameDir, s2Dir);
      expect(fs.readFileSync(path.join(s2Dir, 'xaero', 'minimap', 'waypoints.txt'), 'utf8')).toBe('home:0:64:0\n');
      expect(fs.readFileSync(path.join(s2Dir, 'config', 'xaerominimap.txt'), 'utf8')).toBe('zoom:2\n');
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('resumes interrupted large downloads via HTTP Range/If-Range (I2) and accepts gzipped responses (L7)', async () => {
    const tmp = mkTempDir('srz-range-');
    const logger = new LauncherLogger();
    const netClient = new MirrorNetworkClient(logger, 'auto');

    const fullPayload = Buffer.alloc(64 * 1024);
    for (let i = 0; i < fullPayload.length; i++) fullPayload[i] = i & 0xff;
    const fullSha = sha256Buffer(fullPayload);

    const tinyRaw = Buffer.from('tiny');
    const tinyGzip = zlib.gzipSync(tinyRaw); // gzipped wire length > 4 raw bytes!
    expect(tinyGzip.length).toBeGreaterThan(tinyRaw.length);

    let rangeReqCount = 0;
    let sawRangeHeader: string | undefined;
    const srv = http.createServer((req, res) => {
      if (req.url === '/large.bin') {
        rangeReqCount++;
        const range = req.headers.range;
        if (!range) {
          // First attempt: send 24 KiB then abruptly destroy socket mid-stream
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(fullPayload.length),
            ETag: '"v1-large"',
          });
          res.write(fullPayload.subarray(0, 24 * 1024));
          setTimeout(() => req.socket.destroy(), 20);
          return;
        }
        sawRangeHeader = range;
        const m = /^bytes=(\d+)-$/.exec(range);
        const start = m ? Number(m[1]) : 0;
        const rest = fullPayload.subarray(start);
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(rest.length),
          'Content-Range': `bytes ${start}-${fullPayload.length - 1}/${fullPayload.length}`,
          ETag: '"v1-large"',
        });
        res.end(rest);
        return;
      }
      if (req.url === '/tiny-gzip.dat') {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'gzip',
          'Content-Length': String(tinyGzip.length),
        });
        res.end(tinyGzip);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const dest = path.join(tmp, 'large.bin');
      // Attempt 1 fails mid-stream, preserving .resume
      await expect(
        netClient.downloadFile({
          urls: [`${baseUrl}/large.bin`],
          destPath: dest,
          expectedSize: fullPayload.length,
          expectedSha256: fullSha,
          resumable: true,
        }),
      ).rejects.toThrow();
      expect(fs.existsSync(`${dest}.resume`)).toBe(true);

      // A failed mirror must not throw away bytes saved by an earlier attempt.
      const partial = fs.readFileSync(`${dest}.resume`);
      await expect(netClient.downloadFile({
        urls: [`${baseUrl}/unavailable.bin`],
        destPath: dest,
        expectedSize: fullPayload.length,
        expectedSha256: fullSha,
        resumable: true,
      })).rejects.toThrow(/404/);
      expect(fs.readFileSync(`${dest}.resume`)).toEqual(partial);

      // Attempt 2 resumes via Range and verifies full SHA-256
      let received = 0;
      const res = await netClient.downloadFile({
        urls: [`${baseUrl}/large.bin`],
        destPath: dest,
        expectedSize: fullPayload.length,
        expectedSha256: fullSha,
        resumable: true,
        onProgress: (_dl, _total, _source, delta) => { received += delta ?? 0; },
      });
      expect(received).toBe(fullPayload.length - partial.length);
      expect(rangeReqCount).toBe(2);
      expect(sawRangeHeader).toBe(`bytes=${partial.length}-`);
      expect(res.sha256).toBe(fullSha);
      expect(fs.readFileSync(dest).equals(fullPayload)).toBe(true);
      expect(fs.existsSync(`${dest}.resume`)).toBe(false);

      // L7: gzipped wire Content-Length > expectedSize must NOT falsely reject valid decoded payload
      const gzDest = path.join(tmp, 'tiny.dat');
      const gzRes = await netClient.downloadFile({
        urls: [`${baseUrl}/tiny-gzip.dat`],
        destPath: gzDest,
        expectedSize: tinyRaw.length,
        expectedSha256: sha256Buffer(tinyRaw),
      });
      expect(gzRes.size).toBe(tinyRaw.length);
      expect(fs.readFileSync(gzDest).equals(tinyRaw)).toBe(true);

      const totals: number[] = [];
      const streamed = await netClient.downloadFile({
        urls: [`${baseUrl}/tiny-gzip.dat`],
        destPath: path.join(tmp, 'unknown.dat'),
        expectedSha256: sha256Buffer(tinyRaw),
        onProgress: (_dl, total) => totals.push(total),
      });
      expect(streamed.size).toBe(tinyRaw.length);
      expect(new Set(totals)).toEqual(new Set([0]));
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('migrates only known server addresses, never unrelated servers with default or matching names', () => {
    const dat = path.join(mkTempDir('srz-address-'), 'servers.dat');
    const others = [
      { ip: 'friends.example', name: 'Minecraft Server' },
      { ip: 'local.example', name: 'Средиземье' },
      { ip: 'creative.example', name: 'Create Aeronautics' },
    ];
    const original = buildServersDat(others);
    fs.writeFileSync(dat, original);
    expect(ensureServerEntryName(dat, 'new.example:25565', 'Средиземье', [], ['old.example'])).toBe(false);
    expect(fs.readFileSync(dat)).toEqual(original);

    fs.writeFileSync(dat, buildServersDat([...others, { ip: 'old.example', name: 'Мой сезон' }]));
    expect(ensureServerEntryName(dat, 'new.example:25565', 'Средиземье', [], ['old.example'])).toBe(true);
    expect(readServerEntriesFromBuffer(fs.readFileSync(dat))).toEqual([
      ...others, { ip: 'new.example:25565', name: 'Мой сезон' },
    ]);
  });

  it('rejects missing SHA-256 in launcher updater and clears stale verified manifest (M5)', async () => {
    const tmp = mkTempDir('srz-m5-');
    const keys = generateEd25519KeyPair();
    const logger = new LauncherLogger();
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const updater = new Ed25519LauncherUpdater(
      '1.0.0',
      keys.publicKeyPem,
      netClient,
      logger,
      true,
      path.join(tmp, 'updates'),
    );

    const badRel: LauncherReleaseManifest = {
      schema: 1,
      version: '1.2.0',
      publishedAt: new Date().toISOString(),
      notes: 'No hash',
      platforms: {
        [currentPlatformKey()]: {
          url: 'https://example.com/installer.dmg',
          size: 1000,
          sha256: '', // invalid empty sha256!
          installerType: 'dmg',
        },
      },
    };
    const body = JSON.stringify(badRel);
    const sig = signEd25519(canonicalJson(badRel), keys.privateKeyPem);

    const srv = http.createServer((req, res) => {
      if (req.url === '/launcher/latest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }
      if (req.url === '/launcher/latest.json.sig') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(sig);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const check = await updater.checkForUpdate([baseUrl]);
      expect(check.available).toBe(false);
      expect(check.error).toMatch(/SHA-256/i);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('handles P1/X1 mod sync (client-only prefixes, server-only prefixes, SHA-256 filename drift, projectId optional updates)', () => {
    const plan = classifyServerMods({
      profileId: 'aeronautics-s1',
      serverMods: [
        // Same SHA-256 as client etched-5.1.0.jar despite different filename -> unchanged, zero churn!
        { filename: 'etched-5.1.0-1.21.1-neoforge.jar', size: 100, modifiedMs: 1, sha1: '1'.repeat(40), sha256: 'a'.repeat(64) },
        // Update to existing client_side: 'optional' mod (create) matched by projectId -> toAdd (NOT skipped!)
        { filename: 'create-1.21.1-6.0.11.jar', size: 200, modifiedMs: 1, sha1: '2'.repeat(40), sha256: 'b'.repeat(64) },
        // Server-only prefixes newly added (servercore, tectonic, lithostitched, Terralith) -> serverOnlySkipped
        { filename: 'servercore-neoforge-1.5.19.jar', size: 300, modifiedMs: 1, sha1: '3'.repeat(40), sha256: 'c'.repeat(64) },
        { filename: 'Terralith_1.21.1_v2.6.2.jar', size: 400, modifiedMs: 1, sha1: '4'.repeat(40), sha256: 'd'.repeat(64) },
        // Client-only mod also present on server (appleskin) -> must NOT duplicate in resultingFiles!
        { filename: 'appleskin-neoforge-mc1.21-3.0.9.jar', size: 50, modifiedMs: 1, sha1: '5'.repeat(40), sha256: 'e'.repeat(64) },
      ],
      currentClientFiles: [
        { path: 'mods/fancymenu_neoforge_3.8.3.jar', policy: 'managed', size: 90, sha256: 'f'.repeat(64), urls: ['https://cdn.modrinth.com/fm.jar'] },
        { path: 'mods/drippyloadingscreen_neoforge.jar', policy: 'managed', size: 90, sha256: '0'.repeat(64), urls: ['https://cdn.modrinth.com/dl.jar'] },
        { path: 'mods/etched-5.1.0.jar', policy: 'managed', size: 100, sha1: '1'.repeat(40), sha256: 'a'.repeat(64), urls: ['https://cdn.modrinth.com/etched.jar'] },
        { path: 'mods/create-1.21.1-6.0.10.jar', policy: 'managed', size: 190, sha1: '9'.repeat(40), sha256: '8'.repeat(64), urls: ['https://cdn.modrinth.com/create10.jar'] },
        { path: 'mods/appleskin-neoforge-mc1.21-3.0.9.jar', policy: 'managed', size: 50, sha1: '5'.repeat(40), sha256: 'e'.repeat(64), urls: ['https://cdn.modrinth.com/apple.jar'] },
      ],
      modrinthBySha1: {
        ['9'.repeat(40)]: { projectId: 'create-proj', title: 'Create', url: 'https://cdn.modrinth.com/create10.jar', clientSide: 'optional' },
        ['2'.repeat(40)]: { projectId: 'create-proj', title: 'Create', url: 'https://cdn.modrinth.com/create11.jar', clientSide: 'optional' },
      },
    });

    expect(plan.toRemove).toEqual([]);
    expect(plan.toAdd.map((m) => m.filename)).toEqual(['create-1.21.1-6.0.11.jar']);
    expect(plan.serverOnlySkipped.map((m) => m.filename)).toEqual([
      'servercore-neoforge-1.5.19.jar',
      'Terralith_1.21.1_v2.6.2.jar',
    ]);
    expect(plan.clientOnlyKept.map((m) => m.filename)).toEqual([
      'fancymenu_neoforge_3.8.3.jar',
      'drippyloadingscreen_neoforge.jar',
      'appleskin-neoforge-mc1.21-3.0.9.jar',
    ]);
    // Verify no duplicate paths in resultingFiles
    const paths = plan.resultingFiles.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toContain('mods/create-1.21.1-6.0.11.jar');
    expect(paths).not.toContain('mods/create-1.21.1-6.0.10.jar');
    expect(paths).toContain('mods/etched-5.1.0.jar');
  });

  it('validates updateSettings, JVM args parsing/filtering (M1), crash signals/quickFix (H5), graphics presets & screenshots', async () => {
    // M1: splitJvmArgs & validateCustomJvmArgs
    expect(splitJvmArgs('-Dfoo="bar baz" -XX:+UseG1GC')).toEqual(['-Dfoo=bar baz', '-XX:+UseG1GC']);
    expect(() => validateCustomJvmArgs('-javaagent:/evil.jar')).toThrow(/Запрещённый JVM-аргумент/);
    expect(() => validateCustomJvmArgs('-XX:OnOutOfMemoryError="calc.exe"')).toThrow(/Запрещённый JVM-аргумент/);
    expect(validateCustomJvmArgs('-XX:+UseG1GC -Dfoo="hello world"')).toEqual(['-XX:+UseG1GC', '-Dfoo=hello world']);

    // H5: signal diagnosis & quickFix
    const sigkillDiag = diagnoseMinecraftCrash(-1, '', undefined, {
      signal: 'SIGKILL',
      currentRamMb: 4096,
      totalRamMb: 16384,
    });
    expect(sigkillDiag.probableCause).toMatch(/оперативной памяти/i);
    expect(sigkillDiag.quickFix?.id).toBe('raise-ram');
    expect(sigkillDiag.quickFix?.targetRamMb).toBeGreaterThan(4096);

    const sigsegvDiag = diagnoseMinecraftCrash(-1, '', undefined, { signal: 'SIGSEGV' });
    expect(sigsegvDiag.probableCause).toMatch(/SIGSEGV/);
    expect(sigsegvDiag.quickFix?.id).toBe('verify-files');

    // L7: invalid port returns { online: false } cleanly without throwing
    const badPing = await pingMinecraftServer('127.0.0.1', 99999);
    expect(badPing.online).toBe(false);

    // X3: servers.dat migrates server IP/port non-destructively
    const tmp = mkTempDir('srz-orch-');
    const datPath = path.join(tmp, 'servers.dat');
    fs.writeFileSync(
      datPath,
      buildServersDat([
        { ip: '89.248.236.145:27100', name: 'Средиземье' },
        { ip: 'other.example.com:25565', name: 'Friend Server' },
      ]),
    );
    expect(
      ensureServerEntryName(datPath, 'play.new-sredizemye.ru:25565', 'Средиземье', [], ['89.248.236.145:27100']),
    ).toBe(true);
    expect(readServerEntriesFromBuffer(fs.readFileSync(datPath))).toEqual([
      { ip: 'play.new-sredizemye.ru:25565', name: 'Средиземье' },
      { ip: 'other.example.com:25565', name: 'Friend Server' },
    ]);

    // Orchestrator M1 validation + Graphics Presets + QuickFix
    const orch = new LauncherOrchestrator({
      dataDir: path.join(tmp, 'launcher-data'),
      appVersion: '1.1.0',
      cipher: mockCipher,
      packPublicKeyPem: null,
      launcherPublicKeyPem: null,
      isPackaged: true,
    });
    expect(() => orch.updateSettings({ ramMb: Number.NaN })).toThrow();
    expect(() => orch.updateSettings({ selectedProfileId: 'other-profile' })).toThrow(/selectProfile/);
    expect(() => orch.updateSettings({ customJvmArgs: '-javaagent:/tmp/x.jar' })).toThrow();
    expect(() => orch.updateSettings({ feedBaseUrls: ['http://insecure.example.com'] })).toThrow(/https/);

    const gameDir = orch.getInstanceGameDir();
    fs.mkdirSync(path.join(gameDir, 'shaderpacks'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'shaderpacks', 'BSL.zip'), 'zip');
    setActiveShader(gameDir, 'BSL.zip');

    // Invalid drafts and unrelated settings must never touch the active shader.
    expect(() => orch.updateSettings({ graphicsPreset: 'low', feedBaseUrls: ['invalid'] })).toThrow();
    expect(readActiveShader(gameDir)).toBe('BSL.zip');
    expect(() => orch.updateSettings({ fixedBackground: 'sunset' as never })).toThrow();
    const windowPrefs = orch.updateSettings({
      hideToTrayOnLaunch: true, closeOnLaunch: true, timeOfDayBackground: false, fixedBackground: 'night',
    });
    expect(windowPrefs.fixedBackground).toBe('night');
    expect(windowPrefs.closeOnLaunch).toBe(false);
    expect(readActiveShader(gameDir)).toBe('BSL.zip');
    const committed = orch.updateSettings({ graphicsPreset: 'low', ramMb: 2048, quickPlayOnLaunch: true });
    expect(committed).toMatchObject({ graphicsPreset: 'low', ramMb: 2048, quickPlayOnLaunch: true });
    expect(readActiveShader(gameDir)).toBeNull();

    const lowRes = await orch.applyGraphicsPreset('low');
    expect(lowRes.ok).toBe(true);
    expect(readActiveShader(gameDir)).toBeNull();
    const obsoleteConfig = path.join(gameDir, 'config', 'ssrd-common.toml');
    expect(fs.existsSync(obsoleteConfig)).toBe(false);
    fs.writeFileSync(obsoleteConfig, '# legacy player file');

    const shadersRes = await orch.applyGraphicsPreset('shaders');
    expect(shadersRes.ok).toBe(true);
    expect(shadersRes.shadersChanged).toBe('BSL.zip');
    expect(readActiveShader(gameDir)).toBe('BSL.zip');
    expect(fs.readFileSync(obsoleteConfig, 'utf8')).toBe('# legacy player file');

    const fixRes = await orch.applyCrashQuickFix('raise-ram', 6144);
    expect(fixRes.ok).toBe(true);
    expect(orch.getBootstrapState().settings.ramMb).toBeLessThanOrEqual(6144);

    // Screenshot gallery path validation & listing
    expect(() => assertSafeScreenshotFilename('../escape.png')).toThrow();
    expect(() => assertSafeScreenshotFilename('evil.exe')).toThrow();
    expect(() => assertSafeScreenshotFilename('CON.png')).toThrow();
    expect(assertSafeScreenshotFilename('2026-12-07_12.00.00.png')).toBe('2026-12-07_12.00.00.png');

    const shotsDir = path.join(gameDir, 'screenshots');
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.writeFileSync(path.join(shotsDir, 'old.png'), VALID_PNG);
    fs.utimesSync(path.join(shotsDir, 'old.png'), new Date(1000), new Date(1000));
    fs.writeFileSync(path.join(shotsDir, 'new.png'), VALID_PNG);
    fs.utimesSync(path.join(shotsDir, 'new.png'), new Date(2000), new Date(2000));
    fs.writeFileSync(path.join(shotsDir, 'ignored.txt'), 'not an image');

    const shots = await listScreenshotsInGameDir(gameDir);
    expect(shots.map((s) => s.filename)).toEqual(['new.png', 'old.png']);
    expect(resolveSafeScreenshotPath(gameDir, 'new.png')).toBe(path.join(shotsDir, 'new.png'));
    expect(() => resolveSafeScreenshotPath(gameDir, '../options.txt')).toThrow();
  });

  it('surfaces plaintext pre-auth auth_error on AdminBridgeClient cleanly (S5)', async () => {
    const tmp = mkTempDir('srz-s5-');
    const idKp = crypto.generateKeyPairSync('ed25519');
    const idPubSpki = (idKp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
    const ephKp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const ephPubB64 = (ephKp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
    const nonce = '0123456789abcdef0123456789abcdef';
    const sigB64 = crypto
      .sign(null, Buffer.from(`srz-admin-id-v1:${nonce}:${ephPubB64}`, 'utf8'), idKp.privateKey)
      .toString('base64');

    // Minimal HTTP + WebSocket mock server (serves both Ely.by endpoints and /_admin WS)
    const srv = http.createServer((req, res) => {
      if (req.url === '/auth/validate' || req.url === '/api/authlib-injector/sessionserver/session/minecraft/join') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    srv.on('upgrade', (req, socket) => {
      const wsKey = req.headers['sec-websocket-key'];
      const accept = crypto
        .createHash('sha1')
        .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.write(
        encodeWsTextFrame(
          JSON.stringify({
            type: 'challenge',
            nonce,
            serverPub: ephPubB64,
            serverIdSig: sigB64,
          }),
        ),
      );
      let acc = Buffer.alloc(0);
      let replied = false;
      socket.on('data', (chunk: Buffer) => {
        if (replied) return;
        acc = Buffer.concat([acc, chunk]);
        const decoded = decodeWsClientFrame(acc);
        if (decoded) {
          const parsed = JSON.parse(decoded.text) as { type?: string };
          if (parsed.type === 'auth') {
            replied = true;
            // Server rejects auth in plaintext BEFORE auth_ok (exact S5 scenario!)
            socket.write(encodeWsTextFrame(JSON.stringify({ type: 'auth_error', error: 'Ely.by session rejected by server' })));
            socket.end();
          }
        }
      });
    });

    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const logger = new LauncherLogger();
      const store = new TokenStore(path.join(tmp, 'state'), mockCipher);
      const winxcy = {
        uuid: 'd859c12d-e361-4242-92c8-c870c010eb02',
        username: 'winxcy',
        type: 'ely' as const,
        skinModel: 'classic' as const,
      };
      store.saveNewAccount(winxcy, 'tok_admin_12345678');
      const auth = new ElyAuthService(store, path.join(tmp, 'skins'), path.join(tmp, 'state'), logger, {
        authBase: baseUrl,
        skinsBase: baseUrl,
        authlibMetaUrl: `${baseUrl}/api/authlib-injector`,
      });
      const bridge = new AdminBridgeClient(
        auth,
        logger,
        () => ({ profileId: 'p1', bluemapUrl: `${baseUrl}/`, adminBridgePublicKey: idPubSpki }),
        () => winxcy,
      );
      const res = await bridge.connect('p1');
      expect(res.ok).toBe(false);
      expect(res.error).toBe('Ely.by session rejected by server');
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('rejects untrusted Modrinth CDN URLs and unhashed mods in AdminGitHubPublisher (M6)', async () => {
    const tmp = mkTempDir('srz-m6-');
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.includes('/project/bad-cdn/version')) {
        res.end(
          JSON.stringify([
            {
              id: 'v1',
              version_type: 'release',
              files: [
                {
                  url: 'https://evil.example.com/malicious.jar',
                  filename: 'malicious.jar',
                  primary: true,
                  size: 100,
                  hashes: { sha1: 'a'.repeat(40) },
                },
              ],
            },
          ]),
        );
        return;
      }
      if (req.url?.includes('/project/bad-cdn')) {
        res.end(JSON.stringify({ id: 'bad-cdn', title: 'BadCDN', project_type: 'mod', server_side: 'required', client_side: 'required' }));
        return;
      }
      if (req.url?.includes('/project/not-a-mod')) {
        res.end(JSON.stringify({ id: 'not-a-mod', title: 'SomeShader', project_type: 'shader', server_side: 'optional', client_side: 'required' }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;

    try {
      const logger = new LauncherLogger();
      const secrets = new AdminSecretsStore(tmp, mockCipher, logger);
      secrets.update({ githubToken: 'ghp_TestToken1234567890' });
      const pub = new AdminGitHubPublisher(secrets, logger, {
        githubApiBase: `http://127.0.0.1:${port}`,
        modrinthApiBase: `http://127.0.0.1:${port}`,
      });

      await expect(
        pub.downloadModrinthModJar({
          projectId: 'not-a-mod',
          mcVersion: '1.21.1',
          loaderType: 'neoforge',
          serverMods: [],
          clientEntries: [],
        }),
      ).rejects.toThrow(/тип shader/i);

      await expect(
        pub.downloadModrinthModJar({
          projectId: 'bad-cdn',
          mcVersion: '1.21.1',
          loaderType: 'neoforge',
          serverMods: [],
          clientEntries: [],
        }),
      ).rejects.toThrow(/Недоверенный источник/);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('heals missing <sha1>.json asset index alias locally and passes warm launch with zero network calls', async () => {
    const tmp = mkTempDir('srz-xmcl-warm-');
    const logger = new LauncherLogger();
    const mcRoot = path.join(tmp, 'minecraft');
    const stateDir = path.join(tmp, 'state');

    const clientJarBytes = Buffer.from('fake-client-jar-content');
    const clientJarSha1 = sha1Buffer(clientJarBytes);
    const assetBytes = Buffer.from('hello-asset');
    const assetSha1 = sha1Buffer(assetBytes);
    const assetIndexJson = JSON.stringify({
      objects: {
        'minecraft/lang/en_us.json': { hash: assetSha1, size: assetBytes.length },
      },
    });
    const assetIndexSha1 = sha1Buffer(assetIndexJson);

    // Materialize a pre-1.2.2 installation: 17.json exists, <sha1>.json is MISSING
    fs.mkdirSync(path.join(mcRoot, 'versions', '1.21.1'), { recursive: true });
    fs.mkdirSync(path.join(mcRoot, 'versions', 'neoforge-21.1.268'), { recursive: true });
    fs.mkdirSync(path.join(mcRoot, 'assets', 'indexes'), { recursive: true });
    fs.mkdirSync(path.join(mcRoot, 'assets', 'objects', assetSha1.slice(0, 2)), { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });

    fs.writeFileSync(path.join(mcRoot, 'versions', '1.21.1', '1.21.1.jar'), clientJarBytes);
    fs.writeFileSync(
      path.join(mcRoot, 'versions', '1.21.1', '1.21.1.json'),
      JSON.stringify({
        id: '1.21.1',
        type: 'release',
        mainClass: 'net.minecraft.client.main.Main',
        assets: '17',
        assetIndex: {
          id: '17',
          sha1: assetIndexSha1,
          size: Buffer.byteLength(assetIndexJson),
          totalSize: assetBytes.length,
          url: 'http://127.0.0.1:1/unreachable/17.json',
        },
        downloads: {
          client: {
            sha1: clientJarSha1,
            size: clientJarBytes.length,
            url: 'http://127.0.0.1:1/unreachable/client.jar',
          },
        },
        libraries: [],
      }),
    );
    fs.writeFileSync(
      path.join(mcRoot, 'versions', 'neoforge-21.1.268', 'neoforge-21.1.268.json'),
      JSON.stringify({
        id: 'neoforge-21.1.268',
        inheritsFrom: '1.21.1',
        type: 'release',
        mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
        libraries: [],
      }),
    );
    fs.writeFileSync(path.join(mcRoot, 'assets', 'indexes', '17.json'), assetIndexJson);
    fs.writeFileSync(
      path.join(mcRoot, 'assets', 'objects', assetSha1.slice(0, 2), assetSha1),
      assetBytes,
    );
    fs.writeFileSync(
      path.join(stateDir, 'loader-1.21.1-neoforge-21.1.268.json'),
      JSON.stringify({
        minecraft: '1.21.1',
        loader: { type: 'neoforge', version: '21.1.268' },
        versionId: 'neoforge-21.1.268',
        installedAt: new Date().toISOString(),
      }),
    );

    const netClient = new MirrorNetworkClient(logger, 'auto');
    let networkCalls = 0;
    netClient.downloadFile = async () => {
      networkCalls++;
      throw new Error('Network must not be called on warm launch');
    };
    netClient.fetchTextWithFallback = async () => {
      networkCalls++;
      throw new Error('Network must not be called on warm launch');
    };

    const engine = new XmclGameEngine(tmp, netClient, logger);
    const resolved = await engine.ensureMinecraftAndLoader(
      '1.21.1',
      { type: 'neoforge', version: '21.1.268' },
      '/nonexistent/java',
    );

    expect(resolved.id).toBe('neoforge-21.1.268');
    expect(networkCalls).toBe(0);
    expect(fs.existsSync(path.join(mcRoot, 'assets', 'indexes', `${assetIndexSha1}.json`))).toBe(true);
    expect(await diagnoseInstallation(resolved)).toBeUndefined();
  });

  it('repairs missing assetIndex via mirrored download without re-running NeoForge installer', async () => {
    const tmp = mkTempDir('srz-xmcl-repair-');
    const logger = new LauncherLogger();
    const mcRoot = path.join(tmp, 'minecraft');
    const stateDir = path.join(tmp, 'state');

    const clientJarBytes = Buffer.from('fake-client-jar-content-2');
    const clientJarSha1 = sha1Buffer(clientJarBytes);
    const assetBytes = Buffer.from('hello-asset-2');
    const assetSha1 = sha1Buffer(assetBytes);
    const assetIndexJson = JSON.stringify({
      objects: {
        'minecraft/lang/en_us.json': { hash: assetSha1, size: assetBytes.length },
      },
    });
    const assetIndexSha1 = sha1Buffer(assetIndexJson);

    const srv = http.createServer((req, res) => {
      if (req.url === '/indexes/17.json') {
        res.setHeader('Content-Type', 'application/json');
        res.end(assetIndexJson);
        return;
      }
      res.statusCode = 404;
      res.end('not found');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;

    try {
      fs.mkdirSync(path.join(mcRoot, 'versions', '1.21.1'), { recursive: true });
      fs.mkdirSync(path.join(mcRoot, 'versions', 'neoforge-21.1.268'), { recursive: true });
      fs.mkdirSync(path.join(mcRoot, 'assets', 'objects', assetSha1.slice(0, 2)), { recursive: true });
      fs.mkdirSync(stateDir, { recursive: true });

      fs.writeFileSync(path.join(mcRoot, 'versions', '1.21.1', '1.21.1.jar'), clientJarBytes);
      fs.writeFileSync(
        path.join(mcRoot, 'versions', '1.21.1', '1.21.1.json'),
        JSON.stringify({
          id: '1.21.1',
          type: 'release',
          mainClass: 'net.minecraft.client.main.Main',
          assets: '17',
          assetIndex: {
            id: '17',
            sha1: assetIndexSha1,
            size: Buffer.byteLength(assetIndexJson),
            totalSize: assetBytes.length,
            url: `http://127.0.0.1:${port}/indexes/17.json`,
          },
          downloads: {
            client: {
              sha1: clientJarSha1,
              size: clientJarBytes.length,
              url: 'http://127.0.0.1:1/unreachable/client.jar',
            },
          },
          libraries: [],
        }),
      );
      fs.writeFileSync(
        path.join(mcRoot, 'versions', 'neoforge-21.1.268', 'neoforge-21.1.268.json'),
        JSON.stringify({
          id: 'neoforge-21.1.268',
          inheritsFrom: '1.21.1',
          type: 'release',
          mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
          libraries: [],
        }),
      );
      fs.writeFileSync(
        path.join(mcRoot, 'assets', 'objects', assetSha1.slice(0, 2), assetSha1),
        assetBytes,
      );
      fs.writeFileSync(
        path.join(stateDir, 'loader-1.21.1-neoforge-21.1.268.json'),
        JSON.stringify({
          minecraft: '1.21.1',
          loader: { type: 'neoforge', version: '21.1.268' },
          versionId: 'neoforge-21.1.268',
          installedAt: new Date().toISOString(),
        }),
      );

      const downloadedUrls: string[] = [];
      const netClient = new MirrorNetworkClient(logger, 'auto');
      const realDownload = netClient.downloadFile.bind(netClient);
      netClient.downloadFile = async (opts) => {
        downloadedUrls.push(...opts.urls);
        if (opts.urls.some((u) => u.includes('neoforge'))) {
          throw new Error('Must not re-download NeoForge installer for assetIndex-only issue');
        }
        return realDownload(opts);
      };

      const engine = new XmclGameEngine(tmp, netClient, logger);
      const resolved = await engine.ensureMinecraftAndLoader(
        '1.21.1',
        { type: 'neoforge', version: '21.1.268' },
        '/nonexistent/java',
      );

      expect(resolved.id).toBe('neoforge-21.1.268');
      expect(downloadedUrls.some((u) => u.endsWith('/indexes/17.json'))).toBe(true);
      expect(fs.existsSync(path.join(mcRoot, 'assets', 'indexes', '17.json'))).toBe(true);
      expect(fs.existsSync(path.join(mcRoot, 'assets', 'indexes', `${assetIndexSha1}.json`))).toBe(true);
      expect(await diagnoseInstallation(resolved)).toBeUndefined();

      // Subsequent launch must succeed with zero network calls
      netClient.downloadFile = async () => {
        throw new Error('Second launch must be offline-ready');
      };
      const resolvedSecond = await engine.ensureMinecraftAndLoader(
        '1.21.1',
        { type: 'neoforge', version: '21.1.268' },
        '/nonexistent/java',
      );
      expect(resolvedSecond.id).toBe('neoforge-21.1.268');
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('parses hdiutil plist mount points, resolves macOS update targets, and cleans up old installers', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>system-entities</key><array>
  <dict><key>content-hint</key><string>GUID_partition_scheme</string></dict>
  <dict><key>mount-point</key><string>/Volumes/СРЕДИЗЕМЬЕ 1 &amp; Fix</string></dict>
</array></dict></plist>`;
    expect(parseHdiutilMountPoints(plist)).toEqual(['/Volumes/СРЕДИЗЕМЬЕ 1 & Fix']);

    expect(
      resolveMacUpdateTarget('/Applications/СРЕДИЗЕМЬЕ.app/Contents/MacOS/СРЕДИЗЕМЬЕ', 'СРЕДИЗЕМЬЕ.app'),
    ).toBe('/Applications/СРЕДИЗЕМЬЕ.app');
    expect(
      resolveMacUpdateTarget('/Users/alex/Applications/СРЕДИЗЕМЬЕ.app/Contents/MacOS/СРЕДИЗЕМЬЕ', 'СРЕДИЗЕМЬЕ.app'),
    ).toBe('/Users/alex/Applications/СРЕДИЗЕМЬЕ.app');
    expect(
      resolveMacUpdateTarget('/Volumes/СРЕДИЗЕМЬЕ/СРЕДИЗЕМЬЕ.app/Contents/MacOS/СРЕДИЗЕМЬЕ', 'СРЕДИЗЕМЬЕ.app'),
    ).toBe('/Applications/СРЕДИЗЕМЬЕ.app');
    expect(
      resolveMacUpdateTarget(
        '/private/var/folders/xx/AppTranslocation/ABC/d/СРЕДИЗЕМЬЕ.app/Contents/MacOS/СРЕДИЗЕМЬЕ',
        'СРЕДИЗЕМЬЕ.app',
      ),
    ).toBe('/Applications/СРЕДИЗЕМЬЕ.app');
    expect(
      resolveMacUpdateTarget('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', 'СРЕДИЗЕМЬЕ.app'),
    ).toBeNull();

    expect(buildWindowsNsisUpdateArgs()).toEqual(['--updated', '/S', '--force-run']);

    const updDir = mkTempDir('srz-cleanup-upd-');
    fs.writeFileSync(path.join(updDir, 'Sredizemye-Launcher-1.3.7-win32-x64.exe'), 'old');
    fs.writeFileSync(path.join(updDir, 'Sredizemye-Launcher-1.3.9-darwin-arm64.dmg'), 'current');
    fs.writeFileSync(path.join(updDir, 'Sredizemye-Launcher-1.3.9-darwin-arm64.dmg.resume'), 'current-resume');
    fs.writeFileSync(path.join(updDir, 'Sredizemye-Launcher-1.4.0-darwin-arm64.dmg.resume'), 'newer-resume');
    fs.writeFileSync(path.join(updDir, 'keep-me.txt'), 'unrelated');

    const removed = cleanupOldInstallers(updDir, '1.3.9');
    expect(removed).toBe(3);
    expect(fs.existsSync(path.join(updDir, 'Sredizemye-Launcher-1.3.7-win32-x64.exe'))).toBe(false);
    expect(fs.existsSync(path.join(updDir, 'Sredizemye-Launcher-1.3.9-darwin-arm64.dmg'))).toBe(false);
    expect(fs.existsSync(path.join(updDir, 'Sredizemye-Launcher-1.4.0-darwin-arm64.dmg.resume'))).toBe(true);
    expect(fs.existsSync(path.join(updDir, 'keep-me.txt'))).toBe(true);
  });

  it('runs silent 1-click Windows NSIS update (--updated /S --force-run) and quits cleanly', async () => {
    const tmp = mkTempDir('srz-win-upd-');
    const keys = generateEd25519KeyPair();
    const logger = new LauncherLogger();
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const exeBytes = Buffer.from('test-nsis-installer-payload-v1.3.9');

    const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
    const fakeSpawn = ((cmd: string, args?: readonly string[]) => {
      spawned.push({ cmd, args: args ?? [] });
      const ee = new EventEmitter() as ChildProcess;
      ee.unref = () => ee;
      queueMicrotask(() => ee.emit('spawn'));
      return ee;
    }) as unknown as typeof spawn;

    const updater = new Ed25519LauncherUpdater(
      '1.3.8',
      keys.publicKeyPem,
      netClient,
      logger,
      true,
      path.join(tmp, 'updates'),
      { platform: 'win32', arch: 'x64', spawnProc: fakeSpawn },
    );

    let baseUrl = '';
    const fixedPublishedAt = '2026-12-11T14:00:00.000Z';
    const srv = http.createServer((req, res) => {
      const rel: LauncherReleaseManifest = {
        schema: 1,
        version: '1.3.9',
        publishedAt: fixedPublishedAt,
        notes: 'Silent Win update',
        platforms: {
          'win32-x64': {
            url: `${baseUrl}/installer.exe`,
            size: exeBytes.length,
            sha256: sha256Buffer(exeBytes),
            installerType: 'nsis',
          },
        },
      };
      if (req.url === '/installer.exe') {
        res.writeHead(200, { 'Content-Length': String(exeBytes.length) });
        res.end(exeBytes);
        return;
      }
      if (req.url === '/launcher/latest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rel));
        return;
      }
      if (req.url === '/launcher/latest.json.sig') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(signEd25519(canonicalJson(rel), keys.privateKeyPem));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const info = await updater.checkForUpdate([baseUrl]);
      expect(info.available).toBe(true);
      let quitCalled = false;
      const stageMessages: string[] = [];
      const res = await updater.downloadAndApplyUpdate(
        async () => {
          throw new Error('Must not call openPath on Windows NSIS');
        },
        () => {
          quitCalled = true;
        },
        undefined,
        undefined,
        (msg) => stageMessages.push(msg),
      );
      expect(res.ok).toBe(true);
      expect(quitCalled).toBe(true);
      expect(stageMessages.length).toBeGreaterThan(0);
      expect(spawned).toHaveLength(1);
      expect(spawned[0].cmd).toMatch(/Sredizemye-Launcher-1\.3\.9-win32-x64\.exe$/);
      expect(spawned[0].args).toEqual(['--updated', '/S', '--force-run']);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('runs 1-click macOS DMG in-place swap, ejects DMG before quitting, and falls back to Finder when unwritable', async () => {
    const tmp = mkTempDir('srz-mac-upd-');
    const appsDir = path.join(tmp, 'Applications');
    const targetApp = path.join(appsDir, 'СРЕДИЗЕМЬЕ.app');
    const fakeMount = path.join(tmp, 'fake-mount');
    const dmgApp = path.join(fakeMount, 'СРЕДИЗЕМЬЕ.app');
    fs.mkdirSync(path.join(targetApp, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(targetApp, 'Contents', 'Info.plist'), 'v1.3.8');
    fs.mkdirSync(path.join(dmgApp, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(dmgApp, 'Contents', 'Info.plist'), 'v1.3.9');

    const keys = generateEd25519KeyPair();
    const logger = new LauncherLogger();
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const dmgBytes = Buffer.from('DMG-fake-bytes-v1.3.9');
    const fixedPublishedAt = '2026-12-11T14:00:00.000Z';

    let baseUrl = '';
    const srv = http.createServer((req, res) => {
      const rel: LauncherReleaseManifest = {
        schema: 1,
        version: '1.3.9',
        publishedAt: fixedPublishedAt,
        notes: 'Mac 1-click update',
        platforms: {
          'darwin-arm64': {
            url: `${baseUrl}/installer.dmg`,
            size: dmgBytes.length,
            sha256: sha256Buffer(dmgBytes),
            installerType: 'dmg',
          },
        },
      };
      if (req.url === '/installer.dmg') {
        res.writeHead(200, { 'Content-Length': String(dmgBytes.length) });
        res.end(dmgBytes);
        return;
      }
      if (req.url === '/launcher/latest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rel));
        return;
      }
      if (req.url === '/launcher/latest.json.sig') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(signEd25519(canonicalJson(rel), keys.privateKeyPem));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    try {
      const events: string[] = [];
      const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
      const fakeSpawn = ((cmd: string, args?: readonly string[]) => {
        events.push('spawn');
        spawned.push({ cmd, args: args ?? [] });
        const ee = new EventEmitter() as ChildProcess;
        ee.unref = () => ee;
        queueMicrotask(() => ee.emit('spawn'));
        return ee;
      }) as unknown as typeof spawn;

      const updater = new Ed25519LauncherUpdater(
        '1.3.8',
        keys.publicKeyPem,
        netClient,
        logger,
        true,
        path.join(tmp, 'updates'),
        {
          platform: 'darwin',
          arch: 'arm64',
          pid: 42424,
          execPath: path.join(targetApp, 'Contents', 'MacOS', 'СРЕДИЗЕМЬЕ'),
          spawnProc: fakeSpawn,
          attachMacDmg: async () => {
            events.push('attach');
            return [fakeMount];
          },
          copyMacApp: async (src, dst) => {
            events.push('copy');
            const copyDir = (fromDir: string, toDir: string) => {
              fs.mkdirSync(toDir, { recursive: true });
              for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
                const s = path.join(fromDir, entry.name);
                const d = path.join(toDir, entry.name);
                if (entry.isDirectory()) copyDir(s, d);
                else fs.copyFileSync(s, d);
              }
            };
            copyDir(src, dst);
          },
          clearMacQuarantine: async () => {
            events.push('xattr');
          },
          ejectMacVolume: async (mp) => {
            events.push(`eject:${mp}`);
          },
        },
      );

      expect((await updater.checkForUpdate([baseUrl])).available).toBe(true);
      let quitCalled = false;
      const res = await updater.downloadAndApplyUpdate(
        async () => {
          throw new Error('Should not open Finder when in-place swap succeeds');
        },
        () => {
          events.push('quit');
          quitCalled = true;
        },
      );
      expect(res.ok).toBe(true);
      expect(quitCalled).toBe(true);
      // DMG must be ejected BEFORE spawning swap helper and quitting
      expect(events).toEqual(['attach', 'copy', 'xattr', `eject:${fakeMount}`, 'spawn', 'quit']);
      expect(spawned).toHaveLength(1);
      expect(spawned[0].cmd).toBe('/bin/sh');
      expect(spawned[0].args[0]).toBe('-c');
      expect(spawned[0].args[1]).toBe(MAC_ATOMIC_SWAP_SCRIPT);
      expect(spawned[0].args[3]).toBe('42424');
      expect(path.resolve(spawned[0].args[4])).toBe(path.resolve(targetApp));
      // Staged sibling must be hidden (starts with .) and NOT end with .app
      const stagedArg = spawned[0].args[5];
      expect(path.basename(stagedArg)).toMatch(/^\..*\.tmp$/);
      expect(stagedArg.endsWith('.app')).toBe(false);
      expect(fs.existsSync(path.join(stagedArg, 'Contents', 'Info.plist'))).toBe(true);

      // Fallback case: running in dev mode (`node_modules/electron`) must eject DMG cleanly & open Finder
      const fallbackEvents: string[] = [];
      const devUpdater = new Ed25519LauncherUpdater(
        '1.3.8',
        keys.publicKeyPem,
        netClient,
        logger,
        true,
        path.join(tmp, 'updates-dev'),
        {
          platform: 'darwin',
          arch: 'arm64',
          execPath: '/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
          attachMacDmg: async () => [fakeMount],
          ejectMacVolume: async () => {
            fallbackEvents.push('ejected');
          },
        },
      );
      expect((await devUpdater.checkForUpdate([baseUrl])).available).toBe(true);
      const fbRes = await devUpdater.downloadAndApplyUpdate(
        async (p) => {
          fallbackEvents.push(`open:${path.basename(p)}`);
          return '';
        },
        () => {
          fallbackEvents.push('quit');
        },
        undefined,
        async () => false,
      );
      expect(fbRes.ok).toBe(true);
      expect(fallbackEvents).toEqual(['ejected', 'open:Sredizemye-Launcher-1.3.9-darwin-arm64.dmg']);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
