import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import net from 'net';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import {
  canonicalJson,
  generateEd25519KeyPair,
  sha256Buffer,
  signEd25519,
  verifyEd25519,
} from '../src/shared/crypto';
import type {
  ChannelPointer,
  EngineLock,
  LauncherReleaseManifest,
  PackManifest,
} from '../src/shared/types';
import { LauncherLogger, redactSecrets } from '../src/main/logger';
import { MirrorNetworkClient, orderUrlsForMode } from '../src/main/sync/mirror-net';
import {
  canUseLocalDevPack,
  computePackDiff,
  ManifestService,
  validatePackManifest,
} from '../src/main/sync/manifest';
import { PackSyncer } from '../src/main/sync/pack-syncer';
import { TokenStore, type SecretCipher } from '../src/main/auth/token-store';
import { ElyAuthService } from '../src/main/auth/ely-yggdrasil';
import { Ed25519LauncherUpdater, currentPlatformKey } from '../src/main/updater/ed25519-updater';
import { pingMinecraftServer } from '../src/main/network/server-ping';
import { diagnoseMinecraftCrash, LauncherOrchestrator } from '../src/main/orchestrator';
import { buildAuthlibJvmArgs } from '../src/main/runtime/xmcl-engine';
import { ELY_BY, isAdminAccount, isVoiceBridgeAllowedAccount } from '../src/shared/constants';
import {
  readActiveResourcePacks,
  readActiveShader,
  sanitizeExistingContentEntry,
  sanitizeZipFilename,
  setActiveShader,
  setResourcePackEnabled,
} from '../src/main/content/game-content-config';
import {
  ModrinthContentManager,
  validateModrinthDownloadUrl,
} from '../src/main/content/modrinth-content';
import {
  buildOutboundFlushFrame,
  buildOutboundVoiceFrame,
  deriveVoiceWsUrl,
  parseIncomingVoiceFrame,
  sanitizeVoiceGroups,
} from '../src/main/voice/voice-bridge-client';
import {
  buildServersDat,
  ensureServerEntryName,
  parseServersDat,
  readServerEntriesFromBuffer,
  serializeServersDat,
} from '../src/main/sync/servers-dat';
import crypto from 'crypto';
import {
  computeCapeUvRect,
  computeSkinUvMap,
  hasTransparentPixels,
  sampleAverageHex,
  shadeHexColor,
} from '../src/renderer/utils/minecraft-skin-sprites';
import {
  computeCanvasBackingSize,
  computeCoverUvTransform,
  computeCubicBSplineWeights,
  computeRcasParams,
  stepPllDisplayPos,
  type PllClockState,
} from '../src/renderer/utils/hero-video-upscaler';
import { AdminSecretsStore } from '../src/main/admin/admin-secrets';
import {
  AdminBridgeClient,
  decryptAdminEnvelope,
  deriveAdminSessionKeys,
  deriveAdminWsUrl,
  encryptAdminEnvelope,
  verifyAdminBridgeChallengeSignature,
} from '../src/main/admin/admin-bridge-client';
import { AdminGitHubPublisher, classifyServerMods } from '../src/main/admin/admin-github-publisher';
import { PterodactylClient } from '../src/main/admin/pterodactyl-client';
import { applyModSyncSelections } from '../src/shared/admin-mod-plan';

const createdTempDirs: string[] = [];
function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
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

// Minimal valid 1x1 PNG (>64 bytes padded with comment chunk for PNG magic test)
const VALID_PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex'),
  Buffer.alloc(64, 0x41),
]);

describe('Crypto & Redaction', () => {
  it('signs and verifies canonical JSON with Ed25519 and rejects tampering', () => {
    const keys = generateEd25519KeyPair();
    const objA = { b: 2, a: [1, { d: 4, c: 3, undefField: undefined }], extraUndef: undefined };
    const objB = JSON.parse(JSON.stringify({ a: [1, { c: 3, d: 4 }], b: 2 }));
    expect(canonicalJson(objA)).toBe(canonicalJson(objB));

    const sig = signEd25519(canonicalJson(objA), keys.privateKeyPem);
    expect(verifyEd25519(canonicalJson(objB), sig, keys.publicKeyPem)).toBe(true);
    expect(verifyEd25519(canonicalJson({ ...objB, b: 999 }), sig, keys.publicKeyPem)).toBe(false);
  });

  it('redacts tokens, passwords, and bearer headers from logs', () => {
    const raw =
      'java --accessToken super_secret_tok_123 {"password":"myPass","totpToken":"654321"} Authorization: Bearer abc.def';
    const clean = redactSecrets(raw);
    expect(clean).not.toContain('super_secret_tok_123');
    expect(clean).not.toContain('myPass');
    expect(clean).not.toContain('654321');
    expect(clean).not.toContain('abc.def');
    expect(clean).toContain('[REDACTED]');
  });
});

