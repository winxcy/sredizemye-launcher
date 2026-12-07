import fs from 'fs';
import path from 'path';
import type { LauncherPlatformArtifact, LauncherReleaseManifest } from '../src/shared/types';
import { canonicalJson, sha256File, signEd25519, verifyEd25519 } from '../src/shared/crypto';

async function main(): Promise<void> {
  const [version, artifactsDir, outDir] = process.argv.slice(2);
  if (!version || !artifactsDir || !outDir) {
    console.error('Usage: tsx tools/sign-launcher-release.ts <version> <artifactsDir> <outDir>');
    process.exit(1);
  }

  const baseUrl = (process.env.RELEASE_BASE_URL || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('RELEASE_BASE_URL env variable is required');
  }

  const platforms: Record<string, LauncherPlatformArtifact> = {};
  const entries = fs.readdirSync(artifactsDir).sort();

  for (const file of entries) {
    const abs = path.join(artifactsDir, file);
    if (!fs.statSync(abs).isFile()) continue;

    // Strict OS + architecture matching (supported targets: win32-x64 and darwin-arm64)
    if (file.endsWith('.exe') && /(?:win.*x64|x64.*win)/i.test(file)) {
      if (platforms['win32-x64']) throw new Error('Multiple win32-x64 installers found');
      platforms['win32-x64'] = {
        url: `${baseUrl}/${encodeURIComponent(file)}`,
        size: fs.statSync(abs).size,
        sha256: await sha256File(abs),
        installerType: 'nsis',
      };
    } else if (file.endsWith('.dmg') && /(?:(?:mac|darwin).*arm64|arm64.*(?:mac|darwin))/i.test(file)) {
      if (platforms['darwin-arm64']) throw new Error('Multiple darwin-arm64 installers found');
      platforms['darwin-arm64'] = {
        url: `${baseUrl}/${encodeURIComponent(file)}`,
        size: fs.statSync(abs).size,
        sha256: await sha256File(abs),
        installerType: 'dmg',
      };
    } else if (file.endsWith('.exe') || file.endsWith('.dmg')) {
      console.warn(`⚠ Пропущен артефакт с неподдерживаемой платформой/архитектурой: ${file}`);
    }
  }

  if (Object.keys(platforms).length === 0) {
    throw new Error('No supported installer artifacts found (win-x64 .exe or mac-arm64 .dmg)');
  }

  const cleanVersion = version.replace(/^v/, '');
  const notes = process.env.RELEASE_NOTES?.trim() || `Обновление лаунчера СРЕДИЗЕМЬЕ v${cleanVersion}`;

  const manifest: LauncherReleaseManifest = {
    schema: 1,
    version: cleanVersion,
    publishedAt: new Date().toISOString(),
    notes,
    platforms,
  };

  const privKey =
    process.env.LAUNCHER_SIGNING_PRIVATE_KEY?.trim() ||
    (fs.existsSync(path.join(process.cwd(), 'keys', 'launcher.private.pem'))
      ? fs.readFileSync(path.join(process.cwd(), 'keys', 'launcher.private.pem'), 'utf8')
      : null);

  if (!privKey) {
    throw new Error('LAUNCHER_SIGNING_PRIVATE_KEY not found!');
  }

  // Fail closed: require pack/public-keys.json to self-verify signature BEFORE emitting output!
  const pubKeysPath = path.join(process.cwd(), 'pack', 'public-keys.json');
  if (!fs.existsSync(pubKeysPath)) {
    throw new Error(`Fail-closed: ${pubKeysPath} not found — cannot self-verify launcher release signature!`);
  }
  const pubKeys = JSON.parse(fs.readFileSync(pubKeysPath, 'utf8')) as { launcherPublicKeyPem?: string };
  if (!pubKeys.launcherPublicKeyPem) {
    throw new Error('Fail-closed: launcherPublicKeyPem missing from pack/public-keys.json!');
  }

  const jsonText = JSON.stringify(manifest, null, 2);
  const sig = signEd25519(canonicalJson(manifest), privKey);
  if (!verifyEd25519(canonicalJson(JSON.parse(jsonText)), sig, pubKeys.launcherPublicKeyPem)) {
    throw new Error('Self-verification failed: LAUNCHER_SIGNING_PRIVATE_KEY does not match pack/public-keys.json!');
  }

  fs.mkdirSync(path.join(outDir, 'launcher'), { recursive: true });
  const jsonPath = path.join(outDir, 'launcher', 'latest.json');
  fs.writeFileSync(jsonPath, jsonText, 'utf8');
  fs.writeFileSync(`${jsonPath}.sig`, sig + '\n', 'utf8');
  console.log(`✓ Signed & verified launcher/latest.json v${cleanVersion} for: ${Object.keys(platforms).join(', ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
