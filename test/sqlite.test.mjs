import assert from 'node:assert/strict';
import test from 'node:test';
import { bindSQL, sqlite } from '../runtime/sqlite.js';

test('SQL parameters keep their slots across quotes, comments and repeated names', () => {
  const supplied = "O'Brien 👋; -- ? :phrase";
  const result = bindSQL(
    "SELECT '?''?:text;', \"@col\", [?:p], `$key`, ?2, ?1, ?2, :word, :word, $n, @p /* ? */; -- :unused",
    [{ value: supplied }, { value: 8 }, { name: 'p', value: null },
      { name: '$n', value: 4 }, { name: 'word', value: 'go' }],
  );
  assert.equal(result.first, 'SELECT');
  assert.equal(result.query, "SELECT '?''?:text;', \"@col\", [?:p], `$key`, :tg2, :tg1, :tg2, :tg3, :tg3, :tg4, :tg5");
  assert.deepEqual(result.parameters, {
    ':tg1': supplied, ':tg2': 8, ':tg3': 'go', ':tg4': 4, ':tg5': null,
  });
  assert.equal(result.query.includes(supplied), false);
  const bound = bindSQL('SELECT ?, ?', [{ index: 2, value: 'B' }, { index: 1, value: 'A' }]);
  assert.deepEqual(bound.parameters, { ':tg1': 'A', ':tg2': 'B' });
});

test('SQLite rejects unsupported operations and invalid parameters before calling the database', () => {
  for (const sql of ['BEGIN', '/* ... */ ROLLBACK', 'COMMIT', 'SAVEPOINT example', 'END', 'RELEASE x']) {
    assert.throws(() => bindSQL(sql, []), /Transactions/);
  }
  assert.throws(() => bindSQL('SELECT 1; SELECT 2', []), /Multiple/);
  assert.throws(() => bindSQL('SELECT 1;;', []), /Multiple/);
  assert.throws(() => bindSQL("SELECT 'oops ?", []), /Unterminated/);
  assert.throws(() => bindSQL('SELECT 1 /* ?', []), /Unterminated/);
  assert.throws(() => bindSQL('SELECT ?', []), /Missing/);
  assert.throws(() => bindSQL('SELECT 1', [{ value: 1 }]), /Unused/);
  assert.throws(() => bindSQL('SELECT ?0', []), /index/);
  assert.throws(() => bindSQL('SELECT ?', [{ value: 2 ** 53 }]), /Unsafe/);
  assert.throws(() => bindSQL('SELECT ?', [{ value: {} }]), /Unsupported/);
});

test('unsafe write metadata cannot silently round a last insert ID', async () => {
  for (const method of ['sqlite.exec', 'sqlite.execute', 'sqlite.query']) {
    for (const key of ['lastInsertRowid', 'rowsAffected']) {
      const db = { run: () => ({ [key]: 2 ** 53 }) };
      await assert.rejects(sqlite(db, method, 'INSERT INTO notes DEFAULT VALUES', {}), /already have committed/);
    }
  }
});

test('numeric column names preserve SQLite order in the preview and empty results', {
  skip: Number(process.versions.node.split('.')[0]) < 24,
}, async t => {
  const { openPreview } = await import('../scripts/preview-sqlite.mjs');
  const host = openPreview(':memory:');
  t.after(() => host.close());
  const types = await host.call('sqlite.query', 'SELECT typeof(?), typeof(?), typeof(?)',
    { args: [{ value: 1 }, { value: true }, { value: 2.01 }] });
  assert.deepEqual(types.value.rows, [['integer', 'integer', 'real']]);
  for (const count of [1, 0]) {
    const result = await host.call('sqlite.query', 'SELECT ? AS label, 9, 8 AS id, 2 WHERE ' + count,
      { args: [{ value: 'hello' }] });
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.value.columns, ['label', '9', 'id', '2']);
    assert.deepEqual(result.value.rows, count ? [['hello', 9, 8, 2]] : []);
  }
});

test('SELECT preserves ordered rows, nulls, binary data and empty column metadata', async () => {
  const db = {
    get(query, params) {
      assert.match(query, /LIMIT 0/);
      assert.deepEqual(params[':tg1'], new Uint8Array([255, 0]));
      return { label: null, id: null };
    },
    values() { return [[new Uint8Array([255, 0]), null]]; },
  };
  const options = { args: [{ value: { $bytes: [255, 0] } }] };
  const query = 'WITH c AS (SELECT ? AS label) SELECT label, NULL AS id FROM c';
  const result = await sqlite(db, 'sqlite.query', query, options);
  assert.deepEqual(result.columns, ['label', 'id']);
  assert.deepEqual(result.rows, [[{ $bytes: [255, 0] }, null]]);
  const empty = await sqlite({ ...db, values: () => [] }, 'sqlite.execute', query, options);
  assert.deepEqual(empty.columns, result.columns);
  assert.deepEqual(empty.rows, []);
});

test('a CTE with INSERT RETURNING executes exactly once', async () => {
  let writes = 0;
  const db = {
    run(sql, params) {
      writes++;
      assert.equal(params[':tg1'], 'tea');
      return { rowsAffected: 1, lastInsertRowid: 9, rows: [{ id: 9, text: 'tea' }] };
    },
  };
  const result = await sqlite(db, 'sqlite.query',
    'WITH msg AS (SELECT ? AS text) INSERT INTO notes(text) SELECT text FROM msg RETURNING id, text',
    { args: [{ value: 'tea' }] });
  assert.deepEqual(result, { columns: ['id', 'text'], rows: [[9, 'tea']], rowsAffected: 1, lastInsertRowid: 9 });
  assert.equal(writes, 1);
});
