# Orsus 统一架构蓝图

[English](unified-architecture-blueprint.md) | 中文

本蓝图定义了治理 Orsus 内部全部 40 项已追踪缺陷的全系统根治（Phase 1）与九项产品级架构升级（Phase 2）的六个权威子系统。每一项修复与能力都归属于对应的权威子系统，而非并行实现、重复渲染器或局部变通方案。

## 架构原则

- **单一真源（SSOT）**：每项领域事实（实体身份与头像、`orsus://` URI 渲染、动作输入 schema、权限策略、工作区作用域、执行目标、记忆记录、harness 描述符）仅保留一个权威存储或编解码器以及一个共享 UI 原语。
- **零并行临时方案**：废弃并替换历史碎片化实现（`FolderPage`、重复的不透明 ID 正则、分散的人员选择器、重复的 `week-start` 配置行、未统一的悬浮卡片、独占单槽 CUA 锁、`SourceDialog`），全部收敛到权威层。
- **严格作用域隔离**：所有查询、缓存、订阅、侧边栏助手、记忆库与执行绑定均强制执行显式的 `spaceId` / `workspaceId` / `agentId` 边界，并在作用域切换时原子重置。
- **根因治理与真实运行时验证**：每项改动都配套基于 schema 的单元与集成测试，以及真实端到端运行验证（真实 Chromium CDP、真实 macOS `orsus-cua-native`、真实 Colima Docker `orsus/env-gui:local`、真实 OpenSSH `sshd`、真实落盘 SQLite 多轮记忆与实机 `Orsus Dev` Stage-2 桌面启动），完整记录在 [goal-execution-ledger.zh.md](goal-execution-ledger.zh.md)。

## 权威子系统 1：统一实体、身份与工作区作用域引擎

- **归属包**：`packages/experimental/client-workspace-store`、`packages/client/ui-primitives`、`packages/client/ui-workspace`、`packages/client/ui-space`、`packages/client/ui-sidebar-right`、`packages/api/session-controller`、`packages/credentials/orsus-account-platform`、`packages/experimental/client-ui-comms`、`packages/experimental/client-ui-people`、`packages/experimental/client-ui-work`、`packages/experimental/client-ui-goals-dashboards`、`packages/experimental/client-ui-home-inbox`、`packages/client/ui-approval`。
- **头像与外观真源**：`client-workspace-store` 在加载、补丁更新与空间切换时将所有已加载的 `person` 记录同步到 `lab.syncAgentLooks`。统一的 `<lab.PersonAvatar>` 与 `<lab.AvatarStack>` 在任务、目标、文档、沟通、成员、收件箱、首页、集群、自定义与审批栏（`InlineApprovalBar`/`ApprovalPanel`）一致渲染持久化的 agent（智能体）图标与配色。
- **统一人员选择器**：单一 `<lab.PersonPicker>`（支持单选/多选、搜索、可选未指派状态、统一 `<PersonAvatar>`、本地化 Agent 徽章以及成员/agent 分组）取代了任务与项目、目标（`NewGoal` 与 `GoalPeek`）、文档（数据库负责人与共享）、沟通（负责人与成员选择）、首页速记、自动化、日历 `BlockDialog` 以及组织成员（团队协调者、交接与角色分配）中的全部分散选择器。
- **可读会话与工作区命名真源**：共享的 `isOpaqueIdentifier`（覆盖 `'default'` 与 `workspaces/default`）、`formatSessionDisplayTitle` 与 `formatWorkspaceDisplayTitle` 彻底消除 `SessionSummary.displayTitle`、会话标题栏（填充 `activeSpaceTitle`）、面包屑、工作区胶囊、AI（人工智能）助手下拉框、实体标签以及 `usage-report.ts` / `UsageBoard.tsx` 排行（带频道/主题消歧）中暴露的原始 UUID、`resident-<uuid>` 与 `default-workspace`。
- **统一深链会话路由器**：单一导航约定（`openConversationTarget` + `uiCommsOpenChannel(channelId, { messageId })` + `uiCommsOpenDm(personId)`）将任务的 `"打开会话"`、消息引用标签与成员页 `"发消息"`（包含取消隐藏私信与组织列表直达私信操作）精准连接到目标沟通消息锚点或工作会话轮次锚点；跳转时关闭 `SidePeekHost`，对已有或已完成任务遵循 `createIfMissing: false`，并在 agent 回复上直接渲染持久化执行轨迹，不再展示误导性的 `"步骤 (1)"` / `"工作会话"` 胶囊。
- **纯净冷启动与绝对工作区隔离**：首次登录在 `'admitted'` 作用域中抑制无归属的零轮次空白 `"未命名"` 会话（`list.ts` 校验冷态空白；手动重命名后 `primarySpaceId` 始终固定在原空间；遗留的 `workspaces/<uuid>` 目录归类为 `'foreign'`）。`ui-sidebar-right`、`assistant-session-picker` 与 `client-ui-session-workbench` 订阅 `ctx.uiWorkspace.spaceScope`，按空间严格隔离助手会话。

