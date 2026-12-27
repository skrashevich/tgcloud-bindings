import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createContext, SourceTextModule } from 'node:vm';
import test from 'node:test';
import { buildPhp } from '../scripts/build-php.mjs';
import { analyzePhpProject } from '../scripts/php-project.mjs';

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'tgcloud-php-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  return root;
}

async function compiled(root) {
  const chunks = new Map();
  const source = await buildPhp(root, chunks);
  const context = createContext({ console, WebAssembly: undefined }, {
    codeGeneration: { strings: false, wasm: false },
  });
  const entry = new SourceTextModule(source, { context });
  const modules = new Map();
  await entry.link(name => {
    const key = name.replace(/^\.\//, '').replace(/\.js$/, '');
    assert.ok(chunks.has(key), 'Unexpected module import ' + name);
    if (!modules.has(key)) modules.set(key, new SourceTextModule(chunks.get(key), { context }));
    return modules.get(key);
  });
  await entry.evaluate();
  return { run: entry.namespace.run, chunks, source };
}

test('PHP includes preserve local scope, include-once identity, return values and paths', async t => {
  const root = await fixture(t, {
    'bot.php': `<?php
require_once __DIR__ . '/globals.php';
require_once './globals.php';
$entryAgain = include_once __FILE__;
function scoped() {
    $local = 'before';
    $returned = include __DIR__ . '/parts/value.php';
    return [$local, $returned];
}
return [$counter, $entryAgain, scoped()];`,
    'globals.php': '<?php $counter = ($counter ?? 0) + 1;',
    'parts/value.php': '<?php\n$local .= ":after";\nreturn [__DIR__, __FILE__, __LINE__];',
  });
  const { run } = await compiled(root);
  const expected = [1, true, ['before:after', ['/app/parts', '/app/parts/value.php', 3]]];
  assert.deepEqual(JSON.parse(await run('{}')), expected);
  assert.deepEqual(JSON.parse(await run('{}')), expected);
});

test('a nested entry can use a project-local parent and a Composer handler', async t => {
  const root = await fixture(t, {
    'tgcloud.json': JSON.stringify({php:{entry:'public/index.php', handler:'App\\Handler::handle'}}),
    'public/index.php': "<?php require_once '../vendor/autoload.php';",
    'composer.json': JSON.stringify({autoload:{'psr-4':{'App\\':'src/'}}}),
    'src/Handler.php': '<?php namespace App; class Handler { public static function handle($update){ return [$update["update_id"]]; } }',
  });
  const { diagnose } = await import('../scripts/doctor.mjs');
  const report = await diagnose(root);
  assert.equal(report.language, 'php');
  assert.deepEqual(report.diagnostics, []);
  const { run } = await compiled(root);
  assert.deepEqual(JSON.parse(await run('{"update":{"update_id":17}}')), [17]);
});

test('PHP entry overrides and named handler receive the full Update', async t => {
  const root = await fixture(t, {
    'tgcloud.json': JSON.stringify({ php: {
      entry: 'entry.php', handler: 'handleUpdate', overrides: { 'config.php': 'serverless/bootstrap.php' },
    } }),
    'entry.php': `<?php
require 'config.php';
function handleUpdate($update) {
    global $prefix;
    return [$prefix, $update['update_id'] ?? 0, $update['message']['text']];
}`,
    'serverless/bootstrap.php': '<?php $prefix = "overridden";',
  });
  const { run } = await compiled(root);
  assert.deepEqual(JSON.parse(await run(JSON.stringify({
    type: 'message', payload: { text: 'inner' }, update: { update_id: 7, message: { text: 'full' } },
  }))), ['overridden', 7, 'full']);
  assert.deepEqual(JSON.parse(await run(JSON.stringify({ type: 'message', payload: { text: 'rebuilt' } }))),
    ['overridden', 0, 'rebuilt']);
});

test('PHP webhook entries without action returns complete after their SDK side effects', async t => {
  const root = await fixture(t, {
    'bot.php': `<?php
sdk_api('sendMessage', ['chat_id' => 42, 'text' => 'sent directly']);
if (($tgcloudInput['mode'] ?? '') === 'bare') { return; }
if (($tgcloudInput['mode'] ?? '') === 'null') { return null; }
if (($tgcloudInput['mode'] ?? '') === 'actions') {
    return [['method' => 'sendMessage', 'params' => ['chat_id' => 42, 'text' => 'deferred']]];
}`,
  });
  const { run } = await compiled(root);
  const calls = [];
  const call = async (...args) => {
    calls.push(args);
    return { ok: true, value: { message_id: calls.length } };
  };
  for (const mode of ['implicit', 'bare', 'null']) {
    assert.deepEqual(JSON.parse(await run(JSON.stringify({ mode }), call)), []);
  }
  assert.deepEqual(JSON.parse(await run(JSON.stringify({ mode: 'actions' }), call)), [
    { method: 'sendMessage', params: { chat_id: 42, text: 'deferred' } },
  ]);
  assert.equal(calls.length, 4);
  for (const args of calls) assert.deepEqual(JSON.parse(JSON.stringify(args)),
    ['api', 'sendMessage', { chat_id: 42, text: 'sent directly' }]);
});

test('configured PHP entry paths remain literals with dollar signs and quotes', async t => {
  const entry = "entry'$literal.php";
  const root = await fixture(t, {
    'tgcloud.json': JSON.stringify({ php: { entry } }),
    [entry]: '<?php return [__FILE__];',
  });
  const { run } = await compiled(root);
  assert.deepEqual(JSON.parse(await run('{}')), ["/app/" + entry]);
});

test('PHP analysis reports missing and dynamic includes without executing project code', async t => {
  const root = await fixture(t, {
    'bot.php': `<?php
file_put_contents(__DIR__ . '/executed.txt', 'bad');
include 'config.php';
require __DIR__ . '/available.php';
include $chosen;
return [];`,
    'available.php': '<?php function includedFunction() {}',
  });
  const analysis = await analyzePhpProject(root);
  assert.deepEqual(analysis.files.map(file => file.virtualPath).sort(), ['/app/available.php', '/app/bot.php']);
  assert.ok(analysis.diagnostics.some(item => item.code === 'PHP_INCLUDE_MISSING' && item.line === 3));
  assert.ok(analysis.diagnostics.some(item => item.code === 'PHP_INCLUDE_DYNAMIC' && item.line === 5));
  await assert.rejects(readFile(join(root, 'executed.txt')), { code: 'ENOENT' });
  await assert.rejects(buildPhp(root), /PHP_INCLUDE_MISSING/);
});

test('PHP analysis rejects outside paths and symlinks', async t => {
  const root = await fixture(t, {
    'bot.php': "<?php require '../outside.php'; require 'escaped.php'; return [];",
  });
  const outside = await fixture(t, { 'outside.php': '<?php return "outside";' });
  await symlink(join(outside, 'outside.php'), join(root, 'escaped.php'));
  const analysis = await analyzePhpProject(root);
  assert.ok(analysis.diagnostics.some(item => item.code === 'PHP_INCLUDE_OUTSIDE_PROJECT'));
  assert.ok(analysis.diagnostics.some(item => /Symlink leaves/.test(item.message)));
  assert.equal(analysis.files.length, 1);
});

test('compatible Composer PSR-4 and eager files load without running Composer', async t => {
  const root = await fixture(t, {
    'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' }, files: ['helpers.php'] } }),
    'bot.php': "<?php require __DIR__ . '/vendor/autoload.php'; return [App\\Greeting::text(), greetingSuffix()];",
    'src/Greeting.php': '<?php namespace App; class Greeting { public static function text() { return "hello"; } }',
    'helpers.php': '<?php function greetingSuffix() { return "composer"; }',
  });
  const { run } = await compiled(root);
  assert.deepEqual(JSON.parse(await run('{}')), ['hello', 'composer']);
});

