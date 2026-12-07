import fs from 'fs';
import path from 'path';
import http from 'http';
import net from 'net';
import { execSync } from 'child_process';
import { LauncherOrchestrator } from '../src/main/orchestrator';
import type { SecretCipher } from '../src/main/auth/token-store';
import { pingMinecraftServer } from '../src/main/network/server-ping';

const testCipher: SecretCipher = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(s, 'utf8'),
  decrypt: (b) => b.toString('utf8'),
};

async function main(): Promise<void> {
  const root = process.cwd();
  const workDir = path.join(root, '.test-workdir');
  const distPack = path.join(workDir, 'dist-pack');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const pubKeys = JSON.parse(fs.readFileSync(path.join(root, 'pack', 'public-keys.json'), 'utf8')) as {
    packPublicKeyPem: string;
    launcherPublicKeyPem: string;
  };

  // Clean isolated test workdir BEFORE generating ephemeral dist-pack inside it
  if (!process.argv.includes('--keep')) {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  fs.mkdirSync(workDir, { recursive: true });

  // Start local static HTTP server for ephemeral .test-workdir/dist-pack/
  const srv = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const safeRel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
    const abs = path.resolve(distPack, safeRel);
    if (!abs.startsWith(path.resolve(distPack)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': abs.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
    fs.createReadStream(abs).pipe(res);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as net.AddressInfo).port;
  const feedUrl = `http://127.0.0.1:${port}`;
  console.log(`[E2E] Local static feed started at ${feedUrl}`);

  // Publish into isolated .test-workdir/dist-pack with --dry-run-lock so repo working tree stays 100% clean
  execSync(`FEED_BASE_URL="${feedUrl}" npm run publish-pack -- --no-bump --dry-run-lock --out-dir "${distPack}"`, {
    cwd: root,
    stdio: 'inherit',
  });

  const orch = new LauncherOrchestrator({
    dataDir: workDir,
    appVersion: pkg.version,
    cipher: testCipher,
    packPublicKeyPem: pubKeys.packPublicKeyPem,
    launcherPublicKeyPem: pubKeys.launcherPublicKeyPem,
    defaultFeedOverride: [feedUrl],
  });

  // Use china/auto mirror mode for fast Shenzhen downloads
  orch.updateSettings({ mirrorMode: 'china', ramMb: 4096 });
  orch.loginOffline('SredizemyeTest');

  let lastLog = '';
  orch.onProgress((p) => {
    const line = `[STAGE:${p.stage}] ${p.percent}% ${p.message}${p.detail ? ' | ' + p.detail : ''}`;
    if (line !== lastLog) {
      console.log(line);
      lastLog = line;
    }
  });

  // 1. Live Server Ping check
  const livePing = await pingMinecraftServer('89.248.236.145', 27100, 6000);
  console.log('[E2E] Live InCloudGame ping:', JSON.stringify(livePing));

  // 2. Fetch signed pack bundle from local feed
  const bundle = await orch.manifestService.fetchPackBundle([feedUrl], 'aeronautics-s1');
  console.log(
    `[E2E] Verified signed pack: ${bundle.manifest.displayName} v${bundle.manifest.version} seq=${bundle.manifest.sequence} (${bundle.manifest.files.length} files)`,
  );

  // 3. Ensure Java 21 (strict ARM64 on Apple Silicon!)
  const java = await orch.javaManager.ensureJava(bundle.manifest.javaMajor, bundle.engineLock, {
    onProgress: (p) => console.log(`[JAVA] ${p.percent}% ${p.message} ${p.detail ?? ''}`),
  });
  console.log(`[E2E] Verified native Java: ${java.rawVersion} arch=${java.arch} path=${java.executable}`);
  if (process.platform === 'darwin' && process.arch === 'arm64' && java.arch !== 'arm64') {
    throw new Error(`FAIL: Apple Silicon picked non-arm64 Java (${java.arch})!`);
  }

  // 4. Cold-install Vanilla 1.21.1 + NeoForge 21.1.268 via @xmcl/installer v6
  const resolved = await orch.gameEngine.ensureMinecraftAndLoader(
    bundle.manifest.minecraft,
    bundle.manifest.loader,
    java.executable,
    {
      onProgress: (p) => {
        if (p.percent % 20 === 0 || p.stage === 'installing-loader') {
          console.log(`[XMCL] ${p.stage} ${p.percent}% ${p.message} ${p.detail ?? ''}`);
        }
      },
    },
  );
  console.log(`[E2E] Installed & resolved version ID: ${resolved.id}`);

  // 5. Sync all manifest client mods from Modrinth CDN + managed/seed-once configs
  const expectedModCount = bundle.manifest.files.filter((f) => f.path.startsWith('mods/')).length;
  const gameDir = orch.getInstanceGameDir(bundle.manifest.instanceId);
  const syncRes = await orch.syncer.sync(bundle.manifest, bundle.profileRef.manifestSha256, gameDir, {
    forceVerify: true,
    onProgress: (p) => {
      if (p.percent % 25 === 0 || p.percent >= 95) {
        console.log(`[SYNC] ${p.percent}% ${p.message} ${p.detail ?? ''}`);
      }
    },
  });
  console.log('[E2E] Sync result:', JSON.stringify(syncRes));

  const modJars = fs.readdirSync(path.join(gameDir, 'mods')).filter((f) => f.endsWith('.jar'));
  console.log(`[E2E] Verified ${modJars.length}/${expectedModCount} JARs in ${path.join(gameDir, 'mods')}`);
  if (modJars.length !== expectedModCount) {
    throw new Error(`Expected ${expectedModCount} mod jars, got ${modJars.length}`);
  }
  if (!fs.existsSync(path.join(gameDir, 'servers.dat'))) {
    throw new Error('Expected seed-once servers.dat to exist!');
  }

  // 6. Verify authlib-injector-1.2.8.jar download & SHA-256
  const authlibJar = await orch.gameEngine.ensureAuthlibInjector(bundle.engineLock);
  console.log('[E2E] Verified authlib-injector:', authlibJar);

  // 7. Live JVM launch check (boot Minecraft 1.21.1 + NeoForge 21.1.268 + 25 mods + authlib-injector!)
  console.log('[E2E] Launching real Minecraft 1.21.1 + NeoForge 21.1.268 JVM (up to 60s boot check)...');
  const gameLogs: string[] = [];
  const offLog = orch.logger.onLog((entry) => {
    if (entry.level === 'game') {
      gameLogs.push(entry.text);
      if (/authlib-injector|NeoForge|aeronautics|Create|Sable|Sodium|Sound engine|Created:|Loading \d+ mods|Backend library|ERROR|Exception/i.test(entry.text)) {
        console.log(`  [MC] ${entry.text.slice(0, 220)}`);
      }
    }
  });

  // Override manifest authMode to ely-online + ely account type just to verify -javaagent works on client too!
  const testManifest = { ...bundle.manifest, authMode: 'ely-online' as const };
  const testAccount = { ...orch.auth.getCurrentAccount()!, type: 'ely' as const };
  const prefetched = await orch.auth.refreshPrefetchedAuthlibMeta();

  let sawBootSuccess = false;
  let sawAuthlib = false;
  let sawModsLoaded = false;
  let exitCode: number | null = null;

  const proc = await orch.gameEngine.launchGame({
    manifest: testManifest,
    resolvedVersion: resolved,
    gameDir,
    javaPath: java.executable,
    ramMb: 4096,
    account: testAccount,
    accessToken: 'dummy_smoke_token',
    authlibJarPath: authlibJar,
    prefetchedElyMetaBase64: prefetched,
    onWindowReady: () => {
      sawBootSuccess = true;
    },
    onExit: ({ code }) => {
      exitCode = code;
    },
  });

  const bootDeadline = Date.now() + 75_000;
  while (Date.now() < bootDeadline && exitCode === null) {
    const joined = gameLogs.join('\n');
    if (joined.includes('[authlib-injector]')) sawAuthlib = true;
    if (/Loading \d+ mods|ModLauncher running|Create: Aeronautics|sable|create-aeronautics/i.test(joined)) {
      sawModsLoaded = true;
    }
    if (/Sound engine started|OpenAL initialized|Created: .*atlas|Backend library: LWJGL/i.test(joined)) {
      sawBootSuccess = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (exitCode === null) {
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 2000));
    if (proc.exitCode === null) proc.kill('SIGKILL');
  }
  offLog();

  console.log(`[E2E] Boot check: sawAuthlib=${sawAuthlib}, sawModsLoaded=${sawModsLoaded}, sawBootSuccess=${sawBootSuccess}, exitCode=${exitCode}`);
  if (!sawAuthlib || !sawModsLoaded || !sawBootSuccess) {
    console.error('--- LAST 40 MC LOG LINES ---');
    console.error(gameLogs.slice(-40).join('\n'));
    throw new Error(`Client boot check incomplete: sawAuthlib=${sawAuthlib}, sawModsLoaded=${sawModsLoaded}, sawBootSuccess=${sawBootSuccess}`);
  }

  // 8. TRUE OFFLINE-FIRST VERIFICATION: stop local feed server and re-run check + sync + loader verify!
  await new Promise<void>((r) => srv.close(() => r()));
  console.log('[E2E] Local feed server SHUT DOWN. Verifying 100% offline-first cached run...');

  const offlineBundle = await orch.manifestService.fetchPackBundle(['http://127.0.0.1:1'], 'aeronautics-s1', {
    allowCacheFallback: true,
  });
  if (!offlineBundle.fromCache) {
    throw new Error('Expected offlineBundle.fromCache === true!');
  }

  const offlineResolved = await orch.gameEngine.ensureMinecraftAndLoader(
    offlineBundle.manifest.minecraft,
    offlineBundle.manifest.loader,
    java.executable,
  );
  if (offlineResolved.id !== resolved.id) {
    throw new Error('Offline resolved version ID mismatch!');
  }

  const offlineSync = await orch.syncer.sync(
    offlineBundle.manifest,
    offlineBundle.profileRef.manifestSha256,
    gameDir,
    { forceVerify: true },
  );
  if (offlineSync.downloadedFiles !== 0) {
    throw new Error(`Expected 0 downloaded files in offline cache mode, got ${offlineSync.downloadedFiles}`);
  }

  console.log(`\n✅ ALL LIVE E2E CHECKS PASSED 100% (Java ARM64 + NeoForge ${bundle.manifest.loader.version} + ${expectedModCount} Modrinth JARs + authlib-injector + Offline-First Cache)!`);
}

main().catch((err) => {
  console.error('\n❌ E2E FAILED:', err);
  process.exit(1);
});
