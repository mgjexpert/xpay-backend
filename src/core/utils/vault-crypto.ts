/*
 * Vault credential cryptography + API redaction.
 *
 * Gateway vault credentials (provider secret keys, webhook secrets)
 * are stored as AES-256-GCM ciphertext (see src/utils/encryption.ts).
 * They are decrypted ONLY inside the payment engine — never serialized
 * back to an API consumer.
 */

import { encryptData, decryptData } from '../../utils/encryption';

export interface VaultCredentials {
  secretKey?: string;
  publicKey?: string;
  webhookSecret?: string;
  [key: string]: unknown;
}

/** Encrypts a credentials object into the `iv:cipher:authTag` envelope. */
export function encryptCredentials(credentials: VaultCredentials): string {
  return encryptData(JSON.stringify(credentials ?? {}));
}

/** Decrypts a vault cipher back into a credentials object. */
export function decryptCredentials(cipher: string): VaultCredentials {
  try {
    return JSON.parse(decryptData(cipher)) as VaultCredentials;
  } catch {
    throw new Error('Falha ao desencriptar credenciais do vault.');
  }
}

/** Best-effort decrypt used by read paths that must never crash on a bad row. */
export function tryDecryptCredentials(cipher: string | null | undefined): VaultCredentials {
  if (!cipher) return {};
  try {
    return decryptCredentials(cipher);
  } catch {
    return {};
  }
}

/**
 * Shape returned by the Gateway Vault API. Credentials are never
 * included — the response only confirms that they exist.
 */
export function redactVault(vault: {
  id: string;
  merchantId: string;
  storeId: string | null;
  provider: string;
  credentialsCipher: string;
  isActive: boolean;
  createdAt: Date;
}): Record<string, unknown> {
  return {
    id: vault.id,
    merchantId: vault.merchantId,
    storeId: vault.storeId,
    provider: vault.provider,
    hasCredentials: Boolean(vault.credentialsCipher),
    isActive: vault.isActive,
    createdAt: vault.createdAt
  };
}
