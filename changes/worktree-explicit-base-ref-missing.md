---
section: fixed
---

- **New worktrees refuse missing explicit base branches.** Instead of silently starting from an unrelated ref when a requested base branch no longer exists, worktree setup checks local and available origin refs, reports `base_ref_missing`, and leaves the checkout unchanged. If a valid branch exists only as `origin/<name>`, it can be used without creating a local branch. Regression tests cover offline, fetched, missing, and remote-only cases.
