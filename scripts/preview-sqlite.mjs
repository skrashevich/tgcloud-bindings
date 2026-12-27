import { DatabaseSync } from 'node:sqlite';
import { sqlite } from '../runtime/sqlite.js';

// Use a test file or :memory:. The local SQL engine has its own permissions
// and SQLite version. Telegram remains the authority for supported statements.
export function openPreview(filename) {
  const database = new DatabaseSync(filename);
  function prepare(sql, params) {
    const statement = database.prepare(sql);
    statement.setAllowBareNamedParameters(false);
    const bindings = {};
    for (const [key, value] of Object.entries(params)) {
      // node:sqlite binds Number as REAL. Telegram binds integral numbers
      // and booleans as INTEGER, which matters for typeof() and comparisons.
      bindings[key] = typeof value === 'boolean' || Number.isSafeInteger(value) ? BigInt(value) : value;
    }
    return { statement, bindings };
  }
  const db = {
    get(sql, params) {
      const { statement, bindings } = prepare(sql, params);
      return statement.get(bindings) ?? null;
    },
    all(sql, params) {
      const { statement, bindings } = prepare(sql, params);
      return statement.all(bindings);
    },
    values(sql, params) {
      const { statement, bindings } = prepare(sql, params);
      statement.setReturnArrays(true);
      statement.setReadBigInts(true);
      return statement.all(bindings).map(row => row.map(n =>
        typeof n === 'bigint' && Number.isSafeInteger(Number(n)) ? Number(n) : n));
    },
    run(sql, params) {
      // Consume RETURNING rows and inspect the same connection without
      // executing a write twice.
      const rows = this.all(sql, params);
      const info = this.get('SELECT changes() AS rowsAffected, last_insert_rowid() AS lastInsertRowid', {});
      return { ...info, rows };
    },
  };
  return {
    db,
    close: () => database.close(),
    async call(method, arg, options = {}) {
      try {
        if (['sqlite.exec', 'sqlite.query', 'sqlite.execute'].includes(method)) {
          return { ok: true, value: await sqlite(db, method, arg, options) };
        }
        if (['db.get', 'db.all', 'db.values', 'db.run'].includes(method)) {
          return { ok: true, value: db[method.slice(3)](arg, options) };
        }
        throw new Error('This preview only provides SQLite');
      } catch (error) {
        return { ok: false, error: error.message };
      }
    },
  };
}
