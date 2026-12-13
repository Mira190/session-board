# Changelog

## 0.2.0 (unreleased)

The two lines of development since 0.1.0 are combined, and a review of the
result closed several ways around the board's own promises.

### Added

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

### Security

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

### Fixed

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

## 0.1.0

First public version.
