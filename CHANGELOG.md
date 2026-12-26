# Changelog

## 0.2.0 (unreleased)

The two lines of development since 0.1.0 are combined, and a review of the
result closed several ways around the board's own promises.

### Added

- Clean up worktrees (Delivery header): lists the worktrees the board made
  for runs and removes only the ones you tick. Uncommitted changes and folders
  still in use stay; a branch whose commits exist nowhere else is kept.
- `session-board verify`: an acceptance receipt from the command line for any
  Git folder, with no hub or hooks. Compares with the main branch or `--base`;
  prints text, Markdown or JSON; the exit code says how it went.
- Acceptance receipts: the board runs the project's tests itself on a clean
  copy of the files a session left, on the files as they were before, and runs
  the new tests against the old code. It also lists deleted, skipped or
  weakened tests, and ties the result to the exact files. Any one-line test
  command; copy as Markdown for a pull request.
- Allow or deny from the phone notification (off by default,
  `SESSION_BOARD_PHONE_APPROVE=1` or Settings): permission pushes get Review
  and Deny, and Allow where the push shows a harmless command. Each link
  answers one request, once, for 15 minutes at most, and only from a phone
  that can reach the board.
- Search history: Enter in the filter searches every conversation the board
  has seen, archived sessions included (`GET /api/search`).
- Subagents one by one in the drawer and in MCP `get_session`: which are still
  running and on what, and what the finished ones said.
- The waiting count on the tab icon and the installed app's badge, and
  `session-board status --short` for status bars.
- Presenting mode (`P`): private text blurred for a shared screen.

- Learned suggestions: standing rules for what you always approve, deny-list
  entries for what you always refuse, and mutes for projects you keep
  putting off; plus the last week's numbers.
- Mute a session or a whole project: it still queues, but never pushes or
  beeps.
- Permission-mode badges; modes that skip approval are shown in red.
- A turn that ends while subagents run stays Working until they finish.
- Snapshots of the folded state, so a restart no longer replays the whole log.
- Settings and health in the board, with a first-run checklist and history
  import.
- Usage windows by account; sessions whose account is at its limit are held.
- Inline review comments, latest-turn diffs, side-by-side comparison of
  versions, author and reviewer roles, rebase requests.
- Phone inbox layout, resume in a terminal, remote access over your own
  network.
- Codex: live state from its app server; verified against Codex 0.172.
- `npx session-board up` and a one-step uninstall.
- CI on Linux, macOS and Windows, and on old Node versions that must refuse.
- `session-board demo --clear` takes the demo's sessions off the board again,
  and `--version` prints the version.

### Security

- Delivery's local test runs copy the tree into `~/.session-board/tmp` (0700),
  not the shared temp folder: under `/tmp`, Node looked for packages up to
  `/tmp/node_modules`, which any user of the machine can create, so a test run
  could load another user's code or be made to pass.
- On Windows, replies that start Codex or Claude (`codex queue`, cloud, resume)
  run the agent's `.exe`, or the script its npm shim starts, with this Node;
  never through `cmd.exe`, which would read the reply's text as its own.

- `session-board remote` refuses to run without `SESSION_BOARD_TOKEN`. Its SSH
  tunnel puts the hub on the other machine's localhost, where without a token
  every user and program there could read the board and approve requests.
- The drop box holds at most 50 requests open at once; past that the agent asks
  in its own UI, so a leaked drop token cannot tie up the hub's sockets.

- Push settings, the test push and the fixes in Settings take a request from
  the board page itself (same origin, JSON) or the token. Before, any program
  on the computer could point the phone pushes at an address of its own.
- `~/.session-board` is kept at 0700 and the database, its WAL files and the
  config at 0600, tightened on every start. They were 0755 and 0644, so other
  users of the machine could read every prompt and command.
- Without "include the text", a push no longer carries the first line of the
  prompt as its title; it names the session by repository and branch unless
  you named it or it has a PR title.
- A failed push no longer reports the push address, which can hold a password.

- "Open in tmux" passes the folder and window name to tmux as literal text.
  A folder named with a tmux format such as `#(command)` no longer runs that
  command when its session is opened.
- A token in a repository's remote address (`https://user:token@host/…`) is
  no longer put on git's command line, where every user of the machine can
  read it in the process list, nor written into the board's own git cache. It
  is handed to git through the environment by a credential helper.
