# Go bot example

The GopherJS entry calls `runJSONWithClient` once per update. It passes
the JSON envelope and a Go SDK client for that invocation. The handler
can use API, HTTP or database results before returning a JSON array of
actions. The JavaScript adapter delivers those actions in order through
Telegram's built-in `sdk.api`. Start with the
[project setup](../../README.md) for Node.js, npm, Go, and macOS requirements.

Run every shell block below from the repository root in Bash or zsh. Commands
using `(cd ... && ...)` run in a subshell and leave your shell at the repository root.

## Build and understand the example

```sh
# From the repository root.
npm ci
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go vet ./...)
npm run build:go
```

`dist/go/` contains the generated Telegram project. The builder selects Go
1.21.13 and GopherJS 1.21.0 automatically. Native `go test` compiles and checks the
Go logic. `build:go` compiles the bot into the JavaScript Telegram will run.

| File | Responsibility |
| --- | --- |
| [bot.go](bot.go) | Input envelope, Telegram types, `runJSONWithClient` and update routing. |
| [commands.go](commands.go) | Command parsing, replies, buttons, and argument validation. |
| [services.go](services.go) | Commands that await SQLite or HTTP results before replying. |
| [sdk/](sdk/README.md) | Reusable Go database and HTTP client, with native tests. |
| [sdk/sqlite/](sdk/sqlite/README.md) | A `database/sql` driver registering `sqlite` and `sqlite3`. |
| [main_gopherjs.go](main_gopherjs.go) | Exports the Promise-returning JavaScript `run` function. |
| [bot_test.go](bot_test.go) | Exercises commands, mentions, invalid arguments, and callbacks. |
| [services_test.go](services_test.go) | Checks SDK commands with a local transport. |
| [go.mod](go.mod) | Module and Go compatibility requirements. |

Help and utility replies use Russian. Database and HTTP examples use English. `/start` and `/help` display a
command list with buttons. `/echo hello` replies `hello`, `/sum 10 -3 2` reports
a sum of 9, `/id` shows chat and user IDs, and `/dice` returns a `sendDice` action.
Plain text is echoed, including Unicode, line breaks, and trailing spaces.
Messages without text are skipped. `/sum` accepts 2–20 signed decimal integers,
each between -1000000000 and 1000000000.

