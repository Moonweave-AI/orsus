# Agent Note: Agent 执行环境

Status: proposed

[English](2026-12-03-agent-environments.md) | 中文

## 问题

每个常驻 Agent、工作 Session 和子 Agent 都在 Host 自己的文件系统和进程世界里运行工具。各 Agent 共用同一套文件、每个 Session 一个浏览器、每个部署一个计算机操作目标，以及所有者的凭据。常驻 Agent 浏览不可信页面时，所处的世界同时保存着所有者的代码检出和密钥。Agent 无法拥有一台属于自己的持久机器，无法在不改动所有者机器的前提下安装工具，也无法在互不看到对方文件、进程、Cookie 和屏幕的情况下并行工作。

SSH 系列已经通过 `ssh-helper-runtime` 在另一个世界中执行文件系统、进程、终端、沙箱和 PTC 请求，但只支持 SSH，且每个部署只能配置一台主机。

## 提议

新增 `ctx.environments`：任何 Agent 都可以绑定的、具名、持久、隔离的执行世界。环境通过 remote-helper 协议提供现有的 `ctx.fs`、`ctx.subprocess`、`ctx.sandbox`、`ctx.terminals`、LSP 和 PTC 能力接缝，因此 Agent 从 Host 移到容器时，工具名称和参数结构都不变。常驻 Agent、工作 Session、子 Agent 和队友使用同一个接缝，差别只在配置。

### 服务

- `dsh-experimental-environment` 拥有 Service Definition：品牌化的 `EnvironmentId`，`environment` 存储域中带比较并交换修订号的记录，所有者类型（`resident`、`session`、`project`、`human`），引用计数的租约，空闲挂起、销毁、快照和恢复。`resolve(request): EnvironmentSpec` 是显式的默认值解析步骤。
- 租约返回一个 remote-helper 连接以及模型可见的环境事实。第一个租约启动或恢复环境，最后一个租约释放后开始空闲计时。
- 经过校验的配置设定 Host 级上限 `maxRunningEnvironments` 和 `maxTotalMemoryMiB`。会超出上限的租约进入队列等待（心跳轮次让位于工作轮次），等待预算耗尽时以 `ENVIRONMENT_CAPACITY` 失败。
- 该包同时包含代表当前 Host 世界的 `host` Provider，以及 `environment` 工具族（`status`、`snapshot`、`restore`、`request_change`、`forward_port`）。

### Remote-helper 传输

- `dsh-remote-helper`（非实验包）把 helper 协议、流安全、制品校验和租约过期从 `dsh-ssh` 中提取出来，并定义 `HelperTransport`，有三种实现：`ssh`、`exec-stdio`（管理 RPC 走 `docker exec -i` 或 `container exec -i`，数据流走绑定挂载的 Unix 套接字目录）和 `vsock`。
- `fs-ssh`、`subprocess-ssh`、`sandbox-ssh` 改名为 `fs-remote-helper`、`subprocess-remote-helper`、`sandbox-remote-helper`，行为不变。改名附带升级指南，并在同一变更中更新所有使用方。
- helper 以固定路径内置于每个镜像，连接在就绪前校验其摘要。环境内部的 helper 沙箱使用 Linux 本地后端，因此沙箱模式依然生效，容器是外层隔离。

### Provider 与选择

| Provider | 宿主 | 隔离方式 |
|---|---|---|
| `environment-docker` | 任何 Docker Engine API 套接字：Docker Engine、无 root 的 Podman、OrbStack、Colima、Podman machine、Docker Desktop | 容器，可选 gVisor 或 Kata |
| `environment-apple-container` | Apple 芯片上的 macOS 26 及以后 | 每个容器一台虚拟机 |
| `host` | 任意 | 同世界沙箱 |
| `environment-ssh` | 可达的 POSIX 主机，包括 GPU 服务器 | 取决于主机 |
| `environment-remote-sandbox` | 托管 microVM API | microVM（仅在有用户需要时提供） |

部署按偏好顺序列出隔离 Provider，第一个运行时能响应探测的胜出：先 `apple-container`，再 `docker`。常驻 Agent 使用这一顺序；所有者交互的工作 Session 默认使用 `host`。列出的隔离 Provider 都无响应时，`resolve()` 以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败，绝不回退到 Host。

### 绑定

- 常驻 Agent 的 charter 新增 `environment` 段：`{ mode: 'own' | 'project' | 'host' | 'ephemeral', request }`。扩大它（host 模式、更多出站网络、GPU、Host 挂载）属于 charter 变更，需要人工审批。
- 常驻 Agent 的 preset 新增一行 `environment-binding`。创建 Agent 时，它租用环境，并把 remote-helper Provider 挂载到该 Agent 的 isolate realm。工作 Session 使用同一行，`mode: 'host'`，并提供 `/environment` 命令。子 Agent 继承父级绑定；队友和试用期候选使用临时环境。
- 包声明的 MCP stdio 服务器在所绑定的环境内启动。
- Session 事件 `environment/bound`、`environment/changed` 和 `environment/takeover` 记录模型看到的每个环境事实，使模型可见的输入都有日志。

