import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { transform } from 'esbuild';
import { moduleLimit, splitPackages } from './go-chunks.mjs';

const exec = promisify(execFile);
const compiler = 'github.com/gopherjs/gopherjs@v1.21.0';

export async function buildGo(sourceDir, tempDir, chunks) {
  const output = join(tempDir, 'gopherjs.js');
  const env = { ...process.env, GOTOOLCHAIN: 'go1.21.13' };
  delete env.GOPHERJS_GOROOT;
  const args = ['run'];
  if (process.platform === 'darwin') {
    // Go 1.21's internal linker does not add an LC_UUID on recent macOS.
    args.push('-ldflags=-linkmode=external');
    env.CGO_ENABLED = '1';
  }
  await exec('go', [
    ...args, compiler,
    'build', '-m', '-s=false', '-o', output, '.',
  ], { cwd: sourceDir, env });

  const { stdout } = await exec('go', ['env', '-json', 'GOROOT', 'GOMODCACHE'], {
    cwd: sourceDir, env,
  });
  const { GOROOT, GOMODCACHE } = JSON.parse(stdout);
  const [compiled, goLicense, gopherjsLicense] = await Promise.all([
    readFile(output, 'utf8'),
    readFile(join(GOROOT, 'LICENSE'), 'utf8'),
    readFile(join(GOMODCACHE, compiler, 'LICENSE'), 'utf8'),
  ]);

  const wrap = compiled => `const goModule = (() => {
  // Keep GopherJS stackTraceLimit writes off the host's Error constructor.
  const Error = globalThis.Error.bind(undefined);
  // Give GopherJS its own worker-like global and CommonJS export object.
  const self = Object.create(globalThis, {
    // Node exposes crypto through a getter which only accepts the actual global.
    crypto: { value: globalThis.crypto },
    fs: { value: undefined, writable: true },
    process: { value: undefined },
    require: { value: undefined },
  });
  const window = undefined;
  const module = { exports: {} };

  // GopherJS schedules its internal run queue with zero-delay timers.
  const setTimeout = (callback, delay = 0) => {
    if (delay !== 0) throw new Error('Go timers are unavailable on Telegram Serverless');
    const timer = { cancelled: false };
    Promise.resolve().then(() => {
      if (!timer.cancelled) callback();
    });
    return timer;
  };
  const clearTimeout = (timer) => { timer.cancelled = true; };

  // The GopherJS prelude uses this only for its stdout/stderr shim.
  const TextDecoder = globalThis.TextDecoder ?? class {
    decode(bytes) {
      let escaped = '';
      for (const byte of bytes) escaped += '%' + byte.toString(16).padStart(2, '0');
      try {
        return decodeURIComponent(escaped);
      } catch {
        return '\\uFFFD';
      }
    }
  };

${compiled}
  if (typeof module.exports.run !== 'function') {
    throw new Error('Go main must set js.Module.Get("exports").Set("run", handler)');
  }
  return module.exports;
})();

export function run(inputJSON, call) {
  if (goModule.sqliteDriverRegistered && typeof call === 'function') {
    const databaseHost = call.databaseHost ?? call;
    if (goModule.sqliteHost === undefined) {
      goModule.sqliteHost = databaseHost;
    } else if (goModule.sqliteHost !== databaseHost) {
      goModule.sqliteHostError = 'sqlite: sql.Open requires one stable SDK host per module. Use sqlite.Open(client) for invocation-specific clients.';
    }
  }
  return goModule.run(inputJSON, call);
}
`;
  const minify = source => transform(source, { minify: true, format: 'esm' }).then(result => result.code);
  const licenses = (goLicense.trim() + '\n\n' + gopherjsLicense.trim()).replaceAll('*/', '* /');
  const notices = '/* Go and GopherJS licenses\n\n' + licenses + '\n*/\n';
  let outputJS = notices + await minify(wrap(compiled));
  if (chunks && Buffer.byteLength(outputJS) + 64 > moduleLimit) {
    const split = await splitPackages(compiled);
    outputJS = notices + await minify(split.imports + '\n' + wrap(split.program));
    if (Buffer.byteLength(outputJS) + 64 > moduleLimit) throw new Error('Go entry exceeds Telegram module size limit');
    for (const [name, code] of split.chunks) chunks.set(name, code);
  }
  return outputJS;
}
