#!/bin/sh
set -eu
# Run in a pristine PHP 7.4.33 source tree, with emsdk 3.1.64 active.
patch -p1 < "$(dirname "$0")/allocator.patch"
patch -p1 < "$(dirname "$0")/integers.patch"
export CFLAGS="-Oz -DZEND_ENABLE_ZVAL_LONG64=1 -Wno-error=implicit-function-declaration -Wno-error=incompatible-function-pointer-types -Wno-error=int-conversion -Wno-error=incompatible-pointer-types -fno-strict-aliasing"
export ac_cv_func_fork=no ac_cv_func_vfork=no ac_cv_func_mmap=no ac_cv_func_sigaction=no
export ac_cv_func_getentropy=no ac_cv_func_getrandom=no
export ac_cv_sizeof_long=4 ac_cv_sizeof_size_t=4 ac_cv_sizeof_void_p=4
export ac_cv_sizeof_int=4 ac_cv_sizeof_off_t=8 ac_cv_sizeof_long_long=8
export ac_cv_func_posix_memalign=yes ac_cv_func_memalign=yes
emconfigure ./configure --host=wasm32-unknown-linux --build="$(./build/config.guess)" \
  --disable-all --disable-cli --disable-cgi --disable-phpdbg --enable-embed=static \
  --disable-zend-signals --disable-mbregex \
  --enable-ctype --enable-json --enable-bcmath --enable-mbstring --enable-tokenizer --enable-filter \
  --without-pear --without-pcre-jit
emmake make -j6
