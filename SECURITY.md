# Security policy

## Reporting a vulnerability

Please report privately, not in a public issue: use
[Report a vulnerability](https://github.com/Adamantite-Labs/wrenmi-journal/security/advisories/new) on
GitHub. You need a GitHub account. The report is not public unless it is published later as an advisory.

Include:

- the version and operating system,
- what an attacker needs (a copy of the container, a password, access to the running computer, …),
- what they gain,
- steps or a file that reproduce it, if you have them.

## What counts

A report is in scope if it breaks something the [threat model](docs/threat-model.md) says is
protected, or if the application or its documentation claims more than the threat model supports.
Examples:

- reading any content of a journal from the container without its password, key or recovery words;
- telling how many journals a container holds, or which slots are used, from one copy of the file;
- telling a wrong password from a file that is not a container;
- opening a journal that requires a security key without the key or its recovery words;
- journal content written to disk outside the container without the user choosing to save it;
- a network connection the threat model does not list.

Items in the threat model's list of what is not protected (section 2) are known limits. A report that
one of them is worse than described is welcome.
