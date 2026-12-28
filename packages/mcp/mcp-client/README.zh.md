---
description: "面向部署方与维护者的 MCP 客户端桥接说明，用于选择、配置或排查连接到外部 MCP 服务器、并将其工具注册到 ctx.tools 的插件。"
kind: "package-reference"
---

# @moonweaveai/orsus-mcp-client

[English](README.md) | 中文

## 概述

`orsus-mcp-client` 让模型使用外部 MCP（Model Context Protocol）服务器的工具与资源。每台服务器配置一条记录；其工具使用 `mcp__github__create_issue` 这样的名称。默认不启用任何服务器。随附 profile 已提供[共享资源发现与读取](../mcp-resources/README.zh.md)。调用方作用域为空时，不添加 MCP 工具或提示词文本。服务器指令作为字面文本加入已记录的系统提示词；MCP 提示词模板不受支持。缓慢或崩溃的服务器可能延迟启动，或让调用失败直至恢复。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当模型需要像调用原生工具一样调用外部 MCP 服务器时，添加 `orsus-mcp-client`。为每台服务器指定唯一名称和传输方式。客户端先尝试 MCP 规范版本 2026-07-28，对只有更早版本的服务器改用 `initialize` 握手；连接状态和连接测试会报告正在使用的版本。本地程序使用 stdio，远端服务使用 Streamable HTTP；stdio 协商会先启动临时探测进程，再启动实际服务进程。

### 最小配置

每台服务器添加一条配置项即可，无需其他内容。harness 启动后，服务器的工具会出现在模型的工具列表中。

