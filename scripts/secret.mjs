import { readFileSync } from 'node:fs';
import { resolveToken } from '../node_modules/@tgcloud/cli/src/core/credentials.js';
import { runFunction } from '../node_modules/@tgcloud/cli/src/api/endpoints.js';

// Temporary invocation. The value is input data, never a module, CLI argument,
// config field or response. Do not expose server errors containing request data.
export async function secret([operation, project, name, ...extra]) {
  if (!project || !/^[A-Z][A-Z0-9_]{0,63}$/.test(name ?? '') || extra.length ||
      !['set', 'delete'].includes(operation)) throw new Error('Expected secret <set|delete> <project> <NAME>');
  const input = { key: 'tgcloud:secret:' + name };
  if (operation === 'set') {
    if (process.stdin.isTTY) throw new Error('Pass the secret via stdin');
    input.value = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    if (!input.value || Buffer.byteLength(JSON.stringify(input.value)) > 65536) throw new Error('Invalid secret length');
  }
  process.chdir(project);
  const token = await resolveToken();
  const id = 'endpoints/manageBindingSecret';
  const module = `import { kv } from 'sdk';
export default async function (input) {
  await kv.${operation}(input.key${operation === 'set' ? ', input.value' : ''});
  return true;
}`;
  try {
    const result = await runFunction(token, id, { [id]: module }, input, {});
    if (result.result !== true) throw new Error();
  } catch { throw new Error('Secret operation failed'); }
}
