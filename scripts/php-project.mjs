import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import PhpParser from 'php-parser';
import { inspectPHP } from './php-engine.mjs';
import { readConfig } from './project.mjs';

const unavailable = Symbol('not a static PHP value');
const includeKinds = new Set(['include']);

function inside(root, path) {
  const name = relative(root, path);
  return name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
}

export function phpString(value) {
  return "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
}

export function parsePHP(source, path) {
  const parser = new PhpParser({
    parser: { suppressErrors: true, version: '8.3' },
    ast: { withPositions: true },
  });
  return parser.parseCode(source, path);
}

export function walkPHP(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.kind) visit(node);
  for (const [name, value] of Object.entries(node)) {
    if (name === 'loc' || name === 'errors') continue;
    if (Array.isArray(value)) value.forEach(item => walkPHP(item, visit));
    else if (value && typeof value === 'object') walkPHP(value, visit);
  }
}

// Evaluate a small, side-effect-free expression subset. Project PHP is never run.
function staticValue(node, file, variables = {}) {
  if (!node) return unavailable;
  if (node.kind === 'string' || node.kind === 'number') return node.value;
  if (node.kind === 'magic') {
    if (node.value === '__DIR__') return dirname(file);
    if (node.value === '__FILE__') return file;
  }
  if (node.kind === 'variable') return variables[node.name] ?? unavailable;
  if (node.kind === 'name' && node.name === 'DIRECTORY_SEPARATOR') return sep;
  if (node.kind === 'bin' && node.type === '.') {
    const left = staticValue(node.left, file, variables);
    const right = staticValue(node.right, file, variables);
    return left === unavailable || right === unavailable ? unavailable : String(left) + String(right);
  }
  if (node.kind === 'call' && node.what?.name?.toLowerCase() === 'dirname') {
    let path = staticValue(node.arguments[0], file, variables);
    const suppliedLevels = node.arguments[1] ? staticValue(node.arguments[1], file, variables) : 1;
    if (suppliedLevels === unavailable) return unavailable;
    const levels = Number(suppliedLevels);
    if (typeof path !== 'string' || !Number.isInteger(levels) || levels < 1 || levels > 64) return unavailable;
    for (let index = 0; index < levels; index++) path = dirname(path);
    return path;
  }
  if (node.kind === 'array') {
    if (node.items.some(item => !item)) return unavailable;
    const keyed = node.items.some(item => item.key !== null);
    const result = keyed ? {} : [];
    for (const item of node.items) {
      if (!item || item.unpack) return unavailable;
      const value = staticValue(item.value, file, variables);
      const key = item.key ? staticValue(item.key, file, variables) : result.length;
      if (value === unavailable || key === unavailable) return unavailable;
      if (keyed) Object.defineProperty(result, String(key), { value, enumerable: true, configurable: true });
      else result.push(value);
    }
    return result;
  }
  return unavailable;
}

async function exists(path) {
  try { return await stat(path); } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return null;
  }
}

