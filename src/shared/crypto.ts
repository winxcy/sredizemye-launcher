import crypto from 'crypto';
import fs from 'fs';

/**
 * Deterministic canonical JSON serialization (sorted object keys recursively)
 * so Ed25519 signatures over JSON payloads are 100% reproducible.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
}

export function generateEd25519KeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export function signEd25519(payload: Buffer | string, privateKeyPem: string): string {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const sig = crypto.sign(null, data, privateKeyPem);
  return sig.toString('base64');
}

export function verifyEd25519(
  payload: Buffer | string,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
    const sig = Buffer.from(signatureBase64.trim(), 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(null, data, publicKeyPem, sig);
  } catch {
    return false;
  }
}

export function sha256Buffer(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha1Buffer(data: Buffer | string): string {
  return crypto.createHash('sha1').update(data).digest('hex');
}

export async function sha256File(filePath: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { signal });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function sha1File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Compute standard Minecraft offline UUID (Version 3 MD5 UUID of "OfflinePlayer:<name>").
 */
export function offlineUuid(username: string): string {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30; // version 3
  md5[8] = (md5[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = md5.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function formatDashedUuid(raw: string): string {
  const clean = raw.replace(/-/g, '').toLowerCase();
  if (clean.length !== 32) return raw;
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
}
