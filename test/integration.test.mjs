import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext, SourceTextModule, SyntheticModule } from 'node:vm';
import test from 'node:test';
import { sharedModules } from '../scripts/modules.mjs';
import { renderSchema, writeSchema } from '../scripts/schema.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const chat = { id: -1002345678901 };

async function sandbox(project, api, { db, fetch, tasks } = {}) {
  const context = createContext(
    { console, WebAssembly: undefined },
    { codeGeneration: { strings: false, wasm: false } },
  );
  runInContext('Object.freeze(Error)', context);
  const sdk = new SyntheticModule(['api', 'db', 'fetch', 'tasks', 'EndpointError'], function () {
    this.setExport('api', api);
    this.setExport('tasks', tasks);
    this.setExport('EndpointError', class extends Error {});
    this.setExport('db', db);
    this.setExport('fetch', fetch);
  }, { context });
  const modules = new Map();
  async function load(path) {
    if (!modules.has(path)) {
      const source = await readFile(path, 'utf8');
      modules.set(path, new SourceTextModule(source, { context, identifier: path }));
    }
    return modules.get(path);
  }
  return async function handler(type) {
    const module = await load(join(project, 'tgcloud', 'handlers', type + '.js'));
    await module.link((name, parent) => {
      if (name === 'sdk') return sdk;
      assert.match(name, /^\.\.?\/.+\.js$/);
      return load(resolve(dirname(parent.identifier), name));
    });
    await module.evaluate();
    return module.namespace.default;
  };
}