- The board's git calls in a delivery worktree go through the git directory
  that worktree was made with, found from the original repository. An agent
  that swaps the worktree's `.git` for its own can no longer make the board
  run a command of its choosing through a filter, pager or other config.
- A standing rule or "allow for this session" no longer covers a Bash call
  that asks to run outside the sandbox, or carries anything besides the
  command, a description, a timeout and running in the background.
- Pushes that overwrite or delete remote branches without `--force`
  (`+main`, `:main`, `--delete`, `-d`, `--mirror`, `--prune`), `git branch
  -D` and `gh repo/release delete` count as drastic: never batch-approved,
  never covered by a rule.
- The learner proposes the narrowest kind of command you approved: four
  `aws s3 ls …` approvals propose `aws s3 ls`, not `aws s3` (which would
  allow `aws s3 rm`). Multi-level tools (aws, gcloud, gh, kubectl, docker,
  terraform, …) need three words.
- The drop box no longer takes what the hub works out itself (working-tree
  snapshots, base checks, attributed files, settled and lost sessions), and
  a usage report keeps only the model, token counts and cost, each of the
  right type.
- The drop box (and `/ingest/event`) no longer accepts decision events, so a
  cloud session holding the drop token cannot approve its own commands or
  queue a reply as you.
- Standing rules are matched against the whole command, not the 400
  characters a card shows.
- Rules for a kind of command cannot hand over an interpreter, an inline
  script or a config switch (`bash -c`, `node -e`, `npx -y`, `git -c`,
  `env FOO=1`, `find`, `awk`, `sed`, `xargs`).
- "Allow for this session" never covers a command that looks drastic, and a
  drastic command is never part of a batch decision.
- The board token stays out of URLs and is compared in constant time.
- What the drop box delivers is always treated as a cloud session and can
  never reach a session that reports through the main port: a leaked token
  cannot read replies queued for a local session, redirect its typing, hold
  back its reports, or have the board run a command for it.
- A permission request is checked for risk across its whole command, so a
  drastic tail past what the card shows is flagged; a command cut short on
  the card is decided one at a time.
- A session id that could be read as a command-line option gets no reply
  route that puts it on a command line.
- Delivery agents no longer inherit the board's whole environment. They get
  system variables and their own provider's, so a repository or CI log they
  read cannot get them to use `GH_TOKEN` or other tools' keys.
  `SESSION_BOARD_AGENT_ENV` passes anything more they need.

- A repository whose `origin` URL starts with `-` (for example
  `--upload-pack=<command>`) could make the hub's cloud-branch scan run that
  command. Such URLs are now refused and every URL goes after `--`.
- A message that starts with `-` (a markdown list item, or `--some-flag`) is
  now passed to `claude -p` and `codex exec resume` after `--`, so it is
  always the message and never an option.
- A cloud session, or a report through the drop box, can no longer make the
  hub run git in a folder on this machine that happens to have the same path.
- Links that agents report (a PR, "Open in claude.ai") open only as https,
  and a cloud session's link only on claude.ai.
- Keys typed for a reply that disappears under the cursor (a permission
  request arrived) no longer reach the page's a/d/e shortcuts, and focus no
  longer jumps to the next session's look-alike Allow button.
- The learner no longer records a refused command as approved in the
  terminal when a parallel call of the same tool finishes: its slimmed read of
  tool runs now keeps the call's id and input.
- A rule for a kind of command can no longer start with a wrapper that runs
  whatever follows (timeout, nice, nohup, stdbuf, command, sudo …), a two-word
  launcher (npm exec, pnpm/yarn dlx, uv run …) or any interpreter (dash, ksh,
  pwsh, python3.12 …), and the learner no longer proposes one. Saved rules of
  that shape stop matching.
- A rule on a tool other than Claude's own covers only a call that carries
  nothing but the field the rule names, so options it never showed (an
  environment, a working folder) can't ride along.
- A permission request that arrived out of order and was not applied is
  answered at once instead of being held for minutes where nobody could see it.

### Fixed

- A receipt no longer counts a run with no tests left as a pass (Rust) or as
  broken tests (pytest); it says there is no result.
- The Connections window opens by itself only on an empty board, so it no
  longer covers a request that is waiting for you.
