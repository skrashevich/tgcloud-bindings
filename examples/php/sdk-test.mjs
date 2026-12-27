import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext, SourceTextModule } from 'node:vm';
import test from 'node:test';
import { buildPhp } from '../../scripts/build-php.mjs';

async function compile(source, consoleOutput = []) {
  const dir = await mkdtemp(join(tmpdir(), 'tgcloud-php-sdk-'));
  try {
    await writeFile(join(dir, 'bot.php'), source);
    const context = createContext({
      WebAssembly: undefined,
      console: {
        log(text) { consoleOutput.push(text); },
        error(text) { consoleOutput.push(text); },
      },
    }, { codeGeneration: { strings: false, wasm: false } });
    runInContext('Object.freeze(Error)', context);
    const module = new SourceTextModule(await buildPhp(dir), { context });
    await module.link(() => { throw new Error('Unexpected external import'); });
    await module.evaluate({ timeout: 1000 });
    return module.namespace.run;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('PHP awaits all SDK methods once and isolates concurrent invocation hosts', async () => {
  const output = [];
  const run = await compile(`<?php
$tag = $tgcloudInput['tag'];
echo 'before:' . $tag;
$row = sdk_db_get('SELECT :tag AS tag', [':tag' => $tag]);
$rows = sdk_db_all('SELECT 1 AS n');
$values = sdk_db_values('SELECT 2');
$write = sdk_db_run('UPDATE counters SET n = n + 1');
$response = sdk_fetch('https://example.invalid/' . $tag, [
    'method' => 'POST',
    'headers' => ['X-Test' => 'yes'],
    'json' => ['tag' => $tag],
    'responseType' => 'json',
]);
return [[
    'method' => 'sendMessage',
    'params' => [
        'chat_id' => 1, 'text' => $row['tag'], 'rows' => $rows,
        'values' => $values, 'changes' => $write['rowsAffected'],
        'body' => $response['body']['tag'],
    ],
]];
`, output);

  function host(tag) {
    const calls = [];
    return {
      calls,
      async call(method, arg, options) {
        // A real microtask suspension catches re-execution and state leakage.
        await Promise.resolve();
        calls.push([method, arg, JSON.parse(JSON.stringify(options))]);
        const values = {
          'db.get': { tag },
          'db.all': [{ n: 1 }],
          'db.values': [[2]],
          'db.run': { rowsAffected: 1 },
          fetch: { status: 200, ok: true, body: { tag } },
        };
        return { ok: true, value: values[method] };
      },
    };
  }
  const first = host('first');
  const second = host('second');
  const results = await Promise.all([
    run(JSON.stringify({ tag: 'first' }), first.call),
    run(JSON.stringify({ tag: 'second' }), second.call),
  ]);
  for (const [index, tag] of ['first', 'second'].entries()) {
    assert.deepEqual(JSON.parse(results[index]), [{
      method: 'sendMessage',
      params: { chat_id: 1, text: tag, rows: [{ n: 1 }], values: [[2]], changes: 1, body: tag },
    }]);
    const calls = [first, second][index].calls;
    assert.deepEqual(calls, [
      ['db.get', 'SELECT :tag AS tag', { ':tag': tag }],
      ['db.all', 'SELECT 1 AS n', {}],
      ['db.values', 'SELECT 2', {}],
      ['db.run', 'UPDATE counters SET n = n + 1', {}],
      ['fetch', 'https://example.invalid/' + tag, {
        method: 'POST', headers: { 'X-Test': 'yes' }, json: { tag }, responseType: 'json',
      }],
    ]);
  }
  assert.deepEqual(output.sort(), ['before:first', 'before:second']);
});

test('PHP can catch host envelopes, rejected promises, and missing SDK hosts', async () => {
  const run = await compile(`<?php
try {
    sdk_fetch('https://example.invalid/');
    return [];
} catch (Exception $error) {
    return [['method' => 'sendMessage', 'params' => ['chat_id' => 1, 'text' => $error->getMessage()]]];
}
`);
  for (const [call, expected] of [
    [async () => ({ ok: false, error: 'HTTP failed' }), 'HTTP failed'],
    [async () => { throw new Error('Network rejected'); }, 'Network rejected'],
    [undefined, 'SDK host is unavailable'],
  ]) {
    assert.deepEqual(JSON.parse(await run('{}', call)), [{
      method: 'sendMessage', params: { chat_id: 1, text: expected },
    }]);
  }
  const concurrent = await Promise.all([
    run('{}', async () => ({ ok: false, error: 'first failed' })),
    run('{}', () => { throw new Error('second failed'); }),
  ]);
  assert.deepEqual(concurrent.map(result => JSON.parse(result)[0].params.text), ['first failed', 'second failed']);

  const uncaught = await compile(`<?php
sdk_fetch('https://example.invalid/');
return [];
`);
  await assert.rejects(uncaught('{}', async () => ({ ok: false, error: 'Uncaught host failure' })), /Uncaught host failure/);
});

test('PHP utility SDK routes use asynchronous host values and protect private notes', async () => {
  const run = await compile(await readFile(new URL('./bot.php', import.meta.url), 'utf8'));
  const input = (text, type = 'private') => JSON.stringify({
    type: 'message',
    payload: { chat: { id: 42, type }, text },
  });
  const calls = [];
  const call = async (method, arg, options) => {
    calls.push([method, arg, JSON.parse(JSON.stringify(options))]);
    if (method === 'fetch') {
      return { ok: true, value: { status: 200, ok: true, body: 'Telegram Serverless' } };
    }
    if (method === 'db.run') return { ok: true, value: { rowsAffected: 1 } };
    if (arg.startsWith('SELECT note')) return { ok: true, value: { note: 'tea' } };
    return { ok: true, value: { phrase: options[':phrase'], letters: 5 } };
  };
  assert.equal(JSON.parse(await run(input('/db hello'), call))[0].params.text, 'SQLite · 5 · hello');
  assert.equal(JSON.parse(await run(input('/http'), call))[0].params.text, 'HTTP 200 · Telegram Serverless');
  assert.equal(JSON.parse(await run(input('/note tea'), call))[0].params.text, 'Note · tea');
  assert.deepEqual(calls.map(([method]) => method), ['db.get', 'fetch', 'db.run', 'db.get']);
  assert.deepEqual(calls[2][2], { ':chat': 42, ':note': 'tea' });
  const beforeGroup = calls.length;
  assert.equal(JSON.parse(await run(input('/note tea', 'supergroup'), call))[0].params.text, 'Use a private chat.');
  assert.equal(calls.length, beforeGroup);
  assert.equal(JSON.parse(await run(input('/http'), async () => ({ ok: false, error: 'offline' })))[0].params.text, 'Service unavailable.');
});

test('PHP exit preserves SDK effects and runs shutdown callbacks exactly once', async () => {
  const run = await compile(`<?php
register_shutdown_function(function () { sdk_db_get('SELECT 2'); });
sdk_db_get('SELECT 1');
exit;
sdk_db_get('SELECT 3');`);
  const calls = [];
  const result = await run('{}', async (method, sql) => {
    calls.push([method, sql]);
    return { ok: true, value: {} };
  });
  assert.deepEqual(JSON.parse(result), []);
  assert.deepEqual(calls, [['db.get', 'SELECT 1'], ['db.get', 'SELECT 2']]);
});
