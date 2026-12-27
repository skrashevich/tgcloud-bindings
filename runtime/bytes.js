// Portable across Node, restricted JS contexts and Telegram V8 (no atob/btoa).
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes) {
  const chunks = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2];
    chunk += alphabet[n >> 18] + alphabet[n >> 12 & 63] +
      (i + 1 < bytes.length ? alphabet[n >> 6 & 63] : '=') +
      (i + 2 < bytes.length ? alphabet[n & 63] : '=');
    if (chunk.length === 8192) {
      chunks.push(chunk);
      chunk = '';
    }
  }
  return chunks.join('') + chunk;
}

export function fromBase64(data) {
  if (typeof data !== 'string' || data.length % 4 !== 0 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(data)) {
    throw new Error('Expected padded base64 file data');
  }
  const bytes = new Uint8Array(data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0));
  for (let i = 0, pos = 0; i < data.length; i += 4) {
    const n = alphabet.indexOf(data[i]) << 18 | alphabet.indexOf(data[i + 1]) << 12 |
      (data[i + 2] === '=' ? 0 : alphabet.indexOf(data[i + 2]) << 6) |
      (data[i + 3] === '=' ? 0 : alphabet.indexOf(data[i + 3]));
    bytes[pos++] = n >> 16;
    if (pos < bytes.length) bytes[pos++] = n >> 8;
    if (pos < bytes.length) bytes[pos++] = n;
  }
  return bytes;
}

export function utf8(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text);
  const encoded = encodeURIComponent(text);
  const bytes = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(encoded.charCodeAt(i));
  }
  return new Uint8Array(bytes);
}

export function textFromBytes(bytes) {
  if (typeof TextDecoder === 'function') return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  let encoded = '';
  for (const byte of bytes) encoded += '%' + byte.toString(16).padStart(2, '0');
  return decodeURIComponent(encoded);
}

// Keep the original decimal digits for SDKs limited to JS Number. This function
// is also embedded in the interpreter, where JSON.parse may lack context.source.
export function parseWire(text) {
  if (!/\d{16}/.test(text)) return JSON.parse(text);
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token => /^-?\d{16,}$/.test(token) && !Number.isSafeInteger(Number(token)) ? '"' + token + '"' : token));
}