## 权威子系统 2：统一 Orsus URI、富引用与 Notion 级块引擎

- **归属包**：`packages/context/entity-ref`、`packages/client/ui-primitives`、`packages/client/ui-entity-surface`、`packages/client/ui-chat`、`packages/experimental/client-ui-docs`、`packages/experimental/workspace-knowledge`、`packages/experimental/client-ui-work`、`packages/experimental/client-ui-goals-dashboards`、`packages/experimental/client-ui-comms`。
- **全站 `orsus://` 统一渲染**：`parseEntityUri` 同时解析规范 `orsus://` 与历史两段式 `cantilune://workspace/<kind>/<uuid>` URI；`EntityRichText`（启用 `includeShorthand`、避免在 URI 中间截断的 `trimEntityExcerpt`，以及悬浮卡片内 `interactive={false}`）与 `MarkdownText` 彻底消除聊天、沟通线程/侧栏/搜索/置顶、收件箱、首页、悬浮摘要、任务与目标描述、检查点、评论、动态以及空间文档（含行内编辑器与评论框的 `@`/`[[` 实体选择器）中残留的 `[Title](orsus://...)` 原始文本。
- **防溢出悬浮预览卡片**：`EntityChipSlot`、`HoverCard` 与 `EntityHoverFrame` 通过视口防溢出 Portal 渲染（保持 `300–340px` 最小宽度下限、消除双重内边距、无水平裁切并具备正确的明暗表面对比度），同时规范渲染卡片内部的嵌套 `orsus://` 引用标签。
- **万物即页面与单调对齐目录树**：废弃 `FolderPage` 与不可编辑的 `<WikiPages>`；`organization` 与 `folder` 类型文档作为完整可编辑页面打开，并附带可折叠子页面列表。`DocsSidebar` 在第 0 层、嵌套子页与收藏行之间保持一致的缩进对齐，悬停操作按钮不再裁切标题。
- **统一触发菜单（`@` 与 `/`）**：空间编辑器的 `@`、`/` 与评论区 `@` 弹出层共用权威的 `ui-input-trigger` 约定：基于指针位移门槛锁定悬停状态（防止静止光标触发合成 `mousemove` 与键盘 `ArrowUp`/`ArrowDown` 抢焦点）、容忍外层滚动、单行省略截断、`Enter` 选中不误触发评论提交，并遵循 `<MenuSurface>` 规范。
- **Notion 级块生态**：`client-ui-docs` 支持富嵌套 `toggle` / `toggle_h1..h3` / 可调宽 `columns` / `tabs` / Host 持久化的跨页 `synced` 块；KaTeX 数学公式；Shiki 语法高亮 `code`；Mermaid 图表；四形态链接切换器（`URL / Mention / Preview / Web Bookmark`，具备 Host OG 元数据展开与仅悬停工具栏）和四形态文件切换器及行内 `EmbeddedDocumentViewer`（PDF 分页/缩放/调整大小、基于 `office-preview.ts` 的 Office 预览、图片/音频/视频），依托工作区存储持久化；覆盖全部 7+ 核心数据库视图（`Table`、`Board`、`Timeline`、`Calendar`、`List`、`Gallery`、`Chart` 与关联视图）的按视图持久化筛选/排序/分组；不产生孤立聊天会话的真实 LLM（大语言模型）流式 AI 块；Unsplash 图库选择器；以及响应式第三方嵌入（Figma、Miro、Excalidraw、GitHub Gist、CodePen、Spotify、SoundCloud、Whimsical、Canva、Jira、Trello、Forms、Maps）。

