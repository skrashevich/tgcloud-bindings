import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNotes } from './check-notes.mjs';
import { resolveToken } from '../node_modules/@tgcloud/cli/src/core/credentials.js';
import { getFiles, runFunction, describeServerError } from '../node_modules/@tgcloud/cli/src/api/endpoints.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = resolve(process.argv[2] ?? join(root, 'dist', 'demo'));
const deployed = process.argv.includes('--deployed');

async function collectSources(cloud, directory = cloud, sources = {}) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await collectSources(cloud, path, sources);
    else if (entry.name.endsWith('.js')) {
      sources[relative(cloud, path).replaceAll('\\', '/').replace(/\.js$/, '')] = await readFile(path, 'utf8');
    }
  }
  return sources;
}

try {
  process.chdir(project);
  const token = await resolveToken();
  const cases = JSON.parse(await readFile(join(root, 'test', 'fixtures', 'cloud-cases.json'), 'utf8'));
  const state = deployed ? await getFiles(token) : null;
  const sources = state ? { ...state.canonical_modules } : await collectSources(join(project, 'tgcloud'));
  const languages = sources['lib/tgcloud-bindings/go'] ? ['go', 'php'] :
    [process.argv[3]].filter(language => language === 'go' || language === 'php');
  if (languages.length === 0) {
    throw new Error('For a standalone project, specify its language: node scripts/check-cloud.mjs dist/go go');
  }
  const imports = languages.map(language => {
    const module = languages.length === 2 ? language : 'bot';
    return `import { run as ${language} } from '../lib/tgcloud-bindings/${module}.js';`;
  }).join('\n');
  // This endpoint exists only in this run request. It returns actions as data.
  // sendMessage actions stay data. The SDK examples execute real SQL and HTTP.
  sources['endpoints/checkBindings'] = imports + `
import { api } from 'sdk';
import * as bridge from '../lib/tgcloud-bindings/dispatch.js';
import message from '../handlers/message.js';
export default async function ({ cases }) {
  const bot = await api.getMe();
  await message({ chat: { id: 1 } }, {});
  const runners = { ${languages.join(', ')} };
  const results = {};
  for (const language of Object.keys(runners)) {
    results[language] = [];
    for (const test of cases) {
      if (test.runner && test.runner !== language) continue;
      const call = bridge.createSDK ? bridge.createSDK() : bridge.callSDK;
      const output = await runners[language](JSON.stringify(test.input), call);
      results[language].push(JSON.parse(output));
    }
  }
  return { bot: { id: bot.id, username: bot.username }, results };
}`;
  const response = await runFunction(token, 'endpoints/checkBindings', sources, { cases }, {});
  for (const language of languages) {
    const results = response.result.results[language];
    for (const [index, example] of cases.entries()) {
      if (example.expected) {
        assert.deepEqual(results[index], example.expected, language + ' / ' + example.name);
      } else {
        const help = results[index].find(action => action.method === 'sendMessage');
        assert.match(help.params.text, /\/sum/);
        assert.equal(help.params.reply_markup.inline_keyboard[0][1].callback_data, 'id');
      }
    }
  }
  if (languages.length === 2) {
    assert.deepEqual(response.result.results.go, response.result.results.php, 'Go/PHP behavior differs');
  }
  if (process.argv.includes('--notes')) {
    await checkNotes(token, async ({ id, first, second }) => {
      const assertNote = async (runner, text, expected) => {
        const input = { type: 'message', payload: { chat: { id, type: 'private' }, text } };
        const { result } = await runFunction(token, 'endpoints/checkBindings', sources,
          { cases: [{ input, runner }] }, {});
        assert.deepEqual(result.results[runner][0], [
          { method: 'sendMessage', params: { chat_id: id, text: expected } },
        ], runner + ' /note');
      };
      for (const language of languages) await assertNote(language, '/note', 'No note yet.');
      for (const [index, language] of languages.entries()) {
        const value = index ? second : first;
        const reader = languages[(index + 1) % languages.length];
        await assertNote(language, '/note ' + value, 'Note · ' + value);
        await assertNote(reader, '/note', 'Note · ' + value);
        console.log('Verified /note from ' + language + ' to ' + reader + ' across runs');
      }
    });
    response.notes = { persisted: true, cleanedUp: true };
  }
  if (state) response.deployed_revision = state.revision;
  await writeFile(join(project, 'cloud-check.json'), JSON.stringify(response, null, 2) + '\n', { mode: 0o600 });
  console.log('Cloud check passed for @' + response.result.bot.username);
  if (state) console.log('Checked published modules at revision ' + state.revision);
  console.log(languages.join(' + ') + ': ' + cases.length + ' cases per language, ' +
    Math.round(response.time * 1000) + ' ms total platform execution');
  console.log('Report: ' + join(project, 'cloud-check.json'));
} catch (error) {
  console.error(describeServerError(error));
  process.exitCode = 1;
}
