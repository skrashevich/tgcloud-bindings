# Go database/sql example

The bot uses the Telegram SQLite driver with
ordinary `sql.DB.Exec`, `QueryRow`, positional `?` placeholders, and `Scan`.
`runJSON` opens it with `sql.Open("sqlite3", "bot.sqlite")`.

For each private-chat input, it saves `payload.text` under `payload.chat.id`,
reads that note, and returns a `sendMessage` action containing `Note · <text>`.
The text is the entire note. An input of `/note tea` therefore saves those exact
characters. The normal [Go bot](../../README.md) provides the `/note` command
interface separately.

## Build

From the repository root, install the project's build dependencies, test the
fixture, and build its Telegram handlers.

```sh
npm ci
(cd examples/go/testdata/sqlite-bot && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
node bin/tgcloud-bindings.mjs build go examples/go/testdata/sqlite-bot dist/sqlite-go message
```

The fixture's local `go.mod` replacement points at `examples/go`, which supplies
the reusable driver. A blank import registers the driver.

```go
import (
    "database/sql"
    _ "tgcloud-go-bot/sdk/sqlite"
)
```

Open the database inside the handler.

```go
db, err := sql.Open("sqlite3", "bot.sqlite")
```

Both `sqlite3` and `sqlite` are registered for GopherJS. Every DSN selects the
current Telegram project's managed database. The builder supplies the stable
host automatically before executing the Go handler.

## Input and output

The Go entry point receives the project's envelope, including a private chat.

```json
{
  "type": "message",
  "payload": {
    "chat": { "id": 42, "type": "private" },
    "text": "buy tea"
  }
}
```

After its upsert and read succeed, it returns the following actions JSON.

```json
[
  { "method": "sendMessage", "params": { "chat_id": 42, "text": "Note · buy tea" } }
]
```

Create the `binding_notes` table using
[Persistent notes](../../../../docs/sdk.md#persistent-notes) before the first
cloud run. This fixture makes real database changes when tested on Telegram.
For an offline run, [prepare a local SQLite file and preview the handler](../../../../docs/sdk.md#test-sqlite-locally).
[bot_test.go](bot_test.go) uses an explicit [connector](../../sdk/sqlite/README.md#use-an-invocation-specific-connector)
for native transport tests.