## 权威子系统 3：统一状态同步、版本锁、Schema 真源与集群历史引擎

- **归属包**：`packages/experimental/workspace-domain`、`packages/experimental/workspace-work`、`packages/experimental/workspace-people`、`packages/experimental/workspace-comms`、`packages/experimental/client-ui-work`、`packages/experimental/client-ui-goals-dashboards`、`packages/experimental/client-ui-people`、`packages/experimental/client-ui-agent-team`、`packages/experimental/agent-team`、`packages/experimental/client-ui-files`、`packages/workspace/space`、`packages/client/ui-settings-general`、`packages/client/ui-settings-account`、`packages/client/ui-theme`、`packages/client/ui-layout`。
- **Schema 与动作约定真源**：所有 `client-ui-work` 与 `deleteGoal` 调用方严格通过请求选项传递 `force`（`store.act(action, input, { force })`）；`setAgentEnvironment` 与 `GoalsDomain.act` 使用已注册的 `schemaKit` 定义；基于 schema 的契约测试验证每条 UI 载荷与已注册 `workspaceDomain` schema 的一致性。
- **版本水位与操作者归因**：`Peek` 与 `Subtasks` 在本人编辑时推进 `seen` / `ownPendingRef`；所有任务变更写入 `lastBy`；`ChangeNotice` 过滤本人编辑误报（`task.lastBy !== work.actor`）并保持 16px `<AgentAvatar>` 尺寸不变形。
- **目标与项目双向同步及真实任务聚合**：`createProject`、`updateProject`（含 `goalId: null` 解绑）与 `linkProject` 原子维护 `objective.projects` 与 `project.goalId`；`GoalsDomain` 订阅 `workspaceDomain` 的 `task`/`project` 变更，尊重 KR `weight` 并纳入空间 `organization` 项目；`isActiveWorkTask` 统一驱动项目卡片、`ProjectPeek` 与目标 KR 的任务计数。
- **组织/收件箱实时同步、事务化配置表单、默认团队与团队标签页**：`workspace-people` 响应全部 `ctx.humanInbox.onChange` 事件（含携带 `agentId` 的 `'system'` 来源提案）；Agent 配置页与 `People/Peek` 采用受控事务草稿状态机（`isDirty`、放弃修改、原子 `"保存修改"` RPC）；每个空间自动预置真实的 `"默认"` 团队，消除重复的 `"未分配"` 分组；`"团队"` 提升为组织顶层视图标签页，支持真实删除团队与分配成员。
- **统一 UI 外壳、文件、图标、图表与外观**：所有详情抽屉将 `[...]` 置于 `SidePeekHost` 顶栏 `[✕]` 旁，移除图钉与全屏按钮（含 `DatabaseSurface`），隔离任务行 `...` 的指针与键盘事件，去除与行内编辑重复的菜单项，并在任务完成/取消/删除时重算 `blocked` 状态。聊天搜索栏自然停靠无透底；`ConversationContent` 通过 `useLayoutEffect` 同步测量回到底部按钮 `[∨]` 的居中定位；`OrsusMark` 统一全部 178 个 SVG；`attachMount` 与 `FilesSidebar` 接入真实目录与文件选择器；Token 热力图在深色模式下采用高对比度色阶并附带图例；`UsageBoard` 与文档 `ChartDbView` 的图表图例均支持键盘与双击独显/重置；外观设置（`fontSize`、`messageDisplay`、`fullWidth`）实时绑定全局 CSS 变量并在 `clearMember()` 时清理；移除通用设置中重复的 `week-start` 并让所有日历与日期选择器生效。
- **全生命周期集群历史与防卡顿引擎**：SQLite `u_swarm_history_*` 表持久化协作波次、跨度、交接、总线信封与工作运行记录（支持从既有会话回填历史）；范围查询与分桶降采样 RPC 为包含 `Fleet` 在内的全部集群观测视图提供可拖拽/缩放的时间轴，并通过虚拟化行与记忆化布局在 5,200 个跨度下将 DOM 节点控制在 80 行以内，维持流畅的 60fps 渲染。

