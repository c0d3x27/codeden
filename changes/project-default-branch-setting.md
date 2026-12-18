---
section: added
---

- **Choose the branch new sessions start from.** Project > Settings now shows each git project's default branch, in every autonomy mode, and lets you pick another from the checkout's branches (local, or on origin as last fetched) or type one and save it. A name that isn't a branch of the checkout is refused with the reason instead of being stored, and a session whose base branch has since disappeared fails to start with a message that says so rather than starting from other code. Only new sessions use the change; existing sessions keep the base they started from, and the GitHub repository's own default branch is not touched. Folders that aren't git repositories don't show the setting.
