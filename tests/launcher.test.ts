import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import net from 'net';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
  computePackDiff,
  ManifestService,
  validatePackManifest,
} from '../src/main/sync/manifest';
import { PackSyncer } from '../src/main/sync/pack-syncer';
import { TokenStore, type SecretCipher } from '../src/main/auth/token-store';
import { ElyAuthService } from '../src/main/auth/ely-yggdrasil';
import { Ed25519LauncherUpdater, currentPlatformKey } from '../src/main/updater/ed25519-updater';
import { pingMinecraftServer } from '../src/main/network/server-ping';
import { diagnoseMinecraftCrash } from '../src/main/orchestrator';
import { buildAuthlibJvmArgs } from '../src/main/runtime/xmcl-engine';
import { ELY_BY, isVoiceBridgeAllowedAccount } from '../src/shared/constants';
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

function mkTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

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
      sock.once('data', () => sock.write(packet));
    });
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    const port = (tcp.address() as net.AddressInfo).port;

    const ping = await pingMinecraftServer('127.0.0.1', port, 3000);
    await new Promise<void>((resolve) => tcp.close(() => resolve()));

    expect(ping.online).toBe(true);
    expect(ping.playersOnline).toBe(3);
    expect(ping.playersMax).toBe(25);
    expect(ping.playersSample?.map((p) => p.name)).toEqual(['winxcy', 't0nuki']);
    expect(ping.motd).toBe('СРЕДИЗЕМЬЕ');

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
});
