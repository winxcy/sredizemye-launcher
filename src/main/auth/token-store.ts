import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { AccountProfile } from '../../shared/types';
import { renameSyncWithRetry } from '../sync/mirror-net';

export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(blob: Buffer): string;
}

export interface StoredAccountMeta {
  clientToken: string;
  generation: number;
  account: AccountProfile | null;
}

interface EncryptedSessionEnvelope {
  uuid: string;
  generation: number;
  accessToken: string;
}

export class TokenStore {
  private metaPath: string;
  private secretPath: string;
  private memorySession: EncryptedSessionEnvelope | null = null;

  constructor(
    stateDir: string,
    private cipher: SecretCipher,
  ) {
    fs.mkdirSync(stateDir, { recursive: true });
    this.metaPath = path.join(stateDir, 'account-meta.json');
    this.secretPath = path.join(stateDir, 'session.enc');
  }

  getMeta(): StoredAccountMeta {
    try {
      if (fs.existsSync(this.metaPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.metaPath, 'utf8')) as Partial<StoredAccountMeta>;
        if (parsed.clientToken) {
          return {
            clientToken: parsed.clientToken,
            generation: typeof parsed.generation === 'number' ? parsed.generation : 1,
            account: parsed.account ?? null,
          };
        }
      }
    } catch {
      // regenerate clean meta
    }
    const fresh: StoredAccountMeta = {
      clientToken: crypto.randomUUID(),
      generation: 1,
      account: null,
    };
    this.saveMeta(fresh);
    return fresh;
  }

  private saveMeta(meta: StoredAccountMeta): void {
    const tmp = `${this.metaPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
    renameSyncWithRetry(tmp, this.metaPath);
  }

  private removeSecretFile(): void {
    try {
      if (fs.existsSync(this.secretPath)) fs.unlinkSync(this.secretPath);
    } catch {
      // ignore
    }
  }

  /**
   * Persist a newly logged-in account (incrementing generation so stale tokens or async writes
   * from a previous account can never cross-pair). Always removes old ciphertext if encryption fails.
   */
  saveNewAccount(account: AccountProfile, accessToken?: string): { persistedToken: boolean; generation: number } {
    const prev = this.getMeta();
    const nextGen = prev.generation + 1;

    let persistedToken = false;
    if (accessToken !== undefined) {
      const envelope: EncryptedSessionEnvelope = {
        uuid: account.uuid,
        generation: nextGen,
        accessToken,
      };
      this.memorySession = envelope;
      if (this.cipher.isAvailable()) {
        try {
          const encrypted = this.cipher.encrypt(JSON.stringify(envelope));
          const tmp = `${this.secretPath}.tmp-${process.pid}`;
          fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
          renameSyncWithRetry(tmp, this.secretPath);
          persistedToken = true;
        } catch {
          // Keychain write failed -> remove any previous user's ciphertext!
          this.removeSecretFile();
          persistedToken = false;
        }
      } else {
        this.removeSecretFile();
      }
    } else {
      this.memorySession = null;
      this.removeSecretFile();
    }

    this.saveMeta({
      clientToken: prev.clientToken,
      generation: nextGen,
      account,
    });
    return { persistedToken, generation: nextGen };
  }

  /**
   * Update non-auth metadata (e.g. skinHash/lastValidatedAt) ONLY if the account generation
   * still matches — prevents an in-flight async skin fetch from resurrecting a logged-out account!
   */
  updateAccountMetaIfGenerationMatches(
    expectedGeneration: number,
    account: AccountProfile,
    rotatedAccessToken?: string,
  ): boolean {
    const cur = this.getMeta();
    if (cur.generation !== expectedGeneration || !cur.account || cur.account.uuid !== account.uuid) {
      return false;
    }

    if (rotatedAccessToken !== undefined) {
      const envelope: EncryptedSessionEnvelope = {
        uuid: account.uuid,
        generation: cur.generation,
        accessToken: rotatedAccessToken,
      };
      this.memorySession = envelope;
      if (this.cipher.isAvailable()) {
        try {
          const encrypted = this.cipher.encrypt(JSON.stringify(envelope));
          const tmp = `${this.secretPath}.tmp-${process.pid}`;
          fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
          renameSyncWithRetry(tmp, this.secretPath);
        } catch {
          this.removeSecretFile();
        }
      } else {
        this.removeSecretFile();
      }
    }

    this.saveMeta({ ...cur, account });
    return true;
  }

  getAccessToken(): string | null {
    const cur = this.getMeta();
    if (!cur.account) return null;

    if (
      this.memorySession &&
      this.memorySession.uuid === cur.account.uuid &&
      this.memorySession.generation === cur.generation
    ) {
      return this.memorySession.accessToken;
    }

    if (!fs.existsSync(this.secretPath) || !this.cipher.isAvailable()) {
      return null;
    }
    try {
      const blob = fs.readFileSync(this.secretPath);
      const decoded = JSON.parse(this.cipher.decrypt(blob)) as Partial<EncryptedSessionEnvelope>;
      if (
        decoded.accessToken &&
        decoded.uuid === cur.account.uuid &&
        decoded.generation === cur.generation
      ) {
        this.memorySession = {
          uuid: decoded.uuid,
          generation: decoded.generation,
          accessToken: decoded.accessToken,
        };
        return decoded.accessToken;
      }
      // Mismatched account/generation ciphertext -> purge immediately
      this.removeSecretFile();
      return null;
    } catch {
      return null;
    }
  }

  clear(): void {
    const prev = this.getMeta();
    this.memorySession = null;
    this.removeSecretFile();
    this.saveMeta({
      clientToken: prev.clientToken,
      generation: prev.generation + 1,
      account: null,
    });
  }
}

export function createElectronSafeStorageCipher(): SecretCipher {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { safeStorage } = require('electron') as typeof import('electron');
  return {
    isAvailable: () => {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
        try {
          if (safeStorage.getSelectedStorageBackend() === 'basic_text') {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    },
    encrypt: (plain: string) => safeStorage.encryptString(plain),
    decrypt: (blob: Buffer) => safeStorage.decryptString(blob),
  };
}
