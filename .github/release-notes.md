The first release of Wrenmi Journal.

<!-- From 1.0.1 on, the first line is one of two: "Routine update. Install it when convenient." or "Security update. Please install it soon.", followed by a Changes section. -->

A private journal for Linux, macOS and Windows, kept in one encrypted file on your own computer. It needs no account and runs without being installed. Before you rely on it, read [what it protects against and what it does not](https://github.com/Adamantite-Labs/wrenmi-journal#read-before-you-rely-on-it).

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