### 镜像

- `cantilune/env-core` 包含 helper、shell 工具、git、ripgrep、Node 22、带 CPython 3.12 的 `uv` 以及 `pixi`。`cantilune/env-gui` 增加 Chromium、虚拟显示、VNC、字体、LibreOffice、Pandoc 和图表工具。`cantilune/env-gpu` 增加 CUDA 层。
- 显示、VNC 和 Chromium 在第一次浏览器、计算机操作、`render(html)` 或 `look` 调用时启动，并在各自空闲期后停止。
- 大型语言栈来自共享 `/cache` 卷上的 `pixi` 或 `uv` 锁文件，而不是构建进镜像。镜像按摘要固定；未固定的标签在加载时失败。

### 网络与凭据

- 凭据从不进入环境。Host 上的凭据网关以 `http://gateway.cantilune.internal/<service>/…` 或挂载的 Unix 套接字提供，它通过 TLS 转发请求，并加上来自 `ctx.credentials` 的凭据。SDK base URL、MCP HTTP 传输和 `git` 凭据助手都指向它。
- 其余流量经过 SNI/DNS 正向代理离开，该代理在不解密 TLS 的情况下执行域名策略。直接出站被阻断。
- 默认策略允许包仓库、学术与搜索 API、GitHub 和 Hugging Face 读取，以及一般的 GET 和 HEAD 阅读；向未知域名写入、webhook 和带凭据的写入需要审批。看过不可信内容的轮次使用严格白名单。
- 无法修改 base URL 又需要凭据的客户端，以 MCP 服务器形式在 Host 侧运行。

### 浏览器、桌面与接管

- `browser-use-env` 在环境内运行 Chromium，每个 Agent 一个持久配置文件；现有的 Playwright、Chrome DevTools 和 Stagehand Provider 通过 CDP 连接。配置文件从不保存支付方式。
- `computer-use-env` 驱动环境的显示，并复用 `cua` 对象 API。
- 人可以在右侧栏工作台的一个标签页中观看环境，并接管其浏览器或桌面。登录和结账在那里完成；Agent 从不输入所有者的密码。下一轮会看到一条记录在日志中的变更摘要。

## 考虑过的替代方案

**在 SSH 系列之外新建一套容器运行时抽象。** 被否决：SSH helper 已经实现了环境需要的每个接缝，并支持取消和如实报告未确认的结果。第二套实现会重复这些行为及其测试。

**按 Agent 类型使用不同运行时（常驻 Agent 在容器中，Session 在 Host 上使用不同工具）。** 按统一运行时规则被否决：环境选择只改变 Provider 行，从不改变工具参数结构。

**使用拦截 TLS 的代理，为任意请求加上凭据。** 被否决：它需要在每个环境里安装私有根证书，会破坏固定证书的客户端，还会在所有 Agent 流量的路径上放置一个解密点。

**没有容器运行时时回退到 Host。** 被否决：静默回退会去掉绑定承诺的隔离。配置错误要明确报错。

**把每个领域的工具栈都构建进一个大镜像。** 被否决：几十 GB 的镜像让冷启动变慢、更新代价变高；共享缓存上的锁文件能以更小的镜像提供同样的工具。

## 验收标准

- `host`、`docker` 和 `apple-container` 绑定下的工具目录完全相同，每种都有 e2e 运行。
- 四个常驻 Agent 同时各自运行 bash、终端、浏览器和虚拟桌面，彼此读不到对方的文件、进程、Cookie 或屏幕。
- 密钥在环境内永远不可读；访问被拒域名的 HTTPS 请求在不拦截 TLS 的情况下被拒绝；获批的放宽在下一个请求生效。
- 四个 `env-gui` 和六个 `env-core` 环境在配置的内存上限内运行。
- 人接管常驻 Agent 的浏览器、登录、交还控制，下一轮能看到记录在日志中的摘要。
- remote-helper 改名后，SSH e2e 和快照 Session 不变。

## 风险

- 所有者的 Mac 目前没有容器运行时；S1 验收需要先安装 Apple `container`。其他用户可能没有受支持的运行时，只能使用 `host`、SSH 或托管沙箱。
- 容器配置错误可能暴露 Host。缓解措施：无 root 容器、不使用特权模式、不挂载主目录、凭据只在网关、对抗测试。
- SSH Provider 包改名对引用这些包名的配置是外部可感知的变更。
- 在 Agent 自己的环境里浏览仍会让 Agent 暴露于提示注入；污点标签和敏感操作审批仍是最后一道防线。
