---
description: "实验组地图：可公开安装的预稳定原型。"
kind: "package-group"
---

# packages/experimental

[English](README.md) | 中文

## 概述

实验性能力可按需安装和组合，但不提供产品支持承诺。包命名和发布遵循[实验包策略](../../scripts/experimental-package-policy.ts)。[可选组合规则](../../.agents/notes/implemented/architecture/2026-09-21-experimental-capabilities-as-optional-bundles.zh.md)决定哪些能力以默认关闭状态随安装提供，并在 GUI 插件管理器的官方分组显式启用。

## 目录

- [实验性、可选与官方](#status)
- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="status"></a>
## 实验性、可选与官方

**实验性**表示整个公开能力仍在评估中，不属于产品支持承诺。其行为或 API 可能变更，能力也可能被撤回；工程、安全、文档、测试和已发布数据的义务仍然适用。只有其完整公开约定均为实验性或仅限内部使用的包才属于本组；产品包中的实验选项仍归原产品职责所有。

**可选**表示用户显式选择该能力。**官方**表示项目维护并在插件页列出该包。两者均不表示成熟度；发布、默认安装和界面可见性也不决定成熟度。组外产品包承担维护职责，其公开 API 仍遵循仓库的预稳定政策。

晋升需要明确的产品职责、公开行为与限制、当前消费者、发布内容以及测试证据。晋升时将包移入对应产品组，应用该组的命名规则，并同时更新受影响的消费者。[子树规则](AGENTS.md)规定依赖隔离和发布要求。

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`tool-session-query`](tool-session-query/README.zh.md) | 按工作区授权的模型会话搜索、追踪与事件读取 | — |
| [`messages`](messages/README.zh.md) | 已授权的本地消息日志、归档导入和只读查询工具 | — |
| [`session-search`](session-search/README.zh.md) | 可选实验性全局会话搜索工具 | — |
| [`ralph-bundle`](ralph-bundle/README.zh.md) | 带隔离 workflow 引擎的可选重复委派 | — |
| [`terminal-bundle`](terminal-bundle/README.zh.md) | 可选全局持久终端工具 | — |
| [`badge-skill-bundle`](badge-skill-bundle/README.zh.md) | 可选 powered-by-orsus 徽章技能 | — |
| [`session-titles-bundle`](session-titles-bundle/README.zh.md) | 随对话中人类提示更新的可选标题 | — |
| [`hook-protocol`](hook-protocol/README.zh.md) | 钩子桥接的通信类型与持久事件 | — |
| [`hooks-claude-code`](hooks-claude-code/README.zh.md) | Claude Code 钩子桥接 | — |
| [`hooks-codex`](hooks-codex/README.zh.md) | Codex 钩子桥接 | — |
| [`webhook`](webhook/README.zh.md) | 已认证投递分发与 Workspace Session 创建 | `ctx.webhookRuntime` |
| [`webhook-github`](webhook-github/README.zh.md) | 带签名的 GitHub webhook 入口 | — |
| [`session-title-all-prompts-llm`](session-title-all-prompts-llm/README.zh.md) | 根据所有人类提示生成会话标题 | — |
| [`tool-terminal`](tool-terminal/README.zh.md) | 持久终端工具 | — |
| [`tool-ralph`](tool-ralph/README.zh.md) | 有界重复委派任务 | — |
| [`skill-badge`](skill-badge/README.zh.md) | powered-by-orsus 徽章技能 | — |
| [`translator`](translator/README.zh.md) | 免登录 Google 与 Bing 文本翻译 | `ctx.translator` |
| [`client-ui-cot-translation`](client-ui-cot-translation/README.zh.md) | 展开的思考内容翻译与原文控件 | `ctx.cotTranslation` |
| [`cot-translation-bundle`](cot-translation-bundle/README.zh.md) | 默认禁用的思考内容翻译组合 | — |
| [`client-ui-environment-view`](client-ui-environment-view/README.zh.md) | 观看并接管 Agent 浏览器或桌面的环境标签页 | `ctx.environmentView`、`ctx.environmentTakeover` |
| [`mcp-apps-host`](mcp-apps-host/README.zh.md) | 沙箱框架中的交互式 MCP Apps | `ctx.mcpApps` |
| [`integrations`](integrations/README.zh.md) | 已连接的应用：目录、账户、规则、带回执的调用与变更事件 | `ctx.integrations` |
| [`integration-apps`](integration-apps/README.zh.md) | 代码、消息、任务、页面、文件、办公、订阅、研究、设计、监控、数据、AI 与搜索类应用的定义 | — |
| [`code-review`](code-review/README.zh.md) | 已连接代码服务器与本地分支的合并请求：评论、检查、结论与合并 | `ctx.codeReview` |
| [`client-ui-code-review`](client-ui-code-review/README.zh.md) | 代码评审页面 | — |
| [`openui`](openui/README.zh.md) | 带实时界面部件的回答：提示段落与渲染器 | — |
| [`speech-to-text`](speech-to-text/README.zh.md) | 具名语音识别 Provider | `ctx.speechToText` |
| [`speech-to-text-sensevoice`](speech-to-text-sensevoice/README.zh.md) | 托管本地 SenseVoice 推理 | — |
| [`api-speech-to-text`](api-speech-to-text/README.zh.md) | 带认证的临时转写 Remote | `ctx.speechController` |
| [`client-ui-voice-input`](client-ui-voice-input/README.zh.md) | 麦克风录音与版本检查后的草稿插入 | — |
| [`plugin-market-bundle`](plugin-market-bundle/README.zh.md) | 自定义插件市场服务与第二阶段领域包及环境镜像市场目录 | — |
| [`voice-input-bundle`](voice-input-bundle/README.zh.md) | 默认禁用的可选语音输入组合 | — |
| [`agent-team-profile`](agent-team-profile/README.zh.md) | 面向未启用工作区层的 profile 的 Agent Teams 协作、工具与 Web UI 组合包 | — |
| [`agent-team`](agent-team/README.zh.md) | 具名 teammate，成员之间直接消息与持久共享任务板 | `ctx.agentTeams` |
| [`resident`](resident/README.zh.md) | 带版本化章程的持久常驻 agent 身份 | `ctx.residents` |
| [`space-peer-auth`](space-peer-auth/README.zh.md) | 为常驻成员档案 RPC 绑定 Space 登录 | — |
| [`resident-profile-controller`](resident-profile-controller/README.zh.md) | 基于 Space 认证的常驻成员档案、记忆更正与章程草案 Host 控制器 | `ctx.residentProfile` |
| [`org-system-profile`](org-system-profile/README.zh.md) | 随附 Web 与 Desktop 工作区层：常驻 agent、组织、人力准入、职责、目标、自动化、预算、Space 聊天与组织 Web 页面 | — |
| [`watchdog`](watchdog/README.zh.md) | 针对存活、卡住的轮次、重复调用与花费的独立监视器及受限 Host 控制接口 | `ctx.watchdog` |
| [`watchdog-profile`](watchdog-profile/README.zh.md) | 把 watchdog 监视器作为独立 `orsus` 进程运行的 profile 层 | — |
| [`client-ui-agent-team`](client-ui-agent-team/README.zh.md) | Web Team roster、任务板与 teammate 导航 | — |
| [`client-ui-files`](client-ui-files/README.zh.md) | 文件页：编辑器分组、标签页、文件夹视图、快速打开、搜索、草稿和侧边栏文件树 | — |
| [`client-ui-people`](client-ui-people/README.zh.md) | 成员与组织页：组织图、关系图、角色、名册、动态、上报与智能体档案 | — |
| [`client-ui-home-inbox`](client-ui-home-inbox/README.zh.md) | 首页：到期任务、等待决定的事项、最新简报，以及常驻智能体状态和每日预算 | — |
| [`client-ui-goals-dashboards`](client-ui-goals-dashboards/README.zh.md) | 单个成员的工作统计：待决事项、到期任务、运行中的智能体和目标进度 | `ctx.workMetrics` |
| [`client-ui-customize`](client-ui-customize/README.zh.md) | 自定义页（插件、发现、连接器、技能、自动化）以及智能体与凭据设置分区 | — |
| [`client-ui-goals-dashboards`](client-ui-goals-dashboards/README.zh.md) | 目标树、按类型显示的关键结果进度、负责人、贡献者、关联项目和数值历史 | — |
| [`client-ui-goals-dashboards`](client-ui-goals-dashboards/README.zh.md) | 自动化编辑器：触发、扁平条件和动作，对一条示例记录做干运行，以及运行记录 | `ctx.automationsPage` |
| [`client-ui-space-views`](client-ui-space-views/README.zh.md) | 已保存表单视图的提交，以及其他空间已保存视图类型的渲染器插槽与安装提示 | `ctx.form` |
| [`client-ui-command-palette`](client-ui-command-palette/README.zh.md) | Web 全局命令面板：跳转、新建、命令与搜索 | `ctx.commandPalette` |
| [`client-workspace-store`](client-workspace-store/README.zh.md) | 工作区域的浏览器实体缓存：变更流、操作与撤销 | `ctx.workspaceStore` |
| [`client-ui-knowledge`](client-ui-knowledge/README.zh.md) | 命令面板中的提问：只引用提问者可读的来源，并可保存为页面或任务 | `ctx.knowledgePage` |
| [`memory`](memory/README.zh.md) | resident 记忆的 Service Definition：有效时间事实、可信等级与 as-of 召回 | `ctx.memory` |
| [`memory-embedded`](memory-embedded/README.zh.md) | OrsusMem 的嵌入式 `node:sqlite` 存储引擎（`ctx.memory`）：FTS5 召回、双时态历史与旧版 v8 迁移 | `ctx.memory` |
| [`duty`](duty/README.zh.md) | 常驻智能体 duty 准入管线、触发源、静默时段门禁与准入账本 | `ctx.duties` |
| [`heartbeat`](heartbeat/README.zh.md) | 来自章程 `heartbeat` 小节的逐常驻智能体 tick：轻量上下文、静默确认、忙碌延后、五类议程与闲置预算 | `ctx.heartbeat` |
| [`user-model`](user-model/README.zh.md) | 在常驻智能体记忆中保存所有者声明的偏好、经人工确认前不可信的推断作息、打扰边界和可记录的个性化上下文 | `ctx.userModel` |
| [`intervention`](intervention/README.zh.md) | 干预策略与 `notify` 工具：常驻智能体的主动消息按价值、紧急度、置信度、打扰成本、每日预算与由反馈学得的阈值，立即送达、留待摘要或丢弃 | `ctx.intervention` |
| [`connectors`](connectors/README.zh.md) | Gmail、Microsoft Graph 与 IMAP/CalDAV 邮件日历连接器：推送转职责事件、搜索、读取、起草，以及需批准的发送和日历变更 | `ctx.connectors` |
| [`environment`](environment/README.zh.md) | 持久、隔离的智能体环境、host 提供方、引用计数租约与宿主机容量限制 | `ctx.environments` |
| [`environment-apple-container`](environment-apple-container/README.zh.md) | 在 Apple 芯片 macOS 26+ 上通过 vsock 或 exec-stdio 运行每容器一虚拟机的 Apple container 环境提供方 | — |
| [`environment-ssh`](environment-ssh/README.zh.md) | 将 SSH 别名绑定为持久远端环境，复用现有 SSH 辅助程序 | — |
| [`mcp-environment`](mcp-environment/README.zh.md) | 放置提供方：在智能体绑定的环境内运行 MCP 服务器并转发 HTTP 端口 | `ctx.mcpPlacement` |
| [`environment-docker`](environment-docker/README.zh.md) | 兼容 Docker Engine API 的提供方，在每个环境独立的内部网络中运行无 root、非特权容器 | — |
| [`environment-egress`](environment-egress/README.zh.md) | 面向隔离环境的凭据反向代理网关、经网关的带凭据 git 远程、SNI/DNS 正向代理、出站策略与审计流 | `ctx.egress` |
| [`environment-images`](environment-images/README.zh.md) | env-core、env-gui、env-gpu 多架构镜像配方，带 MCP 服务器与证据钩子的 GROBID、Docling、MinerU、olmOCR 文档解析层，按摘要固定的目录、SBOM 清单与共享缓存方案 | `ctx.environmentImages` |
| [`capability-catalog`](capability-catalog/README.zh.md) | 插件市场条目、白名单内的 MCP 注册表服务器、技能、环境镜像与领域包的排序索引，逐来源报告并按计划刷新 | `ctx.capabilities` |
| [`otel-genai`](otel-genai/README.zh.md) | 经 `ctx.otel` 导出模型、工具与智能体步骤的 OpenTelemetry GenAI span，以及环境 CPU、内存、磁盘与出站指标 | — |
| [`render`](render/README.zh.md) | 在会话环境内把 mermaid、graphviz、d2、vega-lite、wavedrom、svg、html、latex、pdf-page、excalidraw、matplotlib、plotly 渲染为 PNG 或 SVG 附件，并给出带位置的语法错误 | `ctx.render` |
| [`channels`](channels/README.zh.md) | Telegram、电子邮件、企业微信（微信）、QQ、Slack 与 Discord 渠道适配器：带签名的入站消息成为不可信的 duty 事件，对所有者的回复为例行发送，其他出站文本需等待审批 | `ctx.channels` |
| [`evidence`](evidence/README.zh.md) | 内容寻址的主张与来源账本、约束结果主张的运行可复现元组，以及 PROV-O、RO-Crate 1.2、BibTeX 与 CSL JSON 导出 | `ctx.evidence` |
| [`scholar`](scholar/README.zh.md) | 覆盖十个来源、按来源限速并带 `scholar_cache` 响应缓存与 MCP stdio 服务器的礼貌池学术客户端 | `ctx.scholar` |
| [`pack-hardware`](pack-hardware/README.zh.md) | 硬件领域包（电路、EDA、嵌入式）：VCD/SPICE/FST 波形引擎与 MCP 服务器、KiCad ERC/DRC 与 Gerber/BOM 校验、带证据的数据手册 C 头文件提取，以及 `hardware-flash` 安全分类器 | `ctx.hardwarePack` |
| [`pack-life`](pack-life/README.zh.md) | “账单与订阅”账本，带收据、发票和对账单解析器与心跳检查；拒绝购买确认并停在购物车的商务暂存，以及向所有者的 `commerce_checkout` 交接 | `ctx.billsLedger`、`ctx.commerceGuard` |
| [`pack-science`](pack-science/README.zh.md) | 科学领域包，含基于 `/cache` 的 `pixi` 工具链、面向 NCBI Entrez、UniProt、RCSB PDB、AlphaFold DB、ChEMBL、Reactome、ClinicalTrials.gov 与 Galaxy 的统一只读连接器 MCP 服务器及 SHA-256 证据描述符、`science-hash` 与 Lean 4/Z3 验证器、四项科学技能、角色/职责模板及评测套件 | `ctx.scienceConnectors` |
| [`pack-design`](pack-design/README.zh.md) | 设计领域包：接线 Penpot MCP、`media`/`render`/`look` 原子能力、W3C DTCG 令牌校验导出、WCAG 2.1/APCA 对比度检查、SVG 资源检查、五项 Agent Skills、角色职责模板与无密钥设计评分表评测套件 | 在 `ctx.tools` 注册工具、在 `ctx.skills` 注册技能、在 `ctx.autonomy` 注册 `publish` 分类器 |
| [`pack-build`](pack-build/README.zh.md) | 建造领域包（施工、CAD、BIM）：STEP/IFC-SPF 解析与无损编辑器、可配置的建筑合规检查器、带 `ctx.evolve` 钩子的代码 CAD 尺寸检查器、专业签章安全闸门、内置技能与无密钥评测套件 | `ctx.buildPack` |
| [`pack-finance`](pack-finance/README.zh.md) | 金融领域包：基于 `/cache` 的量化 Python `pixi` 工具链、只读时点 `market-data` MCP 服务器（SEC EDGAR、FRED、AKShare/Baostock、经凭据网关路由的 Tushare/Polygon/Databento、CCXT 公开端点）、加载期交易密钥拒绝、`never` 类 `trade`/`payment`/`transfer` 护栏、`finance-backtest` 回测有效性验证器、四项技能、角色职责模板与评测套件 | `ctx.financeMarketData`、`ctx.financePack` |
| [`pack-ai-research`](pack-ai-research/README.zh.md) | AI 研究领域包（旗舰包 #1）：支持 `VARIANT=cpu\|cuda` 的 TeX Live/latexmk/Tectonic/Quarto 镜像与基于 `/cache` 的 `pixi` 工具链（PyTorch CPU/CUDA、可选 JAX、MLflow、Optuna、DVC、Ray 客户端、Hugging Face CLI、Jupyter）、桥接 `research-loop` 与 `evidence` 的消融网格规划器、实验报告与手稿验证器集成、面向外部发布与非自有仓库 PR 的 `publish` 安全分类器、四项技能、角色职责模板与无密钥评测套件 | `ctx.aiResearchPack` |
| [`verify`](verify/README.zh.md) | 验证器注册表，七个内置验证器（可执行、评分表、跨模型、形式化、数据、LaTeX 主张一致性、LaTeX 编译日志）把每个结论记录为证据主张 | `ctx.verifiers` |
| [`bench`](bench/README.zh.md) | 基准运行器：通过无头配置在全新的临时环境中运行固定的任务套件，按运行、任务、模型和包版本存储结果，拒绝超出成本上限的运行，并按基线对通过率回归设闸 | `ctx.bench` |
| [`media`](media/README.zh.md) | 基于提供方的图像与语音生成服务，含 `image_generate`、`image_edit`、`speech_synthesize` 工具和仅供测试的回放提供方 | `ctx.media` |
| [`media-comfyui`](media-comfyui/README.zh.md) | 在 GPU 环境内的服务器上运行 ComfyUI 工作流模板的媒体提供方，只通过该环境访问 | 提供 `comfyui` 媒体提供方 |
| [`media-cloud`](media-cloud/README.zh.md) | `ctx.media` 的托管提供方（OpenAI、Google，以及直连或经由 fal 的 Black Forest Labs），从 `ctx.credentials` 读取密钥并把提供方失败映射为 media 错误 | 提供 `ctx.media` 提供方 |
| [`agent-bus`](agent-bus/README.zh.md) | 常驻智能体、圈子和人之间的信封、线程、跳数与预算限制，以及投递 | `ctx.agentBus` |
| [`space-chat`](space-chat/README.zh.md) | 聊天频道、常驻智能体聊天投递、总线投影，以及写回总线的卡片操作 | `ctx.spaceChat` |
| [`tool-agent-bus`](tool-agent-bus/README.zh.md) | 供模型发送、读取和列出 agent-bus 线程的工具 | 在 `ctx.tools` 上注册工具；使用 `ctx.agentBus` |
| [`budget`](budget/README.zh.md) | 常驻智能体、圈子与项目的模型花费账本，以及只作用于本账户的花费速率熔断 | `ctx.budget` |
| [`human-inbox`](human-inbox/README.zh.md) | 常驻 agent 的人类收件箱队列、决定审计与审批桥接 | `ctx.humanInbox` |
| [`autonomy`](autonomy/README.zh.md) | 常驻智能体自治矩阵执行：动作类别、pre-execute 闸门，以及越级动作转为收件箱草稿或审批 | `ctx.autonomy` |
| [`taint`](taint/README.zh.md) | 按会话的污点状态与出口闸门：自上次人工验证输入以来影响过模型的最低信任，以及对敏感操作的批准或拒绝决定 | `ctx.taint` |
| [`org`](org/README.zh.md) | 圈子、角色、任命与整合决策记录 | `ctx.org` |
| [`workforce`](workforce/README.zh.md) | 基于已存生命周期记录的常驻成员准入与凭据授权、访问撤销，以及在临时环境中的试用期运行 | `ctx.workforce`、`ctx.workforceProbation` |
| [`objectives`](objectives/README.zh.md) | 目标树：带参与者和关联项目的目标，以及取值跟随绑定记录的关键结果 | `ctx.objectives` |
| [`automations`](automations/README.zh.md) | Space 自动化引擎：触发器、条件，以及数据、智能体和外部动作，分派时重新校验授权人 | `ctx.automations` |
| [`auto-review`](auto-review/README.zh.md) | 在每个原生或 PTC inner 工具调用前使用同一模型审查 | — |
| [`claude-code-mods`](claude-code-mods/README.zh.md) | 把 Claude Code 模组作为插件运行：钩子链落在 harness 扩展点上，并在提示框上方绘制横幅 | `ctx.claudeCodeMods` |
| [`client-ui-claude-code-mods`](client-ui-claude-code-mods/README.zh.md) | 在提示框上方绘制模组树并把按钮点击发回的 Web 横幅 | — |
| [`ptc-runtime-python`](ptc-runtime-python/README.zh.md) | PTC 执行 seam 的 CPython 子进程后端 | `ctx.ptcRuntime` |
| [CUA](cua/README.zh.md) | 共享应用与窗口对象、授权和已记录的执行。 | 库 |
| [macOS CUA](cua-macos/README.zh.md) | Swift 原生执行与平台组件准备。 | `ctx.computerUse` |
| [`computer-use-cua-driver-mcp`](computer-use-cua-driver-mcp/README.zh.md) | 通过 MCP 使用已安装的 Cua Driver | `ctx.computerUse` |
| [`computer-use-cua-driver-native`](computer-use-cua-driver-native/README.zh.md) | 嵌入 Cua Driver 原生 npm 运行时 | `ctx.computerUse` |
| [`computer-use-env`](computer-use-env/README.zh.md) | 在智能体绑定环境内运行的虚拟桌面与计算机操作 | `ctx.computerUse` |
| [`screen-session`](screen-session/README.zh.md) | 本机全屏计算机操作会话状态机、接管计时器、双按 Escape 停止与确认路由 | `ctx.screenSession` |
| [`browser-use-playwright-mcp`](browser-use-playwright-mcp/README.zh.md) | 通过 MCP 提供 Playwright 浏览器工具 | `ctx.browserUse` |
| [`browser-use-chrome-devtools-mcp`](browser-use-chrome-devtools-mcp/README.zh.md) | 通过 MCP 提供 Chrome DevTools 检查与浏览器控制 | `ctx.browserUse` |
| [`browser-use-stagehand-native`](browser-use-stagehand-native/README.zh.md) | Stagehand 浏览器操作与显式配置的原生模型 | `ctx.browserUse` |
| [`browser-use-env`](browser-use-env/README.zh.md) | 在 Agent 绑定环境内运行 Chromium，每个 Agent 一个浏览器上下文 | `ctx.browserEnvironment` |
| [`browser-use-runtime`](browser-use-runtime/README.zh.md) | 实验性提供方共享的 Session 浏览器资源 | — |
| [`inspector`](inspector/README.zh.md) | 用于 Host 调试、Client Runtime 检查、网络采集与 Cordis 树的跨 realm CDP hub | `ctx.inspector` |
| [`session-inspector`](session-inspector/README.zh.md) | 展示原始 Session 日志与 Chat 节点的 Sidebar 表格 | — |
| [`inspector-profile`](inspector-profile/README.zh.md) | 用于 Session 日志与 Chat 节点检查的可选 Web 组合包 | — |
| [`tool-agent-team`](tool-agent-team/README.zh.md) | 让模型创建、发消息与协调 teammate 的九个工具 | 按作用域注册工具到 `ctx.tools` |
| [`tool-memory`](tool-memory/README.zh.md) | 三个工具，让 resident 在自己的记忆中召回、记住事实并请求遗忘 | 在 `ctx.tools` 上注册工具；使用 `ctx.residentMemory` |
| [`tool-resident`](tool-resident/README.zh.md) | 读取自己的章程并提出修订草案 | 在 `ctx.tools` 上注册工具；使用 `ctx.residentCharters` |
| [`tool-environment`](tool-environment/README.zh.md) | `environment` 工具：查看状态、快照、经批准的恢复与变更请求，以及为已绑定环境转发 Host 端口 | 在 `ctx.tools` 上注册工具；使用 `ctx.environments` 与 `ctx.environmentBindings` |
| [`tool-worktree`](tool-worktree/README.zh.md) | 创建并进入工作树的可选 bundle 与模型工具 | `ctx.tools` |
| [`webworker-packer`](webworker-packer/README.zh.md) | 构建浏览器 worker 预览所消费的 gzip 压缩虚拟文件系统（VFS）镜像 | 库与 CLI（命令行界面），不使用 ctx key |
| [`webworker-runtime`](webworker-runtime/README.zh.md) | 在专用浏览器 worker 中运行 harness 插件树 | 库与 worker 入口，不使用 ctx key |
| [`worktree`](worktree/README.zh.md) | 创建具名 Git 工作树并改变调用 Session 的当前目录 | `ctx.worktrees` |

-----

<a id="related-documentation"></a>
## 相关文档

- [实验包发布说明](../../scripts/experimental-package-policy.ts)——默认公开与私有例外。
- [工作树](../../docs/subsystems/worktrees.zh.md)——显式创建分支与检出目录。
- [计算机操作](../../docs/subsystems/computer-use.zh.md)——桌面提供方选择。
- [浏览器操作](../../docs/subsystems/browser-use.zh.md)——浏览器提供方选择与 Session 所有权。
- [Agent Teams 子系统](../../docs/subsystems/agent-team.zh.md)——持久 Team 类型与 `ctx.agentTeams` 服务 API。
- [记忆子系统](../../docs/subsystems/memory.zh.md)——resident 事实、可信等级与 as-of 召回。
- [智能体总线](../../docs/subsystems/agent-bus.zh.md)——信封、线程、投递与限制。
- [Space 平台](../../docs/subsystems/space-platform.zh.md) — 聊天频道、`chat` 投递、总线投影与卡片操作。
- [实验子树规则](AGENTS.md)——实验状态放宽了什么、不放宽什么。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
