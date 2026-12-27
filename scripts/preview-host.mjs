// Fixtures are data. Never forward a missing fixture to an external service.
export function previewSDK({ api = {}, http = {}, files = {} } = {}, db) {
  function lookup(fixtures, name, category) {
    if (!Object.hasOwn(fixtures, name)) throw new Error('Missing ' + category + ' fixture. Supply --mock <file>.');
    return fixtures[name];
  }
  const kv = new Map();
  return {
    db: db ?? new Proxy({}, { get() { throw new Error('Use --sqlite <file> to preview database calls.'); } }),
    kv,
    tasks: {
      pending: [],
      enqueue(name, input, options) { this.pending.push({ name, input, options }); },
    },
    InputFile: class {
      constructor(bytes, filename, options) { Object.assign(this, { bytes, filename, ...options }); }
    },
    FormData: class {
      fields = [];
      append(name, value) { this.fields.push([name, value]); }
    },
    api: new Proxy({}, {
      get(_, method) {
        if (method === 'getFileContent') return id => Buffer.from(lookup(files, id, 'file'), 'base64');
        return () => structuredClone(lookup(api, method, 'API ' + method));
      },
    }),
    fetch(url, options) {
      const key = (options.method || 'GET').toUpperCase() + ' ' + url;
      const fixture = lookup(http, key, 'HTTP');
      const bytes = fixture.bodyBase64 !== undefined
        ? Buffer.from(fixture.bodyBase64, 'base64') : Buffer.from(fixture.body ?? '');
      const headers = new Headers();
      for (const [name, value] of Object.entries(fixture.headers ?? {})) {
        for (const field of [value].flat()) headers.append(name, field);
      }
      const status = fixture.status ?? 200;
      return {
        url: fixture.url ?? url, status, ok: status >= 200 && status < 300,
        headers, statusText: fixture.statusText ?? '',
        text: () => bytes.toString(), json: () => JSON.parse(bytes.toString()), arrayBuffer: () => bytes,
      };
    },
  };
}
