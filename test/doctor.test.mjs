import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { diagnose } from '../scripts/doctor.mjs';

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'doctor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  return root;
}

test('doctor checks reachable PHP, curl and SQL without executing the application', async t => {
  const dir = await fixture(t, {
    'bot.php': `<?php
require_once __DIR__ . '/lib.php';
require 'missing.php';
file_put_contents(__DIR__ . '/executed', 'yes');
// system('not called');
$raw = file_get_contents("php://input");
curl_setopt($ch, CURLOPT_TIMEOUT, 5);
curl_setopt_array($ch, [CURLOPT_SSL_VERIFYPEER => false, CURLOPT_PROXY => 'localhost']);
`,
    'lib.php': `<?php
FFI::cdef("...");
$db->exec("BEGIN IMMEDIATE");
`,
    'cron.php': '<?php while(true) { sleep(4); }',
    'schema.sql': '-- CREATE TABLE fake(a);\nCREATE TABLE notes(id INTEGER);',
  });
  const report = await diagnose(dir);
  const codes = report.diagnostics.map(d => d.code);
  for (const code of ['PHP_CURL_TIMEOUT', 'PHP_CURL_TLS', 'PHP_CURL_OPTION', 'PHP_EXTENSION',
    'PHP_INCLUDE_MISSING', 'SQL_TRANSACTION', 'BACKGROUND_SCRIPT', 'SQL_SCHEMA']) assert.ok(codes.includes(code), code);
  assert.equal(codes.includes('PHP_FILE'), false);
  assert.equal(codes.includes('PHP_PROCESS'), false);
  assert.equal((await readdir(dir)).includes('executed'), false);
  assert.deepEqual(report.files, ['bot.php', 'lib.php']);
  assert.equal(report.diagnostics.find(d => d.code === 'PHP_EXTENSION').line, 2);
  assert.doesNotMatch(JSON.stringify(report), /not called/);
});

test('Go doctor walks local packages with aliases and build constraints', async t => {
  const dir = await fixture(t, {
    'go.mod': 'module example.com/bot\n\ngo 1.22\n',
    'main.go': `package main
import (
  _ "example.com/bot/commands"
  h "net/http"
  _ "modernc.org/sqlite"
  f "os"
)
func main() { h.ListenAndServe(":0", nil); f.ReadFile("file"); println("BEGIN"); for {} }
`,
    'main_test.go': 'not code',
    'native.go': '//go:build !gopherjs\n\npackage main\nimport _ "plugin"\n',
    'commands/timer.go': 'package commands\nimport timer "time"\nfunc run(){ timer.Sleep(1) }',
  });
  const report = await diagnose(dir);
  assert.deepEqual(report.files, ['commands/timer.go', 'main.go']);
  const codes = report.diagnostics.map(d => d.code);
  for (const code of ['GO_TIMER','GO_HTTP','GO_FILE','GO_ENTRYPOINT','GO_VERSION','GO_NETWORK',
    'LONG_RUNNING','GO_SQLITE_DRIVER']) assert.ok(codes.includes(code), code);
  assert.ok(!codes.includes('SQL_TRANSACTION') && !codes.includes('GO_NATIVE'));
});

test('CLI has distinct clean, strict, blocked and invalid invocations', async t => {
  const dir = await fixture(t, { 'bot.php': '<?php return [];', 'schema.sql': 'CREATE TABLE a(id integer);' });
  function run(...args) {
    return spawnSync(process.execPath, ['bin/tgcloud-bindings.mjs', 'doctor', dir, '--json', ...args], { encoding: 'utf8' });
  }
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).warnings, 1);
  assert.equal(run('--strict').status, 1);
  await writeFile(join(dir, 'bot.php'), '<?php exec("exit");');
  assert.equal(run().status, 1);
  assert.equal(run('--lang', 'js').status, 2);
  await symlink(join(dir, 'bot.php'), join(dir, 'tgcloud.json'));
  await assert.rejects(diagnose(dir), /regular tgcloud/);
});

test('doctor recognises legacy webhook helpers and still checks SQL, timers and unknown calls', async t => {
  const dir = await fixture(t, { 'bot.php': `<?php
$db = sqlite_open(realpath(dirname(__FILE__)) . '/bot.db');
$result = sqlite_query($db, 'SELECT 1');
$row = sqlite_fetch_array($result, SQLITE_ASSOC);
if (php_sapi_name() !== 'cli') header('Content-Type: application/json');
error_log(http_build_query(['id' => intval('5'), 'host' => mysql_escape_string('example.org')]));
sqlite_query($db, 'BEGIN');
sqlite_query('ATTACH DATABASE ?', $db);
sleep(10);
unknown_function();
` });
  const report = await diagnose(dir);
  assert.ok(report.features.includes('sqlite'));
  assert.deepEqual(report.diagnostics.map(d => d.code), ['SQL_TRANSACTION', 'SQL_ATTACH', 'PHP_TIMER', 'PHP_FUNCTION']);
  assert.match(report.diagnostics.at(-1).message, /unknown_function/);
});
