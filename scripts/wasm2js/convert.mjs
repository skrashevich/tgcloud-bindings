import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';
import { parseWire } from '../../runtime/bytes.js';
import { parse } from 'acorn';

// Binaryen 134 --emscripten output. Keep the interpreter's linear memory,
// table and mutable globals inside the factory rather than the ES module.
const code = read('php74.js', 'utf8');
const start = code.indexOf('// EMSCRIPTEN_START_FUNCS'), end = code.indexOf('// EMSCRIPTEN_END_FUNCS');
if (start < 1 || end <= start) throw new Error('Unexpected Binaryen format');
let head = code.slice(0, start), tail = code.slice(end);
const funcs = code.slice(start, end).replace(/^[ \t]+/gm, '');
const matches = [...funcs.matchAll(/^function ([\w$]+)\(/gm)];
const envVars = [...head.slice(head.indexOf('function asmFunc(')).matchAll(/^ var ([\w$]+) = /gm)].map(m => m[1]);
const keys = new Map();
function symbol(name) {
  if (!keys.has(name)) keys.set(name, 'x' + keys.size.toString(36));
  return keys.get(name);
}
const internal = new Set(matches.map(m => m[1]));
const bodyVars = new Set([...funcs.match(/wasm2js_[A-Za-z0-9_]+/g) ?? [], ...envVars,
  'FUNCTION_TABLE', '__wasm_memory_size', '__wasm_memory_grow']);
const words = /[a-zA-Z_$][a-zA-Z_$0-9]*/g;
const sub = n => internal.has(n) || bodyVars.has(n) ? 'ctx.' + symbol(n) : n;
const parts = {}, imports = [], installs = [];
let no = 0;
function part(src) {
  const id = 'p' + no++;
  imports.push('import ' + id + ' from "./php-part-' + no + '.js";');
  parts['php-part-' + no] = src;
  return id;
}
let values = [], size = 0;
function pack() {
  if (!values.length) return;
  part('export default ' + JSON.stringify(values) + ';');
  values = [];
  size = 0;
}
head = head.replace(/"([0-9a-z+/=]{64,})"/ig, (_, str) => {
  const refs = [];
  for (let i = 0; i < str.length; i += 850000) {
    const slice = str.slice(i, i + 850000);
    if (size + slice.length + 3 > 940000) pack();
    refs.push('p' + no + '[' + values.length + ']');
    values.push(slice);
    size += slice.length + 3;
  }
  return refs.join('+');
});
pack();

const minify = async body => (await transform(body, { format:'esm', target:'es2020', minify:true, legalComments:'none' })).code;
async function emit(items) {
  const src = await minify('export default function(ctx){' + items.join('\n') + '}');
  if (src.length > 1000000 && items.length > 1) {
    const split = items.length >> 1;
    await emit(items.slice(0,split));
    await emit(items.slice(split));
    return;
  }
  if (Buffer.byteLength(src) > 1048400) throw new Error('Oversize wasm2js function');
  installs.push(part(src) + '(ctx);');
}

// Keep the Zend C stack in generator frames. Only the private RPC rendezvous
// yields to the host. Ordinary calls delegate synchronously, with no promises
// or replay of PHP instructions, including indirect calls through the table.
const glueSource = read('php-7.4.33/php-web.js', 'utf8');
const asyncImports = new Set([...glueSource.matchAll(/@export \*\/ ([\w$]+): (?:invoke_\w+|tg_suspend)\b/g)].map(m => m[1]));
const suspended = new Set();
for (const [, name, key] of head.matchAll(/^ var (fimport\$\d+) = \w+\.([\w$]+);/gm)) {
  if (asyncImports.has(key)) suspended.add(name);
}
if (!glueSource.includes(': tg_suspend') || suspended.size !== asyncImports.size || !suspended.size) {
  throw new Error('Unrecognized Emscripten RPC imports');
}

// Propagate suspension backwards from RPC and indirect calls. Keep leaf
// helpers (especially memory and string operations) on the normal JS stack.
const callers = new Map();
const bodies = matches.map(([_, name], i) => {
  let source = funcs.slice(matches[i].index, matches[i + 1]?.index);
  const calls = [];
  function visit(node) {
    if (!node?.type) return;
    if (node.type === 'CallExpression') {
      const target = node.callee.name;
      if (node.callee.object?.name === 'FUNCTION_TABLE') suspended.add(name);
      else if (!target) throw new Error('Unrecognized indirect call in ' + name);
      else if (internal.has(target) || suspended.has(target)) {
        if (!callers.has(target)) callers.set(target, new Set());
        callers.get(target).add(name);
      }
      calls.push({ target, start: node.start, end: node.end, calleeEnd: node.callee.end });
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  }
  visit(parse(source, { ecmaVersion: 2020 }));
  return { name, source, calls };
});
for (const name of suspended) {
  for (const caller of callers.get(name) ?? []) suspended.add(caller);
}

function resumable({ name, source, calls }) {
  if (!suspended.has(name)) return source.replace(/^function [^(]+/, 'function').replace(words, sub);
  const edits = [];
  for (const { target, start, end, calleeEnd } of calls) {
    if (!target) edits.push([calleeEnd, '.call'], [calleeEnd + 1, 'ctx,']);
    if (!target || suspended.has(target)) edits.push([start, '(yield* '], [end, ')']);
  }
  let offset = 0, out = '';
  for (const [index, text] of edits.sort((a,b) => a[0] - b[0])) {
    out += source.slice(offset, index) + text;
    offset = index;
  }
  return (out + source.slice(offset)).replace(/^function [^(]+/, 'function*').replace(words, sub);
}
let group = [], length = 0;
for (const [i, m] of matches.entries()) {
  const f = resumable(bodies[i]).replace('{', '{const ctx=this;');
  group.push('ctx.' + symbol(m[1]) + '=' + f + ';');
  length += f.length;
  if (length > 1500000 || i === matches.length - 1) {
    await emit(group);
    group = [];
    length = 0;
  }
}
// Share the code and indirect table across requests. All direct calls are
// methods. Indirect calls pass the same receiver via .call(ctx, ...).
const slots = [];
tail = tail.replace(/ var FUNCTION_TABLE = Table\(\[([^\]]+)\]\);/, (_, entries) => {
  for (const name of entries.split(',').map(s => s.trim())) {
    if (name === 'null') { slots.push('null'); continue; }
    const key = symbol(name);
    if (internal.has(name) && suspended.has(name)) slots.push('ctx.' + key);
    else slots.push('function* (...args){return ' + (suspended.has(name) ? 'yield* ' : '') +
      'this.' + key + '(...args)}');
  }
  return 'var FUNCTION_TABLE = {get:i => table[i].bind(ctx)};';
});
if (!slots.length) throw new Error('Unexpected function table');
const bindings = [...bodyVars].filter(x => keys.has(x)).map(n =>
  symbol(n) + ':' + (n === 'FUNCTION_TABLE' ? 'table' : n)).join(',');
tail = tail.replace(/("[\w$]+": )(\$\d+)/g, '$1$2.bind(ctx)');
tail = tail.replace(words, n => internal.has(n) ? 'ctx.' + symbol(n) : n);

const asyncKeys = [...glueSource.matchAll(/Module\["(?:_tg_eval|dynCall_\w+)"\] = wasmExports\["(\w+)"\]/g)].map(m => m[1]);
const glue = glueSource.split("if (typeof exports === 'object' && typeof module === 'object')")[0]
  .replace(/performance\.now\(\)/g, 'Date.now()')
  .replace(/    (dynCall_\w+)\(index/g, '    return yield* $1(index')
  .replace(/function invoke_/g, 'function* invoke_')
  .replace(/(return )?getWasmTableEntry\(index\)\(/g, 'return yield* getWasmTableEntry(index)(')
  .replace(/function tg_suspend\(\) \{[^}]*\}/, 'function* tg_suspend(){yield "tgcloud"}')
  .replace('wasmMemory.grow(pages);', 'if(!growHeap(b,b.byteLength+65536*Math.floor(pages)))return false;')
  .replace(/new WebAssembly.RuntimeError/g, 'new Error');
const loader = parseWire.toString() + '\n' + read(new URL('./loader.js', import.meta.url), 'utf8').replace('EVAL_KEY', JSON.stringify(asyncKeys));
const prefix = imports.join('\n') + '\nconst ctx={};' + installs.join('\n') + '\nconst methods=ctx,table=[' + slots.join(',') + '];\n';
const body = '\nconst ctx={__proto__:methods,' + bindings + '};\n' + tail +
  '\nconst document={},location={pathname:"/"};\n' + glue + '\n' + loader;
parts['php-part-0'] = await minify(prefix + head + body.replace('BOOT_IMAGE', 'null'));

// The deployment replaces Binaryen's data segments with the prepared heap.
// Keep the full initialization path only in the build tool.
const inflate = await build({
  stdin: { contents: "export { inflateSync } from 'fflate'", resolveDir: fileURLToPath(new URL('../../', import.meta.url)) },
  bundle: true, write: false, format: 'iife', globalName: 'codec', platform: 'browser', minify: true,
});
const dataCount = imports.length - installs.length;
const runtimeHead = head.replace(/function initActiveSegments\(imports\) \{[\s\S]*?\n\}/, 'DECODE_IMAGE');
const decode = `
function unpack() {
  const [size, gap, skip, first] = p0;
  const encoded = first ${Array.from({ length: dataCount - 1 }, (_, i) => '+ p' + (i + 1) + '[0]').join(' ')};
  const packed = new Uint8Array(encoded.length * 3 / 4 - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0));
  base64DecodeToExistingUint8Array(packed, 0, encoded);
  const bytes = codec.inflateSync(packed, {out:new Uint8Array(size)});
  return { head: bytes.subarray(0, gap), tail: bytes.subarray(gap), offset: gap + skip };
}
`;
parts.dataCount = dataCount;
parts.runtime = await minify(prefix + inflate.outputFiles[0].text
  + runtimeHead.replace('DECODE_IMAGE', () => decode)
  + body.replace('initActiveSegments(imports);', 'memory.image = image ??= unpack();')
    .replace('BOOT_IMAGE', 'memory.image'));
console.log({ functions: matches.length, modules: no+1, bytes: JSON.stringify(parts).length,
  max: Math.max(...Object.values(parts).map(s => s.length ?? 0)), generators: suspended.size - asyncImports.size });
write('engine.json.gz', gzipSync(JSON.stringify(parts), { level: 9 }));
