import { cbc } from '@noble/ciphers/aes';
import { fromBase64, toBase64 } from './bytes.js';

export function aesCBC(operation, { key, iv, data, padding }) {
  const secret = fromBase64(key);
  try {
    if (secret.length !== 32 || !['encrypt', 'decrypt'].includes(operation)) throw new Error();
    const cipher = cbc(secret, fromBase64(iv), { disablePadding: !padding });
    return toBase64(cipher[operation](fromBase64(data)));
  } catch {
    return false;
  } finally {
    secret.fill(0);
  }
}
