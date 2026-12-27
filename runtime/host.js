import { aesCBC } from './crypto.js';
import { createFiles, convertFiles } from './files.js';
import { fromBase64, toBase64, utf8 } from './bytes.js';
import { sqlite } from './sqlite.js';

async function binaryBody(response) {
  if (typeof response.arrayBuffer === 'function') return new Uint8Array(await response.arrayBuffer());
  if (typeof response.body?.bytes === 'function') return response.body.bytes();
  if (!response.body) return new Uint8Array();
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    const bytes = typeof chunk === 'string' ? utf8(chunk) : chunk;
    chunks.push(bytes);
    length += bytes.length;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function request(sdk, url, options, convert) {
  const { method, headers = {}, body, bodyBase64, json, form, redirect, responseType = 'text' } = options;
  if (!['json', 'text', 'base64'].includes(responseType)) throw new Error('Unsupported responseType');
  if ([body, bodyBase64, json, form].filter(v => v !== undefined).length > 1 ||
      (body !== undefined && typeof body !== 'string')) {
    throw new Error('Specify only one of body, bodyBase64, json or form');
  }
  if (!/^https?:\/\//i.test(url)) throw new Error('Expected an HTTP(S) URL');
  const init = { headers: { ...headers } };
  if (method) init.method = method;
  if (redirect !== undefined) {
    if (!['follow', 'manual', 'error'].includes(redirect)) throw new Error('Invalid redirect mode');
    init.redirect = redirect;
  }
  if (body !== undefined) init.body = body;
  if (bodyBase64 !== undefined) init.body = fromBase64(bodyBase64);
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    if (!Object.keys(init.headers).some(key => key.toLowerCase() === 'content-type')) {
      init.headers['Content-Type'] = 'application/json';
    }
  }
  if (form !== undefined) {
    init.body = new sdk.FormData();
    for (const [name, field] of Object.entries(form)) {
      for (const item of Array.isArray(field) ? field : [field]) {
        init.body.append(name, item && typeof item === 'object' ? await convert(item) : String(item));
      }
    }
  }
  const timeout = options.timeoutMs;
  if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1)) throw new Error('Invalid timeout');
  const deadline = timeout && Date.now() + timeout;
  if (timeout && globalThis.AbortSignal?.timeout) init.signal = AbortSignal.timeout(timeout);
  const response = await sdk.fetch(url, init);
  const fields = Object.fromEntries(Array.from(response.headers.keys(), key => [key.toLowerCase(), response.headers.get(key)]));
  const headerValues = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, [value]]));
  const cookies = response.headers.getSetCookie?.();
  if (cookies?.length) headerValues['set-cookie'] = cookies;
  const result = {
    ok: response.ok, status: response.status, statusText: response.statusText,
    url: response.url, headers: fields, headerValues,
    body: responseType === 'json' ? await response.json() :
      responseType === 'base64' ? toBase64(await binaryBody(response)) : await response.text(),
  };
  if (deadline && Date.now() >= deadline) throw new Error('HTTP request timed out');
  return result;
}

export function validateAction(method, params) {
  if (typeof method !== 'string' || !/^[a-z][a-zA-Z0-9]*$/.test(method) ||
      Object.hasOwn(Object.prototype, method) || method === 'then' ||
      !params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Invalid Bot API action');
  }
}

// Direct SDK reads may have been rounded by V8 before reaching the bridge.
// Never certify those values as exact integers in the PHP or Go result.
function checkDatabaseNumbers(value, write) {
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new Error('Unsafe SQLite integer. Select decimal text or use a PHP PDO SELECT.' +
      (write ? ' The statement may already have committed.' : ''));
  }
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    for (const item of Object.values(value)) checkDatabaseNumbers(item, write);
  }
}

// Each call to createHost starts one invocation. Only the DB bridge is stable
// across invocations for Go's sql.Open pool.
export function createHost(sdk, assets = {}, dbHost) {
  const columns = new Map();
  const files = createFiles(assets, sdk.kv);
  const convert = value => convertFiles(value, files, sdk.InputFile);
  async function call(method, arg, options = {}) {
    try {
      if (typeof arg !== 'string' || !options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('Expected a string and a named parameter object');
      }
      let value;
      switch (method) {
        case 'tasks.enqueue': {
          const { input = {}, options: when = {} } = options;
          if (!/^[a-z_]\w*$/i.test(arg) || !input || typeof input !== 'object' || Array.isArray(input) ||
              !when || typeof when !== 'object' || Array.isArray(when) ||
              Object.keys(when).some(k => !['delay','at'].includes(k)) ||
              ('at' in when && 'delay' in when)) throw new Error('Invalid task request');
          if (Object.values(when).some(n => !Number.isSafeInteger(n) || n < 0) ||
              when.delay > 86400 || when.at > Math.floor(Date.now() / 1000) + 86400) {
            throw new Error('Invalid task time');
          }
          value = await sdk.tasks.enqueue(arg, input, when);
          break;
        }
        case 'secret.get': {
          if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(arg)) throw new Error('Invalid secret name');
          try { value = await sdk.kv.get('tgcloud:secret:' + arg, { consistent: true }); }
          catch { throw new Error('Secret storage unavailable'); }
          if (typeof value !== 'string' || !value) throw new Error('Secret unavailable');
          break;
        }
        case 'crypto.random': {
          if (!Number.isSafeInteger(options.length) || options.length < 1 || options.length > 65536 ||
              !globalThis.crypto?.getRandomValues) throw new Error('Secure randomness unavailable or invalid length');
          value = toBase64(globalThis.crypto.getRandomValues(new Uint8Array(options.length)));
          break;
        }
        case 'crypto.cbc': value = aesCBC(arg, options); break;
        case 'db.get': value = await sdk.db.get(arg, options); break;
        case 'db.all': value = await sdk.db.all(arg, options); break;
        case 'db.values': value = await sdk.db.values(arg, options); break;
        case 'db.run': columns.clear(); value = await sdk.db.run(arg, options); break;
        case 'sqlite.exec':
        case 'sqlite.query':
        case 'sqlite.execute': value = await sqlite(sdk.db, method, arg, options, columns); break;
        case 'fetch': value = await request(sdk, arg, options, convert); break;
        case 'api':
          validateAction(arg, options);
          if (arg === 'getFileContent' || arg === 'getFileStream') throw new Error('Use the file download helper');
          value = await sdk.api[arg](await convert(options));
          break;
        case 'file.download': value = toBase64(await sdk.api.getFileContent(arg)); break;
        case 'fs.read': case 'fs.write': case 'fs.stat': case 'fs.remove': case 'fs.list':
          value = await files(method, arg, options);
          break;
        default: throw new Error('Unsupported SDK operation');
      }
      if (method.startsWith('db.')) checkDatabaseNumbers(value, method === 'db.run');
      return { ok: true, value: value ?? null };
    } catch (error) {
      const message = String(error?.description ?? error?.message ?? error);
      const result = { ok: false, error: message };
      if (method === 'api' || method === 'file.download') {
        result.details = { method: error?.method ?? arg, code: error?.code ?? 0,
          description: message, parameters: error?.parameters ?? {} };
      }
      return result;
    }
  }
  call.databaseHost = dbHost ?? call;
  call.convertFiles = convert;
  return call;
}
