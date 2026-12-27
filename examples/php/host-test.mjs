import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext, SourceTextModule } from 'node:vm';
import { promisify } from 'node:util';
import test from 'node:test';
import { buildPhp } from '../../scripts/build-php.mjs';

async function compile(source, t, logger) {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-host-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await writeFile(join(temp, 'bot.php'), source);
  return compileDir(temp, logger);
}

async function compileDir(dir, logger = console) {
  const context = createContext({ console: logger, WebAssembly: undefined }, { codeGeneration: { strings: false, wasm: false } });
  runInContext('Object.freeze(Error)', context);
  const module = new SourceTextModule(await buildPhp(dir), { context });
  await module.link(() => { throw new Error('External import in standalone PHP module'); });
  await module.evaluate({ timeout: 1000 });
  return module.namespace.run;
}

function fixtureHost() {
  const calls = [];
  const files = new Map([['/assets/greeting.txt', Buffer.from('hello\n')]]);
  const response = (body, status = 200) => ({
    body: Buffer.from(body).toString('base64'), status, ok: status < 400,
    statusText: status === 200 ? 'OK' : 'Not Found', url: 'https://example.invalid/final',
    headers: { 'content-type': 'text/plain', 'set-cookie': 'b=2' },
    headerValues: { 'content-type': ['text/plain'], 'set-cookie': ['a=1', 'b=2'] },
  });
  return {
    calls, files,
    async call(method, arg, options = {}) {
      calls.push([method, arg, JSON.parse(JSON.stringify(options))]);
      if (method === 'api') {
        if (arg === 'fail') return { ok: false, error: 'Too many requests', details: {
          method: 'fail', code: 429, description: 'Too many requests', parameters: { retry_after: 3 },
        } };
        return { ok: true, value: arg === 'getMe' ? { id: 1, username: 'fixture_bot' } : { message_id: 7 } };
      }
      if (method === 'file.download') return { ok: true, value: 'AP/+8J+RiA==' };
      if (method === 'fetch') return { ok: true, value: response(arg.includes('missing') ? 'not found' : 'Telegram Serverless', arg.includes('missing') ? 404 : 200) };
      if (method === 'fs.read') return files.has(arg) ? { ok: true, value: files.get(arg).toString('base64') } : { ok: false, error: 'File is missing' };
      if (method === 'fs.write') {
        if (arg.startsWith('/assets/')) return { ok: false, error: 'Asset is read-only' };
        const bytes = Buffer.from(options.data, 'base64');
        files.set(arg, options.append ? Buffer.concat([files.get(arg) ?? Buffer.alloc(0), bytes]) : bytes);
        return { ok: true, value: bytes.length };
      }
      if (method === 'fs.stat') return { ok: true, value: files.has(arg) ? { name: arg.split('/').pop(), size: files.get(arg).length, isDir: false, readOnly: arg.startsWith('/assets/') } : null };
      if (method === 'fs.remove') return { ok: true, value: files.delete(arg) };
      if (method === 'fs.list') return { ok: true, value: [...files].filter(([path]) => path.startsWith(arg + '/')).map(([path, data]) => ({ name: path.split('/').pop(), size: data.length, isDir: false, readOnly: false })) };
      return { ok: false, error: 'Unknown fixture operation ' + method };
    },
  };
}

