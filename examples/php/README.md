# PHP bot example

The builder packages `bot.php` with [PHP 7.4 via wasm2js](../../docs/php-project.md#php-engine),
and the Telegram handler passes each update to it. Your PHP returns descriptions
of Bot API calls. The JavaScript adapter executes them through `sdk.api`.
During execution, PHP can also await database and HTTP results through the
`sdk_db_*` and `sdk_fetch()` functions described below.
The [portable PHP example](portable-bot/README.md) adds direct Bot API calls,
cURL/HTTP streams, uploads, downloads, assets, and writable virtual files.

Run every shell block below from this repository's root in Bash or Zsh. You need
Node.js 18+ and npm to build, plus a 64-bit PHP CLI with `pdo_sqlite`, `sqlite3` and `curl` for all native tests. The
[root README](../../README.md) covers installation and the complete workflow.

## Explore the sample

[bot.php](bot.php) contains the bot logic. [test.php](test.php) runs native PHP
fixtures against the same `handle()` function used by the generated module.

| Command or update | Behavior |
| --- | --- |
| `/start`, `/help` | Show help and buttons for help, ID, and dice |
| `/echo Hello` | Reply with `Hello` |
| `/echo` | Explain the required argument |
| `/sum 10 -3 2` | Reply with the sum, 9 |
| `/id` | Show the chat ID and the sending user's ID |
| `/dice` | Ask Telegram to roll an animated die |
| `/db hello` | Execute a bound SQLite query and reply with `SQLite · 5 · hello` |
| `/sql hello` | Execute the same kind of query using a PDO connection and prepared statement |
| `/http` | Fetch the Telegram Serverless documentation and show its HTTP status |
| `/note text`, `/note` | Save or read a persistent private-chat note after the optional table setup |
| Plain text | Echo the text exactly |
| Unknown command | Suggest opening `/help` |
| Unknown button | Acknowledge the callback with a help hint |
| Photo or another message without text | Return an empty action list |

Help and utility replies use Russian. Database and HTTP examples use English. `/echo` preserves Unicode, newlines,
and trailing spaces after removing leading delimiter whitespace. `/sum` accepts
2–20 signed decimal integers, each from −1,000,000,000 to 1,000,000,000. Commands
are case-insensitive. A command addressed to another bot is ignored when the
adapter supplies `botUsername`.

```sh
npm ci
php -l examples/php/bot.php
php examples/php/test.php
node --experimental-vm-modules --test examples/php/sdk-test.mjs
node --experimental-vm-modules --test examples/php/sqlite-test.mjs
node --experimental-vm-modules --test examples/php/host-test.mjs
```

## Add a command

Implement `/price tea` in the sample, test the returned actions with native PHP
and run the same command with the embedded engine.

### 1. Create a project

Use a fresh directory. If `bots/my-php` already exists, choose another name
throughout this guide.

```sh
# From the repository root.
mkdir -p bots
test ! -e bots/my-php && test ! -L bots/my-php &&
  cp -R examples/php bots/my-php
```

### 2. Add the price branch

Open `bots/my-php/bot.php`. Inside `commandActions()`, insert the complete case
below immediately after `switch ($command) {` and before `case 'start':`.
The function `handle()` extracts the arguments, checks the chat, and
filters commands addressed to another bot.

```php
        case 'price':
            $product = strtolower(trim($arguments));
            $text = $product === 'tea'
                ? 'Tea costs 3 USD.'
                : 'Usage: /price tea';
            return [sendText($chatId, $text)];
```

`/price tea` returns one
`sendMessage` action with `Tea costs 3 USD.`. `/price` and `/price coffee` return
`Usage: /price tea`. Both `trim()` and `strtolower()` work in the bundled PHP
runtime.

### 3. Test the command with native PHP

The native fixture below loads the copied entry once, invokes `handle()` with
synthetic updates, and compares the returned actions. It exercises the actual
`/price` route and both fallback inputs. It needs no bot token or network access.

```sh
# From the repository root.
php -l bots/my-php/bot.php
php bots/my-php/test.php
php <<'PHP'
<?php
$tgcloudInput = ['type' => 'message', 'payload' => []];
require 'bots/my-php/bot.php';

$fixtures = [
    ['/price tea', 'Tea costs 3 USD.'],
    ['/price', 'Usage: /price tea'],
    ['/price coffee', 'Usage: /price tea'],
];
foreach ($fixtures as $fixture) {
    [$text, $reply] = $fixture;
    $actual = handle([
        'type' => 'message',
        'payload' => ['chat' => ['id' => 123456789], 'text' => $text],
        'botUsername' => 'my_php_bot',
    ]);
    $expected = [[
        'method' => 'sendMessage',
        'params' => ['chat_id' => 123456789, 'text' => $reply],
    ]];
    if ($actual !== $expected) {
        throw new RuntimeException('Price fixture failed for ' . $text);
    }
}
echo "3 price fixtures passed.\n";
PHP
```

### 4. Build and test the compiled handler

```sh
# From the repository root.
node bin/tgcloud-bindings.mjs build php bots/my-php dist/my-php message callback_query
node bin/tgcloud-bindings.mjs preview dist/my-php '/price tea'
```

Expect a `sendMessage` action for chat `42` with the text `Tea costs 3 USD.`.
Rebuild `dist/my-php` after editing the sources. See [preview inputs](../../docs/testing.md#preview-a-standalone-build)
and [test bot setup](../../README.md#3-connect-the-test-bot).

## Understand the update contract

The adapter defines `$tgcloudInput` before executing `bot.php`. This sample
returns `handle($tgcloudInput)` at the end of the file.

```json
{
  "type": "message",
  "payload": {
    "chat": { "id": 123456789 },
    "from": { "id": 123456789 },
    "text": "/price tea"
  },
  "update": {
    "update_id": 42,
    "message": {
      "chat": { "id": 123456789 },
      "from": { "id": 123456789 },
      "text": "/price tea"
    }
  },
  "botUsername": "my_php_bot"
}
```

`payload` is already unwrapped. For a message, use `$input['payload']['text']`
and `$input['payload']['chat']['id']`. For a callback query, `payload` contains
`id`, `data`, and `from`, with the chat under `payload.message.chat` when present.
The user who clicked the button is `payload.from`, while
`payload.message.from` may be the bot that sent the message.

`update` is the raw Telegram Update from `ctx.update` when available and may be
`null` during a synthetic invocation. `botUsername` is optional metadata for
filtering `/command@username`. The standard adapter resolves it when needed.

Return an array of `{ "method": "sendMessage", "params": { ... } }` actions,
or `[]` to ignore an update. The adapter validates the whole array, then calls
the Bot API in order and awaits each result. An SDK error aborts the remaining
actions. To use the result inside PHP, make a [direct SDK call](../../docs/portable.md#get-the-result-of-a-send)
with `sdk_api()` and omit that call from the returned action list.

For `help`, `id`, and `dice` callbacks, `handle()` returns `answerCallbackQuery`
first to dismiss the button spinner, followed by the selected command's action.
Inline callbacks can lack a chat, in which case acknowledgment completes the
invocation. To add your own button command, add its callback name to the allowed
names in `handle()` and route it in `commandActions()`.

## Call the database and HTTP from PHP

The prepared PHP image includes PDO and SQLite3 classes that route queries
to Telegram's database. The [SQLite example](sqlite-example/README.md)
writes with PDO and reads with SQLite3. The utility bot's `/sql` command
runs a bound SELECT without a table.

The following functions are available in every PHP invocation. They suspend PHP
while the host awaits the Telegram SDK, then resume the same execution with the
result. The functions return ordinary PHP scalars and associative/indexed arrays.

| Function | Result |
| --- | --- |
| `sdk_db_get($sql, $params = [])` | One associative row, or `null` when there is no row |
| `sdk_db_all($sql, $params = [])` | An indexed array of associative rows |
| `sdk_db_values($sql, $params = [])` | An indexed array of indexed rows |
| `sdk_db_run($sql, $params = [])` | The platform's statement result |
| `sdk_fetch($url, $options = [])` | An associative HTTP response described below |
| `sdk_api($method, $params = [])` | The unwrapped Bot API result, with structured `TelegramBotApiException` failures |
| `sdk_download($fileId)` | Downloaded file bytes as a PHP string |

Use named SQL parameters for user input. The `/db` route is a complete example.

```php
$row = sdk_db_get(
    'SELECT :phrase AS phrase, length(:phrase) AS letters',
    [':phrase' => $arguments]
);
$text = 'SQLite · ' . $row['letters'] . ' · ' . $row['phrase'];
return [sendText($chatId, $text)];
```

SQL runs against the bot's Telegram Serverless database. SQLite's `length()`
counts the characters in the bound text. `/db` uses a SELECT expression and
needs no table. For a persistent write/read example, set up the table described
under [Persistent notes](../../docs/sdk.md#persistent-notes), then send
`/note Remember tea` and `/note` in a private chat. The route performs one upsert
when text is supplied and then reads the note for that chat ID. Group and channel
updates receive `Use a private chat.` before any database access.

`sdk_fetch()` accepts the following options.

| Option | Meaning |
| --- | --- |
| `method` | HTTP method, defaulting to GET |
| `headers` | Associative array of request header names and values |
| `body` | String request body |
| `bodyBase64` | Base64-encoded binary request body |
| `json` | PHP value to encode as a JSON request body, used instead of `body` |
| `form` | Multipart values, including `CURLFile`, `CURLStringFile`, and SDK file markers |
| `responseType` | `text` by default, `json` for decoded JSON, or `base64` for binary data |
| `redirect` | `follow` or `manual` redirect behavior |

The response contains `status`, `ok`, `statusText`, `url`, `headers`,
`headerValues`, and `body`. `headerValues` preserves repeated response fields.
Its body is a string for text mode, a decoded PHP value for JSON mode, or a base64
string for binary mode. Supply only one request-body option.
This example posts JSON. Supply the URL of your price service.

```php
try {
    $response = sdk_fetch('https://api.example.com/prices', [
        'method' => 'POST',
        'headers' => ['X-Client' => 'my-php-bot'],
        'json' => ['product' => 'tea'],
        'responseType' => 'json',
    ]);
    if (!$response['ok']) {
        return [sendText($chatId, 'Price service returned HTTP ' . $response['status'])];
    }
    return [sendText($chatId, 'Price: ' . $response['body']['price'])];
} catch (Exception $error) {
    return [sendText($chatId, 'Service unavailable.')];
}
```

SDK and network failures throw a catchable PHP `Exception`. HTTP error statuses
produce normal responses with `ok` set to `false`, so check that field before
using the body. An uncaught exception rejects the invocation. The sample routes
convert service failures into `Service unavailable.`. See the
[SDK bridge reference](../../docs/sdk.md) for shared request and SQL behavior.

The registered functions are provided by the generated runtime. For native PHP
tests, [test.php](test.php) defines test-only replacements and checks the SQL,
bindings, route result, and private-chat restriction with deterministic fixtures.
[sdk-test.mjs](sdk-test.mjs) runs the bundled PHP engine in restricted V8, checks the database and HTTP
functions, rejects failed hosts, and interleaves two invocations to detect
cross-invocation state or repeated calls.

## PHP runtime

The builder prepares Zend and the SDK before packaging the application.
Each invocation runs the PHP entry with fresh globals and a private filesystem.
Use [SQLite](../../docs/sdk.md#persistent-notes) or [KV](../../docs/portable.md#mount-files)
for state shared across updates.

The target is **PHP 7.4.33** with signed 64-bit integers. Use `int` for Telegram IDs.
[Cloud integrations](../../docs/cloud.md) covers tasks, endpoints, secrets and API wrappers.
See [engine limits](../../docs/php-project.md#php-engine), [includes and Composer](../../docs/php-project.md#local-includes)
and [cURL options](portable-bot/README.md#curl-options).

Run `npm run doctor -- bots/my-php` to check the source tree. With a local
PHP CLI, `npm run php:coverage -- --missing` compares registered function
names. Use [compiled tests](../../docs/testing.md) to check behavior.
