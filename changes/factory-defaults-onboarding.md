---
section: added
---

- **Factory defaults.** Settings → Factory defaults saves the preferred project mode, the builder, reviewer and scout with their models, the daily budget, agents at once, auto-merge, the daily merge limit and the native local factory preference. Every new project starts with them; existing projects keep their settings and each project can change its own.
- **Daily merge limit.** Automatic merges per day can be a higher number or unlimited, in the defaults and in each project. Five stays the standard, and existing projects keep their limit.
- **The project manager prepares a local project for the factory.** Describe the application when you add a local Git repository, and the project manager writes the vision and `.codeden/project.json`, commits them, checks what is missing and asks you to activate. It works in a repository without a single commit, says when no toolchain or tests exist yet, refuses checks that always pass and never drops protected areas or your own checks. Nothing runs on its own until you press Activate once.
