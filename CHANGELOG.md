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

### Fixed

- Muting cancels a push already queued.
- A subagent count left from an interrupted turn no longer keeps later turns
  out of review.
- Four display bugs: queue bubbles, diff line numbers, cloud titles, account
  tags.
- The SQLite ExperimentalWarning is no longer printed on every start.

## 0.1.0

First public version.
