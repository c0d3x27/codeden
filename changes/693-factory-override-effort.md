---
section: added
---

- **Reasoning effort for the factory's builders and reviewers.** The factory settings' **Agents** section has a **Builder effort**, **Docs builder effort** and **Reviewer effort** after each model, so a chosen model can think harder on features or lighter on docs. **Model default** keeps the model's own level; the list shows only the levels the chosen model offers, and it is off under **Automatic**. Changing the provider or model sets it back to the default, and work that falls back to another provider runs at that model's default. In the API they are `builderEffort`, `docsBuilderEffort` and `reviewerEffort` in the tuning.
