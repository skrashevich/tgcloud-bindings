# Bot API, HTTP and files in Go and PHP

Both languages use the same Telegram SDK instance for an update. The compiled project supplies the JavaScript bridge and authenticates Bot API calls as the selected bot. Keep credentials out of source, assets, test fixtures and logs.

## Try both handlers offline

From the repository root, install the [build tools](../README.md#quick-start). The examples are [Go](../examples/go/testdata/portable-bot/bot.go) and [PHP](../examples/php/portable-bot/bot.php). Both builds include a greeting from disk, with the same asset path in the handler.

```sh
npm ci
npm run build:portable
for lang in go php; do
  node bin/tgcloud-bindings.mjs preview "dist/portable-$lang" --mock test/fixtures/portable.json '/probe'
  node bin/tgcloud-bindings.mjs preview "dist/portable-$lang" --mock test/fixtures/portable.json < test/fixtures/document.json
done
```

- `/probe` reads an asset, writes and appends text, checks a binary file, calls `getMe` and fetches the Telegram Serverless documentation. The offline fixture produces `hello! · @fixture_bot · HTTP 200` in a queued `sendMessage`.
- `/copy` is a **document caption**. A private message containing a document with a declared size of 1–131,072 bytes triggers a download and a queued `sendDocument`. Other inputs are ignored. This example limit keeps the demonstration small. The output file has a fixed name, `copy.bin`. The Go example supplies bytes and PHP supplies a virtual path. Preview validates both uploads and prints the original descriptors. A live handler sends the file back to that chat.

`preview` accepts text, a Telegram Update or the [input envelope](../README.md#update-and-action-format). The [fixture](../test/fixtures/portable.json) maps Bot API method names to **unwrapped** results, `METHOD URL` to HTTP responses, and Telegram file IDs to padded base64 bytes. HTTP entries accept `status`, `statusText`, `url`, `headers` and either `body` or `bodyBase64`. Multiple calls to a method get the same fixture regardless of parameters. Missing fixtures fail locally. The preview makes no network requests through the SDK and never dispatches actions. Use it only with trusted builds.

Combine `--mock file.json` with [`--sqlite test.sqlite`](sdk.md#test-sqlite-locally) on Node.js 24+. Each preview command starts with empty temporary storage and an in-memory KV map. A SQLite test file survives separate preview commands.

## SDK operations

| Need | Go | PHP |
| --- | --- | --- |
| Current bot | `client.API.GetMe()` | `sdk_api('getMe')` |
| Any Bot API method | `client.API.Call(method, params, &result)` | `sdk_api($method, $params)` |
| Download a Telegram file | `client.Download(fileID)` | `sdk_download($fileId)` |
| New upload from memory | `sdk.FileBytes(name, data, mime)` | `sdk_input_file($name, $data, $type)` |
| New upload from a virtual file | `sdk.FilePath(name, path, mime)` | `sdk_input_file_path($path, $name, $type)` |
| HTTP clients | [`http.Client` transport](../examples/go/sdk/httptransport/README.md) | [cURL and HTTP streams](../examples/php/portable-bot/README.md#curl-options) |
| Direct HTTP | `client.Fetch(url, options)` | `sdk_fetch($url, $options)` |
| Read and write files | `client.FS.ReadFile`, `WriteFile`, `AppendFile` | `file_get_contents`, `file_put_contents`, `FILE_APPEND` |
| Inspect and delete | `client.FS.Stat`, `ReadDir`, `Remove` | `file_exists`, `is_file`, `is_dir`, `filesize`, `scandir`, `unlink` |
| SQLite | [`database/sql` driver](sdk.md#go-sqlite-driver) | [PDO and SQLite3](sdk.md#php-pdo-and-sqlite3) |

## Get the result of a send

Return the usual action list when no code depends on the result. For a send followed by an edit, make the first call directly. The examples below **send a real message** when run on Telegram. Call them only after checking the sender and destination. Save the returned message ID or pass it to the edit.

```go
func sendStatus(client *sdk.Client, chatID int64) (int64, error) {
    var sent struct {
        MessageID int64 `json:"message_id"`
    }
    err := client.API.Call("sendMessage", map[string]any{
        "chat_id": chatID, "text": "Working…",
    }, &sent)
    return sent.MessageID, err
}
```

```php
function sendStatus($chatId)
{
    $sent = sdk_api('sendMessage', ['chat_id' => $chatId, 'text' => 'Working…']);
    return $sent['message_id'];
}
```

The SDK returns the unwrapped Bot API result. A Go destination of `nil` discards the result. Use `errors.As` with `*sdk.BotAPIError` or catch `TelegramBotApiException` in PHP to inspect the method, code, description and parameters such as `retry_after`.

A direct call takes effect immediately. Return only **remaining** actions. To finish after a direct send, return an empty list. Later failures cannot undo earlier calls. Track processed update IDs before retrying workflows with side effects.

## HTTP clients

In Go, create the HTTP client once per invocation. Pass it to libraries that
accept a client or transport. Use `Get`, `Post` or `Do` on that client.

```go
httpClient := &http.Client{Transport: httptransport.New(client)}
resp, err := httpClient.Get("https://core.telegram.org/bots/serverless")
if err != nil {
    return err
}
defer resp.Body.Close()
```

In PHP, the compiled runtime registers a [subset of cURL and stream options](../examples/php/portable-bot/README.md).

```php
$ch = curl_init('https://core.telegram.org/bots/serverless');
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
$body = curl_exec($ch);
if ($body === false) {
    throw new Exception(curl_error($ch));
}
$status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);
```

Both adapters buffer requests and responses. Check HTTP status separately from transport errors. Go's `http.Client` handles redirects and optional cookie jars. PHP supports `CURLOPT_FOLLOWLOCATION`. Use `Form` in Go or `form` in PHP for direct multipart [HTTP requests](sdk.md#outbound-http). Values may contain upload descriptors or arrays of repeated fields. Allow the SDK to construct the multipart boundary. Use `BodyBytes` or `bodyBase64` for a raw binary request. Request the response type `base64` and use Go's `Bytes()` or PHP's `base64_decode`.

PHP accepts HTTP stream `timeout` in seconds and cURL total deadlines. The host uses `AbortSignal.timeout` where available and rejects late responses after buffering. Telegram can still finish the underlying request. See [HTTP stream and cURL options](../examples/php/portable-bot/README.md#curl-options).

Native sockets, custom TLS behavior, streaming and separate connection timeouts are outside this adapter. Avoid nonzero Go client timeouts and delayed retry loops. Unsupported PHP options can raise an exception before the request. A single HTTP request does not grant access to a local filesystem or an internal service. Keep URLs fixed or allowlisted.

## Mount files

Place `tgcloud.json` next to `go.mod` or in the PHP source root. Both builders accept the same asset and update lists. Explicit update types on the build command override the manifest. The [PHP project guide](php-project.md) describes the optional `php` section.

```json
{
  "updates": ["message", "callback_query"],
  "assets": ["assets/greeting.txt", "templates"]
}
```

| Path | Lifetime | Operations |
| --- | --- | --- |
| `/assets/greeting.txt` and `/assets/templates/...` | Bundled with a build | Read, stat, list |
| `/tmp/...` | One handler invocation | Read, stat, list, write, append, delete |
| `/kv/...` | Shared between Telegram invocations for the bot | Read, stat, replace and delete by key |

- The build embeds only selected regular files, recursively for directories. Each file may contain up to 750 KiB. Keep secrets and private data outside selected directories. Hidden files are skipped during directory traversal. The builder rejects absolute asset paths, symlinks and parent traversal.
- Use absolute virtual paths in application code. Go uses implicit directories. PHP starts in an in-memory `/tmp` and supports native streams there. Create subdirectories with `mkdir` before writing. The PHP builder routes direct calls to `file_get_contents`, `file_put_contents`, `file_exists`, `is_file`, `is_dir`, `filesize`, `realpath`, `unlink` and `scandir` for `/assets` and `/kv` through the SDK. Dynamic calls and `fopen` bypass that routing. Use direct `file_get_contents` for `php://input` and HTTP URLs.
- Go also exposes `client.FS` through `io/fs`. Pass it to libraries accepting `fs.FS` or call `client.FS.ReadFile` directly. PHP source includes and data files are separate. Declare a data asset even when the original file sits next to a PHP script.
- A persistent path such as `/kv/chat/42/settings` is one [Telegram KV](https://core.telegram.org/bots/serverless#cache-and-key-value-storage) key prefixed by `tgcloud:fs:`. Use up to 115 ASCII letters, digits, dots, slashes, hyphens and underscores after `/kv/`. The adapter stores base64 as a JSON string, which allows up to 49,149 raw bytes. There is no listing, locking or append for KV. Include a trusted tenant or chat ID in each key. Use SQLite for searchable records and atomic SQL updates.

## Send or receive files

Keep a reusable Telegram `file_id` when the content is unchanged. To transform the bytes, download the file and pass a descriptor in the normal Bot API parameters. The bridge also resolves descriptors nested in media arrays. Keep queued uploads available until the dispatcher resolves them. For PHP `/tmp` files, call `sdk_input_file_path` after the final write so the SDK receives the complete contents. Use the SDK helpers for queued actions. PHP direct calls also normalize `CURLFile` and `CURLStringFile`. See [Telegram file handling](https://core.telegram.org/bots/serverless#files).

```go
data, err := client.Download(fileID)
if err != nil {
    return err
}
if err := client.FS.WriteFile("/tmp/report.bin", data); err != nil {
    return err
}
return client.API.Call("sendDocument", map[string]any{
    "chat_id": chatID,
    "document": sdk.FilePath("report.bin", "/tmp/report.bin", "application/octet-stream"),
}, nil)
```

```php
$data = sdk_download($fileId);
if (file_put_contents('/tmp/report.bin', $data) === false) {
    throw new Exception('Write failed');
}
sdk_api('sendDocument', [
    'chat_id' => $chatId,
    'document' => sdk_input_file_path('/tmp/report.bin', 'report.bin'),
]);
return [];
```

Use a size limit before download. Bytes are buffered and base64 adds overhead. In PHP, use `filesize` and the binary helpers for byte counts. PHP strings use byte offsets. Use `mb_substr` for Unicode text.

## Verify on Telegram

Use a [logged-in test project](../README.md#3-connect-the-test-bot). This command rebuilds the bundled examples and uses the selected project's login. The default login directory is `dist/demo`.

```sh
npm run check:portable -- dist/demo
```

The [check](../scripts/check-portable.mjs) runs temporary endpoints. It checks both languages against real `getMe`, public HTTP and a small file from the public `GreatMinds` sticker set. A synthetic document update triggers `/copy`. The test compares all downloaded bytes and constructs Telegram `InputFile` objects. It also checks a rejected `getChat` call and creates, reads and removes a unique temporary KV key across calls. It does not send the queued messages or publish code. See `dist/portable-check.json` for the results and the published revisions before and after. Delivery to a chat needs a separate test on a bot you choose to deploy.