- Test evidence no longer shows a pass the command does not prove.
  `npm test | tail`, `npm test || true`, `npm test; echo done` and runs moved
  to the background now say "result not known"; before, they showed as passed
  even when tests failed. Commands that only mention a test tool
  (`git commit -m "fix jest config"`) no longer count as a test run, and a
  Codex test run says its result is not known instead of "No test run seen".
  Sessions already on the board are worked out again at the next start.

- The working-tree snapshot could miss a same-size edit made in the tick the
  index was written: the snapshot's copy of the index now keeps its times.

- Delivery no longer reports "Tests passed" for a project whose tests are not
  `node:test` (Jest, Mocha, Vitest): the board's `node --test` found only
  helper files there. Such a tree now gets "unsupported", not a pass.
- Replies on Windows through `codex queue`, Claude cloud sessions and resuming
  a finished session work: those routes could not start an npm-installed CLI.
- Importing history reads each session file line by line: a 220 MB transcript
  took 721 MB of memory and now takes 34 MB, and files past about 512 MB were
  skipped. Sessions already on the board are not read again.
- Claude Code hooks installed before the hub had a token are rewritten to send
  it when the hub starts (they were silently refused), and an `--http-only`
  install is kept that way instead of gaining the command bridge.
- What a delivery agent leaves running in the background (a dev server, a
  watcher) is stopped when the agent finishes, instead of changing the
  worktree after its result was taken.
- The publication view hashes new files in one git call (a few thousand took
  minutes), allows 64 MB of diff, and past 5,000 new files says to add them to
  .gitignore instead of failing on a buffer limit.
- `doctor` says when another app answers on the hub's port, instead of crashing.

- A quick second A no longer approves the next request in the same session:
  the pause after the drawer changes also covers a new request in one session.
- A command over several lines is never offered in a batch card, which showed
  only its first line.
- A, D and E do nothing in Board view or on the phone's list, where the request
  they would decide is not on the screen.
- On a phone, the session at the top of the list is no longer marked read
  without being opened, and "Mark unread" no longer undoes itself.
- Writing a line comment or an answer of your own keeps the drawer on that
  session when a new request arrives elsewhere.
- Folds stay as you left them when the drawer redraws: one whose count grows
  ("Event log (latest 11)") no longer closes, a collapsed file no longer opens.
- "Mark as reviewed" shows ticked at once instead of flipping back.
- "Tell N to continue" on the usage-limit card works the second time, and says
  why when some were not sent. "Allow all" cannot be sent twice.
- The wait time in the drawer counts up; event log lines and review verdicts
  are translated.
- A reply queued for the end of a turn is dropped, and shown as not handed over,
  when the session ends or is lost. It was handed to the session as a new order
  whenever it was resumed, even a day later.
- The board's snapshots of the working tree no longer take the git index lock,
  and its read-only git commands set `GIT_OPTIONAL_LOCKS=0`: an agent's own
  `git add` or `git commit` failed with "index.lock: File exists".
- A Codex thread known only from Codex's own server is no longer marked lost
  (and left lost) while Codex still runs it.
- Stopping a session is no longer counted as denying the command it was asking
  about, so it does not lead to a suggested deny rule.
- MCP `get_session` returns the files edited and the whole last prompt and
  message; `wait_for_session` polls that one session, not the whole board.
- "No pull request for this branch" is remembered for 45 seconds, a GitHub rate
  limit pauses REST lookups until it resets, and the list cache is bounded.
- `install claude --statusline` help says it installs only the status line.

- Pressing A (or D, E) twice quickly no longer decides the next request, which
  the board had just moved to and you had not seen. Keys wait a moment after
  the drawer moves on, and while a decision is on its way.
- After a decision, focus no longer lands on the next session's Allow button.
- "Open session" in the delivery view opens that session.
- Files named in Chinese (or anything outside ASCII) appear in Review.
- The reply field is not rebuilt mid-composition, so typing with an input
  method (pinyin, kana) is no longer cut off by live updates.
- Muting, unmuting and a permission-mode change redraw the card.
- The event stream is pinged every 20 seconds and the page reopens one that has
  gone silent, so a laptop waking from sleep does not show old requests as live.
- Error messages from the hub are shown in Chinese when the page is.
- ntfy titles in Chinese arrived as `%E9%9C%80…`; they are sent as RFC 2047
  encoded words, which ntfy decodes. A push URL with a user and password works.
