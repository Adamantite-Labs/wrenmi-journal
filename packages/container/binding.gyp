{
  "targets": [
    {
      "target_name": "wrenmi_vfs",
      "sources": [
        "native/vfs_addon.c",
        "native/lock/wj_lock.c",
        "native/mem/wj_secure_mem.c",
        "native/proc/wj_core_dumps.c",
        "native/fs/wj_nocow.c",
        "native/fs/wj_rename.c",
        "native/fs/wj_exit_remove.c",
        "native/clipboard/wj_clipboard_x11.c",
        "native/vfs/wj_vfs.c",
        "native/ctaes/ctaes.c",
        "native/vfs/wj_region.c",
        "native/wj_sqlite.c"
      ],
      "include_dirs": ["native/sqlite", "native/ctaes", "native"],
      "defines": [
        "NAPI_VERSION=8",
        "WJ_SOURCE_HASH=\"<!(node scripts/native-source-hash.mjs)\"",
        "SQLITE_CORE=1",
        "SQLITE_TEMP_STORE=3",
        "SQLITE_THREADSAFE=0",
        "SQLITE_OMIT_LOAD_EXTENSION",
        "SQLITE_DQS=0",
        "SQLITE_DEFAULT_MEMSTATUS=0",
        "SQLITE_ENABLE_FTS5"
      ],
      "conditions": [
        ["OS!='win'", {
          "cflags": ["-O2", "-fvisibility=hidden"],
          "cflags_c": ["-std=gnu99"]
        }],
        ["OS=='mac'", {
          "sources": ["native/clipboard/wj_clipboard_mac.m"],
          "libraries": ["-framework AppKit"],
          "xcode_settings": {
            "GCC_OPTIMIZATION_LEVEL": "2",
            "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
            "GCC_C_LANGUAGE_STANDARD": "gnu99",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }],
        ["OS!='mac'", {
          "sources": ["native/clipboard/wj_clipboard_other.c"]
        }],
        ["OS=='linux'", {
          "libraries": ["-ldl"]
        }],
        ["OS=='win'", {
          "msvs_settings": { "VCCLCompilerTool": { "Optimization": 2 } }
        }]
      ]
    },
    {
      "target_name": "wrenmi_fido2",
      "sources": ["native/fido2_addon.c"],
      "include_dirs": ["native/fido/.build/prefix/include"],
      "defines": [
        "NAPI_VERSION=8",
        "WJ_SOURCE_HASH=\"<!(node scripts/native-source-hash.mjs)\"",
        "WJ_LIBFIDO2_VERSION=\"<!(node -p \"require('fs').readFileSync('native/fido/libfido2/.version','utf8').trim()\")\""
      ],
      "conditions": [
        ["OS!='win'", {
          "libraries": [
            "../native/fido/.build/prefix/lib/libfido2.a",
            "../native/fido/.build/prefix/lib/libcbor.a",
            "../native/fido/.build/prefix/lib/libcrypto.a",
            "../native/fido/.build/prefix/lib/libz.a"
          ]
        }],
        ["OS=='win'", {
          "sources": ["native/elevate/wj_elevate.c"],
          "msvs_settings": {
            "VCCLCompilerTool": { "Optimization": 2 },
            "VCLinkerTool": {
              "AdditionalDependencies": [
                "../native/fido/.build/prefix/lib/fido2_static.lib",
                "../native/fido/.build/prefix/lib/cbor.lib",
                "../native/fido/.build/prefix/lib/crypto.lib",
                "../native/fido/.build/prefix/lib/zs.lib",
                "hid.lib", "setupapi.lib", "bcrypt.lib", "ws2_32.lib", "crypt32.lib",
                "shell32.lib", "ole32.lib", "advapi32.lib"
              ]
            }
          }
        }],
        ["OS=='linux'", {
          "libraries": ["-ludev", "-pthread"],
          "ldflags": ["-Wl,--exclude-libs,ALL"]
        }],
        ["OS!='win'", {
          "cflags": ["-O2", "-Wall", "-Wextra", "-fvisibility=hidden"],
          "cflags_c": ["-std=gnu99"]
        }],
        ["OS=='mac'", {
          "libraries": ["-framework IOKit", "-framework CoreFoundation"],
          "xcode_settings": {
            "GCC_OPTIMIZATION_LEVEL": "2",
            "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }]
      ]
    },
    {
      "target_name": "wrenmi_fido2_test",
      "sources": ["native/fido2_addon.c", "native/fido2_virtual.c"],
      "include_dirs": ["native/fido/.build/prefix/include"],
      "defines": [
        "NAPI_VERSION=8",
        "WJ_SOURCE_HASH=\"<!(node scripts/native-source-hash.mjs)\"",
        "WJ_VIRTUAL_KEY",
        "WJ_LIBFIDO2_VERSION=\"<!(node -p \"require('fs').readFileSync('native/fido/libfido2/.version','utf8').trim()\")\""
      ],
      "conditions": [
        ["OS!='win'", {
          "libraries": [
            "../native/fido/.build/prefix/lib/libfido2.a",
            "../native/fido/.build/prefix/lib/libcbor.a",
            "../native/fido/.build/prefix/lib/libcrypto.a",
            "../native/fido/.build/prefix/lib/libz.a"
          ]
        }],
        ["OS=='win'", {
          "sources": ["native/elevate/wj_elevate.c"],
          "msvs_settings": {
            "VCCLCompilerTool": { "Optimization": 2 },
            "VCLinkerTool": {
              "AdditionalDependencies": [
                "../native/fido/.build/prefix/lib/fido2_static.lib",
                "../native/fido/.build/prefix/lib/cbor.lib",
                "../native/fido/.build/prefix/lib/crypto.lib",
                "../native/fido/.build/prefix/lib/zs.lib",
                "hid.lib", "setupapi.lib", "bcrypt.lib", "ws2_32.lib", "crypt32.lib",
                "shell32.lib", "ole32.lib", "advapi32.lib"
              ]
            }
          }
        }],
        ["OS=='linux'", {
          "libraries": ["-ludev", "-pthread"],
          "ldflags": ["-Wl,--exclude-libs,ALL"]
        }],
        ["OS!='win'", {
          "cflags": ["-O2", "-Wall", "-Wextra", "-fvisibility=hidden"],
          "cflags_c": ["-std=gnu99"]
        }],
        ["OS=='mac'", {
          "libraries": ["-framework IOKit", "-framework CoreFoundation"],
          "xcode_settings": {
            "GCC_OPTIMIZATION_LEVEL": "2",
            "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }]
      ]
    },
    {
      "target_name": "wrenmi_argon2",
      "sources": [
        "native/argon2_addon.c",
        "native/vendor/src/argon2.c",
        "native/vendor/src/core.c",
        "native/vendor/src/encoding.c",
        "native/vendor/src/thread.c",
        "native/vendor/src/blake2/blake2b.c"
      ],
      "include_dirs": ["native/vendor/include", "native/vendor/src"],
      "defines": ["NAPI_VERSION=8", "WJ_SOURCE_HASH=\"<!(node scripts/native-source-hash.mjs)\""],
      "conditions": [
        ["target_arch=='x64' or target_arch=='ia32'", {
          "sources": ["native/vendor/src/opt.c"],
          "defines": ["WJ_ARGON2_OPT"]
        }, {
          "sources": ["native/vendor/src/ref.c"]
        }],
        ["OS!='win'", {
          "cflags": ["-O3", "-Wall", "-Wextra", "-fvisibility=hidden", "-pthread"],
          "cflags_c": ["-std=c99"],
          "ldflags": ["-pthread"]
        }],
        ["OS=='mac'", {
          "xcode_settings": {
            "GCC_OPTIMIZATION_LEVEL": "3",
            "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
            "MACOSX_DEPLOYMENT_TARGET": "11.0"
          }
        }],
        ["OS=='win'", {
          "msvs_settings": {
            "VCCLCompilerTool": {
              "Optimization": 2
            }
          }
        }]
      ]
        },
    {
      "target_name": "wrenmi-key-access",
      "type": "executable",
      "win_delay_load_hook": "false",
      "conditions": [
        ["OS=='win'", {
          "sources": ["native/elevate/key_access.c"],
          "include_dirs": ["build/generated"],
          "msvs_settings": {
            "VCCLCompilerTool": { "Optimization": 2 },
            "VCLinkerTool": { "AdditionalOptions": ["/SUBSYSTEM:WINDOWS", "/ENTRY:wWinMainCRTStartup"], "AdditionalDependencies": ["shell32.lib", "kernel32.lib"] }
          }
        }, {
          "type": "none"
        }]
      ]
    },
    {
      "target_name": "wrenmi-starter",
      "type": "executable",
      "win_delay_load_hook": "false",
      "conditions": [
        ["OS=='win'", {
          "sources": ["native/starter/starter.c"],
          "msvs_settings": {
            "VCCLCompilerTool": { "Optimization": 2 },
            "VCLinkerTool": { "AdditionalOptions": ["/SUBSYSTEM:WINDOWS", "/ENTRY:wWinMainCRTStartup"], "AdditionalDependencies": ["user32.lib", "kernel32.lib"] }
          }
        }, {
          "type": "none"
        }]
      ]
    },
    {
      "target_name": "wrenmi-key-access-dev",
      "type": "executable",
      "win_delay_load_hook": "false",
      "defines": ["WJ_KEY_ACCESS_DEV"],
      "conditions": [
        ["OS=='win'", {
          "sources": ["native/elevate/key_access.c"],
          "include_dirs": ["build/generated"],
          "msvs_settings": {
            "VCCLCompilerTool": { "Optimization": 2 },
            "VCLinkerTool": { "AdditionalOptions": ["/SUBSYSTEM:WINDOWS", "/ENTRY:wWinMainCRTStartup"], "AdditionalDependencies": ["shell32.lib", "kernel32.lib"] }
          }
        }, {
          "type": "none"
        }]
      ]
    }
  ]
}
