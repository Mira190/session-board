# Session Board

English | [简体中文](README.zh-CN.md)

One place to manage all your coding-agent sessions: Claude Code and Codex, local and cloud, **no matter where they were started**. See who is waiting for you, and deal with it right here.

![Workbench](docs/workbench.png)

## What problem it solves

When you run several agents in parallel, the bottleneck is your own attention. Time is wasted on four things:

| Where time goes | Root cause | How it is solved here |
|---|---|---|
| Not knowing who is waiting for you | State is scattered across terminals and web pages | Hooks push every session's events to one place, ordered into a single queue by "who should be handled first" |
| Having to jump over to handle it | Management tools are read-only; actions can only be taken where the session lives | Approve or deny permissions here, answer multiple-choice questions here, reply to messages here, review changes here, click Accept here |
| Re-loading the context after you jump over | The context is not in front of you when you switch sessions | The Workbench on the right shows it directly: what it is waiting for, what you said last, what it said last, what changed in the workspace |
| Thinking it is working when it died long ago | A crashed process sends no event | Processes are checked periodically; if one cannot be found it is marked "Lost" and no longer shown as "Working". One whose hooks went silent is shown as "Not confirmed", not as "Working" |
| You become the messenger between sessions | Sessions cannot see each other | A read-only MCP server: any agent can check the board itself and wait for another session to finish |
| Deciding the same thing dozens of times | Every session asks on its own | Identical requests are merged into one decision, which can become a rule that auto-allows them from now on |
| Having to click on things already settled | Status only recognizes manual confirmation | A merged PR (squash merges included) counts as Accepted automatically; sessions untouched for a week after finishing are archived automatically |

Three views draw the same state: the **Workbench** (a queue plus a handling area on the right), the **Board** (four columns), and the **Office**.

![Board](docs/board.png)

The Board puts every session in one of four columns: needs you, to review, working, and idle or ended. A task with several sessions stays together as one card.

![Office](docs/office.png)

In the Office, anyone at their own desk needs nothing from you. Those who need you walk to your desk and queue, and whoever is at the front needs you most. Finished work goes into your in-tray. Desks of sessions that hit an error smoke, and Lost ones turn translucent. Click any character, desk or file to handle it in the Workbench on the right; after you approve, it walks back to its desk by itself.

After you handle one, the board jumps to the next one waiting. Keyboard: `N` next, `A` allow, `D` deny, `E` Accepted, `R` reply.

## What leaves your machine

No telemetry or board account. The hub uses `~/.session-board` by default (override with `SESSION_BOARD_HOME`). That folder holds prompts, commands and push targets, so it is kept readable by you alone (0700, files 0600), on every start. A second hub started with the same folder refuses to start while the first one answers. Git objects and worktrees stay with your local repositories. The server listens on `127.0.0.1` by default.

| What | To where | When | Turn off |
|---|---|---|---|
| Delivery launches, handoffs, pushes and draft PRs | Selected agent services and GitHub | Explicit actions only. Git and agent tools may run trusted project hooks and configuration | Leave unused |
| `git ls-remote` / `git fetch` | Your repositories' own remotes, with your git credentials | Every minute, to find cloud sessions' branches | `SESSION_BOARD_CLOUD_GIT=off` |
| `gh pr list`, `gh repo list` (or `https://api.github.com` when `gh` is not logged in) | GitHub, or `GITHUB_API_URL` | PR status at turn end and every two minutes; recent repositories every ten minutes | `SESSION_BOARD_GITHUB=off`, `SESSION_BOARD_CLOUD_DISCOVER=off` |
| Phone push | The ntfy topic or webhook URL you set | Only if a push target is set (in Settings, or `SESSION_BOARD_NTFY` / `SESSION_BOARD_WEBHOOK`); no command text unless `SESSION_BOARD_NOTIFY_DETAIL=1` | Leave them unset |
| The agents' own CLIs: `codex app-server`, `codex cloud list`, `claude -p`, `codex exec` / `codex queue` | Whatever those CLIs talk to (Anthropic, OpenAI), as they would anyway | Reading Codex's local server every 15 s; Codex cloud only with `SESSION_BOARD_CODEX_CLOUD=1`; the rest only when you reply, run triage, or ask to resume from the board | `SESSION_BOARD_CODEX_APP=off`; the rest only runs when you click |
| `ssh -R` | The host you name | Only `session-board remote <ssh-host>`, to bring another machine's sessions here | Do not run it |

`doctor` additionally checks a GitHub token against the GitHub API and, with `--push-test`, sends one test push (as does the test button in Settings). Everything else (hooks, the command bridge, the status line, MCP) only talks to the hub on this machine. MIT licensed.

## Quick start

Requires Node 22.13 or later (the first release with built-in SQLite that needs no flag). No dependencies.

```bash
npx session-board up
```

This one command installs hooks for the agents it finds on your machine (Claude Code, Codex), then starts the hub. Open <http://127.0.0.1:4590>; from then on, sessions started in any terminal and any directory appear automatically. On an older Node it stops and says which version to install.

**Uninstall is one command too:**

```bash
npx session-board uninstall
```

It removes every hook and the status line bridge that session-board added to Claude Code and Codex, and leaves your own settings exactly as they were (`--dry-run` shows what it would change first). The board's own data is in `~/.session-board`; delete that folder to remove it as well.

Other ways to run it:

- **Installed for good**: `npm install -g session-board`, then `session-board up`. Under npx, hooks that run a command point into npm's cache; if npm clears it, run `npx session-board up` again (it re-points them), or install globally.
- **From a clone**: `git clone https://github.com/Mira190/session-board && cd session-board && node bin/session-board.js up`. Wherever this README writes `node bin/session-board.js …`, `npx session-board …` or `session-board …` does the same.

To do it in separate steps, use `serve`, `install claude` and `install codex`.

Once it is running, run the self-check. It exercises each path on your machine and tells you what is broken and how to fix it:

```bash
npx session-board doctor
```

It checks the Node version, whether the hub can detect crashed sessions on this platform, that the hub is reachable, that a hook event reaches the board, that a decision made on the board gets back to the agent, that the command bridge finds the hub, that each agent's hooks are installed and point at the hub, whether each agent CLI is a verified version, whether tmux is present, the GitHub login, and whether phone push is configured (`--push-test` sends a real one).

