# Portable Go bot fixture

This fixture demonstrates direct Bot API access, packaged assets, temporary
files, binary file operations, and a standard `net/http.Client` through the Go
SDK adapters. Its `/probe` handler returns a message action. It calls `getMe` and
fetches the Telegram Serverless documentation while composing that action.

The handler performs the following operations.

1. Reads `/assets/greeting.txt`, whose packaged content is `hello` plus a newline.
2. Writes `hello` to `/tmp/greeting.txt`, appends `!`, and reads it back.
3. Checks a binary temporary file containing `00 7f 80 ff` by writing, reading,
   checking its size, and deleting it.
4. Calls `client.API.GetMe()` to learn the current bot's username.
5. Uses `http.Client` with `httptransport.New(client)` to fetch and verify the
   Telegram Serverless documentation.
6. Returns a `sendMessage` action containing `hello! · @<username> · HTTP 200`.

The `/copy` **caption** on a private document of 1–131,072 bytes uses
`client.Download` and returns a `sendDocument` action with `sdk.FileBytes`.
Use the [offline fixtures](../../../../docs/portable.md#try-both-handlers-offline)
to test the upload without delivering it. Other message text produces an empty action list. Missing input fields or a
failed operation produce an explicit Go error, which rejects the handler's
Promise.

## Build and native checks

Run from the repository root in Bash or zsh. The output below uses an unused
temporary directory, so it is independent of any existing bot project.

```sh
npm ci
(cd examples/go/testdata/portable-bot && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)
portable_build=$(mktemp -d /tmp/tgcloud-portable.XXXXXX)
node bin/tgcloud-bindings.mjs build go examples/go/testdata/portable-bot "$portable_build" message
```

`tgcloud.json` declares the packaged asset and the `message` update type. The
builder embeds the asset in generated JavaScript modules. The local `go.mod`
replacement points to `examples/go`, which provides the SDK packages. Native
tests use a local transport and make no Telegram or HTTP requests.

The resulting project contains the generated handler, Go modules, shared host,
and packaged asset modules. The `net/http` dependency is larger than the basic
bot, so the builder splits it to fit Telegram's module size limit.

## Input and output

The Go entry point receives an envelope such as the following.

```json
{
  "type": "message",
  "payload": {
    "chat": { "id": 42, "type": "private" },
    "text": "/probe"
  }
}
```

For a bot named `portable_testbot`, successful execution returns these actions.

```json
[
  {
    "method": "sendMessage",
    "params": {
      "chat_id": 42,
      "text": "hello! · @portable_testbot · HTTP 200"
    }
  }
]
```

Use [offline preview](../../../../docs/portable.md#try-both-handlers-offline)
to inspect the returned actions. The bundled fixture returns `@fixture_bot`.
A cloud `tgcloud run handlers/message` executes the dispatcher and can send
the reply. See [cloud checks](../../../../docs/portable.md#verify-on-telegram)
and the [Go SDK reference](../../sdk/README.md).
