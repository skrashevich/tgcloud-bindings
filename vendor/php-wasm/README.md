# PHP engine for Telegram Serverless

`engine.json.gz` is the generated JavaScript distribution used by
[the PHP builder](../../scripts/php-engine.mjs). It contains ES modules
and a separate runtime entry for prepared images. Normal PHP builds
use this local file and need neither a PHP installation nor Binaryen.
Node.js unpacks the archive locally for analysis and builds.

## Regeneration

Activate Emscripten SDK 3.1.64 and install curl, tar, patch, make, pkg-config
and the [test prerequisites](../../docs/testing.md#local-tests). Run `npm ci`,
`npm run php:engine`, `npm test` and `npm run test:php-sqlite` from the repository root.
The [rebuild script](../../scripts/wasm2js/rebuild.mjs) verifies pinned hashes
before extraction. Allow several GiB for build files and compiler memory.

* [PHP 7.4.33](https://museum.php.net/php7/php-7.4.33.tar.xz) builds with
  64-bit Zend integers and wasm32 pointers. The [build](../../scripts/wasm2js/compile.sh)
  sets the same integer width for timelib and filter. Zend allocates aligned
  chunks with `posix_memalign` in Emscripten.
* [Binaryen 134.0.0](../../scripts/wasm2js/binaryen.json) runs
  `wasm2js --emscripten -Oz`. The converter uses the project's esbuild and
  Acorn versions from package-lock.json.

[convert.mjs](../../scripts/wasm2js/convert.mjs) splits the code and data
into modules below 1 MiB. A shared table holds the functions. Each direct and
indirect call uses the current instance as its receiver. The converter walks
the call graph backwards from indirect calls and suspendable imports to
select functions that need generator frames. Other functions run synchronously.

[The builder](../../scripts/php-engine.mjs) runs only the bundled SDK helpers
in an isolated VM with a fixed build clock. The converter captures the
linear heap between calls to `tg_eval` after the helper script returns and before
shutdown. The builder omits the largest zero-filled span and compresses the
rest with raw DEFLATE. The first request in each loaded module inflates this image
with fflate. Subsequent requests reuse the decompressed image.
Each invocation gets its own Emscripten state, heap and filesystem.
The loader starts with 12 MiB of linear memory and grows it up to 32 MiB.
A host without resizable ArrayBuffers uses a fixed 32 MiB allocation.
Cleanup clears the heap and returns at most one spare buffer per module.
Concurrent calls never share a live heap. See [memory measurements](../../docs/testing.md#measurements).
The application entry runs with the live request and retains its shutdown
and exception handling. The full initialization path remains available to
the local syntax analyzer.

The [embed entry](../../scripts/wasm2js/embed.c) exposes initialization,
evaluation and heap size. The converter reads the Emscripten import map and
the Binaryen function table. Regenerate the archive when changing the C code,
compiler options, converter, loader, `parseWire`, Binaryen or fflate.
After regeneration, rebuild each bot that uses PHP. Changes to the
[SDK helpers](../../scripts/php-helpers.mjs) only need a normal bot rebuild.

[loader.js](../../scripts/wasm2js/loader.js) starts one PHP request.
The [SDK bridge](../../runtime/php/sdk.php) writes the arguments to MEMFS,
then calls `getenv('TGCLOUD_RPC')` to suspend. The loader awaits one SDK
operation, writes its result and resumes the suspended frame. Neither module
evaluation nor calling an SDK function requires dynamic JavaScript compilation
or native WebAssembly on Telegram.

The target version, integer width, libraries and limitations are described
in the [PHP project guide](../../docs/php-project.md#php-engine).

## Acknowledgments

This product includes PHP software, freely available from <http://www.php.net/software/>.
This product includes the Zend Engine, freely available at http://www.zend.com
The Zend Engine is freely available at http://www.zend.com

See the license files in this directory for PHP, Zend, Emscripten, timelib, PCRE, libmbfl and fflate.
