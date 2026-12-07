---
section: fixed
---

- **A runner that stops answering no longer leaves the factory stuck for hours.** When the runner (the process that hosts agents) stopped answering while its connection stayed open, every command timed out, sessions stayed "running", messages to the PM failed with "Runner command session.send timed out" and nothing recovered until CodeDen was restarted. CodeDen now pings the runner every 15 seconds. When it doesn't reply for 90 seconds, CodeDen reconnects and replaces a runner that still doesn't answer. When it replies but all its commands time out for five minutes, CodeDen restarts it. The sessions it cut off resume with a "continue" message, and the sidebar shows why the runner was disconnected (#703).
