// iOS has getentropy, but not this header
#include <stddef.h>
int getentropy(void *buffer, size_t size);
