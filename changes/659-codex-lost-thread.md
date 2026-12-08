---
section: fixed
---

- **A Codex session no longer stays on Working after Codex loses its thread.** When a message steered into a running turn finds that Codex no longer has the conversation loaded, CodeDen ends that turn as failed (a passing error) instead of waiting on it forever, and sends the message as the next turn, which reopens the thread. The Project Manager and other Codex sessions can send and steer again without a restart.