```yaml
- id: mcp-github
  name: '@moonweaveai/orsus-mcp-client'
  config:
    serverName: github
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-github']
    env:
      GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN

- id: mcp-web
  name: '@moonweaveai/orsus-mcp-client'
  config:
    serverName: web
    transport: streamable-http
    url: http://localhost:3000/mcp
    headers:
      Authorization: !!js '`Bearer ${process.env.MCP_TOKEN}`'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `transport` | 必填 | `stdio` 或 `streamable-http` |
| `serverName` | 必填 | 服务器工具名称的 namespace；`[A-Za-z0-9_-]{1,32}`，在一个注册作用域内唯一 |
| `command` / `args` / `env` / `cwd` | — | stdio：可执行文件、参数、合并到清洗过的环境之上的额外环境变量、工作目录 |
| `url` / `headers` | — | streamable-http：端点 URL 与额外请求标头 |
| `toolCallTimeoutMs` | `60,000` | 同步工具调用、单次资源请求或单次 Tasks RPC（`tasks/get`、`tasks/update`、`tasks/cancel`）的超时 |
| `taskPollIntervalMs` | `1,000` | 未设置 `tasks.initialPollIntervalMs` 时的正整数初始 Tasks 轮询间隔；最大 2,147,483,647 毫秒 |
| `tasks` | 解析默认值 | Tasks 轮询退避与上限（`initialPollIntervalMs` 1,000、`maxPollIntervalMs` 30,000、`backoffMultiplier` 2、`maxPollAttempts` 300、`maxDurationMs` 3,600,000、`inputTimeoutMs` 120,000）；所有默认值仅在解析阶段生效 |
| `protocolVersion` | 未设置 | 设为 `2026-07-28` 时拒绝没有该版本的服务器；其他值在加载时失败 |
| `maxInputRounds` | `10` | 每次调用的多轮往返请求最大轮数；服务器索取更多轮时调用失败 |
| `maxInstructionBytes` | `32,768` | 包括服务器归属信息在内的服务器指令 UTF-8 字节上限；超出时连接失败 |
| `failOnStartupError` | `false` | 初始连接或工具同步失败时拒绝插件激活 |
| `reconnect.enabled` | `true` | 连接丢失后自动重新连接 |
| `reconnect.initialDelayMs` | `500` | 首次重连延迟；每次连续失败尝试翻倍 |
| `reconnect.maxDelayMs` | `30,000` | 退避上限；同时是重置尝试预算所需的正常运行时长 |
| `reconnect.maxAttempts` | `10` | 每次中断内连续失败尝试次数上限，超出后放弃 |
| `placement` | `host` | `host` 在宿主机上启动服务器；`environment` 通过 `ctx.mcpPlacement` 在绑定给所属智能体的环境内运行服务器 |
| `terminateGraceMs` | `2,000` | 环境放置：服务器或中继进程在被终止前允许用于退出的毫秒数 |
| `relayCommand` | `node` | 环境放置、streamable-http：环境内运行端口转发中继的可执行文件 |
| `maxForwardedConnections` | `16` | 环境放置、streamable-http：同时打开的转发连接数上限 |

生成的[配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-mcp-client)是每个受支持字段的穷尽式真源。

启动后，服务器的工具会以 `mcp__<serverName>__<tool>` 形式出现——试着用一条提示词调用其中一个。如果初始连接失败，harness 仍会启动，但该服务器的工具不会出现，并会记录一条错误。设置 `failOnStartupError: true` 会拒绝插件激活；[app-boot 的启动策略](../../boot/app-boot/README.zh.md)仍允许可选 MCP 配置项失败，而不中止 harness。

### 工具命名与共存

模型看到每个工具都带有稳定的服务器限定名称：`mcp__<serverName>__<rawName>`，例如 `mcp__github__create_issue`——与 Claude Code 和 Codex 使用的命名形态相同。只要服务器保持相同的工具名称，名称就保持不变，因此会话历史与权限规则在重启和重载后仍然有效。两个服务器可以同时提供名为 `search` 的工具，分别以 `mcp__github__search` 和 `mcp__web__search` 共存。

- 发布相同工具名称（例如 `search`）的两个服务器会在各自的 namespace 下共存。
- 两条配置项使用相同的服务器名称时，后加载的一条会在加载时以明确错误失败。
- 服务器在工具列表中两次列出同一工具时，其工具列表会被作为无效列表拒绝，上一组工具保持可用。
- SDK 负责发现分页及页数上限。发现失败会保留之前的工具；格式错误的游标链遵循 SDK 的处理行为。
- 工具更新与已有工具名称冲突时，该更新会被整体拒绝——绝不会得到该服务器的部分工具集。

### 调用工具与读取结果

模型调用 MCP 工具时，调用会以每次调用超时（默认 60 秒）发往远程服务器，并像其他工具调用一样可以取消。结果按块顺序以普通文本返回；资源链接以文本形式显示名称与 URI。如果服务器报告错误，调用会明确失败——模型不会看到虚假的成功。

当前模型接受图片输入且 harness 启用了附件功能时支持图片；图片会像其他图片一样出现在对话中。不支持图片时——以及服务器返回音频或嵌入资源时——模型会看到清晰的诊断消息，而不是什么都没有。

### 启动、工具更新与重连

服务器的工具会在 harness 开始首个轮次之前出现。服务器更改工具列表时，模型的工具集会自动更新；更新失败时，上一组工具继续可用。

服务器连接断开时——例如本地服务器进程崩溃——插件会以从 500 ms 起逐次翻倍、上限 30 s 的延迟自动重连，并刷新工具集；重连进度在日志中可见。中断期间最后已知的工具仍会列出，但对它们的调用会失败，直到服务器恢复。连续失败十次后，该服务器的工具会被移除，重连停止，直到你重载配置或重启 harness；服务器持续连接一段时间后，该计数会重置。设置 `reconnect.enabled: false` 可禁用自动重连——此时工具在断开后仍会列出，但调用失败，直到你重载。编辑配置项会在原地重载服务器连接，未变的名称保持不变。

对于本地 `uv` / `uvx` stdio 服务器（包括固定提交的官方 Google Colab MCP 服务器 `git+https://github.com/googlecolab/colab-mcp@b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1`），传输层会在 Windows（含带空格路径）、macOS 与 Linux 的常用用户目录中自动定位 `uv`/`uvx`，透传当前 HTTP/HTTPS/SOCKS 代理变量，在需要时补齐 `--python 3.13` 与 `--with socksio`，并拒绝无关的 PyPI `colab-mcp` 包。

### 环境内的服务器

