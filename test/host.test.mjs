import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { fromBase64, toBase64, utf8 } from '../runtime/bytes.js';
import { createHost } from '../runtime/host.js';
import { sharedModules, validateSizes } from '../scripts/modules.mjs';
import { previewSDK } from '../scripts/preview-host.mjs';

test('portable byte codec handles binary, Unicode and large arrays', () => {
  assert.deepEqual(Buffer.from(utf8('A🚀é')), Buffer.from('A🚀é'));
  for (const len of [0, 1, 2, 3, 8191, 8192, 350000]) {
    const bytes = Uint8Array.from({ length: len }, (_, i) => i % 256);
    assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'));
    assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  }
  for (const bad of ['=', '!!==','   ', null]) assert.throws(() => fromBase64(bad));
});

test('virtual files enforce mount boundaries, isolate temporary data and share only explicit KV keys', async () => {
  const sdk = previewSDK();
  const call = createHost(sdk, { '/assets/icon.bin': 'AP8=' });
  const other = createHost(sdk);
  const data = 'YQ==';
  assert.equal((await call('fs.stat', '/assets/icon.bin')).value.size, 2);
  assert.equal((await call('fs.write','/assets/icon.bin',{data})).ok, false);
  for (const path of ['/other', '/tmp/../assets/key', 'file://file', 'x\\y', '/kv/☃', '/kv/' + 'a'.repeat(116)]) {
    assert.equal((await call('fs.write', path, {data})).ok, false, path);
  }
  assert.equal((await call('fs.write', 'dir/a', {data})).value, 1);
  await call('fs.write','/tmp/dir/a', {append:true, data});
  assert.equal((await call('fs.read', 'dir/a')).value, 'YWE=');
  assert.equal((await other('fs.stat','dir/a')).value, null);
  assert.equal((await call('fs.list','/tmp')).value[0].isDir, true);
  assert.equal((await call('fs.write', 'dir', {data})).ok, false);
  assert.equal((await call('fs.write', 'dir/a/sub', {data})).ok, false);
  assert.equal((await call('fs.remove', 'dir/a')).value, true);
  const path = '/kv/key';
  assert.equal((await call('fs.write', path, {data})).ok, true);
  assert.equal((await other('fs.read', path)).value, data);
  assert.equal((await other('fs.write', path, {data,append:true})).ok, false);
  assert.equal((await call('fs.write', path, {data:'AAAA'.repeat(16384)})).ok, false);
  assert.equal((await other('fs.list', '/kv')).ok, false);
  await other('fs.remove', path);
  assert.equal(sdk.kv.size, 0);
});

test('nested upload, download and API error details survive a host call', async () => {
  const sdk = previewSDK({ files: {sample:'AP8='} });
  const download = sdk.api.getFileContent;
  sdk.api = {
    getFileContent: download,
    sendMediaGroup({media}) {
      assert.ok(media[0].media instanceof sdk.InputFile);
      assert.deepEqual(media[0].media.bytes, new Uint8Array([0,255]));
      return [{message_id:17}];
    },
    getChat() { throw { code: 429, description: 'wait', parameters: { retry_after: 3 } }; },
  };
  const call = createHost(sdk);
  assert.equal((await call('file.download','sample')).value, 'AP8=');
  await call('fs.write','photo',{data:'AP8='});
  const media = [{media:{$tgFile:{name:'file.png',path:'photo'}}}];
  const result = await call('api','sendMediaGroup',{media});
  assert.deepEqual(result, {ok:true,value:[{message_id:17}]});
  assert.deepEqual((await call('api','getChat')).details, {
    code:429, method:'getChat', description:'wait', parameters:{retry_after:3},
  });
  for (const method of ['constructor','then','getFileContent','invalid method']) {
    assert.equal((await call('api',method)).ok, false);
  }
  await assert.rejects(call.convertFiles({$tgFile:{name:'bad/path',data:''}}));
});

test('HTTP preserves raw bytes, multipart fields, redirect policy and multiple cookies', async () => {
  const sdk = previewSDK();
  const requests = [];
  sdk.fetch = async (url, init) => {
    requests.push(init);
    return {
      status: 302, ok: false, url,
      headers: {keys: () => ['location'], get: () => 'https://example.org/next', getSetCookie: () => ['a=1','b=2']},
      body: (async function* () {yield new Uint8Array([0]);yield new Uint8Array([255]);})(),
    };
  };
  const call = createHost(sdk);
  const post = options => call('fetch','https://example.org', {method:'POST',responseType:'base64',redirect:'manual',...options});
  const r = await post({bodyBase64:'AP8='});
  assert.equal(r.value.body,'AP8=');
  assert.equal(r.value.status,302);
  assert.deepEqual(r.value.headerValues['set-cookie'], ['a=1','b=2']);
  assert.equal(requests[0].redirect,'manual');
  assert.deepEqual(requests[0].body,new Uint8Array([0,255]));
  await post({form:{tag:['a','b'],file:{$tgFile:{name:'f.bin',data:'AP8='}}}});
  assert.deepEqual(requests[1].body.fields.slice(0,2),[['tag','a'],['tag','b']]);
  assert.ok(requests[1].body.fields[2][1] instanceof sdk.InputFile);
  assert.equal((await post({body:'x',json:{}})).ok,false);
  assert.equal(requests.length,2);
});

test('assets are opt-in, split into bounded modules and reject symlinks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'assets-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'assets'));
  for (const name of ['a','b']) await writeFile(join(dir,'assets',name),Buffer.alloc(500000));
  const config = {assets:['assets']};
  const modules = await sharedModules(dir,config);
  validateSizes(modules);
  assert.ok(modules.has('assets-part-2'));
  assert.ok(modules.get('assets-part-1').includes('"/assets/a"'));
  await symlink(join(dir,'assets','a'),join(dir,'assets','c'));
  await assert.rejects(sharedModules(dir,config),/Symlinks/);
  await assert.rejects(sharedModules(dir,{assets:['../other']}),/relative/);
});