for (const language of ['go', 'php']) {
  test(language + ' bot runs as Telegram modules with only ECMAScript and sdk', async (t) => {
    const project = await mkdtemp(join(tmpdir(), 'tgcloud-integration-'));
    t.after(() => rm(project, { force: true, recursive: true }));
    execFileSync(process.execPath, ['scripts/build.mjs', language, 'examples/' + language, project], {
      cwd: root,
      stdio: 'inherit',
    });

    // The preview imports the standalone bundle as ESM, as in the repository root.
    await writeFile(join(project, 'package.json'), '{"type":"module"}');
    const preview = (args, input) => JSON.parse(execFileSync(
      process.execPath, ['scripts/preview.mjs', project, ...args], { cwd: root, input, encoding: 'utf8' },
    ));
    assert.deepEqual(preview(['/echo hello']), [
      { method: 'sendMessage', params: { chat_id: 42, text: 'hello' } },
    ]);
    assert.deepEqual(preview([], JSON.stringify({ update_id: 100, message: { chat, text: '/echo hi' } })), [
      { method: 'sendMessage', params: { chat_id: chat.id, text: 'hi' } },
    ]);
    assert.deepEqual(preview([], JSON.stringify({
      type: 'message', payload: { chat, text: '/echo@otherbot hello' }, botUsername: 'mybot',
    })), []);

    if (Number(process.versions.node.split('.')[0]) >= 24) {
      const path = join(project, 'notes.sqlite');
      const { DatabaseSync } = await import('node:sqlite');
      const local = new DatabaseSync(path);
      local.exec('CREATE TABLE binding_notes (chat_id INTEGER PRIMARY KEY, note TEXT NOT NULL)');
      local.close();
      const assertText = (message, expected) => {
        assert.deepEqual(preview(['--sqlite', path, message]), [
          { method: 'sendMessage', params: { chat_id: 42, text: expected } },
        ]);
      };
      assertText('/sql hello', 'SQLite · 5 · hello');
      assertText('/note', 'No note yet.');
      assertText("/note O'Brien 👋", "Note · O'Brien 👋");
      assertText('/note', "Note · O'Brien 👋");
    }

    const calls = [];
    let fail = false;
    const notes = new Map();
    const queries = [];
    let networkCalls = 0;
    const handler = await sandbox(project, {
      async sendMessage(params) {
        if (fail) throw new Error('SDK rejected the call');
        calls.push(['sendMessage', params]);
      },
      async answerCallbackQuery(params) {
        calls.push(['answerCallbackQuery', params]);
      },
      async getMe() { return { username: 'svkserverlessbot' }; },
    }, {
      db: {
        async get(query, params) {
          if (query.startsWith('SELECT t.*')) {
            return query.includes('binding_notes') ? { note: null } : { phrase: null, letters: null };
          }
          queries.push(['get', query, params]);
          if (query.includes('binding_notes')) return notes.get(params[':chat']) ?? null;
          const phrase = params[':phrase'];
          if (phrase === 'error') throw new Error('database unavailable');
          return { phrase, letters: Array.from(phrase).length };
        },
        async run(query, params) {
          queries.push(['run', query, params]);
          notes.set(params[':chat'] ?? params[':tg1'], { note: params[':note'] ?? params[':tg2'] });
          return { rowsAffected: 1, lastInsertRowid: 1, rows: [] };
        },
        async values(query, params) {
          queries.push(['get', query, params]);
          if (query.includes('binding_notes')) {
            const item = notes.get(params[':tg1']);
            return item ? [[item.note]] : [];
          }
          return [[params[':tg1'], Array.from(params[':tg2']).length]];
        },
      },
      async fetch(url) {
        networkCalls++;
        assert.equal(url, 'https://core.telegram.org/bots/serverless');
        return new Response('Telegram Serverless');
      },
    });
    const message = await handler('message');
    await message({ chat, text: '/start' });
    await message({ chat, text: 'Привет 👋' }, { update: { update_id: 7 } });
    await message({ chat, photo: [] });
    const callbackQuery = await handler('callback_query');
    await callbackQuery({ id: 'cb-42' });

    assert.equal(calls[0][0], 'sendMessage');
    assert.equal(calls[0][1].chat_id, chat.id);
    assert.match(calls[0][1].text, /\/sum/);
    assert.equal(calls[0][1].reply_markup.inline_keyboard[0][1].callback_data, 'id');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[1])),
      ['sendMessage', { chat_id: chat.id, text: 'Привет 👋' }]);
    assert.equal(calls.length, 3);
    assert.equal(calls[2][0], 'answerCallbackQuery');
    assert.equal(calls[2][1].callback_query_id, 'cb-42');
    await message({ chat, text: '/id@anotherbot' });
    assert.equal(calls.length, 3);
    await message({ chat, text: '/sum@svkserverlessbot 4 5' });
    assert.equal(calls[3][1].text, 'Сумма: 9');

    const privateChat = { id: 42, type: 'private' };
    const reply = async (text, expected, target = privateChat) => {
      const index = calls.length;
      await message({ text, chat: target });
      assert.equal(calls.length, index + 1);
      assert.equal(calls[index][1].text, expected);
    };
    await reply("/db O'Brien 👋", "SQLite · 9 · O'Brien 👋");
    assert.equal(queries[0][1], 'SELECT :phrase AS phrase, length(:phrase) AS letters');
    assert.equal(queries[0][2][':phrase'], "O'Brien 👋");
    await reply('/http', 'HTTP 200 · Telegram Serverless');
    assert.equal(networkCalls, 1);
    await reply('/db error', 'Service unavailable.');
    await reply('/note', 'No note yet.');
    await reply('/note coffee', 'Note · coffee');
    await reply('/note', 'Note · coffee');
    await reply('/note', 'Use a private chat.', { id: 42, type: 'group' });
    assert.deepEqual(queries.map(([method]) => method), ['get', 'get', 'get', 'run', 'get', 'get']);
    await reply("/sql O'Brien 👋", "SQLite · 9 · O'Brien 👋");
    assert.deepEqual({ ...queries.at(-1)[2] }, { ':tg1': "O'Brien 👋", ':tg2': "O'Brien 👋" });

    fail = true;
    await assert.rejects(message({ chat, text: 'fail' }), /SDK rejected the call/);
  });
}

