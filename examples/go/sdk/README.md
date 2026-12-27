# Go SDK client

The `sdk` Go package lets a handler consume Telegram Serverless database, HTTP and
Bot API results before returning its remaining actions. It also exposes virtual files. The GopherJS entry point
creates a client for the current invocation and passes it to `runJSONWithClient`.
For `database/sql`, use the
[SQLite driver](sqlite/README.md), which supports `sql.Open("sqlite3", dsn)` and
`sql.Open("sqlite", dsn)`. The direct SDK API below is also available.
See [services.go](../services.go) for the `/db`, `/sql`, `/http`, and `/note` commands, and
the [Go guide](../README.md) for the complete bot structure.

Import the package with the module path from the example.

```go
import "tgcloud-go-bot/sdk"
```

The examples below assume `client` is the `*sdk.Client` passed into your service
handler. Keep that client local to the invocation. If you rename the copied Go
module, update this import path in the bot's files.

## Call the Bot API

Use `client.API.GetMe()` for the current bot or `client.API.Call` to supply a method, its parameters and a pointer to the expected result. In this example `client` belongs to the current update. Use `nil` as the destination if you do not need the response.

```go
func chatTitle(client *sdk.Client, id int64) (string, error) {
    var chat struct {
        Title string `json:"title"`
    }
    err := client.API.Call("getChat", map[string]any{"chat_id": id}, &chat)
    return chat.Title, err
}
```

