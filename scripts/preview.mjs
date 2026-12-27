import { parseWire } from '../runtime/bytes.js';
import { previewSDK } from './preview-host.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Accept a single message from the command line, or replay a JSON fixture on stdin.
function readEvent(text) {
  if (text !== undefined) {
    const message = { chat: { id: 42, type: 'private' }, from: { id: 7 }, text };
    return { type: 'message', payload: message, update: { update_id: 100, message } };
  }
  const input = parseWire(readFileSync(0, 'utf8'));
  if (typeof input?.type === 'string' && input.payload) return input;
  if (Number.isSafeInteger(input?.update_id)) {
    const fields = Object.keys(input).filter(key => key !== 'update_id');
    if (fields.length === 1) {
      const [type] = fields;
      return { type, payload: input[type], update: input };
    }
  }
  throw new Error('Expected a Telegram Update or a JSON object with type and payload.');
}

let database;
try {
  const [project, ...args] = process.argv.slice(2);
  const options = new Map();
  while (['--sqlite', '--mock'].includes(args[0])) {
    const key = args.shift();
    const value = args.shift();
    if (!value || options.has(key)) throw new Error('Specify one file for ' + key);
    options.set(key, value);
  }
  const [text] = args;
  if (!project || args.length > 1 || (text === undefined && process.stdin.isTTY)) {
    throw new Error('Usage: node scripts/preview.mjs <project-dir> [--sqlite <test-file>] [--mock <json-file>] "message" or redirect a JSON fixture to stdin.');
  }
  const event = readEvent(text);
  // Never import dispatch.js or the real Telegram SDK.
  const file = join(project, 'tgcloud/lib/tgcloud-bindings/bot.js');
  const { run } = await import(pathToFileURL(file));
  const fileName = options.get('--sqlite');
  if (fileName) {
    if (Number(process.versions.node.split('.')[0]) < 24) {
      throw new Error('Use Node.js 24 or later for --sqlite (node:sqlite with setReturnArrays).');
    }
    database = (await import('./preview-sqlite.mjs')).openPreview(fileName);
  }
  const hostURL = new URL('host.js', pathToFileURL(file));
  let call = database?.call;
  if (existsSync(hostURL)) {
    const { createHost } = await import(hostURL);
    const { default: assets } = await import(new URL('assets.js', hostURL));
    const mock = options.get('--mock');
    const fixtures = mock ? JSON.parse(readFileSync(mock, 'utf8')) : {};
    call = createHost(previewSDK(fixtures, database?.db), assets);
  } else if (options.has('--mock')) throw new Error('Rebuild this project to enable --mock.');
  const actions = parseWire(await run(JSON.stringify(event), call));
  if (event.type !== 'endpoint' && event.type !== 'task') {
    if (!Array.isArray(actions)) throw new Error('Expected an array of Bot API actions.');
    if (call?.convertFiles) {
      for (const action of actions) await call.convertFiles(action.params);
    }
  }
  console.log(JSON.stringify(actions, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  database?.close();
}
