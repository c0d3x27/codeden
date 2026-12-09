---
section: changed
---

- **Attachments can be up to 100 MB each by default, and up to 500 MB.** The limit was a fixed 20 MB. Set it under Settings, Agent sessions, **Attachment size limit** (`attachments.maxFileMb`). Files and images attached in the composer, by the picker, a paste or a drop, now upload on their own and stream to disk instead of travelling inside the message as base64, so a large file no longer sits in the browser's or the server's memory; a file over the limit is named in an error before anything is sent. The agent still gets the stored file's path and opens it with its own tools: a larger limit lets bigger logs, captures and documents reach those tools, it doesn't give the model a bigger context. JSON requests to the API are now capped at 64 MB.
- **OpenCode sessions get large attachments by path.** OpenCode puts a file part's whole contents into the model's context and refuses parts over 20 MB, so a file over 64 KB (or an image over 20 MB) is no longer handed over whole: the message names its stored path and size, and the agent opens it with its tools.