Use `var apiErr *sdk.BotAPIError` and `errors.As(err, &apiErr)` to read `Method`, `Code`, `Description` and `Parameters`. Direct calls take effect immediately. Return only actions that still need dispatch. See [how to get a sent message ID](../../../docs/portable.md#get-the-result-of-a-send).

## Files and HTTP clients

Use `client.FS.ReadFile`, `WriteFile`, `AppendFile`, `Remove`, `Stat` and `ReadDir`. Read-only consumers can accept `client.FS` as `io/fs.FS`. The mount names work in relative `io/fs` paths.

```go
func saveGreeting(client *sdk.Client) error {
    data, err := fs.ReadFile(client.FS, "assets/greeting.txt")
    if err != nil {
        return err
    }
    return client.FS.WriteFile("/tmp/greeting.txt", data)
}
```

Import `"io/fs"` and declare the [asset](../../../docs/portable.md#mount-files) in `tgcloud.json`. `/tmp` is discarded after the update. `/kv` supports small persistent files by exact key. Download Telegram data with `client.Download(fileID)` and use `sdk.FileBytes(name, data, mime)` or `sdk.FilePath(name, path, mime)` for uploads in direct calls and action parameters. For a queued upload keep the file until dispatch.

Set `http.Client{Transport: httptransport.New(client)}` to send requests through the SDK. Import `"tgcloud-go-bot/sdk/httptransport"`. See the [transport reference](httptransport/README.md) and [complete bot](../testdata/portable-bot/README.md) for setup and limits.

## Read SQL results

`Get`, `All`, and `Values` decode JSON into the destination you supply. Use Go
struct fields with JSON tags or maps, and pass named parameters separately from
SQL. `Get` returns `sdk.ErrNoRows` when the query returns `null`.

```go
var row struct {
    Phrase  string `json:"phrase"`
    Letters int64  `json:"letters"`
}
err := client.DB.Get(
    "SELECT :phrase AS phrase, length(:phrase) AS letters",
    map[string]any{":phrase": "hello"},
    &row,
)
if err != nil {
    return sendText(chatID, "Service unavailable.")
}
return sendText(chatID, "SQLite · "+strconv.FormatInt(row.Letters, 10)+" · "+row.Phrase)
```

The service handler above needs `strconv` in its imports. The same client also
provides the following methods.

```go
var rows []struct {
    Note string `json:"note"`
}
err := client.DB.All(
    "SELECT note FROM binding_notes WHERE chat_id = :chat",
    map[string]any{":chat": chatID},
    &rows,
)

var values [][]string
err = client.DB.Values("SELECT 'tea', 'coffee'", nil, &values)
```

Check each returned error before using the decoded result. `nil` parameters are
sent as an empty options object. JSON number decoding follows `encoding/json`
rules, so use `int64` fields for Telegram IDs and integral database columns.

## Write and then read

`Run` returns `sdk.RunResult` with `RowsAffected`, `LastInsertRowid`, and
`Rows []json.RawMessage` for statements with `RETURNING`. Wait for one call before
issuing a dependent one.

```go
result, err := client.DB.Run(
    "UPDATE binding_notes SET note = :note WHERE chat_id = :chat",
    map[string]any{":chat": chatID, ":note": "buy tea"},
)
if err != nil {
    return sendText(chatID, "Service unavailable.")
}
if result.RowsAffected == 0 {
    return sendText(chatID, "No note yet.")
}
```

The bundled `/note buy tea` command uses the `database/sql` driver's upsert followed
by a read. `/note` reads the current value. Both require `payload.chat.type` to be `private` and
return `Use a private chat.` before database access for other chat types. The
table setup is described in
[Persistent notes](../../../docs/sdk.md#persistent-notes).

Sequential requests retain their usual database semantics. An error in a later
request does not roll back an earlier successful write. Use one SQL statement
for an atomic operation when that fits your application.

## Fetch text or JSON

`Fetch` returns `(*sdk.Response, error)`. Its response includes `Status`, `OK`,
`StatusText`, `URL`, `Headers`, and `Body`. Transport and SDK failures return a Go
error. HTTP 4xx and 5xx responses have `OK == false` and remain available for your
handler to inspect.

Text is the default response type.

```go
response, err := client.Fetch("https://core.telegram.org/bots/serverless", sdk.FetchOptions{})
if err != nil || !response.OK {
    return sendText(chatID, "Service unavailable.")
}
text, err := response.Text()
if err != nil {
    return sendText(chatID, "Service unavailable.")
}
```

For JSON requests and responses, set `JSON` and `ResponseType`.

```go
response, err := client.Fetch("https://your-service.example/products", sdk.FetchOptions{
    Method:       "POST",
    Headers:      map[string]string{"Accept": "application/json"},
    JSON:         map[string]any{"name": "tea"},
    ResponseType: "json",
})
if err != nil || !response.OK {
    return sendText(chatID, "Service unavailable.")
}
var product struct {
    Price int64 `json:"price"`
}
if err := response.DecodeJSON(&product); err != nil {
    return sendText(chatID, "Service unavailable.")
}
```

Use `Form` for multipart fields and uploads. A slice produces repeated fields,
and `FileBytes` or `FilePath` supplies an upload descriptor.

```go
response, err := client.Fetch("https://your-service.example/upload", sdk.FetchOptions{
    Method: "POST",
    Form: map[string]any{
        "title":      "note",
        "tag":        []string{"go", "sdk"},
        "attachment": sdk.FileBytes("note.txt", []byte("hello"), "text/plain"),
    },
})
```

Replace the example URL with your service and check the returned error and status.
Choose one request body option. Use `Body` for text, `BodyBytes` for binary data,
`JSON` for a JSON value, or `Form` for multipart fields. The host supplies the
multipart boundary and content type. `Response.Text()` expects the default
text response, and `Response.DecodeJSON` expects `ResponseType: "json"`.
Bodies are buffered into JSON-safe values by the common host bridge. The shared
[SDK guide](../../../docs/sdk.md) documents platform limits and supported options.

## Errors and native tests

Use `errors.Is(err, sdk.ErrNoRows)` for an empty `Get` result. `sdk.ErrUnavailable`
means the client has no transport, such as the pure `runJSON` test path. A host
failure produces `*sdk.Error` with `Method` and `Message`. Underlying transport
and JSON-decoding errors are wrapped with the method name.

Native tests inject `sdk.New` with a `sdk.CallFunc`, which returns the same JSON
envelope as the host. This complete test exercises the real `/db` command and
its response formatting without accessing Telegram.

```go
package main

import (
    "encoding/json"
    "testing"

    "tgcloud-go-bot/sdk"
)

func TestDatabaseReplyLocally(t *testing.T) {
    client := sdk.New(func(method, sql string, named map[string]any) (json.RawMessage, error) {
        if method != "db.get" || named[":phrase"] != "hello" {
            t.Fatalf("unexpected SDK request: %s %s %#v", method, sql, named)
        }
        return json.RawMessage(`{"ok":true,"value":{"phrase":"hello","letters":5}}`), nil
    })
    got, err := runJSONWithClient(
        `{"type":"message","payload":{"chat":{"id":42},"text":"/db hello"}}`,
        client,
    )
    if err != nil {
        t.Fatal(err)
    }
    want := `[{"method":"sendMessage","params":{"chat_id":42,"text":"SQLite · 5 · hello"}}]`
    if got != want {
        t.Fatalf("reply = %s, want %s", got, want)
    }
}
```

Place the test in a `_test.go` file next to the bot tests. Run these checks from the repository root.

```sh
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go vet ./...)
```

The package's own tests cover all four database methods, no-row results, HTTP
text and JSON decoding, response metadata, and errors. The bot tests cover
command routing, note request order, and group privacy.

## JavaScript transport

The compiled module exports `run(inputJSON, call)`, which returns a Promise of
the actions JSON string. `call(method, arg, options)` belongs to the invocation
and returns a Promise resolving to `{ok: true, value: ...}` or
`{ok: false, error: "..."}`. Methods are `db.get`, `db.all`, `db.values`, `db.run`,
`api`, `file.download`, the `fs.*` file operations and `fetch`. The SQLite driver additionally uses `sqlite.query` and `sqlite.exec`
with ordered arguments. Values crossing this boundary must be JSON-safe.

The Go entry point runs the handler in a goroutine. Each SDK call registers its
Promise callbacks and waits on its own channel. JavaScript can complete another
invocation while that request is pending. A resolved response wakes the waiting
Go code, which continues from that call. Writes execute once per explicit call.

The export rejects malformed input or an uncaught Go panic. The example service
commands convert expected service failures into `Service unavailable.`. The
wrapper supports Promise-based SDK waits, while delayed Go timers such as
`time.Sleep` remain unavailable. Await database and HTTP work through this client.
