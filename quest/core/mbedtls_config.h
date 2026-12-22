/* On top of mbedTLS's own settings: connections run on several threads. */
#define MBEDTLS_THREADING_C
#define MBEDTLS_THREADING_PTHREAD