test('installed Composer maps and longer PSR-4 prefixes retain their precedence', async t => {
  const root = await fixture(t, {
    'composer.json': JSON.stringify({ autoload: { 'psr-4': {
      'App\\': 'src/', 'App\\Special\\': 'special/',
    } } }),
    'bot.php': "<?php require __DIR__ . '/vendor/autoload.php'; return [App\\Special\\Item::text(), Vendor\\Item::text(), vendorHelper()];",
    'src/Special/Item.php': '<?php namespace App\\Special; class Item { public static function text() { return "wrong"; } }',
    'special/Item.php': '<?php namespace App\\Special; class Item { public static function text() { return "specific"; } }',
    'vendor/pkg/Item.php': '<?php namespace Vendor; class Item { public static function text() { return "installed"; } }',
    'vendor/pkg/helper.php': '<?php function vendorHelper() { return "eager"; }',
    'vendor/composer/autoload_psr4.php': "<?php $vendorDir = dirname(__DIR__); return array('Vendor\\\\' => array($vendorDir . '/pkg'));",
    'vendor/composer/autoload_classmap.php': "<?php $vendorDir = dirname(__DIR__); return array('Vendor\\\\Item' => $vendorDir . '/pkg/Item.php');",
    'vendor/composer/autoload_files.php': "<?php $vendorDir = dirname(__DIR__); return array('hash' => $vendorDir . '/pkg/helper.php');",
  });
  const { run } = await compiled(root);
  assert.deepEqual(JSON.parse(await run('{}')), ['specific', 'installed', 'eager']);
});

