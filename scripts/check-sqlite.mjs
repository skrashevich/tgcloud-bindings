import assert from 'node:assert/strict';
import { checkNotes } from './check-notes.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveToken } from '../node_modules/@tgcloud/cli/src/core/credentials.js';
import { describeServerError, runFunction } from '../node_modules/@tgcloud/cli/src/api/endpoints.js';
import { sharedModules } from './modules.mjs';
import { buildGo } from './build-go.mjs';
import { buildPhp } from './build-php.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = resolve(process.argv[2] ?? join(root, 'dist', 'demo'));

// Compile the compatibility examples separately from the ordinary demo.
// The temporary endpoints never call sendMessage or publish the modules.
const endpoint = `
import { run } from '../lib/bot.js';
import { createSDK } from '../lib/dispatch.js';
export default async function ({ id, text }) {
  const message = { chat: { id, type: 'private' }, text };
  const input = { type: 'message', payload: message, update: { update_id: 1, message } };
  return JSON.parse(await run(JSON.stringify(input), createSDK()));
}`;

const temp = await mkdtemp(join(tmpdir(), 'tgcloud-sqlite-'));
try {
  process.chdir(project);
  const token = await resolveToken();
  const shared = { 'endpoints/testBot': endpoint };
  for (const [name, code] of await sharedModules()) shared['lib/' + name] = code;
  const goChunks = new Map(), phpChunks = new Map();
  const report = { checks: [] };
  await checkNotes(token, async ({ id, first, second, check }) => {
    const runners = [
      ['Go database/sql', await buildGo(join(root, 'examples/go/testdata/sqlite-bot'), temp, goChunks), first, goChunks],
      ['PHP PDO + SQLite3', await buildPhp(join(root, 'examples/php/sqlite-example'), phpChunks), second, phpChunks],
    ];
    for (const [language, bot, text, chunks] of runners) {
      const sources = { ...shared, 'lib/bot': bot };
      for (const [name, code] of chunks) sources['lib/' + name] = code;
      const response = await runFunction(token, 'endpoints/testBot', sources, { id, text }, {});
      assert.deepEqual(response.result, [{ method: 'sendMessage', params: { chat_id: id, text: 'Note · ' + text } }]);
      assert.equal((await check(false, text)).matches, true, 'A separate Telegram invocation failed to read the note');
      report.checks.push({ language, persisted: true, time: response.time });
      console.log(language + ' saved and read back a note on Telegram');
    }
  });
  report.cleanedUp = true;
  await writeFile(join(project, 'sqlite-check.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
} catch (error) {
  console.error(describeServerError(error));
  process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true });
}
