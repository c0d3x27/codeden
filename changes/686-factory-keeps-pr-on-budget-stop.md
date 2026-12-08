---
section: fixed
---

- **The software factory keeps track of a pull request when the per-item spend cap stops its build.** A builder that opened its pull request and went over the cap before its turn ended used to leave the item stuck without the PR, so Retry rebuilt the work from scratch next to the PR that was still open. The stuck item now keeps that PR, and Retry sends it to a fresh review instead. Items already stuck this way find their builder's PR when you retry them.
