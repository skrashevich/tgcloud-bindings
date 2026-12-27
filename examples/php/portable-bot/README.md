# Portable PHP files, HTTP, and Bot API calls

This example combines an included PHP helper, an embedded text asset, a
per-invocation file, a direct Bot API call, and a cURL request. Send `/probe`
to obtain a `sendMessage` action containing
`hello! · @<bot.username> · HTTP 200`. The `/probe` guard validates [Telegram IDs](../../../docs/php-project.md#php-engine)
as signed 64-bit PHP integers within Telegram's range.

[bot.php](bot.php) reads `/assets/greeting.txt`, writes its trimmed content to
`/tmp/probe.txt`, appends `!`, reads it back, calls `getMe`, then delegates the HTTP
check to [helpers.php](helpers.php). The helper performs a cURL GET and checks
both its status and the documentation's text. The example returns the reply as
an action for the common dispatcher.

The `/copy` **caption** on a private document of 1–131,072 bytes triggers
`sdk_download`. The handler writes the data to `/tmp/copy.bin` and queues
`sendDocument` using `sdk_input_file_path`. Try both operations with the
[offline fixtures](../../../docs/portable.md#try-both-handlers-offline).

From the repository root in Bash or Zsh, build the project with its declared
asset and update type.

```sh
node bin/tgcloud-bindings.mjs build php examples/php/portable-bot dist/portable-php message
```

The source [tgcloud.json](tgcloud.json) embeds `assets/greeting.txt`. Static
includes and Composer-style application layout are covered by the
[PHP project guide](../../../docs/php-project.md). See [offline preview](../../../docs/portable.md#try-both-handlers-offline)
and [cloud checks](../../../docs/portable.md#verify-on-telegram).

## Direct Bot API calls

`sdk_api($method, $params = [])` awaits the Bot API and returns its unwrapped
result. This makes later PHP logic depend on the actual result of an earlier
call. Bot authentication belongs to the selected Telegram Serverless project.

```php
$me = sdk_api('getMe');
$message = sdk_api('sendMessage', [
    'chat_id' => $chatId,
    'text' => 'Hello from @' . $me['username'],
]);
$id = $message['message_id'];
```

A failed Bot API call throws `TelegramBotApiException`, derived from `Exception`.
It exposes `getCode()`, `method`, `description`, and `parameters`.

```php
try {
    sdk_api('sendMessage', ['chat_id' => $chatId, 'text' => 'Hello']);
} catch (TelegramBotApiException $error) {
    $retryAfter = $error->parameters['retry_after'] ?? null;
    // Record a retry decision in persistent state when needed.
}
```

Database functions and `sdk_fetch()` use the
[PHP SDK interface](../README.md#call-the-database-and-http-from-php). Generic
host/network failures throw `Exception`.

## Upload and download bytes

Use `sdk_input_file($name, $data, $type)` for a PHP string containing file data, or
`sdk_input_file_path($path, $name, $type)` for a virtual file. Both produce
file markers that the JavaScript bridge converts into Telegram `InputFile`
objects. The default MIME type is `application/octet-stream`. The path helper
defaults to the basename. For a PHP `/tmp` file, it copies the contents to
the SDK at the time you create the marker. Finish writing the file first.

```php
$data = sdk_download($fileId);
file_put_contents('/tmp/download.bin', $data);
sdk_api('sendDocument', [
    'chat_id' => $chatId,
    'document' => sdk_input_file_path('/tmp/download.bin', 'download.bin'),
]);
```

`sdk_download($fileId)` returns the downloaded bytes as a PHP string. Nested
`CURLFile` and `CURLStringFile` values are also accepted by `sdk_api()` and
`sdk_fetch()` form bodies. The bridge preserves NUL bytes and malformed UTF-8
bytes at file, download, upload, and base64 boundaries.

## Files and stream contexts

| Path | Lifetime and permissions |
| --- | --- |
| `/assets/...` | Read-only files embedded by the project's `assets` list |
| `/tmp/...` or a relative data path | Writable for the current invocation |
| `/kv/...` | Persistent Telegram storage, with whole-file reads/writes/removal |
| `/app/...` | Bundled PHP source paths, usable for source existence checks and includes |

Use direct calls to `file_get_contents`, `file_put_contents`, `file_exists`,
`is_file`, `is_dir`, `filesize`, `realpath`, `unlink` and `scandir`. The builder
routes these calls for `/assets` and `/kv` through the SDK. Dynamic calls and
`fopen` bypass this routing. KV supports whole values, with no append or
directory listing. The PHP working directory is `/tmp`. Use `mkdir` before
writing to a subdirectory. Native PHP streams and `FILE_APPEND` work there.

```php
file_put_contents('/tmp/message.txt', 'hello');
file_put_contents('/tmp/message.txt', '!', FILE_APPEND);
$text = file_get_contents('/tmp/message.txt');
$size = filesize('/tmp/message.txt');
unlink('/tmp/message.txt');
```

For HTTP streams, `file_get_contents()` supports HTTP/HTTPS URLs and
`stream_context_create()`, `stream_context_get_options()`,
`stream_context_set_option()`, and `stream_context_set_default()`.
The HTTP context accepts `method`, `header`, `content`, `ignore_errors`, `timeout` in seconds, `user_agent`, `max_redirects` up to 1 and `follow_location`. `$http_response_header` is set in the calling PHP scope.
Read the Telegram Update with
`json_decode(file_get_contents('php://input'), true)`.

```php
$context = stream_context_create(['http' => [
    'method' => 'POST',
    'header' => "Content-Type: application/json\r\nX-Client: my-bot",
    'content' => '{"enabled":true}',
    'ignore_errors' => true,
]]);
$body = file_get_contents('https://api.example.com/settings', false, $context);
```

Check the return value for `false` on read failure. `ignore_errors` allows reading an HTTP error body.
Unsupported options raise a clear exception. Use direct `file_get_contents` for HTTP and `php://input`.

## cURL options

Supported functions are `curl_init`, `curl_setopt`, `curl_setopt_array`,
`curl_exec`, `curl_getinfo`, `curl_errno`, `curl_error`, `curl_reset`,
`curl_close`, and `curl_file_create`. `CURLFile` and `CURLStringFile` are provided
when ext-curl is absent from the compiled runtime.

| Options | Behavior |
| --- | --- |
| `CURLOPT_URL`, `CURLOPT_CUSTOMREQUEST`, `CURLOPT_POST`, `CURLOPT_NOBODY` | Select the URL and method |
| `CURLOPT_RETURNTRANSFER` | Return a body string instead of writing it to PHP stdout |
| `CURLOPT_POSTFIELDS` | Send a string body or a multipart array, including file objects |
| `CURLOPT_HTTPHEADER`, `CURLOPT_USERAGENT` | Supply request headers |
| `CURLOPT_HEADER` | Include normalized response header lines before the body |
| `CURLOPT_FAILONERROR` | Return false with errno 22 for HTTP errors |
| `CURLOPT_TIMEOUT`, `CURLOPT_TIMEOUT_MS` | Set a total response deadline in seconds or milliseconds |
| `CURLOPT_FOLLOWLOCATION` | Follow redirects when enabled, with manual redirects by default |

`curl_getinfo()` reports URL, HTTP status, content type, normalized header size,
and downloaded byte count. The individual `CURLINFO_HTTP_CODE`,
`CURLINFO_RESPONSE_CODE`, `CURLINFO_EFFECTIVE_URL`, `CURLINFO_CONTENT_TYPE`, and
`CURLINFO_HEADER_SIZE` selectors are available. Repeated response headers,
including `Set-Cookie`, remain separate in the normalized header block.

```php
$handle = curl_init('https://api.example.com/upload');
curl_setopt_array($handle, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POSTFIELDS => [
        'caption' => 'A binary attachment',
        'file' => new CURLFile('/tmp/download.bin', 'application/octet-stream', 'data.bin'),
    ],
]);
$body = curl_exec($handle);
if ($body === false) {
    throw new Exception(curl_error($handle));
}
$status = curl_getinfo($handle, CURLINFO_HTTP_CODE);
curl_close($handle);
```

With no abort signal available, the host checks the deadline after buffering
the response. It returns cURL error 28 for a late response. It cannot stop the
underlying request early. Separate connection timeouts, custom redirect counts,
disabling TLS verification, multi handles and callbacks are unavailable.

Zend strings preserve binary bytes. Use `strlen()` for byte lengths and
`mb_strlen()` for Unicode character counts. The SDK bridge transfers binary
bodies and files as base64.

## Verification

Run from the repository root in Bash or Zsh.

```sh
node --experimental-vm-modules --test examples/php/host-test.mjs
node --experimental-vm-modules --test examples/php/sdk-test.mjs examples/php/sqlite-test.mjs
```

The host tests run the compiled code in restricted V8 without Node/browser
runtime APIs, timers, TextEncoder, WebAssembly, or dynamic code generation.
They cover file and upload byte round-trips, structured Bot API failures,
HTTP status and repeated headers, multipart file markers, stream contexts,
and the full `/probe` fixture. A shared cURL/stream program is also compared
with native PHP against a local HTTP server. Tests use fake Bot API calls and
return actions for inspection.