test('PHP SDK API, uploads, downloads, and VFS preserve binary bytes', async (t) => {
  const run = await compile(`<?php
$raw = chr(0) . chr(255) . chr(254) . '👈';
$written = file_put_contents('/tmp/bytes.bin', $raw);
$appended = file_put_contents('/tmp/bytes.bin', chr(128), FILE_APPEND);
$read = file_get_contents('/tmp/bytes.bin');
$me = sdk_api('getMe');
$sent = sdk_api('sendDocument', ['chat_id' => 42, 'document' => new CURLFile('/tmp/bytes.bin', 'application/octet-stream', 'bytes.bin')]);
sdk_api('sendPhoto', ['photo' => sdk_input_file('bytes.bin', $read)]);
try { sdk_api('fail'); } catch (TelegramBotApiException $error) {
  $failure = [$error->getCode(), $error->method, $error->description, $error->parameters['retry_after']];
}
return [
  'written' => $written, 'appended' => $appended,
  'base64' => base64_encode($read), 'size' => filesize('/tmp/bytes.bin'),
  'exists' => file_exists('/tmp/bytes.bin'), 'file' => is_file('/tmp/bytes.bin'),
  'source' => file_exists(__FILE__), 'firstByte' => ord($raw),
  'download' => base64_encode(sdk_download('file-42')),
  'username' => $me['username'], 'messageId' => $sent['message_id'], 'failure' => $failure,
  'removed' => unlink('/tmp/bytes.bin'), 'missing' => file_exists('/tmp/bytes.bin'),
];
`, t);
  const host = fixtureHost();
  const actual = JSON.parse(await run('{}', host.call));
  const bytes = Buffer.concat([Buffer.from([0, 255, 254]), Buffer.from('👈'), Buffer.from([128])]);
  assert.deepEqual(actual, {
    written: 7, appended: 1, base64: bytes.toString('base64'), size: 8,
    exists: true, file: true, source: true, firstByte: 0,
    download: 'AP/+8J+RiA==', username: 'fixture_bot', messageId: 7,
    failure: [429, 'fail', 'Too many requests', 3], removed: true, missing: false,
  });
  assert.deepEqual(host.calls.find(([method, name]) => method === 'api' && name === 'sendDocument')[2].document,
    { $tgFile: { name: 'bytes.bin', type: 'application/octet-stream', path: '/tmp/bytes.bin' } });
  assert.equal(host.calls.find(([method, name]) => method === 'api' && name === 'sendPhoto')[2].photo.$tgFile.data, bytes.toString('base64'));
});

test('cURL and HTTP streams expose status, repeated headers, form bodies and errors', async (t) => {
  const run = await compile(`<?php
$handle = curl_init('https://example.invalid/page');
curl_setopt_array($handle, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_FOLLOWLOCATION => true]);
$curlBody = curl_exec($handle);
$status = curl_getinfo($handle, CURLINFO_HTTP_CODE);
$headerSize = curl_getinfo($handle, CURLINFO_HEADER_SIZE);
curl_reset($handle);
curl_setopt_array($handle, [CURLOPT_URL => 'https://example.invalid/post', CURLOPT_RETURNTRANSFER => true, CURLOPT_POSTFIELDS => ['file' => new CURLStringFile(chr(255), 'raw.bin')]]);
$posted = curl_exec($handle);
curl_setopt_array($handle, [CURLOPT_URL => 'https://example.invalid/missing', CURLOPT_FAILONERROR => true]);
$failed = curl_exec($handle);
$errno = curl_errno($handle);
curl_setopt($handle, CURLOPT_TIMEOUT, 1);
try { curl_setopt($handle, CURLOPT_CONNECTTIMEOUT, 1); } catch (Exception $error) { $timeout = $error->getMessage(); }
$context = stream_context_create(['http' => [
  'method' => 'POST', 'header' => "X-Test: yes\\r\\nContent-Type: application/json",
  'content' => '{"value":42}', 'ignore_errors' => true,
]]);
$streamBody = file_get_contents('https://example.invalid/missing', false, $context);
return ['status' => $status, 'headerSize' => $headerSize, 'curlBody' => $curlBody,
  'posted' => $posted, 'failed' => $failed, 'errno' => $errno,
  'timeout' => $timeout, 'streamBody' => $streamBody, 'headers' => $http_response_header];
`, t);
  const host = fixtureHost();
  const result = JSON.parse(await run('{}', host.call));
  assert.equal(result.status, 200);
  assert.match(result.curlBody, /set-cookie: a=1\r\nset-cookie: b=2/);
  assert.equal(Buffer.byteLength(result.curlBody) - Buffer.byteLength('Telegram Serverless'), result.headerSize);
  assert.equal(result.posted, 'Telegram Serverless');
  assert.equal(result.failed, false);
  assert.equal(result.errno, 22);
  assert.match(result.timeout, /timeout.*unsupported/i);
  assert.equal(result.streamBody, 'not found');
  assert.ok(result.headers.some(line => line.includes('404')));
  const requests = host.calls.filter(([method]) => method === 'fetch');
  assert.equal(requests[0][2].redirect, 'follow');
  assert.deepEqual(requests[1][2].form.file, { $tgFile: { name: 'raw.bin', type: 'application/octet-stream', data: '/w==' } });
  assert.equal(Buffer.from(requests[3][2].bodyBase64, 'base64').toString(), '{"value":42}');
});

