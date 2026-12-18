# Getting started

From `npx codeden` to your first agent session in a couple of minutes, without typing a credential if your machine is already set up.

## 1. Check the requirements

| Requirement | Check | Notes |
|---|---|---|
| Node.js 24.5.0 or newer | `node --version` | CodeDen refuses to start on older versions (24.5.0 is the first 24.x with hybrid post-quantum TLS key exchange) |
| git | `git --version` | Set `user.name` and `user.email`: `git config --global user.name "Your Name"` |
| Claude Code, Codex CLI, OpenCode 2.2+, the Cursor CLI and/or Antigravity CLI 1.5.30+ | `claude --version`, `codex --version`, `opencode --version`, `agent --version`, `agy --version` | At least one, **signed in** (`claude auth login`, `codex login`, `opencode auth login`, `agent login`, or `agy login`; OpenCode's own free models work without an account) |
| GitHub CLI *(optional)* | `gh auth status` | Needed for issues, PRs, evidence, triage and the factory |
| Edge or Chrome *(optional)* | | For the browser panel and the agents' browser tools |

CodeDen uses your installed CLIs and their logins, including claude.ai, ChatGPT, Cursor and Google subscriptions. It never asks for a provider password or stores a provider token.

**Cursor:** CodeDen drives your own Cursor CLI with your own login, as it does for the other CLIs, and runs the models your Cursor plan includes. Check your plan's terms for automated or unattended use, such as the software factory, before you point it at Cursor.

**Google coding agent.** Install [Antigravity CLI](https://antigravity.google/docs/cli/getting-started/) and run `agy login`. The IDE's `antigravity` launcher is a different program. CodeDen reuses your CLI login. If you previously selected `gemini`, choose Antigravity CLI in Settings and update any project or automation provider IDs to `antigravity`. Start a fresh session because the two CLIs use different histories. Gemini image generation still uses its own API key.

## 2. Start CodeDen

```sh
npx codeden
```

CodeDen creates its data directory (`~/.codeden/`), generates a per-install token, starts the server on `http://127.0.0.1:4317` (and the runner in the background), and opens your browser on an authenticated link. The terminal shows the URL in case the browser didn't open.

Prefer a global install?

```sh
npm i -g codeden
codeden
```

Useful flags: `--port <n>`, `--home <dir>`, `--no-open`. See the [CLI reference](reference.md#cli-reference).

## 3. The setup checklist

The first screen checks, in parallel:

- **Claude Code:** installed version, login and login expiry.
- **Codex:** installed version and login. A Codex login also makes Codex the default image engine.
- **OpenCode:** installed version (2.2 or newer) and the providers it's connected to. With none, only OpenCode's free models are available, and the row suggests `opencode auth login`.
- **Cursor:** the Cursor CLI's version, that it has the ACP server CodeDen drives (`agent acp`; older builds need `agent update`), and its login (`agent login`).
- **Antigravity CLI** checks `agy --version` (1.5.30+) and `agy login --status`. Use `agy update` to upgrade. Start a session on Default to populate the model picker from your account.
- **GitHub CLI:** installed and signed in.
- **git:** installed, with your identity set.
- **Browser:** an installed Edge or Chrome.
- **Node.js:** version 24 or newer.

Anything that passes is never asked about. Anything missing gets one fix: the install command, or a **Sign in** button that runs the tool's own login (`claude auth login`, `codex login`, `opencode auth login`, `agent login`, `agy login`, `gh auth login`) in a terminal right on the page, so the provider's normal browser login handles it. **Sign in** runs the exact copy CodeDen found, by its full path.

CodeDen looks for Claude Code, Codex, OpenCode, the Cursor CLI, Antigravity CLI and the GitHub CLI on your PATH, then in their installers' own folders, such as `~/.local/bin`, where the native Claude Code installer puts `claude` even when that folder isn't on your PATH. A copy that doesn't run (for example an npm shim left behind after its package was removed) is skipped and shown as **installed but broken**, with its path; see [Troubleshooting](troubleshooting.md#claude-code-codex-or-opencode-is-installed-but-broken). **Re-check** also picks up PATH changes you made after starting CodeDen.

![The first-run setup checklist](images/setup.png)

You can re-open the checklist any time from **Settings › First-run setup**, or check from the terminal:

```sh
npx codeden doctor
```

CodeDen also re-checks silently on every launch and warns when something changes, such as an expiring Claude login or a CLI version that's too old.

## 4. Add a project

Click **+** next to **Projects** in the sidebar and choose:

- **Local folder.** Browse your disk with the built-in folder picker. Any folder works; GitHub features switch on when it has a GitHub remote, including one added later (by you or an agent, see [GitHub](github.md#when-a-folder-gets-a-github-remote-later)). Use **New folder** in the CodeDen folder browser to create and select a child folder before adding the project.
- **Clone from GitHub.** Paste a repository URL or `owner/repo` and CodeDen clones it.
- **Local Git repository.** Choose or create an empty folder. CodeDen initializes Git with a `main` branch and an empty first commit, without creating or contacting a remote. The configured Git identity is used, or a repository-local CodeDen identity when one is missing. This provides local worktrees and checkpoints; offline factory support is not enabled by repository creation alone.

CodeDen then opens the new project's **New session** view, ready for your first task (the last step of first-run setup lands there too).

To take a project off the list again, open its menu in the sidebar (right-click the project, or the **⋯** button that shows on hover) and choose **Archive project**. Its automations and factory stop and the worktrees of its sessions are cleaned up; your folder isn't touched. A project can't be archived while one of its sessions is working or waiting to start (created, queued, starting, running or waiting): stop those first, or archive a session that hasn't started yet. The server refuses the archive until then. While it is archived its sessions are read-only: you can still open them and read their transcripts, but nothing sends them a message (the composer says the project is archived, and the server refuses messages from anyone, the PM, automations and the factory included). Adding the same folder again brings the project back, with its sessions.

**Delete project** is a separate, destructive action directly below **Archive project** in the sidebar menu. Choose it only when you want to permanently remove the project's **entire on-disk folder and contents**, including its local Git history and any uncommitted changes. The confirmation displays the absolute path and requires typing the project name. Deletion is refused if the project has working/queued sessions, the folder is protected or linked, or its path overlaps another registered project. Ordinary Archive remains unchanged. Deleted files do not go to the Recycle Bin and cannot be restored by CodeDen. The CodeDen project record and session transcripts are **archived, not erased**; if a filesystem error interrupts deletion, some files may already be gone and the app reports that fact.

New projects get the **starter set** of automations added, all switched **off**. Turn on the ones you want later (see [Automations](automations.md)).

### Optional: `.codeden/project.json`

Commit this file to tell CodeDen how to prepare a fresh worktree:

```json
{
  "setup": ["pnpm install"],
  "devServer": { "command": "pnpm dev", "port": 5173 },
  "defaultProvider": "codex",
  "checks": ["pnpm typecheck", { "command": "pnpm test", "timeoutSec": 900 }]
}
```

- `setup` runs, in order, in every new worktree; the output streams into the session. Setup stops at the first command that fails, and the session starts anyway: the agent's first message then begins with the failed command, its exit code and the end of its output, so it can fix the problem instead of tripping over it. A new worktree starts from the freshly fetched default branch, so its `setup` can differ from your own checkout's, for example after a merged pull request you haven't pulled. Setup like that doesn't run until you allow it: the first worktree that finds it asks once in the inbox (**Setup commands changed in #N: run them?**). **Run them** allows that list for new worktrees from then on, and **Don't run** keeps skipping it without asking again.
- `devServer` (a command string or `{ command, port, cwd }`) records how to start your app, so agents (and the UI review automation) know what to run and where to point the browser. Running dev servers are also discovered automatically.
- `defaultProvider` (`claude`, `codex`, `opencode`, `cursor` or `antigravity`) is the provider new sessions in this project use unless you pick one (a default agent chosen on the project's **Settings** tab wins).
- `checks` are your project's checks: commands such as `pnpm typecheck` or `pnpm test` that pass when they exit 0, as a string or `{ command, timeoutSec }` (10 minutes by default, at most an hour). With checks, the New session view and a session's composer offer **Checks**: **Keep going until checks pass**, with a round cap (3 by default). With it on, CodeDen runs the checks in the session's worktree after each turn, one after another, with `CI=true` like the agent's own shell. Each run shows in the transcript as a card with each check's result, duration and output. When some fail, the agent gets a message with each failing command, its exit code and the end of its output, and another turn fixes them. When they pass, or the round cap is reached, the session waits for you. **Stop**, or a message of your own, ends the loop. A session's checks are fixed when it starts: they come from the project's own folder, not from the session's worktree, so an agent that edits this file can't change what runs (Session details lists the commands). An agent's edit to `.codeden/project.json` asks first at the Auto level.

Every key is optional. A key CodeDen doesn't know is ignored, and a value of the wrong type (such as `checks` as a string instead of a list) makes CodeDen ignore the whole file, setup and checks included. The New session view says so above the message box, for example "`.codeden/project.json`: check: unknown key, ignored; did you mean `checks`?", so a typo can't switch your checks off unnoticed. The project manager knows the format and passes it on when it asks an agent to write the file.

## 5. Start your first session

When you add a project, CodeDen opens a draft. Later, click **New session** in the sidebar and choose a project, or use the **+** beside its name.

Try a suggestion such as **Fix a test** to add a starting point to your draft. Edit the request, attach screenshots or files, then choose the provider, model, effort, permissions or **Plan** below the message box. CodeDen keeps the draft in this browser until you send it. Sending the first message starts the session.

On desktop, press **Alt+Shift+F** to focus on the conversation. Press it again to bring your panels back.

What happens next:

1. CodeDen creates a worktree under `~/.codeden/wt/` on a new `codeden/...` branch and runs your setup commands. Your own checkout is never touched. In a GitHub project it fetches first, so the branch starts from the latest default branch on GitHub even if your local copy is behind (a local default branch with commits of your own is used as it is).
2. The agent works. Tool calls are grouped into collapsible blocks with live output; plans, todos and subagents get their own cards.
3. **Risky actions ask.** With the default autonomy level the agent edits files and runs normal commands freely, but writes outside the worktree, force pushes, global installs and the like arrive as approval cards (in the chat and in the inbox).
4. When the turn ends you'll see the summary, the cost, and **follow-up chips** with suggested next prompts.
5. Open the right panel (**Ctrl/Cmd+\\**) to review the **Diff**, browse **Files**, use the **Terminal** or watch the **Browser**. Commit and push from the git bar. In a GitHub project, **Open PR** in the git bar (or in the **Issue / PR** tab) asks the agent to open a pull request: it commits what's left, pushes and writes the description, and the PR then shows in the Issue / PR tab.

![A finished turn: summary, follow-up chips and the diff](images/session.png)

## 6. Talk to the orchestrator and your PM

- **Orchestrator** (top of the sidebar): ask "What's going on across my projects?", "Create a project for ~/code/api", or "Ask the storefront PM to fix issue 12".
- **Project manager** (under each project): it can triage issues, start sessions for you, follow them and report back.

Expand **Needs you**, **In progress**, **Completed** or **Coming up** above the Orchestrator chat to see pending decisions, live sessions, recent completions or scheduled runs. Select an item to open it.

See [Orchestration](orchestration.md).

## 7. Tune the defaults

Open **Settings** (**Ctrl/Cmd+,**):

| Section | What's there |
|---|---|
| General | Theme, display density, follow-up chips, the automations master switch, the global factory kill switch, updates, worktree cleanup |
| Providers | Provider status and [CLI updates](troubleshooting.md#a-new-model-is-missing), default provider, model and effort for the orchestrator, PMs and agents, and [hiding older sessions from the Codex app](troubleshooting.md#codedens-sessions-show-up-in-the-codex-app) |
| Autonomy | The default autonomy level for new sessions |
| GitHub | Connection status |
| Voice | Dictation engine, push-to-talk, read-aloud |
| Image generation | Engine, default size and quality, daily cap, API keys, a test button |
| Utility model | The small model for follow-ups, read-aloud summaries and session titles |
| Notifications | Toasts, which inbox categories notify you (needs you, failures, factory activity, automations), the chime when an agent needs you (with a test button), browser notifications |
| Keyboard shortcuts | The full list (also **Shift+?**) |

A project can override these for its own new sessions: open the project and its **Settings** tab to choose a default agent (provider, model and effort, such as a cheaper model for a docs repository) and default permissions. A new session starts on what you pick there, else the project's defaults, else Settings; a model saved for one provider is never used on another. These are defaults for new sessions: a session that already exists keeps its own permissions, which you change in its **Permissions** picker, or for every open session at once with **Apply to open sessions** under the project's **Permissions** (see [Security](security.md#permissions)).

## Stopping CodeDen

- **Ctrl+C** in the terminal stops the server. Agents mid-turn keep running in the runner and are picked up again by the next `codeden`.
- `codeden stop` stops both the server and the runner.

## Next steps

- [Workbench](workbench.md): diffs, checkpoints, terminal and browser.
- [GitHub](github.md): issues, PRs and evidence.
- [Automations](automations.md): put routine work on a schedule.
- [Phones, tablets and network access](remote-access.md): open CodeDen from your phone.
- [Troubleshooting](troubleshooting.md) if anything doesn't start.