- A status line set before session-board that ignores its input no longer
  crashes the bridge (EPIPE), and one that hangs is stopped after 3 seconds.
- A save in Settings no longer wipes a config.json that does not parse, keeps
  an edit made by hand a moment before, and two saves at once no longer share
  a temporary file.
- A tool call written as one line longer than 64 KB (a big Write) is still seen
  as waiting.
- A session pulled out of its task stays out when another session names it.
- Triage runs with a turn limit and stops after 10 minutes, and its MCP server
  runs on the same Node as the board.
- `endpoint.json` is written whole, so the hook bridge never reads half of it.
- A second hub started with the same home folder refuses to start while the
  first one answers, instead of taking over the address the hooks use.

- An archived Codex thread or cloud session was written to the log again
  every minute, for as long as Codex or the cloud kept listing it.
- Cloud branch scans and Codex polls no longer overlap: a slow one could have
  a second fetch into the same cache (and delete it mid-read), or close the
  first poll's connection.
- A Codex thread whose name had a character split across two reads (Chinese
  or an emoji) came through garbled.
- Finding the folders Claude Code is used in reads only the start of each
  transcript, not the whole file every minute.
- `serve` or `up` on a port in use, or an address that is not this
  machine's, says so in a sentence instead of crashing with a stack trace;
  `up` checks the port before it writes any hooks.
- `--port`, `--drop-port`, `--days`, `--sessions` and `--interval` are
  checked before anything else happens; `up --port abc` used to write hooks
  pointing nowhere.
- `demo`, `backfill` and `triage --once` with no hub running say so and exit
  with an error, instead of "fetch failed" or reporting success. An unknown
  command or agent name says what it was.
- `install codex` (or `claude`) refuses when that agent is not on the
  machine, instead of creating its config folder.
- A config file that is not valid JSON is named in the error.
- The backup of a config that did not exist before is an empty `{}`, not
  the board's own hooks; `uninstall` lists the backups it leaves, and
  `uninstall --dry-run` includes the status line.
- The help lists every command and option; the board has an icon; a GET on
  the accounts endpoint gets a plain "POST only".
- A tool call finishing closes only the request it was about: matched by
  the call's own id where the agent sends it, else by tool and input. A
  parallel Bash call finishing no longer clears another call's waiting
  request (nor records it as approved in the terminal), and never closes a
  pull request or rebase alert. Two identical requests with their own ids
  stay two.
- A SubagentStop that never arrived no longer keeps every later turn from
  reaching review: a new prompt starts the count again.
- The lost-session check skips a session whose permission request the hub
  is still holding open.
