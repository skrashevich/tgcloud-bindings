# Test Go and PHP bots

Run commands from the repository root after [installing the build tools](../README.md#quick-start).

| Method | Code under test | Effects |
| --- | --- | --- |
| Local `preview` | A standalone build | Prints actions. SDK calls use local fixtures and an optional writable SQLite database. |
| `check:cloud` | The bundled examples, either local or published | Runs a temporary endpoint with the real Telegram SDK. The 24 cases return actions as data. |
| `tgcloud run handlers/message` | A generated message handler | Executes the dispatcher. It can send messages and change live data. |
| Chat with a published test bot | Deployed handlers and webhook | Verifies delivery, permissions and button clicks. |

## Preview a standalone build

Use a trusted Go or PHP project. The combined demo has a separate router and
two language modules. Test it with the [combined cloud check](#cloud-checks-for-the-examples).

```sh
npm run build:php
node bin/tgcloud-bindings.mjs preview dist/php '/echo hello'
```

The text argument creates a private message in chat `42` from user `7`.
Expect the following result.

```json
[
  { "method": "sendMessage", "params": { "chat_id": 42, "text": "hello" } }
]
```

Omit the text to read a single JSON object from standard input. A Telegram
Update must have an integer `update_id` and one update field. Use synthetic
values or remove personal data and credentials before saving fixtures.

```sh
node bin/tgcloud-bindings.mjs preview dist/php <<'JSON'
{"update_id":100,"message":{"chat":{"id":42,"type":"private"},"from":{"id":7},"text":"/echo hello"}}
JSON
```

The [input envelope](../README.md#update-and-action-format) also accepts
`botUsername` for commands with mentions. Preview calls the compiled `run`
function directly, so the dispatcher cannot look up the username for you.
This example should return `[]`.

```sh
node bin/tgcloud-bindings.mjs preview dist/php <<'JSON'
{"type":"message","botUsername":"ExampleBot","payload":{"chat":{"id":42},"text":"/echo@OtherBot hello"}}
JSON
```

Use `--mock` for [Bot API, HTTP and file fixtures](portable.md#try-both-handlers-offline).
Use `--sqlite` with Node.js 24+ for [a local database](sdk.md#test-sqlite-locally).
Put options before the message. An in-memory database lasts for one preview.

```sh
node bin/tgcloud-bindings.mjs preview dist/php --sqlite :memory: '/sql hello'
```

## Local tests

For the full suite, install the Go build tools and a 64-bit PHP CLI with
`curl`, `mbstring`, `pdo_sqlite` and `sqlite3`. Use Node.js 24+ to include SQLite previews.

[GitHub Actions](../.github/workflows/ci.yml) runs on every push and pull request.
It tests and vets each Go module, including the examples under `testdata`,
and runs the native PHP, SQLite and integration suites. It builds the standalone
bots, portable examples and combined demo. The demo test runs all 24 cases
through both compiled engines with in-memory SQLite and an HTTP fixture.
It checks the same expectations as the cloud test and compares the two engines.
CI requires no Telegram credentials and never deploys a bot.

| Command | Coverage |
| --- | --- |
| `npm test` | Compiled handlers in restricted V8, SDK behavior, build configuration, schema, runtime isolation and native comparisons |
| `npm run build:demo && npm run test:demo` | Offline Go and PHP comparison on the [demo cases](../test/fixtures/cloud-cases.json) with Node.js 24+ |
| `npm run test:php-sqlite` | PDO and SQLite3 behavior in native and embedded PHP |
| `php examples/php/test.php` | Native PHP commands, SDK fixtures and private notes |
| `(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go test ./...)` | Go commands, callbacks, SDK, database driver and HTTP transport |
| `(cd examples/go && CGO_ENABLED=0 GOTOOLCHAIN=go1.21.13 go vet ./...)` | Go static checks |
| `npm run php:coverage -- --missing` | Function names registered in the embedded engine compared with selected local PHP extensions |
| `npm run --silent php:coverage -- --json` | Machine-readable function report including absent and restricted calls |

Run [doctor](doctor.md) on your source directory as well. A registered
function can have platform limits. Test the arguments and options your bot uses.
For converter or loader changes, [regenerate the PHP engine](../vendor/php-wasm/README.md#regeneration)
before building and testing.

## Cloud checks for the examples

Build and [connect a test bot](../README.md#3-connect-the-test-bot) in the
chosen directory. Select one command per column for that project.
The local build check needs no publication.

| Example | Check local modules on Telegram | Check published modules on Telegram |
| --- | --- | --- |
| PHP | `npm run check:cloud -- dist/php php` | `npm run check:cloud -- dist/php php --deployed` |
| Go | `npm run check:cloud -- dist/go go` | `npm run check:cloud -- dist/go go --deployed` |
| Combined | `npm run check:cloud` | `npm run check:cloud -- dist/demo --deployed` |

[check-cloud.mjs](../scripts/check-cloud.mjs) creates a temporary endpoint.
**One Telegram run request** calls `getMe`, invokes the message handler with
no text, then evaluates [24 cases](../test/fixtures/cloud-cases.json)
sequentially with a fresh SDK callback for each event. The combined check
runs 24 Go and 24 PHP cases in that request and compares their results.
The examples query SQLite and make a real HTTPS request. The client checks
the returned actions and exits with an error on a failed expectation.

Inspect `cloud-check.json` in the chosen directory. It records the bot,
results and platform `time` in seconds. The console reports milliseconds.
`--deployed` fetches the published sources for the temporary run and records
`deployed_revision`. Neither mode publishes code. These expectations apply
to the bundled examples. Use your own fixtures for custom commands.

- For [persistent notes](sdk.md#persistent-notes), create the table first.
  `npm run check:sqlite -- dist/demo` builds both SQLite examples.
  `npm run check:cloud -- dist/demo --deployed --notes` checks the published
  command handlers. These tests make extra requests, write a temporary row
  in the linked database and check its removal.
- For [files and direct API calls](portable.md#verify-on-telegram), run
  `npm run check:portable -- dist/demo`. This rebuilds both portable examples,
  exercises a temporary KV key and checks upload preparation.
- For delivery and callbacks, [publish to the test bot](../README.md#4-publish-and-verify)
  and try the commands in Telegram.

## Measurements

For the signed 64-bit PHP engine, one temporary combined call on Telegram
completed all 24 PHP and 24 Go cases in 886 ms with identical actions.
The check included `getMe` and a textless update. This single measurement
covers both engines together. It excludes upload time and chat delivery.
Read `time` in the generated `cloud-check.json` for your own runs.

PHP starts with 12 MiB of linear memory on hosts with resizable buffers.
JavaScript code, files, V8 allocations and the prepared image consume additional
memory. The Telegram execution report does not include peak RSS.
