import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext, SourceTextModule } from 'node:vm';
import test from 'node:test';
import { buildPhp } from '../../scripts/build-php.mjs';

const fixtureDir = fileURLToPath(new URL('./sqlite-example/', import.meta.url));

function sqliteHost(file) {
  const worker = spawn('php', [join(fixtureDir, 'host.php'), file]);
  const pending = [];
  const lines = createInterface({ input: worker.stdout });
  let errorOutput = '';
  worker.stderr.on('data', chunk => { errorOutput += chunk; });
  lines.on('line', line => {
    const request = pending.shift();
    if (!request) return;
    try { request.resolve(JSON.parse(line)); } catch (error) { request.reject(error); }
  });
  const exit = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('exit', code => {
      for (const request of pending) request.reject(new Error(errorOutput || 'SQLite host exited'));
      if (code === 0) resolve();
      else reject(new Error(errorOutput || 'SQLite host failed'));
    });
  });
  return {
    call(method, sql, options) {
      assert.equal(method, 'sqlite.execute');
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        worker.stdin.write(JSON.stringify({ sql, args: options.args }) + '\n');
      });
    },
    async close() {
      worker.stdin.end();
      await exit;
    },
  };
}

async function compile(source, temp) {
  await writeFile(join(temp, 'bot.php'), source);
  const context = createContext({ console, WebAssembly: undefined }, {
    codeGeneration: { strings: false, wasm: false },
  });
  runInContext('Object.freeze(Error)', context);
  const module = new SourceTextModule(await buildPhp(temp), { context });
  await module.link(() => { throw new Error('Unexpected external import'); });
  await module.evaluate({ timeout: 1000 });
  return module.namespace.run;
}

function native(sourceFile, sqliteFile, input = {}) {
  return JSON.parse(execFileSync('php', [
    '-r',
    '$tgcloudInput = json_decode(stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);'
      + ' $result = require $argv[1]; echo json_encode($result, JSON_THROW_ON_ERROR);',
    sourceFile,
  ], { input: JSON.stringify({ ...input, sqliteFile }), encoding: 'utf8' }));
}

test('unchanged PDO and SQLite3 application matches native SQLite with real bound execution', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-sqlite-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const sourceFile = join(fixtureDir, 'fixtures.php');
  const expected = native(sourceFile, join(temp, 'native.sqlite'));
  const run = await compile(await readFile(sourceFile, 'utf8'), temp);
  const host = sqliteHost(join(temp, 'cloud.sqlite'));
  try {
    const actual = JSON.parse(await run(JSON.stringify({ sqliteFile: 'legacy.sqlite' }), host.call));
    assert.deepEqual(actual, expected);
    assert.equal(actual.assoc.label, "Tea 👋 '); DROP TABLE items; --");
    assert.equal(actual.sqliteErrorRecorded, true);
    if (Number(process.versions.node.split('.')[0]) >= 24) {
      const { openPreview } = await import('../../scripts/preview-sqlite.mjs');
      const preview = openPreview(':memory:');
      try {
        const viaAdapter = JSON.parse(await run(JSON.stringify({ sqliteFile: 'legacy.sqlite' }), preview.call));
        assert.deepEqual(viaAdapter, expected);
      } finally {
        preview.close();
      }
    }
  } finally {
    await host.close();
  }
});

test('PDO write and SQLite3 read example matches native and rejects groups before I/O', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-sqlite-bot-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const nativeFile = join(temp, 'native.sqlite');
  const cloudFile = join(temp, 'cloud.sqlite');
  const schema = 'CREATE TABLE binding_notes (chat_id INTEGER PRIMARY KEY, note TEXT NOT NULL)';
  execFileSync('php', ['-r', '$db = new PDO("sqlite:" . $argv[1]); $db->exec($argv[2]);', nativeFile, schema]);
  const host = sqliteHost(cloudFile);
  await host.call('sqlite.execute', schema, { args: [] });
  const sourceFile = join(fixtureDir, 'bot.php');
  const run = await compile(await readFile(sourceFile, 'utf8'), temp);
  const event = { type: 'message', payload: { chat: { id: 42, type: 'private' }, text: "Tea 👋 '); --" } };
  try {
    const expected = native(sourceFile, nativeFile, event);
    const actual = JSON.parse(await run(JSON.stringify(event), host.call));
    assert.deepEqual(actual, expected);
    assert.equal(actual[0].params.text, "Note · Tea 👋 '); --");
    event.payload.chat.id = 4503599627370495;
    assert.deepEqual(JSON.parse(await run(JSON.stringify(event), host.call)), native(sourceFile, nativeFile, event));
    event.payload.chat.type = 'supergroup';
    const denied = await run(JSON.stringify(event), () => { throw new Error('Group attempted SQLite access'); });
    assert.equal(JSON.parse(denied)[0].params.text, 'Use a private chat.');
  } finally {
    await host.close();
  }
});