describe('Manifest Security Validation', () => {
  it('skips stale development builds without overriding the last verified channel', () => {
    const root = mkTempDir('srz-local-');
    const state = path.join(root, 'state');
    const channels = path.join(root, 'dist-pack', 'channels');
    for (const dir of [state, channels, path.join(root, 'pack')]) fs.mkdirSync(dir, { recursive: true });
    const channel = { sequence: 185, schema: 1 };
    const local = path.join(channels, 'stable.json');
    const max = path.join(state, 'max-sequence.json');
    expect(canUseLocalDevPack(root, state)).toBe(false);
    fs.writeFileSync(path.join(root, 'pack', 'sequence.json'), JSON.stringify({ sequence: 184 }));
    fs.writeFileSync(local, JSON.stringify({ sequence: 132 }));
    expect(canUseLocalDevPack(root, state)).toBe(false);
    fs.writeFileSync(local, JSON.stringify(channel));
    expect(canUseLocalDevPack(root, state)).toBe(true);
    fs.writeFileSync(max, JSON.stringify({ sequence: 186 }));
    expect(canUseLocalDevPack(root, state)).toBe(false);
    fs.writeFileSync(max, JSON.stringify({ sequence: 185, channelDigest: sha256Buffer(canonicalJson(channel)) }));
    expect(canUseLocalDevPack(root, state)).toBe(true);
    fs.writeFileSync(local, JSON.stringify({ ...channel, publishedAt: 'different' }));
    expect(canUseLocalDevPack(root, state)).toBe(false);
  });

  const baseManifest: PackManifest = {
    schema: 1,
    packId: 'test-pack',
    profileId: 'main',
    displayName: 'Test',
    instanceId: 'season-1',
    sequence: 1,
    version: '1.0.0',
    minLauncher: '1.0.0',
    minecraft: '1.21.1',
    loader: { type: 'neoforge', version: '21.1.268' },
    javaMajor: 21,
    recommendedRamMb: 4096,
    authMode: 'ely-online',
    server: { name: 'Srv', host: '127.0.0.1', port: 25565 },
    engineLockSha256: 'a'.repeat(64),
    engineLockUrls: ['https://example.com/lock.json'],
    userPreserved: ['options.txt', 'config/voicechat/**'],
    files: [
      {
        path: 'mods/test.jar',
        policy: 'managed',
        size: 10,
        sha256: 'b'.repeat(64),
        urls: ['https://cdn.modrinth.com/data/test.jar'],
      },
    ],
  };

  it('compares pack paths independent of list order and includes changed non-mod files', () => {
    const file = baseManifest.files[0];
    const keep = { ...file, path:'config/example.json' };
    const prev = { ...baseManifest, files:[file, keep] };
    expect(computePackDiff(prev, { ...prev, files:[keep, file] },false).available).toBe(false);
    const after = { ...baseManifest, files:[{ ...keep, sha256:'c'.repeat(64) },{ ...file, path:'mods/new.jar' }] };
    const diff = computePackDiff(prev, after, false);
    expect(diff.changes).toEqual([
      { path:keep.path, kind:'updated', size:10 },
      { path:'mods/new.jar', kind:'added', size:10 },
      { path:file.path, kind:'removed' },
    ]);
    expect(diff.addedMods).toEqual(['new.jar']);
    expect(diff.removedMods).toEqual(['test.jar']);
  });

  it('cancels during verification without downloading missing mods or changing the game directory', async () => {
    const root = mkTempDir('srz-cancel-');
    const game = path.join(root, 'game');
    fs.mkdirSync(path.join(game, 'mods'), { recursive: true });
    const jar = path.join(game, 'mods', 'test.jar');
    fs.writeFileSync(jar, '0123456789');
    const logger = new LauncherLogger();
    const net = new MirrorNetworkClient(logger);
    let downloads = 0;
    net.downloadFile = async () => { downloads++; throw new Error('Unexpected download'); };
    const syncer = new PackSyncer(root, net, logger);
    const controller = new AbortController();
    let cancellable = false;
    const pending = syncer.sync(baseManifest, 'test', game, {
      signal: controller.signal, forceVerify: true,
      onProgress: (progress) => { cancellable = Boolean(progress.cancellable); },
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancellable).toBe(true);
    expect(downloads).toBe(0);
    expect(fs.readFileSync(jar, 'utf8')).toBe('0123456789');
    expect(syncer.getInstalledManifest(baseManifest.instanceId)).toBeNull();
  });

  it('counts concurrent downloads once even when a mirror restarts a file', async () => {
    const root = mkTempDir('srz-progress-');
    const logger = new LauncherLogger();
    const net = new MirrorNetworkClient(logger);
    const bytes: number[] = [];
    net.downloadFile = async ({ onProgress, destPath, expectedSha256 }) => {
      onProgress?.(7, 10, 'A');
      await Promise.resolve();
      onProgress?.(2, 10, 'B');
      onProgress?.(10, 10, 'B');
      fs.writeFileSync(destPath, '0123456789');
      return { sourceLabel: 'B', size: 10, sha256: expectedSha256! };
    };
    const files = ['a', 'b'].map((name) => ({
      ...baseManifest.files[0], path: `mods/${name}.jar`, sha256: sha256Buffer(name),
    }));
    await new PackSyncer(root, net, logger).sync({ ...baseManifest, files }, 'test', path.join(root, 'game'), {
      onProgress: (p) => { if (p.bytesDownloaded !== undefined) bytes.push(p.bytesDownloaded); },
    });
    expect(bytes).toEqual([7, 14, 9, 17, 12, 20]);
  });

  it('accepts valid manifest and rejects path traversal, reserved names, duplicates, and userPreserved overwrites', () => {
    expect(() => validatePackManifest(baseManifest, '1.0.0')).not.toThrow();

    const badPaths = [
      '../evil.jar',
      '/etc/passwd',
      'C:/Windows/evil.jar',
      'mods/CON.jar',
      'options.txt',
      'OPTIONS.TXT',
      'config/voicechat/voicechat-client.properties',
      'CONFIG/VOICECHAT/voicechat-client.properties',
      'saves/world/level.dat',
    ];
    for (const p of badPaths) {
      expect(() =>
        validatePackManifest(
          { ...baseManifest, files: [{ ...baseManifest.files[0], path: p }] },
          '1.0.0',
        ),
      ).toThrow();
    }

    // Case-insensitive duplicate path
    expect(() =>
      validatePackManifest(
        {
          ...baseManifest,
          files: [
            baseManifest.files[0],
            { ...baseManifest.files[0], path: 'mods/TEST.JAR' },
          ],
        },
        '1.0.0',
      ),
    ).toThrow();

    // minLauncher SemVer enforcement
    expect(() => validatePackManifest({ ...baseManifest, minLauncher: '2.0.0' }, '1.0.0')).toThrow();
  });
});

describe('Mirror Failover, Signed Channel Anti-Rollback, Transactional Pack Syncer & Updater', () => {
  let server: http.Server;
  let baseUrl = '';
  const routes = new Map<string, (req: http.IncomingMessage, res: http.ServerResponse) => void>();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const handler = routes.get(urlPath);
      if (handler) {
        handler(req, res);
      } else {
        res.writeHead(404);
        res.end('not found');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as net.AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(() => {
    routes.clear();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects 200 OK HTML captive portal and fails over to healthy mirror with SHA-256 verification', async () => {
    const tmp = mkTempDir('srz-net-');
    const payload = Buffer.from('REAL_MOD_JAR_BYTES_12345');
    const digest = sha256Buffer(payload);

    routes.set('/captive.jar', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!DOCTYPE html><html><body>ISP Blocked</body></html>');
    });
    routes.set('/good.jar', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(payload);
    });

    const netClient = new MirrorNetworkClient(new LauncherLogger(), 'auto');
    const dest = path.join(tmp, 'mod.jar');
    const res = await netClient.downloadFile({
      urls: [`${baseUrl}/captive.jar`, `${baseUrl}/good.jar`],
      destPath: dest,
      expectedSize: payload.length,
      expectedSha256: digest,
    });
    expect(res.sha256).toBe(digest);
    expect(fs.readFileSync(dest)).toEqual(payload);
    expect(fs.existsSync(`${dest}.part`)).toBe(false);

    // Mirror ordering prioritizes BMCLAPI in china mode while keeping official fallback
    const ordered = orderUrlsForMode(
      ['https://libraries.minecraft.net/a.jar', 'https://bmclapi2.bangbang93.com/maven/a.jar'],
      'china',
      new Map(),
    );
    expect(ordered[0]).toContain('bmclapi2');
    expect(ordered).toHaveLength(2);
  });

  it('enforces Ed25519 signature, anti-rollback sequence, transactional sync, journal recovery, seed-once, and mods-disabled quarantine', async () => {
    const tmp = mkTempDir('srz-sync-');
    const keys = generateEd25519KeyPair();
    const logger = new LauncherLogger(path.join(tmp, 'logs'));
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const manifestSvc = new ManifestService(
      path.join(tmp, 'state'),
      netClient,
      logger,
      keys.publicKeyPem,
      '1.0.0',
    );
    const syncer = new PackSyncer(tmp, netClient, logger);

    const modA = Buffer.from('MOD_A_V1');
    const modB = Buffer.from('MOD_B_V1');
    const modA2 = Buffer.from('MOD_A_V2_UPDATED');
    const modC = Buffer.from('MOD_C_NEW');
    const serversDat = Buffer.from('SERVERS_DAT_SEED');

    const serveBytes = (routePath: string, buf: Buffer) => {
      routes.set(routePath, (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(buf);
      });
    };
    serveBytes('/files/modA1.jar', modA);
    serveBytes('/files/modB1.jar', modB);
    serveBytes('/files/modA2.jar', modA2);
    serveBytes('/files/modC.jar', modC);
    serveBytes('/files/servers.dat', serversDat);

    const engineLock: EngineLock = {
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
        urls: [`${baseUrl}/files/modA1.jar`],
      },
    };
    const lockJson = JSON.stringify(engineLock);
    const lockSha = sha256Buffer(lockJson);
    routes.set(`/locks/${lockSha}.json`, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(lockJson);
    });

    const publishRelease = (seq: number, version: string, files: PackManifest['files']) => {
      const m: PackManifest = {
        schema: 1,
        packId: 'srz',
        profileId: 'main',
        displayName: 'СРЕДИЗЕМЬЕ',
        instanceId: 's1',
        sequence: seq,
        version,
        minLauncher: '1.0.0',
        minecraft: '1.21.1',
        loader: { type: 'neoforge', version: '21.1.268' },
        javaMajor: 21,
        recommendedRamMb: 4096,
        authMode: 'ely-online',
        server: { name: 'Srz', host: '127.0.0.1', port: 27100 },
        engineLockSha256: lockSha,
        engineLockUrls: [`${baseUrl}/locks/${lockSha}.json`],
        userPreserved: ['options.txt', 'config/voicechat/**'],
        files,
      };
      const mJson = JSON.stringify(m);
      const mSha = sha256Buffer(mJson);
      routes.set(`/manifests/${mSha}.json`, (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(mJson);
      });

      const ch: ChannelPointer = {
        schema: 1,
        channel: 'stable',
        sequence: seq,
        publishedAt: new Date().toISOString(),
        minLauncher: '1.0.0',
        activeProfileId: 'main',
        profiles: [
          {
            profileId: 'main',
            displayName: 'СРЕДИЗЕМЬЕ',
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
      const sig = signEd25519(canonicalJson(ch), keys.privateKeyPem);
      routes.set('/channels/stable.json', (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(chJson);
      });
      routes.set('/channels/stable.json.sig', (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(sig);
      });
      return { ch, chJson, sig, m, mSha };
    };

    // Release #1
    const r1 = publishRelease(1, '1.0.0', [
      { path: 'mods/modA.jar', policy: 'managed', size: modA.length, sha256: sha256Buffer(modA), urls: [`${baseUrl}/files/modA1.jar`] },
      { path: 'mods/modB.jar', policy: 'managed', size: modB.length, sha256: sha256Buffer(modB), urls: [`${baseUrl}/files/modB1.jar`] },
      { path: 'servers.dat', policy: 'seed-once', size: serversDat.length, sha256: sha256Buffer(serversDat), urls: [`${baseUrl}/files/servers.dat`] },
    ]);

    const bundle1 = await manifestSvc.fetchPackBundle([baseUrl], 'main');
    expect(bundle1.fromCache).toBe(false);
    expect(bundle1.manifest.sequence).toBe(1);

    const gameDir = path.join(tmp, 'instances', 's1');
    const sync1 = await syncer.sync(bundle1.manifest, bundle1.profileRef.manifestSha256, gameDir);
    expect(sync1.downloadedFiles).toBe(3);
    expect(fs.readFileSync(path.join(gameDir, 'mods', 'modA.jar'))).toEqual(modA);
    expect(fs.readFileSync(path.join(gameDir, 'servers.dat'))).toEqual(serversDat);

    // Player customizes options.txt, voicechat config, edits servers.dat, and adds unauthorized jar
    fs.writeFileSync(path.join(gameDir, 'options.txt'), 'fov:90\n');
    fs.mkdirSync(path.join(gameDir, 'config', 'voicechat'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'config', 'voicechat', 'voicechat-client.properties'), 'mic=MacMic\n');
    fs.writeFileSync(path.join(gameDir, 'servers.dat'), 'PLAYER_CUSTOM_SERVERS');
    fs.writeFileSync(path.join(gameDir, 'mods', 'rogue-xray.jar'), 'ROGUE');

    // Release #2: updates modA, removes modB, adds modC
    publishRelease(2, '1.1.0', [
      { path: 'mods/modA.jar', policy: 'managed', size: modA2.length, sha256: sha256Buffer(modA2), urls: [`${baseUrl}/files/modA2.jar`] },
      { path: 'mods/modC.jar', policy: 'managed', size: modC.length, sha256: sha256Buffer(modC), urls: [`${baseUrl}/files/modC.jar`] },
      { path: 'servers.dat', policy: 'seed-once', size: serversDat.length, sha256: sha256Buffer(serversDat), urls: [`${baseUrl}/files/servers.dat`] },
    ]);

    const bundle2 = await manifestSvc.fetchPackBundle([baseUrl], 'main');
    const diff = computePackDiff(syncer.getInstalledManifest('s1'), bundle2.manifest, false);
    expect(diff.available).toBe(true);
    expect(diff.addedMods).toEqual(['modC.jar']);
    expect(diff.removedMods).toEqual(['modB.jar']);
    expect(diff.updatedMods).toEqual(['modA.jar']);

    const sync2 = await syncer.sync(bundle2.manifest, bundle2.profileRef.manifestSha256, gameDir);
    expect(sync2.removedFiles).toBe(1);
    expect(sync2.displacedMods).toEqual(['rogue-xray.jar']);

    // Verify exact final filesystem state
    expect(fs.readFileSync(path.join(gameDir, 'mods', 'modA.jar'))).toEqual(modA2);
    expect(fs.existsSync(path.join(gameDir, 'mods', 'modB.jar'))).toBe(false);
    expect(fs.readFileSync(path.join(gameDir, 'mods', 'modC.jar'))).toEqual(modC);
    expect(fs.existsSync(path.join(gameDir, 'mods-disabled', 'rogue-xray.jar'))).toBe(true);
    // Player settings & seed-once preserved!
    expect(fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8')).toBe('fov:90\n');
    expect(fs.readFileSync(path.join(gameDir, 'config', 'voicechat', 'voicechat-client.properties'), 'utf8')).toBe('mic=MacMic\n');
    expect(fs.readFileSync(path.join(gameDir, 'servers.dat'), 'utf8')).toBe('PLAYER_CUSTOM_SERVERS');

    // Simulate rollback attack: re-serve validly signed Release #1 -> MUST BE REJECTED!
    routes.set('/channels/stable.json', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(r1.chJson);
    });
    routes.set('/channels/stable.json.sig', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(r1.sig);
    });
    await expect(manifestSvc.fetchPackBundle([baseUrl], 'main')).rejects.toThrow(/Откат канала/);

    // Simulate tampered signature -> MUST BE REJECTED!
    routes.set('/channels/stable.json.sig', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(Buffer.alloc(64, 0x01).toString('base64'));
    });
    await expect(manifestSvc.fetchPackBundle([baseUrl], 'main')).rejects.toThrow(/Ed25519/);

    // Offline fallback when feed returns 503 -> MUST succeed from cache!
    routes.set('/channels/stable.json', (_req, res) => {
      res.writeHead(503);
      res.end('down');
    });
    const cachedBundle = await manifestSvc.fetchPackBundle([baseUrl], 'main');
    expect(cachedBundle.fromCache).toBe(true);
    expect(cachedBundle.manifest.sequence).toBe(2);

    // A slow poll starts before Play, then finishes after Play has accepted a newer channel.
    const racingSvc = new ManifestService(mkTempDir('srz-race-'), netClient, logger, keys.publicKeyPem, '1.0.0');
    const slow = publishRelease(3, '1.2.0', r1.m.files);
    let resume!: () => void;
    const delayed = new Promise<void>((resolve) => {
      routes.set(`/manifests/${slow.mSha}.json`, (_req, res) => {
        resume = () => res.end(JSON.stringify(slow.m));
        resolve();
      });
    });
    const poll = racingSvc.fetchPackBundle([baseUrl], 'main');
    await delayed;
    publishRelease(4, '1.3.0', r1.m.files);
    try {
      expect((await racingSvc.fetchPackBundle([baseUrl], 'main')).channel.sequence).toBe(4);
    } finally {
      resume();
    }
    await expect(poll).rejects.toThrow(/Откат канала/);
    expect(racingSvc.getCachedChannel()?.sequence).toBe(4);

    // Season migration test (copyUserPrefsFrom)
    const season2Dir = path.join(tmp, 'instances', 's2');
    fs.mkdirSync(season2Dir, { recursive: true });
    syncer.migrateUserPrefsIfNewInstance(gameDir, season2Dir);
    expect(fs.readFileSync(path.join(season2Dir, 'options.txt'), 'utf8')).toBe('fov:90\n');
    expect(fs.readFileSync(path.join(season2Dir, 'config', 'voicechat', 'voicechat-client.properties'), 'utf8')).toBe('mic=MacMic\n');

    // Simulated interrupted journal rollback (must restore BOTH files AND installed metadata!)
    const backupDir = path.join(gameDir, '.srz-txn-backup');
    fs.mkdirSync(path.join(backupDir, 'files', 'mods'), { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'files', 'mods', 'modA.jar'), modA); // old backup
    fs.writeFileSync(path.join(backupDir, 'meta-installed.json'), JSON.stringify(r1.m));
    fs.writeFileSync(path.join(gameDir, 'mods', 'modA.jar'), 'CORRUPT_HALF_WRITE');
    fs.writeFileSync(path.join(gameDir, 'mods', 'half-created.jar'), 'PARTIAL');
    fs.writeFileSync(
      path.join(tmp, 'state', 'journal-s1.json'),
      JSON.stringify({
        instanceId: 's1',
        startedAt: new Date().toISOString(),
        toManifestSha: 'x',
        phase: 'applying',
        replacedPaths: ['mods/modA.jar'],
        createdPaths: ['mods/half-created.jar'],
        deletedPaths: [],
        hadInstalledMeta: true,
        hadSeededMeta: false,
      }),
    );
    expect(syncer.recoverJournalIfNeeded('s1', gameDir)).toBe(true);
    expect(fs.readFileSync(path.join(gameDir, 'mods', 'modA.jar'))).toEqual(modA);
    expect(fs.existsSync(path.join(gameDir, 'mods', 'half-created.jar'))).toBe(false);
    expect(syncer.getInstalledManifest('s1')?.sequence).toBe(1);

    // Equal-sequence equivocation attack: different signed channel reusing sequence 2 MUST fail!
    publishRelease(2, '1.1.0-equivocated', [
      { path: 'mods/modC.jar', policy: 'managed', size: modC.length, sha256: sha256Buffer(modC), urls: [`${baseUrl}/files/modC.jar`] },
    ]);
    await expect(manifestSvc.fetchPackBundle([baseUrl], 'main')).rejects.toThrow(/Подмена канала/);

    // Fail-closed test: ManifestService with requireSignature=true & null key MUST reject!
    const failClosedManifest = new ManifestService(
      mkTempDir('srz-fc-'),
      netClient,
      logger,
      null,
      '1.0.0',
      true,
    );
    await expect(failClosedManifest.fetchPackBundle([baseUrl], 'main')).rejects.toThrow(/fail-closed/);

    // Negative size (-1, Fabric Maven entries) & streaming byte-limit enforcement
    const fabricDest = path.join(tmp, 'fabric-lib.jar');
    const fabricRes = await netClient.downloadFile({
      urls: [`${baseUrl}/files/modC.jar`],
      destPath: fabricDest,
      expectedSize: -1,
    });
    expect(fabricRes.size).toBe(modC.length);

    await expect(
      netClient.downloadFile({
        urls: [`${baseUrl}/files/modA2.jar`],
        destPath: path.join(tmp, 'too-big.jar'),
        expectedSize: 4, // strictly smaller than modA2 -> aborted during stream
      }),
    ).rejects.toThrow();

    // Symlink ancestor escape protection
    const symlinkTarget = mkTempDir('srz-outside-');
    const evilDir = path.join(gameDir, 'config');
    fs.rmSync(evilDir, { recursive: true, force: true });
    fs.symlinkSync(symlinkTarget, evilDir);
    const evilManifest: PackManifest = {
      ...bundle2.manifest,
      files: [
        {
          path: 'config/evil.toml',
          policy: 'managed',
          size: modC.length,
          sha256: sha256Buffer(modC),
          urls: [`${baseUrl}/files/modC.jar`],
        },
      ],
    };
    await expect(syncer.sync(evilManifest, 'evilsha', gameDir)).rejects.toThrow(/символическая ссылка/);
  });

  it('verifies Ed25519 launcher updater manifest and rejects tampered signature', async () => {
    const keys = generateEd25519KeyPair();
    const logger = new LauncherLogger();
    const netClient = new MirrorNetworkClient(logger, 'auto');
    const updater = new Ed25519LauncherUpdater('1.0.0', keys.publicKeyPem, netClient, logger);

    const rel: LauncherReleaseManifest = {
      schema: 1,
      version: '1.1.0',
      publishedAt: new Date().toISOString(),
      notes: 'Bugfixes',
      platforms: {
        [currentPlatformKey()]: {
          url: `${baseUrl}/installer.bin`,
          size: 100,
          sha256: 'd'.repeat(64),
          installerType: process.platform === 'win32' ? 'nsis' : 'dmg',
        },
      },
    };
    const relJson = JSON.stringify(rel);
    const sig = signEd25519(canonicalJson(rel), keys.privateKeyPem);

    routes.set('/launcher/latest.json', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(relJson);
    });
    routes.set('/launcher/latest.json.sig', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(sig);
    });

    const okInfo = await updater.checkForUpdate([baseUrl]);
    expect(okInfo.available).toBe(true);
    expect(okInfo.latestVersion).toBe('1.1.0');

    // Tampered signature must NOT report available
    routes.set('/launcher/latest.json.sig', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(Buffer.alloc(64, 0x05).toString('base64'));
    });
    const badInfo = await updater.checkForUpdate([baseUrl]);
    expect(badInfo.available).toBe(false);
    expect(badInfo.error).toContain('Ed25519');
  });

  it('handles Ely.by Yggdrasil login, 2FA challenge, refresh, skin caching, and offline fallback', async () => {
    const tmp = mkTempDir('srz-ely-');
    const logger = new LauncherLogger();
    const store = new TokenStore(path.join(tmp, 'state'), mockCipher);
    const auth = new ElyAuthService(store, path.join(tmp, 'skins'), path.join(tmp, 'state'), logger, {
      authBase: baseUrl,
      skinsBase: baseUrl,
      authlibMetaUrl: `${baseUrl}/api/authlib-injector`,
    });

    let currentToken = 'tok_initial_1';

    routes.set('/auth/authenticate', (req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { username: string; password: string; clientToken: string };
        if (parsed.password === 'secret') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'ForbiddenOperationException', errorMessage: 'Account protected with two factor auth.' }));
          return;
        }
        if (parsed.password === 'secret:123456') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              accessToken: currentToken,
              clientToken: parsed.clientToken,
              selectedProfile: { id: '0123456789abcdef0123456789abcdef', name: 'Aragorn' },
            }),
          );
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errorMessage: 'Invalid credentials' }));
      });
    });

    routes.set('/auth/validate', (_req, res) => {
      res.writeHead(401);
      res.end();
    });
    routes.set('/auth/refresh', (req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { clientToken: string };
        currentToken = 'tok_rotated_2';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accessToken: currentToken,
            clientToken: parsed.clientToken,
            selectedProfile: { id: '0123456789abcdef0123456789abcdef', name: 'Aragorn' },
          }),
        );
      });
    });
    routes.set('/textures/Aragorn', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ SKIN: { url: `${baseUrl}/skin.png`, metadata: { model: 'slim' } } }));
    });
    routes.set('/skin.png', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(VALID_PNG);
    });
    routes.set('/api/authlib-injector', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ meta: { serverName: 'Ely.by' } }));
    });

    // Step 1: 2FA challenge
    const r1 = await auth.loginEly({ username: 'Aragorn', password: 'secret' });
    expect(r1.ok).toBe(false);
    expect(r1.requires2FA).toBe(true);

    // Step 2: Login with TOTP succeeds + slim skin cached
    const r2 = await auth.loginEly({ username: 'Aragorn', password: 'secret', totpToken: '123456' });
    expect(r2.ok).toBe(true);
    expect(r2.account?.username).toBe('Aragorn');
    expect(r2.account?.uuid).toBe('01234567-89ab-cdef-0123-456789abcdef');
    expect(r2.account?.skinModel).toBe('slim');
    expect(r2.account?.skinDataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    // Step 3: Validate returns 401 -> auto-refreshes token seamlessly
    const check = await auth.ensureSessionForLaunch();
    expect(check.status).toBe('valid');
    if (check.status === 'valid') {
      expect(check.accessToken).toBe('tok_rotated_2');
    }

    // Step 4: Network 500 -> graceful offline-cached fallback
    routes.set('/auth/validate', (_req, res) => {
      res.writeHead(502);
      res.end();
    });
    const offlineCheck = await auth.ensureSessionForLaunch();
    expect(offlineCheck.status).toBe('offline-cached');

    // Step 5: Switching accounts when Keychain write fails MUST purge old ciphertext (never cross-pair!)
    const failingCipher: SecretCipher = {
      isAvailable: () => true,
      encrypt: () => {
        throw new Error('Keychain denied');
      },
      decrypt: mockCipher.decrypt,
    };
    const store2 = new TokenStore(path.join(tmp, 'state'), failingCipher);
    store2.saveNewAccount(
      { uuid: 'ffffffff-ffff-ffff-ffff-ffffffffffff', username: 'Legolas', type: 'ely', skinModel: 'classic' },
      'ram_only_token',
    );
    // Restarting store without RAM cache must NOT read Aragorn's old encrypted token!
    const storeAfterRestart = new TokenStore(path.join(tmp, 'state'), mockCipher);
    expect(storeAfterRestart.getAccessToken()).toBeNull();
  });

  it('pings a Minecraft Server List Ping TCP server cleanly', async () => {
    const responseJson = JSON.stringify({
      version: { name: '1.21.1', protocol: 767 },
      players: {
        max: 25,
        online: 3,
        sample: [
          { name: 'winxcy', id: 'd4a19199-4bd1-3ff9-a40f-c50add86da08' },
          { name: 't0nuki', id: 'd8cbe6e7-6440-365c-a833-a4fd02409919' },
        ],
      },
      description: { text: '§2СРЕДИЗЕМЬЕ' },
    });
    const jsonBuf = Buffer.from(responseJson, 'utf8');
    const encodeVI = (v: number) => {
      const out: number[] = [];
      do {
        let t = v & 0x7f;
        v >>>= 7;
        if (v) t |= 0x80;
        out.push(t);
      } while (v);
      return Buffer.from(out);
    };
    const body = Buffer.concat([encodeVI(0x00), encodeVI(jsonBuf.length), jsonBuf]);
    const packet = Buffer.concat([encodeVI(body.length), body]);

    const tcp = net.createServer((sock) => {
      // A status-only server can close before a Ping/Pong exchange.
      sock.once('data', () => sock.end(packet));
    });
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    const port = (tcp.address() as net.AddressInfo).port;

    const ping = await pingMinecraftServer('127.0.0.1', port, 3000);
    await new Promise<void>((resolve) => tcp.close(() => resolve()));

    expect(ping.online).toBe(true);
    expect(ping.playersOnline).toBe(3);
    expect(ping.playersMax).toBe(25);
    expect(ping.latencyMs).toBeUndefined();
    expect(ping.sampleIds).toEqual(['d4a191994bd13ff9a40fc50add86da08', 'd8cbe6e76440365ca833a4fd02409919']);
    expect(JSON.stringify(ping)).not.toMatch(/motd|СРЕДИЗЕМЬЕ|winxcy|t0nuki/);

    // Closed port must map to friendly Russian error, never raw ECONNREFUSED
    const refused = await pingMinecraftServer('127.0.0.1', port, 1000);
    expect(refused.online).toBe(false);
    expect(refused.error).toBe('Сервер выключен или перезагружается');
  });

  it('diagnoses common Minecraft crash causes in Russian', () => {
    const oom = diagnoseMinecraftCrash(1, 'java.lang.OutOfMemoryError: Java heap space');
    expect(oom.probableCause).toMatch(/оперативной памяти/i);

    const gl = diagnoseMinecraftCrash(-1073740791, 'GLFW error 65542: WGL: The driver does not appear to support OpenGL');
    expect(gl.probableCause).toMatch(/графического драйвера/i);

    const mod = diagnoseMinecraftCrash(1, 'net.neoforged.fml.ModLoadingException: Failed to load mod');
    expect(mod.probableCause).toMatch(/мод/i);
  });

  it('classifies Minecraft ERROR/WARN/stderr lines while keeping minecraft source', () => {
    const logger = new LauncherLogger();
    logger.game('[Render thread/INFO]: Sound engine started');
    logger.game('[Worker-Main-1/WARN]: Missing texture fallback');
    logger.game('[main/ERROR]: Failed to load datapack');
    logger.game('[STDERR] java.lang.RuntimeException: boom', true);

    const logs = logger.getRecent();
    expect(logs.map((l) => [l.source, l.level])).toEqual([
      ['minecraft', 'game'],
      ['minecraft', 'warn'],
      ['minecraft', 'error'],
      ['minecraft', 'error'],
    ]);
  });

  it('passes resolved Ely.by authlib-injector API root alongside prefetched metadata', () => {
    const args = buildAuthlibJvmArgs('/opt/authlib-injector-1.2.8.jar', 'e30=');
    expect(args).toEqual([
      `-javaagent:/opt/authlib-injector-1.2.8.jar=${ELY_BY.authlibMetaUrl}`,
      '-Dauthlibinjector.yggdrasil.prefetched=e30=',
    ]);
    // Regression guard: bare `=ely.by` breaks sessionserver calls when `prefetched` skips ALI discovery
    expect(args[0]).not.toMatch(/=ely\.by$/i);
    expect(args[0]).toContain('https://account.ely.by/api/authlib-injector');

    const withoutPrefetch = buildAuthlibJvmArgs('/opt/authlib-injector-1.2.8.jar', null);
    expect(withoutPrefetch).toEqual([
      `-javaagent:/opt/authlib-injector-1.2.8.jar=${ELY_BY.authlibMetaUrl}`,
    ]);
  });

  it('renames legacy servers.dat entries non-destructively, preserves Java Modified UTF-8, and rejects corrupt TAG_End lists', () => {
    const tmp = mkTempDir('srz-servers-dat-');
    const datPath = path.join(tmp, 'servers.dat');

    // Java Modified UTF-8 surrogate bytes for U+1F680 (🚀 = D83D DE80 -> ED A0 BD ED BA 80)
    const modUtf8Rocket = Buffer.from([0x53, 0x72, 0x76, 0x20, 0xed, 0xa0, 0xbd, 0xed, 0xba, 0x80]);

    // Build synthetic NBT with extra fields (acceptTextures, icon) and a second custom server using Java Modified UTF-8
    const synthetic = serializeServersDat({ text: '' }, [
      {
        name: { text: 'servers' },
        tag: {
          type: 9,
          value: {
            elemType: 10,
            items: [
              [
                { name: { text: 'acceptTextures' }, tag: { type: 1, value: Buffer.from([1]) } },
                { name: { text: 'icon' }, tag: { type: 8, value: { text: 'data:image/png;base64,AAA' } } },
                { name: { text: 'ip' }, tag: { type: 8, value: { text: '89.248.236.145:27100' } } },
                { name: { text: 'name' }, tag: { type: 8, value: { text: 'Create Aeronautics' } } },
              ],
              [
                { name: { text: 'ip' }, tag: { type: 8, value: { text: 'play.example.com' } } },
                {
                  name: { text: 'name' },
                  tag: { type: 8, value: { text: 'Srv 🚀', rawBytes: modUtf8Rocket } },
                },
              ],
            ],
          },
        },
      },
    ]);
    fs.writeFileSync(datPath, synthetic);

    const changed = ensureServerEntryName(datPath, '89.248.236.145:27100', 'Средиземье');
    expect(changed).toBe(true);

    const updatedBuf = fs.readFileSync(datPath);
    expect(readServerEntriesFromBuffer(updatedBuf)).toEqual([
      { ip: '89.248.236.145:27100', name: 'Средиземье' },
      { ip: 'play.example.com', name: 'Srv 🚀' },
    ]);

    // Extra NBT fields and raw Modified UTF-8 bytes on untouched entries must remain byte-identical
    const parsed = parseServersDat(updatedBuf);
    const list = parsed.entries[0].tag.value as {
      items: Array<Array<{ name: { text: string }; tag: { value: { text?: string; rawBytes?: Buffer } | Buffer } }>>;
    };
    expect((list.items[0].find((e) => e.name.text === 'icon')?.tag.value as { text: string }).text).toBe(
      'data:image/png;base64,AAA',
    );
    expect((list.items[0].find((e) => e.name.text === 'acceptTextures')?.tag.value as Buffer)[0]).toBe(1);
    expect(
      (list.items[1].find((e) => e.name.text === 'name')?.tag.value as { rawBytes: Buffer }).rawBytes.equals(
        modUtf8Rocket,
      ),
    ).toBe(true);

    // Idempotent on second call
    expect(ensureServerEntryName(datPath, '89.248.236.145:27100', 'Средиземье')).toBe(false);

    // Reject corrupt non-empty TAG_End list before allocating
    const corrupt = Buffer.from([
      10, 0, 0, // root compound ""
      9, 0, 1, 0x61, // TAG_List "a"
      0, 0x7f, 0xff, 0xff, 0xff, // elemType=TAG_End (0), length=2147483647
      0,
    ]);
    expect(() => parseServersDat(corrupt)).toThrow(/TAG_End|Invalid NBT list/i);

    // Committed pack/seed-once/servers.dat must have unified "Средиземье" name
    const seedDat = fs.readFileSync(path.resolve(__dirname, '../pack/seed-once/servers.dat'));
    expect(readServerEntriesFromBuffer(seedDat)).toEqual([
      { ip: '89.248.236.145:27100', name: 'Средиземье' },
    ]);

    // buildServersDat round-trips cleanly
    const built = buildServersDat([{ ip: '127.0.0.1:25565', name: 'Средиземье' }]);
    expect(readServerEntriesFromBuffer(built)).toEqual([{ ip: '127.0.0.1:25565', name: 'Средиземье' }]);
  });

  it('enforces winxcy-only voice bridge allowlist and encodes/decodes binary voice frames', () => {
    expect(isVoiceBridgeAllowedAccount(null)).toBe(false);
    expect(
      isVoiceBridgeAllowedAccount({ type: 'offline', uuid: 'd859c12d-e361-4242-92c8-c870c010eb02' }),
    ).toBe(false);
    expect(
      isVoiceBridgeAllowedAccount({ type: 'ely', uuid: '24a4faf3-41b2-47b8-9aed-f61e7d12ee79' }),
    ).toBe(false);
    expect(
      isVoiceBridgeAllowedAccount({ type: 'ely', uuid: 'd859c12d-e361-4242-92c8-c870c010eb02' }),
    ).toBe(true);
    expect(
      isVoiceBridgeAllowedAccount({ type: 'ely', uuid: 'D859C12DE361424292C8C870C010EB02' }),
    ).toBe(true);

    expect(deriveVoiceWsUrl('http://89.248.236.145:27179/')).toBe('ws://89.248.236.145:27179/_voice');
    expect(deriveVoiceWsUrl('https://map.example.com/sub/')).toBe('wss://map.example.com/sub/_voice');

    // Server -> Client frame: [0x01][16-byte UUID][PCM16]
    const uuidHex = '24a4faf341b247b89aedf61e7d12ee79';
    const uuidBytes = Buffer.from(uuidHex, 'hex');
    const pcmPayload = Uint8Array.from([0x10, 0x00, 0xf0, 0xff]);
    const incoming = new Uint8Array(1 + 16 + pcmPayload.length);
    incoming[0] = 0x01;
    incoming.set(uuidBytes, 1);
    incoming.set(pcmPayload, 17);

    const parsed = parseIncomingVoiceFrame(incoming);
    expect(parsed?.senderUuid).toBe('24a4faf3-41b2-47b8-9aed-f61e7d12ee79');
    expect(Array.from(parsed!.pcm)).toEqual([0x10, 0x00, 0xf0, 0xff]);
    expect(parseIncomingVoiceFrame(new Uint8Array([0x02, 0x00]))).toBeNull();

    const outAudio = buildOutboundVoiceFrame(pcmPayload);
    expect(Array.from(outAudio)).toEqual([0x01, 0x10, 0x00, 0xf0, 0xff]);
    expect(Array.from(buildOutboundFlushFrame())).toEqual([0x02]);

    const sanitized = sanitizeVoiceGroups([
      { id: 'g1', name: 'Дирижабли', groupType: 'OPEN', hasPassword: false }, // missing members -> defaults to []
      { id: 123, name: 'bad' }, // invalid id -> skipped
      {
        id: 'g2',
        name: 'Сквад',
        groupType: 'INVALID',
        hasPassword: true,
        members: [{ uuid: 'u1', name: 't0nuki' }, { uuid: 99 }],
      },
    ]);
    expect(sanitized).toEqual([
      { id: 'g1', name: 'Дирижабли', groupType: 'OPEN', hasPassword: false, members: [] },
      {
        id: 'g2',
        name: 'Сквад',
        groupType: 'NORMAL',
        hasPassword: true,
        members: [{ uuid: 'u1', name: 't0nuki' }],
      },
    ]);
  });

  it('locks admin folder check and manages iris.properties & options.txt safely', () => {
    expect(isAdminAccount(null)).toBe(false);
    expect(isAdminAccount({ type: 'ely', uuid: '24a4faf3-41b2-47b8-9aed-f61e7d12ee79' })).toBe(false);
    expect(isAdminAccount({ type: 'ely', uuid: 'd859c12d-e361-4242-92c8-c870c010eb02' })).toBe(true);

    expect(sanitizeZipFilename('ComplementaryReimagined_r5.10.1.zip')).toBe(
      'ComplementaryReimagined_r5.10.1.zip',
    );
    expect(() => sanitizeZipFilename(' leading-space.zip')).toThrow();
    expect(sanitizeExistingContentEntry(' Pack.zip')).toBe(' Pack.zip');
    expect(() => sanitizeZipFilename('evil-mod.jar')).toThrow(/\.zip/);
    expect(() => sanitizeZipFilename('../escape.zip')).toThrow();
    expect(() => sanitizeZipFilename('sub/dir.zip')).toThrow();
    expect(() => sanitizeZipFilename('CON.zip')).toThrow();

    expect(() =>
      validateModrinthDownloadUrl('https://cdn.modrinth.com/data/abc/versions/1/pack.zip'),
    ).not.toThrow();
    expect(() =>
      validateModrinthDownloadUrl('https://evil.example.com/pack.zip'),
    ).toThrow(/Недоверенный источник/);
    expect(() =>
      validateModrinthDownloadUrl('http://cdn.modrinth.com/pack.zip'),
    ).toThrow(/Недоверенный источник/);

    const gameDir = mkTempDir('srz-content-cfg-');
    expect(readActiveShader(gameDir)).toBeNull();

    // Preserves existing keys in config/iris.properties
    fs.mkdirSync(path.join(gameDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(gameDir, 'config', 'iris.properties'),
      '# Header\nmaxShadowRenderDistance=16\nenableShaders=false\nshaderPack=\n',
      'utf8',
    );
    setActiveShader(gameDir, 'BSL_v10.1.8.zip');
    expect(readActiveShader(gameDir)).toBe('BSL_v10.1.8.zip');
    const irisRaw = fs.readFileSync(path.join(gameDir, 'config', 'iris.properties'), 'utf8');
    expect(irisRaw).toContain('maxShadowRenderDistance=16');
    expect(irisRaw).toContain('enableShaders=true');

    // Preserves leading space and escapes non-ASCII (Cyrillic) shader names for Java Properties
    setActiveShader(gameDir, ' Шейдер_Тест.zip');
    expect(readActiveShader(gameDir)).toBe(' Шейдер_Тест.zip');
    expect(fs.readFileSync(path.join(gameDir, 'config', 'iris.properties'), 'utf8')).toContain(
      'shaderPack=\\ \\u0428\\u0435\\u0439\\u0434\\u0435\\u0440_\\u0422\\u0435\\u0441\\u0442.zip',
    );

    setActiveShader(gameDir, null);
    expect(readActiveShader(gameDir)).toBeNull();

    // Preserves existing keys in options.txt and toggles resourcePacks cleanly
    fs.writeFileSync(
      path.join(gameDir, 'options.txt'),
      'fov:0.5\nresourcePacks:["vanilla","mod_resources"]\nguiScale:2\n',
      'utf8',
    );
    setResourcePackEnabled(gameDir, 'FreshAnimations_v1.11.2.zip', true);
    expect(readActiveResourcePacks(gameDir)).toEqual(['FreshAnimations_v1.11.2.zip']);
    setResourcePackEnabled(gameDir, 'FreshAnimations_v1.11.2.zip', true); // idempotent dedup
    expect(readActiveResourcePacks(gameDir)).toEqual(['FreshAnimations_v1.11.2.zip']);

    setResourcePackEnabled(gameDir, 'FreshAnimations_v1.11.2.zip', false);
    expect(readActiveResourcePacks(gameDir)).toEqual([]);
    const optRaw = fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8');
    expect(optRaw).toContain('fov:0.5');
    expect(optRaw).toContain('guiScale:2');
    expect(optRaw).toContain('resourcePacks:["vanilla","mod_resources"]');

    // Migration clears stale active shader if shaderpacks/<name> is absent in new season
    const dataDir = mkTempDir('srz-migrate-shader-');
    const syncer = new PackSyncer(dataDir, new MirrorNetworkClient(new LauncherLogger(path.join(dataDir, 'logs')), 'auto'), new LauncherLogger(path.join(dataDir, 'logs')));
    const nextDir = mkTempDir('srz-next-season-');
    setActiveShader(gameDir, 'BSL_v10.1.8.zip');
    syncer.migrateUserPrefsIfNewInstance(gameDir, nextDir);
    expect(readActiveShader(nextDir)).toBeNull();
    expect(fs.readFileSync(path.join(nextDir, 'config', 'iris.properties'), 'utf8')).toContain(
      'maxShadowRenderDistance=16',
    );
  });

  it('searches, verifies SHA-512, installs, toggles, and removes Modrinth shaders & resourcepacks', async () => {
    const cryptoMod = await import('crypto');
    const shaderPayload = Buffer.from('PK\x03\x04shader-zip-content', 'binary');
    const shaderSha1 = cryptoMod.createHash('sha1').update(shaderPayload).digest('hex');
    const shaderSha512 = cryptoMod.createHash('sha512').update(shaderPayload).digest('hex');

    const rpPayload = Buffer.from('PK\x03\x04resourcepack-zip-content', 'binary');
    const rpSha1 = cryptoMod.createHash('sha1').update(rpPayload).digest('hex');
    const rpSha512 = cryptoMod.createHash('sha512').update(rpPayload).digest('hex');

    let serverPort = 0;
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${serverPort}`);
      if (url.pathname === '/v2/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            total_hits: 1,
            hits: [
              {
                project_id: 'HVnmMxH1',
                slug: 'complementary-reimagined',
                title: 'Complementary Reimagined',
                description: 'Best shader',
                author: 'EminGT',
                icon_url: 'https://cdn.modrinth.com/icon.png',
                downloads: 500000,
                categories: ['iris'],
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === '/v2/project/HVnmMxH1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'HVnmMxH1',
            slug: 'complementary-reimagined',
            title: 'Complementary Reimagined',
            project_type: 'shader',
          }),
        );
        return;
      }
      if (url.pathname === '/v2/project/HVnmMxH1/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'verSh1',
              version_number: 'r5.10.1',
              version_type: 'release',
              files: [
                {
                  filename: 'ComplementaryReimagined_r5.10.1.zip',
                  url: `http://127.0.0.1:${serverPort}/cdn/ComplementaryReimagined_r5.10.1.zip`,
                  size: shaderPayload.length,
                  primary: true,
                  hashes: { sha1: shaderSha1, sha512: shaderSha512 },
                },
              ],
            },
          ]),
        );
        return;
      }
      if (url.pathname === '/v2/project/BadModId') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'BadModId',
            slug: 'evil-mod',
            title: 'Evil Mod',
            project_type: 'mod',
          }),
        );
        return;
      }
      if (url.pathname === '/v2/project/50dA9Sha') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: '50dA9Sha',
            slug: 'fresh-animations',
            title: 'Fresh Animations',
            project_type: 'resourcepack',
          }),
        );
        return;
      }
      if (url.pathname === '/v2/project/50dA9Sha/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'verRp1',
              version_number: '1.11.2',
              version_type: 'release',
              files: [
                {
                  filename: 'FreshAnimations_v1.11.2.zip',
                  url: `http://127.0.0.1:${serverPort}/cdn/FreshAnimations_v1.11.2.zip`,
                  size: rpPayload.length,
                  primary: true,
                  hashes: { sha1: rpSha1, sha512: rpSha512 },
                },
              ],
            },
          ]),
        );
        return;
      }
      if (url.pathname === '/v2/project/NoHashId') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'NoHashId',
            slug: 'no-hash',
            title: 'No Hash Shader',
            project_type: 'shader',
          }),
        );
        return;
      }
      if (url.pathname === '/v2/project/NoHashId/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              id: 'verNoHash',
              version_number: '1.0',
              version_type: 'release',
              files: [
                {
                  filename: 'NoHash.zip',
                  url: `http://127.0.0.1:${serverPort}/cdn/ComplementaryReimagined_r5.10.1.zip`,
                  size: shaderPayload.length,
                  primary: true,
                  hashes: {},
                },
              ],
            },
          ]),
        );
        return;
      }
      if (url.pathname === '/cdn/ComplementaryReimagined_r5.10.1.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(shaderPayload);
        return;
      }
      if (url.pathname === '/cdn/FreshAnimations_v1.11.2.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(rpPayload);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        serverPort = (srv.address() as net.AddressInfo).port;
        resolve();
      });
    });

    try {
      const dataDir = mkTempDir('srz-modrinth-data-');
      const gameDir = path.join(dataDir, 'instances', 'sredizemye-s1-1.21.1');
      fs.mkdirSync(gameDir, { recursive: true });
      const logger = new LauncherLogger(path.join(dataDir, 'logs'));
      const netClient = new MirrorNetworkClient(logger, 'auto');
      let gameRunning = false;

      const mgr = new ModrinthContentManager({
        dataDir,
        net: netClient,
        logger,
        getGameDir: () => gameDir,
        getInstanceId: () => 'sredizemye-s1-1.21.1',
        getMinecraftVersion: () => '1.21.1',
        hasIrisMod: () => false,
        isGameLocked: () => gameRunning,
        apiBaseUrl: `http://127.0.0.1:${serverPort}/v2`,
        allowedCdnOrigin: `http://127.0.0.1:${serverPort}`,
      });

      const searchRes = await mgr.search({ kind: 'shader', query: 'complementary' });
      expect(searchRes.ok).toBe(true);
      expect(searchRes.hits).toHaveLength(1);
      expect(searchRes.hits[0].title).toBe('Complementary Reimagined');

      // Anti-mod-injection check: reject project_type: "mod"
      const rejectedMod = await mgr.install('shader', 'BadModId');
      expect(rejectedMod.ok).toBe(false);
      expect(rejectedMod.error).toMatch(/тип mod/i);

      // Digest enforcement check: reject versions missing sha1 & sha512
      const rejectedNoHash = await mgr.install('shader', 'NoHashId');
      expect(rejectedNoHash.ok).toBe(false);
      expect(rejectedNoHash.error).toMatch(/контрольной суммой/i);

      // Collision check: pre-existing manual file must NOT be overwritten; install disambiguates filename
      fs.mkdirSync(path.join(gameDir, 'shaderpacks'), { recursive: true });
      fs.writeFileSync(
        path.join(gameDir, 'shaderpacks', 'ComplementaryReimagined_r5.10.1.zip'),
        'manual-pack-data',
        'utf8',
      );
      const shRes = await mgr.install('shader', 'HVnmMxH1');
      expect(shRes.ok).toBe(true);
      expect(shRes.installedFilename).toBe('ComplementaryReimagined_r5.10.1-HVnmMxH1.zip');
      expect(
        fs.readFileSync(path.join(gameDir, 'shaderpacks', 'ComplementaryReimagined_r5.10.1.zip'), 'utf8'),
      ).toBe('manual-pack-data');
      expect(readActiveShader(gameDir)).toBe('ComplementaryReimagined_r5.10.1-HVnmMxH1.zip');

      // Install resourcepack + auto-enable
      const rpRes = await mgr.install('resourcepack', '50dA9Sha');
      expect(rpRes.ok).toBe(true);
      expect(readActiveResourcePacks(gameDir)).toEqual(['FreshAnimations_v1.11.2.zip']);

      // Expected instance mismatch guard
      const wrongInst = await mgr.setShader(null, 'other-season');
      expect(wrongInst.ok).toBe(false);

      // Block mutations while game is running
      gameRunning = true;
      const blocked = await mgr.setShader(null);
      expect(blocked.ok).toBe(false);
      gameRunning = false;

      // Remove managed shader -> clears iris.properties active selection & leaves manual file intact
      const rmRes = await mgr.remove('shader', 'ComplementaryReimagined_r5.10.1-HVnmMxH1.zip');
      expect(rmRes.ok).toBe(true);
      expect(readActiveShader(gameDir)).toBeNull();
      expect(rmRes.installed?.shaders.map((s) => s.filename)).toEqual([
        'ComplementaryReimagined_r5.10.1.zip',
      ]);

      // Reject deletion of unmanaged/manual files or directories
      const rmManual = await mgr.remove('shader', 'ComplementaryReimagined_r5.10.1.zip');
      expect(rmManual.ok).toBe(false);
      expect(fs.existsSync(path.join(gameDir, 'shaderpacks', 'ComplementaryReimagined_r5.10.1.zip'))).toBe(true);
    } finally {
      srv.close();
    }
  });

  it('reports isGameWindowReady=false on initial orchestrator bootstrap state', () => {
    const dataDir = mkTempDir('srz-orch-boot-');
    const orch = new LauncherOrchestrator({
      dataDir,
      appVersion: '1.0.8',
      cipher: mockCipher,
      packPublicKeyPem: null,
      launcherPublicKeyPem: null,
      requireSignature: false,
    });
    const boot = orch.getBootstrapState();
    expect(boot.isGameRunning).toBe(false);
    expect(boot.isGameWindowReady).toBe(false);
  });

  it('computes accurate Minecraft skin UV maps for 64x64 classic/slim, 64x32 legacy, and HD skins', () => {
    const classic = computeSkinUvMap(64, 64, 'classic');
    expect(classic.isLegacy).toBe(false);
    expect(classic.armWidth).toBe(4);
    expect(classic.head.back).toEqual({ x: 24, y: 8, w: 8, h: 8 });
    expect(classic.head.backOverlay).toEqual({ x: 56, y: 8, w: 8, h: 8 });
    expect(classic.torso.back).toEqual({ x: 32, y: 20, w: 8, h: 12 });
    expect(classic.torso.backOverlay).toEqual({ x: 32, y: 36, w: 8, h: 12 });
    expect(classic.rightArm.back).toEqual({ x: 52, y: 20, w: 4, h: 12 });
    expect(classic.leftArm.back).toEqual({ x: 44, y: 52, w: 4, h: 12 });
    expect(classic.leftArm.backOverlay).toEqual({ x: 60, y: 52, w: 4, h: 12 });
    expect(classic.rightLeg.back).toEqual({ x: 12, y: 20, w: 4, h: 12 });
    expect(classic.leftLeg.back).toEqual({ x: 28, y: 52, w: 4, h: 12 });

    const slim = computeSkinUvMap(64, 64, 'slim');
    expect(slim.armWidth).toBe(3);
    expect(slim.rightArm.back).toEqual({ x: 51, y: 20, w: 3, h: 12 });
    expect(slim.leftArm.back).toEqual({ x: 43, y: 52, w: 3, h: 12 });
    expect(slim.leftArm.backOverlay).toEqual({ x: 59, y: 52, w: 3, h: 12 });

    const legacy = computeSkinUvMap(64, 32, 'classic');
    expect(legacy.isLegacy).toBe(true);
    expect(legacy.head.backOverlay).toEqual({ x: 56, y: 8, w: 8, h: 8 });
    expect(legacy.torso.backOverlay).toBeUndefined();
    expect(legacy.leftArm.flipBackX).toBe(true);
    expect(legacy.leftArm.back).toEqual(legacy.rightArm.back);
    expect(legacy.leftLeg.flipBackX).toBe(true);
    expect(legacy.leftLeg.back).toEqual(legacy.rightLeg.back);

    const hd = computeSkinUvMap(128, 128, 'slim');
    expect(hd.isLegacy).toBe(false);
    expect(hd.head.back).toEqual({ x: 48, y: 16, w: 16, h: 16 });
    expect(hd.rightArm.back).toEqual({ x: 102, y: 40, w: 6, h: 24 });
    expect(hd.leftArm.backOverlay).toEqual({ x: 118, y: 104, w: 6, h: 24 });

    const opaque = computeSkinUvMap(64, 64, 'classic', { ignoreOverlays: true });
    expect(opaque.head.backOverlay).toBeUndefined();
    expect(opaque.torso.backOverlay).toBeUndefined();
    expect(opaque.leftArm.backOverlay).toBeUndefined();
    expect(hasTransparentPixels(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]))).toBe(false);
    expect(hasTransparentPixels(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 0]))).toBe(true);
  });

  it('computes cape UV bounds and samples/shades pixel colors cleanly', () => {
    expect(computeCapeUvRect(64, 32)).toEqual({ x: 1, y: 1, w: 10, h: 16 });
    expect(computeCapeUvRect(128, 64)).toEqual({ x: 2, y: 2, w: 20, h: 32 });
    expect(computeCapeUvRect(46, 22)).toEqual({ x: 1, y: 1, w: 10, h: 16 });
    expect(computeCapeUvRect(92, 44)).toEqual({ x: 2, y: 2, w: 20, h: 32 });
    expect(computeCapeUvRect(22, 17)).toEqual({ x: 1, y: 1, w: 10, h: 16 });

    const buf = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 0, 255, 255,
      0, 255, 0, 0, // fully transparent pixel must be ignored
    ]);
    expect(sampleAverageHex(buf, '#112233')).toBe('#800080');
    expect(sampleAverageHex(new Uint8ClampedArray([10, 20, 30, 0]), '#112233')).toBe('#112233');
    expect(shadeHexColor('#808080', 0.5)).toBe('#404040');
    expect(shadeHexColor('#ffffff', 1.2)).toBe('#ffffff');
  });

  it('redacts GitHub/Pterodactyl tokens and encrypts AdminSecretsStore cleanly', () => {
    const redacted = redactSecrets(
      'Authorization: Bearer abc {"githubToken":"ghp_1234567890abcdef","pterodactylApiKey":"ptlc_abcdef1234567890"} github_pat_11ABCDEF0123456789',
    );
    expect(redacted).not.toContain('ghp_1234567890abcdef');
    expect(redacted).not.toContain('ptlc_abcdef1234567890');
    expect(redacted).not.toContain('github_pat_11ABCDEF0123456789');

    const dir = mkTempDir('srz-admin-sec-');
    const logger = new LauncherLogger();
    const store = new AdminSecretsStore(dir, mockCipher, logger);
    expect(store.getStatus().hasGithubToken).toBe(false);

    expect(() =>
      store.update({
        githubToken: 'ghp_SecretTokenValue12345',
        pterodactylApiKey: 'ptlc_SecretPanelKey12345',
        pterodactylUrl: 'http://insecure.example.com',
      }),
    ).toThrow(/https/i);
    // Nothing from rejected patch should have been saved
    expect(store.getStatus().hasGithubToken).toBe(false);
    expect(store.getStatus().hasPterodactylKey).toBe(false);

    const updated = store.update({
      githubToken: 'ghp_SecretTokenValue12345',
      githubRepo: 'https://github.com/winxcy/sredizemye-launcher.git',
      pterodactylApiKey: 'ptlc_SecretPanelKey12345',
      pterodactylUrl: 'https://panel.incloudgame.ru',
      pterodactylServerId: 'srv12345',
    });
    expect(updated.hasGithubToken).toBe(true);
    expect(updated.hasPterodactylKey).toBe(true);
    expect(updated.githubRepo).toBe('winxcy/sredizemye-launcher');
    expect(updated.pterodactylUrl).toBe('https://panel.incloudgame.ru');
    expect(updated.pterodactylServerId).toBe('srv12345');
    expect(JSON.stringify(updated)).not.toContain('SecretTokenValue12345');

    // Reload from encrypted disk
    const reloaded = new AdminSecretsStore(dir, mockCipher);
    expect(reloaded.getResolved().githubToken).toBe('ghp_SecretTokenValue12345');
    expect(reloaded.getResolved().pterodactylApiKey).toBe('ptlc_SecretPanelKey12345');

    // Origin change without supplying a new key MUST clear stored Pterodactyl key
    const afterOriginChange = store.update({ pterodactylUrl: 'https://other-panel.example.com' });
    expect(afterOriginChange.hasPterodactylKey).toBe(false);
    expect(afterOriginChange.persisted).toBe(true);

    // If encryption fails during a subsequent update, previous admin-secrets.enc must stay intact
    const throwingCipher: SecretCipher = {
      isAvailable: () => true,
      encrypt: () => {
        throw new Error('disk/keychain locked');
      },
      decrypt: mockCipher.decrypt,
    };
    const brokenStore = new AdminSecretsStore(dir, throwingCipher);
    const failedWrite = brokenStore.update({ githubToken: 'ghp_ShouldNotWipeDisk1234' });
    expect(failedWrite.persisted).toBe(false);
    expect(failedWrite.persistenceWarning).toBeTruthy();
    const stillIntact = new AdminSecretsStore(dir, mockCipher);
    expect(stillIntact.getResolved().githubToken).toBe('ghp_SecretTokenValue12345');
  });

  it('derives ECDH P-256 session keys, encrypts/decrypts admin envelopes, and rejects tampering or seq replay', () => {
    const srv = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const cli = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const srvDer = srv.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const cliDer = cli.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const nonce = '0123456789abcdef0123456789abcdef';

    const srvKeys = deriveAdminSessionKeys({
      localPrivateKey: srv.privateKey,
      localSpkiDer: srvDer,
      remoteSpkiDer: cliDer,
      serverSpkiDer: srvDer,
      clientSpkiDer: cliDer,
      nonceHex: nonce,
    });
    const cliKeys = deriveAdminSessionKeys({
      localPrivateKey: cli.privateKey,
      localSpkiDer: cliDer,
      remoteSpkiDer: srvDer,
      serverSpkiDer: srvDer,
      clientSpkiDer: cliDer,
      nonceHex: nonce,
    });

    expect(cliKeys.boundServerId).toBe(srvKeys.boundServerId);
    expect(cliKeys.c2sKey.equals(srvKeys.c2sKey)).toBe(true);
    expect(cliKeys.s2cKey.equals(srvKeys.s2cKey)).toBe(true);

    const ct = encryptAdminEnvelope(cliKeys.c2sKey, 0x01, 4, '{"type":"snapshot","reqId":"r1"}');
    expect(decryptAdminEnvelope(srvKeys.c2sKey, 0x01, 4, ct)).toBe('{"type":"snapshot","reqId":"r1"}');
    expect(() => decryptAdminEnvelope(srvKeys.c2sKey, 0x01, 5, ct)).toThrow();
    expect(() => decryptAdminEnvelope(srvKeys.s2cKey, 0x02, 4, ct)).toThrow();
  });

  it('derives /_admin WebSocket URL cleanly, verifies Ed25519 challenges, and fails closed without endpoint or pinned key', async () => {
    expect(deriveAdminWsUrl('http://89.248.236.145:27179/')).toBe('ws://89.248.236.145:27179/_admin');
    expect(deriveAdminWsUrl('https://map.example.com/sub/')).toBe('wss://map.example.com/sub/_admin');
    expect(deriveAdminWsUrl(undefined)).toBeNull();
    expect(deriveAdminWsUrl('')).toBeNull();

    const idKp = crypto.generateKeyPairSync('ed25519');
    const idPubSpki = (idKp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
    const otherKp = crypto.generateKeyPairSync('ed25519');
    const otherPubSpki = (otherKp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
    const nonce = 'abcd1234';
    const ephPub = 'SERVER_EPH_PUB_B64';
    const validSig = crypto
      .sign(null, Buffer.from(`srz-admin-id-v1:${nonce}:${ephPub}`, 'utf8'), idKp.privateKey)
      .toString('base64');
    expect(verifyAdminBridgeChallengeSignature(idPubSpki, nonce, ephPub, validSig)).toBe(true);
    expect(verifyAdminBridgeChallengeSignature(otherPubSpki, nonce, ephPub, validSig)).toBe(false);
    expect(verifyAdminBridgeChallengeSignature(idPubSpki, 'tampered', ephPub, validSig)).toBe(false);

    const dir = mkTempDir('srz-admin-bridge-');
    const logger = new LauncherLogger();
    const store = new TokenStore(dir, mockCipher);
    const auth = new ElyAuthService(store, path.join(dir, 'skins'), dir, logger);

    // Non-admin account blocked
    const nonAdminBridge = new AdminBridgeClient(
      auth,
      logger,
      () => ({ profileId: 'p1', bluemapUrl: 'http://127.0.0.1:27179/', adminBridgePublicKey: idPubSpki }),
      () => ({ uuid: '090bed28-7866-4210-918c-31248d4b405e', username: 'Malanq', type: 'ely', skinModel: 'classic' }),
    );
    const nonAdminRes = await nonAdminBridge.connect();
    expect(nonAdminRes.ok).toBe(false);
    expect(nonAdminRes.error).toMatch(/winxcy/i);

    const winxcyAccount = {
      uuid: 'd859c12d-e361-4242-92c8-c870c010eb02',
      username: 'winxcy',
      type: 'ely' as const,
      skinModel: 'classic' as const,
    };

    // Profile missing bluemapUrl fails closed (never falls back to production DEFAULT_SERVER)
    const noEndpointBridge = new AdminBridgeClient(
      auth,
      logger,
      () => ({ profileId: 'test-season' }),
      () => winxcyAccount,
    );
    const noEndpointRes = await noEndpointBridge.connect();
    expect(noEndpointRes.ok).toBe(false);
    expect(noEndpointRes.error).toMatch(/не настроен/i);

    // ws:// endpoint without pinned Ed25519 key fails closed
    const unpinnedWsBridge = new AdminBridgeClient(
      auth,
      logger,
      () => ({ profileId: 'test-season', bluemapUrl: 'http://127.0.0.1:27179/' }),
      () => winxcyAccount,
    );
    const unpinnedRes = await unpinnedWsBridge.connect();
    expect(unpinnedRes.ok).toBe(false);
    expect(unpinnedRes.error).toMatch(/Ed25519/i);

    // Real socket connection failure preserves actual failure message instead of "Подключение отменено"
    const deadBridge = new AdminBridgeClient(
      auth,
      logger,
      () => ({ profileId: 'p1', bluemapUrl: 'http://127.0.0.1:1/', adminBridgePublicKey: idPubSpki }),
      () => winxcyAccount,
    );
    const deadRes = await deadBridge.connect('p1');
    expect(deadRes.ok).toBe(false);
    expect(deadRes.error).not.toMatch(/отменено/i);
  });

  it('keeps client graphics, audio, translations, TAB and diagnostics when comparing with the server', () => {
    const clientMods = [
      'BadOptimizations', 'Presence-Footsteps', 'WI-Zoom', 'cloth-config', 'colorwheel', 'colorwheel_patcher',
      'dynamic-fps', 'iris', 'lambdynamiclights', 'moreculling', 'notenoughanimations', 'particlerain',
      'skinlayers3d', 'sound-physics-remastered', 'spark', 'sredizemye-ru', 'sredizemye-tab',
    ].map((name, i) => ({
      path: `mods/${name}-2.1.1.jar`, policy: 'managed' as const, size: 100,
      sha256: sha256Buffer(String(i)), urls: [`https://example.org/${name}.jar`],
    }));
    const plan = classifyServerMods({
      serverMods: [
        { filename: 'spark-2.1.1.jar', size: 100, modifiedMs: 1, sha1: 'c'.repeat(40), sha256: sha256Buffer('14') },
        { filename: 'sredizemye-tab-2.1.0.jar', size: 90, modifiedMs: 1, sha1: 'd'.repeat(40), sha256: sha256Buffer('older') },
      ],
      currentClientFiles: clientMods, modrinthBySha1: {},
    });
    expect(plan.toRemove).toEqual([]);
    expect(plan.serverOnlySkipped).toEqual([]);
    expect(plan.unchangedCount).toBe(1);
    expect(plan.resultingFiles).toHaveLength(clientMods.length);
    const tab = { ...clientMods.at(-1)!, path: 'mods/sredizemye-tab-2.1.2.jar', sha256: sha256Buffer('newer') };
    const bridge = { ...tab, path: 'mods/sredizemye-voice-bridge-1.0.0.jar' };
    const selected = applyModSyncSelections({
      syncPlan: plan, currentClientMods: clientMods, includedOptional: {}, removedServerMods: {},
      addedCustomEntries: { tab, bridge },
    });
    expect(selected.filter((entry) => entry.path.includes('sredizemye-tab'))).toEqual([tab]);
    expect(selected).not.toContain(bridge);
  });

  it('classifies server mods accurately, excludes client-unsupported mods even if forced, and handles removals', () => {
    const plan = classifyServerMods({
      profileId: 'aeronautics-s1',
      serverMods: [
        { filename: 'create-1.21.1.jar', size: 1000, modifiedMs: 1, sha1: 'a'.repeat(40), sha256: '1'.repeat(64) },
        { filename: 'newmod-1.0.jar', size: 2000, modifiedMs: 1, sha1: 'b'.repeat(40), sha256: '2'.repeat(64) },
        { filename: 'antixray-neoforge.jar', size: 3000, modifiedMs: 1, sha1: 'c'.repeat(40), sha256: '3'.repeat(64) },
        { filename: 'serveronly-lib-1.0.jar', size: 3200, modifiedMs: 1, sha1: 'f'.repeat(40), sha256: '7'.repeat(64) },
        { filename: 'unknownside-1.0.jar', size: 3500, modifiedMs: 1, sha1: 'e'.repeat(40), sha256: '6'.repeat(64) },
        { filename: 'private-mod.jar', size: 4000, modifiedMs: 1, sha1: 'd'.repeat(40), sha256: '4'.repeat(64) },
      ],
      currentClientFiles: [
        { path: 'mods/sodium-neoforge.jar', policy: 'managed', size: 500, sha256: '5'.repeat(64), urls: ['https://cdn.modrinth.com/sodium.jar'] },
        { path: 'mods/create-1.21.1.jar', policy: 'managed', size: 1000, sha256: '1'.repeat(64), sha1: 'a'.repeat(40), urls: ['https://cdn.modrinth.com/create.jar'] },
        { path: 'mods/removed-old.jar', policy: 'managed', size: 900, sha256: '9'.repeat(64), urls: ['https://cdn.modrinth.com/removed.jar'] },
      ],
      modrinthBySha1: {
        ['a'.repeat(40)]: { projectId: 'create', title: 'Create', url: 'https://cdn.modrinth.com/create.jar', clientSide: 'required' },
        ['b'.repeat(40)]: { projectId: 'newmod', title: 'New Mod', url: 'https://cdn.modrinth.com/newmod.jar', clientSide: 'required' },
        ['c'.repeat(40)]: { projectId: 'antixray', title: 'AntiXray', url: 'https://cdn.modrinth.com/antixray.jar', clientSide: 'optional' },
        ['f'.repeat(40)]: { projectId: 'srvonly', title: 'ServerOnly', url: 'https://cdn.modrinth.com/srvonly.jar', clientSide: 'unsupported' },
        ['e'.repeat(40)]: { projectId: 'unk', title: 'Unknown', url: 'https://cdn.modrinth.com/unk.jar', clientSide: undefined },
      },
    });

    expect(plan.unchangedCount).toBe(1);
    expect(plan.toAdd.map((m) => m.filename)).toEqual(['newmod-1.0.jar']);
    expect(plan.toRemove.map((m) => m.filename)).toEqual(['removed-old.jar']);
    expect(plan.serverOnlySkipped.map((m) => m.filename)).toEqual([
      'antixray-neoforge.jar',
      'serveronly-lib-1.0.jar',
      'unknownside-1.0.jar',
    ]);
    expect(plan.clientOnlyKept.map((m) => m.filename)).toEqual(['sodium-neoforge.jar']);
    expect(plan.nonModrinthCustom.map((m) => m.filename)).toEqual(['private-mod.jar']);

    // Unsupported or known server-only mods MUST stay excluded even if caller sets includedOptional
    const applyChecked = applyModSyncSelections({
      syncPlan: plan,
      currentClientMods: [],
      includedOptional: {
        'unknownside-1.0.jar': true,
        'serveronly-lib-1.0.jar': true,
        'antixray-neoforge.jar': true,
      },
      removedServerMods: { 'removed-old.jar': true },
      addedCustomEntries: {},
    });
    expect(applyChecked.map((f) => f.path)).toEqual([
      'mods/create-1.21.1.jar',
      'mods/newmod-1.0.jar',
      'mods/sodium-neoforge.jar',
      'mods/unknownside-1.0.jar',
    ]);
  });

  it('publishes pack updates atomically via GitHub Git Data API & release assets against a mock server', async () => {
    const sampleYaml = `packId: sredizemye-pack\nchannel: stable\nminLauncher: "1.1.0"\nfeedBaseUrls:\n  - "https://winxcy.github.io/sredizemye-launcher"\nactiveProfileId: aeronautics-s1\nprofiles:\n  - profileId: aeronautics-s1\n    displayName: "Средиземье"\n    subtitle: "Старое"\n    instanceId: sredizemye-s1-1.21.1\n    version: "1.0.7"\n    minecraft: "1.21.1"\n    loader:\n      type: neoforge\n      version: "21.1.268"\n    javaMajor: 21\n    recommendedRamMb: 6144\n    authMode: ely-online\n    server:\n      name: "Средиземье"\n      host: "89.248.236.145"\n      port: 27100\n    modsSource: "../client-mods"\n`;
    const sampleLock = JSON.stringify({ generatedAt: '2026-01-01T00:00:00Z', profiles: { 'aeronautics-s1': [] } });
    const committedBlobs: string[] = [];

    const srv = http.createServer(async (req, res) => {
      const url = req.url || '/';
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const bodyStr = Buffer.concat(chunks).toString('utf8');

      res.setHeader('Content-Type', 'application/json');
      if (url.startsWith('/repos/winxcy/sredizemye-launcher/contents/pack/pack.yaml')) {
        res.end(JSON.stringify({ encoding: 'base64', content: Buffer.from(sampleYaml, 'utf8').toString('base64') }));
        return;
      }
      if (url.startsWith('/repos/winxcy/sredizemye-launcher/contents/pack/mods-lock.json')) {
        res.end(JSON.stringify({ encoding: 'base64', content: Buffer.from(sampleLock, 'utf8').toString('base64') }));
        return;
      }
      if (url.includes('/actions/workflows/')) {
        res.end(JSON.stringify({ workflow_runs: [] }));
        return;
      }
      if (url.endsWith('/git/ref/heads/main') && req.method === 'GET') {
        res.end(JSON.stringify({ object: { sha: 'parent123' } }));
        return;
      }
      if (url.endsWith('/git/commits/parent123')) {
        res.end(JSON.stringify({ tree: { sha: 'basetree123' } }));
        return;
      }
      if (url.endsWith('/git/blobs')) {
        const parsed = JSON.parse(bodyStr) as { content: string };
        committedBlobs.push(Buffer.from(parsed.content, 'base64').toString('utf8'));
        res.end(JSON.stringify({ sha: `blob-${committedBlobs.length}` }));
        return;
      }
      if (url.endsWith('/git/trees')) {
        res.end(JSON.stringify({ sha: 'newtree123' }));
        return;
      }
      if (url.endsWith('/git/commits') && req.method === 'POST') {
        res.end(JSON.stringify({ sha: 'newcommit999', html_url: 'https://github.com/winxcy/sredizemye-launcher/commit/newcommit999' }));
        return;
      }
      if (url.endsWith('/git/refs/heads/main') && req.method === 'PATCH') {
        res.end(JSON.stringify({ ref: 'refs/heads/main' }));
        return;
      }
      if (url.endsWith('/releases/tags/pack-assets')) {
        const port = (srv.address() as net.AddressInfo).port;
        res.end(JSON.stringify({ id: 1, upload_url: `http://127.0.0.1:${port}/upload{?name}`, assets: [] }));
        return;
      }
      if (url.startsWith('/upload')) {
        const nameParam = new URL(`http://127.0.0.1${url}`).searchParams.get('name') || 'custom.jar';
        res.end(JSON.stringify({ browser_download_url: `https://github.com/winxcy/sredizemye-launcher/releases/download/pack-assets/${nameParam}` }));
        return;
      }
      if (url.includes('/project/client-only-mod') && !url.includes('/version')) {
        res.end(JSON.stringify({ id: 'client-only-mod', title: 'Iris', server_side: 'unsupported' }));
        return;
      }
      if (url.includes('/project/needs-dep/version')) {
        res.end(JSON.stringify([
          {
            id: 'ver-addon',
            dependencies: [{ project_id: 'missing-lib', dependency_type: 'required' }],
            files: [{ url: 'https://cdn.modrinth.com/x.jar', filename: 'x.jar', primary: true, size: 100 }],
          },
        ]));
        return;
      }
      if (url.includes('/project/needs-pinned-dep/version')) {
        res.end(JSON.stringify([
          {
            id: 'ver-pinned',
            dependencies: [{ project_id: 'pinned-lib', version_id: 'pinned-ver-2', dependency_type: 'required' }],
            files: [{ url: 'https://cdn.modrinth.com/p.jar', filename: 'p.jar', primary: true, size: 100 }],
          },
        ]));
        return;
      }
      if (url.includes('/project/needs-pinned-dep')) {
        res.end(JSON.stringify({ id: 'needs-pinned-dep', title: 'PinnedAddon', server_side: 'required', client_side: 'required' }));
        return;
      }
      if (url.includes('/project/needs-dep')) {
        res.end(JSON.stringify({ id: 'needs-dep', title: 'Addon', server_side: 'required', client_side: 'required' }));
        return;
      }
      if (url.includes('/version_files') && req.method === 'POST') {
        const body = JSON.parse(bodyStr) as { hashes?: string[] };
        const map: Record<string, unknown> = {};
        for (const h of body.hashes ?? []) {
          if (h === '1'.repeat(40)) {
            map[h] = { id: 'pinned-ver-1', project_id: 'pinned-lib' };
          } else if (h === '2'.repeat(40)) {
            map[h] = { id: 'pinned-ver-2', project_id: 'pinned-lib' };
          } else if (h === '3'.repeat(40)) {
            map[h] = { id: 'existing-ver', project_id: 'needs-dep' };
          } else if (h === '4'.repeat(40)) {
            map[h] = {
              id: 'v4', project_id: 'addon',
              files: [{ url: 'https://cdn.modrinth.com/addon.jar', hashes: { sha1: h } }],
              dependencies: [
                { dependency_type: 'required', project_id: 'missing-lib' },
                { dependency_type: 'optional', project_id: 'optional-lib' },
              ],
            };
          }
        }
        res.end(JSON.stringify(map));
        return;
      }
      if (url.includes('/projects?ids=')) {
        res.end(JSON.stringify([
          { id: 'addon', title: 'Addon', client_side: 'required', server_side: 'optional' },
          { id: 'missing-lib', title: 'MissingLib', client_side: 'required' },
          { id: 'pinned-lib', title: 'PinnedLib', client_side: 'required' },
        ]));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    try {
      const port = (srv.address() as net.AddressInfo).port;
      const dir = mkTempDir('srz-gh-pub-');
      const logger = new LauncherLogger();
      const secrets = new AdminSecretsStore(dir, mockCipher, logger);
      secrets.update({ githubToken: 'ghp_MockTokenForTest12345' });
      const pub = new AdminGitHubPublisher(secrets, logger, {
        githubApiBase: `http://127.0.0.1:${port}`,
        modrinthApiBase: `http://127.0.0.1:${port}`,
      });

      const digest = '4'.repeat(40);
      const metadata = await pub.lookupModMetadata([
        { filename: 'addon.jar', size: 128, sha1: digest, sha256: 'a'.repeat(64), modifiedMs: 0 },
      ], []);
      expect(metadata[digest]).toMatchObject({
        projectId: 'addon', versionId: 'v4', clientSide: 'required', serverSide: 'optional',
        required: [{ projectId: 'missing-lib', title: 'MissingLib', clientSide: 'required' }],
      });

      const remote = await pub.loadRemotePackState('aeronautics-s1');
      expect(remote.ok).toBe(true);
      expect(remote.baseRevisionSha).toBe('parent123');
      expect(remote.config?.displayName).toBe('Средиземье');

      const tmpJar = path.join(dir, 'custom.jar');
      const rawBytes = Buffer.from('jar-bytes');
      const sha12 = crypto.createHash('sha256').update(rawBytes).digest('hex').slice(0, 12);
      fs.writeFileSync(tmpJar, rawBytes);
      const assetUrl = await pub.uploadCustomAssetToRelease(tmpJar, 'custom.jar');
      expect(assetUrl).toContain(`${sha12}-custom.jar`);

      // Stale expectedBaseSha must be rejected cleanly
      const staleRes = await pub.publishChanges({
        expectedBaseSha: 'old-stale-sha',
        profileId: 'aeronautics-s1',
        displayName: 'Stale',
      });
      expect(staleRes.ok).toBe(false);

      // Client-only, duplicate project, missing-dep, and version-pinned dep checks per target
      await expect(
        pub.downloadModrinthModJar({
          projectId: 'client-only-mod',
          mcVersion: '1.21.1',
          loaderType: 'neoforge',
          serverMods: [],
          clientEntries: [],
        }),
      ).rejects.toThrow(/только на клиенте/i);

      await expect(
        pub.downloadModrinthModJar({
          projectId: 'needs-dep',
          mcVersion: '1.21.1',
          loaderType: 'neoforge',
          serverMods: [],
          clientEntries: [],
        }),
      ).rejects.toThrow(/MissingLib/i);

      // Duplicate already installed on server must be rejected
      await expect(
        pub.downloadModrinthModJar({
          projectId: 'needs-dep',
          mcVersion: '1.21.1',
          loaderType: 'neoforge',
          serverMods: [
            { filename: 'addon-old.jar', size: 10, modifiedMs: 1, sha1: '3'.repeat(40), sha256: 'a'.repeat(64) },
          ],
          clientEntries: [],
        }),
      ).rejects.toThrow(/уже установлен/i);

      // Version-pinned dependency satisfied on server (v2) but WRONG version (v1) on client MUST fail!
      await expect(
        pub.downloadModrinthModJar({
          projectId: 'needs-pinned-dep',
          mcVersion: '1.21.1',
          loaderType: 'neoforge',
          serverMods: [
            { filename: 'pinnedlib-v2.jar', size: 10, modifiedMs: 1, sha1: '2'.repeat(40), sha256: 'b'.repeat(64) },
          ],
          clientEntries: [
            { path: 'mods/pinnedlib-v1.jar', policy: 'managed', size: 10, sha1: '1'.repeat(40), sha256: 'c'.repeat(64), urls: ['https://cdn.modrinth.com/1.jar'] },
          ],
        }),
      ).rejects.toThrow(/PinnedLib.*клиент/i);

      const pubRes = await pub.publishChanges({
        expectedBaseSha: 'parent123',
        profileId: 'aeronautics-s1',
        displayName: 'Новое Средиземье',
        version: '1.0.8',
        updatedMods: [
          { path: 'mods/custom.jar', policy: 'managed', size: 9, sha256: 'a'.repeat(64), urls: [assetUrl] },
        ],
      });
      expect(pubRes.ok).toBe(true);
      expect(pubRes.commitSha).toBe('newcommit999');
      expect(committedBlobs[0]).toContain('Новое Средиземье');
      expect(committedBlobs[1]).toContain('mods/custom.jar');
    } finally {
      srv.close();
    }
  });

  it('rejects insecure HTTP Pterodactyl URL atomically without mutating existing credentials or host', async () => {
    const dir = mkTempDir('srz-ptero-');
    const secrets = new AdminSecretsStore(dir, mockCipher);
    secrets.update({ pterodactylApiKey: 'ptlc_MockPanelKey12345' });
    const client = new PterodactylClient(secrets);
    expect(secrets.getStatus().pterodactylUrl).toBe('https://panel.incloudgame.ru');
    expect(() =>
      secrets.update({ pterodactylUrl: 'http://bad-insecure.local', pterodactylApiKey: 'ptlc_NewShouldNotSave' }),
    ).toThrow(/https/i);
    // Rejected patch leaves BOTH stored URL and previous key completely intact
    expect(secrets.getStatus().pterodactylUrl).toBe('https://panel.incloudgame.ru');
    expect(secrets.getResolved().pterodactylApiKey).toBe('ptlc_MockPanelKey12345');
    expect(client).toBeDefined();
  });
});

describe('HeroVideoUpscaler math & adaptive RCAS tuning', () => {
  it('computes exact object-cover center UV crop for narrower, wider, and matching aspect ratios', () => {
    // Typical launcher hero pane (~900x660, aspect 1.36) displaying 16:9 (1920x1080)
    const narrow = computeCoverUvTransform(1920, 1080, 900, 660);
    expect(narrow.uvScaleY).toBe(1);
    expect(narrow.uvOffsetY).toBe(0);
    expect(narrow.uvScaleX).toBeCloseTo((900 / 660) / (1920 / 1080), 6);
    expect(narrow.uvOffsetX).toBeCloseTo((1 - narrow.uvScaleX) * 0.5, 6);
    expect(narrow.scaleRatio).toBeCloseTo(660 / 1080, 6);

    // Ultrawide pane (2560x900) displaying 16:9 (1024x576)
    const wide = computeCoverUvTransform(1024, 576, 2560, 900);
    expect(wide.uvScaleX).toBe(1);
    expect(wide.uvOffsetX).toBe(0);
    expect(wide.uvScaleY).toBeCloseTo((1024 / 576) / (2560 / 900), 6);
    expect(wide.uvOffsetY).toBeCloseTo((1 - wide.uvScaleY) * 0.5, 6);
    expect(wide.scaleRatio).toBeCloseTo(2560 / 1024, 6);

    // Exact 16:9 match has zero crop
    const exact = computeCoverUvTransform(1920, 1080, 1920, 1080);
    expect(exact).toEqual({
      uvScaleX: 1,
      uvScaleY: 1,
      uvOffsetX: 0,
      uvOffsetY: 0,
      scaleRatio: 1,
    });
  });

  it('caps backing-store pixel size while clamping DPR to [1, 2] and preserving aspect ratio', () => {
    // 2x Retina default hero pane stays native 1800x1320
    expect(computeCanvasBackingSize(900, 660, 2)).toEqual({ width: 1800, height: 1320 });
    // 3x DPR clamps to 2x
    expect(computeCanvasBackingSize(900, 660, 3)).toEqual({ width: 1800, height: 1320 });
    // 5K maximized window caps to <= 2560x1440 while preserving exact aspect ratio
    const capped = computeCanvasBackingSize(2200, 1400, 2);
    expect(capped.width).toBeLessThanOrEqual(2560);
    expect(capped.height).toBeLessThanOrEqual(1440);
    expect(capped.width / capped.height).toBeCloseTo(2200 / 1400, 2);
  });

  it('switches between EASU + dual-radius RCAS for upscaling and smooth downscale for high-res sources', () => {
    // Downscaling 1080p/4K into smaller 1x window
    const down = computeRcasParams(0.62);
    expect(down.useEasu).toBe(false);
    expect(down.medBlend).toBe(0);
    expect(down.sharpFine).toBeGreaterThan(0.2);
    expect(down.sharpFine).toBeLessThan(0.6);

    // Moderate upscaling (1080p -> Retina 1336p / 1440p)
    const mild = computeRcasParams(1.24);
    expect(mild.useEasu).toBe(true);
    expect(mild.medBlend).toBeGreaterThan(0);
    expect(mild.medBlend).toBeLessThan(0.3);

    // Heavy upscaling (e.g. 576p custom video -> 1080p/Retina)
    const heavy = computeRcasParams(2.2);
    expect(heavy.useEasu).toBe(true);
    expect(heavy.medBlend).toBe(1);
    expect(heavy.medStepPx).toBeGreaterThan(1.8);
    expect(heavy.sharpMed).toBeGreaterThan(0.5);
  });

  it('computes C2-continuous Uniform Cubic B-Spline weights summing to 1 with exact boundary handoff', () => {
    for (const t of [0, 0.2, 0.5, 0.75, 1]) {
      const w = computeCubicBSplineWeights(t);
      expect(w.every((v) => v >= 0)).toBe(true);
      expect(w[0] + w[1] + w[2] + w[3]).toBeCloseTo(1, 6);
    }
    // Exact boundary continuity: B(1) on [f0, f1, f2, f3] === B(0) on [f1, f2, f3, f4]
    const wEnd = computeCubicBSplineWeights(1);
    const wStart = computeCubicBSplineWeights(0);
    expect(wEnd[0]).toBeCloseTo(0, 6);
    expect(wEnd[1]).toBeCloseTo(wStart[0], 6);
    expect(wEnd[2]).toBeCloseTo(wStart[1], 6);
    expect(wEnd[3]).toBeCloseTo(wStart[2], 6);
    expect(wStart[3]).toBeCloseTo(0, 6);
  });

  it('keeps PLL displayPos monotonically smooth inside [-1, +1] despite ±12ms vfc arrival jitter', () => {
    const pll: PllClockState = { displayPos: 0, initialized: false };
    const frameDur = 1 / 24;
    const vsyncDt = 1 / 120; // 120 Hz ProMotion (5 display frames per 24fps frame)
    let pushCount = 1;
    let lastPushTime = 0;
    let prevPos: number | null = null;
    const jitterPattern = [0.0, 0.011, -0.009, 0.012, -0.01, 0.004]; // ±12ms vfc jitter

    for (let step = 0; step < 30; step++) {
      const now = step * vsyncDt;
      const expectedPushIdx = Math.floor(now / frameDur) + 1;
      const jitteredThreshold = (pushCount) * frameDur + jitterPattern[pushCount % jitterPattern.length];
      if (now >= jitteredThreshold && expectedPushIdx >= pushCount) {
        pushCount++;
        lastPushTime = now;
      }
      const rel = stepPllDisplayPos(pll, vsyncDt, pushCount, Math.max(0, now - lastPushTime), frameDur);
      expect(rel).toBeGreaterThanOrEqual(-1);
      expect(rel).toBeLessThanOrEqual(1);
      if (prevPos !== null) {
        const dPos = pll.displayPos - prevPos;
        // Every 120Hz VSync advances smoothly near 0.20 frames with zero stalls or backward jumps
        expect(dPos).toBeGreaterThan(0.15);
        expect(dPos).toBeLessThan(0.25);
      }
      prevPos = pll.displayPos;
    }
  });
});