export async function analyzePhpProject(sourceDir, suppliedConfig) {
  const root = await realpath(resolve(sourceDir));
  const config = suppliedConfig ?? await readConfig(root);
  const options = config.php ?? {};
  const diagnostics = [];
  const files = new Map();
  const overrides = new Map();
  const autoload = new Map();
  const autoloadFiles = [];
  const synthetic = new Map();
  const virtualPath = path => '/app/' + relative(root, path).split(sep).join('/');
  const report = (code, path, node, message, severity = 'error') => diagnostics.push({
    severity, code, path, line: node?.loc?.start?.line ?? 1, message,
  });
  if (options.overrides !== undefined && (!options.overrides || typeof options.overrides !== 'object' || Array.isArray(options.overrides))) {
    report('PHP_OVERRIDE_INVALID', join(root, 'tgcloud.json'), null, 'php.overrides must map project paths to replacement paths');
  }

  function projectPath(name, path = root) {
    if (typeof name !== 'string' || !name || name.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//i.test(name)) {
      throw new Error('Expected a local project path');
    }
    const target = resolve(path, name);
    if (!inside(root, target)) throw new Error('Path leaves the PHP source project: ' + name);
    return target;
  }

  async function safeFile(path) {
    if (!inside(root, path)) throw new Error('Path leaves the PHP source project: ' + path);
    const canonical = await realpath(path);
    if (!inside(root, canonical)) throw new Error('Symlink leaves the PHP source project: ' + path);
    if (!(await stat(canonical)).isFile()) throw new Error('Expected a PHP source file: ' + path);
    return canonical;
  }

  for (const [name, replacement] of Object.entries(typeof options.overrides === 'object' && !Array.isArray(options.overrides) ? options.overrides ?? {} : {})) {
    try { overrides.set(projectPath(name), await safeFile(projectPath(replacement))); }
    catch (error) { report('PHP_OVERRIDE_INVALID', join(root, 'tgcloud.json'), null, error.message); }
  }

  async function add(path, sourceOverride) {
    let canonical;
    try { canonical = sourceOverride === undefined ? await safeFile(overrides.get(path) ?? path) : path; }
    catch (error) { report('PHP_SOURCE_MISSING', path, null, error.message); return null; }
    if (files.has(canonical)) return files.get(canonical);
    let source = sourceOverride ?? await readFile(canonical, 'utf8');
    let ast;
    try { ast = parsePHP(source, canonical); }
    catch (error) { report('PHP_PARSE_ERROR', canonical, null, error.message); return null; }
    // Opt in per project. Remove only top-level global transport functions
    // and reparse, so include discovery and doctor see the same program.
    if (options.apiWrappers && sourceOverride === undefined) {
      for (const node of [...ast.children].reverse()) {
        if (node.kind !== 'function' || !/^apiRequest(?:JSON|POST)?$/i.test(node.name?.name)) continue;
        const { start, end } = node.loc;
        source = source.slice(0, start.offset) + source.slice(start.offset, end.offset).replace(/[^\n]/g, ' ')
          + source.slice(end.offset);
      }
      ast = parsePHP(source, canonical);
    }
    const file = { path: canonical, virtualPath: virtualPath(canonical), source, ast, bundledSource: source };
    files.set(canonical, file);
    for (const error of ast.errors ?? []) {
      report('PHP_PARSE_ERROR', canonical, { loc: { start: { line: error.lineNumber ?? 1 } } }, error.message);
    }
    // Generated Composer loaders already reference canonical bundled modules.
    if (sourceOverride !== undefined) return file;
    const includes = [];
    const replacements = [];
    walkPHP(ast, node => {
      if (includeKinds.has(node.kind)) includes.push(node);
      // Only direct filesystem calls need routing for SDK mounts, the HTTP
      // response header variable and the incoming webhook body.
      if (node.kind !== 'call' || node.what?.kind !== 'name') return;
      const name = node.what.name.replace(/^\\/, '').toLowerCase();
      if (!['file_get_contents', 'file_put_contents', 'file_exists', 'is_file', 'is_dir',
        'get_headers', 'filesize', 'unlink', 'scandir', 'realpath'].includes(name)) return;
      const arg = node.arguments[0];
      // Literal local paths, including php://memory and php://temp, can
      // bypass the adapter completely.
      if (arg?.kind === 'string' && !/^(?:\/?(?:assets|kv)(?:\/|$)|php:\/\/input$|https?:\/\/)/i.test(arg.value)) return;
      const { start, end } = node.what.loc;
      replacements.push({ start: start.offset, end: end.offset, text: '\\tgcloud_' + name });
      if (name === 'file_get_contents' && node.arguments.length) {
        const offset = node.arguments[0].loc.start.offset;
        replacements.push({ start: offset, end: offset, text: '$http_response_header, ' });
      }
    });
    for (const node of includes) {
      const name = staticValue(node.target, canonical);
      if (typeof name !== 'string') {
        report('PHP_INCLUDE_DYNAMIC', canonical, node,
          'Include path is not static. Use a literal, __DIR__/__FILE__ with concatenation or dirname(), or a project override.');
        continue;
      }
      try {
        // PHP first searches the working directory, then the caller's directory.
        if (!name || name.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//i.test(name)) {
          throw new Error('Expected a local project path');
        }
        const candidates = [...new Set([resolve(root, name), resolve(dirname(canonical), name)])]
          .filter(path => inside(root, path));
        if (!candidates.length) throw new Error('Path leaves the PHP source project: ' + name);
        let target;
        for (const candidate of candidates) {
          if (synthetic.has(candidate)) { target = await add(candidate, synthetic.get(candidate)); break; }
          if (overrides.has(candidate) || await exists(candidate)) { target = await add(candidate); break; }
        }
        if (!target) {
          report('PHP_INCLUDE_MISSING', canonical, node,
            'Cannot bundle include ' + name + '. Add the file or map it with php.overrides in tgcloud.json.');
          continue;
        }
        const old = source.slice(node.target.loc.start.offset, node.target.loc.end.offset);
        replacements.push({ start: node.target.loc.start.offset, end: node.target.loc.end.offset,
          text: phpString(target.virtualPath) + '\n'.repeat((old.match(/\n/g) ?? []).length) });
      } catch (error) { report('PHP_INCLUDE_OUTSIDE_PROJECT', canonical, node, error.message); }
    }
    for (const replacement of replacements.sort((a, b) => b.start - a.start || b.end - a.end)) {
      file.bundledSource = file.bundledSource.slice(0, replacement.start) + replacement.text +
        file.bundledSource.slice(replacement.end);
    }
    return file;
  }

  async function scanPSR4(prefix, directory) {
    const canonical = await realpath(directory);
    if (!inside(root, canonical)) throw new Error('Composer autoload directory leaves the project: ' + directory);
    const seen = new Set();
    async function scan(current) {
      const actual = await realpath(current);
      if (!inside(root, actual)) throw new Error('Composer symlink leaves the project: ' + current);
      if (seen.has(actual)) return;
      seen.add(actual);
      for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const path = join(current, entry.name);
        const details = entry.isSymbolicLink() ? await stat(path) : entry;
        if (details.isDirectory()) await scan(path);
        else if (details.isFile() && entry.name.endsWith('.php')) {
          const name = prefix + relative(directory, path).slice(0, -4).split(sep).join('\\');
          if (!autoload.has(name)) autoload.set(name, path);
        }
      }
    }
    await scan(directory);
  }

  async function composerMap(path) {
    const file = await safeFile(path);
    const ast = parsePHP(await readFile(file, 'utf8'), file);
    const variables = {};
    let result = unavailable;
    for (const statement of ast.children) {
      const expression = statement.expression;
      if (expression?.kind === 'assign' && expression.left?.kind === 'variable') {
        variables[expression.left.name] = staticValue(expression.right, file, variables);
      } else if (statement.kind === 'return') result = staticValue(statement.expr, file, variables);
      else throw new Error('Composer map contains executable or unsupported statements: ' + path);
    }
    if (ast.errors?.length) throw new Error('Invalid Composer map syntax: ' + path);
    if (Array.isArray(result) && result.length === 0) return {};
    if (result === unavailable || !result || Array.isArray(result)) {
      throw new Error('Installed Composer map is not a static keyed array: ' + path);
    }
    return result;
  }

  async function composer() {
    if (options.autoload === false) return;
    const composerPath = join(root, 'composer.json');
    const descriptor = await exists(composerPath);
    if (!descriptor) return;
    try {
      const packageConfig = JSON.parse(await readFile(await safeFile(composerPath), 'utf8'));
      if (Object.keys(packageConfig.autoload?.['psr-0'] ?? {}).length) {
        throw new Error('Composer PSR-0 autoloading is unsupported. Use PSR-4 or an installed static classmap.');
      }
      const vendor = projectPath(packageConfig.config?.['vendor-dir'] ?? 'vendor');
      synthetic.set(join(vendor, 'autoload.php'), '<?php return true;');
      let mapping = packageConfig.autoload?.['psr-4'] ?? {};
      const installed = join(vendor, 'composer', 'autoload_psr4.php');
      if (await exists(installed)) {
        mapping = { ...await composerMap(installed), ...mapping };
      }
      for (const [prefix, paths] of Object.entries(mapping).sort(([a], [b]) => b.length - a.length)) {
        if (prefix && !prefix.endsWith('\\')) throw new Error('PSR-4 prefixes must end with a backslash: ' + prefix);
        for (const name of Array.isArray(paths) ? paths : [paths]) await scanPSR4(prefix, projectPath(name));
      }
      const classmap = join(vendor, 'composer', 'autoload_classmap.php');
      if (await exists(classmap)) {
        for (const [name, path] of Object.entries(await composerMap(classmap))) autoload.set(name, projectPath(path));
      } else if (packageConfig.autoload?.classmap?.length) {
        throw new Error('Generate Composer classmaps locally before building this project');
      }
      for (const name of packageConfig.autoload?.files ?? []) autoloadFiles.push(projectPath(name));
      const eagerFiles = join(vendor, 'composer', 'autoload_files.php');
      if (await exists(eagerFiles)) {
        for (const path of Object.values(await composerMap(eagerFiles))) autoloadFiles.push(projectPath(path));
      }
      const cases = [];
      for (const [name, path] of autoload) {
        const file = await add(path);
        if (file) cases.push('case ' + phpString(name) + ': require_once ' + phpString(file.virtualPath) + '; return;');
      }
      const eager = [];
      for (const path of autoloadFiles) {
        const file = await add(path);
        if (file) eager.push('require_once ' + phpString(file.virtualPath) + ';');
      }
      const source = '<?php\nspl_autoload_register(function ($class) { switch ($class) {\n' +
        cases.join('\n') + '\n} });\n' + eager.join('\n') + '\nreturn true;\n';
      synthetic.set(join(vendor, 'autoload.php'), source);
      files.delete(join(vendor, 'autoload.php'));
    } catch (error) { report('PHP_COMPOSER_UNSUPPORTED', composerPath, null, error.message); }
  }

  // Register the generated loader before analyzing application include edges.
  await composer();
  let entry;
  try { entry = await add(projectPath(options.entry ?? 'bot.php')); }
  catch (error) { report('PHP_ENTRY_INVALID', join(root, 'tgcloud.json'), null, error.message); }
  if (options.handler !== undefined && (typeof options.handler !== 'string' ||
      !/^(?:\\?[A-Za-z_][A-Za-z0-9_]*\\)*[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)?$/.test(options.handler))) {
    report('PHP_HANDLER_INVALID', join(root, 'tgcloud.json'), null, 'php.handler must name a PHP function or static method');
  }
  const sources = [...files.values()];
  const engine = await inspectPHP(sources.map(file => [file.virtualPath, file.bundledSource]));
  for (const [index, line, message] of engine.errors) {
    report('PHP_SYNTAX', sources[index].path, { loc: { start: { line } } }, 'PHP ' + engine.version + ' ' + message);
  }
  return { engine, root, config, entry: entry?.virtualPath, entryPath: entry?.path, handler: options.handler,
    files: sources, diagnostics, autoload: [...autoload.keys()] };
}