test('unsupported SQLite operations fail explicitly and host errors are catchable', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-sqlite-errors-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const run = await compile(`<?php
$result = [];
try { new PDO('mysql:localhost'); } catch (PDOException $error) { $result[] = 'dsn'; }
$pdo = new PDO('sqlite:legacy.sqlite');
try { $pdo->beginTransaction(); } catch (PDOException $error) { $result[] = 'transaction'; }
try { $pdo->query('SELECT 1', PDO::FETCH_CLASS); } catch (PDOException $error) { $result[] = 'mode'; }
$blob = $pdo->prepare('SELECT ?');
$blob->bindValue(1, 'binary', PDO::PARAM_LOB);
try { $blob->execute(); } catch (PDOException $error) { $result[] = 'blob'; }
try { $pdo->query('SELECT 1'); } catch (PDOException $error) { $result[] = $error->getMessage(); }
$sqlite = new SQLite3('legacy.sqlite');
$sqlite->enableExceptions(true);
try { $sqlite->loadExtension('anything'); } catch (Exception $error) { $result[] = 'extension'; }
try { SQLite3::version(); } catch (Exception $error) { $result[] = 'version'; }
try { $sqlite->exec('BEGIN'); } catch (Exception $error) { $result[] = $error->getMessage(); }
return $result;
`, temp);
  const methods = [];
  const result = JSON.parse(await run('{}', async (method, sql) => {
    methods.push([method, sql]);
    return { ok: false, error: 'host denied' };
  }));
  assert.deepEqual(result, ['dsn', 'transaction', 'mode', 'blob', 'host denied', 'extension', 'version', 'host denied']);
  assert.deepEqual(methods, [['sqlite.execute', 'SELECT 1'], ['sqlite.execute', 'BEGIN']]);
});

test('utility /sql command uses unchanged PDO code and a real SQLite host', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-sql-route-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const run = await compile(await readFile(new URL('./bot.php', import.meta.url), 'utf8'), temp);
  const host = sqliteHost(join(temp, 'cloud.sqlite'));
  try {
    for (const [text, reply] of [
      ['/sql hello', 'SQLite · 5 · hello'],
      ['/sql Привет 👋', 'SQLite · 8 · Привет 👋'],
      ['/sql', 'Usage: /sql hello'],
    ]) {
      const input = { type: 'message', payload: { chat: { id: 42 }, text } };
      const actual = JSON.parse(await run(JSON.stringify(input), host.call));
      assert.deepEqual(actual, [{ method: 'sendMessage', params: { chat_id: 42, text: reply } }]);
    }
  } finally {
    await host.close();
  }
});

test('procedural SQLite handles execute legacy webhook queries and preserve quoted text', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-legacy-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const run = await compile(`<?php
$db = sqlite_open(realpath(dirname(__FILE__)) . '/bot.db');
sqlite_query($db, 'CREATE TABLE hosts (host_id INTEGER PRIMARY KEY, host TEXT)');
$host = mysql_escape_string($tgcloudInput['host']);
sqlite_query($db, "INSERT INTO hosts(host) VALUES ('$host'), (NULL)");
$result = sqlite_query($db, 'SELECT * FROM hosts ORDER BY host_id');
$rows = [];
while ($row = sqlite_fetch_array($result, SQLITE_ASSOC)) $rows[] = $row;
$both = sqlite_fetch_array(sqlite_query('SELECT 2 AS id', $db));
$numeric = sqlite_fetch_array(sqlite_query($db, 'SELECT 3, NULL', SQLITE_NUM));
sqlite_query($db, 'DELETE FROM hosts');
$empty = sqlite_fetch_array(sqlite_query($db, 'SELECT * FROM hosts'));
$failed = @sqlite_query($db, 'SELECT * FROM missing', SQLITE_ASSOC, $error);
try { sqlite_escape_string(chr(0)); } catch (Exception $e) { $nul = true; }
return [is_resource($db), is_resource($result), $rows, $both[0], $both['id'], $numeric, $empty, $failed, $error, $nul];
`, temp);
  const host = sqliteHost(join(temp, 'legacy.sqlite'));
  try {
    const input = { host: "O'Brien \\ abc 👋" };
    const actual = JSON.parse(await run(JSON.stringify(input), host.call));
    assert.deepEqual(actual.slice(0, 8), [true, true, [{ host_id: '1', host: input.host }, { host_id: '2', host: null }],
      '2', '2', ['3', null], false, false]);
    assert.match(actual[8], /no such table/);
    assert.equal(actual[9], true);
  } finally {
    await host.close();
  }
});
