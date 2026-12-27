# Tasks, Mini Apps and secrets

Build either complete reminder example from the repository root.

```sh
node bin/tgcloud-bindings.mjs build php examples/php/cloud dist/reminders-php
node bin/tgcloud-bindings.mjs build go examples/go/testdata/cloud dist/reminders-go
```

The [PHP example](../examples/php/cloud/bot.php) and [Go example](../examples/go/testdata/cloud/bot.go)
accept a verified Mini App request, enqueue a task and send the user a reminder one minute later.
The user must allow messages from the bot. Publishing these examples enables real sends.
Use [Telegram Serverless](https://core.telegram.org/bots/serverless) to deploy the
project and open the Mini App inside Telegram.

## Source configuration

```json
{
  "updates": [],
  "tasks": ["notify"],
  "endpoints": ["remind"],
  "static": "web"
}
```

`updates` may be empty when the project has tasks or endpoints. Include `message`
or `callback_query` to generate those handlers too. Names are flat ASCII identifiers.
The builder creates `tgcloud/tasks/notify.js` and `tgcloud/endpoints/remind.js`.
It copies the public front end, including `index.html`, to a content-addressed
directory under `miniapp/` and writes the serving path to `tgcloud.jsonc`.
Use a dedicated public directory with regular files up to 750 KiB each.
Keep credentials and server sources outside it. The builder preserves manually
managed modules and refuses conflicting project configurations.

## Calling an endpoint

```js
Telegram.WebApp.Serverless.call('remind', {}, (error, result) => {
  if (error) return showError(error.message)
  if (result.queued) showConfirmation()
})
```

The platform verifies Mini App init data. Authorize the requested action using
`context.initData.user.id`. Treat the caller's payload as untrusted. Return JSON
or a public error using `sdk_endpoint_error($message, $parameters)` in PHP or
`sdk.EndpointError(message, parameters)` in Go. The SDK delivers public error details to the client.

PHP loads the entry file and invokes the function named in the manifest with
`($input, $context)`. Use an entry that declares functions without running update
logic at top level. `php.handler` handles updates only. In Go, decode the input
as `sdk.Invocation` and branch on `Type` (`endpoint` or `task`) and `Name`.
`Payload`, `Context.InitData` and `Context.Task` are `json.RawMessage`.
Named handlers return JSON directly. Use direct Bot API calls for side effects.

## Scheduling

```php
sdk_task_enqueue('notify', ['user' => $userId], ['delay' => 60]);
```

```go
_, err := client.Enqueue("notify", map[string]any{"user": userID}, sdk.TaskOptions{Delay: 60})
```

Supply either `delay` in seconds or `at` as a Unix timestamp, up to 24 hours ahead.
Omit both for immediate processing. The task must be deployed. Delivery is at most once.
Enqueueing takes effect independently of subsequent errors. Task context includes
`task.name`, `task.enqueued_at` and `task.run_at`. Use small JSON objects and
keep secrets out of the queue.

For recurring work add a `schedules` object in the source `tgcloud.json`.
Declare the corresponding handler in `tasks`. For example, an hourly report uses
`"schedules": {"hourly": {"task": "report", "cron": "0 * * * *", "input": {}}}`.
Cron is five fields in UTC. The schedule map describes the full managed set.
An empty map clears schedules on push. Omitting the key leaves them unmanaged.

## Runtime secrets

Set a value from a protected input stream. Use a built project authenticated
with the Telegram CLI. The value stays out of command arguments, generated
modules and static files. One trailing newline is stripped.

```sh
node bin/tgcloud-bindings.mjs secret set dist/reminders-php GAME_KEY < /secure/game-key
node bin/tgcloud-bindings.mjs secret delete dist/reminders-php GAME_KEY
```

Each operation runs a temporary function under the linked bot. Read with
`sdk_secret('GAME_KEY')` or `client.Secret("GAME_KEY")`. Names use uppercase ASCII
letters, digits and underscores and start with a letter. Reads use consistent
bot-private KV under `tgcloud:secret:`, separate from the `/kv` filesystem.
Only run trusted bot code. All code with direct access to that bot's KV can
read these values. The adapter adds no independent encryption at rest.
Never return secrets to the Mini App or log them.

## PHP integrations

Set `"php": {"apiWrappers": true}` to use `apiRequest`, `apiRequestJSON` and
`apiRequestPOST`. This option replaces matching top-level global function
declarations in bundled PHP files. Each wrapper calls the SDK with the bot's
identity, accepts a method name and parameters, decodes structured JSON fields
such as `reply_markup` and returns the unwrapped result. Bot API errors return
`false`. Use `sdk_api` when you need `TelegramBotApiException` details.
File uploads accept `CURLFile` or `CURLStringFile`.

The PHP extension `filter` provides `filter_var`, including email, URL, IP,
boolean and integer validation. The OpenSSL compatibility functions cover
`openssl_cipher_iv_length`, `openssl_random_pseudo_bytes`, `openssl_encrypt` and
`openssl_decrypt` for AES-256-CBC. Use a 16-byte IV. Supported flags are
`OPENSSL_RAW_DATA` and `OPENSSL_ZERO_PADDING`. The host uses `@noble/ciphers`
and requires `crypto.getRandomValues` for secure random bytes. [CBC by itself does not authenticate data](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#cipher-modes). Use it for protocols requiring this format.