## 权威子系统 4：统一按 Agent 权限作用域与智能自动审批策略引擎

- **归属包**：`packages/interaction/permission-presets`、`packages/interaction/user-approval`、`packages/experimental/autonomy`、`packages/experimental/auto-review`、`packages/experimental/resident`、`packages/experimental/workspace-domain`、`packages/experimental/client-ui-comms`、`packages/experimental/client-ui-people`、`packages/experimental/org-system-profile`、`packages/client/ui-approval`。
- **按 Agent 严格隔离**：在群聊权限弹出层中修改单个 agent 的权限时仅变更该 agent（`setAutonomy({ agent, autonomy })`），将 `"全部设为…"` 保留为显式批量操作；`"管理 <agent> 完整权限..."` 直接深链至 `Profile.tsx` 中该 agent 的完整权限编辑器，按 agent 展示授权列表与能力并准确区分 `'always'` 与 `'session'` 标签。
- **产品级三模式策略（`ask` / `auto` / `full`）**：
  - 在 `org-system-profile/cordis.patch.yml` 中配置三套独立预设参数组（`read-only` -> `ask`、`workspace-write` -> `auto` 智能策略、`danger-full-access` -> `full`）。
  - 统一四级风险分类引擎（`smart-policy-storage.ts`、`user-approval`、`auto-review`）识别沟通人类消息（`source.kind === 'chat'`）、支持工作会话 `"本次会话允许"` / `"始终允许"` 规则、对 Tier 0/1 低风险动作确定性放行且不被 `AUTO_MATRIX` 覆写、保护 `.git/` / `.orsus/` / `.agents/` 护栏路径，并在审批卡片上展示结构化风险元数据。

## 权威子系统 5：统一执行织网（三表面 CUA、Antigravity/Codex SSH 与 Grok-Bot/Dots 云电脑）

- **归属包**：`packages/browser-use/*`、`packages/experimental/browser-use-env`、`packages/computer-use/*`、`packages/experimental/cua*`、`packages/experimental/computer-use-*`、`packages/experimental/environment*`、`packages/ssh/*`、`packages/api/workspace-files`、`packages/api/terminal-controller`、`packages/experimental/client-ui-environment-view`、`packages/experimental/client-ui-home-inbox`、`packages/experimental/client-ui-files`。
- **浏览器 CDP 可靠性与三表面 CUA（Google Antigravity + `trycua/cua` + OpenAI CUA）**：
  - 透出精确的 `BrowserEnvironmentError` 诊断信息（消除不透明的 HTTP 502），当 Docker 缺少 `orsus/env-gui` 镜像时保留宿主机绑定，按会话隔离 Chromium 配置目录，在 `Relays.getJson` 中关闭复用的 `http.globalAgent`，强制 Bearer 鉴权，并通过多目标 `ComputerUseRouter` 统一支持全部 **3 个 CUA 执行表面**：
    1. **浏览器内 CUA**：真实 Chromium CDP 截屏流 + OpenAI Operator 迷你浏览器地址栏（`navigate`/`back`/`forward`/`reload`/标签页）+ Antigravity 控制光晕（`data-control-glow="agent"|"step-in"|"human"|"paused"`）+ 人工接管验证横幅 + 直接鼠标/键盘/文本接管。
    2. **宿主机全局桌面 CUA**：以 `.accessory` 激活策略（`1`）运行的预编译 Swift 驱动 `orsus-cua-native`（`native/bin/darwin-arm64/orsus-cua-native`，由 `packages/experimental/cua-macos/src/native-build.ts` 构建），集成 ScreenCaptureKit 采帧、POSIX `mmap` `SharedMemoryFrameBuffer`、`AXObserverCache`、不劫持物理光标的 `SLEventPostToPid` 输入、`trycua/cua` SVG 预测轨迹与角框 `VirtualCursorOverlay`、L0/L1/L2 `cuaRouter`、`mcp-server.ts` CUA MCP 桥接以及 L5 零 token 编译 skill（技能）回放。
    3. **容器桌面 CUA**：在各 agent 专属容器内持久运行 `:99` Xvfb + XFCE4 + `x11vnc`（`:5900`）+ 有头 Chromium CDP（`:9222`）+ `/opt/orsus/helper`（`:17700`）REST/MCP 守护进程。
