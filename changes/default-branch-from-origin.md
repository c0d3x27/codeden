---
section: fixed
---

- **A new project's default branch is the one the remote names.** Adding a project read the clone's `origin/HEAD`, which is set once at clone time and can name a branch the remote has since replaced or deleted, so new worktrees could start from an old branch. Adding a project now asks `origin` for its default branch (giving up after 10 seconds when the remote can't be reached), and every check ignores an `origin/HEAD` that points nowhere. A project's stored default branch is not changed; correct it in the project's settings if it is wrong.
