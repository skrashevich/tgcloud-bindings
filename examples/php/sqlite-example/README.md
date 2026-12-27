# PDO and SQLite3 on Telegram Serverless

The bundled PHP engine provides `new PDO('sqlite:bot.sqlite')` and
`new SQLite3('bot.sqlite')` through the Telegram database SDK.
Local native tests use the system PDO and SQLite3 extensions.

[bot.php](bot.php) is an executable example. For each private text message it
writes the literal text to `binding_notes` with a positional PDO prepared
statement, then reads it with a named SQLite3 prepared statement and returns
`Note · <text>`. A group or channel message returns `Use a private chat.` before
opening either connection. The regular utility bot also exposes `/sql hello`,
which uses PDO to run a bound SELECT and replies `SQLite · 5 · hello`.

## Build the example

Run these commands from the repository root in Bash or Zsh.

```sh
node bin/tgcloud-bindings.mjs build php examples/php/sqlite-example dist/sqlite-php message
```

Create `binding_notes` before running the example. Follow the
[local SQLite walkthrough](../../../docs/sdk.md#test-sqlite-locally) for a
disposable database or the [notes table setup](../../../docs/sdk.md#persistent-notes)
for Telegram. See the [PHP project guide](../../../docs/php-project.md) for
entry points, includes and the embedded engine.

## Exercise the same code with native PHP

The following command creates a disposable SQLite file, runs the
example against PDO and SQLite3, prints its returned Bot API actions, and removes
the file. It makes no Telegram API call. Run it from the repository root.

```sh
php <<'PHP'
<?php
$file = tempnam(sys_get_temp_dir(), 'tgcloud-note-');
try {
    $setup = new PDO('sqlite:' . $file);
    $setup->exec('CREATE TABLE binding_notes (chat_id INTEGER PRIMARY KEY, note TEXT NOT NULL)');
    $tgcloudInput = [
        'type' => 'message',
        'payload' => [
            'chat' => ['id' => 42, 'type' => 'private'],
            'text' => 'Tea costs 3 USD.',
        ],
        'sqliteFile' => $file,
    ];
    $actions = require 'examples/php/sqlite-example/bot.php';
    echo json_encode($actions, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), "\n";
} finally {
    unset($setup, $pdo, $sqlite, $write, $read);
    unlink($file);
}
PHP
```

The result contains one `sendMessage` action with `Note · Tea costs 3 USD.`.
The `sqliteFile` input is a native-test convenience in this example. Both native
connections must point to the same file to share the table.

Run the compatibility tests from the repository root.

```sh
php -l examples/php/sqlite-compat.php
php examples/php/test.php
node --experimental-vm-modules --test examples/php/sqlite-test.mjs
```

These tests need a 64-bit PHP CLI with `pdo_sqlite` and `sqlite3`. They execute
[fixtures.php](fixtures.php) unchanged in native PHP and in restricted V8, and
compare the results. The V8 host uses [host.php](host.php) to execute every SQL
request with real native SQLite bindings. It is a test-only transport. On Node.js 24 or newer, the suite also runs the same fixture through the [local SQLite preview](../../../docs/sdk.md#test-sqlite-locally). Tests
cover Unicode and SQL-looking text, nulls and typed values, by-reference
rebinding, positional indexes, named parameters, fetch modes, insert IDs,
changes, error handling, and the example's private-chat restriction.

## PDO interface

The generated classes are `PDO`, `PDOStatement`, and `PDOException`.

| Operation | Supported behavior |
| --- | --- |
| `new PDO('sqlite:...')`, `PDO::connect()` | Connect to the bot's database |
| `prepare($sql)`, `query($sql, $fetchMode)` | Create a statement, with `query()` executing it immediately |
| `exec($sql)` | Execute a statement and return the affected-row count |
| `bindValue()`, `bindParam()` | Bind a value or retain a variable reference until execution |
| `execute($params)` | Bind a zero-indexed positional array or a named associative array and execute once |
| `fetch()`, `fetchAll()` | `FETCH_ASSOC`, `FETCH_NUM`, `FETCH_BOTH`, `FETCH_OBJ`, or `FETCH_COLUMN` |
| `fetchAll(PDO::FETCH_KEY_PAIR)` | Map the first column to the second, requiring exactly two columns |
| `fetchColumn($index)`, `fetchObject()` | Return a scalar column or a `stdClass` row |
| `setFetchMode()`, statement iteration | Set the default fetch representation or consume rows with `foreach` |
| `columnCount()`, `rowCount()` | Column metadata and affected rows, with zero affected rows for SELECT |
| `closeCursor()` | Discard remaining buffered rows |
| `lastInsertId()` | Last available insert ID for this connection, as a string |
| `errorCode()`, `errorInfo()` | Error status using SQLSTATE `HY000` and driver code 1 for host failures |
| `ATTR_ERRMODE` | Exception, warning, and silent modes |
| `ATTR_DEFAULT_FETCH_MODE`, `ATTR_STRINGIFY_FETCHES` | Configure row representation and numeric-to-string fetching |

`PDO::PARAM_NULL`, `PARAM_INT`, `PARAM_STR`, and `PARAM_BOOL` are supported.
A PDO execute-parameter array binds non-null values as strings, matching native
PDO's default parameter behavior. Use `bindValue(..., PDO::PARAM_INT)` for an
explicit integer. Bound values are passed separately from SQL to the host.
Named parameters accept bare names or the SQLite prefixes `:`, `@`, and `$`.
`bindValue()`/`bindParam()` positional indexes start at 1, while an indexed array
passed to `execute()` starts at 0. Out-of-order positional binding is supported.

The default fetch mode is `PDO::FETCH_BOTH` and the default error mode is
`PDO::ERRMODE_EXCEPTION`, as in modern native PHP. `FETCH_CLASS`, custom row
classes, output parameters, scrollable cursors, and multiple rowsets report an
unsupported-operation error. The adapter supports forward-only statements.

## SQLite3 interface

The generated classes are `SQLite3`, `SQLite3Stmt`, and `SQLite3Result`.

| Operation | Supported behavior |
| --- | --- |
| `new SQLite3($filename)`, `open()`, `close()` | Open or close the bot database connection wrapper |
| `prepare()`, `query()`, `exec()` | Create/execute statements with native-style return objects or booleans |
| `querySingle($sql, $entireRow)` | Return the first column, an associative first row, or null/empty array when absent |
| `bindValue()`, `bindParam()` | Typed or automatically inferred values, including variable references |
| Statement `execute()`, `clear()`, `reset()`, `close()` | Execute bindings, clear them, reuse a statement, or close it |
| Statement `getSQL()` | Original SQL with placeholders |
| Result `fetchArray()`, `fetchAll()` | `SQLITE3_ASSOC`, `SQLITE3_NUM`, and `SQLITE3_BOTH` |
| Result `numColumns()`, `columnName()`, `columnType()` | Metadata inferred from the buffered result |
| Result `reset()`, `finalize()` | Rewind buffered rows or close the result |
| `changes()`, `lastInsertRowID()` | Latest affected-row count and available insert ID |
| `enableExceptions()`, `lastErrorCode()`, `lastErrorMsg()` | Native-style exception opt-in and recorded host errors |
| `SQLite3::escapeString()` | Quote escaping |

`SQLITE3_INTEGER`, `SQLITE3_FLOAT`, `SQLITE3_TEXT`, and `SQLITE3_NULL` are
supported. An omitted binding type is inferred from the PHP scalar value.
Use `enableExceptions(true)` to catch database errors. Host failures use generic error code 1 because the bridge does not
carry SQLite's extended error codes.

## Platform boundaries

All SQLite filenames and `sqlite:` DSNs address the selected bot's one persistent
Telegram database. They do not create separate files or in-memory databases.
Schema changes remain subject to the platform's schema workflow and SQL rules.

Each operation crosses the asynchronous SDK bridge exactly once. Result rows
are buffered before PHP fetches them. Statement preparation is deferred until
`execute()`, so SQL syntax errors can arrive there rather than at `prepare()`.
Rewinding a result reuses its buffered rows instead of executing SQL again.

Transactions and savepoints are unavailable on Telegram Serverless. PDO
transaction methods throw an explicit exception, and transaction SQL is rejected
by the host. Calls across separate statements have no implicit transaction.

The JSON transport cannot distinguish an integral REAL such as `1.0` from `1`.
`columnType()` can report `SQLITE3_INTEGER` for that value. Select `typeof(column)`
explicitly if you need the exact SQLite storage class. The embedded engine
supports signed 64-bit PHP integers and typed SQLite parameters. See [ID handling](../../../docs/php-project.md#php-engine).

The PHP JSON bridge rejects LOB/BLOB parameters and BLOB result values.
Telegram restricts the SQLite version query, so SQLite3::version() throws.
Encrypted databases, read-only file handles, dynamic SQLite extensions, custom
SQLite functions/collations, expanded SQL, and unimplemented driver metadata
operations also produce explicit errors. Other PDO drivers such as MySQL are
outside this adapter. Read the [shared SQLite reference](../../../docs/sdk.md)
for the platform's SQL and data-type boundaries.
