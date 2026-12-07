---
section: fixed
---

- **A tool call a model writes as text no longer reads as its answer.** When a model's server fails to parse a tool call, the model's `<tool_call>` markup arrived as the reply, so a session's final message could be raw markup. OpenCode sessions now show each such block as a failed tool call with its arguments ("written as text, not run") and keep only the prose as the reply. A `<tool_call>` quoted inside a Markdown code block or inline code is an example and stays in the reply as written.
