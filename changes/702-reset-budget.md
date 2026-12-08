---
section: added
---

- **Reset the factory's daily budget.** When the daily budget is spent, the factory pauses until the next day, and **Resume** couldn't lift it because the next pass paused it again. **Reset budget**, on the pause banner, beside **Spend today** in the factory panel and in the Factory view's header, counts today's budget again from now: what the factory spent so far today stops counting toward the limit, and a loop paused for the budget runs again. Usage and the daily digest still report the whole day, and the meter shows "since 14:05" after a reset. The next day starts afresh. Only you can reset it; no agent can. The API is `POST /api/projects/:id/factory/reset-budget`.