`/db hello` runs a bound SDK query and replies `SQLite · 5 · hello`.
`/sql hello` returns the same result using the `database/sql` driver and
positional placeholders. `/http`
fetches the Telegram Serverless documentation and checks its content before
replying `HTTP 200 · Telegram Serverless`. The optional `/note buy tea` command
saves a private-chat note with `database/sql`, and `/note` reads it. Set up the notes table using
[Persistent notes](../../docs/sdk.md#persistent-notes) first. Notes reject group
requests before making a database call.

## Add a command

The following example implements `/price tea`, tests the JSON result in Go,
then runs the compiled handler in Node.js.

### 1. Create your own source directory

Choose an unused destination. If `bots/my-go` already exists, choose another name
and substitute it in the remaining steps. The guard below makes the copy only
when that path is unused, including by a symlink.

```sh
# From the repository root.
mkdir -p bots
test ! -e bots/my-go && test ! -L bots/my-go &&
  cp -R examples/go bots/my-go
```

The copy includes the command parser, callback handler, JSON bridge,
module file, and baseline tests. Edit your source files in `bots/my-go/`.

### 2. Add the reusable price lookup

Create `bots/my-go/price.go` with this complete file.

```sh
# From the repository root.
cat > bots/my-go/price.go <<'GO'
package main

import "strings"

func priceReply(item string) string {
    if strings.EqualFold(strings.TrimSpace(item), "tea") {
        return "Tea costs 3 USD."
    }
    return "Usage: /price tea"
}
GO
```

In `bots/my-go/commands.go`, find `commandAction` and add this case inside its
`switch name`, immediately before `case "dice"`.

```go
case "price":
    return sendText(chatID, priceReply(args))
```

The parser passes the argument to
`priceReply`, and `sendText` creates the `sendMessage` action. `/price tea` returns
`Tea costs 3 USD.`. `/price` and `/price coffee` both return `Usage: /price tea`.
The helper also accepts `TEA` and surrounding whitespace. Add `/price tea` to
`helpText` when you want users to discover the command in the help menu.

### 3. Test the command in Go

Create `bots/my-go/price_test.go`. These fixtures call `runJSON`, so they exercise
the command parser, the new branch, the lookup, and the output protocol together.
They compare the returned actions directly and make no API requests.

```sh
# From the repository root.
cat > bots/my-go/price_test.go <<'GO'
package main

import "testing"

func TestPriceCommand(t *testing.T) {
    cases := []struct {
        name  string
        input string
        want  string
    }{
        {
            name: "known item",
            input: `{"type":"message","payload":{"chat":{"id":42},"text":"/price tea"}}`,
            want: `[{"method":"sendMessage","params":{"chat_id":42,"text":"Tea costs 3 USD."}}]`,
        },
        {
            name: "missing item",
            input: `{"type":"message","payload":{"chat":{"id":42},"text":"/price"}}`,
            want: `[{"method":"sendMessage","params":{"chat_id":42,"text":"Usage: /price tea"}}]`,
        },
        {
            name: "unknown item",
            input: `{"type":"message","payload":{"chat":{"id":42},"text":"/price coffee"}}`,
            want: `[{"method":"sendMessage","params":{"chat_id":42,"text":"Usage: /price tea"}}]`,
        },
        {
            name: "another bot",
            input: `{"type":"message","botUsername":"MyBot","payload":{"chat":{"id":42},"text":"/price@OtherBot tea"}}`,
            want: `[]`,
        },
    }

    for _, tc := range cases {
        t.Run(tc.name, func(t *testing.T) {
            got, err := runJSON(tc.input)
            if err != nil {
                t.Fatal(err)
            }
            if got != tc.want {
                t.Fatalf("runJSON() = %s, want %s", got, tc.want)
            }
        })
    }
}
GO

gofmt -w bots/my-go/price.go bots/my-go/price_test.go bots/my-go/commands.go
(cd bots/my-go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
(cd bots/my-go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go vet ./...)
```

All tests, including the copied baseline tests, should pass. The following input
produces the output in the first fixture.

```json
{
  "type": "message",
  "payload": { "chat": { "id": 42 }, "text": "/price tea" }
}
```

```json
[
  { "method": "sendMessage", "params": { "chat_id": 42, "text": "Tea costs 3 USD." } }
]
```

### 4. Build and preview the compiled handler

```sh
# From the repository root.
node bin/tgcloud-bindings.mjs build go bots/my-go dist/my-go message callback_query
node bin/tgcloud-bindings.mjs preview dist/my-go '/price tea'
```

The generated handlers are `dist/my-go/tgcloud/handlers/message.js` and
`callback_query.js`. Generated libraries live under
`dist/my-go/tgcloud/lib/tgcloud-bindings/`. Rebuild after each Go change.

Use [JSON input](../../docs/testing.md#preview-a-standalone-build) to test
callbacks or mentions. To publish the example with your command, follow the
[test bot instructions](../../README.md#3-connect-the-test-bot) using `dist/my-go`.

## Update and callback data

The JSON envelope passed to `runJSONWithClient` has four fields.

| Field | Meaning |
| --- | --- |
| `type` | Telegram update type, such as `message` or `callback_query`. |
| `payload` | The object inside that update, such as `update.message`. |
| `update` | The full `ctx.update` when available, or `null`. |
| `botUsername` | Optional username used to filter commands with `@username`. |

For a message, use `incoming.Chat.ID`, `incoming.From`, and `incoming.Text`.
`invocation.Update` is `json.RawMessage`, so you can decode additional metadata,
such as `update_id`, if your logic needs it. Add Telegram fields to the input
structs as needed. `encoding/json` ignores unknown fields. Use `int64` for chat
and user IDs. For commands containing `@username`, the JS adapter obtains the
bot's username through `sdk.api.getMe()` when `ctx.botUsername` was not supplied.
The fixture test supplies `botUsername` directly.

For a button, Telegram sends `callback_query`. Its `id` acknowledges the click,
`data` identifies the action, and `from` identifies the user who clicked. The user
is available as `query.From`. `query.Message.From` usually identifies the bot
that sent the button. `query.Message` or its chat may be absent for inline
messages.

The function `callbackActions` returns `answerCallbackQuery` first, followed by
the selected command action when a chat is available. It supports `help`, `id`,
and `dice`, with buttons declared in `helpAction`. An unknown button is
acknowledged with a message suggesting `/help`. Add a new button's data to the
`callbackActions` switch and route it through the shared command logic.

To handle another update type, add its decoding branch in `handle`, implement
its action generation, then include the type in the build command. Creating a
JS handler registers that update type with the generated Telegram project.

## Go runtime

Use ordinary Go functions for calculations, validation and text formatting.
The native test helper `runJSON` calls `runJSONWithClient` with no SDK
transport. Use it for commands such as `/price`. To consume SDK results, add a branch in `serviceAction` in
`services.go`, where the current invocation's `*sdk.Client` is available. The
GopherJS entry point calls `runJSONWithClient` and returns a Promise that resolves
after its Go goroutine finishes.

Dependencies must support Go 1.21 and GopherJS. Add and test dependencies in the
copied bot's `go.mod`, then build and preview the compiled handler. Code that uses
CGO, native extensions, OS processes, filesystem storage, or native network I/O
needs adaptation to the Telegram runtime. The [Go wrapper](../../scripts/build-go.mjs)
rejects nonzero timer delays. Remove `time.Sleep`, `time.After`, retry timers
and dependencies that schedule delayed work. Complete your handler's work before
its returned Promise resolves. Move delayed jobs to a separate worker or platform task.

For `database/sql`, use `sqlite.Open(client)` with the current invocation's SDK
client. The [driver](sdk/sqlite/README.md) also registers the `sqlite3` and
`sqlite` aliases for `sql.Open`. The [SQLite example](testdata/sqlite-bot/README.md)
uses this interface for an upsert and a read with `QueryRow().Scan()`.

Use `client.DB.Get`, `All`, `Values`, and `Run` for the direct SQL SDK interface,
and `client.Fetch` for HTTP.
These Go calls wait for the host's SDK Promise and return decoded results or Go
errors. They can be composed in a single handler, as the write followed by read
in `noteAction` demonstrates.

The client is bound to one invocation. Each pending request keeps its own channel
and callbacks, and overlapping invocations retain their own client. The handler
runs once while waiting for results. It returns Bot API actions after its
database and HTTP work is complete. The adapter executes those actions in order,
while direct `client.API.Call` requests return their results to Go. Use the
[standard HTTP transport](sdk/httptransport/README.md) with a library that accepts
`*http.Client`. The [portable example](testdata/portable-bot/README.md) also
shows `client.FS` and Telegram file downloads. See the
[Go SDK reference](sdk/README.md) for types, errors, native transport tests, and
JSON HTTP examples. If you rename the copied Go module, update its local SDK
import paths too.

See [testing](../../docs/testing.md) and [deployment](../../README.md#deploying-changes).