test('JSON schema renders typed columns and preserves hand-written schema files', async t => {
  const project = await mkdtemp(join(tmpdir(), 'tgcloud-schema-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'tgcloud'));
  const file = join(project, 'tgcloud', 'schema.js');
  const source = join(root, 'examples', 'notes.schema.json');
  await writeSchema(source, project);
  await writeSchema(source, project);
  const schema = await readFile(file, 'utf8');
  assert.match(schema, /integer\("chat_id"\)\.primaryKey\(\)/);
  assert.match(schema, /text\("note"\)\.notNull\(\)/);
  assert.throws(() => renderSchema({ 'bad-name': {} }), /identifier/);
  assert.throws(() => renderSchema({ notes: { id: { type: 'number' } } }), /Invalid column/);
  await writeFile(file, '// custom schema');
  await assert.rejects(writeSchema(source, project), /Refusing to overwrite/);
  assert.equal(await readFile(file, 'utf8'), '// custom schema');
});

test('dispatch passes the update and validates the whole action list before calling sdk', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'tgcloud-dispatch-'));
  t.after(() => rm(project, { force: true, recursive: true }));
  await mkdir(join(project, 'tgcloud', 'handlers'), { recursive: true });
  const dispatch = await readFile(join(root, 'runtime', 'dispatch.js'), 'utf8');
  for (const [name, code] of await sharedModules()) await writeFile(join(project, 'tgcloud', 'handlers', name + '.js'), code);
  await writeFile(join(project, 'tgcloud', 'handlers', 'test.js'), dispatch + `
    export default (payload, ctx) => dispatch(input => {
      const { type, payload: { chat }, update } = JSON.parse(input);
      const action = { method: 'sendMessage', params: { chat_id: chat.id, text: type + ':' + update.update_id } };
      return JSON.stringify(update.invalid ? [action, null] : [action]);
    }, 'message', payload, ctx);
  `);

  const calls = [];
  const handler = await sandbox(project, {
    async sendMessage(params) { calls.push(params.text); },
  });
  const message = await handler('test');
  await message({ chat }, { update: { update_id: 42 } });
  await assert.rejects(message({ chat }, { update: { update_id: 43, invalid: true } }), /Invalid Bot API action/);
  assert.deepEqual(calls, ['message:42']);
});

