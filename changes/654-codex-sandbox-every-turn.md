---
section: fixed
---

- **A Codex session runs with the sandbox its permission shows from the first turn.** A Codex builder on Full could find its worktree read-only until its permission was changed, because the sandbox and approval policy only reached Codex when the thread opened, and Codex could open it with another sandbox. Every turn now sets them again, and when Codex reports a different sandbox for the thread, the next turn shows a warning saying so.
