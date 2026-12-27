import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, SourceTextModule } from 'node:vm';
import { buildPhp } from './build-php.mjs';
import { diagnose } from './doctor.mjs';

// Ask an actual compiled bot, so an entry in the static checker alone never
// counts as an implementation. Do not execute calls from the target project.
const { version, extensions } = JSON.parse(execFileSync('php', ['-r', `$ext = [];
foreach (['standard','Core','ctype','date','mbstring','pcre','hash','random','filter','json','SPL','curl'] as $name) {
  if (extension_loaded($name)) $ext[$name] = get_extension_funcs($name) ?: [];
}
echo json_encode(['version'=>PHP_VERSION, 'extensions'=>$ext], JSON_THROW_ON_ERROR);`]));
const tmp = await mkdtemp(join(tmpdir(), 'tgcloud-php-coverage-'));
try {
  const names = Object.values(extensions).flat();
  await writeFile(join(tmp, 'bot.php'), '<?php $result = []; foreach ($tgcloudInput["names"] as $name) $result[$name] = function_exists($name); return [PHP_VERSION, count(get_extension_funcs("standard")), $result];');
  const source = await buildPhp(tmp);
  const context = createContext({ console, WebAssembly: undefined }, { codeGeneration: { strings: false, wasm: false } });
  const module = new SourceTextModule(source, { context });
  await module.link(() => { throw new Error('Unexpected external import'); });
  await module.evaluate();
  const [target, standard, registered] = JSON.parse(await module.namespace.run(JSON.stringify({ names })));
  // exit, die and clone are language constructs in the target parser.
  const callable = names.filter(n => !['exit', 'die', 'clone'].includes(n));
  await writeFile(join(tmp, 'bot.php'), '<?php\n' + callable.map(name => name + '();').join('\n'));
  const report = await diagnose(tmp, 'php');
  const findings = new Map();
  for (const item of report.diagnostics) {
    if (!['PHP_FUNCTION','PHP_TIMER','PHP_PROCESS'].includes(item.code)) throw new Error(item.message);
    for (const line of item.lines) findings.set(callable[line - 2], item.code);
  }
  const mismatched = callable.filter(name =>
    registered[name] ? findings.get(name) === 'PHP_FUNCTION' : !findings.has(name));
  if (mismatched.length) throw new Error('doctor and compiled runtime disagree: ' + mismatched.join(', '));
  const results = {};
  for (const [extension, functions] of Object.entries(extensions)) {
    const provided = functions.filter(n => registered[n]).sort();
    const absent = functions.filter(n => !registered[n]).sort();
    const restricted = functions.filter(n => ['PHP_PROCESS', 'PHP_TIMER'].includes(findings.get(n))).sort();
    results[extension] = { count: provided.length, total: functions.length, provided, absent, restricted };
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ version, target, standard, bytes: Buffer.byteLength(source), results }, null, 2));
  } else {
    console.log('Embedded PHP ' + target + ' (' + standard + ' standard) vs local PHP ' + version + ' · ' + Buffer.byteLength(source) + ' bytes');
    for (const [name, entry] of Object.entries(results)) {
      console.log(name.padEnd(12) + (entry.count + '/' + entry.total).padEnd(12) + entry.absent.length + ' absent');
      if (process.argv.includes('--missing')) console.log(entry.absent.join(' '));
    }
    console.log('Registration only. Signatures, options and platform limits need behavioral tests.');
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}
