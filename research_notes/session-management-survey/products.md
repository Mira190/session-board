# Products for managing multiple AI coding agent sessions: survey, follow-up and one source teardown (state as of 2026-11-22)

Method note: facts below were collected 2026-11-22. GitHub numbers are from repo pages fetched that day (rounded as GitHub shows them). Many comparison articles in this space are written by vendors about their competitors (Nimbalyst, Paradev/Superset, Cloudroom, cmux, agentproto); such claims are marked "vendor-authored". The GitHub API was not available in this session, so latest-release dates and last-commit dates could mostly not be read.

## 1. What are the notable products?

### Takeaway
The field has four shapes: (a) terminal multiplexer TUIs over tmux/PTY (Claude Squad, Agent of Empires, Agent Deck, ccmanager, Herdr, workmux, dmux), (b) desktop "workspace-per-worktree" apps (Conductor, Paradev ex-Superset, Emdash, Nimbalyst ex-Crystal, Orca, Cloudroom, cmux, T3 Code, Sculptor), (c) kanban boards (Vibe Kanban, Cline Kanban, Nimbalyst's board), and (d) remote/mobile relays (Happy, Omnara, Paseo). By November 2026 the category has consolidated hard: Conductor was acquired by Meta, Bloop (Vibe Kanban) and Terragon shut down, Crystal and Opcode are dead or deprecated, and Omnara pivoted.

### Cited Findings

#### Terminal-first (tmux / PTY)

- **Claude Squad** (smtg-ai/claude-squad): Go TUI; one tmux session per agent plus one git worktree/branch per session; AGPL-3.0; 8.8k stars, 15 open issues, 39 open PRs on 2026-11-22; supports Claude Code (default), Codex, Gemini, Aider, also names OpenCode and Amp, any CLI via `-p`; requires tmux and `gh`; `-y` auto-accept flagged experimental; README FAQ covers a "failed to start new session" timeout, fixed by updating the underlying agent CLI — [GitHub](https://github.com/smtg-ai/claude-squad)
- Claude Squad star history: ~6.2k on 2026-03-06, 8,565 in Oct 2026 — [Zenn, maedana](https://zenn.dev/maedana/articles/claude-code-multi-session-tools-comparison?locale=en); [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- Claude Squad weaknesses per a competitor comparison (vendor-authored, July 2026): no API, "caps at 2–5 agents", stops at screen lock, supervision level "L0" (human looks at each pane) — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- Claude Squad has no native Windows build (WSL only) — [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- A fork, Loom, split from claude-squad at v1.0.17 (April 2026) and "diverged substantially" — [search result citing aidan-bailey/loom README](https://raw.githubusercontent.com/aidan-bailey/loom/HEAD/README.md)
- **Agent of Empires (aoe)** (njbrake/agent-of-empires): Rust; one tmux session per agent, so agents survive TUI close / SSH drop; optional git worktrees, multi-repo workspaces, sandboxing via Docker/Podman/Apple Containers; TUI + CLI + web dashboard (`aoe serve`) with a phone-specific structured view + HTTP API; MIT; 4.7k stars, 283 open issues, 57 open PRs, 3,379 commits; agents: Claude Code, OpenCode, Mistral Vibe, Codex CLI, Gemini CLI, Pi, Copilot CLI, Factory Droid; Linux/macOS only (Windows via WSL2) — [GitHub](https://github.com/njbrake/agent-of-empires)
- **Agent Deck** (asheshgoplani/agent-deck): Go/Bubble Tea TUI over tmux; MIT; 1.3k stars, 6 open issues, 4,663 commits; agents: Claude Code, Codex, Gemini CLI, Antigravity CLI, OpenCode; session states working / waiting / done; groups, forking, MCP and skills managers, worktrees, optional Docker sandbox, cost dashboard, a "conductor"/"watchers" feature for supervising a fleet, web UI via `agent-deck web`; macOS, Linux, Windows via WSL — [GitHub](https://github.com/asheshgoplani/agent-deck)
- Agent Deck detects status by polling the tmux pane, with user-definable detection patterns in config.toml; it has to set tmux `extended-keys-format csi-u` so Shift+Enter reaches Claude Code — [Agent Deck troubleshooting doc](https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/skills/agent-deck/references/troubleshooting.md)
- **ccmanager** (kbwo/ccmanager): TypeScript TUI; explicitly no tmux, uses its own PTY session management; one worktree per session with create/merge/delete, multi-project mode; per-agent configurable state-detection strategies with states Idle / Busy / Waiting; "status hooks" run a user command on state change; experimental auto-approval using Claude Haiku; MIT; 1.3k stars, 788 commits; agents: Claude Code, Gemini CLI, Codex CLI, Cursor Agent, Copilot CLI, Cline CLI, OpenCode, Kimi, MiniMax Code, Grok Build. Limitation: session restore re-runs the command but restores neither terminal output nor conversation — [GitHub](https://github.com/kbwo/ccmanager)
- **Herdr**: single Rust binary, Apache-2.0, terminal multiplexer with a background server; marks each pane working / blocked / idle; agents can drive it through a CLI and socket API; no hosted cloud, no per-agent sandbox; "over 42,000 GitHub stars" (Oct 2026, not independently checked) — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents); [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- Smaller tmux tools as of 2026-03-06: workmux (~877 stars, Rust, tmux/kitty/WezTerm/Zellij, manages worktrees), dmux (~965 stars, Node), TmuxCC (~51 stars), crmux (monitor only) — [Zenn, maedana](https://zenn.dev/maedana/articles/claude-code-multi-session-tools-comparison?locale=en)
- **Claude Code Agent Farm**: Python batch runner, MIT, Claude Code only, tmux + lock files, 20+ instances on lint/type-fix queues with a watchdog that restarts stalled agents — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)

#### Desktop workspace apps

- **Conductor** (conductor.build): proprietary macOS-only app; one git-worktree workspace per task with diff viewer and PR flow; Claude Code, Codex, Cursor (and OpenCode per one source); free local tier, $50/mo Pro for cloud workspaces, iOS app listed. **Acquired by Meta, confirmed by founder Charlie Holtz on 2026-11-04**; new sign-ups and downloads closed; Conductor Cloud read-only 2026-11-13 and shut down 2026-11-20 with cloud data deletion; local app gets new models and critical fixes until early 2027; team joins Meta Superintelligence Labs — [SiliconANGLE](https://siliconangle.com/2026/11/04/meta-acquires-ai-coding-startup-conductor-whose-app-runs-several-coding-agents-at-once/); [InfoWorld](https://www.infoworld.com/article/4245065/meta-acquires-conductor-as-ai-coding-shifts-toward-multi-agent-development.html); [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **Paradev (called Superset until October 2026)**: desktop app (macOS; experimental Linux AppImage; no Windows) + CLI + iPhone/iPad/Android apps; each workspace gets its own worktree, branch, terminals and ports; **status comes from lifecycle hooks installed into each agent's config**; 20+ CLI agents (Claude Code, Codex, OpenCode, Gemini CLI, Cursor Agent, Copilot, Amp, Kiro, Devin); does not proxy model calls; cloud workspaces plus "Bring Your Own Cloud" on your own Linux server; iPhone Lock Screen Live Activity for agents that need you; mobile remote access requires Pro. Self-declared limits: status only works for agents launched through Paradev, some agents report only completion, worktrees neither sandbox processes nor prevent merge conflicts — [Paradev compare page, updated 2026-11-15](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- Superset pricing and footprint (Oct 2026): Pro $20/user/mo; Electron, 391 MB download, 1.4 GB installed; cannot import existing Claude Code or Codex chats — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- Licence conflict: Paradev's own page says MIT open source — [Paradev](https://paradev.com/compare/manage-multiple-coding-agent-sessions); contradicted by sources describing Superset as Elastic License 2.0, source-available — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents); [search summary of Morph comparison](https://www.morphllm.com/comparisons/superset-vs-conductor-vs-emdash)
- **Emdash** (generalaction/emdash): Apache-2.0, free, macOS/Windows/Linux; 22+ agents per one source and 34 CLI agents per a later one; SSH remote development; built-in issue-tracker integration (Linear, Jira) — [search summary of Morph comparison](https://www.morphllm.com/comparisons/superset-vs-conductor-vs-emdash); [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **Crystal → Nimbalyst**: Crystal (stravu) was deprecated in February 2026 and replaced by Nimbalyst — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- **Nimbalyst**: macOS, Windows (native, no WSL integration), Linux, plus iOS companion (session list, detail, notifications; no Android mentioned); Claude Code and Codex side by side, OpenCode, Gemini CLI in alpha; session kanban with phases backlog / planning / implementing / validating / complete; optional one-click worktree per session; files-edited sidebar and inline diffs; free for individuals, MIT for individual-use features; Teams $20/user/mo, free in beta — [Nimbalyst blog (vendor-authored)](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/); [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **cmux** (manaflow): native macOS terminal built on libghostty, GPL-3.0-or-later, free; sidebar showing branch, PR status, ports per workspace and "notification rings"; works with Claude Code, Codex, OpenCode; does not manage worktrees; ~4.3k stars on 2026-03-06; iOS beta; Pro $50/mo for cloud VMs in early access, where a reviewer found typing lag — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions); [Zenn, maedana](https://zenn.dev/maedana/articles/claude-code-multi-session-tools-comparison?locale=en); [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **Orca**: MIT, macOS/Windows/Linux/iOS/Android; Codex, Claude Code, OpenCode, Pi each in its own worktree; diff annotations sent back to the agent; SSH worktrees for remote agents; list view, no kanban — [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- **T3 Code**: free, MIT; controls 6 providers (Claude Code, Codex, Cursor, Grok, OpenCode, Antigravity); Windows, iOS and Android apps; no hosted cloud, "T3 Connect" tunnels to your own machine — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **Cloudroom**: Apache-2.0 desktop app with self-hostable core; local threads on 9 harnesses, cloud threads on 7 (Claude Code, Codex, Pi, OpenCode, fx, Hermes, Devin), each cloud thread in its own sandbox with its own branch; "Teleport" moves Claude Code/Codex/Pi/OpenCode threads between local and cloud keeping history; uses the user's own subscriptions; Free (3,000 cloud credits / 30 days), Pro $50/mo, Ultra $500/mo; phone access via web app — [Cloudroom blog (vendor-authored)](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **Sculptor** (Imbue): desktop app running each agent in its own container; Imbue's page calls it free, open source, MIT; described as a research preview for Mac and Linux; runs Claude Code, Pi and other agents; user pays model tokens — [search summary of imbue.com/product/sculptor and AlphaSignal](https://imbue.com/product/sculptor)
- **Opcode (formerly Claudia)**: MIT GUI for Claude Code only (session history/resume, custom agents, MCP management, usage analytics, checkpoints); no commits since October 2025; "no longer actively developed" — [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/); [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)

#### Kanban boards

- **Vibe Kanban** (BloopAI): Rust backend + web UI run with `npx vibe-kanban`, manages worktrees; ~22.5k stars on 2026-03-06; launched June 2025 — [Zenn, maedana](https://zenn.dev/maedana/articles/claude-code-multi-session-tools-comparison?locale=en); [Vibe Kanban shutdown post](https://vibekanban.com/blog/shutdown)
- **Cline Kanban** (cline/kanban): research preview launched around 2026-03-26; browser board started with `npx kanban` or `cline --kanban`; each card gets its own worktree and terminal; trashing a card removes the worktree; cards show the agent's latest message or tool call; diff review with inline comments, Commit / Open PR; agents: Cline, Claude Code, Codex, OpenCode; Apache-2.0; uses experimental features that bypass permissions and runtime hooks — [Cline docs](https://docs.cline.bot/kanban/overview); [TestingCatalog](https://www.testingcatalog.com/cline-debuts-kanban-for-local-parallel-cli-coding-agents/)

#### Remote / mobile relays

- **Happy** (slopus/happy): MIT; 24.8k stars, 691 open issues, 448 PRs, 5,108 commits; the `happy` CLI wraps Claude Code and Codex so the session can be continued from a phone; happy-server relays encrypted sync; happy-push-server (Cloudflare Worker) sends APNs/FCM pushes; native iOS (Swift) and Android (Kotlin) apps, web, and a newer desktop app on its own "happy-agent" runtime; supports Claude, Codex, Grok, Gemini (via Antigravity), and OpenCode or any ACP agent as a harness; multiplayer sessions; no separate bill. The original CLI covers only Claude Code and Codex; multi-model needs the desktop app — [GitHub](https://github.com/slopus/happy)
- A fork called Happier ("Claude Codex OpenCode") exists as a separate App Store app — [App Store listing](https://apps.apple.com/gb/app/id6758554297)
- **Omnara** (YC S25): the Apache-2.0 repo was archived 2026-02-02; README says the team moved to a new voice-first coding agent platform at omnara.com built on the Claude Agent SDK; originally wrapped the Claude Code CLI and synced terminal/web/mobile — [GitHub](https://github.com/omnara-ai/omnara); [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- **Paseo**: local daemon owns agent processes, with desktop, web, CLI, iOS and Android clients, QR pairing, voice control, schedules, opt-in MCP server; AGPL-3.0; 10.3k stars on 2026-07-13; one-person company; agents: Claude Code, Codex, Copilot, OpenCode, Pi, ACP agents. A reviewer measured $0.29 for a one-word test prompt because the default model was Opus — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk). Licence conflict: Apache-2.0 "per its site" — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- **CloudCLI / claudecodeui** (siteboon): self-hosted web UI for Claude Code and Codex plus a hosted cloud option — [GitHub](https://github.com/siteboon/claudecodeui)

#### Hook-based observability

- **disler/claude-code-hooks-multi-agent-observability**: 1.6k stars, 16 commits; pipeline is Claude hook scripts (Python via uv) → HTTP POST → Bun server → SQLite (WAL) → WebSocket → Vue 3 client; 12 hook events (PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, Notification, UserPromptSubmit, Stop, SubagentStop, SubagentStart, PreCompact, SessionStart, SessionEnd); Claude Code only; observe-only (no start/stop/steer from the dashboard, though hooks can block commands); `.claude` directory must be copied into every project; no auth; client shows last 100 events by default — [GitHub](https://github.com/disler/claude-code-hooks-multi-agent-observability)

#### Cloud background-agent orchestrators

- **Terragon**: "remote background agent orchestrator for running Claude Code, Codex and other coding CLIs in the cloud"; the terragon-oss README carries a notice dated 2026-01-16 that the code is a snapshot at shutdown, provided as-is; ~240 stars — [third-party mirror of terragon-oss](https://relatedrepos.com/gh/terragon-labs/terragon-oss)

#### First-party tools that now compete directly

- Claude Code `claude agents` view lists background sessions with states Working / Needs input / Idle / Completed / Failed; sessions start with `claude --bg` or `/bg`; dispatched sessions get worktrees under `.claude/worktrees/`; Claude only — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- Claude Code desktop app was redesigned for parallel work on 2026-04-14; Claude models only; cloud sessions run on Anthropic infrastructure. The Codex app (ChatGPT desktop) runs parallel Codex chats locally and in OpenAI's containers; Codex only — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- VS Code's sessions list (since the January 2026 release) runs Claude Code, Codex and Copilot agents side by side, but hides other apps' sessions by default and some features do not apply to Codex — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)

### Inferences
- Stars rank roughly: Herdr (~42k, unverified) > Happy (24.8k) > Vibe Kanban (22.5k in March, now ownerless) > Paseo (10.3k in July) > Claude Squad (8.8k) > Agent of Empires (4.7k) > hooks observability (1.6k) > Agent Deck / ccmanager (1.3k each). The most-starred survivors are the remote/mobile relay and the plain multiplexer, not the worktree-workspace apps.
- Issue backlog is a maturity signal: Happy (691 open) and Agent of Empires (283 open) have large backlogs relative to team size; Claude Squad (15) and Agent Deck (6) are small.
- For a solo developer in late November 2026, Conductor is no longer adoptable (downloads closed), which removes what most 2026 comparisons had ranked as the default Mac choice.

### Gaps
- Latest release dates and last-commit dates for almost every repo: GitHub pages returned no release data and the API was blocked in this session.
- Emdash, Orca, Herdr, T3 Code, Cloudroom, Sculptor and Terragon were characterised only through secondary or vendor sources; their repos were not read directly. Herdr's 42k stars is a single unverified claim.
- Paradev/Superset licence (MIT vs ELv2) and Paseo licence (AGPL-3.0 vs Apache-2.0) are unresolved conflicts.
- The Terragon notice was read through a third-party mirror, not the official repo.
- No usable Hacker News or Reddit threads were retrieved for individual products; user-complaint evidence is thin and mostly from blogs and READMEs.

## 2. Which are truly cross-vendor AND cross-runtime? Does anything unify cloud and local sessions in one view?

### Takeaway
No product was found that shows vendor-hosted cloud sessions (Claude Code on the web, Codex cloud) alongside local sessions from both vendors in one view. Cross-vendor tools reach "cloud" only by running the agent CLI in their own sandbox or on your own server; the vendors' own apps unify local and cloud but for a single vendor.

### Cited Findings
- A search for a unified view found no source confirming any native or third-party view combining Claude Code local, Claude Code cloud and Codex cloud sessions; the closest items were single-vendor or local-only — [Anthropic docs: Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web)
- Claude Desktop is reported to have a sessions hub with one sidebar filterable by Local or Cloud environment; Claude only; secondary source — [Crypto Briefing](https://cryptobriefing.com/claude-desktop-sessions-hub-local-cloud/)
- An issue on the Claude Code repo states that claude.ai does not show sessions running on the user's local machines and local installs do not show claude.ai sessions; may be outdated — [anthropics/claude-code #58039](https://github.com/anthropics/claude-code/issues/58039)
- Cloudroom is cross-vendor and cross-runtime in its own cloud: local threads on 9 harnesses, cloud threads on 7, and Teleport moves Claude Code/Codex threads between local and its cloud. These are Cloudroom sandboxes, not Anthropic's or OpenAI's cloud sessions — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- Paradev offers cloud workspaces and Bring Your Own Cloud for 20+ agents, but states that status works only for agents launched through Paradev — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- Conductor had cross-vendor cloud workspaces ($50/mo Pro); that cloud shut down 2026-11-20 — [SiliconANGLE](https://siliconangle.com/2026/11/04/meta-acquires-ai-coding-startup-conductor-whose-app-runs-several-coding-agents-at-once/)
- Cross-vendor with remote reach to your own machines only (no hosted cloud): Happy, Paseo, T3 Code (T3 Connect), Herdr (SSH), Orca (SSH worktrees), Emdash (SSH), Agent of Empires (web dashboard over your own host) — [Happy GitHub](https://github.com/slopus/happy); [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents); [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/); [AoE GitHub](https://github.com/njbrake/agent-of-empires)
- Superset cannot import existing Claude Code or Codex chats — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- Terragon was the cross-vendor cloud-only orchestrator and shut down by January 2026 — [terragon-oss mirror](https://relatedrepos.com/gh/terragon-labs/terragon-oss)

### Inferences
- Every third-party tool observes only the sessions it launched (its own tmux session, PTY, workspace or sandbox). Sessions started elsewhere, in a plain terminal, in the vendor desktop app, or in the vendor cloud, are invisible to it. Paradev says so explicitly; for the others it follows from the architecture.
- The unfilled position is a read-mostly aggregator that discovers sessions it did not launch: local Claude Code and Codex sessions, plus claude.ai/code and Codex cloud tasks. Whether vendor cloud sessions expose an API a third party could list is outside what this research established.
- Cloudroom is the nearest functional equivalent (both vendors, local and cloud, one list) but achieves it by replacing the vendor cloud rather than aggregating it.

### Gaps
- Whether Anthropic or OpenAI expose supported APIs for listing a user's cloud sessions was not researched here.
- Cloudroom's claims are vendor-authored and untested; its star count and maturity are unknown.
- Whether the vendor apps' session lists pick up CLI sessions started outside the app was not verified from primary docs.

## 3. Core abstraction and "needs attention" / notification model

### Takeaway
Abstractions split between the session/pane (tmux tools, relays), the worktree-backed workspace (desktop apps) and the task card (kanban tools). Attention models converge on three states, working / waiting-for-input / idle-or-done, but differ in how the state is obtained: terminal-screen pattern matching, agent lifecycle hooks, or owning the agent process through a wrapper or SDK.

### Cited Findings
- Session-per-tmux-session + worktree: Claude Squad — [GitHub](https://github.com/smtg-ai/claude-squad)
- Session states working / waiting / done from pane polling with custom patterns: Agent Deck — [GitHub](https://github.com/asheshgoplani/agent-deck); [troubleshooting doc](https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/skills/agent-deck/references/troubleshooting.md)
- Session-per-worktree over a PTY, states Idle / Busy / Waiting from per-agent detection strategies, with a user command fired on state change: ccmanager — [GitHub](https://github.com/kbwo/ccmanager)
- Pane states working / blocked / idle with a socket API: Herdr — [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- Workspace = worktree + branch + terminals + ports; status via lifecycle hooks written into each agent's config; mobile Live Activity for "agents that need you": Paradev — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- Terminal workspace with notification rings and a sidebar, no worktree management: cmux — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- Task card = worktree + terminal, card surface shows latest message or tool call: Cline Kanban — [Cline docs](https://docs.cline.bot/kanban/overview)
- Session card moving through backlog / planning / implementing / validating / complete, with iOS push when input is needed: Nimbalyst — [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/); [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- Wrapped session relayed to phone with APNs/FCM push: Happy — [GitHub](https://github.com/slopus/happy)
- Daemon-owned agent with permission relay to phone, confirmed working in a hands-on test on 2026-07-13: Paseo — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- Event stream (no session abstraction, no control): hooks observability dashboard, including PermissionRequest, Notification and Stop events — [GitHub](https://github.com/disler/claude-code-hooks-multi-agent-observability)
- Hook-written status files as an alternative to pane scraping: agent-manager launches sessions with a generated settings file whose hooks write working / waiting / finished / idle to a per-session file — [pkg.go.dev, YoanWai/agent-manager](https://pkg.go.dev/github.com/YoanWai/agent-manager@v0.14.1)
- First-party reference model: Claude Code agent view uses Working / Needs input / Idle / Completed / Failed — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- One reviewer's supervision scale: most cockpits are "L0" (human inspects each pane), watchdogs "L1", phone approval "L2", grader/verifier loops "L3", external policy gates "L4" — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)

### Inferences
- Three detection generations are visible: screen scraping (Claude Squad, Agent Deck, ccmanager), agent hooks (Paradev, agent-manager, disler's dashboard), and process ownership via SDK/ACP (Omnara's rebuild, Happy's harness, Paseo's daemon). Each step gains accuracy and loses the ability to see sessions the tool did not start.
- Hooks are the only mechanism here that can, in principle, report on sessions started outside the tool, because they are installed in the agent's own config rather than in the launcher. Paradev nonetheless limits status to sessions it launched.
- Nobody found treats "needs attention" as a ranked queue across sessions; it is a per-row badge plus, at best, a push notification.

### Gaps
- Agent of Empires' status-detection method is not described on its repo page.
- Conductor's, Emdash's and Vibe Kanban's internal status mechanisms were not established from primary sources.
- Notification specifics (desktop alerts, sounds, debounce) for most TUIs were not documented in what was read.

## 4. Recurring failure modes and complaints

### Takeaway
The documented problems are structural rather than tool-specific: screen-scraped state is unreliable, worktrees isolate files but not merges or processes, human review is the real throughput limit, and the tools themselves keep disappearing. Direct user complaints from issue trackers, HN and Reddit were mostly not retrievable, so this section leans on READMEs, design docs and blog reports.

### Cited Findings
- State detection: ccmux's architecture doc says pattern-based detection can miss prompts that scrolled off, and that Claude Code writes a permission-gated tool_use to the transcript only after the user resolves the prompt, so "waiting for permission" cannot be inferred from the transcript alone — [ccmux architecture doc](https://raw.githubusercontent.com/epilande/ccmux/main/docs/architecture.md)
- Hook-based status has gaps too: some agents report only completion, and status exists only for sessions the tool launched — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- tmux fragility: Agent Deck must reconfigure tmux key encoding for Shift+Enter to work in Claude Code; Agent of Empires' README attributes Claude Code screen flicker under tmux to an upstream Claude Code issue; Claude Squad documents a "failed to start new session" timeout tied to the agent CLI version — [Agent Deck troubleshooting](https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/skills/agent-deck/references/troubleshooting.md); [AoE README](https://raw.githubusercontent.com/njbrake/agent-of-empires/main/README.md); [Claude Squad GitHub](https://github.com/smtg-ai/claude-squad)
- tmux dependence excludes native Windows: Claude Squad, Agent of Empires and Agent Deck are WSL-only — [AoE GitHub](https://github.com/njbrake/agent-of-empires); [Agent Deck GitHub](https://github.com/asheshgoplani/agent-deck); [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- Workflow lock-in of worktree managers: the workflow becomes tool-centric, existing tmux sessions and panes are hard to reuse, and tool-driven merge and cleanup can clash with existing Git practice — [Zenn, maedana](https://zenn.dev/maedana/articles/claude-code-multi-session-tools-comparison?locale=en)
- Worktrees do not prevent merge conflicts or sandbox processes — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions); [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- Ten agents in separate worktrees produced three merge conflicts, all in one shared CLI file — [Bernstein blog](https://bernstein.readthedocs.io/en/latest/blog/ten-agents-one-release/)
- Conductor made it "dangerously easy" to spin up agents, ending in conflicting PRs; clean git merges can still be semantically broken — [DEV, helgesverre](https://dev.to/helgesverre/agentic-drift-its-hard-to-be-multiple-developers-at-once-4872)
- Review is the bottleneck: Simon Willison and Armin Ronacher are cited as limited by their own review capacity — [Pragmatic Engineer](https://blog.pragmaticengineer.com/new-trend-programming-by-kicking-off-parallel-ai-agents/); a four-agent experiment concluded the human was the bottleneck — [Towards AI](https://pub.towardsai.net/i-ran-4-claude-code-agents-in-parallel-the-bottleneck-was-me-f596bc7f393e)
- Without a coordination layer the human becomes the scheduler deciding merge order — [DEV, switchmandev](https://dev.to/switchmandev/i-tried-running-multiple-ai-coding-agents-on-one-repo-it-got-messy-fast-56d1)
- Token cost: Paseo's Opus default cost $0.29 for a one-word prompt in one test — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- Approval fatigue on phone-approval tools (Omnara) — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- Wrapper fragility: Omnara rebuilt on the Claude Agent SDK after its Claude Code CLI wrapper "became unmaintainable" — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- Session restore is shallow: ccmanager re-runs the command but restores neither output nor conversation — [ccmanager GitHub](https://github.com/kbwo/ccmanager)
- Heavy footprint and no history import: Superset is 1.4 GB installed and cannot import existing chats — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)
- Per-project setup burden and no auth for hook dashboards — [disler GitHub](https://github.com/disler/claude-code-hooks-multi-agent-observability)
- Safety trade-off: Cline Kanban relies on experimental features that bypass permissions — [Cline docs](https://docs.cline.bot/kanban/overview)
- Abandonment risk: advice to treat open-source agent tools as local tools you own, not SaaS, after the Vibe Kanban shutdown — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)

### Inferences
- The permission-prompt case is the hardest state to detect and the most valuable one to surface; the transcript cannot show it, the screen can miss it, and only the PermissionRequest/Notification hooks or process ownership report it reliably.
- A monitor-only tool avoids the two most-cited adoption objections (workflow lock-in, tmux/worktree imposition) at the cost of offering no isolation, which matches the "monitoring type" vs "management type" split in the Zenn comparison.

### Gaps
- No direct quotes from GitHub issues, Hacker News or Reddit (r/ClaudeAI, r/ClaudeCode, r/codex) were obtained; searches returned vendor blogs instead. Claims about state-detection inaccuracy in Claude Squad specifically are unverified.
- No quantitative data on worktree disk/setup overhead or on token cost of parallel sessions was found.
- Happy's 691 open issues were counted but not read; their content is unknown.

## 5. Which have shut down or pivoted, and why?

### Takeaway
At least six of the named products are gone, frozen or changed hands within about twelve months, and the stated reasons point the same way: free users, no business model, and first-party vendor apps absorbing the feature set.

### Cited Findings
- **Vibe Kanban / Bloop**: shutdown announced 2026-04-10 by Louis Knight-Webb. Stated reason: thousands of daily users but mostly free, and "we couldn't find a business model that we could get excited about." Remote services ran 30 more days, then a fully local architecture; kanban issues, comments, projects and organisations removed; refunds for the last 30 days; continues as community-maintained open source — [Vibe Kanban shutdown post](https://vibekanban.com/blog/shutdown)
- Since v0.1.44 (2026-04-24) opening a project shows "Project functionality has been retired" with an export button — [BloopAI/vibe-kanban releases](https://github.com/BloopAI/vibe-kanban/releases)
- **Conductor**: acquired by Meta, confirmed 2026-11-04; price undisclosed; sign-ups and downloads closed; cloud read-only 2026-11-13, shut down 2026-11-20; local app maintained until early 2027; Meta has not said what it will do with the technology — [SiliconANGLE](https://siliconangle.com/2026/11/04/meta-acquires-ai-coding-startup-conductor-whose-app-runs-several-coding-agents-at-once/); [The Register](https://theregister.com/ai-and-ml/2026/11/05/meta-brings-conductor-on-board-its-model-train/5307711)
- **Terragon**: shut down; open-sourced snapshot with a notice dated 2026-01-16, no maintenance promised. No stated reason found — [terragon-oss mirror](https://relatedrepos.com/gh/terragon-labs/terragon-oss)
- **Omnara**: repo archived 2026-02-02; pivoted to a hosted voice-first agent platform on the Claude Agent SDK; reported reason for the rebuild is that the CLI wrapper became unmaintainable; YC lists the company as active — [GitHub](https://github.com/omnara-ai/omnara); [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk); [YC](https://ycombinator.com/companies/omnara)
- **Crystal**: deprecated February 2026, succeeded by Nimbalyst from the same team — [DEV, agentiknet](https://dev.to/agentiknet/9-coding-agent-orchestrators-honestly-compared-dated-sourced-and-one-of-them-is-mine-3kpk)
- **Opcode / Claudia**: no commits since October 2025 — [Nimbalyst blog](https://nimbalyst.com/blog/best-session-managers-for-claude-code-and-codex/)
- **Superset**: renamed Paradev in October 2026; company still "Superset Inc."; no reason given on the page — [Paradev compare page](https://paradev.com/compare/manage-multiple-coding-agent-sessions)
- **Happy**: shifted from a phone relay for Claude Code into a multi-model desktop orchestrator with its own agent runtime and harness — [GitHub](https://github.com/slopus/happy)
- First-party pressure: Anthropic redesigned the Claude Code desktop app for parallel work on 2026-04-14, four days after the Bloop announcement, and both vendors now ship parallel-session apps bundled with their plans — [Cloudroom blog](https://www.cloudroom.dev/blog/best-apps-multiple-claude-code-codex-agents)

### Inferences
- Bloop's own explanation (free users, no model) plus the vendors bundling parallel-session UIs into existing subscriptions suggests a paid single-vendor or local-only orchestrator is not a viable business; survivors are either free open source run by individuals (Claude Squad, AoE, Agent Deck, ccmanager, Paseo) or selling compute (Cloudroom, Paradev cloud, cmux cloud VMs).
- The durable gap the vendors have no incentive to fill is cross-vendor aggregation, which is consistent with section 2.
- For a solo developer choosing a dependency, bus-factor and vendor-exit risk is as material as features: three of the most-recommended tools of early 2026 (Conductor, Vibe Kanban, Crystal) are not adoptable in their original form by November 2026.

### Gaps
- Terragon's reason for shutting down and the official wording were not found.
- Conductor's founder blog post was not read directly; details come from press coverage.
- Sculptor's current status after 2026 (active vs dormant) could not be confirmed from a dated primary source.
- Whether the Vibe Kanban community edition roadmap was ever published, and its current commit activity, is unknown.

---

## 6. Follow-up on six named tools (2026-11-22)

Research date: 2026-11-22. All facts below were read on that date unless noted.

Sources are primary: each project's README, LICENSE and docs fetched from `raw.githubusercontent.com`, the official docs sites (herdr.dev, onorca.dev), and the GitHub repo pages (star and issue counts as rendered that day). The GitHub API was blocked in this session, so last-commit and release dates could not be read; they are marked UNVERIFIED. No issue threads, Reddit or HN were read, so the "weaknesses" sections rest on limits the projects document themselves plus open-issue counts; third-party complaints are UNVERIFIED.

### Identification summary

| Name asked | Best match | Confidence | Other candidates |
|---|---|---|---|
| Magpie | `yetone/magpie` (usemagpie.ai): model gateway and menu-bar app for coding agents, with a Sessions and Usage page | High that this is the tool people mention (40.0k stars). It is NOT a session orchestrator | None found for session management |
| Octo | `hesamsheikh/octogent` ("Octogent"): Claude Code orchestration dashboard | Medium. No project named exactly "Octo" was found in this space | `ShreyPaharia/octomux` (closer to session-board in function), OctoAlly (Product Hunt listing only, not examined), `octo-agent` on PyPI (LangGraph CLI, unrelated) |
| Orca | `stablyai/orca` (onorca.dev) | High | Many same-name forks and mirrors; unrelated older "orca" projects |
| "tc code" | T3 Code, `pingdotgg/t3code` (t3.codes), by Theo's Ping/T3 Tools | High | No tool named "TC Code" found |
| Paseo | `getpaseo/paseo` (paseo.sh) | High | None |
| Herdr | `herdrdev/herdr` (herdr.dev); formerly `ogulcancelik/herdr`, which still redirects | High | Forks only |

Searches run: "Magpie AI coding agent sessions manager Claude Code Codex GitHub"; "Octo AI coding agents orchestrator Claude Code Codex sessions open source"; "Octo OR OctoAlly OR Octogent Claude Code Codex sessions dashboard"; plus one targeted search per remaining tool.

---

### 6.1 Magpie (`yetone/magpie`)

**What it is.** "Every agent's model. One place." A local gateway plus menu-bar app (also window, TUI, web UI, CLI, Docker, Termux) that lets any coding agent talk to any model provider: "Claude Code on Kimi. Codex on DeepSeek." It edits the model key in each agent's own config file, translates wire formats, and fails over between accounts when a quota runs out. It is a routing and accounting layer, not a session manager.

**Maker, licence, activity, price.** yetone (author of avante.nvim); MIT (LICENSE: "Copyright (c) 2026 yetone"). 40.0k stars, 3.7k forks, 4.9k open issues, 8,972 commits. Free; sponsored by Kimi and others. Last-commit date UNVERIFIED.

**Architecture relevant to us.**
- It sits on the request path (a local HTTP gateway), so it sees every model call of every wired agent without launching the agent.
- It also reads agents' own session files. The reference says a call can be "read from an agent's session file rather than seen by the gateway", and names Claude Code, Claude Desktop, Codex and OpenCode files. So it sees sessions it did not launch, including ones that bypass the gateway.
- It reads agents' sign-ins (Claude Code's and Codex's files, the Keychain) to discover subscriptions; this can be switched off.
- Does not launch, control or observe live state. No working / blocked model.

**Core abstraction.** Provider, model, routing group, agent. Sessions exist only as an accounting view.

**State and notification model.** None for agent state. It does have quota reminders ("a reminder before a window renews with much of it unused").

**Notable UI ideas.**
- Sessions page: "Every agent conversation with its cost and title, reopened in your terminal with one click."
- Context view: how full each request's context window is, how much came from cache, and what fills it.
- `magpie quota`: balances and quota windows for every key, plan and account in one command.
- Subagent attribution: usage rows carry `parent_agent` and read `<session>/subagents/agent-<id>.jsonl`.
- A doc on relocating Claude Code sessions after a project folder is renamed (`docs/session-relocation.md`), which means this breakage is common enough to document.
- OTLP export of usage.

**Weaknesses.** 4.9k open issues against 40k stars is a high ratio. Daily usage ping is on by default (random id, version, agents, providers). Account auto-switching across subscriptions is the kind of thing T3 Code's FAQ refuses to build, citing TOS-ban risk.

**Borrow.**
1. Per-session cost and context-fill as card fields, computed from the transcript files we already can read, with subagent usage rolled up to the parent session.
2. One-click "reopen in terminal" from any session row, using the agent's native resume command.
3. A quota row in the header (5-hour and weekly windows with reset countdown) so "blocked by rate limit" is visible as a board-level condition.
4. A session-relocation repair: detect when a session's `cwd` no longer exists and offer to re-point it.

**Do not copy.** Sitting on the model request path, rewriting agent config files, credential and Keychain reading, account failover. All are outside session-board's scope and raise trust and TOS questions.

---

### 6.2 Octo: Octogent (`hesamsheikh/octogent`), with Octomux as the alternative reading

#### 2a. Octogent

**What it is.** "A thin orchestration dashboard over Claude Code for managing context, automation, and developer headspace." A local API plus web UI that runs several Claude Code terminals and lets one Claude Code coordinate others.

**Maker, licence, activity, price.** Hesam Sheikh; MIT; 1.4k stars, 246 forks, 13 open issues, 315 commits. Free. README says it "is not actively reviewing pull requests right now" and calls itself "a personal exploration". Last-commit date UNVERIFIED.

**Architecture.**
- Local Node 22 API owns PTY sessions via `node-pty`; the browser attaches over `WS /api/terminals/:id/ws`. A second socket, `WS /api/terminal-events/ws`, broadcasts terminal-created, -updated, -deleted and state-change events.
- Octogent writes Claude hooks into the target `.claude/settings.json`; hooks call back to the local API with `curl`.
- Documented hook mapping: `UserPromptSubmit` marks the terminal active and auto-names it from the first prompt; `PreToolUse` records the current tool and marks user-question waits; `Notification` marks permission waits and idle prompts; `Stop` parses the transcript into stored conversations; `PostToolUse` on `Edit|Write` feeds code-intel events.
- Optional worktree per terminal under `.octogent/worktrees/`.
- Claude Code only ("The current docs only cover Claude Code"). Binds to 127.0.0.1 with Host and Origin checks; remote needs `OCTOGENT_ALLOW_REMOTE_ACCESS=1`. No mobile app.
- Only sees terminals it started. PTYs do not survive an API restart; records left as `running` are reconciled to `stale` on startup.

**Core abstraction.** The "tentacle": a folder `.octogent/tentacles/<id>/` holding `CONTEXT.md`, `todo.md` and notes. Terminals attach to a tentacle; unchecked `todo.md` items become worker prompts.

**State model.** Exact state names are not listed in the docs read. Documented signals: active, user-question wait, permission wait, idle prompt, and `stale` for orphaned records.

**Notable UI ideas.** Context kept in files the agent can read and edit, separate from execution. Messages between agents are queued and injected only when the target session is idle (after an idle or stop hook). A cap of 32 live PTYs by default.

**Weaknesses (self-documented).** Claude-only; PTYs die with the API process; in-memory message queues; not accepting PRs.

#### 2b. Octomux (`ShreyPaharia/octomux`), alternative candidate

"A local dashboard for running many Claude Code and Cursor agents in parallel." MIT, npm `octomux`, localhost:7777, no cloud, no telemetry. Stars UNVERIFIED (repo page not fetched). Features in README: one inbox that collects every "allow this tool?" prompt; a Monitor grid of live terminals; a "Command center" kanban from backlog to done; verify loops (`octomux loop-start --task <id> --verify "npm test" --max-iterations 8`) that rerun the agent in fresh context until the command exits 0; PR detection by branch that closes the task on merge. Launch-only (does not adopt outside sessions); no Codex.

**Borrow (from both).**
1. Octogent's hook-to-state table is almost exactly session-board's projection for Claude Code; adopt it as the baseline and add `PreToolUse` on `AskUserQuestion` as a distinct `needs_input` reason (question vs permission).
2. Auto-title a session from the first `UserPromptSubmit`.
3. Startup reconciliation: any session the projection still shows as working with no live process becomes `stale` (our `ended` or a sub-reason), never silently stays "working".
4. Octomux's inbox of permission prompts as the first screen, and task auto-close when the branch's PR merges.

**Do not copy.** Owning PTYs in the hub process; the tentacle file convention inside user repos; in-memory queues.

---

### 6.3 Orca (`stablyai/orca`)

**What it is.** Self-described "agent development environment (ADE)": a desktop app (macOS, Windows, Linux) with iOS and Android companions that runs CLI agents side by side, each in its own git worktree, with terminals, diff review, a built-in browser and SSH remotes. The README now leads with "Bots inside your agent IDE": bots reachable from Slack, Linear and GitHub that run on the user's own Claude Code or Codex.

**Maker, licence, activity, price.** Stably AI (LICENSE: "Copyright (c) 2026 Lovecast Inc."); MIT. 132.9k stars, 8.5k forks, "5k+" open issues, 23,986 commits; README says "we ship daily". Free; an "Orca Enterprise" page exists (pricing not read). Orca Relay requires sign-in. Last-commit date UNVERIFIED.

**Architecture.**
- Launches agents in PTYs inside real git worktrees. "Works with any CLI agent"; about 25 preconfigured.
- State comes from Orca-managed hooks: "Settings → Agents → Agent status hooks controls the Orca-managed hooks that report working / waiting / done into the UI." CLI: `orca agent hooks status|on|off --json`.
- Hook endpoints are written to disk (`{userData}/agent-hooks/endpoint.env`, `endpoint.cmd` on Windows) and re-sourced on every hook invocation, so a long-lived agent keeps reaching the server after an app restart.
- The Codex hook is written into `~/.codex` only when something changed, so Codex stops re-prompting the user to approve it.
- Agent Session History: "Orca scans the on-disk session transcripts that supported agent CLIs leave behind" for about 22 CLIs, and resumes with the native command (`claude --resume <id>`, `codex resume <id>`). So it discovers past sessions it did not launch, but live status exists only for agents it launched. Transcript search can span other connected computers; "searchable data stays on each computer".
- Remote: SSH worktrees, a self-hosted Remote Orca Server, per-worktree cloud VMs. Mobile pairs by one-time code over LAN or Orca Relay; "the paired desktop owns the agent sessions."
- Also offers a native Chat UI over the same session, and an `orca` CLI that agents can call.

**Core abstraction.** The worktree (workspace). Agents, terminals, browser and diffs are panes inside it. Worktrees can nest (parent and child).

**State and notification model.**
- Hook states: working / waiting / done. Mobile wording: "working / done / waiting on input".
- Notification rule: "When an agent transitions from working to idle, Orca fires a notification — system notification, sound, and a chip on the worktree."
- Failed or cancelled turns add no unread mark.
- Unread is separate from state: header bell across all worktrees, macOS Dock badge, "unread worktrees are bolded rather than badged", right-click "mark unread", per-workspace mute that still shows the dot.
- Per-machine notification switches stored as an opt-out list, so a newly added machine notifies by default. Separate server-side switches for agent completion, agent input and terminal bell.
- Mobile "Needs you" collects tool approvals and access requests.
- Hibernation (experimental, off by default): idle resumable agents are stopped after N minutes and relaunched with the resume command when the worktree is reopened. It refuses while a dispatch is unsettled or child agents are still attached.

**Weaknesses.** Very large surface (IDE, browser, bots, computer use, emulators). "5k+" open issues. The mobile doc lists "Stuck spinner on a worktree" (phone shows working while desktop says idle) as a known problem needing a manual refresh. List and sidebar only; no kanban found in the docs read.

**Borrow.**
1. The on-disk endpoint file re-read by every hook invocation. This solves "hub restarted on a new port, old sessions post into the void".
2. Idempotent hook install: write only on change; one command for `status|on|off`.
3. Read / unread as a dimension separate from state, with manual "mark unread" and mute-but-keep-the-dot.
4. Transcript scan plus native resume commands for sessions that predate hook install, and "copy resume command".

**Do not copy.** The IDE scope, bots, relay account. Also the choice to skip unread on failed turns: for session-board a failure is one of the highest-attention events.

---

### 6.4 T3 Code (`pingdotgg/t3code`), the reading of "tc code"

**What it is.** "The open-source control plane for coding agents." A server (bundled in the Electron desktop app, or `t3` / `npx t3@latest`) that drives installed agents and serves web, desktop, iOS and Android clients. Its FAQ insists it is not a harness; it uses Claude Code's and Codex's harnesses.

**Maker, licence, activity, price.** Ping / T3 Tools (Theo Browne). MIT. 71.5k stars, 12.1k forks, 1.3k open issues, 13,089 commits. Free: "There's no way to pay us to use T3 Code." T3 Connect is "free too, for now": 3 machines per account, 10 with T3 Chat Pro, 100 with Premier. Last-commit date UNVERIFIED.

**Architecture.**
- Claude is driven through Anthropic's Agent SDK and Codex through the Codex App Server (both stated in the FAQ); other agents through "official ACP bindings". Providers named: Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, any ACP agent.
- "Provider processes, terminals, Git, and project files belong to the server." Clients use authenticated RPC with subscriptions scoped so that "a client viewing one thread does not pay for every thread's history."
- Event-sourced core: "Orchestration state is decided as events, and projections are the source of truth once they apply them." Events, projections, the command receipt and outbox effects commit in one database transaction; an effect worker performs side effects afterwards.
- The log is pruned to "about a day of history for reconnect replay", "so projections cannot be rebuilt from the log". A client whose cursor is older than the pruned-through sequence resumes from a snapshot.
- Remote: LAN, Tailscale, or T3 Connect.
- Sessions it did not launch: not adopted. The reverse door exists: "Agents that T3 Code did not start can work with an environment through its MCP server", able to read projects and threads and to start and message threads.
- Checkpoints use hidden Git refs, adding no commits to the user's branch.

**Core abstraction.** The thread (one conversation, optionally in its own worktree), inside a project, inside an environment (a machine running the server). A turn is "one user-to-agent cycle".

**State and attention model.**
- Thread status names were not found in the docs read (UNVERIFIED).
- Documented rule: "A provider turn ending and its follow-up work settling are separate milestones", so late checkpoint or diff work must not keep the client showing provider work as active.
- Thread settlement is server-owned: the settlement service evaluates PR and inactivity settings with no client connected, and "Clients render the persisted result; they do not derive settlement from their own clocks."
- A merge done outside T3 (an agent running `gh pr merge`) sends no notification, so a reactor re-reads the thread's open PR links when a run that ran a merge or close command ends.

**Weaknesses.** Agent SDK use drained Claude's 5-hour limit about 1.7x faster until v0.1.7 (FAQ). T3 Connect disconnects have their own troubleshooting page, and the author says he keeps Tailscale as fallback. No local models, by choice. "Limited review capacity" for PRs. Launch-only.

**Borrow.**
1. Server-owned settlement: move a card to done or archived from persisted PR-merged and inactivity facts, computed in the hub, never from a browser clock.
2. Separate "agent turn ended" from "follow-up work settled" so slow post-processing never shows as working.
3. Idempotent ingestion with a receipt per event id, committed in the same transaction as the projection update.
4. Offer session-board as an MCP server so any agent can ask "what needs me?" and read session state.
5. Re-check PR state when a turn that ran `gh pr merge` or `gh pr close` ends.

**Do not copy.** Pruning the log so projections cannot be rebuilt. session-board's append-only log should stay replayable; compact with snapshots instead. Also do not drive agents through SDK or app-server: that is what makes T3 blind to outside sessions.

---

### 6.5 Paseo (`getpaseo/paseo`)

**What it is.** "One interface for Claude Code, Codex, Copilot, OpenCode, Pi, Antigravity, and Muse Code agents": a daemon plus desktop (Electron), Expo iOS / Android / web, and CLI clients. "The mobile app is the full app."

**Maker, licence, activity, price.** Mohamed Boudra, "built by one person", funded by GitHub Sponsors and logo sponsors. Licence is Apache-2.0: the LICENSE file reads "Paseo is licensed under the Apache License, Version 2.0" and the README ends "Apache-2.0". This resolves the AGPL-vs-Apache conflict in the earlier notes; AGPL appears only in stale copies. 24.7k stars (10.3k in July per earlier notes), 3.1k forks, 910 open issues, 6,756 commits. Free; no telemetry or forced login. Last-commit date UNVERIFIED.

**Architecture.**
- Daemon (`packages/server`) owns agent processes and exposes a WebSocket API on port 6767 plus an MCP server.
- Provider adapters: Claude via Anthropic Agent SDK; Codex via Codex AppServer; Copilot and Cursor via ACP; generic ACP wrapper.
- Transcript authority is the provider's own file (`~/.claude/projects/{cwd}/{session-id}.jsonl`, `~/.codex/sessions/{date}/rollout-{ts}-{id}.jsonl`): "provider history is the durable transcript authority and resumed agents rebuild from it."
- Relay: optional, daemon-outbound, end-to-end encrypted (Noise `NK`, falling back to NaCl `box`), "zero-knowledge". Production relay is a separate Elixir service; relay stays disabled until the user consents at pairing.
- Also direct TCP, Tailscale, SSH tunnel to a running daemon, Docker image with password.
- CLI lists `paseo agent ls/run/import/attach/...`. The `import` verb suggests adopting an existing provider session, but what it does was not read (UNVERIFIED). Live observation of sessions started elsewhere is not documented.
- Plugins run on the daemon and appear in every client; they can "answer permissions, follow up when a turn ends".
- TypeScript SDK `@getpaseo/client` (`agents.create`, `waitForFinish`).

**Core abstraction.** The agent (a daemon-managed provider session) in a workspace or worktree on a host.

**State model (exact, from `shared/agent-lifecycle.ts`).** `initializing → idle ⇄ running`, plus `error` ("last attempt failed; session is still attached") and `closed` ("terminal state, no live session"). Needing permission is not a lifecycle state; it is a separate event pair, `agent_permission_request` / `agent_permission_resolved`. Timeline rows have append-only sequence numbers with epochs (each run starts a new epoch), used for client-side dedup. Timestamps are "canonical daemon-owned"; clients must not guess from local clocks. Push tokens are stored in `push-tokens.json`.

**Weaknesses.** One maintainer against 910 open issues. Timeline rows are runtime memory only. Earlier notes recorded high token cost from an Opus default (secondary source). Plugins run with full access to the daemon machine.

**Borrow.**
1. Model "needs permission" as an open request with a matching resolved event, layered over lifecycle, not as a lifecycle state. `needs_input` is then derived as "has at least one unresolved request", and clears correctly however the request was answered.
2. `error` that keeps the session attached, distinct from `closed`. Maps to our failed vs ended.
3. Hub-assigned sequence numbers and hub-owned timestamps on every event; clients dedup by sequence and catch up by paging.
4. Outbound-only E2E relay that is off until pairing consent, if session-board ever adds phone access.
5. A `wait` verb in the CLI and SDK ("block until this session needs me or finishes").

**Do not copy.** Process ownership through SDK and app-server, for the same reason as T3 Code. Timeline kept only in memory.

---

### 6.6 Herdr (`herdrdev/herdr`)

**What it is.** "the runtime your coding agents live on": a terminal multiplexer in one Rust binary ("no electron") with a background server and attachable clients, tmux-style, which recognises coding agents in panes and marks their state.

**Maker, licence, activity, price.** Oğulcan Çelik, now under the `herdrdev` org. Apache-2.0 (LICENSE file and README). The AGPL and dual-licence claims seen in search come from forks or older versions (UNVERIFIED which). 52.3k stars (earlier notes had about 42k in October, then unverified), 4.2k forks, 512 open issues, 1,884 commits. Docs version 0.9.5. Free; sponsors; enterprise contact address. Linux, macOS, Windows beta.

**Architecture.**
- The server owns PTYs. Clients attach and detach (`ctrl+b q`). Saved SSH machines are merged into "a combined agent list".
- Two detection paths. Default: find the agent's foreground process in each pane and read "the live bottom of the pane"; rules in a per-agent detection manifest (TOML) decide idle, working or blocked. Manifests update remotely from herdr.dev without a restart, and local overrides at `~/.config/herdr/agent-detection/<agent>.toml` win.
- Second path: agent self-report. Every pane exports `HERDR_ENV`, `HERDR_PANE_ID`, `HERDR_BIN_PATH`, `HERDR_SOCKET_PATH`; the agent or its hook runs `herdr pane report-agent <pane> --source X --agent X --state working|idle|blocked --seq N [--message ...] [--agent-session-id ID] [-- resume command]`.
- For Claude Code and Codex the installed hook reports only session identity (SessionStart, for resume): "Claude Code state comes from Herdr's screen manifest detection." For Devin and Droid the docs explain why: their hooks "do not emit a reliable state transition after every permission cancellation or user interrupt".
- Cannot see sessions outside its panes. No hosted cloud. No mobile app found in the docs read.
- Socket API and CLI let agents spawn panes, prompt each other, and `herdr agent wait`.

**Core abstraction.** Session (server namespace) > workspace > tab > pane; an agent is "a process Herdr recognizes inside a pane".

**State model (exact).** `blocked` (needs input, approval or a decision), `working`, `done` ("finished and you have not looked at it yet"), `idle` ("finished or waiting and has been seen"), `unknown` ("cannot confidently classify"). Notes from the docs:
- `done` vs `idle` is purely a seen flag. "Each client tracks which completions it has displayed. Viewing a completion in one client does not clear another client's Done badge", while CLI and API use the server's seen state.
- Workspace sidebar state "rolls up from the agents inside it".
- Blocked detection is "deliberately strict": only on a match with known approval, question or permission UI; otherwise it falls back to idle and labels the reason `default_known_agent_idle_fallback` in explain output.
- The docs warn that a mistaken idle can let automation type into an approval dialog.
- Antigravity and Grok count as idle at their prompt even with background tasks or subagents still running.

**Notable ideas.**
- `--seq`: "Herdr ignores reports whose number is not higher than the last one it accepted, so late or out-of-order reports can't overwrite newer state." A timestamp works as the value.
- `--source` namespaces who reported, with the `herdr:` prefix reserved.
- Resume command reported by the agent itself, with validation (plain command name on PATH, at most 64 arguments and 8 KiB).
- `release-agent` on exit, with a safety net that clears the agent once the pane is back at a shell prompt.
- Guidance to integrators: report in the background with a short timeout, ignore failures, send only the latest state.
- Restore matrix stating what survives detach, server restart and update.

**Weaknesses.** Screen-scrape rules lag new prompt shapes (self-documented). Server restart kills processes; only layout and resumable sessions return. Tied to living inside Herdr. Terminal-only UI; no kanban.

**Borrow.**
1. `seq`-guarded reports: every hook event carries a monotonic number (hook-side nanosecond timestamp); the projection ignores anything not newer per session and source.
2. The done / idle split as a seen flag, giving `review` (finished, unseen) vs `idle` (finished, seen) with no extra hook.
3. An `unknown` state and an "explain" output naming which rule produced the current state.
4. A public one-line report command (`session-board report --session ID --state ... --seq ... -- resume cmd`) so any agent or wrapper can join without a change to session-board; reserve a source prefix for our own hooks.
5. Roll-up of the worst state to project and machine level.

**Do not copy.** Screen-scrape manifests as the main signal, or owning terminals. Do keep in mind Herdr's finding that hooks alone miss interrupts and permission cancellations.

---

### Comparison table (2026-11-22)

| | Magpie | Octogent | Orca | T3 Code | Paseo | Herdr |
|---|---|---|---|---|---|---|
| Kind | Model gateway + usage | Claude Code dashboard | Desktop ADE | Control-plane GUI | Daemon + clients | Terminal multiplexer |
| Licence | MIT | MIT | MIT | MIT | Apache-2.0 | Apache-2.0 |
| Stars | 40.0k | 1.4k | 132.9k | 71.5k | 24.7k | 52.3k |
| Open issues | 4.9k | 13 | 5k+ | 1.3k | 910 | 512 |
| Maker | yetone (individual) | Hesam Sheikh (individual) | Stably AI (company) | Ping / T3 Tools (company) | Mohamed Boudra (individual) | Oğulcan Çelik / herdrdev |
| How it gets state | None; request path + session files | Claude hooks → local API | Managed hooks + PTY | Agent SDK / app-server / ACP | Agent SDK / app-server / ACP | Screen manifests + self-report CLI |
| Sees sessions it did not launch | Yes, usage only | No | History only (transcript scan) | No (outside agents call in via MCP) | No (`import` unverified) | No (only inside its panes) |
| Agents | 25+ | Claude Code | Any CLI, ~25 preset | 10 + ACP | 9 + ACP | ~28 |
| Mobile | No | No | iOS, Android | iOS, Android | iOS, Android (full app) | Not found |
| Remote | Remote magpie, Docker | Opt-in flag | SSH, server, cloud VM, relay | LAN, Tailscale, T3 Connect | TCP, Tailscale, SSH, E2E relay | SSH machines |
| State names | n/a | active / question wait / permission wait / idle / stale | working / waiting / done + unread | not found | initializing / idle / running / error / closed + permission events | blocked / working / done / idle / unknown |
| Main view | Menu bar, usage tables | Terminal deck + todo | Worktree sidebar, panes | Thread list, chat | Workspace + chat, panes | TUI panes + sidebar |
| Price | Free | Free | Free; enterprise tier | Free; T3 Connect machine cap | Free | Free |

None of the six adopts live sessions started elsewhere and tracks their state. Orca and Magpie come closest, and only by reading transcripts after the fact. That gap is session-board's position.

### Ranked ideas to borrow

1. **Sequence-guarded, source-tagged event reports** (Herdr `--seq` / `--source`; Paseo sequence numbers). Protects the projection from late and out-of-order hook deliveries. Cheap, and needed from day one.
2. **Permission and question as open requests layered over lifecycle** (Paseo `agent_permission_request` / `_resolved`; Octogent's `Notification` and `PreToolUse` mapping). `needs_input` is derived from "unresolved request exists", which removes the stuck-in-needs_input bug class.
3. **Seen flag separate from state** (Herdr done vs idle; Orca unread, mark-unread, mute-keeps-dot). Gives `review` vs `idle` and makes the inbox dismissible without lying about state.
4. **Endpoint file re-read on every hook call, plus idempotent hook install with on / off / status** (Orca). Makes hooks survive hub restarts and port changes, and avoids Codex re-approval prompts.
5. **Transcript-scan backfill and native resume** (Orca Session History; Magpie Sessions). Covers sessions that started before hooks were installed and supplies title, cwd, branch, model, cost; adds "resume" and "copy resume command" to every card.
6. **Server-owned settlement and startup reconciliation** (T3 Code settlement service; Octogent `stale`). The hub alone moves cards to done on PR merge or inactivity, and downgrades "working" sessions with no live process on restart.
7. **`unknown` state with an explain output** (Herdr). Honest when signals conflict, and a debugging aid for the projection rules.
8. **Public report CLI and an MCP read surface** (Herdr `report-agent`; T3 Code outside-agents; Paseo `wait`). Lets other agents and tools join or query without a session-board release.
9. **Cost, context-fill and quota windows on the board** (Magpie; Orca usage tracking). Adds "blocked by rate limit" as a visible reason.
10. **Roll-up of worst state to project and machine, with per-machine notification opt-out** (Herdr workspace roll-up; Orca per-machine switches).

### Things not to copy, in one place

- Owning the agent process (PTY, SDK, app-server, ACP): every tool here that does so cannot see outside sessions.
- Screen scraping as the primary signal (Herdr), though it is a valid fallback idea for interrupts that hooks miss.
- Pruning the event log so projections cannot be rebuilt (T3 Code).
- Skipping attention on failed turns (Orca).
- Request-path interception and credential reading (Magpie).
- IDE-scale scope (Orca) and account-gated relays as a requirement.

### Open items

- Last-commit and release dates for all six (GitHub API blocked).
- T3 Code's thread status names; Paseo's `agent import` behaviour; Octogent's exact state enum; Octomux and OctoAlly details and stars.
- Whether Herdr has a mobile client; origin of the AGPL claim seen in forks.
- User complaints from issues and forums for all six.
- Whether the user meant Octogent or Octomux by "Octo".

---

## 7. Source teardown of one desktop app (November 2026)

Scope: why T3 Code feels good, at the level of mechanisms, and what session-board can port.
This goes deeper than section 6.4 above and does not repeat it.

**How this was researched.** Shallow clone of `main` at commit `192ef9b` (committed 2026-11-22), read locally.
Repo paths below are relative to the repo root; prefix them with `https://github.com/pingdotgg/t3code/blob/main/` to open them.
User commentary comes from Hacker News comments (Algolia API), one long blog review, one podcast, and the GitHub issue list sorted by reactions.

**Gaps.** Reddit is blocked for this session's fetcher, so no Reddit threads were read. `www.pulse.bot` (a video review summary) did not resolve. X posts were seen only through Digg summaries. GitHub repo metadata and releases were not readable through the API (issue search worked). Anything marked UNVERIFIED was not confirmed in a primary source.

**One caveat about `docs/orchestration-v2/`.** That folder calls itself the "target architecture" and "not a patch plan". Where it and the code disagree, the code and `docs/internals/` win. Enum names below are taken from `packages/contracts/src/orchestrationV2.ts`, which is the shipped wire contract.

---

### 7.1 Architecture

#### Findings

**Process layout** (`AGENTS.md`, `docs/internals/overview.md`)

| Piece | What it is | Path |
| --- | --- | --- |
| Server (`t3`) | Node WebSocket server. Owns provider subprocesses, terminals (`node-pty`), Git, project files, SQLite | `apps/server` |
| Web | React + Vite, TanStack Router, React Compiler on every file | `apps/web` |
| Desktop | Electron shell around the web app; bundles the server; can host for remote clients | `apps/desktop` |
| Mobile | React Native / Expo, separate navigation | `apps/mobile` |
| Shared client logic | Connection supervisor, RPC session, state services, shared by web and mobile | `packages/client-runtime` |
| Wire contract | Effect Schema; "anything crossing the wire is typed" here | `packages/contracts` |
| Providers | One package per driver, plus a shared ACP adapter | `packages/provider-*`, `apps/server/src/orchestration-v2/Adapters` |

The rule that shapes everything: "A remote client must never substitute its own filesystem, provider credentials, or machine state for the environment's." The desktop renderer obeys the same boundary as a phone.

**Wire protocol** (`packages/contracts/src/rpc.ts`, `docs/internals/connection-runtime.md`)

- Typed RPC over one WebSocket (Effect `Rpc.make`), with streaming RPCs for subscriptions. A handful of things go over HTTP instead: the shell snapshot (gzip), older history pages, uploads.
- Two orchestration streams, deliberately independent:
  - `subscribeShell({afterSequence?, httpSnapshotFallback?, omitIdleSubagents?, omitOlderSettled?})` is the sidebar. Items: `snapshot`, `snapshot-required`, `project.updated`, `project.removed`, `thread.updated` (each with `sequence`), `synchronized`.
  - `subscribeThread({threadId, afterSequence?, acceptBoundedSnapshot?, acceptDeferredWork?, acceptCompactTurnItems?, acceptDedupedBodies?, acceptCompactIds?})` is one open thread. Items: `snapshot` (with `snapshotSequence`, `historyCursor`, `hasMoreHistory`), `event` (with `sequence`), `synchronized`.
  - Separately: `subscribeCommandOutput` (live stdout of one expanded command row) and `subscribePromptSuggestion`.
- Client opt-in flags (`accept*`, `omit*`) are how a new client asks an old or new server for smaller payloads without breaking older pairs. Clients and servers are versioned independently.
- Resume rule: a cursor at the head always resumes with deltas. A cursor below both the thread's newest event and the pruned-through sequence gets a snapshot. Resume catch-up replays at most 128 thread events and 1 MiB of projected JSON before falling back to a snapshot (`docs/internals/performance-regressions.md`).
- "Reconnection does not automatically replay mutations, whose retry and idempotency rules belong to the operation."

**Orchestration engine** (`apps/server/src/orchestration-v2/`)

1. A handler (`ws.ts` RPC, HTTP route or MCP tool) decodes input and calls one service method. Transports stay thin.
2. `Orchestrator.ts` serializes commands and decides events "without doing any I/O".
3. `EventSink.ts` commits, in one SQLite transaction: the events, the projection rows, the command receipt, and outbox effects. Subscribers are notified after commit.
4. `EffectWorker.ts` claims outbox rows, does the side effect, and feeds the result back as a new command.

Concretely:

- **Command receipt** = row in `orchestration_v2_command_receipts(command_id PK, thread_id, command_type, accepted_at, result_sequence, status, error)`. The client generates `commandId`; "the server replays an accepted commandId from its receipt" (`packages/client-runtime/src/operations/commands.ts`). A repeated `runtime-request.respond` "returns its receipt without posting the answer twice". Receipts outlive the pruned log.
- **Outbox** = `orchestration_v2_effect_outbox(effect_id PK, command_id, thread_id, effect_type, payload_json, status in pending|running|succeeded|failed, attempt_count, available_at, lease_owner, lease_expires_at, last_error, ...)` (`apps/server/src/persistence/Migrations/OrchestrationV2/Foundation.ts`). It is a leased work queue. Effect types (`EffectOutbox.ts`): `provider-turn.start`, `provider-turn.interrupt`, `provider-turn.steer`, `provider-turn.restart`, `provider-runtime.continue`, `provider-session.detach`, `provider-session.apply-model-selection`, `provider-session.apply-thread-title`, `provider-thread.rollback`, `runtime-request.respond`, `checkpoint.capture`, `thread-title.generate`, `delegated-tasks.stop`, and cleanups for terminals, previews, attachments and scheduled tasks.
- A comment in `EffectOutbox.ts` states an ordering rule: "Retry backoff must block later effects so turns cannot race a pending rollback."
- A command acknowledgement "means the intent committed, not that the provider, checkpoint, or other follow-up work finished."

**Persistence**

- SQLite through Node's built-in `node:sqlite` (`apps/server/src/persistence/Sqlite.ts`), file `statev2.sqlite` under `~/.t3/userdata`.
- Event log: `orchestration_v2_events(sequence INTEGER PK AUTOINCREMENT, event_id UNIQUE, command_id, thread_id, run_id, node_id, provider, raw_event_id, event_type, occurred_at, payload_json)`, indexed by command, thread+sequence, thread+type+sequence, run, node, raw event id (`Migrations/055_OrchestrationV2.ts`).
- Projection tables, one per entity: `orchestration_v2_projection_{threads, runs, run_attempts, nodes, provider_sessions, provider_threads, provider_turns, runtime_requests, messages, turn_items, plans, checkpoints, checkpoint_scopes, context_handoffs, context_transfers, thread_item_counts, turn_item_counts}` plus `orchestration_v2_turn_item_positions`. Most keep a `payload_json` with promoted columns for what queries filter on.
- Item counts are kept exact by triggers so the sidebar never counts rows.
- 90+ migrations; "retained events must remain decodable on replay".

**Provider adapter interface** (`packages/provider-core/src/server/ProviderAdapter.ts`)

- Adapter level: `getCapabilities()`, `planSelectionTransition()`, `openSession()`.
- Session runtime, required: `events` stream, `ensureThread`, `resumeThread`, `startTurn`, `steerTurn`, `interruptTurn`, `respondToRuntimeRequest`, `readThreadSnapshot`, `rollbackThread`, `forkThread`.
- Session runtime, optional: `resumeTurn`, `compactThread`, `injectHistory`, `applyModelSelection`, `applyThreadTitle`, `stopTask`, `awaitBackgroundTasks`, `stopSubagent`, `unloadThread`, `hasPendingBackgroundWork`, `getModelContextWindow`, `mcpApps`, `mcpSignIn`, `uploadFeedback`.
- Normalized adapter events (`ProviderAdapterV2Event`): `app_thread.created`, `provider_session.updated`, `provider_thread.updated`, `thread_model_selection.updated`, `provider_turn.updated`, `node.updated`, `subagent.updated`, `message.updated`, `turn_item.updated`, `steer.updated`, `background_work.updated`, `background_work.lost`, `command_output.delta`, `prompt_suggestion.updated`, `runtime_request.updated`, `plan.updated`, `turn.terminal` (completed / interrupted / cancelled / failed, each saying whether the session is `reusable` or `broken`).
- Capabilities are about 60 booleans in `OrchestrationV2ProviderCapabilities` (for example `supportsActiveSteering`, `supportsSteeringByInterruptRestart`, `supportsQueuedMessages`, `pendingRequestsSurviveRestart`, `approvalCallbacksAreLiveOnly`, `providerCanRollbackConversation`, `terminalStatusQuality: strong|weak|none`). "Orchestration and clients read capabilities, never the driver kind." A capability "left on that fails at runtime is a bug" (`docs/internals/adding-a-provider.md`).
- Timeline item types (`OrchestrationV2TurnItem`): `user_message`, `assistant_message`, `reasoning`, `proposed_plan`, `todo_list`, `user_input_request`, `approval_request`, `file_change`, `command_execution`, `file_search`, `web_search`, `checkpoint`, `run_interrupt_request`, `run_interrupt_result`, `system_notice`, `error`, `compaction`, `handoff`, `fork`, `thread_created`, `subagent`, `dynamic_tool`, `notification`, `secret_request`, `link_request`, `feedback_request`. Unknown tools fall into `dynamic_tool` and render as expandable JSON.

**Approvals and questions**

- Both are a `RuntimeRequest`: `kind` is a provider request kind or `dynamic_tool_call | user_input | auth_refresh`; `status` is `pending | resolved | expired | cancelled`.
- The key field is `responseCapability`: `{type:"live", providerSessionId}` (a callback is waiting in a live process), `{type:"message"}` (answer by sending a user message), or `{type:"not_resumable", reason}`.
- Codex async questions "arrive as notifications and are answered with a new user message", so they persist as `user_input_request` items with `responseCapability: message`, do not block the run, and "remain pending after a turn finishes, a provider exits, or the server restarts" (`docs/internals/providers.md`).
- `runtime-request.respond` "commits the resolution and a user message in one transaction".
- Native option IDs pass through unchanged: "a display label is not necessarily a valid reply." Every request needs a decline the provider honors.
- Subagent approvals surface in the parent thread with the subagent's name (`docs/user/permission-modes.md`).
- The shell row carries a small `pendingRuntimeRequest {id, kind, createdAt, blocking?, userOnly?}` so the sidebar needs no thread detail to show "needs you".

#### Inferences

- The event log here is a replication and idempotency log, not the system of record. The projection is the record. That is a deliberate trade for bounded disk and fast startup, and it is the opposite of session-board's replayable log.
- `responseCapability` is the most transferable idea in this section. It turns "can I still answer this?" into persisted data, which is exactly the question session-board has for a permission hook that may have timed out.
- The outbox exists because T3 owns side effects. session-board has few side effects, so it needs the pattern only for its outbound actions (tmux reply, headless resume, hook response).

---

### 7.2 Thread / turn model and state names

#### Findings

**Entities.** Thread (durable conversation) -> Run (the "turn": one user-to-agent cycle) -> RunAttempt -> Node (execution graph) -> TurnItem (what the timeline shows). Beside them: ProviderSession (the live process), ProviderThread (the provider's native conversation), ProviderTurn (the provider's native turn). One run can own several provider turns (steer-by-restart, Codex `/goal`).

**Exact enums** (`packages/contracts/src/orchestrationV2.ts`)

| Thing | Values |
| --- | --- |
| Run status | `preparing`, `queued`, `starting`, `running`, `waiting`, `completed`, `interrupted`, `failed`, `cancelled`, `rolled_back` |
| Shell thread status | `idle` plus every run status |
| Run attempt | status `pending`, `running`, `completed`, `interrupted`, `failed`, `cancelled`, `superseded`; reason `initial`, `steering_restart`, `retry`, `provider_recovery` |
| Provider session | `starting`, `ready`, `running`, `waiting`, `stopped`, `error` |
| Provider thread | `not_loaded`, `idle`, `active`, `archived`, `closed`, `error` |
| Provider turn | `pending`, `running`, `completed`, `interrupted`, `failed`, `cancelled` |
| Turn item | `idle`, `pending`, `running`, `waiting`, `completed`, `failed`, `cancelled`, `interrupted` |
| Node kind | `root_turn`, `assistant_message`, `reasoning`, `plan`, `todo_list`, `tool_call`, `approval_request`, `user_input_request`, `subagent`, `hook`, `system` |
| Runtime request | `pending`, `resolved`, `expired`, `cancelled` |
| Failure class | `usage_limit`, `provider_error`, `transport_error`, `permission_error`, `validation_error`, `unknown` |
| User message intent | `turn_start`, `queued_turn`, `steer`, `promoted_queued_to_steer` |
| Plan | `draft`, `active`, `completed`, `superseded`; kinds `proposed_plan`, `todo_list` |
| Checkpoint | `ready`, `missing`, `error`, `stale` |
| Assistant message phase | `commentary`, `partial_answer`, `final_answer` |
| Goal | `active`, `paused`, `blocked`, `usage_limited`, `budget_limited`, `complete` |
| Thread lifecycle events | `thread.archived/unarchived/deleted/settled/unsettled/snoozed/unsnoozed/pinned/unpinned/visited/marked-unread/...` |

Settlement is not a status. It is separate fields on the thread shell: `settledOverride: "settled" | "active" | null`, `settledAt`, `unsettledAt`, `snoozedUntil`, `pinnedAt`, `autoSettleDisabledAt`, `archivedAt`, `lastVisitedAt`.

**How the user-facing label is derived** (`apps/web/src/components/Sidebar.logic.ts`, `resolveThreadStatusPill` and `resolveSidebarThreadStatus`). It is a strict priority ladder, first match wins:

1. `Pending Approval` (amber): thread has a pending approval, or a subagent does.
2. `Awaiting Input` (indigo): pending user-input request, own or subagent's.
3. `Guest Request`: a guest's message waits for the owner.
4. `Working` (sky, pulsing): runtime `running` and not blocked on a child thread, or `waiting`.
5. `Connecting` (sky, pulsing): `preparing`, `starting`, `queued`.
6. `Waiting` (muted): running but `blockedOnThreadWait`.
7. `Failed` (red): only if the failure is unseen. `Limited` instead when `lastErrorClass === "usage_limit"`.
8. `Waiting` (muted): background work the agent said it is waiting on still holds completion.
9. `Plan Ready` (violet): plan mode, latest run settled, `hasActionableProposedPlan`.
10. `Completed` (green): `latestRun.completedAt > lastVisitedAt`, and the run was not `interrupted` or `cancelled`.
11. Nothing.

Supporting rules in the same file:

- `hasUnseenCompletion`: no `lastVisitedAt` means not unread; interrupted and cancelled runs never count as unread.
- `resolveSidebarRowStatus`: "a failure the user has already opened settles to ready, like Done."
- `shouldRecedeSidebarThread`: working / preparing / waiting rows are visually dimmed; rows needing input or approval never are; ready rows recede once read.
- `resolveSidebarFolderDot` for a collapsed project folder: `attention` (input, approval, guest request, limited) > `failed` > `unread` > `working` > none.
- `resolveThreadLastVisitedAt`: the server's `lastVisitedAt` beats the local one, so read state follows you across devices; "mark unread" rewinds it.
- `packages/client-runtime/src/delayedStatus.ts`: a status shows only after it has been set for 400 ms and then stays for at least 400 ms, "so a quick flicker never flashes on screen".

**Queue, steer, interrupt** (`docs/user/composer.md`, `docs/orchestration-v2/feature-lifecycles.md`)

- Per-client setting "Follow-up behavior": Queue or Steer. A modifier key sends the opposite.
- Commands: `message.dispatch`, `queued-run.start|reorder|cancel|edit`, `queued-message.promote-to-steer`, `queue.resume`, `run.interrupt`, `thread.stop`.
- Steering is an app-level intent with two implementations: native (`steerTurn`), or interrupt-and-restart, which creates a new attempt with reason `steering_restart` on the same run.
- "Auto, steer, and restart sends resolve delivery from authoritative state inside the server's per-thread dispatch lock." The client does not decide whether a send becomes a turn, a queue entry or a steer.
- Queued messages render as dashed messages at the end of the thread, are editable in place, and "if you stop the agent or the server restarts, queued messages keep their order and are held" until resumed.
- A slash command is queued rather than steered, "because a command steered into a turn would replace the agent's task."

**Plan mode.** `interactionMode` (how the agent approaches the task) is separate from `runtimeMode` (permission policy: Supervised, Auto-accept edits, Auto, Full access). A proposed plan is a turn item and a `Plan` entity; the shell exposes `hasActionableProposedPlan`. The plan toggle is hidden unless "the provider's plan output becomes T3's proposed-plan card".

**Context and usage** (`docs/user/usage.md`, `docs/user/composer.md`). Provider turns carry `tokenUsage`. The thread details card can show context use against the model's limit, with "a tick on the bar" where the provider auto-compacts, and per-window subscription limits with reset time and pace. A `usage_limit` failure carries `usageLimitResetAt`, which drives "Resume at reset" and "Snooze until reset".

#### Inferences

- The feel of the sidebar comes from the ladder being short, total, and ordered by "who is blocked on whom", plus two dampers (unseen-only for Failed and Completed, and the 400 ms delay). Nothing in it is a raw provider state.
- Splitting attention state (ladder) from filing state (pinned / active / working / snoozed / settled / archived) is what lets a thread be "settled but came back because it needs approval".

---

### 7.3 Git workflow

#### Findings

**Worktrees.** A thread's workspace is `root`, `existing_worktree` or `worktree`. Threads sharing a checkout share its branch, "so T3 Code refuses a branch switch there while one of them is working" (`docs/user/thread-sidebar.md`). Multi-repo projects use a "task folder" holding one worktree per chosen repository, keyed by directory rather than thread "because subagents, forks and reused worktrees share a path" (`docs/internals/overview.md`). `runOnSettle` / `stopOnSettle` project actions run cleanup (for example `cargo clean`) when a thread settles. Worktree disk growth is a known cost: the FAQ says "One user cleared 500 GB."

**Checkpoints** (`apps/server/src/orchestration-v2/CheckpointService.ts`, `apps/server/src/vcs/GitVcsDriver.ts`)

- Ref name: `refs/t3/orchestration-v2/checkpoints/<base64url(scopeKey)>/<name>`.
- Capture uses a temporary index (`GIT_INDEX_FILE`), `read-tree`, `write-tree`, `commit-tree`, then `update-ref`. The user's index, branch and stash are untouched.
- When: `checkpoint.capture` is an outbox effect after the run ends; `RunFinalizationService.ts` owns it. It is explicitly not part of provider duration: "A late checkpoint or diff must not extend the recorded provider duration or keep the client showing provider work as active."
- Scopes are sparse: one `git status` per tracked repository per turn; only a repository the turn changed gets a ref and a `checkpoint.captured` event. "A missing record means the turn left the repository alone."
- Turn diff = baseline checkpoint vs the turn's checkpoint, minus what Git brought in: "When a turn pulls, merges, or rebases, the files Git brought in are left out. A file stays in the list when the turn edited it, committed it, or fixed a conflict in it." (`docs/user/source-control.md`)
- Codex's own `turn/diff/updated` is switched off: "T3 derives diffs from checkpoints."
- Restore: `git restore --source <commit> --worktree --staged` plus `git clean -fd` on the scope. Across repositories it is all-or-nothing: "each folder is snapshotted first and put back if a later restore fails." Run ordinals are never reused, so discarded runs' refs are deleted.
- Revert must also roll back the conversation: "A provider that cannot roll back its conversation must reject that operation before changing the filesystem."

**Diff viewer.** Sources: one turn, the branch comparison against base, uncommitted changes, or one commit (newest 100). Rendered with `@pierre/diffs`. Line comments can be sent to the agent.

**Commit / push / PR.** Per-thread Git actions commit, push and open a PR; an app-owned "text generation" model writes commit messages and PR titles and descriptions, drawing on "the work in the thread, including the checks it ran". Eight forges through `packages/source-control-*`. "Stacked" here means native PR stacks (stack UI, stack merges, restack on update), not a single commit+push+PR button. A one-click combined action in the current UI is UNVERIFIED.

**PR tracking and settlement.** `ThreadPullRequestLink` is keyed by host, repository and number; a thread can hold several. `PullRequestSyncReactor.ts` refreshes each distinct linked PR once per cadence; "the server finds the PR for each unsettled thread's saved branch, even when your apps are closed". Defaults: settle after seven days inactive, and when the PR merges. Blockers: active runs, pending requests, awaited background work. "Only your own messages count as resuming." The guarded `thread.auto-settle` command "rejects newer activity, explicit settlement overrides, and live or blocked work". `watch_pull_request` lets an agent end its turn and be woken on checks, comments or conflicts.

#### Inferences

- The turn-diff rule (subtract what Git brought in) solves the same problem session-board's attribution-by-edited-files solves, from the other side. T3 can do it exactly because it snapshots the tree at turn boundaries.
- Checkpoints work only because T3 knows when a turn starts and ends and is allowed to write refs into the user's repository.

---

### 7.4 UX details users single out

#### Findings: what the project builds and claims

**Performance as a stated non-negotiable.** `AGENTS.md`: "Our users drive agents all day and notice a dropped frame, a lying spinner, and a stale label. No continuously repainting animations; they peg the GPU on high-refresh displays." Regressions are "often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render".

**Payload budgets enforced in CI** (`docs/internals/performance-regressions.md`, `apps/server/integration/transferBudgetV2.integration.test.ts`)

- Cold open of a thread stops at about 1 MiB of encoded rows, 10 user turns or 500 rows; older history pages over HTTP.
- Command output, tool result bodies and inline file-change bodies are "omitted at the wire boundary, including small outputs". They load when a row is expanded.
- Live command output never enters the event log: "a busy command would flood the event store and block ingestion for every other thread."
- The sidebar snapshot contains active rows only; idle subagents and all but the 25 newest settled threads load on demand.
- First server config for a provider with 250 slash commands and 200 skills must be under 1 KiB.
- CI prints the budget table and the PR comment names every ceiling a PR raises.

**Perceived latency**

- Desktop keep-alive: every thread whose session is starting or running stays subscribed, so "opening a running thread then needs no replay" (`apps/web/src/state/threads.ts`).
- Thread detail cache keeps state and cursor for five idle minutes so Back resumes without a snapshot.
- Cached projections stay readable offline, and the UI separates "transport is down" from "data is stale": "labeling that state 'reconnecting' promises a transport retry that will never happen."
- Mobile "steady shells": rows do not reshuffle as each environment syncs; environments arriving within two seconds show together.
- Optimistic paths exist in the composer send, queued runs and the pending-input panel (`apps/web/src/components/chat/useComposerSend.ts`, `QueuedRunsControl.tsx`, `ComposerPendingUserInputPanel.tsx`). Their exact rollback rules were not read (UNVERIFIED in detail).
- Lists use `@legendapp/list`; React Compiler is mandatory, and a test fails on any file it skips (`docs/internals/web-ui.md`).

**Sidebar** (`docs/user/thread-sidebar.md`)

- Sections: Pinned, Active, Working (collapsed, beta, on by default), Snoozed, Settled.
- Working fold: threads that are working or awaiting resumable work leave the active list; one "returns to the top of the active list when it finishes, fails, or needs an approval or answer". A dev server left running does not hold a thread there.
- With the fold on, the active list is ordered by "when each thread last came back to you".
- Snooze wakes early for "an approval, a new question, a failed run, or a message or answer you send".
- Every parking action has a five-second Undo toast, and `mod+z` triggers it. `AGENTS.md`: "A one-way door is a bug."
- Order, pins and read state are stored on the server, so they follow you across devices.
- Drag between sections to pin, settle, un-settle or wake; press Settle and drag to sweep a range.

**Composer** (`docs/user/composer.md`)

- `/` commands, `$` skills, `@` mentions (files, threads, side chats, PRs) as typed chips: `[label](t3-context://v1/<kind>/<contextId>)`.
- Paste or drag images; HEIC converts to JPEG. Pastes of 32 KiB or more become a file attachment.
- Select text in a reply to quote it as a chip.
- Queue or steer while working; edit a queued message in place; prompt stash; recall a sent prompt; suggested next prompt.
- `Cmd/Ctrl+Enter` on a new thread starts it in the background and opens another empty draft. Shift-click several models to fan one prompt out to a thread and worktree each.
- `/side` or `/btw` opens a side chat that inherits context without adding to the thread.
- Drafts persist per thread and are cleared only on explicit environment removal; mobile queues messages offline.

**Other.** Command palette on `Cmd/Ctrl+K` searches threads across environments by title, branch, PR or project, with frecency ranking and message search. Keybindings are user-editable with `when` conditions. Terminals per thread; local servers the agent started are listed with ports and a Stop button. Notifications: browser/desktop notifications keyed by request id so a request "announces once" (`ThreadNotificationCoordinator.tsx`); mobile push for "finishes, fails, needs approval, or asks for input", only through T3 Connect. The window title carries the open thread's status. "Open in editor" exists as a thread-details row with a shortcut; its mechanics were not read (UNVERIFIED).

#### Findings: what users say

Praise (Hacker News comments, November 2026 unless noted):

- kristofferR: "The sidebar is the best in the business, it's so nice to be able to settle/snooze threads."
- Vaudtje: "Works like inbox zero, hiding running threads until Claude needs input or is done. Integration with repo/PR is nice."
- peepee1982: "It's the only tool where I don't get overwhelmed when working on multiple Threads/Projects at the same time"; also singles out quoting selections ("makes responding to long responses incredibly joyful instead of disorienting"), the usage overview with pacing, per-turn diffs, and switching provider mid-conversation with handoff.
- Dibes: strongest at "a really good workflow", cross-harness orchestration and "truly phenomenal remote sessions"; "really been enjoying the inbox style workflow".
- isege: "especially for remote machine workflows is unmatched." hridyaagrawal: "really great for multi-machine orchestration + multi-harness work".
- 2001zhaozhao (building a competitor): "by far the best one I have tried that isn't glued to a specific model provider."
- slop: "they'll fix stuff quickly that anthropic or open ai mess up in their harnesses."
- djeastm: likes that it is fully open and that the author "clearly uses it himself"; built a scheduler on its API.
- Flavio Copes, blog, 2026-08-28: the background-send shortcut "changes the rhythm of the application"; diff scopes keep "the review loop attached to exact evidence"; "the approval follows the thread" across devices.
- Julius Marminge (maintainer, podcast 2026-05-06, auto-transcript): motivation was that in the Codex app "opening a thread took like up to a second"; goal is "you don't have to look at loading states all day" and an app that "shouldn't like make your fans explode".

Complaints:

- thefourthchime (HN): "too buggy and missing features I missed from Claude Code Desktop."
- b6n (HN): "a few weaknesses compared to Claude desktop but on the whole it is excellent."
- Dibes (HN): "weakest at customizability and making sure you have parity in all your agent harnesses with skills/etc".
- madeofpalk (HN): "There's 30 million of these and they all look basically identical."
- Digg summaries of X replies (small samples, directional): UI "cluttered and sloppy"; "disruptive restarts"; "most of the / commands don't work for codex".
- Flavio Copes: Full access is the default permission mode; server updates interrupt running turns; revert is blocked while a turn runs; worktrees "isolate files, not every external dependency".
- Top-reacted open issues: OpenCode Auto mode ignoring the user's permission patterns (#11458, +24); checkpoint capture hitting the 30 s git timeout in large workspaces and never converging (#26227); completion alert firing when a delegated task finishes though the parent will continue (#31087); sidebar label keeping the branch stamped at creation (#11078); Claude Auto mode running ask-rule commands without prompting (#15353); every provider CLI "not found on PATH" after an update until relaunch (#28714); new threads not preserving last-used model (#6508).

#### Inferences

- Praise clusters on three things: the inbox sidebar (settle / snooze / working fold), remote and multi-machine, and one UI across harnesses. Speed is rarely named by users directly; it shows up as absence of complaint and as the maintainers' own motive.
- Complaints cluster on bugs from pace of change, parity gaps per provider, and restarts. Those are costs of owning the agent process, which session-board does not pay.

---

### 7.5 Reliability engineering

#### Findings

**Server restart mid-turn** (`ProviderRuntimeRecoveryService.ts`, `RestartContinuation.ts`, `RestartBackgroundNote.ts`)

- Startup picks recovery candidates from projection state (queued runs, pending requests, live sessions, background work, unfinished delegated deliveries) without loading thread histories.
- "A run is marked running before its provider accepts the prompt, so only a provider turn of one of its attempts proves the prompt arrived. Recovery treats the others as never started."
- A user message the provider never accepted "stays available through the held queue". A delegated, agent-sent or scheduled prompt is re-sent instead, because "nobody reviews" it.
- "The lost provider callback cannot resume; persisted questions can be answered by a new user message."
- "No provider process survives the server; open native subagents can never report completion", so they are settled and recorded for the continuation.
- The continuation run gets a bounded note listing what background work was lost and why (server restart vs provider exit).
- Crash-loop guards: "A prompt whose start keeps crashing the server would otherwise be sent forever", and "normal upgrades must not exhaust an unfinished turn's crash allowance".
- "Effects tied to a lost provider process cannot simply replay; recovery retires them before admitting new work."

**Provider process crash.** `turn.terminal` says whether the session is `reusable` or `broken`. `background_work.lost` is a first-class event. Adapter rule: "A failed or stopped turn leaves nothing open. Settle the turn's tool calls, subagents, and pending approvals and questions. Each terminal path needs its own replay: completion, Stop, provider failure, and process exit."

**Reconnect after sleep** (`docs/internals/connection-runtime.md`, `packages/client-runtime/src/connection/supervisor.ts`)

- One retry owner per environment; jittered exponential backoff capped at five minutes that "resets only after a connection stays up".
- Foregrounding, a network change or an offline report only probes; "only a failed probe reconnects", because "offline reports are often wrong".
- Dead-socket detection: a probe unanswered after 500 ms triggers a fresh HTTP request to the host; if the host answers while the socket is silent, the socket is replaced. Probe deadlines are 3 s on loopback/LAN and 15 s elsewhere.
- Cache discipline: "Retain state and cursor together only after an update finishes. Cancellation must not advance the cached cursor beyond the applied data."
- "A missing shell row therefore does not prove a thread is gone: code that deletes data or a worktree on absence must check the family or the server first."

**Duplicates.** Client-generated `commandId` plus receipts; `event_id UNIQUE`; `raw_event_id` indexed for provider-side dedup; notifications keyed by request id. `ThreadLiveEventCoalescer.ts` merges whole-entity updates but keeps "each survivor at its original position/sequence so a resume cursor cannot skip an unrelated earlier update".

**Test rules** (`AGENTS.md`, `docs/orchestration-v2/testing-strategy.md`)

- Default test shape: real orchestrator, real adapter, real event sink and projections, with only the provider transport replaced by a recorded transcript (`expect_outbound`, `emit_inbound`, `runtime_exit`).
- Shared scenarios every provider must pass: `simple`, `multi_turn`, `queued_turn`, `turn_interrupt`, `message_steering`, `provider_thread_resume`, `tool_call_*`.
- "A test that drives the adapter with hand-written frames is a guess about the protocol."
- No sleeps or polling: drain the effect worker or await the persisted event. "A test that needs a timeout to pass is wrong." Enforced by custom lint rules (`t3code/no-wall-clock-in-tests`, `no-polling-loop-in-tests`, and others).
- "An empty queue alone does not prove the worker is idle" (drainable workers).
- A free `Replay (dev)` provider streams a recorded turn through the real pipeline and UI.
- `evals/` checks model-facing text (MCP tool descriptions, titles).

#### Inferences

- The single most reusable reliability idea is "running does not prove delivery". T3 separates intent recorded, prompt accepted by the provider, and turn completed, and recovers differently from each.
- Replay transcripts as the main test input are cheap for session-board to copy: recorded hook payload sequences are its equivalent of provider frames.

---

### 7.6 What it does not do, and known weaknesses

#### Findings

- **Outside sessions are imported, not observed.** The Welcome page scans disk for Claude, Codex and Pi conversations active in the last 30 days and imports them "best effort": first prompt plus newest messages, 200 total, no tool activity, no attachments (`docs/user/welcome-page.md`, `packages/contracts/src/agentSessions.ts`). The import is a one-time copy that you then continue inside T3. A session running in your own terminal is still invisible while it runs. The reverse door is MCP: outside agents can read and start threads (`docs/user/outside-agents.md`). This corrects the earlier note's "not adopted": there is adoption by copy, but no live view.
- **Log cannot rebuild projections.** About a day of events is kept (`ProjectionMaintenance.ts`).
- **Rate-limit drain.** Agent SDK use drained Claude's 5-hour meter about 1.7x faster until v0.1.7 (FAQ). A Cloudflare 403 on repeated Claude helper resumes is open (#36121).
- **T3 Connect.** Four-hop path (device, relay, `cloudflared` tunnel, host) with its own troubleshooting page; the author keeps Tailscale as fallback. Mobile push requires T3 Connect. LAN pairing produces `http://` links the link dialog rejects (#26840).
- **Restarts hurt.** Server updates interrupt running turns; no provider process survives the server.
- **Checkpoint cost.** 30 s git timeout in large workspaces, leaving `tmp_objdir-bulk-fsync-*` directories (#26227).
- **Per-provider honesty gaps.** Permission modes differ by provider and silently fall back to Supervised; Auto mode bugs on OpenCode and Claude (#11458, #15353); Antigravity cannot roll back its conversation, so revert is refused there.
- **Defaults.** Full access is the initial default permission mode.
- **Scale of surface.** About 1.3k open issues (from the earlier note; not re-verified) and "limited review capacity"; the maintainer cited roughly 300 open PRs in May 2026.
- **No local models**, by choice. No Intel Mac `t3` binary. Background service has no Windows support (per the blog review; UNVERIFIED in docs).
- **Worktree disk growth** needs a cleanup setting.

#### Inferences

- T3's weaknesses are mostly the price of owning the process: restarts kill turns, every provider needs an adapter, and SDK-driven usage can be billed differently. session-board's hook-based observation avoids all three and gives up exact turn control in exchange.
- The import feature shows the demand for seeing outside sessions is real, and that T3 answers it only at onboarding. Live passive aggregation remains session-board's distinct ground.

---

### "Why it feels good": top 8 mechanisms, ranked

1. **An inbox, not a list.** Threads that are working fold away and return to the top only when they finish, fail or need you, and settle/snooze file them. Evidence: `docs/user/thread-sidebar.md` (Working section, snooze wake rules); it is the feature users name most ("best in the business", "works like inbox zero").
2. **One short priority ladder for status, with unseen-only dampers.** Approval > input > working > failed-unseen > plan ready > completed-unseen, so a label never lies and never nags twice. Evidence: `resolveThreadStatusPill` and `hasUnseenCompletion` in `Sidebar.logic.ts`.
3. **"Turn ended" is recorded before follow-up work.** Checkpoint, diff and PR discovery run as outbox effects and cannot keep the spinner alive. Evidence: `overview.md`, "A late checkpoint or diff must not ... keep the client showing provider work as active."
4. **The sidebar and the open thread are separate, tiny streams.** The shell row carries everything needed for status; bodies and tool output load on expansion, with byte budgets failing CI. Evidence: `performance-regressions.md`, `transferBudgetV2.integration.test.ts`.
5. **Resume instead of reload.** Sequence cursors, a five-minute detail cache, desktop keep-alive of running threads, and offline-readable caches make switching threads instant. Evidence: `connection-runtime.md`; the maintainer's stated motive was a one-second thread open elsewhere.
6. **Server-owned state that follows you.** Order, pins, read marks, snooze, settlement and pending requests live on the server, so phone and desktop agree and approvals "follow the thread". Evidence: `resolveThreadLastVisitedAt`, `thread-sidebar.md`, HN remote praise.
7. **Every action is reversible and idempotent.** Five-second Undo on parking actions, "a one-way door is a bug", and `commandId` receipts so a retry never double-sends. Evidence: `AGENTS.md`, `commands.ts`, `providers.md`.
8. **Anti-flicker and anti-jank rules written down.** 400 ms show delay and minimum hold for statuses, no continuously repainting animations, mandatory React Compiler, steady rows on mobile. Evidence: `delayedStatus.ts`, `AGENTS.md` Taste, `web-ui.md`.

---

### Portable to session-board, ranked

Reminder of the constraint: session-board does not own the agent process. It observes through hooks and acts only through tmux replies, headless resume, and permission-hook round-trips.

1. **The status ladder with unseen-only dampers.**
   - Build: one pure function from projected session state to a label, in T3's order, plus a server-stored `lastVisitedAt` per session. `Completed` and `Failed` show only when newer than the last visit; interrupted sessions never show as unread. Add a "mark unread" action.
   - Why it matters here: hooks already deliver the inputs (PermissionRequest, AskUserQuestion, Stop, errors). The ladder is what makes many sessions readable at a glance.
   - Does not carry over: `Connecting` (session-board never starts a session) and `Plan Ready` unless plan output is detectable from hooks.

2. **Working fold and "came back to you" ordering.**
   - Build: a collapsed Working section in the inbox; a session leaves the active list while working and re-enters at the top when it stops, fails or asks. Order the active list by that return time. Add snooze with wake-early on approval, question or failure.
   - Why: session-board aggregates sessions from everywhere, so its list is longer and noisier than T3's.
   - Does not carry over: T3's distinction between a dev server and awaited background work relies on adapter reports. Hooks do not say what the agent is waiting on, so treat "Stop fired" as the return signal.

3. **`responseCapability` on every pending request.**
   - Build: persist, per permission request or question, how it can still be answered: `live` (the hook process is still blocked and the board can reply), `message` (answer by tmux reply or headless resume), `not_resumable` (hook timed out or session gone, with a reason). Render the buttons from that field.
   - Why: this is session-board's sharpest failure mode. A hook round-trip has a deadline, and today's approve button can silently do nothing.
   - Does not carry over: nothing; this fits the hook model better than T3's.

4. **Separate "turn ended" from "follow-up settled".**
   - Build: project the Stop hook straight to an ended state. Run diff attribution, PR lookup and summaries as queued follow-up work with its own state, never as part of "working".
   - Why: session-board's attribution and PR checks are slow and must not hold a spinner.
   - Does not carry over: checkpoint capture.

5. **Two streams with a self-sufficient row.**
   - Build: a board stream whose row carries status inputs, a pending-request summary `{id, kind, createdAt, blocking}`, latest message preview and counts; a per-session detail stream opened on demand. Omit tool output bodies until a row is expanded. Add a payload-size test that fails when the board snapshot grows.
   - Why: session-board already has delta SSE; this bounds it as session count grows and makes the office and kanban views cheap.
   - Does not carry over: client opt-in flags for old servers; session-board ships client and hub together.

6. **Cursor resume with snapshot fallback, and "transport down" kept apart from "data stale".**
   - Build: SSE resume by sequence; replay up to a bounded number of events, otherwise send a snapshot; keep the cached board readable while disconnected and label it stale rather than "reconnecting" when the transport is fine. On tab focus, probe before reconnecting.
   - Why: laptops sleep; the board should not blank or reshuffle on wake.
   - Does not carry over: T3's mobile probe timings and relay token renewal.

7. **Receipts and a small leased outbox for outbound actions.**
   - Build: a client-generated action id on approve, deny, answer and reply; a receipts table so a double click or retry returns the first result; an outbox row per outbound action (tmux send, headless resume, hook response) with attempt count and last error, committed with the event that records the intent.
   - Why: session-board already dedups inbound events by id. Outbound actions are where a duplicate is costly: a reply typed twice into tmux.
   - Does not carry over: most effect types (turn start, steer, rollback).

8. **"Running does not prove delivery."**
   - Build: for a reply sent through tmux or headless resume, track three states: intent recorded, delivered (a later UserPromptSubmit hook from that session confirms it), turn finished. Show an undelivered reply as held, with resend, instead of assuming it arrived.
   - Why: tmux sends can land in the wrong mode or be swallowed; hooks give the confirmation signal for free.
   - Does not carry over: T3's automatic re-send of agent-authored prompts.

9. **Undo and reverse states for every filing action.**
   - Build: a five-second Undo toast on settle, snooze, archive and batch approve where reversible; a reverse action for each state.
   - Why: cheap, and it is what makes fast triage feel safe.
   - Does not carry over: undo of an approval already delivered to a hook.

10. **Status flicker damper.**
    - Build: show a status only after it has held 400 ms and keep it at least 400 ms.
    - Why: hook events arrive in bursts (PreToolUse, PostToolUse), which makes labels flap.
    - Does not carry over: nothing.

11. **Replay-transcript tests.**
    - Build: record real hook payload sequences per scenario (simple turn, permission ask, question, interrupt, crash, resume) and replay them through the real ingest, log and projections; assert on events, never on sleeps.
    - Why: hook payloads are session-board's provider protocol, and they change with agent versions.
    - Does not carry over: outbound-frame expectations.

12. **Turn-scoped diff that subtracts what Git brought in.**
    - Build: when attributing a diff to a session, exclude files changed only by a pull, merge or rebase during that turn; keep files the session edited, committed or conflict-resolved.
    - Why: improves the existing edited-files attribution after a rebase.
    - Does not carry over: exact tree snapshots; session-board must infer from tool events and reflog.

---

### Do not copy

- **Driving agents through an SDK or app-server.** It is what makes T3 blind to live outside sessions, ties it to per-provider adapters, and once changed how usage was metered.
- **Pruning the log so projections cannot be rebuilt.** Keep session-board's log replayable; compact with snapshots.
- **Hidden-ref checkpoints and revert.** They need turn boundaries T3 controls and write access to the user's repository; large workspaces hit timeouts (#26227). session-board cannot coordinate a file restore with a conversation rollback.
- **Sixty capability flags and a ten-provider matrix.** session-board has two sources; a few booleans per source are enough.
- **Full access as the default permission posture.** session-board's value is the approval round-trip.
- **A relay and tunnel service (T3 Connect).** It is the most complained-about part and its author keeps Tailscale as a fallback. Document Tailscale or LAN instead.
- **Best-effort transcript import as a substitute for observation.** T3's import drops tool activity; session-board's hooks already give a richer live record.
- **Restart-continuation machinery.** T3 needs it because its restart kills agents. A session-board restart kills nothing; it only needs to re-read state and mark stale pending requests `not_resumable`.
- **Server-enforced manual ordering combined with activity ordering.** T3 itself disables drag reordering when the Working fold is on; pick one ordering model.

---

### Sources

- Repo at commit `192ef9b`: `AGENTS.md`; `docs/internals/{overview,glossary,connection-runtime,providers,adding-a-provider,performance-regressions,web-ui}.md`; `docs/orchestration-v2/{README,core-graph-and-data-model,feature-lifecycles,testing-strategy}.md`; `docs/user/{thread-sidebar,composer,source-control,permission-modes,outside-agents,faq,usage,welcome-page,thread-migration,mobile-notifications,t3-connect-troubleshooting}.md`; `packages/contracts/src/{orchestrationV2,rpc,agentSessions}.ts`; `packages/provider-core/src/server/ProviderAdapter.ts`; `apps/server/src/orchestration-v2/{EffectOutbox,ProviderRuntimeRecoveryService,RestartContinuation,RestartBackgroundNote,ThreadLiveEventCoalescer,CheckpointService}.ts`; `apps/server/src/persistence/Migrations/{055_OrchestrationV2.ts,OrchestrationV2/Foundation.ts}`; `apps/server/src/vcs/GitVcsDriver.ts`; `apps/web/src/components/{Sidebar.logic.ts,ThreadNotificationCoordinator.tsx}`; `packages/client-runtime/src/{delayedStatus.ts,operations/commands.ts}`.
- Hacker News comments via `hn.algolia.com`, mainly stories 50366117, 50369503, 50535230, 50492141, 50491423, 50410107 (November 2026).
- Flavio Copes, "A deep dive into T3 Code", https://flaviocopes.com/t3-code (2026-08-28, updated 2026-11-18).
- Kent C. Dodds chat with Julius Marminge, https://kentcdodds.com/chats/07/08/speed-prioritization-and-maintainability-product-engineering-with-julius-marminge (2026-05-06, auto-transcript).
- Digg summaries of X posts: https://digg.com/tech/14rflh3u, https://digg.com/tech/35i2arg8.
- GitHub issue search for `pingdotgg/t3code`, open issues sorted by reactions (read 2026-11-23).
