# Orca、T3 Code 与社区讨论复查（2026-12-10）

在 2026-11-22 调研的基础上复查。资料来自官方文档、GitHub issue 和讨论区（按反应数和评论数排序）、Hacker News 和评测文章。Reddit 和 X 没能直接读到，相关结论只来自二手转述，下文已标出。星标数各来源说法差得很远，这里不引用。

## 一句话结论

两家都**只能实时管理自己启动的会话**：
- Orca 文档建议"从它的下拉框启动 agent，不要自己敲命令"。它会读 `~/.claude`、`~/.codex` 的 transcript，但只用来搜索和续接，没有实时状态。
- T3 Code 只能一次性导入最近 30 天的会话，最多 200 条消息，工具调用会被丢掉。

"不管在哪启动都能实时接管"仍然是我们独有的位置。

> 2026-12-21 更正：只对 Orca 和 T3 Code 成立。Vibe Island、Open Island 和 claude-code-monitor 也能审批外部启动的会话，见 [路线判断](strategy-2026-12-21.md)。

## Orca（stablyai/orca）

- **终端里的 agent 默认以 `--dangerously-skip-permissions` 运行**（"worktree 本身就是沙箱"）。权限卡片和提问卡片只在 Chat UI 里有。https://orca.dev/docs/agents/native-chat
- **Activity Center（实验性）** 按时间倒序排列，不按优先级。https://orca.dev/docs/activity
- **通知**：按机器静音、按类别设提示音、Dock 角标、"标为未读"。https://orca.dev/docs/notifications
- **用量**：5 小时、每日、每周三个窗口，80% 时提醒。https://orca.dev/docs/agents/usage-tracking
- **和我们直接相关的 issue**：
  - #57851：一天里在 39 个对话中点了 80 次"允许"，想要一个集中的审批队列。
  - #8377：想要跨 worktree、以 agent 为中心的总览，"等输入的要特别显眼"。
  - #12577：想要"跳到下一个等我的"快捷键。
  - #57384：想让 Needs you 按优先级排序。
  - #4375：turn 中途空闲时通知刷屏。
  - #26767：想关掉协调者的提醒。
  - #9512：想在 Orca 里直接提交 PR review。
- **社区**：
  - 好评集中在手机控制、未聚焦面板也能看到状态、Gmail 式的未读。
  - 差评集中在太重（Electron、"一切都从 worktree 开始"）。
  - 一篇评测发现，`orca` CLI 能让任何 agent 往别的 shell 里发命令，作者因此卸载了它。https://martintapia.com/blog/2026/i-tried-orca-and-vscode-agents-window-i-went-back-to-tmux-shortly-after

## T3 Code（pingdotgg/t3code）

- **权限模式**：每个会话有 Supervised / Auto-accept edits / Auto / Full access 四档。子 agent 的审批显示在父会话里。https://t3.codes/docs/permission-modes
- **侧栏分组**：Pinned / Active / Working / Settled / Snoozed。Snoozed 的会话遇到审批、提问、报错会自动醒来。Cmd+K 可以搜标题、分支、PR 和消息内容。https://t3.codes/docs/thread-sidebar
- **PR 监控**：每 2 分钟轮询一次，CI 失败、收到评审、出现冲突、合并时会唤醒 agent。https://t3.codes/docs/source-control
- **给外部 agent 的 MCP**：提供 `t3_thread_wait`，CLI 返回退出码 2 表示"在等用户输入"。https://t3.codes/docs/outside-agents
- **讨论区投票较高的想法**：
  - 每个会话的上下文用量（65 票）。
  - 托盘或菜单栏图标（56 票）。
  - 桌面在用时不推送到手机（50 票）。
  - 遥测透明（40 票）。
  - 每个会话的 token 和费用（39 票）。
- **11 月的遥测风波**：v0.1.11 把账号 ID 做了不加盐的哈希后上报。https://news.ycombinator.com/item?id=50636552

## 同类工具的社区痛点（cmux、herdr、paseo、happy、agent-deck 等）

按证据强弱排列：

1. **状态不准**：空闲、需要输入、运行中混淆。还有一种情况是子 agent 还在跑，主会话就显示空闲。
   - cmux #1027、herdr #4511、claude-code #45781。
2. **通知疲劳**：
   - 自动批准的操作每一步都弹通知（cmux #10017）。
   - idle_prompt 重复提醒（cmux #3602）。
   - 想要按工作区静音（cmux #942、#2038）。
3. **配额和限流**：限流后没有任何提示，看不到重置时间（happy #565）。
4. **上下文窗口**：上下文满了就走到死路（happy #652）。
5. **改的名字被覆盖**（agent-deck #1554、cmux #10978）。
6. **多机器**：远程会话不出现在列表里（herdr #1170）。
7. **跨会话搜索**（cmux #1786）。
8. **悄悄改了用户的权限设置**：
   - 更新后强制 bypass（cmux #3547）。
   - 全局跳过 hook 的信任确认（cmux #8136）。
9. **孤儿 worktree 和 tmux 会话没人清理**（emdash #2580）。
10. **PR 轮询耗尽 GitHub 配额**（cmux #2746）。我们已经是每个仓库只列一次。

## 本次实现（对照上面的证据）

| 功能 | 证据 |
|---|---|
| 静音单个会话或整个项目（不推送、不响铃，仍然排队；项目静音对新会话同样生效） | cmux #942、#2038、#3602，Orca #4375、#26767，Orca 的按机器静音 |
| 卡片上显示权限模式，跳过审批的模式标红 | Orca 终端默认 YOLO，cmux #3547、#8136，T3 的权限模式，happy #1156 |
| 子 agent 还在跑时不算做完 | herdr #4511，claude-code #45781，Orca #4375 |
| 筛选覆盖对话内容、待批命令和 PR 编号 | cmux #1786，T3 Cmd+K |

## 已有、不用再做

这些我们已经实现，不需要重复：
- 集中审批队列（Orca #57851）
- 按优先级排序的 Needs you（#57384、#8377）
- 下一个等你的快捷键 `N`（#12577）
- 未读与状态分开
- 稍后再说，有新事自动醒来
- 配额窗口
- 上下文百分比
- 改名不被覆盖
- 每仓库一次的 PR 轮询
- 桌面在看时不推送
- 只读的 MCP
- 无遥测

## 还可以做（按价值排序）

1. **在看板上提交 PR review**（Orca #9512）。需要 GitHub 写权限，要先想清楚权限边界。
2. **清理视图**：列出已经没有活会话的 worktree、分支和 tmux 会话（emdash #2580、paseo #1227）。
3. **按账号（`CLAUDE_CONFIG_DIR`）区分会话和配额**（claude-code #18435、Orca #11557）。只显示，不做切换（违反服务条款的风险见 T3 FAQ）。
4. **MCP 里的 `wait_for_session` 区分"在等人"和"做完了"**，类似 T3 的退出码 2。
5. **托盘或菜单栏图标显示等你的数量**（T3 讨论区 56 票）。
