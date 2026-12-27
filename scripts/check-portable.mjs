import { randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { resolveToken } from '../node_modules/@tgcloud/cli/src/core/credentials.js';
import { describeServerError, getFiles, runFunction } from '../node_modules/@tgcloud/cli/src/api/endpoints.js';
import { sharedModules } from './modules.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = resolve(process.argv[2] ?? join(root, 'dist/demo'));

// The smoke test calls only our portable examples and returns queued actions as
// data. Never dispatch these actions or load arbitrary code from the login project.
const endpoint = `
import { createSDK } from '../lib/dispatch.js';
import { run } from '../lib/bot.js';
import { api, InputFile } from 'sdk';
import { toBase64 } from '../lib/bytes.js';
export default async function () {
  const message = { text: '/probe', chat: { id: 42, type: 'private' } };
  const event = { type: 'message', payload: message, update: { message, update_id: 1 } };
  const actions = JSON.parse(await run(JSON.stringify(event), createSDK()));
  // Only read public sticker data. Use an incoming document fixture to test the
  // language's download helper without sending the resulting upload to anyone.
  const set = await api.getStickerSet({name:'GreatMinds'});
  const file = set.stickers.find(f => f.file_size > 0 && f.file_size < 48000 && !f.is_animated && !f.is_video);
  if (!file) throw new Error('Public sample sticker is unavailable');
  const copy = { chat: message.chat, caption: '/copy', document: {file_id:file.file_id, file_size:file.file_size} };
  const input = { type: 'message', payload: copy, update: { message: copy, update_id: 2 } };
  const call = createSDK();
  const [action] = JSON.parse(await run(JSON.stringify(input), call));
  const marker = action.params.document.$tgFile;
  const encoded = marker.data ?? (await call('fs.read',marker.path)).value;
  const expected = toBase64(await api.getFileContent(file.file_id));
  const params = await call.convertFiles(action.params);
  if (encoded !== expected || !(params.document instanceof InputFile) ||
      action.method !== 'sendDocument' || params.chat_id !== 42) throw new Error('Document round trip failed');
  return { actions, copiedBytes: file.file_size };
}`;

const services = `
import { InputFile } from 'sdk';
import { createSDK } from '../lib/dispatch.js';
export default async function ({ op, path }) {
  const call = createSDK();
  if (op === 'inspect') {
    const me = await call('api', 'getMe', {});
    const bad = await call('api', 'getChat', {chat_id: 0});
    const files = await call.convertFiles({media:[{media:{$tgFile:{data:'AP8=',name:'test.bin'}}}]});
    return { username: me.value.username, errorCode: bad.details?.code,
      upload: files.media[0].media instanceof InputFile };
  }
  if (op === 'store') return call('fs.write', path, {data:'AP8='});
  if (op === 'read') return call('fs.read', path);
  if (op === 'delete') return call('fs.remove', path);
  return call('fs.stat', path);
}`;

try {
  process.chdir(project);
  const token = await resolveToken();
  const report = { revision: (await getFiles(token)).revision, checks: [] };
  const sources = { 'endpoints/checkServices': services };
  for (const [name, code] of await sharedModules()) sources['lib/' + name] = code;
  const path = '/kv/portable-check-' + randomUUID();
  async function probe(op) {
    const { result } = await runFunction(token, 'endpoints/checkServices', sources, { op, path }, {});
    if (op === 'inspect') return result;
    assert.equal(result.ok, true, result.error);
    return result.value;
  }
  const { username, errorCode, upload } = await probe('inspect');
  assert.ok(username && upload);
  assert.equal(errorCode, 400, 'Expected Telegram to reject chat_id 0');
  report.bot = username;
  report.inputFile = upload;
  report.apiError = errorCode;
  assert.equal(await probe('stat'), null, 'Probe path already exists');
  try {
    assert.equal(await probe('store'), 2);
    assert.equal(await probe('read'), 'AP8=');
    report.kvReadBack = true;
  } finally {
    try {
      const removed = await probe('delete');
      assert.equal(await probe('stat'), null);
      assert.equal(removed, true);
      report.kvDeleted = true;
    } catch (error) {
      console.error('Check cleanup of the temporary key ' + path);
      throw error;
    }
  }
  console.log('Bot API error, InputFile and KV round trip verified. Temporary file removed.');
  for (const lang of ['go', 'php']) {
    const dir = join(root, 'dist/portable-' + lang, 'tgcloud/lib/tgcloud-bindings');
    const modules = { 'endpoints/portable': endpoint };
    for (const name of await readdir(dir)) {
      if (name.endsWith('.js')) modules['lib/' + name.slice(0, -3)] = await readFile(join(dir, name), 'utf8');
    }
    const { result, time } = await runFunction(token, 'endpoints/portable', modules, {}, {});
    const text = 'hello! · @' + username + ' · HTTP 200';
    assert.deepEqual(result.actions, [{ method: 'sendMessage', params: { chat_id: 42, text } }]);
    assert.ok(result.copiedBytes > 0);
    report.checks.push({ lang, time, text, copiedBytes: result.copiedBytes });
    console.log(lang + ' returned ' + text + ' and prepared ' + result.copiedBytes + ' bytes for upload');
  }
  report.revisionAfter = (await getFiles(token)).revision;
  assert.equal(report.revisionAfter, report.revision, 'Published revision changed during check');
  await writeFile(join(root, 'dist/portable-check.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
} catch (error) {
  console.error(describeServerError(error));
  process.exitCode = 1;
}
