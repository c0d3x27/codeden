---
section: changed
---

- **Faster to open, lighter while agents stream.** The markdown renderer and its code highlighter now load right after the app's first paint instead of before it, so CodeDen downloads about 30% less before it shows anything (486 kB instead of 696 kB, compressed) and paints in about half the time. While an agent streams a reply, only the rows that change re-render: on a busy session, about 78% fewer component renders.
