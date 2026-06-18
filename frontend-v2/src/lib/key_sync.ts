import { api } from '@/lib/api';
import { KeyManager } from './key_manager';

export async function syncEncryptionPublicKey(): Promise<string | null> {
  const keyPair = await KeyManager.getKeyPair();
  if (!keyPair?.privateKey) return null;
  if (!keyPair.publicKey) throw new Error('Local encryption key is incomplete');

  const publicKey = await KeyManager.exportPublicKey(keyPair.publicKey);
  await api.post('/api/user/encryption-key', { public_key: publicKey });
  return publicKey;
}
