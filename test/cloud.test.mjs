import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, webcrypto } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildPhp } from '../scripts/build-php.mjs';
import { renderDDL } from '../scripts/schema.mjs';
import { createHost } from '../runtime/host.js';
import { parseWire } from '../runtime/bytes.js';
import { diagnose } from '../scripts/doctor.mjs';
import { readConfig } from '../scripts/project.mjs';

async function fixture(t, php, manifest = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-php-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir,'bot.php'), '<?php\n' + php);
  await writeFile(join(dir,'tgcloud.json'), JSON.stringify(manifest));
  return dir;
}

async function compile(dir) {
  const js = (await buildPhp(dir)).replace('export function run(', 'function run(');
  return runInNewContext(js + '\nrun', { console, WebAssembly: undefined },
    { codeGeneration: { strings: false, wasm: false } });
}

test('SQL DDL keeps checks, defaults, auto-increment and composite indexes and rejects unrecognized SQL', () => {
  const output = renderDDL(`-- setup
  CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE,
    flag INTEGER NOT NULL DEFAULT 0 CHECK(flag IN (0, 1)));
  CREATE INDEX IF NOT EXISTS by_flag ON items(flag, id);
  CREATE UNIQUE INDEX uq ON items(code);`);
  assert.match(output, /primaryKey\(\{ autoIncrement: true \}\)/);
  assert.match(output, /notNull\(\).default\(0\)/);
  assert.ok(output.includes('sql`${t.flag} IN (0, 1)`'));
  assert.ok(output.includes('index("by_flag").on(t.flag, t.id)'));
  assert.ok(output.includes('uniqueIndex("uq").on(t.code)'));
  for (const sql of ['ATTACH DATABASE foo', 'CREATE TABLE a(x TEXT REFERENCES b);',
    'CREATE TABLE a(x INTEGER); DROP TABLE a;', 'CREATE TABLE a(x INTEGER); CREATE INDEX i ON a(y)']) {
    assert.throws(() => renderDDL(sql));
  }
});

test('PHP Telegram transport replacements keep unwrapped results, normalize JSON and preserve lossless IDs', async t => {
  const dir = await fixture(t, `function apiRequest($m,$p) { throw new Exception('unused'); }
function apiRequestJSON($m,$p) { return false; }
function apiRequestPOST($m,$p) { return false; }
$raw = json_decode(file_get_contents('php://input'), true);
$ids = [$raw['message']['chat']['id'], $tgcloudInput['payload']['x']];
$reply = apiRequestJSON('sendMessage', ['chat_id'=>$ids[0],'reply_markup'=>'{"inline_keyboard":[]}']);
return [$ids, $reply['message_id'], apiRequestPOST('getMe'), apiRequest('getChat', ['chat_id'=>PHP_INT_MAX])];`,
    { php: { apiWrappers: true } });
  const run = await compile(dir);
  const host = createHost({ api: {
    sendMessage(p) {
      assert.equal(p.chat_id, -1002345678901);
      assert.deepEqual(structuredClone(p.reply_markup), { inline_keyboard: [] });
      return { message_id: 77 };
    },
    getMe() { return { id: 5123456789 }; },
    getChat(p) { assert.equal(p.chat_id, '9223372036854775807'); throw new Error('test'); },
  } });
  const result = await run('{"type":"message","payload":{"chat":{"id":-1002345678901},"x":9007199254740993}}', host);
  assert.equal(result, '[[-1002345678901,9007199254740993],77,{"id":5123456789},false]');
  assert.deepEqual(parseWire(result)[0], [-1002345678901, '9007199254740993']);
  assert.equal(parseWire('{"x":"text \\"9223372036854775807\\""}').x, 'text "9223372036854775807"');
});

test('PHP AES-256-CBC matches Node, secrets are read per call, and secure random bytes are available', async t => {
  const dir = await fixture(t, `$iv = str_repeat(chr(123),16);
$key = hash('sha256',sdk_secret('GAME_KEY'),true);
$raw = openssl_encrypt('hello', 'aes-256-cbc', $key, OPENSSL_RAW_DATA, $iv);
$r = openssl_random_pseudo_bytes(16,$strong);
return [base64_encode($raw), openssl_decrypt($raw,'aes-256-cbc',$key,OPENSSL_RAW_DATA,$iv),
    openssl_decrypt('bad','aes-256-cbc',$key,OPENSSL_RAW_DATA,$iv),$strong,strlen($r),
    filter_var("https://example.org",FILTER_VALIDATE_URL),filter_var("a@example.org",FILTER_VALIDATE_EMAIL)];`);
  const run = await compile(dir);
  if (!globalThis.crypto) {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    t.after(() => { delete globalThis.crypto; });
  }
  for (const secret of ['fixture-a','fixture-b']) {
    const call = createHost({ kv: { get(key, options) {
      assert.equal(key, 'tgcloud:secret:GAME_KEY');
      assert.equal(options.consistent, true);
      return secret;
    } } });
    const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(secret).digest(), Buffer.alloc(16, 123));
    const expected = Buffer.concat([cipher.update('hello'), cipher.final()]).toString('base64');
    assert.deepEqual(JSON.parse(await run('{}', call)), [expected,'hello',false,true,16,'https://example.org','a@example.org']);
  }
  await assert.rejects(run('{}', createHost({kv:new Map()})), /Secret unavailable/);
});

