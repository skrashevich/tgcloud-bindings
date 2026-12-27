#!/bin/sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
emcc -Oz -g2 -DZEND_ENABLE_ZVAL_LONG64=1 -I. -Imain -IZend -ITSRM -Iext -Iext/date/lib \
  "$here/embed.c" libs/libphp7.a --no-entry -sMODULARIZE -sEXPORT_NAME=PHP -sENVIRONMENT=web \
  -sIMPORTED_MEMORY -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=12582912 -sMAXIMUM_MEMORY=33554432 \
  -sSTACK_SIZE=2097152 -sWASM_ASYNC_COMPILATION=0 -sEXPORTED_RUNTIME_METHODS=FS \
  -sFILESYSTEM=1 -sWASM_BIGINT=0 -sSUPPORT_LONGJMP=emscripten -o php-web.js
"$EMSDK/upstream/bin/wasm-opt" --strip-debug php-web.wasm -o stripped.wasm
node ../binaryen/bin/wasm2js stripped.wasm --emscripten -Oz -o ../php74.js
