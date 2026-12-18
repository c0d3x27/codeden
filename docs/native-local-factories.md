# Native local factories (proposed)

This contribution adds an explicitly selected local Git backend for the Software Factory and Dark Factory. It uses the existing factory scheduler, session runner, SQLite event log and real Git checkouts; it does not create simulated GitHub issues, pull requests or check results. GitHub projects keep their existing backend.

This is a proposed change to the GitHub-only forge decision in DESIGN.md. Design alignment is required before an upstream pull request is submitted.

## Local workflow

- Add an existing local Git checkout without remotes, or initialize an empty directory from the project picker.
- Commit a project vision and a valid local check configuration.
- Choose exact OpenCode builder and reviewer models (and a scout model for Dark Factory) configured with literal loopback inference URLs. Use the connected home runner.
- Explicitly enable the native mode with the desired daily limits and merge policy.
- Software Factory processes owner-requested native issues. Dark Factory additionally runs a bounded, read-only scout that reports verified source evidence.
- The builder and independent reviewer work from pinned commits. The server runs the configured checks and records real evidence. An authorized fast-forward merge requires the exact reviewed and checked revision, a clean base checkout and all applicable gates.
- The native board and floor show actual issues, assignments, check results, approval and merge state. Stop, drain and bounded recovery retain evidence.

## Boundaries

Local mode refuses remotes, unsupported execution backends, missing models, configuration drift, unsafe checkout state, stale review evidence, failed or unavailable checks and exhausted limits. Automatic merging is opt-in. The session admission fence coordinates CodeDen's own sessions; the owner must exclude independent processes writing to the base checkout.

Static loopback configuration and runtime model checks are not a system-wide network sandbox. A proxy or independent subprocess can still access the network. For a fully offline installation, use local dependencies and an OS-level egress restriction, and disable utility jobs or configure the independently proposed strict utility model selection. No external provider is substituted for a native factory role.

Native Dark Factory uses a bounded single scout rather than the GitHub-specific multi-lens workflow. The native backend does not require a GitHub account or an additional forge service.