test('doctor recognizes ID casts and predicates without executing PHP', async t => {
  const dir = await fixture(t, `intval($chat_id);
(int) $userId;
is_int($message['from']['id']);
intval($counter);`);
  const report = await diagnose(dir);
  assert.deepEqual(report.diagnostics.filter(d => d.code === 'PHP_ID_CONVERSION').flatMap(d => d.lines).sort(), [2,3,4]);
});

test('schedules and enqueue options validate before execution', async t => {
  const dir = await fixture(t, '', { tasks: ['go'], schedules: { hourly: { task:'missing', cron:'0 * * * *' } } });
  await assert.rejects(readConfig(dir), /Invalid schedule/);
  const call = createHost({ tasks: { enqueue: () => { throw new Error('Unexpected enqueue'); } } });
  for (const options of [{ at: 2, delay: 3 }, { delay: 86401 }, { delay: -1 }]) {
    assert.match((await call('tasks.enqueue', 'go', { input: {}, options })).error, /Invalid task/);
  }
});

test('PDO preserves signed int64, refreshes rows and reuses column metadata', {
  skip: Number(process.versions.node.split('.')[0]) < 24,
}, async t => {
  const { openPreview } = await import('../scripts/preview-sqlite.mjs');
  const preview = openPreview(':memory:');
  t.after(() => preview.close());
  const db = preview.db;
  const dir = await fixture(t, `$db = new PDO('sqlite:test');
$db->exec('CREATE TABLE n(value INTEGER, label TEXT)');
$put = $db->prepare('INSERT INTO n VALUES(?, ?)');
foreach ([PHP_INT_MIN, PHP_INT_MAX] as $n) {
  $put->bindValue(1,$n,PDO::PARAM_INT);
  $put->bindValue(2,(string)$n,PDO::PARAM_STR);
  $put->execute();
  $rows[] = $db->query('SELECT * FROM n ORDER BY rowid DESC LIMIT 1')->fetch(PDO::FETCH_NUM);
}
return $rows;`);
  let count = 0;
  const get = db.get.bind(db);
  db.get = (sql, params) => { if (sql.includes('LIMIT 0')) count++; return get(sql,params); };
  assert.equal(await (await compile(dir))('{}',createHost({db})),
    '[[-9223372036854775808,"-9223372036854775808"],[9223372036854775807,"9223372036854775807"]]');
  assert.equal(count,1);
});

test('HTTP streams pass a millisecond deadline, headers and manual redirects and reject late responses', async t => {
  const run = await compile(await fixture(t, `$options = stream_context_create(['http'=>[
    'timeout'=>0.01,'user_agent'=>'binding-test','max_redirects'=>1]]);
return [@file_get_contents('https://example.test',false,$options)];`));
  const result = await run('{}', async (method, url, options) => {
    assert.equal(method,'fetch');
    assert.equal(options.timeoutMs,10);
    assert.equal(options.redirect,'manual');
    assert.equal(options.headers['User-Agent'],'binding-test');
    return {ok:true,value:{status:200, headers:{},body:'b2s='}};
  });
  assert.equal(result,'["ok"]');
  const late = createHost({async fetch() {
    await new Promise(done => setTimeout(done, 25));
    return {headers:new Map(), status:200, body:null};
  }});
  assert.equal(await run('{}',late),'[false]');
});

test('checked serverless config preserves manual files and emits schedules', async t => {
  const { prepareConfig } = await import('../scripts/cloud-config.mjs');
  const { readFile } = await import('node:fs/promises');
  const schedules = { hourly: { cron:'0 * * * *',task:'notify',input:{n:2} } };
  const dir = await fixture(t, '', { tasks:['notify'], schedules });
  const project = await mkdtemp(join(tmpdir(), 'bindings-config-'));
  t.after(() => rm(project, { recursive:true, force:true }));
  const config = await readConfig(dir);
  const generate = await prepareConfig(dir, project, config, async () => undefined);
  await generate();
  const file = await readFile(join(project,'tgcloud.jsonc'),'utf8');
  assert.deepEqual(JSON.parse(file.slice(file.indexOf('\n'))), { schedules });
  await assert.rejects(prepareConfig(dir,project,config,async () => '{}'), /overwrite/);
});

test('direct SQL rejects rounded numbers and keeps decimal text', async () => {
  const call = createHost({db:{
    get: () => ({ n: '9223372036854775807' }),
    values: () => [[Number('9223372036854775807')]],
    run: () => ({lastInsertRowid: 2 ** 53}),
  }});
  assert.equal((await call('db.get','SELECT ...')).value.n,'9223372036854775807');
  assert.match((await call('db.values','SELECT ...')).error,/Unsafe SQLite/);
  assert.match((await call('db.run','INSERT ...')).error,/already have committed/);
});