- **端到端 SSH 流程（Google Antigravity + ChatGPT Codex）**：
  - `packages/experimental/environment-ssh` 提供 `parseSshCommandString` 快速粘贴解析、`~/.ssh/config` 导入、加密密钥/密码/口令（基于 `ELECTRON_RUN_AS_NODE=1` 的 `SSH_ASKPASS`）凭证库配置、`@Remote listRemoteDirectories`，以及通过 `SshEnvironmentProvider` 引导 `REMOTE_NODE_HELPER_SOURCE` 实现远程 `sandbox`、collect 模式 `process`、远程 `WorkspaceFiles` 读写与交互式 PTY `terminal`。
  - `SshProfileModal.tsx` 提供 Antigravity 风格四阶段实时连接步进器与远程目录浏览；`EnvironmentTargetPill.tsx` 挂载于 `conversation.session.header.actions`，支持 Codex 风格一键切换本机/容器/SSH，并配套 `Cmd+K` 命令面板指令（`command:connect-ssh`、`command:open-workstation`）。
- **按 Agent 专属虚拟桌面容器（xAI Grok Bot + OpenAI ChatGPT Dots）**：
  - 基于本地多阶段 Colima Docker 镜像 **`orsus/env-core:local`** 与 **`orsus/env-gui:local`**（`build-local.sh`），配合可插拔 `sandbox-adapters.ts`（Docker、SSH-Docker、K8s、MicroVM）、`scope: 'owner'` 持久化 `/workspace` 与浏览器配置卷，以及实时 `DockerEnvironmentProvider` `snapshot` + `restore` 快照回滚（保留容器权限的 `tar --numeric-owner`）。
  - `AgentPresencePanel.tsx` 渲染 Grok-Bot / Dots 风格的 **`<Agent> 的专属云电脑`** 16:10 实时画中画工作站卡片，展示执行目标徽章、运行/待机遥测与五入口快速启动栏（`browser`、`desktop`、`terminal`、`files`、`snapshot`），点击进入四模式工作站控制台（`Browser`/`Desktop`/`Terminal`/`Files`）并支持 Grok-Bot 零 token 例程固化（`@Remote compileRoutine`）。

## 权威子系统 6：主动运行时、同构扩展、无损更新、富输出、深度记忆与多 Harness 集群

