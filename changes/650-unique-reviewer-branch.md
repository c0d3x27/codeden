---
section: fixed
---

- **A software factory review that starts again no longer fails on its branch.** Each reviewer that reviews a pull request's head in a fresh worktree now gets a branch of its own, so a retried or restarted review no longer fails because an earlier reviewer's worktree still has the branch checked out, and it always starts from the pull request's current head.
