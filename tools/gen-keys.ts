import fs from 'fs';
import path from 'path';
import { generateEd25519KeyPair } from '../src/shared/crypto';

const root = process.cwd();
const keysDir = path.join(root, 'keys');
const pubKeysPath = path.join(root, 'pack', 'public-keys.json');

fs.mkdirSync(keysDir, { recursive: true });
fs.mkdirSync(path.dirname(pubKeysPath), { recursive: true });

const packPrivPath = path.join(keysDir, 'pack.private.pem');
const launcherPrivPath = path.join(keysDir, 'launcher.private.pem');

if (fs.existsSync(packPrivPath) && fs.existsSync(launcherPrivPath) && !process.argv.includes('--force')) {
  console.log('Ключи Ed25519 уже существуют в keys/. Используйте --force для перегенерации.');
  process.exit(0);
}

const packKeys = generateEd25519KeyPair();
const launcherKeys = generateEd25519KeyPair();

fs.writeFileSync(packPrivPath, packKeys.privateKeyPem, { mode: 0o600 });
fs.writeFileSync(launcherPrivPath, launcherKeys.privateKeyPem, { mode: 0o600 });

fs.writeFileSync(
  pubKeysPath,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      packPublicKeyPem: packKeys.publicKeyPem,
      launcherPublicKeyPem: launcherKeys.publicKeyPem,
    },
    null,
    2,
  ),
  'utf8',
);

console.log('✓ Сгенерированы Ed25519 ключи:');
console.log('  - Приватный ключ сборок (НЕ коммитить!):', packPrivPath);
console.log('  - Приватный ключ релизов лаунчера (НЕ коммитить!):', launcherPrivPath);
console.log('  - Публичные ключи (вшиваются в лаунчер):', pubKeysPath);
console.log('\nДобавьте содержимое приватных ключей в GitHub Secrets:');
console.log('  PACK_SIGNING_PRIVATE_KEY     <- содержимое keys/pack.private.pem');
console.log('  LAUNCHER_SIGNING_PRIVATE_KEY <- содержимое keys/launcher.private.pem');