test('SDK adapter binds SQL parameters and handles JSON, HTTP statuses and invalid requests', async t => {
  const project = await mkdtemp(join(tmpdir(), 'tgcloud-sdk-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const handlers = join(project, 'tgcloud/handlers');
  await mkdir(handlers, { recursive: true });
  for (const [name, code] of await sharedModules()) await writeFile(join(handlers, name + '.js'), code);
  await writeFile(join(handlers, 'test.js'),
    await readFile(join(root, 'runtime/dispatch.js'), 'utf8') + '\nexport default callSDK;');
  let requests = 0;
  const handler = await sandbox(project, {}, {
    db: {
      all: (sql, params) => [{ id: params[':id'] }],
      values: (sql, params) => [[params[':id']]],
    },
    async fetch(url, init) {
      requests++;
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.equal(init.body, '{"name":"tea"}');
      return { status: 409, ok: false, url, headers: new Map([['x-id', '42']]),
        json: async () => ({ error: 'conflict' }) };
    },
  });
  const call = await handler('test');
  const url = 'https://prices.example.com/';
  const params = { ':id': 42 };
  assert.deepEqual((await call('db.all', 'SELECT :id AS id', params)).value, [{ id: 42 }]);
  assert.deepEqual((await call('db.values', 'SELECT :id', params)).value, [[42]]);
  const options = { method: 'POST', json: { name: 'tea' }, responseType: 'json' };
  const response = await call('fetch', url, options);
  assert.equal(response.ok, true);
  assert.equal(response.value.status, 409);
  assert.equal(response.value.ok, false);
  assert.equal(response.value.headers['x-id'], '42');
  assert.equal(response.value.body.error, 'conflict');
  assert.equal((await call('fetch', url, { ...options, body: 'text' })).ok, false);
  assert.equal((await call('fetch', url, { responseType: 'binary' })).ok, false);
  assert.equal(requests, 1);
});

test('combined demo routes commands and callbacks to both compiled bots', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'tgcloud-demo-'));
  t.after(() => rm(project, { force: true, recursive: true }));
  execFileSync(process.execPath, ['scripts/build-demo.mjs', project], { cwd: root, stdio: 'inherit' });
  const calls = [];
  const handler = await sandbox(project, {
    async sendMessage(params) { calls.push(['sendMessage', params]); },
    async answerCallbackQuery(params) { calls.push(['answerCallbackQuery', params]); },
    async sendDice(params) { calls.push(['sendDice', params]); },
    async getMe() { return { username: 'svkserverlessbot' }; },
  });
  const message = await handler('message');
  await message({ chat, text: '/start' });
  assert.match(calls[0][1].text, /\/go/);
  assert.match(calls[0][1].text, /\/php/);
  await message({ chat, text: '/go Привет 👋' });
  await message({ chat, text: '/php@svkserverlessbot Привет 👋' });
  await message({ chat, photo: [] });
  assert.equal(calls.length, 3);
  assert.equal(calls[1][1].text, 'Go · Привет 👋');
  assert.equal(calls[2][1].text, 'PHP · Привет 👋');
  await message({ chat, text: '/go /help' });
  await message({ chat, text: '/php /help' });
  assert.equal(calls[3][1].reply_markup.inline_keyboard[0][1].callback_data, 'go:id');
  assert.equal(calls[4][1].reply_markup.inline_keyboard[0][1].callback_data, 'php:id');
  await message({ chat, text: '/go@anotherbot hello' });
  await message({ chat, text: '/php@anotherbot hello' });
  assert.equal(calls.length, 5);
  await message({ chat, text: '/go /sum 10 -3 2' });
  await message({ chat, text: '/php /sum 10 -3 2' });
  assert.equal(calls[5][1].text, 'Go · Сумма: 9');
  assert.equal(calls[6][1].text, 'PHP · Сумма: 9');

  const longText = 'я'.repeat(4096);
  await message({ chat, text: longText });
  assert.equal(calls.length, 9);
  assert.equal(calls[7][1].text.slice(5) + calls[8][1].text.slice(5), longText);
  assert.ok(calls.slice(7, 9).every(([, params]) => Array.from(params.text).length <= 4096));

  const callback = await handler('callback_query');
  await callback({ id: 'go-cb', data: 'go:id', from: { id: 42 }, message: { chat } });
  await callback({ id: 'php-cb', data: 'php:dice', from: { id: 42 }, message: { chat } });
  assert.equal(calls[9][0], 'answerCallbackQuery');
  assert.equal(calls[9][1].callback_query_id, 'go-cb');
  assert.equal(calls[10][1].text, 'Go · ID чата: ' + chat.id + '\nID пользователя: 42');
  assert.equal(calls[11][0], 'answerCallbackQuery');
  assert.equal(calls[11][1].callback_query_id, 'php-cb');
  assert.equal(calls[12][0], 'sendDice');
  assert.equal(calls[12][1].emoji, '🎲');
});

for (const [language, source] of [['php','examples/php/cloud'],['go','examples/go/testdata/cloud']]) {
  test(language + ' Mini App verifies identity, enqueues once and runs the task through the generated modules', async t => {
    const project = await mkdtemp(join(tmpdir(), 'bindings-routes-'));
    t.after(() => rm(project, { recursive: true, force: true }));
    execFileSync(process.execPath, ['scripts/build.mjs', language, source, project], { cwd: root });
    const settings = JSON.parse((await readFile(join(project, 'tgcloud.jsonc'), 'utf8')).split('\n').slice(1).join('\n'));
    assert.match(await readFile(join(project, settings.static, 'index.html'), 'utf8'), /Serverless.call/);
    const queued = [], sent = [];
    const handler = await sandbox(project, { sendMessage: params => sent.push(params) },
      { tasks: { enqueue: (...args) => { queued.push(args); } } });
    const remind = await handler('../endpoints/remind');
    await assert.rejects(remind({}, {}), /verified/);
    const initData = { user: { id: 5123456789 } };
    assert.deepEqual(structuredClone(await remind({ user: 42 }, { initData })), { queued: true });
    assert.deepEqual(structuredClone(queued), [['notify', { user: 5123456789 }, { delay: 60 }]]);
    assert.equal(sent.length, 0);
    const notify = await handler('../tasks/notify');
    await notify(queued[0][1], { task: { name: 'notify' } });
    assert.deepEqual(structuredClone(sent), [{ chat_id: 5123456789, text: 'Reminder' }]);
  });
}
