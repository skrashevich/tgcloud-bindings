import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { runFunction } from '../node_modules/@tgcloud/cli/src/api/endpoints.js';

const inspect = `
import { db } from 'sdk';
export default async function ({ id, cleanup, first, second }) {
  if (cleanup) {
    await db.run('DELETE FROM binding_notes WHERE chat_id = :id AND note IN (:a, :b)',
      { ':id': id, ':a': first, ':b': second });
  }
  const row = await db.get('SELECT note FROM binding_notes WHERE chat_id = :id', { ':id': id });
  return { empty: !row, matches: row?.note === first || row?.note === second };
}`;

export async function checkNotes(token, test) {
  const id = -randomInt(100_000_000_000_000, 200_000_000_000_000);
  const first = "Go · O'Brien 👋 " + randomUUID();
  const second = 'PHP · ? :chat ; ' + randomUUID();
  const check = async (cleanup = false, value = first) => {
    const data = await runFunction(token, 'endpoints/checkNotes', { 'endpoints/checkNotes': inspect },
      { id, cleanup, first: value, second: cleanup ? second : value }, {});
    return data.result;
  };

  assert.equal((await check()).empty, true, 'Synthetic note key is occupied');
  try {
    await test({ id, first, second, check });
  } finally {
    assert.equal((await check(true)).empty, true, 'Failed to remove the synthetic note');
    console.log('Verified cleanup of the synthetic note');
  }
}
