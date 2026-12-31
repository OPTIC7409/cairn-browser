# Security and privacy

Cairn is an experimental personal project. It has not had an independent security audit. Keep macOS and its WebKit engine up to date. Use a browser with an established security update process for high-risk accounts.

## Boundaries

- Ordinary tabs share website storage for one session. Isolated tabs have separate stores. A permission grant applies across both kinds of tab for the exact origin.
- Session reset discards browser state. It cannot clear other apps, remote records, system logs, exported layouts or files saved to disk.
- Cairn uses the Mac's network connection. Websites can see the network address and may recognize a browser across sessions.
- Optional VirusTotal lookups disclose a file fingerprint and network address to the service. A known fingerprint can identify a file. Local inspection and lookup results cannot establish that a file is safe.

See the [guide](docs/guide.md#privacy-boundaries) for more detail. The [smoke checks](tests/README.md) use disposable data.

## Reporting a problem

For a security-sensitive report, use **Security → Report a vulnerability** if available. Keep sensitive details out of public issues. For a general bug, use the local test page or an invented example and include only the versions and steps needed to reproduce it. Remove names, local paths, personal links, cookies, keys and other identifying details from any excerpts.
