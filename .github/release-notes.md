Routine update. Install it when convenient.

<!-- For a security release, replace the line above with: Security update. Please install it soon. -->

## Changes

- Deleting a field no longer makes the app look frozen. The dialog shows "Deleting…" until it's done, and it takes less than half as long when many entries use the field.
- Leaving Settings after opening it from the trash now goes back to the journal, not the trash.

## Download

| System | File |
|---|---|
| Linux, x86-64 | `Wrenmi-Journal-x86_64.AppImage` |
| Linux, ARM64 | `Wrenmi-Journal-arm64.AppImage` |
| macOS 13 or newer, Intel and Apple silicon | `Wrenmi-Journal-universal-mac.zip` |
| Windows, x64 | `Wrenmi-Journal-win.zip` |

How to open each one the first time is in the [README](https://github.com/Adamantite-Labs/wrenmi-journal#download).

## Check the download

`SHA256SUMS` lists the SHA-256 of every file. `SHA256SUMS.minisig` is its signature. With
[minisign](https://jedisct1.github.io/minisign/) installed, in the folder holding both:

```
minisign -Vm SHA256SUMS -P RWSYmLNKzBR8dwNk+GOFiP359ri4kuFyhG7Pvl3KK+qxmFMkxxniJg/f
```

It should print `Signature and comment signature verified`. Then compare each file's SHA-256 with the list.
