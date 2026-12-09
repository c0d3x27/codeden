<div align="center">

# CodeDen

**A home for your AI coding agents, on your own computer.**

Chat with Claude Code, Codex, OpenCode, Cursor or Gemini CLI in one place. Run several at once without them getting in each other's way. When you're ready, let a team of agents turn your GitHub issues into finished pull requests.

[![Website](https://img.shields.io/badge/website-codeden.app-e8a33d)](https://www.codeden.app)
[![npm](https://img.shields.io/npm/v/codeden?color=e8a33d&label=npm)](https://www.npmjs.com/package/codeden)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 24+](https://img.shields.io/badge/node-%3E%3D24-339933)
![Windows, macOS, Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-555)

</div>

![A CodeDen session: the conversation on the left, the agent's changes on the right](docs/images/session.png)

## Start in one line

```sh
npx codeden
```

CodeDen opens in your browser and uses the coding agents you already have installed and signed in. No account, no API keys, no cloud service, no tracking.

Prefer a regular app? **[Download the desktop app](https://github.com/leonvanzyl/codeden/releases/latest)** for Windows, macOS or Linux. It's the same CodeDen in its own window, it updates itself, and it doesn't need Node.js.

**You need:** [Node.js 24+](https://nodejs.org) (not for the desktop app), [git](https://git-scm.com), and at least one coding agent signed in. The first screen checks everything and offers a one-click fix for anything missing. The [Getting started guide](docs/getting-started.md) walks through it.

## What CodeDen does

### Chat with an agent, safely

Open a project, start a **session** and say what you want built. You watch the agent work and see every file it changes, turn by turn.

- **Your code is safe.** Each session works on its own copy of your project, on its own branch. Your own files are never touched.
- **Undo anything.** Roll back to any earlier turn.
- **Everything beside the chat:** the changes, your files, a terminal, and a browser where the agent can open your app and show you screenshots.
- **Plan first** if you like: the agent proposes a plan and waits for your OK.

### Run many agents at once

Put Claude Code on one task and Codex on another, across as many projects as you like. Ask a second agent to review the first one's work, or hand a session to another agent when one hits its usage limit.

- **One inbox** for everything that needs you: questions, approvals, finished pull requests.
- **An orchestrator** you can ask about all your projects at once: "What's going on?", "Fix the login bug in the shop."
- **A project manager for each project** that sorts issues, starts sessions, keeps an eye on them and checks with you when it's unsure.

### Put routine work on autopilot

**Automations** run in the background on a schedule or when something happens: a weekly security check, dependency updates, a design review, issue triage. Each is a short Markdown file you can change or write yourself. All of them start switched off.

### Let a software factory build from your issues

Switch on the **software factory** for a GitHub project, and the issues you (or people you trust) file become pull requests. Agents reproduce and fix bugs, plan and build features, and update docs. A second agent reviews the work before it reaches you, and every pull request comes with test results and screenshots. You merge, or let the factory merge when every check passes.

A **dark factory** goes one step further: you describe your vision for the app, and a scout regularly reviews the app against it and files the work that's missing. You set the direction, the budget and the no-go areas, then step away.

Both factories are **experimental**: try them on a test repository first, and read [the factory guide](docs/software-factory.md) before you start.

![The factory panel: live pipelines, the agent pool and today's budget](docs/images/factory-panel.png)

### And the rest

- **GitHub built in:** issues, pull requests, checks and reviews, without leaving CodeDen.
- **Costs at a glance:** tokens and spend per provider, model and project, with budgets and alerts.
- **Your agents' setup in one editor:** memory files, skills, MCP servers and hooks for every provider.
- **Images and voice:** any agent can generate images; dictate instead of typing, and hear replies read aloud.
- **From your phone:** turn on network access, scan a QR code, and answer your agents from your phone or tablet.

## Works with the agents you already use

CodeDen runs your agents with the logins you already have, subscriptions included. Mix and match: each session picks its own agent and model, and the factory can build with one and review with another.

| Agent | What you need |
|---|---|
| [Claude Code](https://docs.claude.com/en/docs/claude-code) | `claude`, signed in with a Claude plan or an API key |
| [Codex](https://developers.openai.com/codex/cli) | `codex`, signed in with ChatGPT or an API key |
| [OpenCode](https://opencode.ai) | `opencode` 2.2+, including models that run on your own machine |
| [Cursor](https://cursor.com/docs/cli/overview) | The Cursor CLI (`agent`), signed in |
| [Gemini CLI](https://geminicli.com) | `gemini` 0.68+, signed in with Google |

## Private and safe by default

- **Everything stays on your computer.** Your code and conversations never leave it, except your agents talking to their own providers.
- **Only you can reach it.** CodeDen listens on your own machine only, and every request needs a key unique to your install. Phone access is opt-in and password protected.
- **Risky actions ask first.** Agents edit and run ordinary commands freely in their own copy of the code. Anything risky, like force-pushing or touching files outside the project, waits for your approval.
- **No stored logins.** CodeDen uses your agents' and GitHub's own sign-ins.

The full picture is in [Security](docs/security.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## FAQ

**Do I need API keys?** No. CodeDen uses your agents' own logins, including Claude, ChatGPT, Cursor and Google plans. Check your provider's terms for unattended use, such as the factories.

**Will it mess up my code?** No. Agents work on their own copies of your project, on their own branches.

**Does it work without GitHub?** Yes. Sessions and automations work on any folder. Issues, pull requests and the factories need GitHub.

**What if I close the terminal?** Agents in the middle of a task keep going, and `npx codeden` picks up where you left off. `npx codeden stop` stops everything. `npx codeden doctor` checks your setup.

**How do I update?** CodeDen tells you when a new version is out and updates with one click.

## Documentation

| Guide | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, setup, your first project and session |
| [The desktop app](docs/desktop.md) | Install, notifications and updates |
| [Orchestration](docs/orchestration.md) | The orchestrator, project managers and sessions |
| [Workbench](docs/workbench.md) | Changes, undo, forks, hand-offs, files, terminal and browser |
| [GitHub](docs/github.md) | Issues, pull requests, checks and reviews |
| [Automations](docs/automations.md) | Background jobs and writing your own |
| [The software factory and the dark factory](docs/software-factory.md) | Modes, settings, the scout, the vision and the stop button |
| [How the factory loop works](docs/factory-loop.md) | What the factory does, step by step |
| [Agent configuration](docs/agent-config.md) | Memory, skills, subagents, MCP servers and hooks |
| [Voice and images](docs/voice-and-images.md) | Dictation, read-aloud and image generation |
| [Usage and costs](docs/usage-and-costs.md) | Reports, budgets and rate limits |
| [Phones, tablets and network access](docs/remote-access.md) | Using CodeDen from your phone |
| [Security](docs/security.md) | The security model in detail |
| [Troubleshooting](docs/troubleshooting.md) | `doctor`, logs and common problems |
| [Reference](docs/reference.md) | Settings, data folder, command-line options and updates |
| [Architecture](docs/architecture.md) | How CodeDen is built |

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get set up, and [CHANGELOG.md](CHANGELOG.md) for what's new.

## License

[MIT](LICENSE) © 2026 Leon van Zyl
