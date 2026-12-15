#ifndef WJ_ELEVATE_H
#define WJ_ELEVATE_H

#ifdef _WIN32
#include <node_api.h>

void wj_elevate_register(napi_env env, napi_value exports);
#endif

#endif
