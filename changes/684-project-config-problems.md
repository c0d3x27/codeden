---
section: fixed
---

- **A mistake in `.codeden/project.json` no longer fails silently.** A file that wasn't valid JSON or had a value of the wrong type was quietly ignored, so its setup commands and checks stopped running without a word, and a mistyped key (`check` for `checks`) was dropped just as quietly. The New session view now shows what's wrong above the message box, for example "`.codeden/project.json`: check: unknown key, ignored; did you mean `checks`?", and says when the whole file is ignored because of it. The project manager's instructions now describe the file's format, so the agents it briefs to write the file get it right. The getting-started guide also lists every provider `defaultProvider` accepts, Cursor and Gemini CLI included.
