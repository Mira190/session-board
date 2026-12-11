// UI language. English is the source language: every string in the app is an
// English key, and ZH holds the Chinese translation. Anything without an entry
// shows as written. Placeholders look like {name}.
//
// The setting is "auto" (follow the browser/system language), "en" or "zh".
// Auto resolves to Chinese for any zh-* locale and to English otherwise.
// Changing it reloads the page, so nothing has to be re-translated in place.

const KEY = 'lang';
const store = {
  get: () => { try { return localStorage.getItem(KEY); } catch { return null; } },
  set: (v) => { try { localStorage.setItem(KEY, v); } catch { /* private mode */ } },
};

export const LANGS = ['auto', 'en', 'zh'];
export const systemLang = () => {
  const list = navigator.languages?.length ? navigator.languages : [navigator.language];
  return String(list[0] || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
};
export const langPref = () => (LANGS.includes(store.get()) ? store.get() : 'auto');
export const setLangPref = (v) => store.set(LANGS.includes(v) ? v : 'auto');
export const lang = () => (langPref() === 'auto' ? systemLang() : langPref());

const ZH = {
  // ---- state vocabulary, legend, and how sure the board is
  'Not confirmed': '未经确认',
  'Waiting on your answer, stopped on an error, or lost (its process is gone).': '在等你回答、出错停下，或已失联（进程不在了）。',
  'Shown as working, but its hooks have been silent for a few minutes: it may be on a long command, or waiting for you somewhere the hooks did not report. Look in its own terminal.': '显示为工作中，但它的 hook 已经几分钟没有消息：可能在跑耗时长的命令，也可能在等你，只是 hook 没有报告。去它自己的终端看一眼。',
  'The agent says it is done and you have not accepted it yet.': 'agent 说做完了，你还没有验收。',
  'Its hooks confirm it is working. Nothing for you to do.': '它的 hook 确认它在工作，不需要你做什么。',
  'Waiting for your next job, snoozed, or already exited.': '等你派下一件事、已推迟，或已退出。',
  'What the colours mean': '颜色的含义',
  'May be waiting for you — not confirmed by hooks': '可能在等你，未经 hook 确认',
  '{tool} has had no result for {age}: a long command, or a prompt the hooks did not report.': '{tool} 已经 {age} 没有结果：可能是耗时长的命令，也可能是 hook 没报告的提示。',
  'A tool call has had no result for {age}: a long command, or a prompt the hooks did not report.': '有个工具调用已经 {age} 没有结果：可能是耗时长的命令，也可能是 hook 没报告的提示。',
  'Its transcript shows the turn finished, but the end-of-turn hook never arrived.': '它的会话记录显示这一轮已经结束，但回合结束的 hook 一直没到。',
  'Its transcript is still being written, but no hook has reached the board for {age}.': '它的会话记录还在更新，但已经 {age} 没有 hook 到达看板。',
  'No hook has reached the board for {age}.': '已经 {age} 没有 hook 到达看板。',
  'Its process is still running.': '它的进程还在运行。',
  'The board cannot see what it is doing right now. If it is waiting for you, the prompt is in its own terminal: look there. This clears by itself with its next hook.': '看板现在看不到它在做什么。如果它在等你，提示在它自己的终端里，去那里看。它的下一个 hook 到达后这条提示会自动消失。',
  ' ({n} not confirmed)': '（{n} 个未经确认）',
  'Unverified version: {list}': '未验证的版本：{list}',
  '{name} {version} is a version the board was verified with': '{name} {version} 是看板验证过的版本',
  '{name} {version} is not a version the board was verified with ({verified})': '{name} {version} 不是看板验证过的版本（{verified}）',
  'it will most likely work; if a state looks wrong, this may be why': '多半能正常工作；如果某个状态看起来不对，可能是这个原因',
  'the board has not yet been verified with any {name} version': '看板还没有用任何 {name} 版本验证过',
  'it is implemented from the official docs; if a state looks wrong, this may be why': '它是按官方文档实现的；如果某个状态看起来不对，可能是这个原因',
  '{name} {installed} is not a version the board was verified with ({verified}). It will most likely work; if a state looks wrong, this may be why.': '{name} {installed} 不是看板验证过的版本（{verified}）。多半能正常工作；如果某个状态看起来不对，可能是这个原因。',
  'The board has not yet been verified with any {name} version. It is implemented from the official docs.': '看板还没有用任何 {name} 版本验证过，是按官方文档实现的。',

  // ---- platform: what the lost-session check can see
  ' · Lost-session check: process only': ' · 失联检测：仅进程',
  ' · Lost-session check: off': ' · 失联检测：已关闭',
  'This machine does not report which folder each agent process runs in (on Windows it never does). A session is marked Lost only when no process of its agent is left at all, so one that crashed while others of the same agent run on stays shown as it was.': '这台机器无法报告每个 agent 进程所在的文件夹（Windows 上始终如此）。只有当这个 agent 的进程一个都不剩时，会话才会被标为失联；如果同一种 agent 还有别的进程在跑，崩溃的那个会话会保持原来的显示。',
  'The hub could not list the processes on this machine, so it cannot tell when an agent has crashed: a session that died stays shown as it was. Run session-board doctor to see why.': 'hub 无法列出这台机器上的进程，因此无法发现 agent 崩溃：已经退出的会话会保持原来的显示。运行 session-board doctor 查看原因。',

  'Codex {h}h': 'Codex {h} 小时窗口', 'Codex week': 'Codex 本周', 'IDE': 'IDE', 'desktop app': '桌面应用', 'headless': '无界面',

  // ---- control through hooks
  'It is mid-turn: this is handed to it when the turn ends, and it carries on from there.': '它这一轮还没结束：这条消息会在这一轮结束时交给它，它会接着做。',
  'Waiting for its turn to end, then it gets:': '等它这一轮结束后交给它：',
  'Codex is holding this: no Codex process has the session open, so it runs when the session is next opened (codex resume):':
    'Codex 先替你存着：现在没有 Codex 进程打开这个会话，下次打开它（codex resume）时就会执行：',
  'Stopping…': '正在叫停…',
  'Stop it': '让它停下',
  'Tells it to stop at its next step. What it has already done stays done.': '在它的下一步动作时叫停。已经做完的不会撤销。',

  'Its branch is the repository’s default branch, so there is nothing to compare it against.': '它的分支就是仓库的默认分支，没有可以比较的基线。',

  // ---- cloud branches
  'Everything on its branch since it left {base}, read from the remote.': '它的分支自离开 {base} 以来的全部改动，从远端读取。',
  'the default branch': '主干',
  'Branch: ': '分支：',
  ' · {a} commit(s) ahead of {base}, {b} behind': ' · 比 {base} 多 {a} 个提交，落后 {b} 个',
  'Would conflict when merged into {base}: {files}': '合并进 {base} 时会冲突：{files}',
  'Merges cleanly into {base} as things stand.': '按现在的情况可以干净地合并进 {base}。',
  'Commits ({n}, {f} since you last looked)': '提交（{n} 个，其中 {f} 个是你上次看过之后的）',
  'Commits ({n})': '提交（{n} 个）',
  'Conflicts with {base}': '与 {base} 有冲突',
  'Its branch was deleted without being merged': '它的分支没合并就被删了',

  // ---- cloud sessions found through git
  '　Found through git: its commits and pull request are visible, but not whether it is waiting for you.': '　通过 git 发现：能看到它的提交和 PR，但看不出它是否在等你。',
  'Committed recently': '最近有提交',
  'No commits lately: finished, waiting for you, or on a long task': '有一阵没提交了：可能做完了、在等你，或在跑长任务',

  // ---- cloud sessions
  'Sent to the cloud session through the Claude Code CLI on this machine.': '通过本机的 Claude Code 命令行发给这个云端会话。',
  'Open in claude.ai': '在 claude.ai 打开',
  '　Known from your cloud session list: state only, no detail of what it is waiting for.': '　来自你的云端会话列表：只有状态，没有它具体在等什么的细节。',
  'one session started the others': '其中一个会话启动了其余的',
  'Working': '在干活',
  'Waiting on you in claude.ai': '在 claude.ai 上等你',

  // ---- quota, compare, join
  ' · {name} {used}% used': ' · {name}已用 {used}%',
  ', resets {at}': '，{at} 重置',
  '5-hour window': '5 小时窗口',
  'week': '本周',
  'Your plan’s usage windows, per account, as Claude Code reports them to its status line and Codex’s local server reads them.': '你的套餐用量窗口，按账号分开，来自 Claude Code 给状态栏的数据和 Codex 本地服务读到的数据。',
  ' · {who}:': ' · {who}：',
  'unknown account': '未知账号',
  'The account this session runs under, from its config directory': '这个会话所用的账号，按它的配置目录判断',
  'Usage limit reached: {n} session(s) on hold until {at}': '用量已到上限：{n} 个会话暂停到 {at}',
  'This account has used up a usage window, so these are folded here instead of each asking for you. They come back on their own when it resets. Nothing is sent to them.': '这个账号的某个用量窗口已经用完，所以这些会话收在这里，不再各自来找你。窗口重置后它们会自己回到原处。不会给它们发送任何东西。',
  ', {n} on hold until a usage limit resets': '，{n} 个等用量重置',
  '{who}: usage limit reached': '{who}：用量已到上限',
  'Queued for the session through Codex’s own message queue.': '通过 Codex 自己的消息队列排给这个会话。',
  '{n} sessions of one task, grouped because {why}. Click a row to switch between them, then accept by task.': '同一个任务的 {n} 个会话，归到一起是因为{why}。点一行切换，然后按任务验收。',
  'they were given the same instruction': '它们收到的是同一句指令',
  'one picked up the same branch after another': '它们先后在同一个分支上接着干',
  'you joined them': '你手动合并的',
  ' and ': '，并且',
  'they look like the same work': '它们看起来是同一件事',
  'Compare the {n} finished versions': '对比 {n} 个已完成的版本',
  'no files edited': '没有编辑文件',
  'Open': '打开',
  'Join another session’s task': '并入另一个会话的任务',
  'Same task as…': '和这个会话是同一个任务…',
  'Context {n}% full: it will compact soon and may lose early details': '上下文已用 {n}%：很快会被压缩，可能丢掉早先的细节',
  'context {n}% full': '上下文已用 {n}%',
  ' The 5-hour window resets {at}.': ' 5 小时窗口在 {at} 重置。',
  ' Interactive Claude Code sessions continue by themselves after the reset.': ' 交互式的 Claude Code 会话会在重置后自己继续。',

  // ---- review, re-entry, limits, overlap
  'tests': '测试',
  'type check': '类型检查',
  'lint': '代码检查',
  'build': '构建',
  '{age} ago': '{age}前',
  'No test run seen in this session': '这个会话里没见它跑过测试',
  'Edited again after the last test run': '最后一次测试之后又改了代码',
  '{n} new instruction(s) from you': '你新说了 {n} 次',
  '{n} tool calls': '调用了 {n} 次工具',
  '{n} failed command(s)': '{n} 条命令失败',
  '{n} request(s) to you ({a} allowed, {d} denied, {r} by rule)': '向你请求了 {n} 次（允许 {a}、拒绝 {d}，其中 {r} 次由规则决定）',
  'context compacted {n} time(s): it may have forgotten early details': '上下文被压缩了 {n} 次：它可能已经忘了早先的细节',
  'Originally asked: ': '最初的要求：',
  'Since you last looked: ': '你上次看过之后：',
  'So far: ': '到目前为止：',
  'Also being edited by {n} other live session(s) ({who}): {file}{more}': '还有 {n} 个正在进行的会话（{who}）也在改：{file}{more}',
  ' and {n} more file(s)': ' 等另外 {n} 个文件',
  'Would conflict when merged with branch {branch} ({who}): {files}': '与分支 {branch}（{who}）合并时会冲突：{files}',
  'Since it started': '会话开始以来',
  'Its own edits': '它自己编辑的',
  'Whole workspace': '整个工作区',
  'Everything that changed in the working tree since this session began, shell commands included. Other sessions in the same folder show up too.': '这个会话开始以来工作区里的全部改动，包括它用命令行改的。同一个文件夹里其他会话的改动也会出现。',
  'Only files this session’s edit tools touched. Misses what it changed through shell commands.': '只看这个会话用编辑工具改过的文件。它用命令行改的看不到。',
  'Everything uncommitted, whoever changed it.': '所有没提交的改动，不管是谁改的。',
  'Review': '审查',
  'No snapshot from when it started, showing the whole workspace.': '没有会话开始时的快照，显示的是整个工作区。',
  '{done} of {n} files reviewed': '已看 {done} / {n} 个文件',
  'No changes.': '没有改动。',
  'Mark as reviewed': '标为已看',
  'changed since you reviewed it': '你看过之后又改了',
  'Comment': '提意见',
  'Comment on this file as a whole': '针对整个文件提意见',
  // ---- inline review comments and the latest-turn diff
  'Latest turn': '最近一轮',
  'What changed in the working tree during its latest turn, from the moment the prompt was submitted. Other sessions in the same folder show up too.': '它最近一轮里工作区的改动，从提交这一轮的指令那一刻算起。同一个文件夹里其他会话的改动也会出现。',
  'No snapshot from when its latest turn began, showing the whole workspace.': '没有最近一轮开始时的快照，显示的是整个工作区。',
  'What should it change in this file?': '这个文件里要它改什么？',
  'What should it change here?': '这里要它改什么？',
  'Save comment': '保存意见',
  'Add to review': '加入待发意见',
  'Cancel': '取消',
  'Ctrl/⌘ + Enter to add, Esc to cancel': 'Ctrl/⌘ + Enter 加入，Esc 取消',
  'Line {line} has changed since you commented on it:': '第 {line} 行在你提意见之后改了：',
  'Edit': '编辑',
  'Comment on this line': '对这一行提意见',
  'Comment on line {n}': '对第 {n} 行提意见',
  'Comment on removed line {n}': '对删掉的第 {n} 行提意见',
  '{path}, removed line {line}': '{path}，删掉的第 {line} 行',
  'Pending review: {n} comment(s)': '待发意见：{n} 条',
  'Send review': '发出意见',
  'Your review is queued in Codex, but no Codex process has this session open: it is read when the session is next opened (codex resume).': '你的意见已经进了 Codex 的队列，但现在没有 Codex 进程打开这个会话：要等下次打开这个会话（codex resume）时它才会读到。',
  'Discard all': '全部丢弃',
  'Discard all {n} pending comments?': '丢弃全部 {n} 条待发意见？',
  'Sent as one reply that names each file and line. Anything in the reply box below goes with it.': '合成一条回复发出，逐条写明文件和行号。下面回复框里写的内容会一起发出。',
  'It cannot take a reply right now (see Reply below). Your comments stay here until it can.': '它现在收不了回复（见下方“回复”）。你的意见会留在这里，等它能收了再发。',
  ' (not in this view of the diff)': '（不在当前这个改动视图里）',
  'Send with {n} review comment(s)': '连同 {n} 条意见一起发送',
  '{path} (the whole file)': '{path}（整个文件）',
  '{path}, removed line {line} (numbered as in the old version)': '{path}，删掉的第 {line} 行（按旧版本的行号）',
  'Review comments on your changes ({n}). Line numbers are for the files as they are now; please address each one:': '对你这些改动的审查意见（{n} 条）。行号按文件现在的内容计；请逐条处理：',
  '(binary or too large to show)': '（二进制文件或太大，无法显示）',
  'The diff was too long and is cut off.': '改动太长，已截断。',
  'Rename': '改名',
  'Name this session': '给这个会话起个名字',
  'Same file as {who}: {file}': '和「{who}」在改同一个文件：{file}',
  'No test run seen': '没见它跑过测试',
  'Last test run failed': '最后一次测试失败',
  'Edited after the last test run': '测试之后又改了代码',
  'Tests passed after the last edit': '最后一次改动之后测试通过',
  '{n} sessions stopped at the usage limit': '{n} 个会话因用量上限停下了',
  'Nothing is wrong with the work. When the limit resets they can pick up where they stopped.': '活本身没问题。额度恢复后可以接着做。',
  'Tell {n} to continue': '让 {n} 个继续',
  'Sends “continue” to the ones the board can reach. Use it once the limit has reset.': '给看板能联系上的会话发“继续”。等额度恢复后再用。',
  'Continue where you left off.': '接着刚才停下的地方继续。',
  'Sent to {n} session(s).': '已发给 {n} 个会话。',
  'Acknowledge all ({n})': '全部知道了（{n}）',
  'Acknowledged {n}.': '已知悉 {n} 个。',
  'What the agents report having spent, added up. It is what was used, not what is left: the board does not know your limits.': '把各个 agent 自己报告的花费加起来。这是已经用掉的，不是还剩多少：看板不知道你的额度上限。',
  ' · ${usd} in the last {h}h across {n} session(s)': ' · 近 {h} 小时 {n} 个会话共花费 ${usd}',

  // ---- static page
  'View': '视图', 'Workbench': '处理台', 'Board': '看板', 'Office': '办公室',
  'Filter sessions… (/)': '筛选：项目、标题、对话内容…（/）', 'Filter sessions': '筛选会话',
  'Auto rules {n}': '自动规则 {n}', 'Commands that are auto-allowed in every session': '在所有会话里自动允许的命令',
  'Import history': '导入历史', 'Import sessions that existed before the hooks were installed, from their history files': '把装 hooks 之前就存在的会话从历史文件里导入进来',
  'Desktop notifications': '桌面通知', 'Sound': '提示音', 'Connecting…': '连接中…', 'Live': '实时', 'Disconnected, reconnecting…': '断开，重连中…',
  'Sessions': '会话',
  'Whoever is at their own desk needs nothing from you. Whoever walks over and queues at your desk is waiting for you; the one at the front needs you most. When the queue is full, the rest raise a red flag at their desks. An amber “?” on a desk means its hooks have gone silent: it may be waiting for you in its own terminal. Finished work goes into your in-tray. Each room is a project. Click anyone to handle it on the right.':
    '在工位上的不用管。走到你桌前排队的在等你，排在最前面的最该先处理；队伍排不下时，其余的在工位上举红牌。工位上的琥珀色“?”表示它的 hook 没动静了：它可能正在自己的终端里等你。做完的会把文件放进你的收件盘。每个房间是一个项目。点任何一个都在右边处理。',
  'Next waiting': '下一个等你的', 'Allow': '允许', 'Deny': '拒绝', 'Accepted': '已验收', 'Reply': '回复', 'Filter': '筛选',
  'Settings': '设置', 'Language': '语言', 'Follow system': '跟随系统', 'English': 'English', 'Close': '关闭',
  'Language changes apply right away. “Follow system” uses your browser’s language: Chinese if it is Chinese, English otherwise.':
    '语言设置立即生效。“跟随系统”会使用浏览器的语言：是中文就用中文，否则用英文。',

  // ---- time
  '{n}s': '{n} 秒', '{n}m': '{n} 分钟', '{h}h {m}m': '{h} 小时 {m} 分', '{n}d': '{n} 天',
  '{age} ago': '{age}前', '{age}': '已 {age}', 'waiting {age}': '已等 {age}', 'stopped {age}': '已停 {age}', 'waited {age}': '等了 {age}',

  // ---- states
  'Snoozed until {at}': '稍后处理（到 {at}）',
  'Needs permission': '要权限', 'Needs permission: {tool}': '要权限：{tool}', 'Asking you': '在问你', 'Has a question': '有问题问你',
  'Stopped: rate limited or out of quota': '被限流或额度用完，停下了', 'Stopped on an error': '出错停下了',
  'Lost: its process is gone': '失联：找不到它的进程了',
  'Finished and exited, awaiting review': '做完并退出了，待验收', 'Finished, awaiting review': '做完了，待验收',
  'Waiting on its own background task ({task})': '等它自己的后台任务（{task}）', 'Using {tool}': '在用 {tool}', 'Thinking': '在想',
  'Merged, counted as accepted': '已合并，自动算作验收', 'Past session (imported)': '历史会话（导入）', 'Ended': '已结束', 'Idle, waiting for work': '空闲，等你派活',
  'PR checks failing': 'PR 检查失败', 'PR changes requested': 'PR 被要求修改', 'PR checks failing and changes requested': 'PR 检查失败，并被要求修改', 'PR needs attention': 'PR 需要处理',
  'PR #{n}: the checks failed. Look at why, fix it, and push.': 'PR #{n} 的检查失败了，请查看失败原因，修好后推送。',
  'PR #{n}: a reviewer requested changes. Read the review comments, fix them, and push.': 'PR #{n} 被评审要求修改，请查看评审意见，修好后推送。',
  'PR #{n}: the checks failed and a reviewer requested changes. Look at both, fix them, and push.': 'PR #{n} 的检查失败了，并且被评审要求修改，请查看失败原因和评审意见，修好后推送。',
  'PR #{n} needs attention. Take a look, fix it, and push.': 'PR #{n} 需要处理，请查看，修好后推送。',
  'Open': '开着', 'Merged': '已合并', 'Closed (not merged)': '已关闭（未合并）',
  'Checks passing': '检查通过', 'Checks failing': '检查失败', 'Checks running': '检查进行中',
  'Approved': '已批准', 'Changes requested': '要求修改', 'Review required': '等评审', 'Draft': '草稿',
  'context {n}': '上下文 {n}', 'output {n}': '输出 {n}',

  // ---- actions & notices
  'Request failed ({status})': '请求失败 ({status})', 'Undo': '撤销', 'Copied': '已复制',
  'Accepted.': '已验收。', 'Noted.': '已知悉。', 'Archived.': '已归档。',
  'Snoozed until {label}. It comes back early if something new happens.': '已推迟到{label}。期间它有新情况会提前回来。',
  '1 hour from now': ' 1 小时后', 'tomorrow 9:00': '明早 9 点',
  'Pick or type an answer for every question.': '每个问题都要选一个或填一个答案。',

  // ---- lists
  'Needs you': '等你回应', 'Permissions, questions, failures, lost sessions, PR problems. Higher means more urgent.': '权限、提问、失败、失联、PR 出问题。越靠上越该先处理。',
  'To review': '待验收', 'The agent says it is done and you have not looked yet.': 'agent 说做完了，你还没看。',
  'Working': '工作中', 'Does not need you. Amber ones have gone silent and may be waiting for you.': '不需要你。琥珀色的已经没动静了，可能在等你。',
  'Idle / ended': '空闲 / 已结束', 'Waiting for your next job, or already exited.': '等你派下一件事，或已退出。',
  '(unknown project)': '(未知项目)', ' · {n} more projects': ' · 另有 {n} 个项目',
  'Suggest allow': '建议允许', 'Suggest deny': '建议拒绝', 'Needs a look': '需要你看',
  'Task · {n} sessions': '任务 · {n} 个会话', '(no task description yet)': '(还没有任务描述)',
  'Cloud': '云端', '{n} subagents': '{n} 个子 agent', 'Not seen yet': '还没看过', ' ({n} requests)': '（共 {n} 个请求）',
  'Risky command, confirm on its own': '高风险命令，请单独确认',
  'Handled {n}. “{cmd} …” commands are now allowed automatically.': '已处理 {n} 个，以后“{cmd} …”这一类自动允许。',
  'Handled {n}. This command is now allowed automatically.': '已处理 {n} 个，以后这条命令自动允许。', 'Handled {n}.': '已处理 {n} 个。',
  '{n} sessions are asking for the same kind of command: {tool}': '{n} 个会话在请求同一类命令：{tool}',
  '…and {n} more': '…另有 {n} 条', 'Allow all ({n})': '全部允许（{n}）',
  'Allow all, and auto-allow this kind from now on': '全部允许，以后这一类也自动允许',
  'From now on “{stem} ” with any arguments is allowed automatically; commands with ; | && or risky forms still ask. Undo in “Auto rules”.':
    '以后“{stem} ”加任意参数都自动允许；带 ; | && 或高风险写法的仍会问你。可在“自动规则”里撤销',
  'Deny all': '全部拒绝', '{n} sessions are asking for the same thing: {tool}': '{n} 个会话在请求同一件事：{tool}',
  ', ': '、', '{list} and others ({n} projects)': '{list} 等 {n} 个项目',
  'Allow all, and auto-allow from now on': '全部允许，以后也自动允许',
  'Applies to this exact command only. Undo in “Auto rules”.': '只对完全相同的这条命令生效，可在“自动规则”里撤销',
  'No matching sessions.': '没有匹配的会话。', 'Nobody is waiting for you.': '没有人在等你。',

  // ---- office
  'Rate limited': '被限流了', 'Lost': '失联',
  'At your desk: queued for you': '你的桌前：排队等你的', '{n} waiting': '{n} 等你', '{n} to review': '{n} 待验收', '{n}/{total} working': '{n}/{total} 在干活',
  '{n} more are waiting for you, holding up signs at their desks': '还有 {n} 个在等你，在各自工位上举着牌子',
  'Nobody is in the office yet. Start any Claude Code or Codex session and it will walk in by itself.': '办公室里还没有人。启动任意一个 Claude Code 或 Codex 会话，它会自己走进来。',
  '+{n} helpers': '+{n} 帮手', '(no task yet)': '(还没有任务)', 'You': '你',
  'To review: {title}': '待验收：{title}', 'To review {n}': '待验收 {n}', '{a}: {b}': '{a}：{b}', '{agent}: {title}, {what}': '{agent}：{title}，{what}',

  // ---- workbench
  'Its terminal is stopped on the request above: anything typed there now would be taken as the answer to it. Handle the request first, then reply.':
    '它的终端正停在上面那个请求上：现在往里打字会被当成对那个请求的回答，所以先处理请求，再回复。',
  'This session is not on this machine; reply from its own interface.': '这个会话不在本机上，只能在它自己的界面里回复。',
  'It runs in a terminal the board cannot type into (not tmux). Sessions started inside tmux can be replied to from here.':
    '它开在一个看板没法输入的终端里（不是 tmux）。在 tmux 里启动的会话可以直接从这里回复。',
  'Tell it what to do next…': '告诉它下一步做什么…', 'Send': '发送',
  'Goes straight into its tmux window.': '会直接打进它所在的 tmux 窗口。',
  'Its process has exited: this resumes the same session for another round in the background.': '它的进程已退出：会在后台接着同一个会话再跑一轮。',
  ' Ctrl/⌘ + Enter to send': ' Ctrl/⌘ + Enter 发送',
  'Multiple choice': '可以多选', 'Or write your own answer…': '或者自己写一个答案…',
  'Adopted this version: accepted {a}, archived the other {b}.': '已采用这一版，验收 {a} 个，归档其余 {b} 个。',
  'Accepted {n} sessions of this task.': '已验收这个任务的 {n} 个会话。',
  '{n} sessions of the same task (same instruction or same branch). Click a row to switch, compare them one by one, then accept by task.':
    '同一个任务的 {n} 个会话（同一句指令或同一个分支）。点一行切换，逐个对比后按任务验收。',
  '{n} files changed': '改了 {n} 个文件', 'Adopt this one, archive the rest': '采用这一版，其余归档',
  'Accept this session and archive the task’s other stopped sessions; ones still working are left alone': '验收当前这个会话，把同任务里其他已停下的会话归档；还在干活的不动',
  'Accept all ({n})': '全部验收（{n}）', 'Split this session off': '把这个会话拆出去', 'It is actually a different task': '它其实是另一件事',
  'Triage note': '分诊备注', ' Advice from the triage agent, not a decision': '　分诊 agent 的建议，不是决定',
  'Have it fix this': '让它去修', 'Open PR': '打开 PR', 'Got it (E)': '知道了 (E)', 'Leave it for now; the same problem will not remind you again': '先不管；同一个问题不会再提醒',
  'Answer': '回答', 'Hand back to terminal': '交回终端', 'Do not answer here; let it ask in its own terminal': '不在这里回答，让它在自己的终端里问你',
  'This question can only be answered in its own terminal right now.': '这个提问现在只能在它自己的终端里回答。',
  'It was waiting before the hub restarted, so the board can no longer answer it: answer it in its own terminal (if it is still waiting there).':
    '它在 hub 重启之前就在等你，看板已经没法替你回答：请到它自己的终端里回答（如果它还在那里等）。',
  'Allow (A)': '允许 (A)', 'Deny (D)': '拒绝 (D)', 'Allow {tool} for this session': '本会话都允许 {tool}',
  'Do not decide here; let it ask in its own terminal': '不在这里决定，让它在自己的终端里问你',
  '{label} will be allowed automatically in every session from now on.': '以后所有会话里{label}都自动允许。', 'this command': '这条命令',
  'Auto-allow in every session from now on:': '所有会话以后都自动允许：', 'This one': '这一条',
  'With any arguments; commands with ; | && or risky forms still ask': '带任意参数；带 ; | && 或高风险写法的仍会问你',
  'This request can only be answered in its own terminal right now (the board was not open when it was sent, or it was handed back).':
    '这个请求现在只能在它自己的终端里回答（它发出时看板没开着，或已被交回终端）。',
  'Accepted (E)': '已验收 (E)', 'Archive': '归档', 'In 1 hour': '1 小时后再说', 'Tomorrow morning': '明早再说',
  'Mark unread': '标为未读', 'Keep it in the queue, look again later': '保持在队列里，稍后再看', 'Handle now': '现在处理',
  '{n} more requests are queued behind this one.': '后面还有 {n} 个请求在排队。',
  'Nobody is waiting for you': '没有人在等你', 'No sessions yet': '还没有会话',
  'Pick a session on the left to look at it, or go do something else: it shows up here by itself when someone needs you.': '从左边选一个会话查看，或者去做别的事：有人需要你时这里会自动出现。',
  'Start any Claude Code or Codex session and it will show up here by itself.': '启动任意一个 Claude Code 或 Codex 会话，它会自动出现在这里。',
  'turn {n}': '第 {n} 轮', '☁ Cloud': '☁ 云端', 'What you said last': '你上一次说的', 'What it said last': '它上一次说的',
  'Files this session changed: {n} (relative to the last commit; changes made through shell commands are not included)': '这个会话改过的 {n} 个文件（相对上一次提交；它用命令行改的不在内）',
  'All changes in the workspace (relative to the last commit, not only this session’s)': '整个工作区的改动（相对上一次提交，不只是这个会话改的）',
  'See the whole workspace': '看整个工作区', 'Only what this session changed': '只看这个会话改的', 'No uncommitted changes.': '没有未提交的改动。',
  'Full diff (too long, truncated)': '完整 diff（太长，已截断）', 'Full diff': '完整 diff',
  'The message you sent has not been received yet ({why}):': '发出的消息还没被它接收（{why}）：',
  'its terminal may be stopped on another prompt, take a look': '终端可能停在别的提示上，去看一眼', 'the background process may not have started': '后台进程可能没启动起来',
  'Sent, waiting for it to receive:': '已发送，等它接收：',
  'Tools auto-allowed in this session': '这个会话里自动允许的工具', 'Stop auto-allowing': '不再自动允许',
  'Event log (latest {n})': '事件记录（最近 {n} 条）', '(late, not used)': '(迟到，未采用)',

  // ---- header summary
  '{n} waiting for you': '{n} 个会话在等你', 'Nothing is waiting for you': '没有会话在等你',
  ', {r} to review, {w} working': '，{r} 个待验收，{w} 个在工作', ' (filtered: showing {v} / {t})': '（筛选后显示 {v} / {t}）',
  'Imported {n}': '导入了 {n} 个', 'No new past sessions': '没有新的历史会话',

  // ---- rules dialog
  'Auto rules': '自动规则',
  'Commands that match are allowed automatically whenever any session asks. A rule is either one exact command or a kind of command with any arguments. Commands joined with ; | && never match a “kind” rule, and anything that looks risky is always confirmed one by one.':
    '任何会话请求匹配的命令时自动允许。规则可以是完全相同的一条命令，或一类命令加任意参数。带 ; | && 这类连接符的命令不会匹配“一类”规则，看起来高风险的命令永远逐个确认。',
  ' … (any arguments)': ' …（任意参数）', 'No rules yet.': '还没有规则。',

  // ---- settings dialog: health, phone push, advanced
  'Runtime': '运行环境', 'Crashed-session detection': '崩溃会话检测', 'Agents': 'Agent', 'Usage windows': '额度窗口',
  'Replying into live sessions': '向运行中的会话回复', 'Pull requests': 'Pull Request', 'Phone notifications': '手机推送', 'History': '历史',
  'Install hooks': '安装 hooks', 'Turn on': '开启', 'Fix': '修复', 'OK': '正常', 'Note': '提示', 'Needs fixing': '需要修复', 'Copy': '复制',
  'Settings · {n} check(s) need attention': '设置 · {n} 项检查需要处理',
  'Checking this machine…': '正在检查这台机器…', 'Getting started': '开始使用', 'Optional extras ({n})': '可选项（{n}）',
  'This list goes away once the first session shows up. The full check is under Settings (⚙).': '第一个会话出现后这份清单就会消失。完整的检查在“设置”（⚙）里。',
  'Lost contact': '失联了', 'set by {name}': '由 {name} 设定', 'Saved.': '已保存。', 'Remove': '移除',
  'ntfy topic URL': 'ntfy 主题地址', 'Webhook URL (JSON POST)': 'Webhook 地址（JSON POST）', 'From': '从', 'To': '到',
  'When a session needs you and no board page is in view, the hub can push to your phone. Saved in {file}; an environment variable that is set takes precedence. Changes apply right away.':
    '有会话需要你、而你没在看看板时，hub 可以推送到你的手机。保存在 {file}；已设置的环境变量优先。修改立即生效。',
  'Push for': '推送这些情况', 'Quiet hours': '免打扰时段', 'Wait before pushing (seconds)': '推送前等待（秒）', 'for permission requests': '权限请求',
  'The wait lets things you answer in the terminal right away go unpushed. Nothing is pushed during quiet hours; it is all still on the board.':
    '等待是为了让你在终端里马上处理掉的事不再推送。免打扰时段内什么都不推，所有内容仍在看板上。',
  'Include the command or question text': '附带命令或问题原文',
  'Off by default: that text can contain code or secrets, and the push service is someone else’s computer.': '默认关闭：原文可能包含代码或密钥，而推送服务是别人的电脑。',
  'Save': '保存', 'Send a test notification': '发送一条测试推送', 'Sent. Check your phone.': '已发送，看看手机。', 'The push service answered {status}.': '推送服务返回了 {status}。',
  'Health': '体检', 'Check again': '重新检查', '{n} checks pass': '{n} 项检查通过',
  'These checks only look. The full round trip (a test event, a held permission request, the command bridge) runs from a terminal:': '这些检查只看不改。完整的往返测试（测试事件、挂起的权限请求、命令桥）请在终端里运行：',
  'Advanced': '高级', 'Past sessions': '历史会话',
  'On first start the board imports the last 7 days by itself. Import again to pick up sessions that ran while the hooks were not installed.': '首次启动时看板会自动导入最近 7 天的会话。没装 hooks 期间跑过的会话，可以再导入一次。',
  'Triage agent (optional, spends your usage)': '预读 agent（可选，消耗你的额度）',
  'An agent pre-reads the queue and writes a one-line note and suggestion on each item. It runs on your own agent account and uses your quota on every batch, which is why it only runs while you keep this command going. It can write notes, never decide.':
    '让一个 agent 先读一遍队列，给每一项写一句话摘要和建议。它用你自己的 agent 账号运行，每一批都会消耗你的额度，所以只在你开着这条命令时运行。它只能写备注，不能做决定。',
  'Let agents read the board (MCP)': '让 agent 读取看板（MCP）',
  'Read-only: an agent can see who is waiting and wait for another session to finish. Deciding stays here.': '只读：agent 能看到谁在等人、等另一个会话结束。决定权留在这里。',

  // ---- health checks (texts come from the hub as templates)
  'Node {v} is too old': 'Node {v} 版本太旧', 'install Node {min} or newer': '请安装 Node {min} 或更新版本', 'Node {v}': 'Node {v}',
  'the hub can see agent processes and the folder each runs in': 'hub 能看到 agent 进程及其所在文件夹',
  'the hub can see agent processes but not their folders': 'hub 能看到 agent 进程，但看不到它们所在的文件夹',
  'the hub cannot list processes, so a crashed session stays shown as it was': 'hub 无法列出进程，崩溃的会话会保持原来的显示',
  'Windows does not expose that; a session is marked Lost only when no process of its agent is left on the machine': 'Windows 不提供这个信息；只有当这台机器上这个 agent 的进程一个都不剩时，会话才会被标为失联',
  'install lsof; until then a session is marked Lost only when no process of its agent is left on the machine': '请安装 lsof；在此之前，只有当这台机器上这个 agent 的进程一个都不剩时，会话才会被标为失联',
  'it runs `powershell.exe Get-CimInstance Win32_Process`; check that PowerShell is on PATH and not blocked by policy': '它运行的是 `powershell.exe Get-CimInstance Win32_Process`；请确认 PowerShell 在 PATH 上且没有被策略禁止',
  'it runs `ps -eo pid=,args=`; install procps (Linux) or check PATH': '它运行的是 `ps -eo pid=,args=`；请安装 procps（Linux）或检查 PATH',
  '{bin} is not on PATH': 'PATH 上没有 {bin}', 'nothing to do unless you use {name} on this machine': '如果你不在这台机器上用 {name}，无需处理',
  '{bin} {version}: hooks not installed': '{bin} {version}：没有安装 hooks', 'install them so its sessions show up here': '装上之后它的会话就会出现在这里',
  '{bin}: hooks point at {at}, the hub is at {url}': '{bin}：hooks 指向 {at}，而 hub 在 {url}',
  'restart the hub (it repairs this) or install again': '重启 hub（它会自动修正）或重新安装',
  '{bin}: hooks are missing newer events ({events})': '{bin}：hooks 缺少新版本的事件（{events}）',
  'restart the hub (it adds them) or install again': '重启 hub（它会自动补上）或重新安装',
  '{bin} {version}: hooks installed': '{bin} {version}：hooks 已安装', 'run /hooks inside Codex once to trust them': '在 Codex 里运行一次 /hooks 来信任它们',
  '{bin} {version}: Codex does not list the session-board hooks': '{bin} {version}：Codex 没有列出 session-board 的 hooks',
  'they are in {path}; is CODEX_HOME the same for Codex and for session-board?': '它们在 {path}；Codex 和 session-board 用的是同一个 CODEX_HOME 吗？',
  '{bin} {version}: Codex has not trusted {n} of the session-board hooks, so it skips them': '{bin} {version}：Codex 还没有信任 session-board 的 {n} 个 hook，所以会跳过它们',
  'open Codex and run /hooks to review and trust them': '打开 Codex，运行 /hooks 查看并信任它们',
  '{bin} {version}: hooks installed and trusted': '{bin} {version}：hooks 已安装并已信任',
  'the status line reports usage-limit windows to the board': '状态栏会把额度窗口报告给看板', 'usage-limit windows are not reported': '没有报告额度窗口',
  'optional, for subscribers: route Claude Code’s status line through the board (your own status line keeps showing)': '可选，订阅用户适用：让 Claude Code 的状态栏经过看板（你自己的状态栏照常显示）',
  'tmux does not run on native Windows': '原生 Windows 上不能运行 tmux',
  'a Claude Code session still takes a reply at the end of its turn through the hooks, and Codex through `codex queue`; to type into a live terminal, run the agents and the board inside WSL with tmux':
    'Claude Code 会话仍可在一轮结束时通过 hooks 接收回复，Codex 通过 `codex queue`；要向运行中的终端输入，请在 WSL 里配合 tmux 运行 agent 和看板',
  'tmux is not installed': '没有安装 tmux',
  'the board can only type into sessions that run inside tmux; without it you can still approve, answer and review': '看板只能向运行在 tmux 里的会话输入；没有它你仍然可以审批、回答和验收',
  '{v}': '{v}', 'this shell is inside tmux': '当前 shell 在 tmux 里', 'start agents inside tmux to be able to reply to them from the board': '在 tmux 里启动 agent，就能从看板回复它们',
  'GitHub lookups are switched off': 'GitHub 查询已关闭', 'unset SESSION_BOARD_GITHUB to turn them on': '取消设置 SESSION_BOARD_GITHUB 即可开启',
  'gh is logged in': 'gh 已登录', 'private repositories work': '私有仓库可用', 'a GitHub token is set': '已设置 GitHub token',
  'used through the REST API; `session-board doctor` checks that GitHub accepts it': '通过 REST API 使用；`session-board doctor` 会检查 GitHub 是否接受它',
  'the GitHub token works': 'GitHub token 可用', 'used through the REST API': '通过 REST API 使用', 'the GitHub token was refused ({status})': 'GitHub token 被拒绝（{status}）',
  'it is expired, revoked, or GitHub is unreachable from here: log in with gh or set a valid GITHUB_TOKEN': '它已过期、被吊销，或者这里连不上 GitHub：用 gh 登录，或设置一个有效的 GITHUB_TOKEN',
  'no gh login and no GITHUB_TOKEN': 'gh 没有登录，也没有 GITHUB_TOKEN', 'PR status will only work for public repositories, at a low rate limit': 'PR 状态只对公开仓库有效，而且限流很低',
  'not configured': '未配置',
  'set an ntfy topic or webhook in Settings (or SESSION_BOARD_NTFY=https://ntfy.sh/<topic>) for the hub to reach you when you are away': '在“设置”里填一个 ntfy 主题或 webhook（或设置 SESSION_BOARD_NTFY=https://ntfy.sh/<topic>），你不在时 hub 就能找到你',
  'configured': '已配置', 'send a test notification to check it arrives': '发一条测试推送，确认能收到', 'a check could not run: {error}': '有一项检查没能运行：{error}',
  'imported {n} past sessions from the last {days} days': '已导入最近 {days} 天的 {n} 个历史会话', 'no past sessions from the last {days} days were found': '最近 {days} 天没有找到历史会话',
  'sessions appear here as soon as an agent with hooks installed starts': '装好 hooks 的 agent 一启动，会话就会出现在这里',
  // ---- phone inbox and resuming in a terminal
  '‹ Inbox': '‹ 收件箱', 'Next waiting ›': '下一个等待 ›', 'Changes, review, history': '改动、审阅与历史',
  'Resume in terminal': '在终端恢复', 'Copy command': '复制命令', 'Open in a new tmux window': '在新的 tmux 窗口中打开',
  'Runs this command in a new tmux window, in the session’s folder': '在新的 tmux 窗口里、会话所在的目录中运行这条命令',
  'Run it on {host}.': '请在 {host} 上运行。',
  'It still looks active in another terminal: resuming starts a second copy.': '它在另一个终端里似乎仍在运行：恢复会再开一份副本。',
  'It still looks active in another terminal. Resuming starts a second copy of the same conversation. Open it anyway?': '它在另一个终端里似乎仍在运行。恢复会为同一段对话再开一份副本。仍然打开吗？',
  'Opened in tmux window {w}. To see it: {attach}': '已在 tmux 窗口 {w} 中打开。查看：{attach}',
  // ---- tasks: author and reviewer, rebasing after the base moved, side-by-side compare
  'author': '作者', 'reviewer': '评审',
  'it edited files': '它改了文件', 'it opened the pull request': '它开了这个 PR', 'it edited nothing and ran checks': '它没改文件，跑了检查',
  'it edited nothing and read the work': '它没改文件，读过这份改动', 'it edited nothing and was asked to review': '它没改文件，被要求做评审',
  'it edited nothing and was asked about this pull request': '它没改文件，被问到的正是这个 PR',
  'one wrote the change and another only reviewed it, on the same branch or pull request': '在同一个分支或 PR 上，一个写了改动，另一个只做了评审',
  'This one is the {role}: {why}. If that is wrong, split it off.': '这个会话是{role}：{why}。如果判断错了，把它拆出去。',
  '{base} moved on; its branch now conflicts': '{base} 有了新提交，它的分支现在会冲突',
  '{base} has moved on and your branch now conflicts with it ({files}). Rebase onto the latest {base}, resolve the conflicts, run the tests, and push.': '{base} 有了新提交，你的分支现在和它冲突（{files}）。请 rebase 到最新的 {base}，解决冲突，跑一遍测试，然后推送。',
  'Ask it to rebase': '让它 rebase',
  'Leave it for now; it will not remind you again unless it becomes clean and then conflicts again': '先不管；除非它先变得不冲突、之后又冲突，否则不会再提醒',
  'Side by side, file by file': '逐个文件并排对比', 'Loading the changes…': '正在读取改动…',
  'None of the versions has changes to show.': '这几个版本都没有可显示的改动。', 'Its changes are not available here.': '这里拿不到它的改动。',
  'Not touched': '没有改动', '{n} more lines: open the session to see the whole file.': '还有 {n} 行：打开这个会话查看完整文件。',
  'changes not available': '拿不到改动', 'cut off: too long': '太长，已截断', 'Adopt this one': '采用这个',
  'only in {who}': '只有 {who} 改了', '{n} more files not shown: open each session to see them.': '还有 {n} 个文件没有显示：分别打开各个会话查看。',
  'Auto-accepts edits': '自动接受编辑', 'Auto mode': '自动模式', 'Does not ask': '不询问', 'Approves everything itself': '全部自行批准',
  'Permission mode: {mode}': '权限模式：{mode}', 'Project muted: no push or sound': '项目已静音：不推送、不响铃', 'Muted: no push or sound': '已静音：不推送、不响铃',
  'Unmute project {project}': '取消静音项目 {project}', 'Unmute': '取消静音', 'Mute': '静音', 'Mute project': '静音整个项目',
  'No push or sound for this session; it still shows in the queue': '这个会话不再推送或响铃，但仍留在队列里',
  'No push or sound for any session in {project}, including new ones': '{project} 里的所有会话（包括以后新开的）都不再推送或响铃',
  'It runs in “{mode}” mode: it can run commands without asking, so nothing reaches this board to approve.': '它以“{mode}”模式运行：执行命令不会先问，所以看板上不会出现要你批准的请求。',
  'Its turn ended, but {n} subagents are still running: it counts as done when they finish.': '它这一轮结束了，但还有 {n} 个子 agent 在跑：等它们跑完才算做完。',
  'Learned {n}': '学到的建议 {n}', 'Learned': '学到的建议', "Suggestions learned from what you decide, and last week's numbers": '从你的决定里学到的建议，以及过去一周的数字',
  '{n}s': '{n} 秒', '{n} min': '{n} 分钟', '{n} h': '{n} 小时',
  'Not this': '不要这个', 'Do not suggest this again': '以后不再建议这一条', 'Always allow': '总是允许',
  'You allowed it {n} times in {s} sessions in the last 30 days and never refused it. Median wait for you: {w}.': '过去 30 天你在 {s} 个会话里批准了 {n} 次，一次都没拒绝过。每次 agent 等你的中位时长：{w}。',
  'For example: {list}': '例如：{list}', 'Make it a rule': '设为规则', 'Rule added. Undo it under Auto rules.': '已添加规则，可以在“自动规则”里撤销。',
  'Stop it being asked': '别再问这个', 'Copy': '复制',
  'Agents asked for this {n} times in {s} sessions and you refused every time. Put it on Claude Code’s deny list (~/.claude/settings.json, or the project’s .claude/settings.json) so it is refused without asking you:': 'agent 在 {s} 个会话里要了 {n} 次，你每次都拒绝了。把它加到 Claude Code 的拒绝列表（~/.claude/settings.json，或项目里的 .claude/settings.json），以后会直接拒绝，不再问你：',
  'You put off its sessions {n} times this week. Muted, it still queues but no longer pushes or beeps.': '这周你把它的会话推迟了 {n} 次。静音后它照样排队，只是不再推送、不再响铃。',
  'Mute it': '静音它', 'Learned from how you work': '从你的使用习惯里学到的',
  'The board watches what you decide and proposes changes when a pattern is clear. Nothing changes until you accept it, and rules can be undone.': '看板会观察你的决定，规律明显时提出调整建议。你点确认之前什么都不会变，规则也可以撤销。',
  'No suggestions right now. They appear once a pattern repeats across sessions.': '暂时没有建议。同样的情况在多个会话里重复出现后，建议就会出现。',
  'The last 7 days': '过去 7 天', 'Decided on the board': '在看板上决定', 'Answered in the terminal': '在终端里回答', 'Handled by rules (clicks saved)': '规则自动处理（省下的点击）',
  'Refused': '拒绝', 'Median time to answer a permission': '批准权限的中位用时', 'Median time to answer a question': '回答提问的中位用时',
  'Time agents spent waiting for you': 'agent 等你的总时长', 'Median time from done to accepted': '从做完到验收的中位用时', 'Asked most often': '最常被要求的',
};

export function t(key, vars) {
  let s = lang() === 'zh' ? (ZH[key] ?? key) : key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  return s;
}

// Static markup: data-i18n (text), data-i18n-title / -placeholder / -aria-label.
export function translatePage(root = document) {
  document.documentElement.lang = lang() === 'zh' ? 'zh-CN' : 'en';
  for (const n of root.querySelectorAll('[data-i18n]')) n.textContent = t(n.dataset.i18n);
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    const data = `i18n${attr[0].toUpperCase()}${attr.slice(1).replace(/-(\w)/g, (_, c) => c.toUpperCase())}`;
    for (const n of root.querySelectorAll(`[data-i18n-${attr}]`)) n.setAttribute(attr, t(n.dataset[data]));
  }
}
