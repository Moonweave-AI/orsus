# apps/web 浏览器 e2e

[English](README.md) | 中文

这些测试在进程内启动真实的 web 组合，并用真实浏览器通过真实 HTTP 驱动它。Chromium 运行整个 lane；[模型与推理强度选择场景](declared-reasoning.e2e.ts) 还在 WebKit 中运行，以覆盖原生鼠标焦点行为。[会话回放恢复](session-replay-reload.e2e.ts)还在 WebKit 中运行，共用 `fresh-round-trip` 的录制和预期输出，不改写这些文件。该用例覆盖输出中刷新、完成后刷新和重新打开 Session。该 lane 的运行机制——模式、fixture（测试前置数据）、golden，以及与 `orsus web` 之间刻意保留的组合差异——记录在 [`scaffold.ts`](scaffold.ts) 和 [浏览器 e2e Agent Note](../../../.agents/notes/implemented/testing/2026-07-24-web-gui-browser-e2e-lane.zh.md) 中。

[头像裁剪场景](profile-home.e2e.ts) 将生产账户组件编译到持有本地个人资料状态的浏览器 fixture。Chromium 实际执行文件读取、图片解码、拖动、缩放和 JPEG 编码；断言检查保存图片的尺寸和像素，不替换 Canvas API。

需要显式启用的 [Agent 设备侧栏场景](device-sidebar.e2e.ts) 使用组织系统 profile，通过智能体资料页的“打开电脑”按钮打开电脑，创建真实 Space、resident、已挂载工作区和录制的工作会话，验证归属数据延迟到达时的首次打开、刷新后重新打开已有 resident 会话、切换两个 Agent 并复用各自独立的容器、选择已删除执行目标后的恢复、实时画面解码、终端输出、在 Files 中读取终端创建的文件、侧栏收起与缩放恢复，以及切换 Space 后的隔离。准备 profile 的 GUI 镜像及兼容 Docker 的运行时，构建后执行 `ORSUS_SNAPSHOT=replay ORSUS_DEVICE_SIDEBAR_CONTAINER=1 pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/device-sidebar.e2e.ts`。未设置此标志时跳过场景；清理阶段会销毁 fixture 的 resident 容器与卷。

手动[窗口导航测量](window-navigation.perf.ts) 使用 25 份合成文档和 12 张不同头像。它报告真实点击到导航选中、目标内容就绪的耗时，分别记录首次 Space 目录显示与共享快照页数可见的时间，并测量文档提交到该页数刷新的耗时。每个样本包含 API 请求路径。构建后运行 `pnpm exec vitest run --config vitest.web.perf.config.ts apps/web/tests/window-navigation.perf.ts`，不要同时运行构建或其他基准任务。测量排除首次引导、外部网络延迟、模型调用和内存占用，不设 CI 时间阈值。

独立的 `remaining visible` 用例枚举全局导航，跳过上述已测的三个面板，逐一打开其他入口，并通过文档树检查 Docs。就绪条件必须是数据已加载、指定空态或明确记录的错误状态，不能仅凭导航选中判定。点击到观察完成的时间包含浏览器驱动的观察开销。通过 `ORSUS_WINDOW_PANELS=Inbox,Swarm` 配合 `-t 'remaining visible'` 可复查指定入口；`Docs` 选择文档树用例。

安装工作区依赖后，在仓库根目录安装浏览器及其系统依赖：

```sh
pnpm --filter @moonweaveai/orsus-web-frontend exec playwright install --with-deps chromium webkit
```

在 Linux 上，`--with-deps` 会通过系统包管理器安装依赖。持久化 CI VM 必须通过镜像维护提供这些依赖，CI 只安装浏览器程序，遵循[故障切换手册](../../../.agents/notes/implemented/process/2026-07-26-ci-failover-runbook.zh.md)的要求。

普通场景以没有已登记 Workspace 或 Session、但持久化标记记录默认 Workspace 已被删除的状态启动，使显式文件夹选择场景自行决定 cwd。`launchWebScaffold({ firstUse: true })` 保留初始化资格，供启动场景使用。

[原生项目聊天场景](native-project-chat.e2e.ts) 为内置 Web 组合提供无需密钥的语义模型。普通聊天的首个模型请求必须包含原生工具和工作流说明；后续工具结果驱动真实项目、已激活的正式计划、分配给团队成员的任务及执行 Session。领域记录与团队管理页面分别验证这些结果，不依赖助手的文字陈述。

