# CodeDen

**CodeDen is a desktop and browser app for running AI coding agents side by side.**

Ask Codex to fix a checkout bug while Claude Code checks the product page for accessibility. Review the code changes beside each conversation and handle questions from all your projects in one inbox.

You choose how much to hand off. Work directly with one agent, have a second agent review its changes, or let a team take GitHub issues through testing and review. CodeDen can even look for improvements based on goals you set.

[Download the desktop app](https://github.com/leonvanzyl/codeden/releases/latest) · [Website](https://www.codeden.app) · [npm](https://www.npmjs.com/package/codeden) · [Getting started](docs/getting-started.md)

> **Community-enhanced fork:** [c0d3x27/codeden](https://github.com/c0d3x27/codeden) preserves its portable improvements and contributions to upstream, including [#672](https://github.com/leonvanzyl/codeden/pull/672), [#705](https://github.com/leonvanzyl/codeden/pull/705), and [#706](https://github.com/leonvanzyl/codeden/pull/706). This fork is built from source; `npx codeden` installs the official upstream release.

![CodeDen showing a product page accessibility review, with before and after screenshots beside the changes to the page’s colors](docs/images/session.png)

## Install CodeDen

The desktop and browser versions share your projects and sessions. Pick either one.

- **Desktop** — [Download CodeDen](https://github.com/leonvanzyl/codeden/releases/latest) for Windows, macOS or Linux and follow the [installation steps](docs/desktop.md#install). The app includes Node.js.
- **Browser** — Install [Node.js 24.5.0 or newer](https://nodejs.org/) and run this command in a terminal.

```sh
npx codeden
```

### Start your first task

1. **Check your tools.** The setup checklist helps you install [Git](https://git-scm.com/) and sign in to at least one coding agent.
2. **Add a project.** Click **+** beside **Projects** and choose **Local folder** or **Clone from GitHub**.
3. **Pick an agent** in **New session** and send a request. Try *“Give me a tour of this project and show me how to run the tests. Leave the files as they are.”*

CodeDen works with **Claude Code, Codex, OpenCode, Cursor CLI and Antigravity CLI**. It uses your [local setup](docs/getting-started.md#1-check-the-requirements), including existing subscriptions where supported. You don't need a CodeDen account.

## How the software factory loop works

A **software factory** turns GitHub issues into pull requests. Say you file a bug because the cart sometimes shows the wrong total after a shopper changes the quantity.

1. **Assign the issue.** CodeDen checks who filed it and assigns the bug to an available agent. By default, it only accepts issues from trusted authors.
2. **Reproduce and fix it.** The agent writes a test that catches the wrong total, fixes the code and runs the test again.
3. **Review and revise.** The agent opens a pull request with test results and screenshots for interface changes. A second agent can review it. The first agent gets another pass to fix problems.
4. **Merge the change.** Once the required checks pass, you merge it or let CodeDen handle eligible changes with **auto-merge**. If retries run out, CodeDen flags the task for you.

The loop repeats as issues arrive. For a feature, the agent writes a plan first. For documentation, it goes straight to editing. The board shows every task and where you're needed.

![CodeDen Factory board for a sample store, with tasks moving from intake through building, review and the merge queue to merged](docs/images/factory-board.png)

## How a dark factory finds work

A **dark factory** can find work on its own. It starts with your project vision, which might include a goal like this one.

> Customers should be able to complete checkout without a mouse.

A **scout** periodically compares the app with your vision and asks agents to inspect specific areas. If an agent finds that pressing Tab leaves shoppers stuck in the cart, the scout can file a GitHub issue. The same factory loop takes it from there.

The project manager uses your vision to answer routine questions and records its decisions. You still choose whether to enable auto-merge. Changes to protected files always need human review.

### Try a factory

Both modes are **experimental**. Start with a test repository.

1. Sign in to the [GitHub CLI](https://cli.github.com/) with `gh auth login` and open your GitHub project in CodeDen.
2. Write the project's goals under **Vision**. Both modes need this before they can start.
3. In the project header, choose **Software factory** or **Dark factory**. Set a daily budget, limit how many agents work at once and choose which files to protect.

Projects start in **Assisted** mode. Once a factory is running, you can stop it with the **Kill switch**.

[Set up a factory](docs/software-factory.md) · [Follow the loop step by step](docs/factory-loop.md)

## Where the work happens

The CodeDen server coordinates your agents and keeps their history on your computer by default. You can free up disk space after a task and still see why a change was made.

- A **session** is the record of a task, including the conversation, decisions and results.
- A **workspace** holds the files the agent edits. By default, each local coding task gets a separate branch and folder (a Git worktree), so agents can work in parallel without switching your branch.
- A **runner** is where the agent uses its tools. By default, that's your computer. For GitHub projects, a session can have its own Docker container or an Upstash Box in the cloud.
- An **identity** is the account the agent uses. For example, you can use your subscription for a personal Codex task and keep separate credentials for the factory.

CodeDen can clean up idle workspaces and pause unused runners. In **Settings → Storage & runners**, pin work you want to keep or back up an eligible Box before deleting it. You can restore the code on a fresh Box later.

Each cloud task gets its own Box by default. For a project you trust, you can reuse private Boxes. Sign in to Codex on the Box once. After you archive a clean task, CodeDen can save a backup, clear the checkout and pause the Box. The next compatible task starts with a fresh checkout. Other files and the login can stay on that disk.

The factory uses separate server credentials. You can give trusted builds their own pool. Scouts, reviewers and untrusted work stay on dedicated Boxes.

To keep the factory running when you close the desktop, start [a self-hosted server](docs/workspace-lifecycle.md#operating-a-server) with `codeden serve`. You can connect from another device after you enable network access.

[Workspace cleanup, backups and sign-in](docs/workspace-lifecycle.md) · [Architecture](docs/architecture.md) · [Security](docs/security.md)

## Explore CodeDen

- [Review changes, undo edits and hand work to another agent](docs/workbench.md)
- [Coordinate projects with the orchestrator and project managers](docs/orchestration.md)
- [Schedule automations](docs/automations.md) · [Connect GitHub](docs/github.md) · [Configure agents](docs/agent-config.md)
- [Track usage and costs](docs/usage-and-costs.md) · [Use voice and images](docs/voice-and-images.md) · [Connect your phone](docs/remote-access.md) · [Get phone notifications](docs/phone-notifications.md)
- [Troubleshooting](docs/troubleshooting.md) · [Commands and settings](docs/reference.md) · [Report a security issue](SECURITY.md)

## Contributing

Bug reports, ideas and pull requests are welcome. See the [contributing guide](CONTRIBUTING.md) and [changelog](CHANGELOG.md).

[MIT license](LICENSE) © 2026 Leon van Zyl
