import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { previewSDK } from '../scripts/preview-host.mjs';
import { diagnose } from '../scripts/doctor.mjs';

const exec = promisify(execFile);
const cli = (...args) => exec(process.execPath, ['bin/tgcloud-bindings.mjs', ...args]);

for (const lang of ['go','php']) {
  test(lang + ' portable project passes doctor, builds and runs with offline fixtures', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'portable-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, 'package.json'), '{"type":"module"}');
    const source = lang === 'php' ? 'examples/php/portable-bot' : 'examples/go/testdata/portable-bot';
    const report = await diagnose(source);
    assert.deepEqual(report.diagnostics, []);
    for (const name of ['api','http','files']) assert.ok(report.features.includes(name));
    assert.equal(report.assets, 1);
    await cli('build', lang, source, dir);
    const { stdout } = await cli('preview', dir, '--mock', 'test/fixtures/portable.json', '/probe');
    assert.deepEqual(JSON.parse(stdout), [{ method: 'sendMessage', params: {
      chat_id: 42, text: 'hello! · @fixture_bot · HTTP 200',
    }}]);
    const url = pathToFileURL(join(dir, 'tgcloud/lib/tgcloud-bindings/bot.js'));
    const { run } = await import(url);
    const { createHost } = await import(new URL('host.js', url));
    const host = createHost(previewSDK(JSON.parse(await readFile('test/fixtures/portable.json'))));
    const update = JSON.parse(await readFile('test/fixtures/document.json'));
    const copy = async () => JSON.parse(await run(JSON.stringify({type:'message',payload:update.message,update}), host));
    const [action] = await copy();
    assert.equal(action.method, 'sendDocument');
    const params = await host.convertFiles(action.params);
    assert.equal(params.chat_id, 42);
    assert.equal(params.document.filename, 'copy.bin');
    assert.deepEqual(params.document.bytes, new Uint8Array([0,255]));
    update.message.chat.type = 'group';
    assert.deepEqual(await copy(), []);
    update.message.chat.type = 'private';
    update.message.document.file_size = 131073;
    assert.deepEqual(await copy(), []);
    await assert.rejects(cli('preview', dir, '/probe'), /fixture/);
  });
}
