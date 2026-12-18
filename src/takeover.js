// Taking a session over in a terminal: the exact command that resumes it in
// its agent's own interactive CLI, and the tmux arguments that open it in a
// new window. Everything here is built from fields the hub recorded (agent,
// session id, working directory), never from text a person typed, and the
// tmux path hands tmux an argument vector, so no shell ever parses it.

// Session ids are UUIDs for both agents; anything else is not offered.
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

// The interactive resume of each agent's CLI:
//   claude --resume <session-id>   (see `claude --help`)
//   codex resume <session-id>      (the `resume` subcommand of the Codex CLI)
export function resumeArgv(s) {
  if (!s || s.runtime === 'cloud' || !SAFE_ID.test(String(s.session_id || ''))) return null;
  if (s.agent === 'claude') return ['claude', '--resume', s.session_id];
  if (s.agent === 'codex') return ['codex', 'resume', s.session_id];
  return null;
}

// POSIX single quotes: nothing inside them is expanded, so a directory named
// `$(…)` stays a name when the command is pasted into a shell.
export const shQuote = (v) => (/^[A-Za-z0-9_/.,:@%+=-]+$/.test(String(v)) ? String(v) : `'${String(v).replace(/'/g, `'\\''`)}'`);

// The command to paste into a terminal. Claude Code keeps conversations per
// project directory, so the command starts there when the folder is known.
export function resumeCommand(s) {
  const argv = resumeArgv(s);
  if (!argv) return null;
  const cd = s.cwd ? `cd ${shQuote(s.cwd)} && ` : '';
  return cd + argv.map(shQuote).join(' ');
}

// Arguments for `tmux new-window`: the window starts in the session's folder
// and runs the agent directly (several arguments after `--` are executed
// without a shell). `socket` targets the tmux server the session last ran in.
// tmux prints where the window opened ("session:index").
const PRINT = ['-P', '-F', '#{session_name}:#{window_index}'];
// tmux expands formats in -c and -n: "#(cmd)" in a folder name would run cmd,
// and "#S" would be replaced. "##" is a literal "#".
const literal = (text) => String(text).replace(/#/g, '##');
const windowName = (argv) => literal(`${argv[0]} ${argv[argv.length - 1].slice(0, 8)}`);
export function tmuxWindowArgs({ socket = null, cwd, argv, target = null }) {
  return [...(socket ? ['-S', socket] : []), 'new-window', ...PRINT, ...(target ? ['-t', target] : []), '-c', literal(cwd), '-n', windowName(argv), '--', ...argv];
}
// With no tmux server running there is no window to add to: start a detached
// session instead, which the person attaches to with `tmux attach -t <name>`.
export const TMUX_SESSION = 'session-board';
export function tmuxSessionArgs({ cwd, argv }) {
  return ['new-session', '-d', ...PRINT, '-s', TMUX_SESSION, '-c', literal(cwd), '-n', windowName(argv), '--', ...argv];
}
