---
section: security
---

- **Windows commands started through batch-file shims keep their arguments intact.** The runner starts MCP servers, such as `npx` shims, with `cross-spawn`, now 7.1.2 (was 7.0.6). On Windows, an argument containing characters such as `&` or `|` could be read by `cmd.exe` as a separate command (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f). 7.1.2 also keeps `%~dp0` pointing at the batch file's own folder.
- **The server's and runner's WebSocket connections are protected against a pong-flood memory exhaustion** (GHSA-37g9-w4hg-h9qr), with `ws` now 8.23.1 (was 8.22.1).
