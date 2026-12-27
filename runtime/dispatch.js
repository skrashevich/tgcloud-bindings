import { parseWire } from './bytes.js';
import * as sdk from 'sdk';
import assets from './assets.js';
import { createHost, validateAction } from './host.js';

const { api } = sdk;
const databaseHost = createHost(sdk);

// For temporary checks or custom runners, create one SDK callback per update.
export function createSDK() {
  return createHost(sdk, assets, databaseHost);
}

// Existing callers can still make a stateless call. A VFS needs createSDK().
export function callSDK(method, arg, options) {
  return createSDK()(method, arg, options);
}

export async function dispatch(run, type, payload, ctx) {
  let botUsername = ctx?.botUsername;
  if (!botUsername && type === 'message' && /^\/[a-zA-Z0-9_]+@/.test(payload.text ?? '')) {
    botUsername = (await api.getMe()).username;
  }
  const input = JSON.stringify({ type, payload, update: ctx?.update ?? null, botUsername });
  const call = createSDK();
  const actions = parseWire(await run(input, call));
  if (!Array.isArray(actions)) {
    throw new TypeError('The bot must return an array of Bot API actions');
  }

  for (const [index, action] of actions.entries()) {
    try { validateAction(action?.method, action?.params); }
    catch { throw new TypeError('Invalid Bot API action at index ' + index); }
  }
  const ready = await Promise.all(actions.map(action => call.convertFiles(action.params)));
  for (const [index, action] of actions.entries()) {
    await api[action.method](ready[index]);
  }
}

// Named invocations only take identity and scheduling metadata from the platform.
export async function invoke(run, type, name, payload, ctx) {
  const endpoint = type === 'endpoint';
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('Expected object input');
  if (endpoint && (!Number.isSafeInteger(ctx?.initData?.user?.id) || ctx.initData.user.id <= 0)) {
    throw new Error('Missing verified Mini App user');
  }
  const context = endpoint ? { initData: ctx.initData } : { task: ctx?.task ?? {} };
  const input = JSON.stringify({ type, name, payload, context });
  const result = parseWire(await run(input, createSDK()));
  if (endpoint && result?.$endpointError) {
    const { description, parameters } = result.$endpointError;
    throw new sdk.EndpointError(description, parameters);
  }
  return result;
}
