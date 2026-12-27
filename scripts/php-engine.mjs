import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { deflateRawSync, gunzipSync } from 'node:zlib';

let parts, inspect;

export function phpEngine() {
  return parts ??= Object.freeze(JSON.parse(gunzipSync(
    readFileSync(new URL('../vendor/php-wasm/engine.json.gz', import.meta.url)))));
}

// The CLI runs without --experimental-vm-modules. Inline the generated
// default-only modules in separate scopes for inspection and standalone use.
export function standaloneEngine(modules = phpEngine()) {
  function expression(source) {
    if (source.startsWith('export default ')) return source.slice(15, -1);
    if (!/export\{[\w$]+ as default\};\s*$/.test(source)) throw new Error('Invalid wasm2js module');
    return '(()=>{' + source.replace(/export\{([\w$]+) as default\};\s*$/, 'return $1;') + '})()';
  }
  return expression(modules['php-part-0'].replace(/import ([\w$]+) from"\.\/(php-part-\d+)\.js";/g,
    (_, variable, name) => 'const ' + variable + '=' + expression(modules[name]) + ';'));
}

// Only this fixed program runs during analysis. Project text is tokenized
// as data, never included, even if the project contains top-level effects.
export async function inspectPHP(files) {
  inspect ??= runInNewContext(standaloneEngine(), { console: { log() {}, error() {} }, WebAssembly: undefined },
    { filename: 'php-engine.js', contextCodeGeneration: { strings: false, wasm: false } });
  const check = `<?php
$errors = [];
foreach (json_decode(file_get_contents('/__tgcloud/input.json')) as $index => $file) {
    try { token_get_all(file_get_contents($file), TOKEN_PARSE); }
    catch (Throwable $e) { $errors[] = [$index, $e->getLine(), $e->getMessage()]; }
}
file_put_contents('/__tgcloud/result', json_encode([
    'errors' => $errors, 'version' => PHP_VERSION, 'intSize' => PHP_INT_SIZE, 'functions' => get_defined_functions()['internal'],
    'constants' => array_keys(get_defined_constants())
], JSON_THROW_ON_ERROR));`;
  const result = JSON.parse(await inspect([['/__tgcloud/start.php', check], ...files],
    JSON.stringify(files.map(([path]) => path))));
  if (result.intSize !== 8) throw new Error('Expected a PHP engine with signed 64-bit integers');
  return result;
}

// Only the SDK shipped with this repository is compiled into the image.
// No application paths, updates or host callbacks enter the preload VM.
let cached;
export async function preparedEngine(helpers) {
  const key = JSON.stringify(helpers);
  if (cached?.key === key) return cached.modules;
  // A fixed build clock keeps the image reproducible. Live requests use the host clock.
  const preload = runInNewContext(standaloneEngine(), {
    console: { log() {}, error() {} }, WebAssembly: undefined,
    Date: class extends Date { static now() { return 1609459200000; } },
  }, { codeGeneration: { strings: false, wasm: false } });
  const start = '<?php ' + helpers.map(({ path }) => "require '" + path + "';").join(' ')
    + " file_put_contents('/__tgcloud/ready', '1');";
  const { bytes } = await preload([
    ['/__tgcloud/start.php', start], ...helpers.map(({ path, source }) => [path, source]),
  ], '{}', undefined, true);
  // Omit the unused C stack from both the inflated image and each copy.
  let gap = 0, skip = 0, zeros = 0;
  for (let i = 0; i < bytes.length; i++) {
    zeros = bytes[i] ? 0 : zeros + 1;
    if (zeros > skip) {
      skip = zeros;
      gap = i + 1 - zeros;
    }
  }
  const compact = Buffer.concat([bytes.subarray(0, gap), bytes.subarray(gap + skip)]);
  const packed = deflateRawSync(compact, { level: 9 }).toString('base64');
  const { runtime, dataCount, ...modules } = phpEngine();
  modules['php-part-0'] = runtime;
  const length = Math.ceil(packed.length / dataCount);
  for (let i = 0; i < dataCount; i++) {
    const piece = packed.slice(i * length, (i + 1) * length);
    const data = i ? [piece] : [compact.length, gap, skip, piece];
    modules['php-part-' + (i + 1)] = 'export default ' + JSON.stringify(data) + ';';
  }
  cached = { key, modules: Object.freeze(modules) };
  return cached.modules;
}
