import { fromBase64, toBase64 } from './bytes.js';

export function normalizeVirtualPath(input) {
  if (!input || /[\\\x00-\x1f]/.test(input) || input.includes('://')) throw new Error('Invalid virtual file path');
  const absolute = input.startsWith('/') || /^(assets|tmp|kv)(\/|$)/.test(input);
  const parts = (absolute ? input : 'tmp/' + input).split('/').filter(p => p && p !== '.');
  if (parts.includes('..') || (parts.length && !['tmp', 'kv', 'assets'].includes(parts[0]))) {
    throw new Error('Path outside /tmp, /assets or /kv');
  }
  if (parts[0] === 'kv' && parts.length > 1 && !/^[a-zA-Z0-9._/-]{1,115}$/.test(parts.slice(1).join('/'))) {
    throw new Error('Unsupported /kv path. Use up to 115 ASCII letters, digits or . _ - /');
  }
  return '/' + parts.join('/');
}

function size(data) {
  return data.length * 3 / 4 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

function stat(path, isDir, length) {
  return { name: path.split('/').pop() || '/', size: length, isDir, readOnly: path.startsWith('/assets') };
}

export function createFiles(assets, kv) {
  // Only assets are shared. Every invocation owns a new temporary filesystem.
  const tmp = new Map();
  const bundled = new Map(Object.entries(assets));
  const mounts = ['assets', 'kv', 'tmp'];
  return async function files(method, arg, options = {}) {
    const path = normalizeVirtualPath(arg);
    const persistent = path.startsWith('/kv/');
    const key = 'tgcloud:fs:' + path.slice(4);
    const memory = path.startsWith('/assets') ? bundled : tmp;
    if (path === '/' && method === 'fs.list') return mounts.map(name => stat('/' + name, true, 0));
    const mount = path === '/' || mounts.includes(path.slice(1));
    if (mount && method === 'fs.stat') return stat(path, true, 0);
    if (path === '/kv' && method === 'fs.list') throw new Error('Directory listing is unavailable for /kv');
    if (mount && method !== 'fs.list') throw new Error('Expected a virtual file, got a mount point');
    if (persistent && !kv) throw new Error('Telegram KV is unavailable');
    const children = new Map();
    if (!persistent) {
      for (const [name, data] of memory) {
        if (path.startsWith(name + '/')) throw new Error('Parent path is a file');
        if (!name.startsWith(path + '/')) continue;
        const rest = name.slice(path.length + 1);
        const dir = rest.includes('/');
        const child = rest.split('/')[0];
        children.set(child, stat(path + '/' + child, dir, dir ? 0 : size(data)));
      }
    }
    if (method === 'fs.list') {
      if (persistent) throw new Error('Directory listing is unavailable for /kv');
      if (!mount && !children.size) throw new Error('Directory does not exist');
      return [...children.keys()].sort().map(name => children.get(name));
    }
    if (children.size) {
      if (method === 'fs.stat') return stat(path, true, 0);
      throw new Error('Expected a file, got a directory');
    }
    if (method === 'fs.read' || method === 'fs.stat') {
      const data = persistent ? await kv.get(key) : memory.get(path);
      if (method === 'fs.stat') return data == null ? null : stat(path, false, size(data));
      if (data == null) throw new Error('Virtual file not found: ' + path);
      return data;
    }
    if (memory === bundled) throw new Error('Read-only asset: ' + path);
    if (method === 'fs.remove') return persistent ? kv.delete(key) : tmp.delete(path);
    if (method === 'fs.write') {
      const bytes = fromBase64(options.data);
      if (persistent) {
        if (options.append) throw new Error('Append is unavailable for /kv');
        if (options.data.length + 2 > 65536) throw new Error('Encoded file exceeds Telegram KV limit');
        await kv.set(key, options.data);
      } else if (options.append && tmp.has(path)) {
        const existing = fromBase64(tmp.get(path));
        const combined = new Uint8Array(existing.length + bytes.length);
        combined.set(existing);
        combined.set(bytes, existing.length);
        tmp.set(path, toBase64(combined));
      } else tmp.set(path, options.data);
      return bytes.length;
    }
    throw new Error('Unsupported virtual file operation');
  };
}

export async function convertFiles(value, files, InputFile) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return Promise.all(value.map(item => convertFiles(item, files, InputFile)));
  if (Object.hasOwn(value, '$tgFile')) {
    const file = value.$tgFile;
    if (!file || typeof file.name !== 'string' || !file.name || /[\x00-\x1f/\\]/.test(file.name) ||
        (file.path !== undefined) === (file.data !== undefined)) throw new Error('Invalid Telegram file descriptor');
    const data = file.path === undefined ? file.data : await files('fs.read', file.path);
    return new InputFile(fromBase64(data), file.name, file.type ? { type: file.type } : {});
  }
  const pairs = [];
  for (const [key, field] of Object.entries(value)) {
    pairs.push([key, await convertFiles(field, files, InputFile)]);
  }
  return Object.fromEntries(pairs);
}
