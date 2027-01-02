# Security and privacy

Cairn is an experimental personal project. It has not had an independent security audit. Use a maintained Firefox release and keep it updated separately. Test the exact runtime with `node scripts/build-desktop.mjs --verify --smoke` after upgrades. The original Mac build relies on system WebKit updates.

## Boundaries

- The Firefox application folder contains privileged browser code. Build it from a trusted checkout and keep it protected from modification. Set `CAIRN_FIREFOX` only to a trusted Mozilla-compatible desktop installation.
- Rust communicates with the privileged window through pipes. Web pages run in remote content views. The local controls run in a separate sandboxed frame. Keep untrusted pages away from the controller, native paths and browser commands.
- Ordinary tabs share temporary website storage. Isolated tabs get distinct storage contexts. An origin grant applies to both kinds of tab for this session. Tabs still use the device's network connection.
- Reset starts a new storage context and discards active browser state. A normal quit removes the session directory. Crashes, forced termination, saved files, system records and data held by websites can outlast a session.
- Local inspection can miss harmful files. Optional VirusTotal queries disclose the file fingerprint, API key and network address to the service. A known hash can identify a file.

See the [guide](docs/guide.md#privacy-boundaries) and [offline checks](tests/README.md). Use an established browser for high-risk accounts.

## Reporting a problem

For a security-sensitive report, use **Security → Report a vulnerability** if available. Keep sensitive details out of public issues. For a general bug, use an invented example and include only the versions and steps needed to reproduce it. Remove names, local paths, private links, cookies, keys and other identifying details from excerpts.
