# SQLite, storage and HTTP from Go and PHP

The generated modules connect each handler to [Telegram's SDK](https://core.telegram.org/bots/serverless#the-sdk).
The bot has one managed SQLite database. All DSNs and filenames in a compiled
bot select that database. Review [SQL limits](#compatibility-limits) before
designing queries. The examples below use the [notes table](#persistent-notes).

| Interface | Example |
| --- | --- |
| [Go database/sql](#go-sqlite-driver) | [Go SQLite bot](../examples/go/testdata/sqlite-bot/README.md) |
| [PHP PDO and SQLite3](#php-pdo-and-sqlite3) | [PHP SQLite bot](../examples/php/sqlite-example/README.md) |
| [Direct SQL](#direct-sql) and [HTTP](#outbound-http) | [Go commands](../examples/go/services.go) and [PHP commands](../examples/php/bot.php) |
| [Bot API, files, KV and HTTP clients](portable.md#sdk-operations) | [Go](../examples/go/testdata/portable-bot/README.md) and [PHP](../examples/php/portable-bot/README.md) |

## Go SQLite driver

The [Go example](../examples/go/README.md) includes `tgcloud-go-bot/sdk/sqlite`.
For a separate module, see the local SDK dependency in the [sample go.mod](../examples/go/testdata/sqlite-bot/go.mod).
A blank import registers `sqlite3` and `sqlite` in a GopherJS build.

```go
import (
    "database/sql"
    _ "tgcloud-go-bot/sdk/sqlite"
)

func readNote(chatID int64) (string, error) {
    db, err := sql.Open("sqlite3", "bot.sqlite")
    if err != nil {
        return "", err
    }
    defer db.Close()
    var note string
    err = db.QueryRow("SELECT note FROM binding_notes WHERE chat_id = ?", chatID).Scan(&note)
    return note, err
}
```

Open the database inside the handler. Package initializers run before the
runner connects the SDK. With a `*sdk.Client`, import the driver by name and
use `sqlite.Open(client)` for a `*sql.DB` bound to that invocation. Close it
before returning. See [driver details and native tests](../examples/go/sdk/sqlite/README.md).

## PHP PDO and SQLite3

The [PHP engine](php-project.md#php-engine) loads the [SQLite classes](../examples/php/sqlite-compat.php)
before the entry runs. Native PHP tests use the system extensions.
Telegram IDs fit in PHP `int`. Use `PDO::PARAM_INT` or `SQLITE3_INTEGER` for explicit integer parameters.

```php
$pdo = new PDO('sqlite:bot.sqlite');
$stmt = $pdo->prepare('SELECT note FROM binding_notes WHERE chat_id = ?');
$stmt->execute([$chatId]);
$note = $stmt->fetchColumn(); // false if there is no row
```

The same lookup through SQLite3 uses the native parameter binding style.

```php
$db = new SQLite3('bot.sqlite');
$db->enableExceptions(true);
$stmt = $db->prepare('SELECT note FROM binding_notes WHERE chat_id = :id');
$stmt->bindValue(':id', $chatId, SQLITE3_INTEGER);
$row = $stmt->execute()->fetchArray(SQLITE3_ASSOC);
```

The [PHP compatibility matrix](../examples/php/sqlite-example/README.md) covers binding by reference, fetch modes, iteration, error handling and unsupported options. Use the [bundled PHP version and extensions](php-project.md#php-engine). The build follows static includes and supported Composer autoload maps.

## Test SQLite locally

Run the rest of this guide from the repository root after [installing the build tools](../README.md#quick-start). These standalone examples both store the **entire incoming text** as a private note. They let you test the database code in isolation from the utility bot's command parser.

```sh
node bin/tgcloud-bindings.mjs build go examples/go/testdata/sqlite-bot dist/sqlite-go message
node bin/tgcloud-bindings.mjs build php examples/php/sqlite-example dist/sqlite-php message
```

The optional `--sqlite` preview uses Node.js 24 or later and a **writable test database**. It executes the compiled bot's SQL locally. Use a disposable file or a sanitized copy. The following commands also use the `sqlite3` CLI to prepare a fresh test schema.

```sh
sample_dir=$(mktemp -d)
sample_db="$sample_dir/notes.sqlite"
sqlite3 "$sample_db" 'CREATE TABLE binding_notes (chat_id INTEGER PRIMARY KEY, note TEXT NOT NULL)'
node bin/tgcloud-bindings.mjs preview dist/sqlite-go --sqlite "$sample_db" "tea for two"
node bin/tgcloud-bindings.mjs preview dist/sqlite-php --sqlite "$sample_db" "coffee for two"
sqlite3 "$sample_db" 'SELECT chat_id, note FROM binding_notes'
```

Expect `Note · tea for two`, then `Note · coffee for two`. The last query returns one row for chat 42 with the updated text. The command-line message simulates a private chat. You can also redirect a sanitized Update from stdin after the filename. For a single invocation, `--sqlite :memory:` starts empty. This flag selects the **local** preview database independently of the filename in your bot.

To exercise the command parser and cross-language persistence, reuse the same file with the regular standalone examples.

```sh
npm run build:go
npm run build:php
node bin/tgcloud-bindings.mjs preview dist/go --sqlite "$sample_db" '/note buy tea'
node bin/tgcloud-bindings.mjs preview dist/php --sqlite "$sample_db" '/note'
node bin/tgcloud-bindings.mjs preview dist/php --sqlite :memory: '/sql hello'
```

Both note commands should return `Note · buy tea`. The preview makes no HTTP or Telegram requests. It cannot reproduce Telegram's SQL permissions, network policies or quotas. Use the [cloud checks](testing.md#cloud-checks-for-the-examples) to verify Telegram behavior.

## Persistent notes

The regular bots support `/note buy tea` to save or replace one note per private chat and `/note` to read it. The examples decline group requests before database access. A note persists across invocations and deployments until replaced or removed. Use non-sensitive test values.

The `/db`, `/sql` and `/http` commands work without a table. For notes, start with a built, [linked test project](../README.md#3-connect-the-test-bot). The following steps use `dist/demo`. Substitute the directory of a standalone project if needed.

1. Inspect [examples/notes.schema.json](../examples/notes.schema.json). It defines `binding_notes(chat_id INTEGER PRIMARY KEY, note TEXT NOT NULL)`. Generate Telegram's schema module and inspect the diff.

```sh
bot_project=dist/demo
node scripts/schema.mjs examples/notes.schema.json "$bot_project"
(cd "$bot_project" && npx tgcloud status && npx tgcloud diff tgcloud/schema.js)
```

2. Confirm the target bot and review the complete schema, including any remote tables. The generator writes all declarations from the JSON input and refuses to overwrite a hand-written local schema. Check the remote schema separately when using a fresh output directory. Publish the reviewed schema and inspect the table creation plan.

```sh
(cd "$bot_project" && npx tgcloud push tgcloud/schema.js)
(cd "$bot_project" && npx tgcloud migrate --dry-run)
```

3. For a new example project, expect only the creation of `binding_notes`. Apply the reviewed plan, inspect it again and run both SQLite examples against that database. If the table already matches, skip the apply step.

```sh
(cd "$bot_project" && npx tgcloud migrate)
(cd "$bot_project" && npx tgcloud migrate --dry-run)
npm run check:sqlite -- "$bot_project"
```

4. [Publish the bot](../README.md#4-publish-and-verify) after the table exists. For the combined demo, check the published code with the following command.

```sh
npm run check:cloud -- dist/demo --deployed --notes
```

`check:sqlite` compiles both standalone SQLite examples. `check:cloud -- ... --notes` tests the regular command handlers, including reading one language's write from the other in the demo. Both use Telegram's [temporary execution API](https://core.telegram.org/bots/serverless#run), write to the **real linked database** under a randomly chosen, initially unused negative ID and check removal of the test row. Neither command publishes handlers or sends the returned replies to chats. The reports are `sqlite-check.json` and `cloud-check.json` in the selected project.

## SQLite DDL

```sh
node bin/tgcloud-bindings.mjs schema bots/my-php/db.sql dist/php
```

Run after building the project. This writes `tgcloud/schema.js` and preserves
hand-written schemas. The parser accepts `CREATE TABLE`, `CREATE INDEX` and
`CREATE UNIQUE INDEX` with optional `IF NOT EXISTS`, a single column primary key,
integer `AUTOINCREMENT`, `NOT NULL`, `UNIQUE`, literal string and numeric defaults,
column `CHECK (column IN (...))` and multi-column indexes. Use the types listed
below and declare each table before its indexes. Unsupported statements fail
before the output file is written. The command never executes the input SQL.

PDO and SQLite3 bind signed 64-bit parameters using a decimal string and an
integer cast outside JavaScript's safe range. SELECT results carry integer type
flags and decimal digits from SQLite. The host caches column names within one
invocation, including repeated wildcard reads of the same table. Each statement
reads current rows. Use explicit aliases for calculated columns and paginate
large SELECTs, which use a materialized SQLite query.

For a custom schema, copy the JSON and replace the table and column names. Each column has a `type` from `integer`, `text`, `real`, `numeric`, `boolean` or `json`. Optional flags are `primaryKey`, `notNull` and `unique`. The generator accepts one primary key column per table. Keep the JSON under version control and regenerate after changes. Use Telegram's [schema definitions](https://core.telegram.org/bots/serverless#declaring-tables) for more complex constraints.

## Direct SQL

The [Go client](../examples/go/sdk/README.md) and [PHP functions](../examples/php/README.md#call-the-database-and-http-from-php) expose the [raw SQL methods](https://core.telegram.org/bots/serverless#querying). Use named parameters with their prefix and pass values separately from SQL.

| Go | PHP | Result |
| --- | --- | --- |
| `client.DB.Get(sql, params, &row)` | `sdk_db_get($sql, $params)` | First row. Missing rows yield `sdk.ErrNoRows` in Go and `null` in PHP. |
| `client.DB.All(sql, params, &rows)` | `sdk_db_all($sql, $params)` | Rows with named fields. |
| `client.DB.Values(sql, params, &rows)` | `sdk_db_values($sql, $params)` | Rows with positional fields. |
| `client.DB.Run(sql, params)` | `sdk_db_run($sql, $params)` | Statement metadata and any `RETURNING` rows. |

```go
var row struct{ Letters int64 }
err := client.DB.Get("SELECT length(:phrase) AS letters", map[string]any{":phrase": "hello"}, &row)
if err != nil {
    return sendText(chatID, "Service unavailable.")
}
```

```php
$row = sdk_db_get('SELECT length(:phrase) AS letters', [':phrase' => 'hello']);
```

Both examples return a length of 5. Go decodes results using `encoding/json`. PHP returns arrays and throws `Exception` on host failures. For writes, read `RowsAffected` and `LastInsertRowid` in Go or `rowsAffected` and `lastInsertRowid` in PHP. Return only safe error messages to users.

## Outbound HTTP

`/http` calls a fixed public URL and verifies the response body. The [Go implementation](../examples/go/services.go) and [PHP implementation](../examples/php/bot.php) call [Telegram's fetch](https://core.telegram.org/bots/serverless#http) before composing their replies.

```go
response, err := client.Fetch("https://core.telegram.org/bots/serverless", sdk.FetchOptions{})
if err != nil || !response.OK {
    return sendText(chatID, "Service unavailable.")
}
body, err := response.Text()
if err != nil || !strings.Contains(body, "Telegram Serverless") {
    return sendText(chatID, "Unexpected response.")
}
return sendText(chatID, "Page found.")
```

```php
try {
    $response = sdk_fetch('https://core.telegram.org/bots/serverless');
    if ($response['ok'] && strpos($response['body'], 'Telegram Serverless') !== false) {
        return [sendText($chatId, 'Page found.')];
    }
} catch (Exception $error) {
    // Keep network diagnostics out of chat replies.
}
return [sendText($chatId, 'Service unavailable.')];
```

Use a fixed or allowlisted destination. For a POST, set `Method`, `Headers` and either `Body` (string) or `JSON` (automatically encoded). PHP uses `method`, `headers`, `body` and `json`. The JSON option sets `Content-Type: application/json` unless you provide one. See the [PHP JSON example](../examples/php/README.md#call-the-database-and-http-from-php).

Responses include `ok`, `status`, `statusText`, `url`, `headers` and a buffered `body`. Check the HTTP status even when transport succeeds. The default response type is text. With `ResponseType: "json"` or `'responseType' => 'json'` the bridge parses the response before returning it. Invalid JSON, including an HTML error page, produces a Go error or a PHP exception. Choose text if you need to inspect the raw error response.

For `net/http`, cURL, stream contexts, binary request and response bodies, multipart forms, cookies and redirects, see [HTTP client compatibility](portable.md#http-clients). In addition to `headers`, the response contains `headerValues`. Multiple `Set-Cookie` values are preserved when the host exposes them separately.

## Compatibility limits

- **Storage.** All filenames, DSNs and `:memory:` strings in compiled bot code resolve to the [one Telegram database](https://core.telegram.org/bots/serverless#the-database) for the linked project. The SDK controls file access and locking. Use a separate test project or explicit tenant keys.
- **SQL.** Send one statement per call. Common bound placeholders include `?`, `?NNN`, `:name`, `@name` and `$name` through the SQLite adapters. Supply a value for each used slot and avoid gaps. Use `sql.Named("id", id)` or a PHP binding for `:id`. Telegram restricts some pragmas, functions and schema operations. The deployed environment rejected explicit transactions, temporary tables and `sqlite_version()` during testing.
- **Atomicity.** Transactions and savepoints fail explicitly. Use a single atomic statement such as an upsert where possible. If several writes must commit together, redesign that operation or keep it on a transactional backend.
- **Results.** Rows are buffered. Use pagination and unique, nonnumeric column aliases. The adapter requests column names separately for SELECTs so empty results still expose metadata. SQLite can suffix duplicate names. Give placeholder expressions explicit aliases to keep their names stable when parameters are rewritten. SQL preparation errors may appear at execution time.
- **Types.** For direct `sdk_db_*` calls, Go, `RETURNING` and write metadata, keep integers within ±9,007,199,254,740,991 or explicitly select decimal text. Use nullable destinations for SQL NULL. An integral REAL such as `1.0` may arrive as an integer. Select `typeof(column)` for exact SQLite storage classes. If execution metadata exceeds the safe range, a write may already have committed when the driver reports an error. Check before retrying. The Go driver supports `[]byte`. PHP's compatibility classes reject BLOB/LOB values.
- **Runtime.** Native SQLite extensions, custom native functions and direct access to a database file are unavailable. Use [virtual files](portable.md#mount-files) for application data such as templates and attachments. Check [Go driver behavior](../examples/go/sdk/sqlite/README.md#execution-boundaries) and [PHP limitations](../examples/php/sqlite-example/README.md#platform-boundaries) against your actual queries.
