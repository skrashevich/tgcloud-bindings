// Parse a deliberately closed SQLite grammar. Never execute SQL from a build input.
export function parseDDL(source) {
  const tokens = (source.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|[A-Za-z_]\w*|[-+]?\d+(?:\.\d+)?|\S/g) ?? [])
    .filter(token => !token.startsWith('--') && !token.startsWith('/*'));
  let i = 0;
  const tables = Object.create(null), extras = new Map(), names = new Set();
  const fail = reason => { throw new Error(reason + ' near ' + tokens.slice(Math.max(0, i - 1), i + 4).join(' ')); };
  function eat(word) {
    if (tokens[i]?.toUpperCase() !== word) return false;
    i++;
    return true;
  }
  function expect(word) { if (!eat(word)) fail('Expected ' + word); }
  function id() {
    const name = (tokens[i++] ?? '').replace(/^(?:"(\w+)"|`(\w+)`|\[(\w+)\])$/, '$1$2$3');
    if (!/^[a-z][a-z0-9_]*$/i.test(name)) fail('Expected identifier');
    return name;
  }
  function literal() {
    const text = tokens[i++] ?? '';
    if (text.startsWith("'") && text.length > 1) return text.slice(1, -1).replaceAll("''", "'");
    if (/^[-+]?\d+(?:\.\d+)?$/.test(text) && Math.abs(+text) <= Number.MAX_SAFE_INTEGER) return Number(text);
    fail('Unsupported literal');
  }
  function list(item) {
    expect('(');
    const values = [item()];
    while (eat(',')) values.push(item());
    expect(')');
    return values;
  }
  while (i < tokens.length) {
    expect('CREATE');
    const unique = eat('UNIQUE');
    const table = !unique && eat('TABLE');
    if (!table) expect('INDEX');
    if (eat('IF')) { expect('NOT'); expect('EXISTS'); }
    const name = id();
    if (names.has(name.toLowerCase())) fail('Duplicate definition');
    names.add(name.toLowerCase());
    if (table) {
      const columns = tables[name] = Object.create(null);
      const constraints = [];
      extras.set(name, constraints);
      list(() => {
        const key = id();
        if (Object.hasOwn(columns, key)) fail('Duplicate column');
        const col = columns[key] = { type: id().toLowerCase() };
        const set = (flag, value = true) => {
          if (Object.hasOwn(col, flag)) fail('Duplicate ' + flag);
          col[flag] = value;
        };
        while (true) {
          if (eat('PRIMARY')) {
            expect('KEY');
            set('primaryKey');
            if (eat('AUTOINCREMENT')) {
              if (col.type !== 'integer') fail('AUTOINCREMENT requires INTEGER');
              set('autoIncrement');
            }
          } else if (eat('NOT')) { expect('NULL'); set('notNull'); }
          else if (eat('UNIQUE')) set('unique');
          else if (eat('DEFAULT')) set('default', literal());
          else if (eat('CHECK')) {
            expect('(');
            if (id() !== key) fail('Expected current column');
            expect('IN');
            const choices = list(literal);
            expect(')');
            constraints.push({ kind: 'check', name: 'ck_' + name + '_' + key + '_' + constraints.length, key, choices });
          } else break;
        }
      });
    } else {
      expect('ON');
      const target = id(), keys = list(id);
      if (keys.some(key => !tables[target]?.[key])) fail('Unknown indexed column');
      extras.get(target).push({ kind: unique ? 'uniqueIndex' : 'index', name, keys });
    }
    if (i < tokens.length) expect(';');
  }
  return { tables, extras };
}
