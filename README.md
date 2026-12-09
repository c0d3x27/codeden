<div align="center">

# CodeDen

**The agentic coding tool that grows with you.**

Start with one agent session. Run many at once, across agents and projects. When you're ready, hand the work to a software factory, or let a dark factory find the work and do it on its own while you step away.

[![Website](https://img.shields.io/badge/website-codeden.app-e8a33d)](https://www.codeden.app)
[![npm](https://img.shields.io/npm/v/codeden?color=e8a33d&label=npm)](https://www.npmjs.com/package/codeden)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 24+](https://img.shields.io/badge/node-%3E%3D24-339933)
![Windows, macOS, Linux](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-555)

</div>

> **Community-enhanced fork:** [c0d3x27/codeden](https://github.com/c0d3x27/codeden) preserves its portable improvements and contributions to upstream, including [#672](https://github.com/leonvanzyl/codeden/pull/672), [#705](https://github.com/leonvanzyl/codeden/pull/705), and [#706](https://github.com/leonvanzyl/codeden/pull/706). This fork is built from source; `npx codeden` installs the official upstream release.

![A CodeDen session: the conversation on the left, the agent's changes on the right](docs/images/session.png)

## Start in one line

```sh
npx codeden
```

CodeDen runs on your computer with the coding agent of your choice, using the logins you already have. No account, no API keys, no cloud service, no tracking.

Prefer a regular app? **[Download the desktop app](https://github.com/leonvanzyl/codeden/releases/latest)** for Windows, macOS or Linux. It's the same CodeDen in its own window, it updates itself, and it doesn't need Node.js.

**You need:** [Node.js 24+](https://nodejs.org) (not for the desktop app), [git](https://git-scm.com), and at least one coding agent signed in. The first screen checks everything and offers a one-click fix for anything missing. The [Getting started guide](docs/getting-started.md) walks through it.

## From one session to a dark factory

You don't have to decide how big to go up front. Start with one agent, and move up a level when you're ready. At every level you can see what each agent is doing, what it changed and what it cost.

### 1. One agent session

Open a project, start a **session** and say what you want built. You watch the agent work and see every file it changes, turn by turn.

- **Your code is safe.** Each session works on its own copy of your project, on its own branch. Your own files are never touched.
- **Undo anything.** Roll back to any earlier turn.
- **Everything beside the chat:** the changes, your files, a terminal, and a browser where the agent can open your app and show you screenshots.
- **Plan first** if you like: the agent proposes a plan and waits for your OK.

### 2. Many sessions, one place

Run as many sessions as you like, side by side, with different agents on different projects. Put Claude Code on one task and Codex on another, ask a second agent to review the first one's work, or hand a session to another agent when one hits its usage limit.

- **One inbox** for everything that needs you: questions, approvals and finished work to review.
- **A project manager for each project** that sorts incoming work, starts sessions, keeps an eye on them and checks with you when it's unsure.
- **An orchestrator** you can ask about all your projects at once: "What's going on?", "Fix the login bug in the shop."
- **Automations** that run in the background on a schedule or when something happens: a weekly security check, dependency updates, a design review. Each is a short Markdown file you can change or write yourself, and all of them start switched off.

### 3. A software factory

You describe the work; a team of agents does it. Each task is sorted into a bug, a feature or a docs change and goes through its own pipeline: bugs are reproduced with a failing test and fixed, features are planned and built to a spec with tests, and docs are written and checked. A second agent, usually on a different provider, reviews every change before it reaches you, and each one arrives as a pull request with its test results and screenshots. You merge, or let the factory merge once every check passes.

You stay in charge of the limits: a daily budget, how many agents work at once, who can hand it work, and the areas agents must never touch. It pauses itself after repeated failures, and one click stops everything.

### 4. A dark factory

A dark factory doesn't wait to be told what to do. You write down your vision for the app, and a scout regularly reviews the app against it, finds what's missing or broken, and hands that to the factory, which builds it. The agents do everything; you set the direction and the limits, then step away. Reviewers note the rules of your codebase as they go, so later agents get them right the first time.

Both factory levels are **experimental**: try them on a test repository first, and read [the factory guide](docs/software-factory.md) before you start.

![The factory panel: live pipelines, the agent pool and today's budget](docs/images/factory-panel.png)

## Bring the agent you prefer

Use whichever coding agent and provider you like, with the logins you already have, subscriptions included. Mix and match: each session picks its own agent and model, and the factory can build with one and review with another. Support for more providers keeps growing; today CodeDen works with:

| Agent | What you need |
|---|---|
| [Claude Code](https://docs.claude.com/en/docs/claude-code) | `claude`, signed in with a Claude plan or an API key |
| [Codex](https://developers.openai.com/codex/cli) | `codex`, signed in with ChatGPT or an API key |
| [OpenCode](https://opencode.ai) | `opencode` 2.2+, including models that run on your own machine |
| [Cursor](https://cursor.com/docs/cli/overview) | The Cursor CLI (`agent`), signed in |
| [Gemini CLI](https://geminicli.com) | `gemini` 0.68+, signed in with Google |

## Also built in

- **Costs at a glance:** tokens and spend per provider, model and project, with budgets and alerts.
- **Your agents' setup in one editor:** memory files, skills, MCP servers and hooks for every provider.
- **Issues and pull requests:** review, merge and follow checks without leaving CodeDen.
- **System usage:** your computer's CPU, memory and GPU load beside your sessions.
- **Images and voice:** any agent can generate images; dictate instead of typing, and hear replies read aloud.
- **From your phone:** turn on network access, scan a QR code, and answer your agents from your phone or tablet.

## Private and safe by default

- **Everything stays on your computer.** Your code and conversations never leave it, except your agents talking to their own providers.
- **Only you can reach it.** CodeDen listens on your own machine only, and every request needs a key unique to your install. Phone access is opt-in and password protected.
- **Risky actions ask first.** Agents edit and run ordinary commands freely in their own copy of the code. Anything risky, like force-pushing or touching files outside the project, waits for your approval.
- **No stored logins.** CodeDen uses your agents' own sign-ins.

The full picture is in [Security](docs/security.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## FAQ

**Do I need API keys?** No. CodeDen uses your agents' own logins, including Claude, ChatGPT, Cursor and Google plans. Check your provider's terms for unattended use, such as the factories.

**Will it mess up my code?** No. Agents work on their own copies of your project, on their own branches.

**Where does my code need to live?** Sessions, project managers, the orchestrator and automations work on any folder on your computer. The factories need a hosted repository for their issues and pull requests; today that's GitHub.

**What if I close the terminal?** Agents in the middle of a task keep going, and `npx codeden` picks up where you left off. `npx codeden stop` stops everything. `npx codeden doctor` checks your setup.

**How do I update?** CodeDen tells you when a new version is out and updates with one click.

## Documentation

| Guide | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, setup, your first project and session |
| [The desktop app](docs/desktop.md) | Install, notifications and updates |
| [Orchestration](docs/orchestration.md) | The orchestrator, project managers and sessions |
| [Workbench](docs/workbench.md) | Changes, undo, forks, hand-offs, files, terminal and browser |
| [The software factory and the dark factory](docs/software-factory.md) | Modes, settings, the scout, the vision and the stop button |
| [How the factory loop works](docs/factory-loop.md) | What the factory does, step by step |
| [Automations](docs/automations.md) | Background jobs and writing your own |
| [GitHub](docs/github.md) | Issues, pull requests, checks and reviews |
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
