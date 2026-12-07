---
section: fixed
---

- **Docker containers that agents start no longer pile up.** An agent that ran `docker compose up` in its worktree left the containers, network and volumes running after its session and worktree were gone, so a factory running for hours collected dozens of them, using disk space and running out of Docker network address ranges. Removing a worktree now also removes the Compose projects started in it: their containers, networks and anonymous volumes, and their named volumes when the project is named after the worktree folder, as Compose names one started at its root. When the runner starts, it also cleans up projects left by worktrees that are already gone. Projects that also run from anywhere else, such as your own checkout, are never touched (#704).
