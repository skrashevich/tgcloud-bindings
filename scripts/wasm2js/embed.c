#include "sapi/embed/php_embed.h"
#include <emscripten.h>
#include <unistd.h>

_Static_assert(sizeof(zend_long) == 8, "Zend integers must have 64 bits");
_Static_assert(sizeof(void *) == 4, "Expected wasm32");

EM_JS(void, tg_suspend, (), { throw new Error("Missing host bridge"); });

static char *host_getenv(char *name, size_t length) {
    if (length == sizeof("TGCLOUD_RPC") - 1 && !memcmp(name, "TGCLOUD_RPC", length)) {
        tg_suspend();
    }
    return NULL;
}

EMSCRIPTEN_KEEPALIVE int tg_init(void) {
    php_embed_module.getenv = host_getenv;
    php_embed_module.php_ini_ignore = 1;
    return php_embed_init(0, NULL);
}

// Capture between complete evals so no native stack frame enters the image.
EMSCRIPTEN_KEEPALIVE int tg_eval(int finish) {
    int status = FAILURE;
    zend_first_try {
        status = zend_eval_string("require '/__tgcloud/start.php';", NULL, "tgcloud");
    } zend_end_try();
    if (finish) php_request_shutdown(NULL);
    return status;
}
EMSCRIPTEN_KEEPALIVE unsigned tg_top(void) {
    return (unsigned)sbrk(0);
}

int getdtablesize(void) { return 4096; }
