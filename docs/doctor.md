# Check a bot project

Run `doctor` against a **source directory**. It reads project configuration and parses the selected code locally. It does not run the target application, install its dependencies, contact Telegram, apply schema changes or write into the source directory.

## Run the CLI

From the root of this checkout, install [the build tools](../README.md#quick-start). Use the local CLI or the npm script.

```sh
npm ci
node bin/tgcloud-bindings.mjs doctor examples/php/portable-bot
node bin/tgcloud-bindings.mjs doctor examples/go/testdata/portable-bot --strict
npm run doctor -- examples/go
```

For your own bot, point at the folder with `go.mod` or the PHP entry. A PHP project with an entry other than `bot.php` needs [`php.entry` in tgcloud.json](php-project.md#configure-the-entry-and-overrides). In a mixed source directory, specify `--lang php` or `--lang go`. The default directory is the current one. Use a separate output file outside your bot for a machine-readable report.

```sh
node bin/tgcloud-bindings.mjs doctor examples/php/portable-bot --lang php --json > compatibility.json
```

`--json` writes one object to stdout. With npm scripts use `npm run --silent doctor -- examples/php/portable-bot --json` so npm does not add a banner. Example output for the portable PHP example follows.

```json
{
  "language": "php",
  "entry": "bot.php",
  "handler": null,
  "files": ["bot.php", "helpers.php"],
  "features": ["api", "files", "http"],
  "assets": 1,
  "diagnostics": [],
  "errors": 0,
  "warnings": 0
}
```

Each diagnostic has a severity, code, source path, first line, list of related lines and suggested action. Repeated findings in one file share a row. Counts refer to rows. Treat reports as development artifacts. Paths, names and parser messages can expose details of the application.

| Exit status | Meaning |
| --- | --- |
| `0` | No errors. Warnings are allowed by default. |
| `1` | Errors found, or any warnings with `--strict`. The report is still available. |
| `2` | Invalid arguments, ambiguous source directory, unreadable configuration or a tool failure. Check stderr. |

## Decide what to fix first

| Finding | Action |
| --- | --- |
| `PHP_INCLUDE_MISSING` or `PHP_INCLUDE_DYNAMIC` | Supply a local file, add an [override](php-project.md#configure-the-entry-and-overrides), or make the include path static. |
| `PHP_PARSE_ERROR`, `PHP_SYNTAX` | Start at the first reported line. Rewrite unsupported syntax and rerun to expose later errors. |
| `PHP_ID_CONVERSION` | Check casts, `intval` and `is_int` on ID fields. Signed integers are exact. Validate decimal strings, especially when parsing user input. |
| `PHP_HANDLER` | Choose between processing the update in the entry file and calling [a named function](php-project.md#call-a-named-update-handler). Ensure exactly one processes the update. |
| `GO_VERSION`, `GO_NATIVE`, `GO_MAIN`, `GO_ENTRYPOINT` | Check Go 1.21 dependencies, isolate OS-specific packages, and adapt [the GopherJS entry](../examples/go/main_gopherjs.go). |
| `GO_SQLITE_DRIVER`, `SQL_TRANSACTION`, `SQL_PRAGMA`, `SQL_SCHEMA` | Review the [SQLite driver and SQL constraints](sdk.md) and [declare the tables](sdk.md#persistent-notes). |
| `GO_HTTP`, `PHP_CURL_OPTION`, `PHP_CURL_TIMEOUT`, `PHP_CURL_TLS` | [Connect an HTTP client](portable.md#http-clients) and review unsupported options. Keep TLS verification enabled. |
| `API_RESULT`, `GO_FILE`, `PHP_FILE` | Use [direct Bot API calls](portable.md#get-the-result-of-a-send) or [mount virtual files](portable.md#mount-files). |
| `PHP_FUNCTION`, `PHP_EXTENSION`, `PHP_PROCESS` | Check whether the actual path needs that function or extension. Supply a compatible implementation, replace the integration or isolate the native dependency. |
| `LONG_RUNNING`, `PHP_TIMER`, `GO_TIMER`, `BACKGROUND_SCRIPT` | Return after one update. Use [tasks and schedules](cloud.md#scheduling) for delayed work. |

## How much does the report cover?

Go analysis uses the installed local Go toolchain to run the project's own standard-library parser. It walks the root entry and imported packages within the same module, applies GopherJS build constraints, and skips tests. It does not resolve every external dependency, type-check or prove the selected HTTP transport is used.

PHP analysis follows the [same project graph](php-project.md) as the builder, checks syntax with the embedded PHP 7.4 parser and checks named functions against Zend’s internal function list and bundled declarations. It also checks common root-level background scripts separately. Dynamic calls, namespace resolution, conditional declarations and runtime-generated SQL can escape static checks. Root-level SQL files are scanned for schema indicators. SQL findings do not execute queries or modify the schema.

Treat a clean report as a reason to proceed to a build. A flagged branch may be unreachable in your deployment. Inspect the indicated source, test your actual handlers and use a separate bot for a live check.
