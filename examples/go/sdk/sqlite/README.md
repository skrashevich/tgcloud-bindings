# SQLite driver for Go database/sql

This package implements `database/sql/driver` over Telegram Serverless's SQLite
SDK. In GopherJS builds it registers the driver names `sqlite` and `sqlite3`.
Use `Exec`, `Query`, `QueryRow`, `Prepare` and `Scan` with either name.

The [Go example](../../README.md) includes `/sql` and private-chat `/note`
commands using this driver. The separate
[SQLite example](../../testdata/sqlite-bot/README.md) demonstrates an ordinary
`sql.Open("sqlite3", "bot.sqlite")` application with positional placeholders.

## Register the SQLite driver

Use this import in the GopherJS build.

```go
import (
    "database/sql"
    _ "tgcloud-go-bot/sdk/sqlite"
)
```

To update and read an existing row, open the database inside the handler.

```go
db, err := sql.Open("sqlite3", "bot.sqlite")
if err != nil {
    return err
}
defer db.Close()

if _, err := db.Exec("UPDATE binding_notes SET note = ? WHERE chat_id = ?", text, chatID); err != nil {
    return err
}
var note string
if err := db.QueryRow("SELECT note FROM binding_notes WHERE chat_id = ?", chatID).Scan(&note); err != nil {
    return err
}
```

`sqlite` also works as the driver name. All DSN strings select the current
Telegram project's database. Telegram manages its storage and SQL permissions.
Create the table before running statements that use it. The bundled
notes table setup is described in [Persistent notes](../../../../docs/sdk.md#persistent-notes).

`tgcloud-go-bot` is the local module name in `examples/go/go.mod`. The driver and
its parent `sdk` package are included when copying the Go example. If you rename
that module, update its SDK import paths. For a source module that
uses this SDK as a separate local dependency, add a local `require` and `replace`
pointing to `examples/go`, as shown in the SQLite example's
[go.mod](../../testdata/sqlite-bot/go.mod).

## Use an invocation-specific connector

For handlers receiving `*sdk.Client`, use `sqlite.Open` to create an explicit
connection pool. The `/sql` and `/note` examples use this form.

```go
import (
    "database/sql"

    "tgcloud-go-bot/sdk"
    "tgcloud-go-bot/sdk/sqlite"
)

func openForInvocation(client *sdk.Client) *sql.DB {
    return sqlite.Open(client)
}
```

The equivalent standard-library construction is
`sql.OpenDB(sqlite.Connector{Client: client})`. Close the handle after the handler
finishes. This mode keeps the client supplied for that invocation, including
when several handlers await SDK requests at the same time.

Native Go tests can supply `sdk.New(fakeTransport)` and use the same connector.
The GopherJS driver aliases rely on the Telegram host, so native tests that need
an actual SQLite engine can keep their native driver in a `!gopherjs` source file.

## Parameters and results

The driver forwards SQL and ordered arguments to the common host adapter.
Supported placeholders include `?`, `?NNN`, `:name`, `$name`, and `@name`.
Use bare names with `sql.Named`.

```go
var phrase string
var letters int64
err := db.QueryRow(
    "SELECT ? AS phrase, length(?) AS letters",
    "hello", "hello",
).Scan(&phrase, &letters)

var note string
err = db.QueryRow(
    "SELECT note FROM binding_notes WHERE chat_id = :chat",
    sql.Named("chat", chatID),
).Scan(&note)
```

Handle each returned error before using its results. `QueryRow().Scan()` returns
`sql.ErrNoRows` for an empty result, and `Query` returns rows with ordered column
names. Text, integral and floating-point numbers, booleans, SQL `NULL`, and
`[]byte` BLOBs are supported. `sql.NullString` and other standard nullable scan
types work through `database/sql`. Nil byte slices bind `NULL`, while empty
non-nil slices bind an empty BLOB. `time.Time` arguments are stored as RFC3339Nano
text, and timestamp results scan as strings.

JSON transport uses JavaScript numbers, so integer parameters and results are
limited to -9007199254740991 through 9007199254740991. The driver rejects larger
integer values. Use text columns for exact values outside that range. Telegram
IDs fit the supported range.

An integral REAL value can arrive as an integer through JSON. Scan into a
typed destination or select `typeof(column)` if you need its SQLite storage class.

`Exec` returns `sql.Result`. `RowsAffected()` and `LastInsertId()` read the
platform's execution metadata. `Prepare` returns a reusable Go statement that
preserves the SQL and binds each new argument list through the host adapter.
Statements and query results support `Close`.

## Execution boundaries

Each request contains one SQL statement. One trailing semicolon is allowed,
and semicolons inside quoted strings or comments are preserved. Multiple
statements produce `sqlite.ErrMultipleStatements` before the request is sent.

Telegram Serverless denies transactions and savepoints. `Begin`, `BeginTx`, and
explicit transaction statements return `sqlite.ErrTransactions`. Each successful
statement commits under the platform's normal execution semantics. An upsert is
useful when one atomic statement can express the change.

Context cancellation is checked before sending a request. The platform transport
awaits an in-flight request through completion. Query results are buffered by
the host adapter, and platform response limits still apply. Keep delayed pool
maintenance and retry timers out of the GopherJS handler, as described in the
[Go runtime guide](../../README.md#go-runtime).

## Stable host for sql.Open

The generated runner binds `call.databaseHost ?? call` on the first invocation.
The [dispatcher](../../../../runtime/dispatch.js) creates a fresh SDK callback for
each update and supplies the same database host to all callbacks in the module.

If a different host function is supplied later, the module disables its aliased
`sql.Open` path until reload. Existing aliased connections check that state
before each operation. This prevents a pooled connection from silently using a
different invocation's host. Explicit `sqlite.Open(client)` and `Connector`
handles retain their own client and continue to work.

The application needs no additional JavaScript initialization. The
[SQLite example](../../testdata/sqlite-bot/README.md) exercises the default
host and keeps its database function independent of the SDK client.

## Native verification

Run these commands from the repository root in Bash or zsh.

```sh
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go vet ./...)
(cd examples/go/testdata/sqlite-bot && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
```

The tests exercise the real `database/sql` layer with a local SDK transport,
including scans, placeholder forwarding, prepared statement reuse, metadata,
BLOBs and nulls, SQL boundary checks, close behavior, and context cancellation.
