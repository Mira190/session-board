# Contributing

Thanks for wanting to help. Session Board is small on purpose: no runtime
dependencies, one Node process, one SQLite file.

## Getting set up

```bash
git clone https://github.com/Mira190/session-board
cd session-board
node bin/session-board.js serve      # the hub and the board on http://127.0.0.1:4590
node bin/session-board.js demo       # scripted sessions, in another terminal
npm test                             # the whole suite, about 20 seconds
```

Node 22.13 or newer. Nothing to install.

## How the code is laid out

- `src/reduce.js` turns the event log into session state. It is a pure
  function; every state the board shows comes from here.
- `src/hub.js` is the HTTP server: hook ingestion, the board's API, the
  live stream, and holding permission requests until someone answers.
- `src/rules.js` decides what a standing rule may match. Changes here need a
  test that tries to get around them.
- `public/` is the board itself, plain JavaScript with no build step.
  User-facing text goes through `t()` and needs a Chinese entry in
  `public/i18n.js` (a test checks this).

## Pull requests

- Keep one change per pull request, and say what a user would see before
  and after.
- Add or update a test. Replay tests with real recorded hook sequences live
  in `test/fixtures/`.
- Claims in the README about what was verified must be true: if you only
  tested against a simulated API, say so.
- No new runtime dependencies without discussing it in an issue first.

## Reporting bugs

Open an issue with the bug template. For anything that lets someone other
than you approve or decide, follow [SECURITY.md](SECURITY.md) instead.