手动[记忆工作台测量](memory-studio.perf.ts)写入 1,000 和 10,000 条事实，分别使用 12 或 400 个实体名称、八个已命名的合成 Session，以及占十分之一的长文本。每个负载运行三个独立样本，每个样本独占新的 scaffold 和浏览器。报告包括首次内容、三次热返回、最旧记录的搜索与固定筛选、分页到 600 行、滚动、图谱选择与缩放、来源导航和 Space 隔离。原始输出包含帧间隔、长任务、Event Timing 条目、DOM/堆样本和 API 响应大小。构建后运行 `pnpm exec vitest run --config vitest.web.perf.config.ts apps/web/tests/memory-studio.perf.ts`，期间不运行其他检查。测量排除模型调用与提取、全库图谱绘制、硬件呈现和将全部 10,000 行加载到 DOM；耗时仅用于诊断，不是 CI 阈值。取消与重试竞态由知识包的确定性组件测试覆盖。

## 完成状态观察

依赖状态的用例使用 Workspace、接纳、附件和模型流屏障，区分可见中间状态与已完成操作。模型选择器的持久化断言等待默认设置保存完成，不以菜单关闭作为完成信号。详情关闭等待框架过渡结束；归档验证为 seed Session 设置显式标题，并跨重载跟踪该身份。[CI 测试可靠性工作流](../../../.agents/skills/orsus-ci-test-reliability/SKILL.md#synchronize-on-state)负责这些同步规则。

[空闲提交交接](idle-submission-handoff.e2e.ts)对 Host 帧和浏览器中的消息归位的等待使用 scaffold 的 30 秒 Turn 完成预算。Vitest 负责 scaffold 清理，使 replay 消耗检查错误不会覆盖场景中失败的断言。

插件管理器的开关为 Host 的 profile 写入与 store 随后的 inventory 读取预留 `PLUGIN_TOGGLE_SETTLE_MS`（10 秒），这两步完成后才会重新发布 `aria-checked`；链路的实测值记录在该常量的 JSDoc 中。

显式滚动使用 `support.ts` 的 `scrollIntoView`：旧元素脱离 DOM 时重新解析 locator，并在同一个浏览器任务中检查连接状态、执行原生滚动。各场景保留滚动后的可见性与几何断言。

## 这些是 Host 面的测试

它们在根 `tsconfig.host.json` 中做类型检查，而不在 Client aggregate 中，因为它们直接读取 Host 服务：`ctx.connection`、Host 侧 `SessionStore` 与 `ctx.sessionProjectionCache`。运行时驱动浏览器并不使一个文件成为 Client 程序的一部分——两个 face 在相同的键上以不同服务合并 Cordis `Context`，因此单个程序无法同时看见两者。把这些文件挪进 Client aggregate 会让每一处 Host 服务访问都无法编译。

## 不要在此 import `@moonweaveai/orsus-client-*`

import 一个 Client 包——无论值还是类型——都会把它整个 TypeScript 工程、以及它引用的每个工程拉进 **Host 构建图**。这已经坑过本 lane 一次：四个 Client 消费方包引用了 `api/remotes` 的 Client face，而该 face 必须等 Host tsdown 生成 `@moonweaveai/orsus-goal/remote` 之后才能编译，于是 Host 构建阶段变成在等一个由它自己产出的产物。

当某个场景需要 Client 持有的常量或纯函数时，改为在此处镜像一份，并紧挨着一条注释掉的 import 点明源模块。这样漂移会表现为选择器未命中或镜像值陈旧——是响亮的失败，绝不会是静默通过。`scaffold.ts` 按此规则镜像 welcome-notice 的 namespace、确认字段、版本和被断言的中文文案。

built-client harness 是例外。`assembled-boot.ts` import `AppWebEntry`、boot manifest（元数据清单）类型与 `RemoteMock`；`assembled-remote.ts` import Client test runtime 的默认响应与 `RemoteMock`。这些包是显式的工程引用，用于通过测试持有的 carrier 启动真实 shell。chat 场景仍在 `support.ts` 中镜像 `conversationContextKey`，而不 import 其 Client owner。

没有任何机制强制这条规则；靠 review 守住它。
