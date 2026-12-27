// SQLite assigns parameter indices from left to right, including named parameters.
// Tokenize literals and comments before rewriting placeholders. Values never enter SQL.
const tokens = /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|\?\d*|[:@$][\w\u0080-\uffff]+|[a-zA-Z_][\w$]*|\s+|./gu;
const transaction = /^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)$/;

function bindValue(value) {
  if (Array.isArray(value?.$bytes)) return new Uint8Array(value.$bytes);
  if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
    throw new Error('Unsupported SQLite parameter type');
  }
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new Error('Unsafe SQLite integer');
  return value;
}

export function bindSQL(sql, args) {
  const parameters = {};
  const used = new Set();
  const wide = new Set();
  const namedSlots = new Map();
  const words = [];
  let highest = 0;
  let depth = 0;
  let ended = false;
  let query = '';
  for (const [token] of sql.matchAll(tokens)) {
    if (token.startsWith('/*') && !token.endsWith('*/')) throw new Error('Unterminated SQL comment');
    if (token.length === 1 && "'\"[`".includes(token)) throw new Error('Unterminated quoted SQL token');
    if (token.startsWith('--') || token.startsWith('/*') || !token.trim()) {
      query += ' ';
      continue;
    }
    if (ended) throw new Error('Multiple SQL statements are unsupported');
    if (token === ';') {
      ended = true;
      continue;
    }
    if (token === '(') depth++;
    if (token === ')') depth--;
    if (!depth && /^[a-z]/i.test(token)) words.push(token.toUpperCase());
    if (!/^[?:@$]/.test(token)) {
      query += token;
      continue;
    }
    if (token.length === 1 && token !== '?') throw new Error('Invalid SQL parameter');
    const named = token[0] !== '?';
    let slot;
    if (named) {
      if (!namedSlots.has(token)) namedSlots.set(token, highest + 1);
      slot = namedSlots.get(token);
    } else {
      slot = token.length > 1 ? Number(token.slice(1)) : highest + 1;
    }
    if (!Number.isSafeInteger(slot) || slot < 1) throw new Error('Invalid SQL parameter index');
    highest = Math.max(highest, slot);
    const key = ':tg' + slot;
    if (!Object.hasOwn(parameters, key)) {
      let index = named ? args.findIndex(a => a.name === token || a.name === token.slice(1)) : -1;
      if (index < 0) index = args.findIndex((a, i) => !a.name && (a.index ?? i + 1) === slot);
      if (index < 0) throw new Error('Missing SQL argument for ' + token);
      const value = args[index].value;
      if (typeof value?.$int64 === 'string') {
        const n = value.$int64;
        if (!/^-?(0|[1-9]\d{0,18})$/.test(n) || BigInt.asIntN(64, BigInt(n)) !== BigInt(n)) {
          throw new Error('Invalid SQLite int64');
        }
        wide.add(key);
        parameters[key] = n;
      } else parameters[key] = bindValue(value);
      used.add(index);
    }
    query += wide.has(key) ? 'CAST(' + key + ' AS INTEGER)' : key;
  }
  if (used.size !== args.length) throw new Error('Unused SQL arguments');
  const first = words[0] === 'WITH'
    ? words.find(w => ['SELECT', 'VALUES', 'UPDATE', 'INSERT', 'DELETE', 'REPLACE'].includes(w))
    : words[0];
  if (!first) throw new Error('Expected a SQLite statement');
  if (transaction.test(first)) throw new Error('Transactions are unavailable on Telegram Serverless');
  return { query: query.trim(), parameters, first };
}

function encode(value) {
  if (typeof value === 'bigint') return { $int64: String(value) };
  if (value instanceof Uint8Array) return { $bytes: Array.from(value) };
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new Error('Unsafe SQLite integer');
  return value;
}

function fromObjects(objects, result = {}) {
  const columns = Object.keys(objects[0] ?? {});
  const rows = objects.map(row => columns.map(column => encode(row[column])));
  return { rowsAffected: 0, lastInsertRowid: null, ...result, columns, rows };
}

// SQLite integers can exceed the SDK's Number range. Read them as text
// alongside a type flag. MATERIALIZED evaluates expressions just once.
async function phpRows(db, query, parameters, columns) {
  const projection = columns.map(name => {
    const ref = 't."' + name.replaceAll('"', '""') + '"';
    const integer = "typeof(" + ref + ") = 'integer'";
    return 'CASE WHEN ' + integer + ' THEN CAST(' + ref + ' AS TEXT) ELSE ' + ref + ' END, ' + integer;
  });
  const sql = 'WITH "__tg_rows" AS MATERIALIZED (' + query + '\n) SELECT ' + projection.join(', ') +
    ' FROM "__tg_rows" AS t';
  return (await db.values(sql, parameters)).map(row => columns.map((_, i) => {
    const value = row[2*i];
    if (!row[2*i+1]) return encode(value);
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : { $int64: value };
  }));
}

// Only share metadata for a single-table wildcard or an identical query
// within this invocation. Never cache row data or carry names across DDL.
export async function sqlite(db, method, sql, { args = [] }, cache = new Map()) {
  const { query, parameters, first } = bindSQL(sql, args);
  if (first === 'SELECT' || first === 'VALUES') {
    const php = method === 'sqlite.execute' && typeof db.all === 'function';
    const table = /^SELECT\s+\*\s+FROM\s+([a-z_]\w*)\s*(?:$|(?:WHERE|LIMIT|ORDER|GROUP)\b)/i.exec(query);
    const key = table && !/\b(?:UNION|EXCEPT|INTERSECT)\b/i.test(query) ? 'table:' + table[1].toLowerCase() : query;
    let columns = cache.get(key);
    if (!columns) {
      const metadata = 'SELECT t.* FROM (SELECT 1) LEFT JOIN (SELECT * FROM (' + query +
        '\n) LIMIT 0) AS t ON 0';
      columns = Object.keys(await db.get(metadata, parameters));
      if (columns.length > 1 && columns.some(name => /^\d+$/.test(name))) {
        const ordinals = await db.get('SELECT * FROM (' + query + '\n) WHERE 0 UNION ALL SELECT ' +
          columns.map((_, i) => i).join(', '), parameters);
        columns.sort((left, right) => ordinals[left] - ordinals[right]);
      }
      if (cache.size < 128) cache.set(key, columns);
    }
    const rows = php ? await phpRows(db, query, parameters, columns)
      : (await db.values(query, parameters)).map(row => row.map(encode));
    if (rows.length && columns.length !== rows[0].length) throw new Error('SQLite column count mismatch');
    return { rowsAffected: 0, lastInsertRowid: null, columns, rows };
  }
  if (['CREATE','DROP','ALTER','PRAGMA'].includes(first)) cache.clear();
  if (first === 'PRAGMA' || first === 'EXPLAIN') {
    return fromObjects(await db.all(query, parameters));
  }
  const result = await db.run(query, parameters);
  for (const value of [result.rowsAffected, result.lastInsertRowid]) {
    if (value != null && !Number.isSafeInteger(value)) {
      throw new Error('Unsafe SQLite execution metadata. The statement may already have committed.');
    }
  }
  if (method === 'sqlite.exec') {
    return { rowsAffected: result.rowsAffected, lastInsertRowid: result.lastInsertRowid };
  }
  const insert = first === 'INSERT' || first === 'REPLACE';
  return fromObjects(result.rows ?? [], {
    rowsAffected: result.rowsAffected,
    lastInsertRowid: insert && result.rowsAffected ? result.lastInsertRowid : null,
  });
}
