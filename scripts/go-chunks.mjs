import { parse } from 'acorn';
import { analyze } from 'eslint-scope';
import { transform } from 'esbuild';

// GopherJS 1.21 emits one initialization statement per Go package. Keep the
// prelude, runtime and bootstrap in the entry file. Move whole packages only.
const budget = 800 * 1024;
export const moduleLimit = 1024 * 1024;

export async function splitPackages(compiled) {
  const end = compiled.lastIndexOf('\n$callForAllPackages("$finishSetup")');
  const starts = Array.from(compiled.matchAll(/^\$packages\["[^"\n]+"\]=\(function\(\)/gm), match => match.index);
  if (end < 0 || starts.length === 0 || end < starts.at(-1)) {
    throw new Error('Cannot identify package boundaries in the GopherJS output');
  }
  const groups = [];
  let start = 0;
  for (const [i, offset] of starts.entries()) {
    const next = starts[i + 1] ?? end;
    if (Buffer.byteLength(compiled.slice(start, next)) <= budget) continue;
    if (start) groups.push(compiled.slice(start, offset));
    start = offset;
  }
  if (!start) throw new Error('Cannot split the GopherJS output at a package boundary');
  groups.push(compiled.slice(start, end));
  const prefix = compiled.slice(0, end - groups.reduce((n, group) => n + group.length, 0));
  const chunks = [];
  const imports = [];
  const init = [];
  for (const [i, group] of groups.entries()) {
    const name = 'go-part-' + (i + 1);
    const { code, accessors } = await makePart(group);
    if (Buffer.byteLength(code) + 64 > moduleLimit) {
      throw new Error('A single Go package exceeds Telegram’s module size limit');
    }
    chunks.push([name, code]);
    imports.push('import initPart' + i + ' from "./' + name + '.js";');
    init.push('initPart' + i + '({' + accessors + '});');
  }
  return { chunks, imports: imports.join('\n'), program: prefix + init.join('\n') + compiled.slice(end) };
}

async function makePart(source) {
  const config = { ecmaVersion: 2022, sourceType: 'module' };
  const ast = parse(source, { ...config, ranges: true });
  const scope = analyze(ast, config);
  const refs = scope.globalScope.through.filter(ref => ref.identifier.name.startsWith('$'));
  const names = new Set();
  const writes = new Set();
  const pieces = [];
  let previous = 0;
  for (const ref of refs.sort((a, b) => a.identifier.start - b.identifier.start)) {
    const { start, end, name } = ref.identifier;
    if (start < previous) continue;
    pieces.push(source.slice(previous, start));
    // Reads such as $curGoroutine and $mainPkg must observe the current
    // runtime value. Preserve the original receiver for unbound calls.
    const reference = 'goRuntime.' + name;
    pieces.push(source[end] === '(' ? '(0,' + reference + ')' : reference);
    names.add(name);
    if (ref.isWrite()) writes.add(name);
    previous = end;
  }
  pieces.push(source.slice(previous));
  const accessors = [];
  for (const name of names) {
    accessors.push('get ' + name + '(){return ' + name + '}');
    if (writes.has(name)) accessors.push('set ' + name + '(value){' + name + '=value}');
  }
  const part = 'export default function (goRuntime){' + pieces.join('') + '}';
  const { code } = await transform(part, { minify: true, format: 'esm' });
  return { code, accessors: accessors.join(',') };
}
