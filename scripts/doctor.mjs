import { phpHelpers } from './php-helpers.mjs';
import { execFile } from 'node:child_process';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readAssets, readConfig } from './project.mjs';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const transaction = /^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/i;
const native = new Set(['exec', 'shell_exec', 'popen', 'proc_open', 'passthru', 'system', 'pcntl_fork']);
const cron = new Set(['sleep', 'usleep', 'time_nanosleep', 'time_sleep_until']);
const normalize = name => typeof name === 'string' ? name.toLowerCase().replace(/^\\/, '') : '';

function sqlCheck(verb, add) {
  if (transaction.test(verb)) add('error', 'SQL_TRANSACTION', 'Transactions and savepoints are unavailable. Use atomic SQL or a transactional backend.');
  if (/^(?:ATTACH|DETACH)\b/i.test(verb)) add('error', 'SQL_ATTACH', 'All SQLite DSNs select one Telegram database. Remove file attachments.');
  if (/^PRAGMA\b/i.test(verb)) add('warning', 'SQL_PRAGMA', 'Verify this pragma on Telegram. Remove local journal or locking configuration.');
}

async function goProject(report, root, names, add) {
  if (!names.has('go.mod')) add('error', 'GO_MODULE', 'Add a Go module for the GopherJS build.', 'go.mod');
  else {
    const mod = await readFile(join(root, 'go.mod'), 'utf8');
    const version = mod.match(/^go\s+(\d+)\.(\d+)/m);
    if (version && (+version[1] > 1 || +version[2] > 21)) {
      add('error', 'GO_VERSION', 'This module requires a newer Go than the pinned GopherJS 1.21 toolchain.', 'go.mod',
        mod.slice(0, version.index).split('\n').length);
    }
  }
  // Run our own dependency-free parser outside the target module. Disable workspaces,
  // toolchain selection, package downloads and ambient compiler flags.
  const { stdout } = await exec('go', ['run', join(here, 'doctor-go.go'), root], {
    cwd: here, env: { ...process.env, GOFLAGS: '', GOWORK: 'off', GO111MODULE: 'off', CGO_ENABLED: '0',
      GOTOOLCHAIN: 'local', GOENV: 'off', GOPROXY: 'off' }, maxBuffer: 16 * 1024 * 1024,
  });
  const events = JSON.parse(stdout);
  report.files = events.filter(e => e.kind === 'file').map(e => e.path);
  const imports = events.filter(e => e.kind === 'import').map(e => e.name);
  const transport = imports.some(p => p.endsWith('/sdk/httptransport'));
  const entry = events.find(e => e.kind === 'main');
  report.entry = entry?.path ?? null;
  report.handler = events.some(e => e.kind === 'export') ? 'run' : null;
  if (!entry) add('error', 'GO_MAIN', 'No main function found for the js/ecmascript target. Add a GopherJS entry point.', '.');
  else if (!report.handler) add('error', 'GO_ENTRYPOINT', 'Export run from main_gopherjs.go. Copy the example adapter before building.', entry.path, entry.line);
  for (const { kind, name, path, line } of events) {
    const issue = (level, code, message) => add(level, code, message, path, line);
    if (kind === 'feature') report.features.add(name === 'FS' ? 'files' : name.toLowerCase());
    if (kind === 'syntax' || kind === 'missing') issue('error', 'GO_SOURCE', name);
    if (kind === 'import') {
      if (name === 'C' || name === 'os/exec' || name === 'plugin') issue('error', 'GO_NATIVE', name + ' requires a native OS or CGO. Isolate it in a !gopherjs file or a service.');
      if (/^(?:github.com\/mattn\/go-sqlite3|modernc.org\/sqlite|github.com\/glebarez\/go-sqlite)$/.test(name)) {
        issue('error', 'GO_SQLITE_DRIVER', 'Replace ' + name + ' with a blank import of tgcloud-go-bot/sdk/sqlite.');
      }
      if (name === 'net/http') report.features.add('http');
      if (name === 'net/http' && !transport) issue('warning', 'GO_HTTP', 'Use tgcloud-go-bot/sdk/httptransport with http.Client. Native sockets are unavailable.');
      if (name === 'database/sql' || name.endsWith('/sdk/sqlite')) report.features.add('sqlite');
      if (name.endsWith('/sdk')) report.features.add('sdk');
    }
    if (kind === 'call') {
      if (/^(?:time\.(Sleep|NewTicker|After|AfterFunc|Tick|NewTimer)|context\.With(Timeout|Deadline))$/.test(name)) {
        issue('warning', 'GO_TIMER', name + ' can schedule unsupported timers. Move delayed work into tasks.');
      }
      if (/^os\.(ReadFile|WriteFile|Open|OpenFile|Create|Stat|Remove|ReadDir|Mkdir|MkdirAll|Readlink|CreateTemp|MkdirTemp|Rename)$/.test(name)) {
        issue('warning', 'GO_FILE', name + ' uses the OS filesystem. Choose client.FS with /assets, /tmp or /kv.');
      }
      if (/^(net\/http\.ListenAndServe|net\.(Dial|Listen))/.test(name)) issue('error', 'GO_NETWORK', 'Remove the server or raw socket. Use an update handler and the Telegram HTTP transport.');
    }
    if (kind === 'method' && /^Begin/.test(name)) issue('warning', 'SQL_TRANSACTION', 'Check ' + name + ' for a multi-statement transaction. Use an atomic statement.');
    if (kind === 'loop' || kind === 'method' && /Updates|Polling/.test(name)) issue('warning', 'LONG_RUNNING', 'Check this loop or poller. Handle one update per invocation.');
    if (kind === 'sql') sqlCheck(name, issue);
  }
}

