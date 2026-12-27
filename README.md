# Go and PHP bots on Telegram Serverless

[![PHP and Go](https://github.com/skrashevich/tgcloud-bindings/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/skrashevich/tgcloud-bindings/actions/workflows/ci.yml)

Write the logic for one Telegram update in Go or PHP. The build turns it into JavaScript modules that run in Telegram's V8 environment. Your handler can call the Bot API directly, use HTTP, read and write files, and return additional actions for delivery. Telegram hosts the handler and supplies the bot identity through its SDK. [Telegram Serverless](https://core.telegram.org/bots/serverless)

| Runtime | How it runs in Telegram | Start here |
| --- | --- | --- |
| PHP 7.4.33 · signed 64-bit integers | The Zend engine, converted to JavaScript with `wasm2js`, executes the bundled PHP files. The build prepares Zend and the SDK once. Each update starts with isolated PHP state. | [Write a PHP command](examples/php/README.md) · [Entry points, includes and Composer](docs/php-project.md) |
| Go 1.21.13 | GopherJS 1.21.0 compiles the Go module and SDK bridge to JavaScript. The exported `run` function calls `runJSONWithClient` for each update. | [Write a Go command](examples/go/README.md) · [Go SDK](examples/go/sdk/README.md) |

Both command walkthroughs implement `/price tea`. The [combined demo](#combined-demo) runs the two bundled examples in one bot.

| Task | Guide |
| --- | --- |
| Build, preview and publish a test bot | [Quick start](#quick-start) |
| Schedule tasks, serve a Mini App or configure secrets | [Cloud integrations](docs/cloud.md) |
| Import SQLite DDL | [Schema generator](docs/sdk.md#sqlite-ddl) |
| Check sources and dependencies | [Doctor](docs/doctor.md) |
| Handle an update and return actions | [Update and action format](#update-and-action-format) |
| Call the Bot API, fetch URLs or work with files | [Go and PHP examples](docs/portable.md) |
| Query SQLite or store notes | [Go database/sql](docs/sdk.md#go-sqlite-driver) · [PHP PDO and SQLite3](docs/sdk.md#php-pdo-and-sqlite3) · [Direct SQL](docs/sdk.md#direct-sql) |
| Replay updates, run all 24 cases or measure execution | [Testing and measurements](docs/testing.md) |

## Quick start

Clone the project and enter its directory.

```sh
git clone https://github.com/skrashevich/tgcloud-bindings.git
cd tgcloud-bindings
```

Run the shell examples from the project root in Bash or Zsh. Commands in parentheses change directories only for that command. Use a **separate test bot** for the first deployment.

### 1. Install the build tools

Install Node.js 18 or newer with npm. The PHP build runs entirely in Node.js. Use Node.js 24 or newer for local SQLite previews. Native PHP tests and the function coverage report require a local PHP CLI.

For Go or the combined demo, install Go 1.21 or newer with toolchain downloads available. On macOS the Go build also needs Xcode Command Line Tools for the external linker. The first build downloads the pinned Go toolchain and compiler if needed.

```sh
npm ci
```

Use [doctor](docs/doctor.md) to check a source directory before building.

```sh
node bin/tgcloud-bindings.mjs doctor examples/php/portable-bot
npm run doctor -- examples/go/testdata/portable-bot --strict
```

### 2. Build one project

Choose one row. The output folder is a complete Telegram CLI project. The commands below use the PHP build as an example.

| Build | Command | Output |
| --- | --- | --- |
| Go | `npm run build:go` | `dist/go` |
| PHP | `npm run build:php` | `dist/php` |
| Two independent [API, HTTP and file examples](docs/portable.md) | `npm run build:portable` | `dist/portable-go` and `dist/portable-php` |
| Both languages in one bot | `npm run build:demo -- dist/demo my_test_bot` | `dist/demo` |

For the demo, replace `my_test_bot` with the bot's username. The router uses it to recognize commands addressed to the bot in groups. Running `npm run build:demo` without arguments uses `svkserverlessbot`.

```sh
npm run build:php
(cd dist/php && npx tgcloud status)
```

The default Go and PHP examples include two handlers, the compiled bot, the SDK dispatcher, HTTP and file helpers, assets and the SQLite adapter. Large builds can include extra library modules. A missing login or snapshot is normal at this point. Use your chosen output folder in every CLI command below.

For a standalone build, try a local preview before logging in. The following command prints a `sendMessage` action with chat ID `42` and text `hello`. No Telegram request is made.

```sh
node bin/tgcloud-bindings.mjs preview dist/php '/echo hello'
```

To try direct API, HTTP and binary file handling without credentials, use the [offline fixtures](docs/portable.md#try-both-handlers-offline).

```sh
npm run build:portable
node bin/tgcloud-bindings.mjs preview dist/portable-go --mock test/fixtures/portable.json /probe
node bin/tgcloud-bindings.mjs preview dist/portable-php --mock test/fixtures/portable.json /probe
```

### 3. Connect the test bot

In [@BotFather](https://t.me/BotFather), select the test bot, enable **Serverless**, then open **CLI Access → Access token**. The CLI expects a token in the form `app<id>:<secret>`. Generated handlers use Telegram's built-in `api` client. Keep credentials out of the sources.

```sh
(cd dist/php && npx tgcloud login)
(cd dist/php && npx tgcloud status)
```

Enter the CLI token at the hidden prompt. Check the linked app ID in `status`, then run the cloud check for your build. Confirm the bot username in its output. This tests the bundled example on Telegram without publishing it.

| Build | Cloud check |
| --- | --- |
| Go | `npm run check:cloud -- dist/go go` |
| PHP | `npm run check:cloud -- dist/php php` |
| Combined demo | `npm run check:cloud` |

For the portable examples, use the [API, HTTP and file check](docs/portable.md#verify-on-telegram). For a customized bot, use the [compiled handler preview](docs/testing.md#preview-a-standalone-build) and your own test cases.

### 4. Publish and verify

For `/note`, create the [notes table](docs/sdk.md#persistent-notes) before publishing the handlers. All other commands work without creating a table.

Review the planned changes. A full `push` makes the cloud module list match this folder, including deletions. If you see unexpected changes, follow the [deployment guidance](#deploying-changes) before proceeding.

```sh
(cd dist/php && npx tgcloud diff)
```

When the changes match your test project, publish it.

```sh
(cd dist/php && npx tgcloud push)
(cd dist/php && npx tgcloud webhook)
```

Look for an in-sync webhook with `message` and `callback_query`. If the test bot is out of sync, run `npx tgcloud webhook sync` inside its output folder. Open the bot in Telegram, send `/start`, try `/echo hello`, and press the middle button in the help keyboard. You should receive `hello` and then the chat and sender IDs. For the [combined demo](#combined-demo), use `/php /help` to open the keyboard and `/php /echo hello` to see a labeled reply.

## Example commands

The bundled bots use Russian for the command menu and English for the SDK examples. The table describes the responses in English. The two implementations accept the same inputs.

| Send | Expected behavior |
| --- | --- |
| `/start` or `/help` | Show help and buttons for help, IDs and dice. |
| `/echo hello 👋` | Return `hello 👋`, preserving Unicode, newlines and trailing spaces. |
| `/sum 10 -3 2` | Return a sum of 9. Each of the 2–20 signed decimal integers must be between −1,000,000,000 and 1,000,000,000. |
| `/id` | Show the chat ID and the sender ID when available. |
| `/dice` | Ask Telegram to roll an animated die using `sendDice`. |
| `/sql hello` | Query SQLite through Go `database/sql` or PHP PDO. Expect `SQLite · 5 · hello`. |
| `/db hello` | Get the same result through the direct database SDK. |
| `/http` | Fetch Telegram's Serverless page and check its contents. Expect `HTTP 200 · Telegram Serverless`. |
| `/note buy tea`, then `/note` | Store and read one note per private chat. Requires the [notes table](docs/sdk.md#persistent-notes). |
| Ordinary text | Echo it. Messages without text are ignored. |
| Unknown command | Suggest opening `/help`. |

A button press produces a `callback_query`. The example acknowledges it first, then sends a reply if there is a chat. An unknown callback produces a short notice. If the callback came from an inline message without a chat, the bot can still acknowledge the click.

### Combined demo

The [demo router](examples/demo/router.js) uses `/go` or `/php` to select a language for **one message**. Try these commands after publishing your combined build.

```text
/start
/go /echo hello
/php /echo hello
/go /sum 10 -3 2
/php /sum 10 -3 2
/go /sql hello
/php /db hello
/php /http
/go /note buy tea
/php /note
/php
```

The first two echoes read `Go · hello` and `PHP · hello`. A language command on its own opens that implementation's help. Buttons include a language prefix such as `php:id`, so a click routes back to the right implementation. The router splits long labeled text into chunks. Unprefixed messages go to Go, except for `/start`, which explains language selection.

Both languages share the bot's database. In a private chat, the PHP read above returns `PHP · Note · buy tea` after the Go write. Use sample text only. The note stays in the database until replaced or removed.

The demo builder always compiles the bundled examples. Use the standalone builder below for your own sources. Publishing two standalone builds to one bot in succession replaces the first implementation with the second.

## Build your own bot

Start with the [Go example](examples/go/README.md) or [PHP example](examples/php/README.md). Each guide shows how to copy the example, add a command, and test it. The general command is

```text
node bin/tgcloud-bindings.mjs build <go|php> [source-dir] [project-dir] [update-type ...]
```

For example, after following the relevant walkthrough, rebuild with one of these commands.

```sh
node bin/tgcloud-bindings.mjs build go bots/my-go dist/my-go message callback_query
node bin/tgcloud-bindings.mjs build php bots/my-php dist/my-php message callback_query
```

The default source and project directories are `examples/<language>` and `dist/<language>`. Paths are relative to the current directory. When the update list is omitted, the builder reads `updates` from the source directory's `tgcloud.json`. The fallback is `message` and `callback_query`. Both languages can [declare assets](docs/portable.md#mount-files) there. Each supplied name creates one handler. Implement its corresponding code path in Go or PHP before adding an update type. [Telegram Update fields](https://core.telegram.org/bots/api#update)

```text
dist/my-go/
├── .tgcloud/                   CLI login and local snapshot
└── tgcloud/
    ├── handlers/
    │   ├── message.js
    │   └── callback_query.js
    └── lib/tgcloud-bindings/
        ├── bot.js              compiled bot and language runtime
        ├── go-part-1.js        additional Go packages when needed
        ├── dispatch.js         adapter for the Telegram SDK
        ├── host.js             per-invocation SDK operations
        ├── files.js            virtual files and upload descriptors
        ├── bytes.js            portable binary conversion
        ├── assets.js           packaged resources
        └── sqlite.js           SQL parameters and result conversion
```

Edit your source folder and rebuild. The standalone builder replaces modules marked as generated and removes generated handlers omitted from the new route list. It refuses to overwrite an unmarked file at a generated path. Both builders preserve the CLI state in `.tgcloud/`. Keep source code, custom JS and schema files under version control. This project's `.gitignore` excludes `dist/`, `node_modules/` and `.tgcloud/`.

## Update and action format

For a new message, Telegram passes a `Message` to the handler. The [dispatcher](runtime/dispatch.js) wraps it for the language runtime. In Go, `runJSONWithClient` receives a JSON string and the invocation’s SDK client. In PHP, `bot.php` reads the decoded associative array from `$tgcloudInput`.

```json
{
  "type": "message",
  "payload": {
    "chat": { "id": 42 },
    "from": { "id": 7 },
    "text": "/echo hello"
  },
  "update": null
}
```

- `type` is the update field name. `payload` is the object from that field, such as `update.message` or `update.callback_query`.
- `update` contains the full `ctx.update` when supplied, including `update_id`. A synthetic invocation can have `null` here.
- `botUsername` is optional. The dispatcher uses `ctx.botUsername` if provided and calls `api.getMe()` when a command has an explicit mention and the username is unknown. The examples compare mentions without regard to case.

The example returns one action for this input.

```json
[
  { "method": "sendMessage", "params": { "chat_id": 42, "text": "hello" } }
]
```

Return `[]` to ignore an event. Use the Bot API method name and its usual `snake_case` parameters. The dispatcher validates the structure of the entire list, then awaits each `api[method](params)` in order. Telegram validates method-specific parameters. An error stops the remaining calls. Earlier calls may already have taken effect.

Use the [direct Bot API and file helpers](docs/portable.md) to consume an API result, transfer bytes or send an upload. Direct calls take effect during the handler. Return only actions that still need delivery. See also [SQLite and HTTP](docs/sdk.md) and the [Go SDK](examples/go/sdk/README.md).

## Testing

[Run the local tests and preview an update](docs/testing.md), then [test the bundled commands on Telegram](docs/testing.md#cloud-checks-for-the-examples). The standard cloud check runs all 24 cases per language in **one** Telegram `run` request. The combined check also compares the two action lists for every input. See [measurements](docs/testing.md#measurements) for execution time and memory.

## Deploying changes

Run `npx tgcloud` inside the matching output directory. Keep separate directories for test and production so each has its own login and snapshot. The following commands assume you chose the PHP example.

```sh
(cd dist/php && npx tgcloud status)
(cd dist/php && npx tgcloud diff)
(cd dist/php && npx tgcloud run handlers/message '{ chat: { id: 1 } }' --ctx '{ update: { update_id: 42 } }')
```

The sample ignores this textless message. **A cloud run uses the real bot and SDK.** A handler can send messages, update data or call another service during a run, even before publication. For a real chat test, use an ID the test bot can message. [Telegram CLI run](https://core.telegram.org/bots/serverless#run)

| Command inside the output directory | When to use it |
| --- | --- |
| `npx tgcloud fetch` | Refresh the local snapshot after another deployment. Review `status` and `diff` again. |
| `npx tgcloud pull` | Bring remote modules into the working directory. Save your work first. |
| `npx tgcloud push` | Publish the full module set, including removals. Review the diff first. |
| `npx tgcloud push tgcloud/handlers/message.js tgcloud/lib/tgcloud-bindings/` | Publish just the named handler and libraries while preserving other remote modules. Include any changed dependencies and additional handlers. |
| `npx tgcloud webhook` | Inspect the delivery URL, update types, pending count and recent errors. |
| `npx tgcloud webhook sync` | Point delivery at Serverless and refresh the subscribed types from the deployed handlers. |

The CLI checks the cloud revision when you push. On a conflict, fetch and reconcile the changes before retrying. A targeted push keeps remote-only handlers, so use a reviewed full push when you intend to retire one. The `webhook sync --drop-pending` option discards queued updates. [Telegram CLI reference](https://core.telegram.org/bots/serverless#command-line-interface)

### Credentials and CI

`npx tgcloud login` saves the CLI token in the selected project's `.tgcloud/credentials` with owner-only access. Keep the entire `.tgcloud/` directory private. For CI, inject `TGCLOUD_TOKEN` from the CI secret store into the relevant job. The environment variable takes priority over a local login. Set it only for the intended bot and check the linked app before publishing. [CLI authentication](https://core.telegram.org/bots/serverless#authentication)

For a temporary login in Bash or Zsh, this subshell keeps the token out of shell history and removes the variable on exit.

```sh
(
  cd dist/php || exit 1
  printf 'CLI token: '
  read -r -s TGCLOUD_TOKEN
  printf '\n'
  export TGCLOUD_TOKEN
  npx tgcloud status
)
```

## Compatibility and troubleshooting

The Go build pins Go **1.21.13** and [GopherJS **1.21.0**](https://github.com/gopherjs/gopherjs/releases/tag/v1.21.0). The PHP build bundles [PHP 7.4.33 converted to JavaScript with wasm2js](docs/php-project.md#php-engine). Exact dependencies, including `@tgcloud/cli` **0.3.0**, are in [package.json](package.json) and [package-lock.json](package-lock.json). For changes to the PHP converter or loader, follow the [engine build instructions](vendor/php-wasm/README.md#regeneration). Changes to PHP sources and bundled SDK helpers only require a bot build.

| Symptom | What to check |
| --- | --- |
| Missing or rejected credentials | Check the project directory, the Serverless CLI token and the value source of `TGCLOUD_TOKEN`. Log in again after rotating a token. |
| No modules or `Module not found` | Rebuild and run the CLI from the output folder that contains both `.tgcloud/` and `tgcloud/`. |
| `Refusing to overwrite existing module` | Move hand-written changes into a source file or choose a fresh output folder. |
| GopherJS fails to build | Check toolchain downloads, Go 1.21 compatibility and macOS linker tools. Isolate dependencies on operating-system services. |
| `Go timers are unavailable on Telegram Serverless` | Remove nonzero delays such as `time.Sleep` and move scheduled work outside the update handler. [Go compatibility](examples/go/README.md#go-runtime) |
| PHP passes locally but fails in V8 | Check the [PHP compatibility notes](examples/php/README.md). Test the compiled module with the failing input. |
| `Invalid Bot API action` | Return a list of objects with a string `method` and an object `params`. In Go, an empty result must serialize as `[]`. |
| `chat not found` or expired callback | Start a conversation with the correct test bot and use a fresh button. Synthetic IDs are for action previews. |
| Missing or stale replies | Check the target app, rebuild, review the deployed revision and inspect `webhook`. Check the expected update type and the bot's permissions in the chat. |
| `no such table: binding_notes` | [Create the notes table](docs/sdk.md#persistent-notes) in the project used for the check. |

## License

The project is licensed under the [MIT License](LICENSE). Third-party components retain their own licenses. See [vendor/php-wasm](vendor/php-wasm/) for the licenses of the bundled PHP engine and its dependencies.