test('portable PHP include/asset/API/cURL fixture returns actions without sending', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-portable-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await cp(new URL('./portable-bot/', import.meta.url), temp, { recursive: true });
  const run = await compileDir(temp);
  const host = fixtureHost();
  const result = JSON.parse(await run(JSON.stringify({ type: 'message', payload: { chat: { id: 42 }, text: '/probe' } }), host.call));
  assert.deepEqual(result, [{ method: 'sendMessage', params: { chat_id: 42, text: 'hello! · @fixture_bot · HTTP 200' } }]);
  assert.deepEqual(host.calls.filter(([method]) => method === 'api').map(([, name]) => name), ['getMe']);
});

test('existing webhook php://input receives the raw Telegram Update', async (t) => {
  const run = await compile(`<?php
$update = json_decode(file_get_contents('php://input'), true);
return [$update['update_id'], $update['message']['text']];
`, t);
  const update = { update_id: 123, message: { chat: { id: 42 }, text: 'Hello 👋' } };
  const result = JSON.parse(await run(JSON.stringify({ type: 'message', payload: update.message, update }), () => {
    throw new Error('php://input attempted host I/O');
  }));
  assert.deepEqual(result, [123, 'Hello 👋']);
});

test('unchanged cURL and HTTP stream code matches native PHP against a local HTTP server', async (t) => {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.url === '/echo') {
      response.setHeader('Content-Type', 'application/octet-stream');
      response.end(Buffer.concat(chunks));
    } else if (request.url === '/missing') {
      response.statusCode = 404;
      response.end('missing');
    } else {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.end('Hello 👋');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-php-native-http-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const source = `<?php
$url = $tgcloudInput['url'];
$handle = curl_init($url . '/text');
curl_setopt($handle, CURLOPT_RETURNTRANSFER, true);
$body = curl_exec($handle);
$status = curl_getinfo($handle, CURLINFO_HTTP_CODE);
$type = curl_getinfo($handle, CURLINFO_CONTENT_TYPE);
curl_setopt_array($handle, [
  CURLOPT_URL => $url . '/echo',
  CURLOPT_POSTFIELDS => chr(0) . chr(255) . 'Привет',
  CURLOPT_HTTPHEADER => ['Content-Type: application/octet-stream'],
]);
$echoed = base64_encode(curl_exec($handle));
curl_close($handle);
$context = stream_context_create(['http' => ['ignore_errors' => true]]);
$missing = file_get_contents($url . '/missing', false, $context);
return ['body' => $body, 'status' => $status, 'type' => $type,
  'echoed' => $echoed, 'missing' => $missing,
  'errorStatus' => strpos($http_response_header[0], '404') !== false];
`;
  await writeFile(join(temp, 'bot.php'), source);
  const input = { url: 'http://127.0.0.1:' + server.address().port };
  const native = await promisify(execFile)('php', [
    '-d', 'display_errors=stderr',
    '-r', '$tgcloudInput = json_decode($argv[2], true); echo json_encode(require $argv[1], JSON_THROW_ON_ERROR);',
    join(temp, 'bot.php'), JSON.stringify(input),
  ]);
  const run = await compileDir(temp);
  const actual = JSON.parse(await run(JSON.stringify(input), async (method, url, options) => {
    assert.equal(method, 'fetch');
    const response = await fetch(url, {
      method: options.method, headers: options.headers, redirect: options.redirect,
      body: options.bodyBase64 === undefined ? undefined : Buffer.from(options.bodyBase64, 'base64'),
    });
    return { ok: true, value: {
      status: response.status, ok: response.ok, statusText: response.statusText, url: response.url,
      headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()).toString('base64'),
    } };
  }));
  assert.deepEqual(actual, JSON.parse(native.stdout));
});