- Delivery: `codex` and `claude` start on Windows (npm's .cmd shims); a
  worktree whose checkout fails leaves no branch behind and may take ten
  minutes; a run whose agent exited while something it started still holds
  its output is seen to finish, and Stop reaches that leftover; a reply to
  a managed Codex session whose task changed is reported as not sent.
- Notifications: an empty "notify me about" list means nothing, not the
  defaults; a blank variable counts as unset. Presence is per open page, so
  one tab in the background no longer turns on phone pushes while another
  is in front of you.
- `session-board remote` tunnels to the port the running hub uses unless
  `--port` says otherwise.
- The board: a cut-off `#…%` link no longer stops the page loading; Allow,
  Deny and Answer send one decision however fast they are pressed; a
  delivery button enabled by a freshness check stays usable after one
  click; a diff or log that failed to load is tried again; the rules,
  learned and settings dialogs are named for screen readers; the hub's error
  messages show in the page's language.
- Muting cancels a push already queued.
- A subagent count left from an interrupted turn no longer keeps later turns
  out of review.
- Four display bugs: queue bubbles, diff line numbers, cloud titles, account
  tags.
- The SQLite ExperimentalWarning is no longer printed on every start.
- Open boards hear of task regrouping and of changes to the header counts
  even when no session row moved.
- Archived sessions are no longer re-sent to every open board on each full
  recheck, and learned suggestions read half as much of the log.
- Learned rules for long commands now match them.
- Screen readers hear a short line when the open session changes, not the
  whole drawer; keyboard focus stays on its button across live updates.
- Higher contrast for primary buttons in dark mode and the Claude badge in
  light mode; two missing Chinese strings, now checked by a test.
- Every environment variable is documented.
- Autonomous delivery: stopping the board now stops the agents it started,
  instead of leaving them running with no one to record their result.
- A message the board refused before sending can be sent again with the same
  command; it no longer stays "uncertain" for good.
- The delivery page loads the full run history only for the task on screen
  and refetches at most four times a second.
- Delivery errors are shown in Chinese, checked by a test; the delivery
  dialog has a name for screen readers, gives focus back when it closes, and
  marks finished stages with a tick as well as a colour.
- A launch that fails before its agent starts leaves no empty worktree or
  branch behind; overlapping capacity checks share one run of the CLIs.

- One malformed report can no longer stop the board from starting: reports
  the state reducer refuses are not written, a bad row already in the log is
  skipped on replay, and the rest of a batch is still taken.
- A cloud session that goes back to working after being idle shows as working
  again (identical snapshots were ignored for good, not only back to back).
- The hub lets go of what it keeps per session once a session is archived,
  and drops a live-update reader that has stopped reading (over 1 MB behind).
- The MCP server answers a malformed line or an unreadable timeout with an
  error instead of exiting or waiting for ever; its calls to the hub time out.
- `~/.claude/settings.json` and Codex's `hooks.json` are written to a
  temporary file and renamed into place; the `.session-board.bak` backup is the
  original file and is no longer overwritten by later writes. Wrapping the
  status line keeps its other settings, such as `padding`.
- The workbench keeps the diff and event log on screen while it refetches
  them, and keeps open sections open; the summary line is rewritten only when
  it changes, so screen readers do not repeat it; the page reconnects after
  the live stream closes for good; the session API's errors and how a message
  was delivered are shown in Chinese.

- `session-board doctor` says when the hub refused the token instead of
  calling it unreachable, warns when `SESSION_BOARD_TOKEN` in the shell does
  not match the hub's (Claude Code's hooks send that variable, so their
  reports would be refused), and gives up on a hub that never answers.
- `session-board remote` now prints hooks that send the token when the hub
  has one, and says to set `SESSION_BOARD_TOKEN` on the other machine.
- Phone pushes (ntfy, webhook) time out instead of holding a connection open.
- Cloud-branch scans keep the ssh program set in `core.sshCommand` (a key or
  a different program) instead of replacing it with plain `ssh`; prompts stay
  off, also for PuTTY's plink.
- Codex on Windows starts (its npm shim needs a shell for the fixed
  `app-server` and `cloud list` commands), with no console window.
- A hook or status line called with an option this version does not know
  (a config written by a newer one) no longer fails the agent; other
  commands report an unknown option in one line, without a stack trace.
- Output tokens now count a session's whole file; only its last 6 MB were
  read, so long sessions showed too few. Only what was added is read again.
- Snapshots write only the sessions that changed, so thousands of archived
  sessions no longer make each save rewrite them all. The first start after
  upgrading replays the log once.
- On a large board, regrouping sessions into tasks runs at most once per ten
  times its own cost instead of on every update.
- The board: Z takes back the last action while its Undo is showing, and the
  notice stays while the pointer or focus is on it; a diff is one tab stop
  (arrow keys move between line numbers); between phone and desktop widths
  opening a session scrolls it into view; a page left open forgets sessions
  that are gone and keeps loaded diffs for the 40 most recently opened.
- Delivery: local tests run on a fresh copy of exactly the checked tree, so
  files Git ignores in the worktree (build output, .env) can't make a candidate
  pass; installed dependencies are linked in, and npm workspace packages point
  at their checked-in copy. Stopping a run, or shutting down, stops the tests
  and every process they started, and removes the copy; copies left by a board
  that was killed are swept an hour later.
- Delivery: a container test streams the repository instead of buffering it,
  so trees over 64 MB work, and a container that fails is reported as such
  rather than as a broken pipe.
- Delivery: shutting down while a worktree is being made stops the checkout,
  starts no agent and leaves no worktree, branch or half-written folder; the
  board waits up to 8 s for that before saving and exiting, and a request still
  waiting at shutdown writes nothing. Ctrl-C no longer reaches git directly.
- Installing hooks into a settings file that is a link (from a dotfiles
  manager) writes the file it points to and keeps the link.

## 0.1.0

First public version.