The checks that only look are also on the board, under Settings (⚙) → Health: each with its status, a button for the fixes that are safe to do from there (installing an agent's hooks, the status line bridge), and the command to copy for the rest. Nothing in an agent's config changes until you click. The ⚙ button carries a red dot while a check fails. Until the first session arrives, the empty Workbench shows the same checks as a short getting-started list (hooks installed, agents found, past sessions imported; optional extras folded), and the list goes away by itself.

- To see it in action first: run `npx session-board demo` while the hub is running, and `npx session-board demo --clear` to take the demo sessions off the board afterwards.
- Sessions from before the hooks were installed: the first time the hub starts with an empty board it imports the last 7 days by itself. To import again: Settings → Advanced → Import history, or `npx session-board backfill`.
- Check the installation: `npx session-board status`.
- **Start agents inside tmux** if you want to send messages from the board straight into their terminals.

`install` only appends hooks to the agent's own config files (`~/.claude/settings.json`, `~/.codex/hooks.json`). It leaves existing entries alone, keeps a `.session-board.bak` copy of what was there before its first write (`{}` when there was no file), and does not rewrite a file whose content would not change. `uninstall claude` or `uninstall codex` removes them from one agent exactly, and `--dry-run` shows what would happen without writing. Review new hooks in Connections or through `/hooks` in Codex.

## Platforms

| | macOS | Linux | WSL 2 | Native Windows |
|---|---|---|---|---|
| Hub, board, hooks, approving and answering | Yes | Yes | Yes | Runs; not yet tried against a real agent on Windows |
| Detecting a crashed session ("Lost") | Process and its folder (`ps`, `lsof`) | Process and its folder (`ps`, `/proc`) | As Linux | **Process only** (PowerShell). Windows does not expose another process's folder, so a session is marked Lost only when no process of its agent is left on the machine. The board's header says "Lost-session check: process only" |
| Typing a reply into a live terminal | With tmux | With tmux | With tmux | No tmux. Claude Code still takes a reply at the end of its turn through its hooks |
| Starting an agent CLI (reply to an exited session, Codex's local server, `codex queue`, triage) | Yes | Yes | Yes | Only when the CLI is an `.exe` on PATH (Claude Code's native installer, Codex's standalone binary). npm's `.cmd` shims start only through a shell, and the board does not pass your text through one |
| Tested in CI | Full suite | Full suite | Not separately (it is Linux) | Platform-neutral suites only (reducer, rules, tasks, platform checks) |

In WSL, keep the agents and the hub on the same side: a hub inside WSL cannot see the processes of agents started from Windows (and the reverse), so it cannot tell whether they are still running. If the hub cannot list processes at all, the header says "Lost-session check: off" and `doctor` says why; it never stops checking silently.

## Language

The web UI language is set under Settings (the ⚙ button in the header): **Follow system** (the default), **English**, or **简体中文**. "Follow system" uses Chinese if the browser language is `zh*` and English otherwise.

Text the hub itself produces (phone pushes and the triage agent's notes) follows `SESSION_BOARD_LANG=en|zh`. If that is unset it falls back to the system locale (`LC_ALL` / `LANG`), and the default is English.

## What it can do

| | Claude Code local | Codex local | Cloud sessions |
|---|---|---|---|
| Automatic discovery, live status | ✅ Verified with real sessions | ✅ Verified with Codex 0.172 (see below) | ⚠️ The cloud environment must be able to reach your hub |
| Approve / deny permissions in the board | ✅ Verified with real sessions | ✅ Verified with Codex 0.172: allow, deny with a reason, hand back to the terminal | ❌ |
| Answer the agent's multiple-choice questions in the board | ✅ Verified with real sessions (single and multiple choice) | ❌ Unclear whether Codex has an equivalent mechanism | ❌ |
| Agent reads the board through MCP | ✅ Verified with real sessions | ⚠️ Untested | ⚠️ Must be able to reach your hub |
| Reply from the board (sessions in tmux) | ✅ Verified with real sessions | ✅ Verified with Codex 0.172 through `codex queue`; no tmux needed | ❌ |
| Reply from the board (exited sessions, continued in the background) | ✅ Verified with real sessions | ⚠️ `codex queue` keeps the message until the session is next opened (verified); not continued in the background | ❌ |
| See changes (shell-made ones too), mark files reviewed, test evidence | ✅ test evidence confirmed with a real session | ⚠️ Untested | ❌ |
| Cost and tokens | ✅ Uses the numbers Claude Code records itself | ⚠️ Tokens only, format untested | ❌ |
| Lost detection, history import | ✅ | ⚠️ Untested | ❌ |
| PR status, auto-accept after merge | ⚠️ Tested against a simulated GitHub, not the real one | ⚠️ Same as left | ⚠️ The reporter must provide the repository and branch |

"Verified with real sessions" means it was actually run with Claude Code 2.1.330. For Codex, "verified" means the real Codex 0.172.0 CLI (from npm) was run here: its terminal UI in tmux, `codex exec`, `codex queue` and its shared background server, with real hooks firing into a real hub. There was no OpenAI login, so its model calls were answered by a local stand-in server; what needs an account (usage windows, real model output, token counts) is not verified. The rest of the Codex column is untested. The verified versions are listed in one place, `src/versions.js` (see [States](#states-colours-and-how-sure-the-board-is)).

A few behaviors worth knowing:

- **The board and the terminal can both answer.** While a permission request is open in the board, Claude Code's terminal prompt still shows as usual, and whichever answers first counts; if you answer in the terminal, the request in the board is withdrawn automatically.
- **Multiple-choice questions work like permissions**: the terminal still shows the question, and in the board you can click an option or write your own answer. Multiple questions and multiple selection are supported.

  ![Answering a multiple-choice question in the board](docs/question.png)
- **"Allow X for this session"** is a rule of the board itself. It applies only to this session and this tool, and can be revoked at any time in the Workbench.
- **"The agent says it is done" is not "you accepted it".** The session stays in "To review" until you click Accepted.
- **Seen and handled are two different things.** A session you have not seen has a dot before its title; staying in the Workbench for a second or two counts as seen, and the state does not change. Read status is stored in the hub, so it is consistent across devices, and you can "Mark unread".
- **Snooze.** Sessions in To review, errors and PR problems can be postponed for 1 hour or until tomorrow morning, and do not take up the queue meanwhile; as soon as something new happens (a new request, a failure, a new result) they come back early.
- **Archive, Accepted and Snooze can all be undone**: click "Undo" within 5 seconds of the action.
- **Sent is not delivered.** A message sent from the board only counts as delivered once the agent itself reports receiving the same sentence; with no confirmation after 20 seconds it is marked "not delivered".
- **You cannot type into a terminal stopped at a confirmation prompt.** Text plus Enter would then be taken as the answer to that prompt, so the board refuses and asks you to handle the request first.
- **It interrupts you only for things that block the agent.** Permissions, questions, failures and Lost sessions notify you; finished work awaiting review only adds to the count.
- **Mute a session, or a whole project.** A muted session still queues and keeps its unseen dot, but never pushes to your phone or beeps. Muting a project also covers sessions started in it later, and survives a hub restart. Unmuting does not replay what you missed; only something new notifies again.
- **Permission mode on the card.** Claude Code's hooks report the mode each session runs in. Sessions that act without asking show a badge (`Auto-accepts edits`, `Auto mode`), and the ones that skip approval entirely (`Does not ask`, `Approves everything itself`) are marked in red, because nothing from them will ever reach the board to approve.
- **Not "done" while its subagents still run.** If the main turn ends while subagents are still working, the session stays in Working and moves to To review only when the last one stops.

## Connections

On first local visit, sign in through the official Codex, Claude Code, GitHub and Antigravity CLIs. The provider handles credentials. Review the command and events before approving Codex hooks. A separate local Codex client records only the reviewed hashes via config/batchWrite. Changed definitions need a new review.

Install [Google agy](https://antigravity.google/docs/getting-started/?tab=cli) (tested CLI version 1.5.29). The board checks ~/.session-board/bin, the Windows installer location, then PATH. Check models and quota after login and select Antigravity under Delivery. Specify a Gemini model ID or leave blank for the account default. Google account and CLI settings determine billing. Only single-turn managed runs are supported.

## Delivery center

Use **Autonomous delivery** on a task with a trusted Git folder. Select at least two signed-in agents, quota reserve, call and repair limits, and a test runner. The board plans, implements, tests, repairs and requests independent review. Publishing stays manual. Local Node tests execute project code with your permissions. Agents get only the environment variables their own CLI needs (see `SESSION_BOARD_AGENT_ENV`). Cost estimates use your per-call inputs and cannot enforce vendor spending limits. [Workflow guide in Chinese](docs/autonomous-delivery.zh-CN.md)

Choose **Track delivery** on a session to create or reopen its task. **Check delivery** collects failed, uncertain, held and overdue submissions. Checking one manually clears only its reminder. Drafts survive refresh in the same browser tab.

Quick fixes leave a receipt beside the action. Check the original Claude Cloud session before retrying, especially after a timeout. Board-launched Codex jobs can resume in their original worktree and thread. External Codex threads use the native queue and may need to be opened to run a queued message.

Run `npx session-board serve` (or `node bin/session-board.js serve` from a clone) and open **Delivery → New task**. Add acceptance criteria, link existing sessions and select dependencies. The unblock count includes direct dependents with no other outstanding prerequisite. Resolving a task never starts another agent or grants permission.

Choose a trusted local repository, base branch, provider and optional model. Each launch creates a sibling worktree and branch. Review mode uses Claude plan mode or the Codex read-only sandbox. Up to eight launches can run at once. Worktrees share Git configuration. Only use trusted projects. Handoff drafts can include a source session's latest context. Check each recipient and draft before sending. If a receipt is uncertain, inspect the original session before retrying.

Expand a finished run to review, stage and commit changes. Push to a GitHub origin and open a draft PR with authenticated `gh` in separate confirmation steps. Worktrees are retained until you remove them with **Clean up worktrees** in the Delivery header: it lists the worktrees the board made (its `session-board/…` branches only, never your own), and removes only the ones you tick, checking each again first. One with changes not committed, or with a session or run still working in it, stays. Where its commits are on no other branch, remote branch or tag, the folder goes and the branch stays, so nothing committed is lost; otherwise the branch goes too. Files Git ignores there, such as `node_modules`, go with the folder. Use Git 2.38+ to preview up to 31 local branches in order. Only committed versions are included. Preview writes unreferenced Git objects without changing the checkout. Check branch tips again before relying on historical evidence.

Optional combination tests need local Docker and a preloaded `node:22-bookworm-slim` image. The container runs `node --test` for up to 90 seconds on a Git archive without host mounts, network access or dependency installation. Archive exclusions apply. Task decisions, output tails and the latest preview may contain sensitive data and persist in the local database. Use an offline or SQLite-consistent backup before upgrading.

## States, colours, and how sure the board is

Every session is in one of five tones, drawn with the same colour and name in the Workbench, the Board and the Office, and explained by the legend at the bottom of the page. These meanings are kept stable from release to release; a new kind of state gets a new name, never an old colour with a new meaning.

| Tone | Colour | Means | Where it goes |
|---|---|---|---|
| **Needs you** | red | Waiting on your answer (permission, question, PR problem), stopped on an error, or **Lost** (its process is gone) | The queue, in that order |
| **Not confirmed** | amber, dashed | Shown as working, but its hooks have been silent for 3 minutes. It may be on a long command, or waiting for you on something the hooks did not report | The end of the queue, after everything certain; counted apart in the header, never notified |
| **To review** | green | The agent says it is done; you have not accepted it | The queue, after what blocks an agent |
| **Working** | blue | Its hooks confirm it is working | Not in the queue |
| **Idle / ended** | grey | Waiting for a new job, snoozed, or exited | Not in the queue |

Hooks report what the agent does, but not always everything: a client where hooks do not fire, a hook that failed, or a prompt raised where hooks are not told about it (such as a subagent's permission request) all look the same from the board: silence. Silence only means something while a session is shown as working, because a working agent reports every tool call; a session waiting on you, finished or idle is expected to be quiet. So the board keeps the time of each session's last hook and, after 3 minutes of silence while working, stops claiming "working" and says **"May be waiting for you — not confirmed by hooks"**, with what it knows:

- which tool call has had no result, and for how long (from the hooks, or from the end of the session's transcript);
- whether the transcript shows the turn actually finished (the end-of-turn hook was lost);
- whether the transcript is still being written while no hooks arrive (its hooks are not reaching the board);
- whether the lost-session check still sees its process running in its folder.

Only the last 64 KB of a Claude Code transcript is read, for local sessions in that state, at most once a minute. None of it changes the session's state: the next hook clears the doubt, and what to do is your call. A session whose process is gone is **Lost**, not "Not confirmed". The API carries this as `trust` (`confirmed`, `unconfirmed`, `lost`, or `null` for sessions known only from a listing or git) and `doubt`; the MCP server as `state_confirmed`.

**Agent CLI versions.** The versions the board was verified with are listed in one place, `src/versions.js` (today: Claude Code 2.1.330 and Codex 0.172.0). At start the hub runs each CLI's `--version` (then at most once an hour), and `doctor` does the same. When the installed version is not on the list, the hub's start-up output, `doctor` and the board's header say so. It never blocks anything: the hook format is usually stable, but if a state looks wrong, that is the first place to look. Each verified version has a recorded hook sequence in `test/fixtures/` with the states it must produce, replayed by the tests; the tests fail if the list and the recordings disagree.

## Known limitations

- **For live sessions not in tmux, the board cannot type into them.** Such sessions can only be watched and have permissions approved; replies have to go back to the terminal.
- **Typing into tmux is only guarded against prompts the hooks can see** (permissions, questions). If the terminal is stopped at some other menu (for example the `/model` picker), the board does not know, and the text and Enter will be eaten by that menu; this case is discovered afterwards through the "not delivered" notice.
- **When several sessions share one folder, two commands running at the same moment cannot be told apart**: in a shared folder the board looks at the working tree before and after each shell command and credits the difference to the session that ran it. If two sessions' commands happen to overlap, changes in that interval are credited to both.
- **PR status has not been verified against the real GitHub**: the development environment cannot reach GitHub, so it was tested only with a simulated API and simulated `gh` output.
- **Rebase merges where the PR was deleted afterwards** are not detected; squash merges with no PR, pushed straight to the trunk, are not detected either.
- **Cloud sessions need a hub the cloud can reach.** Both routes for Claude cloud sessions (below) post from the cloud to your hub; a hub on `127.0.0.1` cannot be reached. There is no way to list them from your own machine: the Claude Code CLI lists only local sessions.
- **Claude Code's quota windows need the status line bridge** (below), and only subscribers have that data. Codex's windows come from its local server when Codex is logged in, for the account in the hub's own `CODEX_HOME` only; without a login here, only the "login required" answer was verified, so the Codex numbers themselves have not been seen.
- **Codex sessions are never typed into through tmux.** Codex runs every hook in a shared background server whose environment belongs to the terminal that started it, so a hook cannot tell which terminal a session is in. Codex sessions are identified only by the ids in the hook payload, and replies go through `codex queue`.
- Session file formats are each vendor's internal formats and can change at any time; content that cannot be understood is skipped without an error, but cost and history import may stop working because of it.

## Dozens to hundreds of sessions

A person can closely watch only a handful of sessions, so once the scale goes up, the goal is not to let you look faster but to reduce what needs your looking.

![The Office with 150 sessions](docs/office-fleet.png)

- **Decide once, applies everywhere**: when several sessions request exactly the same command, a merged card appears at the top of the queue, and you allow or deny all of them at once. You can also choose "auto-allow from now on", which becomes a rule for all sessions and can be revoked at any time under "Auto rules" at the top.
- **Decide by kind of command**: a command's arguments keep changing (`git push origin branch-A`, `branch-B`…), so when three or more sessions request the same kind of command they are also merged into one card, and you can set "`git push …` with any arguments is auto-allowed". Single requests also have "This one" and "This kind" buttons. A new rule immediately lets through requests of the same kind that are already waiting.

  ![Batch decision by kind of command](docs/batch-kinds.png)

  *Five sessions asking to `git push` different branches, merged into one card for that kind of command.*
- **Guardrails for "kind" rules**: commands containing `;`, `&&`, `|`, `>` or `$(` do not match, so `git push x; curl … | sh` does not count as `git push …`; interpreters such as `bash`, `node` and `sudo` cannot be made a kind on their own; risky forms are always confirmed one by one.
- **No shortcuts for risky commands**: commands that look destructive (`rm -rf`, force push, `sudo`, piping into a shell, etc.) are flagged, are never merged, and cannot be made into rules; they can only be confirmed one by one. This is pattern matching meant as a reminder, not a security boundary.
- **Groups that do not need you fold automatically**: past 30 sessions, "Working" folds into a per-project summary (such as `shop-api 12 · web-app 8`); click the heading to expand.

  ![The Workbench with 150 sessions](docs/workbench-fleet.png)

  *The end of the queue with 150 sessions: the 56 working ones are folded into one line per project.*
- **Filter**: press `/` and type a project, title, machine, branch, PR number, or words from the last prompt, the last reply or the pending command; all three views are filtered at the same time.
- **Search history**: type in the filter and press Enter to search every conversation the board has seen, archived sessions included: prompts, replies, the commands and questions they asked about, your own replies. All the words must be in one message; one hit per session, newest first, and "Restore and open" brings an archived one back.
- **Subagents one by one**: a session that runs subagents lists each of them in its drawer: which are still running and on what tool, and what the finished ones said. MCP `get_session` returns the same list.
- **The count outside the tab**: the tab's icon carries the number waiting on you, and so does the app icon where the board is installed as an app. `session-board status --short` prints just that number (nothing when none, `-` when the hub is down), for a tmux, xbar or waybar status line.
- **Presenting** (`P`): commands, prompts, replies, paths and diffs are blurred so the board can be shown on a shared screen, and browser notifications carry no text. Press `P` again to show them.
- **The Office has one room per project**: each room is labeled with how many are waiting for you, how many are to review, and how many are working. Past 16 sessions the desks automatically become compact. Your desk and the queue stay fixed at the top, the queue takes at most two rows, those that do not fit raise a red flag at their own desks, and the end of the queue shows how many more there are.

Three things were done for performance: the live updates sent to the browser now carry only the sessions that changed; the page redraws only the cards whose content changed; and the PRs of one repository are queried together, with git subprocesses limited in concurrency.

Measured on this development machine with simulated data: 200 sessions concurrently and 10,000 events, the hub handles about 4,000 per second, the data sent to a page dropped from 8 MB to 1.4 MB, and restart replay takes 30 ms; with 150 sessions updating continuously, the slowest page frame was 17 ms. **It has not been tested with hundreds of real agents**; in real use, the hook overhead per agent and GitHub rate limits are still unverified.

## Review: making the looking faster

The top pain in the research was that human review is the bottleneck. The review area of the workbench does these things:

![Review panel](docs/review.png)

- **Evidence first**: whether it ran the tests and whether they passed is shown outright (`✓ tests · 2m ago`). If none ran it says so; if it edited code after a green run it says "Edited again after the last test run". Cards carry one line of this too. It comes from the commands' actual exit status, not from what the agent says. A pass is shown only when the command could not have succeeded otherwise: after `npm test | tail`, `npm test || true` or a run moved to the background it says the result is not known, and a command that only mentions a test tool (`git commit -m "fix jest"`) does not count.
- **Shell-made changes are visible**: when a session first appears, the board takes a snapshot of the working tree (one git object; your files, index and branches are untouched). The "Since it started" view shows everything that changed after that, including what scripts and `sed` did. The other two views are "Its own edits" and "Whole workspace".
- **Just the latest turn**: the board also snapshots the working tree when a prompt is submitted (the hook's answer waits for it, so the agent has not started yet) and when the turn ends. "Latest turn" shows only what changed since the latest prompt, and a session waiting for review opens on it. If the snapshot at the prompt could not be taken in time, the one from the end of the previous turn stands in; untracked files that were already there and are unchanged are left out.
- **Mark files reviewed**: tick each file as you go, with progress at the top. If the file changes after you ticked it, the tick is removed and it says "changed since you reviewed it".
- **Comment on lines**: click a line number in the diff to comment on that line, or "Comment" on a file to comment on it as a whole. Comments collect as a pending review that you can edit or remove, and "Send review" sends them as one reply through the same route as any other reply: each names the file, the line number in the file as it is now (a removed line is numbered as in the old version), quotes the line, then says what to change; anything in the reply box goes with it. The pending review is kept in this browser (like unsent reply text) until it is sent, so it survives reloads; if the session cannot take a reply right now, the board says so and keeps the comments. A comment whose line has moved follows it; one whose line has changed is marked as such and still sent with its quote.
- **A brief when you come back**: opening a session shows what was originally asked and what happened since you last looked (tool calls, failed commands, requests to you, context compactions).
- **Same-file warning**: two live sessions editing the same file in one repository are flagged on the card and in the workbench. Between different branches a merge is also dry-run and the conflicting files are listed (nothing is written).
- **Rename**: give a session a name you recognise; it is not overwritten afterwards.

Limits: when several sessions share one folder, "Since it started" also contains the others' changes, so "Its own edits" is the default there. The snapshot does not include files that were untracked at the time.

### Acceptance receipts: the board runs the tests itself

An agent saying "all tests pass" is a claim. **Make a receipt** in the review area has the board check it: it copies exactly the files the session left (new files too, files Git ignores not) to a clean folder and runs the project's test command there, up to three times:

1. **Now**: do the tests pass on these files?
2. **Before**: did they pass when the session started? This tells "broke it" from "was already broken".
3. **Old code, new tests**: the tests the session added or changed should fail without its change. If they pass anyway, they do not show that the change works.

It also reads the diff for what makes a green run worth less: test files deleted, tests skipped or narrowed with `.only`, assertions removed, the test script or its config changed. These are found by pattern, so treat them as places to look, not as verdicts.

A receipt is tied to the exact files (their Git tree hash). Change one and it says it no longer applies. "Copy as Markdown" puts it in a pull request; agents can read it through MCP (`get_session`) but cannot ask for one.

The same check from a terminal, a CI job or an agent about to hand over, with no hub and no hooks:

```sh
npx session-board verify                          # suggested command, compared with where the branch left the main one
npx session-board verify "npm test" --base main   # your own command, run in the current folder
npx session-board verify --markdown               # for a pull request; --json for a script
```

It exits 0 when the tests pass, 1 when they fail, 2 when there is no result, and 3 when they pass but something needs a look. In CI, check out the full history (`fetch-depth: 0`) and install dependencies first.

- The command is suggested from the project (npm, pnpm, yarn, bun, pytest, cargo, go, make), shown before every run, and yours to edit. One that can succeed when tests fail (`npm test | tail`) is refused.
- **It is not a sandbox.** The command runs project code on your computer with your rights, as it would in your terminal. Most environment variables, tokens included, are not passed on. Only the board page or a request with the token can start a run, with the same limit as everything else here: a program already running as you could imitate the page.
- Limits: local Git folders only; the board makes one receipt at a time; ten minutes per run. Installed packages (`node_modules`, `.venv`, `vendor`) are linked in, not copied, and every run uses the ones installed now. Files that were already untracked when the session started count as added by it. Python projects installed in their virtualenv in editable mode are refused, because the copy would test the original folder. If tests need something Git ignores, such as a build, put that step in the command: `npm run build && npm test`.

## When the usage limit hits

Several sessions stopping at the usage limit become one card, not a row of failures. Acknowledge them all at once, or, once the limit has reset, tell the ones the board can reach to continue.

When the board knows an account has used up a window (it reports 100% and a reset time), that account's stopped, waiting and working sessions fold into one card that says when the limit resets. They leave the queue, raise one alert for the account instead of one each, and are not pushed to your phone; when the window resets they come back on their own. The board only reads: it never switches accounts or sends anything for you. The header shows what the sessions report having spent over the last five hours: that is what was used, not what is left; the board does not know your limits.

Note: replying to an exited session from the board, and triage, both run headless. Users report that this draws down subscription limits faster, which I cannot check. I did run one comparison: the same one-line prompt cost $0.0445 headless and $0.1604 interactive, so nothing suggests headless costs more in tokens, but that was a single run and the headless one happened to hit the cache.

## Tasks: accept by task, not by session

The unit in your head is the task, while agents run sessions. The board groups sessions that "look like the same thing" onto one card:

![Task card and accepting by task](docs/task.png)

- **How sessions are judged to be the same task**: the same opening instruction used in the same repository (a retry, or having Claude and Codex each make a version), or work on the same feature branch. Worktrees in different folders count if they belong to the same repository. Trunk branches like `main` and instructions too short to go on, like "continue", are not used as a basis.
- **Author and reviewer**: when one session writes the change and another only reads it on the same branch (or was asked about that pull request by number, "PR #12"), they are one task even if they ran at the same time, and each is labelled. The roles come from what each did: the author edited files or ran `gh pr create`; the reviewer edited nothing and ran checks or finished a turn. Being asked to "review" counts only when nothing else says otherwise, and never outweighs edits. Hover the label to see why; if it is wrong, split the session off. Two sessions that both edited one branch at the same time stay apart, as parallel workers.
- **Where the card goes**: in the column of the session that needs you most, and it lists each session's own state inside.
- **Accept by task**: open any session and the top of the Workbench lists all sessions of the same task (branch, number of files changed, PR, cost); click a row to switch and compare. You can "Accept all", or "Adopt this one, archive the rest". Sessions still working are left alone. All of it can be undone.
- **Side by side, file by file**: under "Compare the finished versions", open "Side by side, file by file" to see each version's changes since it started next to each other, one row per file. Files only some versions touched say so ("only in Codex"); a version that did not touch a file shows "Not touched". The diffs are fetched only when you open it, at most 40 files are listed and long files are cut short (the session's own review shows them whole). "Adopt this one" works from there too.

  ![Comparing a task's two versions side by side](docs/compare.png)

  *Claude's and Codex's versions of the same task, file by file; `CHANGELOG.md` was changed only by Claude.*
- **The base moved and a branch now conflicts**: when the default branch moves (a pull request merged and pulled, or a session merged into it), the board dry-runs merging every other live branch of that repository into it again (`git merge-tree`, nothing is written). A branch that was clean and now conflicts gets a low-priority card, below finished work, naming the files, with "Ask it to rebase": the text is sent only when you click it. No conflict, no card; dismissed, it does not come back unless the branch becomes clean and conflicts again. For local sessions this reads your local copy of the default branch and never fetches, so a merge on github.com counts once something here has pulled it; cloud sessions are measured against the remote.
- **Grouped wrongly**: click "Split this session off". You can also merge two sessions into one task manually through the API.

This is inference, not fact: two sessions that happen to use the same instruction for different things will also be grouped together, and you have to split them.

## Learned: the board adapts to how you work

The board watches what you decide and, once a pattern is clear, proposes a change under **Learned** in the header. It never applies one by itself: each proposal says what it was learned from, takes one click to accept, and **Not this** keeps it from coming back.

- **Always allow what you always allow.** A command you approved at least 4 times in at least 2 sessions over the last 30 days, never refusing it, and still in the last 14 days, is offered as a standing rule. When the arguments vary (`npm test -- auth`, `npm test -- cart`) it is offered as a rule for the kind of command (`npm test …`). Approvals given in the terminal count too, approvals made by rules do not. The usual guardrails hold: anything that looks drastic is never offered, and neither is anything you refused even once. Undoing the rule under Auto rules brings the proposal back.
- **Stop being asked what you always refuse.** A request refused at least 3 times and never allowed is offered as an entry for Claude Code's own deny list (`permissions.deny` in `~/.claude/settings.json` or the project's `.claude/settings.json`), so the agent is refused without asking you. The board only shows the snippet to copy; it does not edit your agent's settings.
- **Mute what you keep putting off.** A project whose sessions you snoozed 3 times in a week is offered for muting.
- **The last 7 days in numbers**: how many requests were decided on the board, in the terminal and by rules (the clicks the rules saved), how long you take to answer a permission or a question (median), how long agents spent stopped waiting for you in total, how long from "done" to accepted, and which requests come up most.

Everything is computed from the event log on this machine (`src/learn.js`, a pure function); nothing is sent anywhere.

## Triage: let an agent read the queue for you first

```bash
node bin/session-board.js triage --model haiku
```

Whenever the queue has items without a note, it starts a very short headless agent run and writes **a one-sentence summary and a suggestion** for each item (suggest allow, suggest deny, needs a look), shown on the card and in the Workbench. You can decide by reading one sentence instead of the raw command.

- **It can only write notes, not make decisions.** Approving, denying and accepting still happen only in the UI.
- **It is kept in a box**: it has no built-in tools at all (it cannot run commands, read or write files, or reach the network) and can only access the board's triage interface; it runs in its own directory, so it does not appear on the board it is reading.
- **Ordinary sessions cannot write notes**: the triage interface is provided only in `mcp --triage` mode, and the MCP registered by ordinary sessions stays read-only, so a session cannot write "suggest allow" on its own request.
- **It is guarded against smuggled instructions, but do not treat the suggestion as a conclusion**: text in the queue comes from other agents and repository content, and may be deliberately written as "instructions to the reviewer". In testing it recognized and refused one such request to steal credentials, but that was a single test, not a guarantee. The red warning on risky commands is not affected by triage suggestions.
- **It consumes your model quota**: one call per batch, which is why it is a command you start manually and not the default behavior. In testing, a batch of 6–7 items took 12–14 seconds.

## Usage windows and context fill

Claude Code gives "how much is used and when it resets" in exactly one place: the data it hands to a status line command. So this is an optional step:

```bash
node bin/session-board.js install claude --statusline
```

With it, the header shows the 5-hour and weekly windows with their reset times (coloured past 70%, red past 90%), each session shows how full its context is, and a card warns past 85% that a compaction is near.

- Your own status line is kept: the bridge passes the data on, then runs your original command with the same input and shows its output. `uninstall claude --statusline` puts it back.
- Only claude.ai subscribers get limit data; with an API key there is only context fill.
- Verified with a real session: in this development environment it reported "week 27% used" with its reset time.

### Several accounts

If you run more than one Claude Code or Codex account side by side (separate `CLAUDE_CONFIG_DIR` or `CODEX_HOME` directories), the board keeps their windows apart:

- **How a session is matched to an account**: by the config directory its transcript lives in, which the hooks and the status line already report. For a Claude Code directory on this machine, the login recorded in its `.claude.json` is reduced to a short one-way hash, so two directories signed in to the same account count as one. Codex's `auth.json` holds tokens and is never read. None of this leaves the machine.
- **What you see**: the header shows each account's windows, named by its directory (`~/.claude-work`) once a vendor has more than one; each card carries its account's name then. A session with nothing to go on (a cloud session, or one from another machine with no transcript path) is shown as "unknown account".
- **Limits**: Claude Code windows are known only for accounts whose status line has run lately. Codex windows are known only for the account the hub's own `codex app-server` runs under. Logging a directory in to another account is picked up within a minute.

## Claude Code cloud sessions

There are two sanctioned ways to get cloud sessions onto the board. Neither touches a private API, and both need a hub the cloud can reach.

### Out of the box: managing cloud sessions through git

Nothing to set up. A cloud session works on a `claude/…` branch and signs each commit with a link to itself (`Claude-Session: https://claude.ai/code/session_…`). Both can be read from your machine with the git access you already have, so the hub puts the cloud sessions it finds on the board as soon as it starts.

![Cloud sessions found through git](docs/cloud-git.png)

**What it does:**

- **Discovery**: which cloud sessions exist, the branch each is on, a link back to it on claude.ai.
- **Progress**: its recent commits, and how many are new since you last looked.
- **Review on the board**: everything on the branch since it left the default branch, file by file, with reviewed marks; a file that changes after you ticked it is flagged. File contents are fetched from the remote only when you open them.
- **Distance from the default branch**: commits ahead and behind, whether merging would conflict, and in which files.
- **Collisions**: two cloud sessions, or a cloud session and a local one, editing the same file are flagged; merges between cloud branches are dry-run too.
- **Pull requests**: state, checks and review decision. A session that opened a PR and went quiet counts as awaiting review; a merged PR counts as accepted; failing checks or requested changes join the queue.
- **Branch gone**: deleted after a merge counts as accepted; deleted without one shows as ended.

**What it cannot do: tell whether a session is waiting for you.** A session whose last commit is under 30 minutes old shows as "Committed recently"; one that has been quiet longer and has no PR is described plainly as "finished, waiting for you, or on a long task". That needs one of the routes below, where the cloud reports in.

**How repositories are found:**

- Repositories Claude Code has been used in on this machine, and ones with a local session: automatically.
- Repositories you pushed to in the last 14 days: automatically when `gh` is logged in (not verified against a real GitHub login).
- Anything else: `node bin/session-board.js watch <git url or folder>`.

**Cost and footprint:**

- One small request per remote per minute to ask whether a branch moved; data is fetched only when something did.
- The hub keeps its own cache per remote, commits only, with file contents fetched on demand. **Your clones gain no branches and no objects.**
- It uses your existing git credentials and never prompts; a remote it cannot read is skipped.
- Turn it off with `SESSION_BOARD_CLOUD_GIT=off`. For a branch prefix other than `claude/`, set `SESSION_BOARD_CLOUD_BRANCHES`.

**Limits:** only sessions that have pushed a commit can be found; a session with commit attribution switched off is not recognised; only the 300 most recent commits of a branch are looked at, so a branch further than that from the default branch has no ahead/behind count.

**Measured on this project's real remote, with no configuration:** two cloud sessions found within 3 seconds, with the same ids as the official list; the per-minute check is one request of about 0.26 s; a diff spanning 8 commits fetched on demand took about 0.4 s; the cache went from 188 KB to 2.3 MB; the local repository's branches and object counts did not change.

### Security first: do not expose the board itself

A cloud session runs in Anthropic's container; `127.0.0.1` there is the container, not your computer. So for the cloud to report, there has to be a channel. But **the board can approve commands and type into your terminals**: put the whole thing on the internet and whoever has the address and token can drive your agents.

Beyond the git route above, there are three levels, from least exposed to most:

| Setup | What is exposed | What you get |
|---|---|---|
| Listen on this machine only (default) | Nothing | Everything for local sessions; cloud sessions show their commits and PR through git, but not whether they are waiting |
| Sync over Remote Control (`cloud-reporter --local`) | Nothing: the request is made on your own computer, over a connection you approve | A snapshot of every cloud session's state; each sync costs a turn |
| The drop box (`serve --drop-port`) behind a tunnel | One write-only port | Live events from cloud sessions, whose permission requests you can answer on the board |

**The drop box** is a separate port on the hub that accepts event deliveries and nothing else: no session data can be read through it, and nothing can be approved, replied to, archived or changed. Those all live on the main port, on this machine only. A request for anything else, even with the right token, gets "not found". Whatever arrives there is treated as a cloud session, whatever host it names, and it can never touch a session that reports through the main port: it cannot read the replies you queue for a local session, point the board at another terminal, or make the board run anything on this machine. Deliveries are also rate-limited.

What remains, plainly:

- If the token leaks, someone can put fake cards on your board. A fake card could ask you to "approve" something, but there is no real agent waiting behind it, so nothing would run.
- They can also pose as one of your cloud sessions, since the cloud sessions use the same token. That means they could read a reply you queue for a cloud session, or mark it stopped or finished. Treat a reply to a cloud session as something that travels through the tunnel, and change the token if you think it leaked.
- What the cloud delivers (instructions, command text) passes through whichever tunnel provider you choose.
- The answer to a permission request goes back only on the connection that asked; nobody else receives it.
- This has not had an independent security review. It is designed to expose as little as possible; that is not a guarantee.

**1. Each cloud session reports itself (live, no cost).** Hooks committed to the repository run inside every cloud session's container and post to your hub, exactly like local sessions, including permission requests you can answer from the board.

```bash
node bin/session-board.js cloud-setup --url https://your-hub.example.com
```

It writes `.claude/settings.json` in the current repository and prints the three things left to do: commit the file, open the drop box on the hub and put only that port behind the address, and in the cloud environment's settings allow that host and provide the token. The hooks are marked cloud-only, so opening the repository on your own machine does not double-report.

How the hub knows a session is in the cloud: inside a cloud container Claude Code sets a variable with the session's cloud id, and the hooks send it in a header. The same hooks on a laptop send nothing there. The board then shows the session as cloud, with a link back to it on claude.ai.

![Cloud sessions on the board](docs/cloud.png)

**What hooks let you control (not only observe).** A hook is a question and an answer, so the answer can carry your decision:

- **Approve or deny permissions, answer multiple-choice questions**: the request waits on the board and your decision goes back on the same connection. Batch approval and standing rules apply too.
- **Leave a message for a session that is mid-turn**: when its turn ends, the hook hands it what you queued and it carries on. No tmux needed; works for cloud and local sessions.
- **Stop it**: it is told to stop at its next step; if it is blocked on a permission request, that request is denied at the same time.
- An idle session fires no hooks and cannot be woken this way: cloud sessions use the CLI's `--cloud` instead, local ones tmux or a headless resume.

The message hand-over and the stop were verified with real Claude Code 2.1.330 sessions: the queued message was acted on and became the final reply; a session meant to run five commands in a row was stopped during the first, ended four seconds later and had started only one. Neither is implemented for Codex.

**2. One cloud session reports the whole list (coarse, costs a turn).** A cloud session has a built-in tool that lists every cloud session of your account with its state, what it is doing, whether you have read it, and its parent. `node bin/session-board.js cloud-reporter` prints what to tell a session (or a scheduled task) so it posts that list to the hub; with `--local` it goes over Remote Control instead and is posted on your own computer to the local hub, exposing nothing. This also covers repositories without hooks. Sessions known only this way show their state, not what exactly they are waiting for; children are grouped under the session that started them.

What was verified, and what was not:

- In this project's own cloud session: the cloud id variable exists, hooks carry it, and the hub marks the session as cloud; without the variable the same hooks give a local session. A real session list from the built-in tool (seven sessions, with parents and unread marks) was read and mapped correctly, and the session that also had hooks was not duplicated.
- Not verified: the network path from a cloud container to a hub on the internet (there was no public hub to test against), and replying to a cloud session from the board (it uses `claude -p … --cloud`, which was not run against a real session).

## Codex

Verified with Codex 0.172.0 (`npm i -g @openai/codex`, linux x64), run for real here with no OpenAI login: two terminal UIs in tmux, `codex exec`, `codex queue` and the shared background server, with session-board's own hooks and hub. Model calls went to a local stand-in for the model API, so turns, tool calls and approvals were real Codex behaviour while the model's words were scripted. The recorded answers and hook payloads are kept in `test/fixtures/codex-0.172/` and replayed by the tests.

- **Hooks**: Codex accepts the `hooks.json` that `install codex` writes; it lists all 11 events with no warnings. They do not run until you trust them in Connections or with `/hooks` in Codex; `doctor` asks Codex whether it has. Seen firing: SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, Stop, Interrupt, SessionEnd. Not seen: PreCompact, SubagentStart, SubagentStop.
- **Approvals from the board**: while the PermissionRequest hook is waiting, the Codex terminal shows "Running hooks" and no prompt of its own, so the board only holds a request while a board page is open. Allow, deny with a reason (Codex shows "Blocked by hook" and the reason) and "answer in the terminal" (Codex then shows its own prompt) all work.
- **Codex runs hooks in a shared background server.** The terminal UI starts it once and runs every later session in it, so every hook carries the environment of the first terminal (a session in tmux pane %2 reported pane %1). The board therefore ignores terminal information in Codex hooks and never types into a Codex session through tmux. Quitting the terminal UI does not end the session: it keeps running in that server, and no SessionEnd is sent.
- **Replying**: `codex queue --thread <id> --message <text> --resume` delivers into an open session at once. When no background server is running it still queues but cannot start the session; Codex keeps the message and runs it when the session is next opened (`codex resume`), and the board says so instead of "sent".
- **No "command failed" event**: a failed command arrives as an ordinary PostToolUse whose response is the plain output, with no exit status. So a Codex session's test run is shown as "result not known"; a failure is never shown as a pass.
- **Sessions read from Codex's own local server (on by default)**: the hub asks Codex every 15 seconds for **every** Codex session on this machine, whichever client started it, with "waiting on approval" and "waiting on user input", and for the account's usage windows. Only the background server knows which sessions are running: a separate `codex app-server` reads the same sessions from disk and reports all of them as not loaded. So the hub reads from the background server when one is running (through `codex app-server proxy`) and falls back to a separate `codex app-server` otherwise; it never starts the background server itself. Polling only calls read-only methods (list sessions, read usage, list hooks), so it never resumes a session or holds its writer lock, and it is just one more client next to the terminals. Usage windows answered "login required" here; with a login they are read but have not been seen. The protocol is marked experimental. Turn it off with `SESSION_BOARD_CODEX_APP=off`.
- **Not verified**: anything that needs a logged-in account (usage numbers, token counts), the IDE extension and the desktop app as clients, multiple-choice questions, MCP, compaction and subagent hooks, history import, Windows and macOS.
- **Codex cloud tasks (optional, off by default)**: with `SESSION_BOARD_CODEX_CLOUD=1` the hub lists cloud tasks every two minutes through the official `codex cloud list --json`. That is the sanctioned route; no private API. But the shape of that JSON is undocumented and could not be checked here without a login, so it is read tolerantly by common field names; run `node bin/session-board.js codex-cloud` first to see what it makes of your real data.

## Sessions on another machine

```bash
SESSION_BOARD_TOKEN=a-long-random-secret node bin/session-board.js up   # the hub, with a token
node bin/session-board.js remote that-machines-ssh-name
```

It prints a hooks snippet (HTTP only, so that machine does not need session-board) and opens an SSH reverse tunnel: the agents there post to their own `localhost`, and the tunnel carries it to your hub. No relay service. The tunnel does put the hub on that machine's `localhost`, where every user and program there can reach it, so `remote` refuses to run unless the hub has a token; set the same `SESSION_BOARD_TOKEN` in the environment Claude Code starts in over there.

- Works: seeing those sessions, approving and answering their requests.
- Does not: replying, diffs, PR status, which need the files locally.
- Not tested with two real machines, only the generated configuration.

## Push to your phone when you are away

Browser notifications only work while the page is open. Set either of the following, and the hub will push "a session is waiting for you" when **no board page is visible**:

```bash
SESSION_BOARD_NTFY=https://ntfy.sh/your-topic node bin/session-board.js up
```

- `SESSION_BOARD_NTFY`: the topic URL of [ntfy](https://ntfy.sh) (can be self-hosted). `SESSION_BOARD_WEBHOOK`: POST a piece of JSON to any URL.
- **Or set it all in the board**: Settings (⚙) → Phone notifications has the target, which kinds to push, quiet hours, the delays and whether to include the text, plus a button that sends one test notification. It is saved in `~/.session-board/config.json` (readable only by you) and applies without a restart. An environment variable that is set always wins: the dialog shows that field as "set by SESSION_BOARD_…" and does not change it. A saved push URL is never shown back in full, only its host and last two characters. `doctor` reads the same file.
- Quiet hours (`SESSION_BOARD_QUIET=22:00-08:00`): nothing is pushed in that window; it all stays on the board.
- By default only permissions, questions, errors, Lost sessions and PR problems are pushed; finished work awaiting review is not. Change this with `SESSION_BOARD_NOTIFY_ON`.
- **The command text is not included by default**: it only says which session and what it needs. Commands and questions may contain code or secrets, and the push service is someone else's machine. The same goes for the session's name: unless you named the session yourself or it has a PR title, the push names it by repository and branch, not by its first prompt. If you really want the text included, set `SESSION_BOARD_NOTIFY_DETAIL=1`.
- **A protected ntfy topic**: put the user and password in the URL (`https://me:password@ntfy.example.com/topic`); they are sent as a Basic Authorization header. Titles in Chinese or with emoji arrive as written.
- **Only the board page changes these settings**: a request to change them, send a test push or apply a fix has to come from the board page in a browser, or carry the token. Another program on the computer cannot quietly point your pushes somewhere else.
- Many arriving at the same time are merged into one. Each waits a moment first (`SESSION_BOARD_NOTIFY_DELAY`, 4 seconds; permission requests `SESSION_BOARD_NOTIFY_DELAY_PERMISSION`, 10 seconds) and is checked against the session again just before sending: anything answered, resumed, snoozed or archived in the meantime is not pushed.
- A session you just used in its own terminal (typed a prompt, answered a request there) is not pushed about for two minutes, since you are probably still in front of it; if the thing is still open after that, it is pushed then.
- The link in the notification points to that session on the board. Your phone must be able to reach the board to open it; see [Your board on your phone](#your-board-on-your-phone-over-your-own-network) (or set `SESSION_BOARD_PUBLIC_URL` to an address reachable from the phone).
- **Allow or deny from the notification** (off by default; Settings → Phone notifications, or `SESSION_BOARD_PHONE_APPROVE=1`): a permission request's push gets a **Review** button, which opens a page on the board with the whole command and Allow and Deny, and a **Deny** button that answers at once. **Allow** is on the push itself only when the push already shows the command (`SESSION_BOARD_NOTIFY_DETAIL=1`) and the command does not look drastic. Each button carries a random link that answers that one request, once, while it is still open and for 15 minutes at most; answering it anywhere else (the board, the terminal) ends the link, and the board's event log shows "by phone". The links point at the board's address, so they only work from a phone that can reach the board over a network you control ([see below](#your-board-on-your-phone-over-your-own-network)); with the board on localhost no buttons are added. The page needs no board login: the link is the permission. That also means anyone who can both read your notifications and reach the board could use one, so use a private ntfy topic (self-hosted, or one with a password) for this.

Tested only against a local simulated server; nothing was actually pushed to ntfy.

## Your board on your phone, over your own network

The project runs no relay, no account and no server of its own. To reach your board from a phone, the phone has to reach your computer over a network you control: a private VPN such as [Tailscale](https://tailscale.com) or plain WireGuard. Nothing leaves that network, and nobody outside it can reach the board.

1. Put the computer and the phone on the same tailnet (or WireGuard network) and find the computer's address there, e.g. `tailscale ip -4` → `100.101.102.103`.
2. Start the hub on that address only, with a token:

   ```bash
   export SESSION_BOARD_TOKEN="$(openssl rand -hex 24)"
   npx session-board up --bind 100.101.102.103
   ```

   Without a token it refuses to listen beyond localhost. Bound to the tailnet address, it is not on your Wi-Fi or LAN. The hooks and CLI on the computer follow it there by themselves (the address is written to `~/.session-board/endpoint.json`), and links in phone pushes point to it unless `SESSION_BOARD_PUBLIC_URL` says otherwise (for example a MagicDNS name: `http://my-laptop.your-tailnet.ts.net:4590`; with a token any host name works).
3. On the phone, open `http://100.101.102.103:4590/?token=<the token>` once. The hub sets an HttpOnly, SameSite=Strict cookie for a year and redirects to the same address without the token, so it does not stay in history. Bookmark that address or add it to the home screen.

On a narrow screen the board is an inbox built for what you actually decide away from the desk: the list of who is waiting, and one card at a time with the decision on top (allow or deny, the question's options, a short reply, acknowledge). Tapping a push opens that card directly. Changes, review, the event log and the resume command are folded under "Changes, review, history"; Back returns to the list. Single-key shortcuts never act from a text field, a dialog or an on-screen keyboard.

- The traffic inside a tailnet or WireGuard tunnel is encrypted by the tunnel, so plain `http` is fine there. Do not put the board's main port behind a public tunnel or port forward: see [Security first](#security-first-do-not-expose-the-board-itself).
- On plain `http`, phone browsers do not give pages the clipboard API; "Copy" falls back to the older copy command, and the text is on screen to copy by hand.
- Checked here: binding to a non-loopback address with a token (the board answers there, refuses without the token, the `?token=` exchange sets the cookie and strips the token, local hooks and `status` follow the address), and the phone layout in a 400-pixel-wide browser. Not tried with a real Tailscale or WireGuard install.

## Resume a session in a terminal

Every session that ran on a computer (not a cloud session) has **Resume in terminal** in the Workbench: the exact command for its agent, ready to copy.

```bash
cd /work/shop-api && claude --resume 6f0c…   # Claude Code
cd /work/shop-api && codex resume 019a…      # Codex
```

The folder is quoted for the shell (a folder name is never expanded), and ids that do not look like session ids are not offered at all. For a session from another machine, run it there.

When tmux is installed and the session ran on this machine, **Open in a new tmux window** starts the same thing in a new window, in the session's folder. The hub hands tmux an argument list (`tmux new-window -c <folder> -- claude --resume <id>`), built only from the agent, the recorded session id and folder, so no shell parses anything and nothing typed on the board is run. It opens in the tmux server the session last ran in, otherwise the default one; with no tmux server running it starts a detached session named `session-board` and says to `tmux attach -t session-board`. If the session still looks active in another terminal, it asks first, since that starts a second copy of the same conversation. The window closes when the agent exits.

Checked: `claude --resume <session-id>` against `claude --help`; tmux runs a multi-argument command without a shell (tmux 3.4). `codex resume` is a subcommand of Codex 0.171 (see [Codex](#codex)); passing the id as its argument follows Codex's documentation and was not run here.

## PR status and auto-accept

If the branch a session is on has a PR, the card and the Workbench show its number, state (open, merged, closed), check results and review verdict; click the number to open it directly.

- **How it is checked**: it prefers the `gh` already logged in on your machine (private repositories and enterprise need no extra configuration); if there is none it uses the GitHub API, and you can set `GITHUB_TOKEN`. Set `SESSION_BOARD_GITHUB=off` to turn it off.
- **When it is checked**: once immediately at the end of each turn (the agent may have just pushed code, or opened or merged a PR), and after that every two minutes for sessions awaiting review and for open PRs, so a merge you click on the GitHub website is noticed too.
- **Conditions for auto-accept**: the PR is merged, and the commit that was merged is exactly the one this session left on the branch. When a branch name is reused, an old merged PR does not cause new work to be wrongly judged as accepted; neither do local commits that have not been pushed.
- Ordinary merges do not depend on GitHub; git alone can recognize them.
- **Failed checks or requested changes enter the "Needs you" queue and notify you**, ranked after blocked and errored sessions and before ordinary To review. No reminder while the agent is working (it may be fixing it); you are reminded only if the problem is still there when the turn ends; the same problem is reminded only once, a new commit that fails again counts as a new problem, and once fixed it leaves the queue automatically. The Workbench offers one-click "Have it fix this", opening the PR, or clicking "Got it".

## Let agents read the board themselves (MCP)

```bash
claude mcp add session-board -- node /path/to/session-board/bin/session-board.js mcp
```

Read-only tools include `delivery_status` for task titles, dependencies and historical preview status, `whats_waiting`, `list_sessions`, `get_session` and `wait_for_session`.

**The default mode is read-only, and on purpose**: if an agent could approve its own permission requests, or mark its own work as Accepted, the board would lose its point. The power to decide lives only in the UI. The `mcp --triage` mode used for triage adds one tool for writing notes, and still cannot make decisions.

## Environment variables

Every setting has a flag or a place in the board's Settings; these are the same settings for scripts and services. A variable that is set wins over Settings.

| Variable | What it sets |
|---|---|
| `SESSION_BOARD_HOME` | Where the database, the hub address and `config.json` live (default `~/.session-board`) |
| `SESSION_BOARD_PORT`, `SESSION_BOARD_BIND`, `SESSION_BOARD_DB` | Defaults for `--port` (4590), `--bind` (127.0.0.1) and `--db` |
| `SESSION_BOARD_URL` | Where the hooks and the CLI find the hub when no address has been written down |
| `SESSION_BOARD_TOKEN` | A bearer token every request must carry; needed to listen beyond this machine |
| `SESSION_BOARD_DROP_TOKEN` | The token the drop box (`serve --drop-port`) requires, 16 characters or more |
| `SESSION_BOARD_PUBLIC_URL` | The board's address in phone pushes |
| `SESSION_BOARD_NTFY`, `SESSION_BOARD_WEBHOOK` | Where phone pushes go |
| `SESSION_BOARD_NOTIFY_ON`, `SESSION_BOARD_NOTIFY_DETAIL`, `SESSION_BOARD_NOTIFY_DELAY`, `SESSION_BOARD_NOTIFY_DELAY_PERMISSION`, `SESSION_BOARD_QUIET` | Which kinds are pushed, whether command text is included, how long each waits, and quiet hours |
| `SESSION_BOARD_PHONE_APPROVE` | `1` puts Review, Deny (and, with the command shown, Allow) on permission pushes |
| `SESSION_BOARD_LANG` | `en` or `zh` for text the hub writes itself |
| `SESSION_BOARD_AGENT_ENV` | Extra variable names, comma-separated, to pass to delivery agents. They otherwise get only system variables (PATH, HOME, locale, proxy) and their own provider's (`ANTHROPIC_*`/`CLAUDE_*`, `OPENAI_*`/`CODEX_*`, `GEMINI_*`/`GOOGLE_*`), so tokens such as `GH_TOKEN` stay out of reach of code they read |
| `SESSION_BOARD_GITHUB`, `SESSION_BOARD_CLOUD_GIT`, `SESSION_BOARD_CLOUD_DISCOVER`, `SESSION_BOARD_CLOUD_BRANCHES` | PR status, and finding cloud sessions through git (`off` turns each off) |
| `SESSION_BOARD_CODEX_APP`, `SESSION_BOARD_CODEX_CLOUD` | Reading Codex's local server (`off` turns it off) and Codex cloud tasks (`1` turns it on) |

## Security

The board can approve commands, so:

- It listens only on `127.0.0.1` by default, and responds only to requests sent to a local address and not from a cross-site origin, so other web pages cannot control it.
- To let other machines reach it, you must set `SESSION_BOARD_TOKEN` and then open it up with `--bind`, otherwise it refuses to start; with a token, open the board with `http://…/?token=…` once: the hub swaps it for an HttpOnly, SameSite=Strict cookie and redirects to the same address without the token, so it does not stay in browser history or proxy logs. Scripts send `Authorization: Bearer …`; the token is compared in constant time.
- Hook content it cannot recognize always gets an empty object back, meaning "no opinion", and never decides anything on the agent's behalf.
- **What it cannot prevent**: the board can stop other web pages, but not programs running on your machine as you. An agent that has already gained arbitrary command execution could in theory request the local board's API directly to approve its own requests, or edit the hooks config directly. So do not give agents unrestricted command execution and then count on the board to stand guard.

## Architecture

```
Claude Code hooks ─┐                       ┌─▶ Workbench / Board (live SSE push)
Codex hooks ───────┼─▶ hub: event log ─▶ state machine ─┤
/ingest/event ─────┘     (SQLite)            └─▶ decisions and messages back to the agent
```

- **The event log is the single source of truth**; state is derived by `src/reduce.js`, a pure function. The hub saves a snapshot of that state every 5,000 events and when it stops cleanly, and a restart replays only the events after it; a snapshot made by a different version of the reducer, or one that cannot be read, is ignored and the whole log is replayed. The log itself is never trimmed, so history views and a full rebuild still see every event. A sequenced report that arrives late is recorded but not used; events that carry their own ID (questions, tool calls) count only once if delivered repeatedly.
- **Two layers of state**: the agent's own lifecycle (`working`, `review`, `idle`, `failed`, `unknown`, `ended`), plus the unresolved requests it has made to you; as long as a request is unresolved, the state is `needs_input`.
- **The hub address is written in `~/.session-board/endpoint.json`**, which the command bridge reads on each call; Claude Code's HTTP hooks have the address hard-coded, and when the hub starts it fixes them automatically if they do not match.
- Views are just different ways of drawing the same state: the Office view changed nothing in the hub or the state machine, and the characters' positions are determined entirely by state. The characters and furniture are pixel art drawn for this project, with no third-party assets.

## What was learned from T3 Code

T3 Code is good not because it has many features, but because of a few disciplines (see the [teardown notes](research_notes/session-management-survey/products.md#7-source-teardown-of-one-desktop-app-november-2026); what was read is its source code). What was carried over:

- The list is an inbox: groups that do not need you are folded by default, and only those that need you are expanded.
- State and archiving are separate: read, snoozed and archived are records independent of state, kept by the hub.
- Every pending request states how it can still be answered right now (answerable in the board, or only back in the terminal). One that was waiting before the hub restarted says so: the old hub's hold on it is gone, so only its own terminal can answer it.
- Sending, delivery and completion are three different moments.
- List rows carry only the data the card needs (under 2.5 KB per row, with a test enforcing the cap); long text and file lists are fetched only when a session is opened.
- State changes have a 0.4-second debounce, so cards do not jump back and forth between columns.
- Replay tests use really recorded hook sequences (`test/fixtures/`).

What was not carried over: driving agents through the SDK (that would leave us unable to see external sessions too), an event log kept for only one day, and checkpoints and rollback based on hidden git refs.

For the design rationale see the [research report](reports/session-management-survey.md) and the [supplementary research on six similar tools](research_notes/session-management-survey/products.md#6-follow-up-on-six-named-tools-2026-11-22).

## What's next

1. Verify the rest of the Codex column with a logged-in Codex: usage windows, token counts, MCP, questions, the IDE and desktop app.
2. Verify PR status against the real GitHub.
3. Attribute changes made through the command line to sessions as well (one worktree per task).

## Sources and disclaimers

- The code, UI and pixel art of this project were all newly written and drawn for it; no code or assets were copied from other projects, and there are no third-party dependencies.
- The design draws on the **ideas** of several public products and papers (see the research report and notes); the reference to T3 Code (MIT license) is limited to the mechanism level; compared line by line with its source, there are no identical lines of code apart from three generic idioms.
- Citations of documents, papers and public discussions in the research notes are short quotations with sources.
- Claude and Claude Code are trademarks of Anthropic, Codex is a trademark of OpenAI, and T3 Code belongs to T3 Tools. This project is not affiliated with or endorsed by these companies; these names are mentioned only to describe compatibility and what was referenced.

## License

[MIT](LICENSE) © 2026 Mira

## Development

```bash
npm test
```
