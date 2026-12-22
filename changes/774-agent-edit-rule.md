---
section: changed
---

- **Agents edit files without stopping to ask.** Every agent, project manager and factory prompt now tells the agent to change files with its file-editing tool instead of inline scripts or shell edits (`python3 - <<EOF`, `sed -i`, `perl -pi`), and to write literal paths in shell commands that write, move or delete files. CodeDen's safety checks can't always tell what inline scripts or variable paths write, so those commands often asked for approval, and writes to variable paths asked at every permission level, even Unrestricted.