async function phpProject(report, root, names, config, add) {
  const { analyzePhpProject, parsePHP, walkPHP } = await import('./php-project.mjs');
  if (config.php?.apiWrappers) report.features.add('api');
  const functions = new Set();
  const classes = new Set();
  const collect = node => {
    if (node.kind === 'function') functions.add(normalize(node.name?.name));
    if (node.kind === 'class') classes.add(normalize(node.name?.name));
  };
  const project = await analyzePhpProject(root, config);
  report.entry = project.entryPath ? relative(root, project.entryPath) : (typeof config.php?.entry === 'string' ? config.php.entry : 'bot.php');
  report.handler = typeof project.handler === 'string' ? project.handler : null;
  for (const d of project.diagnostics) add(d.severity, d.code, d.message, d.path, d.line);
  for (const f of project.files) walkPHP(f.ast, collect);
  const projectFunctions = new Set(functions);
  const builtins = new Set(project.engine.functions);
  const constants = new Set(project.engine.constants);
  for (const { path, source } of await phpHelpers(config.php?.apiWrappers)) {
    walkPHP(parsePHP(source, path), collect);
    for (const [, name] of source.matchAll(/\bdefine\('(\w+)'/g)) constants.add(name);
  }
  if (report.handler && !report.handler.includes('::') && !report.handler.includes('\\') &&
      !functions.has(normalize(report.handler))) {
    add('error', 'PHP_HANDLER_MISSING', 'Configured handler was not declared in the bundled files.', report.entry);
  }
  for (const route of [...(config.tasks ?? []), ...(config.endpoints ?? [])]) {
    if (!projectFunctions.has(normalize(route))) add('error', 'PHP_HANDLER_MISSING', 'Missing named handler ' + route, report.entry);
  }
  const files = [...project.files];
  // Report known background processes separately without treating every test,
  // sample or native fallback as part of the built handler.
  for (const path of ['daemon.php', 'cron.php', 'polling.php']) {
    if (names.has(path) && !files.some(f => f.path === join(root, path))) {
      const source = await readFile(join(root, path), 'utf8');
      const ast = parsePHP(source, path);
      walkPHP(ast, n => {
        if (n.kind === 'while' || n.kind === 'call' && cron.has(normalize(n.what?.name))) {
          add('warning', 'BACKGROUND_SCRIPT', 'Separate script excluded from the handler. Replace polling with handlers and schedule background work separately.', path, n.loc.start.line);
        }
      });
    }
  }
  for (const file of files) {
    report.files.push(relative(root, file.path));
    walkPHP(file.ast, node => {
      const issue = (level, code, message) => add(level, code, message, file.path, node.loc?.start?.line);
      const conversion = node.kind === 'cast' ? node.type : node.kind === 'call' && node.what?.kind === 'name'
        ? normalize(node.what.name) : '';
      if (['int','integer','intval','is_int','float','double','floatval'].includes(conversion)) {
        const arg = node.kind === 'cast' ? node.expr : node.arguments?.[0];
        const raw = arg?.loc && file.source.slice(arg.loc.start.offset, arg.loc.end.offset);
        if (raw && /(?:\$(?:(?:chat|user|sender|from|peer|telegram|tg)_?)?id\b|(?:->|['"])(?:\w+_)?id\b)/i.test(raw)) {
          issue('warning', 'PHP_ID_CONVERSION', 'Check ' + conversion + ' on a Telegram ID. Signed int64 is exact. Validate decimal strings before casting and avoid floats.');
        }
      }
      if (node.kind === 'name' && /^CURL(?:OPT|INFO)_/.test(node.name) &&
          (!constants.has(node.name) || node.name === 'CURLOPT_MAXREDIRS')) {
        issue('error', 'PHP_CURL_OPTION', node.name + ' is unsupported. Check the HTTP adapter options.');
      }
      if (!report.handler && node.kind === 'function' && normalize(node.name?.name) === 'handleupdate') {
        issue('warning', 'PHP_HANDLER', 'If the entry only defines handleUpdate, set php.handler to handleUpdate in tgcloud.json. Avoid invoking it twice.');
      }
      if (node.kind === 'while' && (node.test?.value === true || node.test?.value === '1')) issue('warning', 'LONG_RUNNING', 'Check for an infinite loop. Return after one update.');
      if (node.kind === 'staticlookup' || node.kind === 'new') {
        const name = normalize(node.what?.name);
        if (['pdo', 'sqlite3'].includes(name)) report.features.add('sqlite');
        if (['ffi', 'ziparchive', 'domdocument', 'mysqli', 'redis'].includes(name) && !classes.has(name)) {
          issue('error', 'PHP_EXTENSION', name + ' needs an unsupported native extension. Use a compatible provider or override.');
        }
      }
      if (!config.php?.apiWrappers && node.kind === 'assign' && node.right?.kind === 'call' && /^apirequest(json|post)?$/i.test(node.right.what?.name)) {
        issue('warning', 'API_RESULT', 'This caller needs a Bot API result. Return sdk_api($method, $params) from the transport wrapper.');
      }
      if (node.kind !== 'call') return;
      const name = normalize(node.what?.name);
      const method = normalize(node.what?.offset?.name);
      const literal = node.arguments?.[0]?.kind === 'string' ? node.arguments[0].value.trim() : '';
      if (['query', 'exec', 'prepare'].includes(method)) sqlCheck(literal, issue);
      if (['begintransaction', 'rollback', 'commit'].includes(method)) issue('warning', 'SQL_TRANSACTION', 'Check transaction use. Prefer a single atomic write.');
      if (node.what?.kind === 'name' && !projectFunctions.has(name) &&
          ['sqlite_open', 'sqlite_query', 'sqlite_fetch_array'].includes(name)) {
        report.features.add('sqlite');
        if (name === 'sqlite_query') {
          const sql = node.arguments[1];
          sqlCheck(literal || (sql?.kind === 'string' ? sql.value.trim() : ''), issue);
        }
      }
      if (node.what?.kind !== 'name' || !name || functions.has(name) && !/^(?:sdk_|curl_)/.test(name)) return;
      if (name === 'curl_setopt' || name === 'curl_setopt_array') {
        const opt = node.arguments?.[1];
        const pairs = name === 'curl_setopt' ? [[opt, node.arguments?.[2]]] :
          (opt?.items ?? []).map(entry => [entry?.key, entry?.value]);
        for (const [key, value] of pairs) {
          if (/^CURLOPT_(?:CONNECT)?TIMEOUT(?:_MS)?$/.test(key?.name) && value?.value !== '0') {
            issue('warning', 'PHP_CURL_TIMEOUT', 'Total timeouts check the response deadline. Separate connection timeouts are unavailable.');
          }
          if (/^CURLOPT_SSL_VERIFY(?:PEER|HOST)$/.test(key?.name) && [false, '0'].includes(value?.value)) {
            issue('error', 'PHP_CURL_TLS', 'Disabling TLS verification is unsupported. Remove this option.');
          }
        }
      }
      if (name === 'sdk_secret') report.features.add('secrets');
      if (name === 'sdk_task_enqueue') report.features.add('tasks');
      if (name === 'sdk_download' || name.startsWith('sdk_input_file')) report.features.add('files');
      if (name === 'sdk_api' || name === 'sdk_download') report.features.add('api');
      if (name === 'sdk_fetch' || name.startsWith('curl_') || /^https?:/.test(literal)) report.features.add('http');
      if (name.startsWith('sdk_db_')) {
        report.features.add('sqlite');
        sqlCheck(literal, issue);
      }
      if (['file_get_contents','file_put_contents','scandir','filesize','unlink','file_exists'].includes(name)) {
        report.features.add('files');
        if (literal && !/^php:\/\/(?:input|memory|temp|output)$/i.test(literal) && /^(?:php|zip):|^\/(?!(?:tmp|assets|kv)(?:\/|$))/.test(literal)) {
          issue('warning', 'PHP_FILE', 'Use the update argument or a mounted virtual path instead of a native stream or OS path.');
        }
      }
      if (native.has(name)) issue('error', 'PHP_PROCESS', name + ' launches a native process. Use an external service or an override.');
      else if (cron.has(name)) issue('error', 'PHP_TIMER', name + ' blocks the handler. Schedule delayed work outside this invocation.');
      else if (name === 'class_exists' && /^Encx\\/i.test(literal)) issue('warning', 'PHP_ENCX', 'The encx PHP package loads libencx via FFI. Use a compatible HTTP provider.');
      else if (!functions.has(name) && !builtins.has(name) && !['isset','empty','unset','die','exit','eval'].includes(name)) {
        issue('warning', 'PHP_FUNCTION', name + ' is unavailable in PHP ' + project.engine.version + ' with the bundled extensions. Check the function name and dependencies.');
      }
    });
  }
}

export async function diagnose(directory, language) {
  const root = await realpath(resolve(directory));
  const entries = await readdir(root, { withFileTypes: true });
  const names = new Set(entries.filter(x => x.isFile()).map(x => x.name));
  const config = await readConfig(root);
  if (!language) {
    const go = names.has('go.mod') || [...names].some(n => n.endsWith('.go'));
    const php = typeof config.php?.entry === 'string' || names.has('bot.php') || [...names].some(n => n.endsWith('.php'));
    if (go === php) throw new Error('Cannot determine one language. Specify --lang go or --lang php and point at a bot source directory.');
    language = go ? 'go' : 'php';
  }
  if (!['go','php'].includes(language)) throw new Error('Expected --lang go or --lang php');
  const report = { language, entry: null, handler: null, files: [], features: new Set(), assets: 0, diagnostics: [] };
  const seen = new Map();
  function add(severity, code, message, path = '.', line = 1) {
    path = isAbsolute(path) ? relative(root, path) : path;
    const key = JSON.stringify([severity, path, code, message]);
    if (seen.has(key)) {
      const finding = seen.get(key);
      if (!finding.lines.includes(line)) finding.lines.push(line);
      return;
    }
    const finding = { severity, code, path, line: line || 1, lines: [line || 1], message };
    seen.set(key, finding);
    report.diagnostics.push(finding);
  }
  try { report.assets = Object.keys(await readAssets(root, config)).length; }
  catch (error) { add('error', 'ASSETS', error.message, 'tgcloud.json'); }
  for (const path of [...names].filter(name => name.endsWith('.sql')).sort()) {
    const sql = (await readFile(join(root, path), 'utf8')).replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '');
    const tables = sql.match(/\bCREATE\s+TABLE\b/gi)?.length ?? 0;
    const indexes = sql.match(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/gi)?.length ?? 0;
    if (tables || indexes) {
      report.features.add('sqlite');
      add('warning', 'SQL_SCHEMA', tables + ' tables and ' + indexes + ' indexes detected. Run tgcloud-bindings schema and review defaults, constraints and indexes.', path);
    }
  }
  for (const key of ['tasks','endpoints','schedules','static']) if (config[key]) report.features.add(key);
  if (language === 'go') await goProject(report, root, names, add);
  else await phpProject(report, root, names, config, add);
  report.features = [...report.features].sort();
  report.files.sort();
  report.diagnostics.sort((a, b) => a.severity.localeCompare(b.severity) || a.path.localeCompare(b.path) || a.line - b.line);
  report.errors = report.diagnostics.filter(d => d.severity === 'error').length;
  report.warnings = report.diagnostics.length - report.errors;
  return report;
}

export async function doctor(args) {
  const { parseArgs } = await import('node:util');
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    lang: { type: 'string' }, json: { type: 'boolean' }, strict: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: tgcloud-bindings doctor [directory] [--lang php|go] [--json] [--strict]');
    return;
  }
  if (positionals.length > 1) throw new Error('Specify one bot directory.');
  const report = await diagnose(positionals[0] ?? '.', values.lang);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('Telegram Serverless compatibility — ' + report.language + ' · ' + report.files.length + ' source files · ' + report.assets + ' assets');
    console.log('Entry: ' + (report.entry ?? 'missing') + '    Handler: ' + (report.handler ?? 'top-level or unknown'));
    console.log('Detected: ' + (report.features.join(', ') || 'no known integrations'));
    for (const d of report.diagnostics) {
      console.log(d.severity.toUpperCase() + ' ' + d.code + ' ' + d.path + ':' + d.lines.join(',') + '  ' + d.message);
    }
    console.log(report.errors + ' errors, ' + report.warnings + ' warnings. Static analysis only. Check a compiled build before deployment.');
  }
  if (report.errors || (values.strict && report.warnings)) process.exitCode = 1;
}