- **7×24 主动运行时（`heartbeat`、`intervention`、`duty`、`apps/desktop/src/presence.ts`、`client-ui-home-inbox`、`client-ui-environment-view`）**：打通全部 5 类事件源（消息、心跳、定时任务、钩子、Webhook）、基于 Electron `powerMonitor` 的空闲/全屏打断门控、主动冷启动简报卡片、可中断异步子会话、右上角 `活动` 动态流、`AgentPresencePanel` 以及支持暂停/恢复的分屏接管。
- **分类扩展与 100% 同构安装器（`client-ui-customize`、`workspace-people`、`plugin-market`、`skill-filesystem`、`capability-catalog`）**：废弃 `SourceDialog`，按语义领域对能力分组，支持注册外部插件市场、在磁盘上开关与删除规范 `SKILL.md`、对称执行 MCP/插件常驻授权，并向模型暴露同构的 `capability_request` 工具。
- **无损自动更新与零重置迁移（`apps/desktop`、`apps/desktop-host`、`home-paths`、`ui-settings-general`、`ui-sidebar`）**：在设置页内联挂载 `UpdateStatusCard`，支持 macOS/Windows 应用更新并重启，更新前备份 `.credentials.yaml`、`settings.json`、`orsus.sqlite`、`sessions/`、`memory/` 与 `skills/`，在跨版本启动时完整保留已迁移的 Cantilune/Orsus 凭证、引导状态与 SQLite 数据。
- **GPT 级富交互输出块（`ui-primitives/markdown`、`client-ui-comms`、`core/system-prompt`、`bundle/web-app`）**：提供声明式富排版块（`callout`、`timeline`、`data-table`、`bento/columns`、`accordion`、`diff`、`carousel` 与通用 Markdown `tabs`），组件内部完整解析 `orsus://` 引用，为沟通页注入 `MarkdownDelegateProvider`，加固 HTML 产物 iframe，并在系统提示词装配中注入精简的 `RICH_LAYOUT_GUIDANCE`。
- **深度记忆系统（Zep `Graphiti` + Mem0 `OpenMemory` + `Mnemosyne-OS`）（`memory`、`memory-sqlite`、`tool-memory`、`resident`、`client-ui-knowledge`、`space-peer-auth`）**：
  - 权威 `scope-resolver.ts`（`Global/User` -> `Space/Org` -> `Project` -> `Agent` -> `Session`）、SQLite v7 增量迁移（`paused_at`、`memory_lifecycle_events`、`memory_governance_proposals`、`memory_ingestion_watermarks`、`entity_summaries`）、RRF+MMR+PPR 混合检索、Label Propagation 社区聚类、确定性 `ADD|UPDATE|DELETE|NOOP` 调和、双时态边失效与 `asOf` 时间旅行查询、将暂停事实从召回与 `<layered_memory>` 实时提示词注入（同时覆盖工作会话与常驻 agent）排除的 `Paused` 开关、按客户端/harness 的访问归因与分析、零依赖 `createMemoryMcpServer`（`clientId: 'mcp'`），以及精简的三视图 `MemoryExplorer.tsx`、交互式 `MemoryGraphView.tsx` 与 `Ask Memory`。
- **Paradev + Paseo 多 Harness 编排器（`subagent/*`、`worktree`、`resident`、`workspace-people`、`client-ui-agent-team`、`ui-conversation`）**：原生 `orsus` 适配器（`harness-native.ts`）、真实 `agy`/`codex`/`claude-code`/`opencode`/`gemini-cli` 探针、统一权限路由、持久化按 agent（`workspace-people` `harnessId`）与按会话的 harness 绑定、以工作区为中心的 Paradev/Paseo 单栏启动器（`自动执行` / `双引擎并行对比` / `独立评审`）、隔离 `git worktree` 差异审查/采纳/丢弃，以及实时流式 `HarnessFleetView`。
- **零卡顿运行时、启动完全停稳、凭证保留与空间文档呈现（`cua-macos`、`client/modules`、`client/web`、`storage-sqlite`、`credentials-local`、`session-persistence-jsonl`、`plugin-manager`、`workspace-knowledge`、`client-ui-docs`、`apps/desktop/scripts/dev.ts`）**：
  - 预编译 `orsus-cua-native` 新鲜度快路径（`tryFreshSourceExecutable`）与 `.dev-runtime-stamp.json` 跳过重复冒烟，消除 25 秒启动卡顿；`ClientEntries.whenIdle()` 与 `awaitBootQuiescence()` 消除 `web boot: ...: loading` 过早判定竞态。
  - `reconcileWorkspaceUnitInvariants()` 在历史库合并后维护 `u_workspace_workspaces` 与 `unit_globals` 注册表不变量；`LocalCredentialProvider` 的历史主用户（`legacyOwnerId`）凭证继承与 `ORSUS_API_KEY` 别名映射在不削弱多用户隔离的前提下完整保留升级前 API 密钥。
  - `JsonlSessionPersistence` 的版本键 `headerCache`、有界并发冷会话扫描、`MemoryExplorerController` 并行读取以及 `PluginManager` 基于 `statSync` 的组合包与配置补丁缓存消除数秒级 Host 阻塞（将 `记忆` 加载从 4,658ms 降至 71ms，SidePeek 水合从 12.7s 降至 240ms）。
  - `workspace-knowledge` 在列表查询中投影 `page.cover` 回退（`data:image/...` 与渐变预设）和纯文本 `excerpt`；`SpaceDocHeader` 支持封面预设与图片上传，`DocPeekBody` 即时渲染摘要并无缝水合完整 Markdown 正文。