test('intval and nested query strings match PHP, including key order and raw bytes', async t => {
  const source = `<?php
$data = ['name' => "я 👋 &+~!*'()", 3 => true, 'nil' => null, 'nested' => ['x y' => false, 4 => chr(255)], 'empty' => []];
return [
    intval(' -45.9foo'), intval('012'), intval('012', 0), intval('0b101', 0),
    intval('-0xff', 0), intval('ff', 16), intval('1e3'), intval('bogus'),
    intval(true), intval(false), intval(null), intval([]), intval([1]), intval(-1.8),
    intval('2147483647'), http_build_query($data, 'idx_'),
    http_build_query($data, '', ';', PHP_QUERY_RFC3986),
    http_build_query((object) ['token' => 'a+b', 'ok' => true])
];`;
  const run = await compile(source, t);
  const native = await promisify(execFile)('php', ['-r', 'echo json_encode((function () {' + source.slice(5) + '})());']);
  assert.deepEqual(JSON.parse(await run('{}')), JSON.parse(native.stdout));
});

test('webhook SAPI, virtual paths, log destinations and response state are invocation-local', async t => {
  const logs = [];
  const run = await compile(`<?php
$initial = [headers_list(), http_response_code()];
header('X-Old: value');
header('x-old: replaced', true, 202);
header('X-Old: retained', false);
header('Content-Type: application/json');
$invalid = false;
set_error_handler(function () use (&$invalid) { $invalid = true; });
header("X-Test: bad\\r\\nX-New: bad");
restore_error_handler();
$logged = error_log('webhook') && error_log('first', 3, '/tmp/debug.log') && error_log(' second', 3, '/tmp/debug.log');
return [
    time(),
    php_sapi_name(), PHP_SAPI, $initial, headers_list(), http_response_code(), $invalid,
    realpath(dirname(__FILE__)), realpath(__FILE__), realpath('/app/missing.php'),
    realpath('/assets/./greeting.txt'), realpath('debug.log'), realpath('../outside'), realpath('/etc/passwd'),
    $logged, file_get_contents('/tmp/debug.log')
];`, t, { error: message => logs.push(message) });
  for (let i = 0; i < 2; ++i) {
    const host = fixtureHost();
    const before = Math.floor(Date.now() / 1000);
    const [timestamp, ...actual] = JSON.parse(await run('{}', host.call));
    assert.ok(timestamp >= before && timestamp <= Math.floor(Date.now() / 1000));
    assert.deepEqual(actual, [
      'embed', 'embed', [['X-Powered-By: PHP/7.4.33'], false],
      ['X-Powered-By: PHP/7.4.33', 'x-old: replaced', 'X-Old: retained', 'Content-Type: application/json'], 202, true,
      '/app', '/app/bot.php', false, '/assets/greeting.txt', '/tmp/debug.log', false, false, true, 'first second',
    ]);
  }
  assert.deepEqual(logs, ['webhook', 'webhook']);
});

test('direct reads use SDK mounts while local streams keep PHP byte offsets', async t => {
  const run = await compile(`<?php
$path = '/kv/name';
file_put_contents($path, '/assets/greeting.txt');
$nested = file_get_contents(file_get_contents($path));
$partial = file_get_contents($path, false, null, 8, 5);
$stat = [is_file($path), filesize($path), file_exists($path)];
$headers = get_headers('https://example.invalid/', true);
return [$nested, $partial, $stat, $headers['set-cookie'], unlink($path), file_exists($path)];
`, t);
  const host = fixtureHost();
  assert.deepEqual(JSON.parse(await run('{}', host.call)),
    ['hello\n', 'greet', [true, 20, true], ['a=1', 'b=2'], true, false]);
});
