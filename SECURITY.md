# Security policy

Session Board can approve commands for your coding agents and type into your
terminals, so a security problem in it matters more than in an ordinary
dashboard. Thank you for reporting one.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting instead:
on the repository page, open **Security → Report a vulnerability**. Include:

- what an attacker needs (a web page you visit, a local process, a cloud
  session with the drop-box token, a leaked token, …);
- what they can then do (approve a command, read session data, speak for you);
- steps or a script that show it.

You will get an answer within a week. Fixes are released as soon as they are
ready, and the report is credited unless you ask otherwise.

## What is in scope

- The hub's HTTP API on the main port and on the drop-box port.
- Anything that lets something other than you decide: approve or deny a
  request, add a rule, accept work, queue a reply, mark something as seen.
- Standing rules and "kind of command" rules matching more than they say.
- The hooks the installer writes, and the MCP server (read-only by design).

## Known limits (not vulnerabilities)

These are documented in the README under **Security**:

- A program already running as you on the same machine can call the local
  API, or edit the agents' hook configuration directly. The board does not
  defend against that.
- Risky-command detection is pattern matching meant as a reminder, not a
  security boundary.
- A leaked drop-box token: the drop box cannot read session data, decide
  anything, or reach a session that reports through the main port. It can
  add fake cards, and it can pose as a cloud session that uses the same
  token, which includes reading a reply queued for that cloud session.

## Supported versions

Only the latest release gets security fixes while the project is pre-1.0.
