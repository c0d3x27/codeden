---
section: fixed
---

- **Unanswered approvals no longer stall unattended work for hours.** A session started by a PM, an automation or the factory waited 30 minutes on each approval nobody answered, then was denied; an agent that retried the same step waited another 30 minutes each time, and a session left at Full autonomy waited forever. Now the first unanswered approval puts the session on hold: an inbox notice (waiting on you) says what it asked, and its later approvals are denied at once with guidance to finish what it can and report `blocked`, so other sessions keep working. Resolving or dismissing the notice releases the hold, and a hold survives a server restart. Sessions at Full autonomy count as unattended for this. Nothing is ever approved on your behalf.