在智能体作用域的条目上设置 `placement: environment`，并挂载 `@moonweaveai/orsus-experimental-mcp-environment` 作为提供方，服务器即运行在绑定给其智能体的环境内。stdio 服务器通过环境的子进程运行时启动，只在该环境内可见；`env` 成为环境内的进程环境，不转发宿主机环境。streamable-http 服务器必须已在环境内监听回环地址（`url` 主机为 `127.0.0.1`、`localhost` 或 `[::1]`，协议为 `http`）；每个连接经由在环境内启动的中继进程，因此宿主机上没有任何监听器。条目在没有提供方、没有所属智能体作用域、带有 `oauth` 或 URL 非回环时加载即失败。服务器在其智能体绑定后连接，重新绑定会使其在新环境内重连。`testMcpServer` 将采用此放置的草稿报告为不可测试。

包根导出 `RelayTunnel`，供需要连接到环境内服务的 Host 使用 TCP 流。使用方须先关闭隧道，再释放子进程运行时。

可流式 HTTP 配置项可设置 `oauth`（`redirectUrl`，可选 `scope`、`clientName`、`clientMetadataUrl`），以 OAuth 2.1 与 PKCE 登录；将 `redirectUrl` 设为 `<Host 源>/api/mcp.oauth-callback`，由 Host 自行完成登录；令牌以授权记录保存在 credentials 服务中，不写入配置。将 `clientMetadataUrl` 设为本客户端标识元数据文档的 HTTPS URL，授权服务器支持时以其作为客户端标识；否则 SDK 动态注册。`headers` 与 `env` 的值是 `role('secret')`：配置视图、插件配置页和所有界面只显示是否已设置。Host 可读取每个服务器的状态、手动重连、用 `testMcpServer` 测试草稿配置项、开始或完成登录，并按 RFC 7009 吊销令牌。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释桥接背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **服务器限定身份。** 每个 MCP 工具都有稳定的身份 `(serverName, rawName)`。namespace 是本地配置，绝不采用远程 `serverInfo.name`——远程名称不可信、在部署间不唯一、且升级时可能变化，这些都不允许静默重命名面向模型的工具。
- **命名是固定约定。** 公开名称是 `(serverName, rawName)` 的纯函数，并满足 DeepSeek 函数名称约定；有损规范化会追加 12 位十六进制 SHA-256 hash，使不同身份绝不会折叠。会话历史与权限规则因此能在 HMR（热模块替换）、重新同步和其他服务器变化后保持有效。
- **原始名称是唯一的协议名称。** `tools/call` 始终收到原始名称；公开名称绝不会发给服务器，也绝不会被解析来还原原始名称。
- **要么完整世代，要么没有。** 同步会原子地交换世代：获取失败保留上一世代，注册冲突则回滚整个尝试中的世代。
- **一个规范值，一个投影。** 执行器保留完整的规范 MCP 返回值，并准备有序图文内容。`projectContent` 在 `tools/post-execute` 之前安装已准备的内容，让省略策略看到真实图片块。后续策略的内容替换、值替换和阻止均保持生效。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config` schema、`serverName` 预留、激活等待 |
| [`src/connection.ts`](src/connection.ts) | 连接监督器：客户端世代、重连策略、尝试预算、dispose（资源释放） |
| [`src/server-context.ts`](src/server-context.ts) | 资源提供方注册与字面服务器指令 |
| [`src/tools.ts`](src/tools.ts) | 工具桥接：发现、命名、注册交换、执行、图片投影 |
| [`src/tasks.ts`](src/tasks.ts) | MCP Tasks 驱动：`ctx.jobs` 后台任务提升、退避轮询、上限与 `tasks/cancel` |
| [`src/task-input.ts`](src/task-input.ts) | 任务中途 `elicitation/create` 投影、前台 `ctx.userQuestions` 与无人值守 `'mcp/task-input'` 延续 |
| [`src/task-error.ts`](src/task-error.ts) | `McpTaskError` 及其机器码 |
| [`src/transport.ts`](src/transport.ts) | 传输工厂：带清洗环境的 stdio spawn、Streamable HTTP |

导出的 `createMcpToolDefinition(ctx, options)` 将上游工具 schema 和原始结果回调适配到相同的规范值、错误和持久化图像投影。每次回调都收到原样的 `ToolExecution`，包括其 Agent 和取消信号；SDK 的规范类型校验会在投影前检查返回结果。调用方负责注册、取消截止时间和提供方卸载。原生 Cua Driver 提供方使用此适配函数，无需打开 MCP 传输。

### 生命周期与同步

`apply` 解析重连策略、在当前注册作用域内预留 `serverName`、启动监督器，并等待初始连接加发现完成。独立 agent（智能体）作用域可以复用相同 namespace，因为其工具与传输彼此隔离；同一作用域内重复会在加载时失败。监督器把所有同步——初始、通知与重连——串行到同一条队列，因此两次同步绝不会交错执行各自的先 dispose 后注册交换。dispose 会取消待执行的重连、关闭协商中的传输或已绑定的客户端、等待进行中的尝试与排队同步完全停稳，然后注销当前世代。

SDK 通过旧版通知或现代协议订阅接收工具列表变化。监督器将每次重新同步排队；获取失败时保留之前的注册代，注册冲突则回滚本次尝试。每次故障共享一个尝试预算：连续失败达到 `maxAttempts` 后注销工具并停止重连；连接持续超过 `maxDelayMs` 则重置预算。

### 工具执行内部细节

工具调用向 SDK 提供原始名称、完整工具定义、JSON 参数、取消信号及配置的超时。SDK 负责核心协议校验、已声明输出 schema 的校验和现代协议请求 header；桥接器负责校验 Tasks 扩展回复。成功结果规范值为 `{ content: JsonValue[], structuredContent? }`，为编程调用方及 PTC 模式保留有效的 MCP JSON 块。MCP `isError` 结果会在图片持久化前抛出。桥接器在保存前校验整批图片；拒绝时将每张图片投影为诊断文本。


### 协议版本与 Tasks

每次连接先用 `server/discover` 探测。支持 2026-07-28 的服务器在每个请求的 `_meta` 中收到版本与客户端能力，不建立会话。其他明确的答复，或 stdio 服务器没有应答时，经 SDK 的旧版路径执行 `initialize` 握手：服务器可以保持 Streamable HTTP 会话（`Mcp-Session-Id`），无需订阅即可发送通知，并接收 `notifications/cancelled`。服务器无法访问、返回 HTTP 5xx 或拒绝登录时，本次尝试直接失败，不做握手。此类会话丢失（HTTP 404）或其通知流无法恢复时，连接会重连并重新初始化；卸载时用 `DELETE` 结束会话。stdio 服务器收到探测即退出时，会为握手再启动一次，放在环境中的服务器也一样；若再次退出，本次尝试以该错误失败。2026-07-28 的列表结果带有 `ttlMs` 与 `cacheScope`；SDK 在新鲜期内用每连接缓存响应重复的列表请求，`list_changed` 通知使其失效。请求由 SDK 的 `Mcp-Method` 与 `Mcp-Name` 头路由。现有同步工具与资源结果仍由 SDK 校验。固定版本 SDK 的结果解码器尚不支持现代 Tasks，因此桥接器在协商完成后直接通过该连接的传输发送 Tasks 请求，并在将最终工具结果交还 SDK 前校验回复。

客户端能力声明 [Tasks 扩展](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks)。挂载 `ctx.jobs` 且声明支持的服务端为 `tools/call` 返回任务句柄时，桥接器将其注册为 `mcp` 后台任务并立即返回任务 ID，使智能体可结束当前轮次并在稍后用 `job_output` 收取结果或用 `job_kill` 取消。未挂载 `ctx.jobs` 时，轮询在工具截止时间内前台执行。轮询按 `tasks.backoffMultiplier` 从 `tasks.initialPollIntervalMs`（或 `taskPollIntervalMs`）指数退避至 `tasks.maxPollIntervalMs`，在不超出该上限的前提下尊重服务端 `pollIntervalMs`，并在达到 `tasks.maxPollAttempts`、`tasks.maxDurationMs` 或任务 `ttlMs` 过期时停止。TTL 自服务端 `createdAt` 起算（`createdAt` 晚于首次本地观察时说明服务端时钟更快，此时改从首次观察起算），因此在提升前等待过的句柄会与服务端同时过期。无效任务数据、任务 ID 改变、远端失败和服务端错误都会以类型化 `McpTaskError` 结束任务。

客户端只声明 elicitation 与 Tasks 扩展，不提供 Roots、Sampling 与 Logging。多轮往返请求（`input_required` 结果）会原样回传不透明的 `requestState` 并重试，所有内嵌 elicitation 均答复 `decline`，最多 `maxInputRounds` 轮；内嵌的采样或 roots 请求使调用失败。对于任务中途的 `input_required` elicitation 请求，前台轮次（`agent.status === 'running'`）通过 `ctx.userQuestions` 询问（受 `tasks.inputTimeoutMs` 约束，绝不创建收件箱条目），无人值守轮次（空闲智能体或无前台应答方）则派发作用域化的 `'mcp/task-input'` 瀑布事件并附带单次 `continueWith` 延续，以便收件箱提供方排队条目并在人工应答后仅提交一次 `tasks/update`；请求携带 `expiresAt`（任务 TTL 或最长时长），供条目设置过期时间。无提供方认领、或收件箱条目过期或被拒绝的请求，会以记录日志的 `MCP_TASK_INPUT_DECLINED` 原因和任务进度行回复 `decline`，不再静默；挂载 human-inbox 插件时由它认领。不支持的任务输入方法使任务失败并请求 `tasks/cancel`。`job_kill`、调用者取消、超时或轮询上限、无效轮询回复与插件卸载均请求 `tasks/cancel`；确认回复不保证远端工作已停止，取消失败会记录远端结果未知的警告。

### 环境清洗（stdio）

子进程环境以子进程 seam 的 `scrubbedParentEnv()` 为基座——删除匹配 `/KEY|PASSWORD|SECRET|TOKEN/i` 的环境名称与所有 `ORSUS_*` 名称——再在其上合并配置的 `env`，因此显式覆盖得以保留。实际 spawn 由 MCP SDK 负责；本包共享清洗定义，而非 spawn 路径。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享工具注册表逐步进入桥接的设计证据与可运行的示例配置。

- [工具子系统参考](../../../docs/subsystems/tools.zh.md)——接收已桥接工具的 `ToolRuntime` 与 `ctx.tools.register()` 约定。
- [历史MCP 客户端插件 Agent Note](../../../.agents/notes/archived/feature/2026-07-07-mcp-client-plugin.md)——命名不变式、发现与执行设计、备选方案与后果。
- [规范工具输出约定 reference](../../core/tools/README.zh.md)——MCP 结果如何映射进规范工具输出约定。
- [第三方记忆 MCP 指南](../../../docs/user/guide/mcp-memory.zh.md)——使用本包的三份记忆服务器 overlay。
- [生成配置目录](../../../docs/config-catalog.zh.md#moonweaveaiorsus-mcp-client)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 已发现的 MCP 工具

#### 模型看到什么

发现成功后，SDK 接受的 MCP 工具以原生工具名称 `mcp__<serverName>__<rawName>`（或其确定性规范化形式）出现，携带服务器描述和输入 schema。重新同步会替换注册代；释放或重连预算耗尽会移除工具。未声明 tools 能力的服务器以空工具集连接。

#### Token 影响

工具注册期间，工具描述与输入 schema 会进入每次请求；重新同步会替换而非累积 schema，服务器限定名称也会为每个工具定义和调用增加 token。已配置客户端还会启用[共享资源工具与服务器名称提示词](../mcp-resources/README.zh.md#model-experience)。

#### KV Cache 影响

已发现工具集合及其 schema 不变时，工具定义前缀保持稳定。增加、移除、重命名或更改工具的重新同步会替换定义，并可能使从第一个变化的 schema token 起的复用失效；恢复未变列表的重连会生成完全相同的定义，前缀保持稳定。

### 工具调用历史与结果

#### 模型看到什么

公开工具名称和 JSON 参数保留在 assistant 历史中。对于同步结果，规范值始终为程序化调用方与 PTC 模式调用方保留完整的 MCP JSON 块与可选结构化内容；受支持的图片块在确切路由能力得到证明后，按原始顺序与文本一起投影。支持 Tasks 的服务器返回任务句柄且挂载了 `ctx.jobs` 时，工具返回 `{ kind: 'background', jobId, taskId }` 并渲染 `started background job <jobId> (MCP task <taskId>). Collect its result with job_output or stop it with job_kill.`，所属智能体在任务结项后通过 `job_output` 收取最终文本。`job_output` 只承载文本，因此结果文本沿用与同步调用相同的内容投影，将 `structuredContent` 作为一行 JSON 追加，并把图片块渲染为说明无法以图片交付的诊断。被拒绝的图片、音频、嵌入资源、资源链接与未知块继续以有界文本诊断可见；MCP `isError` 会在图片持久化之前拒绝调用。

#### Token 影响

参数、映射后的文本与持久图片引用保留到压缩（compaction）发生时。内联 MCP base64 只存在于执行局部的规范值中，绝不会复制进会话事件；提供方会从附件存储读取经过校验的字节。音频与嵌入资源载荷不会进入模型上下文。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 服务器指令

#### 模型看到什么

每个成功连接返回的非空白指令保存在一个带服务器名称的段落中。未返回指令或指令仅含空白时，不向提示词添加文本。花括号保持字面值。替代连接仅在发现成功后发布其指令；释放或耗尽恢复预算时移除该段落。

#### Token 影响

作用域段落生效期间，服务器指令为模型请求贡献文本。资源文档仅通过显式资源读取进入历史。

#### KV Cache 影响

未变化的指令保留相同提示词文本。更新或移除指令会改变下一次组装的系统消息及其可复用前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明你无法用本插件做什么、以及何时需要运维注意。它们是当前包约束，不是与其他 MCP 客户端的对比，也不是任务积压。

- **环境放置需要已绑定的智能体与提供方**——客户端不会启动 HTTP 服务器，不支持 `oauth`，环境须提供 `relayCommand` 可执行文件；见[放置提供方](../../experimental/mcp-environment/README.zh.md)。
- **资源按需读取**——随附 profile 提供[共享资源服务](../mcp-resources/README.zh.md)；资源订阅与 MCP 提示词模板不受支持。
- **启动与发现超时继承自 MCP SDK**——插件不暴露单独的连接或发现超时。协商与发现使用 SDK 默认的 60 秒请求超时；发现也使用 SDK 的页数上限。插件卸载先关闭传输以中断待处理的启动请求，再等待清理。
- **重连处理协商失败与传输关闭**——初始探测失败或 stdio 子进程崩溃都会使用配置的重连预算。HTTP 建立连接后，请求失败使用 SDK 传输的恢复机制，而非重新创建连接。
- **图片是唯一的持久丰富结果桥接**——PNG、JPEG、WebP 与 GIF 在确切能力得到证明后进入 Native 上下文。音频与嵌入资源载荷仍只存在于执行局部并带明确诊断，资源链接只以文本保留名称与 URI。
- **无效的协议结果或输出 schema 由 SDK 拒绝**——桥接器不接受旧式 `toolResult` 替代结果，也不绕过已声明的 schema 校验。
- **旧版服务器没有 2026-07-28 的功能**——Tasks 与多轮往返请求需要该版本。两种版本下同步 elicitation 都被拒绝；Tasks 中途输入通过 `ctx.userQuestions`（前台）与 `'mcp/task-input'`（无人值守）支持交互式应答。
- **后台任务结果为文本**——`job_output` 无法承载图片块，因此已完成任务结果中的图片只显示为一行诊断；图片本身重要时，请同步调用工具，或使用不带 Tasks 的服务器。
- **不支持旧版核心 Tasks**——要求使用任务的 2025-11-25 工具在调用时被拒绝。现代 Tasks 在挂载 `ctx.jobs` 时提升为进程内后台任务（`orsus-jobs-local`），使用 `tasks/get`、`tasks/update` 与 `tasks/cancel`；由于 `orsus-jobs-local` 仅在内存中维护运行中任务，活跃的 MCP 任务在卸载时会取消，且不会在进程重启或重连后恢复。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放设计问题与尚未决定的探索方向。它明确不具权威性——已交付行为、限制与既定理由以上文、包代码与所链接的 Agent Note 为准。

- 公开名称算法是由测试固定的 v1 约定；发布后更改会破坏会话历史与权限规则。
- 由 Orsus 显式拥有的连接与发现超时是开放的探索方向；SDK 的 60 秒默认值约束着启动请求。
- Streamable HTTP 的重连归属仍未决定：按请求重试是 SDK 行为，supervisor 也可以拥有 HTTP 世代。
- MCP 提示词模板需要独立的用户选择和模板调用机制。
- 固定的 MCP SDK 仍在演化；上游破坏性变更需要更新桥接。

</details>
