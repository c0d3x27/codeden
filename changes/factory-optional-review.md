---
section: added
---

- **Turn the factory's agent review off.** The software and dark factory settings have a **Review pull requests** switch, on by default. Off, or with **Review rounds** at 0 (the same thing), the builder's pull request goes straight to the merge checks without an agent review: the Review check says "Review disabled in settings", while CI and the automatic checks (size, tests, protected areas, your audit command, PRs open at most) still apply, failed checks still get their fix rounds, and work from an untrusted author still waits for you. Work already in review finishes its review. While reviews are off, the pipeline diagram greys out Review fix and Review feature and their Revise loops ("Reviews have been disabled in the settings."), and so does the Factory view's Reviewing heading.
- **Review rounds and fix rounds are separate settings.** **Revise rounds** became **Review rounds** (how many times the reviewer may review a pull request, default 3) and **Fix rounds** (revise rounds for failed CI or merge checks, default 2). Existing projects keep reviews on and revise exactly as before.
