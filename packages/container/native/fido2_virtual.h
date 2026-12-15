#ifndef WJ_FIDO2_VIRTUAL_H
#define WJ_FIDO2_VIRTUAL_H

#include <node_api.h>
#include <fido.h>

int wj_vk_attach(fido_dev_t *dev, const char *path);
void wj_vk_register(napi_env env, napi_value exports);

#endif