test('PHP build never evaluates entry side effects and modern unsupported syntax stays diagnosable', async t => {
  const root = await fixture(t, {
    'bot.php': "<?php file_put_contents(__DIR__ . '/executed.txt', 'bad'); return [];",
  });
  await buildPhp(root);
  await assert.rejects(readFile(join(root, 'executed.txt')), { code: 'ENOENT' });
  await writeFile(join(root, 'bot.php'), '<?php require "good.php"; enum State { case Ready; } return [];');
  await writeFile(join(root, 'good.php'), '<?php return true;');
  const analysis = await analyzePhpProject(root);
  assert.equal(analysis.files.length, 2);
  assert.ok(analysis.files[0].ast.children.some(node => node.kind === 'enum'));
  assert.ok(analysis.diagnostics.some(item => item.code === 'PHP_SYNTAX'));
});

test('PHP chunks keep every generated module within the Telegram module limit', async t => {
  const files = { 'bot.php': '<?php $total = 0;\n' };
  for (let index = 0; index < 30; index++) {
    files['part' + index + '.php'] = '<?php return ' + JSON.stringify('x'.repeat(9000)) + ';';
    files['bot.php'] += `$total += strlen(require __DIR__ . '/part${index}.php');\n`;
  }
  // One multibyte PHP file can exceed a module by itself.
  files['large.php'] = '<?php return ' + JSON.stringify('🐘'.repeat(270000)) + ';';
  files['bot.php'] += 'return [$total, strlen(require "large.php")];';
  const root = await fixture(t, files);
  const { run, chunks, source } = await compiled(root);
  assert.ok(chunks.size > 0);
  for (const code of [source, ...chunks.values()]) assert.ok(Buffer.byteLength(code) < 1024 * 1024);
  assert.deepEqual(JSON.parse(await run('{}')), [270000, 1080000]);
});

test('prepared PHP heap is isolated across growth, failure and 24 sequential updates', async t => {
  const root = await fixture(t, {
    'bot.php': `<?php
$clean = !defined('PREVIOUS') && !file_exists('/tmp/request') && !isset($GLOBALS['previous']);
define('PREVIOUS', true);
$GLOBALS['previous'] = true;
file_put_contents('/tmp/request', 'private');
if (isset($tgcloudInput['fail'])) {
    $large = str_repeat('x', 6 * 1024 * 1024);
    throw new Exception('size=' . strlen($large));
}
return [$clean, $tgcloudInput['id'], $_SERVER['REQUEST_TIME'], class_exists('PDO')];`,
  });
  const { run } = await compiled(root);
  await assert.rejects(run('{"fail":true}'), /size=6291456/);
  const started = Math.floor(Date.now() / 1000);
  for (let id = 0; id < 24; id++) {
    const [clean, current, time, pdo] = JSON.parse(await run(JSON.stringify({ id })));
    assert.deepEqual([clean, current, pdo], [true, id, true]);
    assert.ok(time >= started && time <= Math.floor(Date.now() / 1000));
  }
});
