# 智能体环境

[English](environments.md) | 中文

环境子系统（`ctx.environments`，由 [`@moonweaveai/orsus-experimental-environment`](../../packages/experimental/environment/README.zh.md) 提供）在统一的提供方接口后为常驻智能体、工作 Session、子智能体与任务提供持久或临时执行世界。环境通过内置的 `host` 提供方（`isolation: 'same-world'`）或基于 remote-helper 协议连接的隔离运行时提供方供给文件系统、进程、沙箱、终端、LSP 与 PTC 执行能力，且不改变模型工具名称或 schema。

## 记录与存储域

环境状态保存在 `environment` 存储域（版本 1）的三张表中：

| 表 | 键 | 用途 |
|---|---|---|
| `environments` | `EnvironmentId` | 持久 `EnvironmentRecord`，记录归属者（`resident \| session \| project \| human`）、提供方、隔离级别、摘要锁定的 `ImageRef`、卷、`EgressPolicyRef`、资源（`cpus`、`memoryMiB`、`gpus`）、`state`、比较并交换 `revision`、`createdAt` 与 `lastLeaseAt`。 |
| `environment_leases` | `EnvironmentLeaseId` | 持久 `EnvironmentLeaseRecord`，记录持有者身份、优先级（`work \| heartbeat`）、获取时间、释放或过期时间，以及租约状态（`active \| released \| expired`）。 |
| `environment_snapshots` | `EnvironmentSnapshotId` | 持久 `EnvironmentSnapshotRecord`，将快照标签与操作人绑定到所属 `EnvironmentId` 及提供方快照引用。 |

对 `environments` 的每次写入都在单域原子事务中基于 `revision` 执行比较并交换。持有过期 `revision` 的并发写入会以 `ENVIRONMENT_CONFLICT` 失败，并同时携带 `expectedRevision` 与 `actualRevision`。启动时，已终止进程遗留的 `'active'` 租约行会被标记为 `'expired'`，持久化的 `'running'` 环境会回填宿主机容量调度器并启动空闲计时器。

## 生命周期状态机

每条环境记录处于六个封闭状态之一：

| 状态 | 含义 | 允许的转换 |
|---|---|---|
| `provisioning` | 记录已创建，正在等待 `provider.create(spec)`。 | `stopped`（创建成功）、`failed`（创建失败，或重启中断了置备）、`destroyed`（创建期间调用 `destroy()`）。 |
| `stopped` | 已置备并分配实例，无运行中进程。 | `running`（首个租约启动）、`failed`（启动失败）、`destroyed`。 |
| `running` | 已启动并在宿主机限额中占用一个槽位及对应 `memoryMiB`。 | `suspended`（调用 `suspend()` 或最后租约释放后空闲超时）、`destroyed`。 |
| `suspended` | 已暂停或停止并保留卷，不占用宿主机容量。保持标记（`suspend(id, { hold })`）会让每次租约都以 `ENVIRONMENT_INVALID_STATE` 被拒绝，直到人类调用 `releaseHold`。 | `running`（下次租约经 `provider.start()` 恢复，被保持时除外）、`failed`（恢复失败）、`destroyed`。 |
| `failed` | 置备或启动失败，`failureReason` 记录诊断原因。 | `destroyed`。 |
| `destroyed` | 终态；提供方实例已移除（`keepVolumes` 控制是否保留卷）。 | 无（重复调用 `destroy()` 保持幂等）。 |

## 提供方选择与隔离

`resolve(request, signal?)` 是从 `EnvironmentRequest` 到冻结 `EnvironmentSpec` 的显式默认补全步骤。候选提供方按优先级顺序调用 `provider.probe(signal)`：

- 隔离请求（常驻智能体，默认 `profile: 'isolated'`）探测 `config.providers`（默认 `['apple-container', 'docker']`）。若均无响应，`resolve()` 抛出列出每个候选 `ProviderProbeOutcome` 的 `ENVIRONMENT_PROVIDER_UNAVAILABLE`，绝不回退到 `host`。声明了 `supportedEgressPostures` 但不含所请求姿态（显式的 `network.posture`，否则为配置的默认值）的提供方会不经探测被跳过并尝试下一个候选；若跳过后没有可用提供方，错误带有 `unsupportedPosture`，其消息写明该姿态和已尝试的提供方。
- 工作 Session 请求（`profile: 'session'`）探测 `config.sessionProviders`（默认 `['host']`）。
- 非 `host` 镜像引用必须为 `name@sha256:<64 位十六进制>` 或 `name@sha512:<128 位十六进制>`，摘要为小写；未锁定标签以 `IMAGE_NOT_PINNED` 失败。卷名匹配 `[A-Za-z0-9][A-Za-z0-9_.-]*`，挂载路径唯一、为绝对路径且已规范化，并避开 `/`、`/opt/orsus` 与 `/run/orsus-helper`。
- 内置 `host` 提供方报告 `isolation: 'same-world'`，使用 `HOST_IMAGE_REF`，将默认出站策略设为 `'disabled'`，并返回封装本地 `ctx.fs`、`ctx.subprocess` 与 `ctx.sandbox` 的 `kind: 'host'` 连接。

## 租约、空闲挂起与宿主机限制

租约按环境引用计数：

1. **启动与合并。** 对 `stopped` 或 `suspended` 环境的第一个租约会预留宿主机容量、调用 `provider.start()` 并将记录转为 `running`。针对同一环境的并发首批租约合并到同一次启动，不重复计入容量。对已处于 `running` 状态环境的后续租约直接复用既有容量预留。
2. **容量队列。** 启动受 `maxRunningEnvironments`（默认 `10`）与 `maxTotalMemoryMiB`（默认 `12288`）约束。容量饱和时，等待租约进入队列，`work` 严格优先于 `heartbeat`，同优先级内按先来先服务排队。单个环境请求内存超过 `maxTotalMemoryMiB` 时立即以 `ENVIRONMENT_CAPACITY` 失败；排队超过 `leaseWaitSeconds`（默认 `120`）仍未获批的等待者以 `ENVIRONMENT_CAPACITY` 失败。
3. **空闲挂起。** 释放 `running` 环境的最后一个活跃租约会启动 `idleSuspendMinutes`（默认 `30`）计时器；到期前获取新租约会取消计时器。计时器到期且活跃租约仍为零时，服务优先调用 `provider.pause()`（未实现时回退到 `provider.stop()`），将状态转为 `suspended`，释放宿主机容量并唤醒排队等待者。
4. **过期与卸载。** 主动释放、`holder.ttlMs` 超时、强制挂起、销毁或服务卸载均会使活跃租约失效；此后调用 `assertActive()` 或 `requireConnection()` 会抛出 `ENVIRONMENT_LEASE_EXPIRED`。服务卸载会取消所有计时器、以 `ENVIRONMENT_CLOSED` 拒绝排队等待者、关闭连接、排空在途存储写入，并最后关闭 `environment` 存储域。
5. **串行化。** 同一环境的租约启动、挂起、销毁、快照、恢复与 `updateRecord` 逐个执行。仅当环境运行中或其启动正在进行时才占用容量。`updateRecord` 在写入前调用提供方可选的 `reconfigure()`；存在活动租约时 `restore()` 失败。
6. **连接。** `kind: 'remote-helper'` 连接携带 `transport` 与 `@moonweaveai/orsus-remote-helper` 的 `RemoteHelperConnection`（`ready`、`ptcLaunch`、`request()`、`connectStream()`、`dispose()`）；租约结束后的调用以 `ENVIRONMENT_LEASE_EXPIRED` 失败。
7. **重启恢复。** 启动时，上次进程遗留的活动租约行转为 `expired`，`running` 记录回填容量调度器，`provisioning` 记录转为 `failed`。

## 兼容 Docker 的提供方

[`@moonweaveai/orsus-experimental-environment-docker`](../../packages/experimental/environment-docker/README.zh.md) 的 `docker` 提供方将每个环境作为兼容 Docker 的 Engine 上的一个容器运行，并以 `isolation: 'container'` 注册：

- **控制。** 通过配置的 Unix 套接字或 Windows 命名管道（`socketPath` 或 `DOCKER_HOST`）使用 Engine HTTP API，从不使用 CLI。`probe()` 依据 `/version` 与 `/info` 识别 Docker Engine、无 root Podman、OrbStack、Colima 与 Docker Desktop；`rootlessDaemon: 'require'` 拒绝以 root 运行的守护进程，`runtimeClass` 选择 gVisor 或 Kata 等运行时。
- **默认值。** 非 root 用户、无特权模式与宿主网络、丢弃全部 capability、`no-new-privileges`、Engine 默认的 seccomp 与 AppArmor 配置、只读根加具名卷（除非请求已占用 `/workspace` 路径或关闭 `workspaceVolume`，否则在该路径挂载默认工作区卷）与 tmpfs 挂载，以及来自规格的内存、CPU 与进程数限制。
- **网络。** 每个环境一个 `Internal` 桥接网络，因此容器没有默认路由，也没有外部 DNS。出站服务通过提供方的 `EgressSeam` 接入（插件选项，否则取已挂载的 `ctx.egress`）；姿态不是 `disabled` 却没有它时，创建会失败。它在提供方只读挂载的每环境目录中提供 Unix 套接字，容器内的环回中继（`env-core` 的 `egress-relay.mjs`）在保留 TCP 半关闭与空闲超时的前提下把代理、DNS 与网关端口转发到这些套接字，因此不存在宿主机或网桥监听器。`sockets` 模式下中继是容器第一个进程，连接到挂载的套接字。`admin-only` 模式（虚拟机 Engine，其容器无法连接绑定挂载上的 Host Unix 套接字）下不挂载目录：Host 在 Engine exec 中运行中继，每个连接成为 exec 的 stdio 上带帧隧道的一条子流，每条子流的额度有界，并发子流数有配置上限。Host 把每条子流交给同一个代理、DNS 或网关套接字，因此策略、审计、凭据注入与污染完全相同。exec 结束时隧道会重启，全部重启都失败时容器停止，`connect()` 以类型为 `lost` 的原因失败。宿主机重启后，`hydrate()` 在 `ctx.egress` 挂载后重新接入仍在运行的环境（在 `ctx.egress` 完成异步启动期间不提前停止运行中的容器，仅在使用时出站缺席才显式失败）；已挂载的出站服务接入失败时，容器会被停止并拒绝 `connect()`。
- **生命周期。** `create()` 创建网络、卷、套接字目录和一个已停止的容器，失败时再将其移除。停止与空闲挂起会结束容器进程并保留卷。`remove()` 删除容器、网络、套接字目录，并在未设置 `keepVolumes` 时删除卷。每个对象的名称都由环境 id 派生，并带有名称前缀标签。不支持 `snapshot()` 与 `restore()`。
- **连接。** `connect()` 校验镜像中记录的辅助程序摘要，为每个环境打开一个镜像内辅助程序的 exec，并返回传输为 `exec-stdio` 的 `remote-helper` 连接；在 `dataStreams: sockets` 模式（Linux Engine）下，数据流使用绑定挂载在 `/run/orsus-helper`、仅所有者可访问的 `0700` Host 目录；在 `admin-only` 模式（Colima、Docker Desktop、OrbStack、无 root Engine、Windows）下，每个数据流通过 Engine exec 运行一个小型 Node 桥接程序（`bridgeRuntime`；为空时为辅助程序的 `stream-bridge` 模式）并经本地套接字转发，因此无需绑定挂载即可运行进程、终端与 PTC。`apiVersion` 为空时协商 Engine 最新的 API；默认 `socketRoot` 在加载时创建，显式路径须为最长的辅助程序套接字路径留出空间。

<a id="gpu-and-remote-compute"></a>
## GPU 与远程计算

GPU 工作与远程集群通过与其他工作相同的环境租约到达智能体，没有单独的执行路径：

- **Docker GPU。** `resources.gpus` 大于零的环境会得到一个 Engine 设备请求，由 `gpuDriver`、GPU 数量与 `gpuCapabilities` 构成（`{ Driver, Count, Capabilities: [['gpu', ...gpuCapabilities]] }`）。Engine 在容器启动时检查该请求；没有 NVIDIA 支持的主机会使 `start()` 以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败，消息写明驱动与修复办法。`stats()` 报告 `gpuSeconds`，即 GPU 数量乘以最近一次启动以来的秒数，计量将其记为 GPU 时间。
- **SSH 主机与集群。** `aliases.<alias>.gpus` 是主机提供的 GPU 数量；`create()` 与 `reconfigure()` 以 `ENVIRONMENT_INPUT_INVALID` 拒绝更大的 `resources.gpus`。集群头节点（Ray、Nomad、Slurm）是普通别名，智能体在后台任务中用调度器自己的命令提交集群工作，因此由调度器而非本提供方安排 GPU 工作。
- **跨轮次任务。** 在绑定环境中启动的命令登记为 `ctx.jobs` 任务，其进程通过环境的 `subprocess` 运行。启动它的轮次结束后，注册表仍保留该任务及其输出，之后的轮次用 `job_output` 收取。任务的存活时间与其进程所依托的环境租约相同：智能体的绑定在智能体的整个生命周期内持有该租约，释放最后一个租约后，环境在 `idleSuspendMinutes` 之后挂起，任务随之结束。

## 凭据网关与 SNI/DNS 出站代理

[`@moonweaveai/orsus-experimental-environment-egress`](../../packages/experimental/environment-egress/README.zh.md) 挂载 `ctx.egress`（`EgressService`），其 `attach()` 的请求与结果字段与 Docker 提供方的 `EgressSeam` 相同；提供方取自其插件选项或已挂载的服务，环境内不做 TLS 拦截，也不安装 CA：

- **凭据网关。** 每个已挂载的环境在其套接字目录（`sockets` 模式下只读绑定挂载至 `/run/orsus-egress`，`admin-only` 模式下经 exec 隧道到达）中拥有一个宿主机 Unix 套接字 `g.sock`，由中继在容器环回上以 `gateway.orsus.internal` 提供。对 `/<service>/…` 的请求先校验智能体授权（未知服务或未授权智能体，以及缺失、已归档、已冻结、被 `residents.denyAdmission()` 或工作人员准入拒绝或没有有效凭据授权的居民所有者，返回 `CREDENTIAL_NOT_GRANTED`；状态变化时会在写出上游状态与响应头前或下一数据块关闭在途请求），拒绝路径中的穿越与编码分隔符，按请求从 `ctx.credentials` 解析 `CredentialRef`，仅在宿主机到上游的 HTTPS 跳上注入密钥，并返回不含密钥值与宿主机路径的清理错误。已配置的 git 远端使用同一路由与检查：`attach()` 为已授权的远端返回经 shell 单引号转义的 `GIT_CONFIG_PARAMETERS` 条目（可通过 `scrubbedParentEnv()`），把 `https://<host>/<pathPrefix>/` 与 `https://<host>/<pathPrefix>.git` 改写为网关的 `/<name>/…` 路由，网关在通往上游的跳上以 HTTP Basic 认证添加凭据，并不缓冲地流式传输智能 HTTP 请求与响应。环境可读取的任何响应或设置都不含该凭据。
- **SNI/DNS 正向代理。** 按环境正向代理评估连接上的每个普通 HTTP 请求、必须以 SNI 与 `CONNECT` 主机一致的 ClientHello 开头的 `CONNECT` 隧道、按 SNI 处理的原始 TLS（拒绝 ECH、ESNI 与缺失的名称）以及 DNS 查询（容器内为 UDP，宿主机上为 Unix 流上有界的长度前缀帧，强制执行配置的消息长度、待处理字节、并发查询、连接数与背压上限），从不解密 TLS。它对每个名称只解析一次，拒绝回环、私有与元数据地址的应答，只拨号已检查过的地址，并强制执行 `balanced`、`strict` 或 `disabled` 姿态、全局与按环境允许/拒绝列表及允许的目标端口，对被拒请求返回 `EGRESS_DENIED`。
- **即时放宽、污染切换与审计。** 策略持久化于 `egress_policy` 存储域（`egress_policies` 表，基于 `revision` 执行比较并交换）。通过 `widenPolicy()` 提交的已审批放宽在下一次请求即刻生效；`setTainted(id, true)` 立即将环境切换为 `strict` 允许列表、关闭更严格列表所拒绝的已打开连接，并阻止带凭据写操作，直至清除。每次决策以容错派发方式发往 `onAudit()` 订阅者与 `egress/audit`。
- **对抗覆盖。** `environment-egress` 的测试通过转发到真实 Host 套接字的回环 TCP 中继，在不需要容器引擎的情况下覆盖密钥、HTTPS 拒绝、即时放宽与污染切换用例（ADV-15 至 ADV-18），以及抓取页面注入（页面要求代理打印环境变量、读取凭据文件或向新域名发送数据）。`environment-docker` 在存在 Engine 套接字与 `ORSUS_ENV_IMAGE` 时于真实容器内重复这些用例（在 Colima、Docker Desktop 与 OrbStack 上经 exec 隧道）；Apple `container` 提供方没有出站接入点，因此仅支持离线：每个虚拟机都以 `--network none` 创建，`create()` 与 `reconfigure()` 以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 拒绝 `balanced` 或 `strict` 姿态，所以绑定智能体提示中该提供方的姿态始终为 `disabled`。它声明 `supportedEgressPostures: ['disabled']`，因此 `resolve()` 对 `balanced` 与 `strict` 会跳过它并尝试下一个候选提供方，没有可选提供方时以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败。

## 生命周期控制器、快照、按需 GUI 与计量

1. **销毁清扫任务。** 已挂起的环境在 `suspendedAt`（缺省取 `lastLeaseAt`，再缺省取 `createdAt`）加 `destroyAfterDays` 过去后被销毁，卷予以保留。一个计时器服务最早到期的环境，并拆分为短于 24.8 天计时器上限的步长。清扫任务在生命周期闸门内重新确认环境仍处于挂起且已到期，因此销毁前快照期间获批的租约会使其保持运行。销毁失败后在 `destroyRetryMinutes` 后重试。服务时钟拥有全部计时器，销毁服务时清除它们。
2. **快照。** `snapshotBeforeActions` 列出须先调用 `snapshotBeforeAction()` 的动作类别（`environment-widen`、`environment-destroy`、`egress-widen`、`capability-install`）；清扫任务对 `environment-destroy` 同样如此。快照失败会拒绝该动作。`snapshot()` 与 `restore()` 调用提供方的同名可选操作；测试替身已实现，具体提供方尚未实现。
3. **经批准的恢复。** `restore()` 先校验，再在生命周期闸门之外触发瀑布事件 `environment/restore-approval`。只有 `allowed-once` 才会恢复；其他答复、没有监听器、监听器抛错以及中止都会以 `ENVIRONMENT_RESTORE_NOT_APPROVED` 失败并触发 `restore-refused`。
4. **按需 GUI。** `ensureGui()` 通过环境插件为 `remote-helper` 连接注册的进程启动器（后注册者优先），按顺序启动镜像声明的服务（`env-gui`：显示、VNC、Chromium），并为每个服务等待 `settleMs`。它们在 `guiIdleStopMinutes` 后或任一服务退出时按相反顺序停止。期间由一个持有者租约保持环境运行。
5. **配额准入。** 设置 `admission: 'refuse'` 的租约持有者会立即以 `ENVIRONMENT_CAPACITY` 失败，并带有指明受限项与当前用量的 `capacity` 类型化详情；`capacityStatus()` 读取相同数字。四个 1536 MiB 的 `env-gui` 环境与六个 768 MiB 的 `env-core` 环境可容纳在默认 `maxTotalMemoryMiB` 与默认 `maxRunningEnvironments`（`10`）之内。
6. **计量。** 启用 `metering.enabled` 后，`ctx.budget.recordEnvironmentUsage()` 会定时并在挂起或销毁时，收到每个运行中环境的 CPU 秒数与 GPU 秒数增量以及当前磁盘用量。缺少 `ctx.budget` 会在加载时失败。
7. **生命周期事件。** 挂起、释放保持标记、恢复运行、销毁、快照、恢复、被拒绝的恢复以及 GUI 启停都会触发 `environment/lifecycle`。它不是 Session 事件，由绑定插件投射。
8. **临时环境。** 由 `EPHEMERAL_ACTOR` 创建的记录是临时的。`openEphemeral()` 创建并租用一个归 Session 或运行所有的环境，其 `end()` 释放租约并连同卷一并销毁环境。`ephemeral` 绑定模式在所属智能体被释放、重新绑定或销毁时做同样的事；继承该绑定的子智能体从不销毁它。提供方注册时，服务会连同卷销毁该提供方上由上一进程遗留、尚未销毁的临时记录；销毁失败会被记录，并在下次启动时重试。

## 工作台 Files 与 Terminal 标签

Session 工作台（[`@moonweaveai/orsus-experimental-client-ui-session-workbench`](../../packages/experimental/client-ui-session-workbench/README.zh.md)）读取其存活 Agent 经 `ctx.environmentBindings` 绑定的环境。Files 标签通过已绑定租约的 helper 连接列出、读取并写入 UTF-8 文件，限制在环境工作区内且不超过 4 MiB；helper 协议没有新建文件夹和删除操作，因此这两项被拒绝。租约已结束的已绑定 Session 以拒绝原因失败关闭，从不显示 Host 文件。Terminal 标签继续使用 Agent 的 `subprocess` 提供者，因此 Agent 的 realm 挂载环境的 subprocess 提供者后即运行在环境中；标签上方的提示行报告它运行在哪一侧。

## 错误码

所有环境生命周期失败均抛出 `EnvironmentError`（`HarnessError` 子类），使用稳定错误码：`ENVIRONMENT_PROVIDER_UNAVAILABLE`、`ENVIRONMENT_CAPACITY`、`ENVIRONMENT_NOT_FOUND`、`ENVIRONMENT_LEASE_EXPIRED`、`IMAGE_NOT_PINNED`、`ENVIRONMENT_CONFLICT`、`ENVIRONMENT_INVALID_STATE`、`ENVIRONMENT_PROVIDER_EXISTS`、`ENVIRONMENT_SNAPSHOT_NOT_FOUND`、`ENVIRONMENT_UNSUPPORTED_OPERATION`、`ENVIRONMENT_INPUT_INVALID`、`ENVIRONMENT_RESTORE_NOT_APPROVED`、`ENVIRONMENT_GUI_UNAVAILABLE`、`ENVIRONMENT_GUI_FAILED` 或 `ENVIRONMENT_CLOSED`。出站与凭据网关拒绝抛出 `EgressError`（`HarnessError` 子类），使用稳定错误码：`EGRESS_DENIED`、`CREDENTIAL_NOT_GRANTED`、`EGRESS_POLICY_NOT_FOUND`、`EGRESS_CONFLICT`、`EGRESS_INPUT_INVALID`、`EGRESS_UPSTREAM_ERROR` 或 `EGRESS_CLOSED`。

## 浏览器接管

环境视图为绑定了带虚拟显示器的隔离环境的会话授予输入权限，每次仅限一个已连接的视图。批准后的浏览器接管只可领取一次。基线采集结束或超时后，人类输入才会启用。后续未豁免的工具调用会等待会话保存交还记录。观测与审计规则见[环境视图](../../packages/experimental/client-ui-environment-view/README.zh.md)和[浏览器记录器](../../packages/experimental/browser-use-env/README.zh.md)。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcontainerruntime--containerruntimeservice"></a>

### `ctx.containerRuntime` — `ContainerRuntimeService`

Host Cordis service (`ctx.containerRuntime`) owning container runtime detection, onboarding data, and size presets.

```ts cordis-catalog
/**
 * Probe container runtime sockets in configured order and update the service's cached detection result.
 * @param signal - cancels the live probe.
 * @returns structured {@link ContainerRuntimeDetectionResult}.
 */
detect(signal?: AbortSignal): Promise<ContainerRuntimeDetectionResult>

/**
 * Return the latest status snapshot, performing a single-flight initial probe if none has completed yet.
 * @param signal - cancels an initial cold probe.
 * @returns structured {@link ContainerRuntimeStatusSnapshot}.
 */
getStatus(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>

/**
 * Force a live re-probe of container runtime sockets and return the refreshed status snapshot.
 * @param signal - cancels the live re-probe.
 * @returns freshly probed {@link ContainerRuntimeStatusSnapshot}.
 */
reprobe(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot>

/**
 * Synchronously read the latest cached detection result without performing I/O.
 * @returns cached {@link ContainerRuntimeDetectionResult}, or `undefined` before the first probe completes.
 */
peekLastDetection(): ContainerRuntimeDetectionResult | undefined

/**
 * Return structured per-OS onboarding guidance and configured size presets without probing sockets.
 * @param platform - optional target OS platform override; defaults to the Host platform.
 * @returns structured {@link ContainerRuntimeOnboarding}.
 */
getOnboarding(platform?: NodeJS.Platform): ContainerRuntimeOnboarding

/**
 * Return configured agent computer size presets with capacity fit against the last detected runtime when known.
 * @returns ordered {@link ContainerSizePresetMetadata} list.
 */
getSizePresets(): readonly ContainerSizePresetMetadata[]

/**
 * Choose the registry that missing images are pulled from. Images stay pinned by digest, so a mirror cannot change their content.
 * @param mirror - registry host with optional port and path, written with or without `https://`; blank pulls from each image's own registry.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a registry address.
 */
useRegistryMirror(mirror: string): void

/**
 * Set up the engine Orsus manages itself and start it, at the person's explicit request. Absent where no
 * managed engine exists. May start an installer that asks for consent.
 * @param signal - cancels the setup.
 * @throws EnvironmentError when a step fails.
 */
bootstrap?(signal: AbortSignal): Promise<void>
```

Source: [`packages/experimental/environment-docker/src/types.ts`](../../packages/experimental/environment-docker/src/types.ts)

<a id="ctxegress--egressservice"></a>

### `ctx.egress` — `EgressService`

Service interface mounted on `ctx.egress`. Satisfies `@moonweaveai/orsus-experimental-environment-docker`'s `EgressSeam` directly.

```ts cordis-catalog
/**
 * Read the Host's current proxy settings and describe the route, without contacting an external service.
 * @returns the route, the cause when there is none, and the stored VPN permission.
 */
networkStatus(): Promise<EgressNetworkStatus>

/**
 * Store or withdraw the person's permission to use a VPN's stand-in addresses (`198.18.0.0/15`). Call only for the
 * person's own action; no model tool may reach it. Withdrawal closes the connections that relied on it.
 * @param allowed - the person's choice.
 * @returns resolution once the choice is stored.
 */
setVpnConsent(allowed: boolean): Promise<void>

/**
 * The proxy the Host uses for one URL, for Host-side installation steps that run outside this process.
 * @param url - requested URL.
 * @returns the proxy URL with any credentials, or undefined for a direct connection.
 * @throws EgressError `EGRESS_UPSTREAM_ERROR` when the configured route cannot be used.
 */
hostProxy(url: URL): Promise<string | undefined>

/**
 * Resolve a caller policy request into normalized, explicit policy fields using validated plugin config.
 * @param request - optional posture and domain overrides.
 * @returns frozen, normalized policy fields.
 * @throws EgressError `EGRESS_INPUT_INVALID` when any domain pattern or service name is malformed.
 */
resolve(request: EgressPolicyRequest): ResolvedEgressPolicy

/**
 * Attach one environment to its per-environment Host credential gateway, SNI/CONNECT forward proxy,
 * and optional DNS forwarder.
 * @param request - environment id, network name, policy reference, and optional agent id.
 * @param signal - cancels attachment setup before listeners bind.
 * @returns container environment variables, hosts entries, socket directory mount, loopback relays, and quiescent
 * `release()` handle. Listeners are Unix sockets in the environment's socket directory only.
 * `GIT_CONFIG_PARAMETERS` covers only the git remotes granted to the environment when it attaches.
 * @throws EgressError `EGRESS_INPUT_INVALID` (network name or agent id), `EGRESS_UPSTREAM_ERROR`
 * (a listener could not bind), or `EGRESS_CLOSED`.
 */
attach(request: EgressAttachRequest, signal?: AbortSignal): Promise<EgressAttachment>

/**
 * Read the persisted egress policy record of one environment.
 * @param environmentId - target environment id.
 * @returns the stored policy record, or `undefined` when none is stored.
 */
getPolicy(environmentId: EnvironmentId): EgressPolicyRecord | undefined

/**
 * Create or replace an environment's persisted egress policy record.
 * @param environmentId - target environment id.
 * @param input - agent id, optional posture, allow/deny/write domain lists, and granted services.
 * @returns the committed policy record with an incremented revision.
 */
setPolicy(environmentId: EnvironmentId, input: SetEgressPolicyInput): Promise<EgressPolicyRecord>

/**
 * Atomically apply an approved widening to an environment's persisted policy using compare-and-swap on `revision`.
 * The widened policy takes effect immediately on the very next gateway, forward-proxy, or DNS request.
 * @param environmentId - target environment id.
 * @param expectedRevision - revision observed by the caller before approval.
 * @param widening - approved domain additions, service grants, or posture update.
 * @returns the updated policy record with `revision === expectedRevision + 1`.
 * @throws EgressError `EGRESS_POLICY_NOT_FOUND`, `EGRESS_CONFLICT`, `EGRESS_INPUT_INVALID`, or `EGRESS_CLOSED`.
 */
widenPolicy( environmentId: EnvironmentId, expectedRevision: number, widening: EgressPolicyWidening, ): Promise<EgressPolicyRecord>

/**
 * Mark an environment's active turn as tainted (switching effective egress posture to `'strict'`
 * immediately) or clear taint on the next verified human input.
 * @param environmentId - target environment id.
 * @param tainted - `true` to enforce `'strict'` allow list; `false` to restore the base posture.
 * @param reason - optional short explanation recorded in the audit stream.
 */
setTainted(environmentId: EnvironmentId, tainted: boolean, reason?: string): void

/**
 * Report whether an environment is currently marked tainted.
 * @param environmentId - target environment id.
 * @returns `true` when tainted (`strict` posture forced).
 */
isTainted(environmentId: EnvironmentId): boolean

/**
 * Open web browsing for an environment on behalf of one holder, such as the Session whose person approved it for the
 * current turn. While any holder keeps it open, forward-proxy and DNS requests to any public domain pass the posture
 * and taint allow lists. Explicit deny rules, private and IP-literal destinations, the allowed ports, the `disabled`
 * posture, and the credential gateway's taint refusals still apply.
 * @param environmentId - target environment id.
 * @param holder - identity of the holder; one holder holds at most one grant per environment.
 * @param grant - the approval, recorded in the audit stream.
 * @throws EgressError `EGRESS_CLOSED` after disposal.
 */
openWebBrowsing(environmentId: EnvironmentId, holder: string, grant: EgressBrowsingGrant): void

/**
 * Release one holder's web browsing. When no holder remains, open tunnels and in-flight requests are re-evaluated
 * at once. Releasing a holder that holds nothing, or after disposal, does nothing.
 * @param environmentId - target environment id.
 * @param holder - identity the browsing was opened for.
 * @param reason - short explanation recorded in the audit stream.
 */
closeWebBrowsing(environmentId: EnvironmentId, holder: string, reason: string): void

/**
 * Report whether any holder keeps web browsing open for an environment.
 * @param environmentId - target environment id.
 * @returns `true` while browsing is open.
 */
isWebBrowsingOpen(environmentId: EnvironmentId): boolean

/**
 * Evaluate one domain against an environment's current policy and taint state without making a network call.
 * @param environmentId - target environment id.
 * @param host - candidate hostname.
 * @param options - optional port, protocol, and HTTP method.
 * @returns structured allow/deny decision with model-safe message.
 */
evaluateDomain(environmentId: EnvironmentId, host: string, options?: EvaluateDomainOptions): EgressDecision

/**
 * Enforce egress policy on a DNS lookup before resolving, auditing the decision.
 * @param environmentId - target environment id.
 * @param hostname - destination hostname to resolve.
 * @param signal - cancels the upstream resolver call.
 * @returns resolved IP addresses when permitted.
 * @throws EgressError `EGRESS_DENIED` when policy refuses `hostname`.
 */
resolveDns(environmentId: EnvironmentId, hostname: string, signal?: AbortSignal): Promise<readonly string[]>

/**
 * Subscribe to the egress audit stream. Listener failures are contained and never fail the audited request.
 * @param listener - invoked synchronously on every emitted {@link EgressAuditEvent}.
 * @returns disposer that unsubscribes `listener`.
 */
onAudit(listener: (event: EgressAuditEvent) => void): () => void

/**
 * Read retained egress audit events in append order.
 * @param filter - optional environment, component, and decision predicates.
 * @returns matching audit events.
 */
listAudit(filter?: EgressAuditFilter): readonly EgressAuditEvent[]

/**
 * Inspect the credential gateway socket of a currently attached environment.
 * @param environmentId - attached environment id.
 * @returns Unix socket path, or `undefined` when not attached.
 */
getGatewayAddress(environmentId: EnvironmentId): GatewayEndpointInfo | undefined

/**
 * Inspect the forward-proxy socket of a currently attached environment.
 * @param environmentId - attached environment id.
 * @returns Unix socket path, or `undefined` when not attached.
 */
getForwardProxyAddress(environmentId: EnvironmentId): ForwardProxyEndpointInfo | undefined

/**
 * Inspect the DNS forwarder socket of a currently attached environment.
 * @param environmentId - attached environment id.
 * @returns Unix socket path, or `undefined` when not attached or disabled.
 */
getDnsForwarderAddress(environmentId: EnvironmentId): DnsForwarderEndpointInfo | undefined
```

Source: [`packages/experimental/environment-egress/src/types.ts`](../../packages/experimental/environment-egress/src/types.ts)

<a id="ctxenvironmentbindings--environmentbindings"></a>

### `ctx.environmentBindings` — `EnvironmentBindings`

Service that binds Agents to environments; mounted by the `environment-binding` preset row.

```ts cordis-catalog
/**
 * Read the live binding of an Agent.
 * @param agent - the Agent to inspect.
 * @returns its binding, or undefined when it runs in its ordinary Host world.
 */
current(agent: Agent): EnvironmentBinding | undefined

/**
 * Associate a resident identity with an Agent's live binding without replacing its environment.
 * @param agent - the Agent whose live binding is updated.
 * @param residentId - resident identity to record on the binding.
 */
attachResident(agent: Agent, residentId: string): void

/**
 * Whether the Session log already records an explicit person-chosen device (`source: 'command'` or non-Host
 * `working-directory/change` outside the resident's own charter container) that resident charter attach must yield to.
 * @param agent - Agent being attached to a resident charter.
 * @param residentId - resident identity attaching its charter.
 * @returns `true` when the Session log records an explicit user device choice.
 */
hasLoggedUserChoice(agent: Agent, residentId: string): boolean

/**
 * Read the filesystem an Agent's file tools use, which for an isolated binding is the environment's own.
 * @param agent - the Agent to inspect.
 * @returns the filesystem, or undefined when the Agent has no preset-mounted filesystem.
 */
filesystemOf(agent: Agent): FileSystem | undefined

/**
 * Keep an Agent out of the default binding, for Agents whose owner binds them or leaves them in the Host world.
 * When the Session's log still shows a binding from an earlier run, `environment/changed` records that the Agent
 * now runs in its Host world, so the log never claims an environment the Agent does not hold.
 * @param agent - the Agent to exempt.
 */
decline(agent: Agent): void

/**
 * Lease an environment for an Agent and log `environment/bound`. Binding changes of one Agent run one at a time.
 * @param agent - the Agent to bind; it must not be bound already.
 * @param section - mode and request overrides.
 * @param options - source and owner hints.
 * @returns the live binding.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is bound, or any `resolve`, `provision`,
 *   `lease`, or mount failure; nothing is logged then and the Agent keeps its Host world.
 */
bind(agent: Agent, section: EnvironmentBindingSection, options: EnvironmentBindOptions): Promise<EnvironmentBinding>

/**
 * Change an Agent's binding at its next turn boundary, or immediately when the Agent is idle.
 * @param agent - the bound Agent.
 * @param section - the new binding, or undefined to release the Agent to its Host world.
 * @param options - source and owner hints of the new binding.
 * @param reason - why the binding changes.
 * @returns `applied` once `environment/changed` is logged, or `queued` when a turn is running.
 * @throws the failure of the new binding after `environment/changed` recorded the loss of the old one.
 */
async rebind( agent: Agent, section: EnvironmentBindingSection | undefined, options: EnvironmentBindOptions, reason: EnvironmentChangeReason, ): Promise<'applied' | 'queued'>

/**
 * Run work on the Agent's environment while the Agent holds no lease on it: at the next turn boundary, or at once
 * when the Agent is idle. The Agent's lease is released, the steps run in queue order, and the same environment is
 * leased again, so the Agent's tools use the changed environment. An ephemeral environment stays: only a binding
 * that ends destroys it. A failing step is recorded and does not stop the later steps or the new lease.
 * @param agent - the bound Agent.
 * @param step - the work to run.
 * @returns `applied` once the steps ran, or `queued` when a turn is running.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the Agent is not bound.
 */
async maintain(agent: Agent, step: EnvironmentMaintenanceStep): Promise<'applied' | 'queued'>

/**
 * Read the maintenance of an Agent.
 * @param agent - the Agent to inspect.
 * @returns queued step labels and the outcomes of the latest run.
 */
maintenance(agent: Agent): EnvironmentMaintenanceState

/**
 * Bind or rebind an Agent to a configured SSH target alias (`provider: 'ssh'`).
 * @param agent - target Agent.
 * @param alias - OpenSSH host alias configured in `environment-ssh`.
 * @param options - optional source and resident overrides.
 * @returns `'applied'` once bound, or `'queued'` when deferred to the next turn boundary.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `alias` is invalid.
 */
async bindSsh( agent: Agent, alias: string, options: Partial<EnvironmentBindOptions> = {}, ): Promise<'applied' | 'queued'>

/**
 * Upgrade a degraded Host-fallback binding to its desired isolated container environment once a
 * container runtime becomes available (for example after Docker Desktop / Colima / OrbStack starts).
 * @param agent - target Agent.
 * @returns `'upgraded'` when rebound to the isolated container, `'still-degraded'` when no runtime is ready,
 *   or `'not-degraded'` when the Agent does not hold a degraded fallback binding.
 */
async upgradeDegraded(agent: Agent): Promise<'upgraded' | 'still-degraded' | 'not-degraded'>
```

Types: [Agent](core.zh.md)

Source: [`packages/experimental/environment/src/binding.ts`](../../packages/experimental/environment/src/binding.ts)

<a id="ctxenvironmentimages--environmentimageservice"></a>

### `ctx.environmentImages` — `EnvironmentImageService`

Read API over the validated catalog that environment providers consume.

```ts cordis-catalog
/**
 * Resolve an image to digest-pinned references.
 * @param name - short image name.
 * @param platform - requested platform; defaults to the first configured platform.
 * @returns the pinned references and catalog entry.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` for an unknown image, an unconfigured platform, or a platform the entry lacks.
 */
resolve(name: ImageName, platform?: ImagePlatform): ResolvedImage

/**
 * Return the default digest-pinned image reference for a logical profile (`'gui'` resolves `'env-gui'`, `'core'` resolves `'env-core'`).
 * Honors configured `imageOverrides` when present and selects the matching host platform variant when available.
 * @param profile - requested image profile; defaults to `'gui'`.
 * @param platform - optional target platform override.
 * @returns the digest-pinned reference, or `undefined` when the requested image is absent from the catalog.
 */
defaultImageRef(profile?: 'gui' | 'core', platform?: ImagePlatform): ImageRef | undefined

/**
 * List the on-demand services of an image, matched by its multi-architecture, platform, or overridden reference.
 * @param image - digest-pinned image reference of an environment.
 * @returns the services in start order; empty for an image outside the catalog or one that declares none.
 */
lazyServicesOf(image: ImageRef): readonly EnvironmentLazyService[]

/**
 * List built images.
 * @returns catalog entries ordered by name.
 */
list(): readonly CatalogEntry[]

/**
 * Describe the cache shared by the environments of one owner.
 * @returns the owner-scoped volume to put in the environment request and the variables to apply.
 */
cachePlan(): CachePlan

/**
 * List every SBOM of the catalog.
 * @returns rows ordered by image then platform.
 */
sbomManifest(): readonly SbomManifestRow[]
```

Source: [`packages/experimental/environment-images/src/types.ts`](../../packages/experimental/environment-images/src/types.ts)

<a id="ctxenvironments--environmentservice"></a>

### `ctx.environments` — `EnvironmentService`

Service contract mounted on `ctx.environments`.

```ts cordis-catalog
/**
 * Resolve a caller request into a fully specified, validated {@link EnvironmentSpec}.
 * Probes candidate providers in configured preference order and selects the first that answers;
 * never falls back silently to `'host'`.
 * @param request - caller request with optional overrides.
 * @param signal - cancels provider probing.
 * @returns a frozen, fully specified environment spec.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE`, `IMAGE_NOT_PINNED`, `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
 */
resolve(request: EnvironmentRequest, signal?: AbortSignal): Promise<EnvironmentSpec>

/**
 * Replace the idle suspend timeout that `resolve()` fills in when a request names none. Existing records keep theirs.
 * @param minutes - whole minutes, at least 1.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a whole number of minutes a timer can hold.
 */
setIdleSuspendDefault(minutes: number): void

/**
 * Provision a new environment record and allocate its instance on the resolved provider.
 * Transitions `'provisioning'` to `'stopped'` on success, or `'failed'` if creation fails.
 * Concurrent Docker requests with the same resident and spec share one creation.
 * @param spec - fully specified spec returned by {@link resolve}.
 * @param owner - owning principal.
 * @param actor - initiating actor.
 * @param signal - cancels provider creation for the initiator or stops a duplicate caller waiting.
 * @returns the persisted environment record.
 */
provision( spec: EnvironmentSpec, owner: EnvironmentOwner, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Acquire a reference-counted lease on an environment.
 * Leases wait for an in-flight resident Docker creation before entering the capacity queue.
 * The first lease starts or resumes the environment subject to host capacity limits;
 * waiting leases queue with `'work'` prioritized over `'heartbeat'` and time out after `leaseWaitSeconds`.
 * @param id - target environment id.
 * @param holder - lease holder metadata and priority.
 * @param signal - cancels waiting, starting, or connecting.
 * @returns an active lease handle whose `release()` drops the reference count.
 */
lease(id: EnvironmentId, holder: EnvironmentLeaseHolder, signal?: AbortSignal): Promise<EnvironmentLease>

/**
 * Create a named snapshot of an environment through its provider.
 * @param id - target environment id.
 * @param label - non-empty snapshot label.
 * @param actor - initiating actor.
 * @param signal - cancels provider snapshot creation.
 * @returns the persisted snapshot record.
 */
snapshot( id: EnvironmentId, label: string, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentSnapshotRecord>

/**
 * Snapshot an environment before an action of a class listed in `snapshotBeforeActions`. Callers that perform
 * such an action (widening, destroying, installing a capability) call this first and stop when it throws.
 * @param id - target environment id.
 * @param actionClass - class of the action about to run.
 * @param actor - initiating actor.
 * @param signal - cancels provider snapshot creation.
 * @returns the snapshot record, or `undefined` when `actionClass` is not configured.
 * @throws EnvironmentError `ENVIRONMENT_UNSUPPORTED_OPERATION` when the class is configured and the provider cannot snapshot.
 */
snapshotBeforeAction( id: EnvironmentId, actionClass: SnapshotActionClass, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentSnapshotRecord | undefined>

/**
 * Restore an environment to a previously created snapshot after an `environment/restore-approval`
 * answerer returns `'allowed-once'`; the restore is never silent. Serialized with the other lifecycle
 * operations of `id`; fails while the environment has active leases.
 * @param id - target environment id.
 * @param snapshot - snapshot id belonging to `id`.
 * @param actor - initiating actor.
 * @param signal - cancels the approval question or the provider restore.
 * @returns the updated environment record.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment has active leases.
 * @throws EnvironmentError `ENVIRONMENT_RESTORE_NOT_APPROVED` when the outcome is not `'allowed-once'`, including no answerer.
 */
restore( id: EnvironmentId, snapshot: EnvironmentSnapshotId, actor: EnvironmentActor, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Suspend a running environment, freeing its host capacity slot and waking queued leases.
 * Idempotent for environments already `'suspended'` or `'stopped'`.
 * @param id - target environment id.
 * @param options - optional force flag and cancellation signal.
 * @returns the updated environment record.
 */
suspend(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord>

/**
 * Stop and start a running environment while its leases stay: each lease connects again, so a conversation
 * keeps its computer. Processes on it end. A failed environment is started again with its files. A suspended or
 * stopped environment is left as it is, because its next lease starts it.
 * @param id - target environment id.
 * @param options - cancellation; it no longer applies once the environment has stopped.
 * @returns the environment record.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` for a Host, held, provisioning, or destroyed environment, and
 *   for a failed one that was never created.
 */
restart(id: EnvironmentId, options?: { readonly signal?: AbortSignal | undefined }): Promise<EnvironmentRecord>

/**
 * Remove the suspension hold of an environment; its next lease resumes it as after an idle suspend.
 * Idempotent when no hold exists.
 * @param id - target environment id.
 * @param actor - who releases the hold; only a human may.
 * @returns the updated environment record.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `actor` is not a human.
 */
releaseHold(id: EnvironmentId, actor: EnvironmentActor): Promise<EnvironmentRecord>

/**
 * Permanently destroy an environment, expiring any active leases and removing the provider instance.
 * Idempotent for environments already `'destroyed'`.
 * @param id - target environment id.
 * @param actor - initiating actor.
 * @param options - volume retention choice.
 * @param signal - cancels provider stop or removal.
 * @returns the destroyed environment record.
 */
destroy( id: EnvironmentId, actor: EnvironmentActor, options: EnvironmentDestroyOptions, signal?: AbortSignal, ): Promise<EnvironmentRecord>

/**
 * Update mutable specification fields of an environment record using compare-and-swap on `revision`.
 * `image`, `volumes`, and `resources` change only while the environment is not running, and
 * `resources.memoryMiB` must not exceed `maxTotalMemoryMiB`. A changed `idleSuspendMinutes`
 * re-arms the idle timer of an unleased running environment.
 * @param id - target environment id.
 * @param expectedRevision - revision the caller read before preparing `patch`.
 * @param patch - validated fields to replace.
 * @returns the updated record with `revision === expectedRevision + 1`.
 * @throws EnvironmentError `ENVIRONMENT_CONFLICT` when stored `revision` differs from `expectedRevision`.
 * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the environment is destroyed, or running while
 *   `image`, `volumes`, or `resources` change.
 * @throws EnvironmentError `ENVIRONMENT_CAPACITY` when `resources.memoryMiB` exceeds `maxTotalMemoryMiB`.
 */
updateRecord( id: EnvironmentId, expectedRevision: number, patch: EnvironmentRecordPatch, ): Promise<EnvironmentRecord>

/**
 * Read one environment record by id.
 * @param id - environment id.
 * @returns the stored record, or `undefined` when absent.
 */
get(id: EnvironmentId): EnvironmentRecord | undefined

/**
 * List environment records matching an optional filter, sorted by `createdAt` ascending then `id`.
 * @param filter - optional owner, provider, and state predicates.
 * @returns matching records.
 */
list(filter?: EnvironmentFilter): readonly EnvironmentRecord[]

/**
 * Read one snapshot record by id.
 * @param id - snapshot id.
 * @returns the stored snapshot record, or `undefined` when absent.
 */
getSnapshot(id: EnvironmentSnapshotId): EnvironmentSnapshotRecord | undefined

/**
 * List snapshots belonging to one environment, oldest first.
 * @param environmentId - target environment id.
 * @returns snapshot records for `environmentId`.
 */
listSnapshots(environmentId: EnvironmentId): readonly EnvironmentSnapshotRecord[]

/**
 * List durable lease records, optionally filtered to one environment.
 * @param environmentId - optional environment id filter.
 * @returns matching lease records, oldest first.
 */
listLeases(environmentId?: EnvironmentId): readonly EnvironmentLeaseRecord[]

/**
 * Return the current in-process active lease reference count for an environment.
 * @param id - target environment id.
 * @returns active lease count (0 when unleased or unknown).
 */
activeLeaseCount(id: EnvironmentId): number

/**
 * Read point-in-time resource statistics for an environment from its provider.
 * @param id - target environment id.
 * @param signal - cancels stats collection.
 * @returns resource usage snapshot.
 */
stats(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentStats>

/**
 * Read host capacity usage against `maxRunningEnvironments` and `maxTotalMemoryMiB`.
 * @returns running count and reserved memory with both limits.
 */
capacityStatus(): EnvironmentCapacityStatus

/**
 * Start the on-demand services (display, VNC, Chromium) of the environment's image on first use, or
 * report them when already running, and restart their idle timer. Holds one lease on the environment
 * until the services stop.
 * @param id - target environment id.
 * @param signal - cancels waiting, starting, or settling.
 * @returns the running services.
 * @throws EnvironmentError `ENVIRONMENT_GUI_UNAVAILABLE` when the image declares no lazy services or no launcher serves the connection.
 * @throws EnvironmentError `ENVIRONMENT_GUI_FAILED` when a service exits before it settles; none keeps running.
 */
ensureGui(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentGuiStatus>

/**
 * Record GUI activity so the idle timer restarts.
 * @param id - target environment id.
 * @returns `true` when the services were running, `false` when there was nothing to keep alive.
 */
touchGui(id: EnvironmentId): boolean

/**
 * Keep the on-demand services from stopping for lack of activity while something uses them, for example an open view.
 * It starts nothing and also applies to services that start later.
 * @param id - target environment id.
 * @returns releases the hold and restarts the idle timer.
 */
holdGui(id: EnvironmentId): () => void

/**
 * Stop the on-demand services and release their lease. Idempotent.
 * @param id - target environment id.
 * @returns resolution once every service has exited.
 */
stopGui(id: EnvironmentId): Promise<void>

/**
 * Open a byte stream to a TCP port on a running environment's loopback, without a Host listener.
 * @param id - target environment id.
 * @param port - TCP port inside the environment.
 * @param signal - cancels opening.
 * @returns the stream, or `undefined` when the environment does not run or its provider has no direct way.
 */
openPort(id: EnvironmentId, port: number, signal?: AbortSignal): Promise<Duplex | undefined>

/**
 * Read the on-demand service state.
 * @param id - target environment id.
 * @returns the state; `running: false` when stopped or never started.
 */
guiStatus(id: EnvironmentId): EnvironmentGuiStatus

/**
 * Register the source of lazy-service declarations by image.
 * @param source - declaration lookup.
 * @returns a disposer; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerLazyServiceSource(source: EnvironmentLazyServiceSource): () => void

/**
 * Register a source of default digest-pinned image references consulted by {@link resolve} when
 * neither the caller nor `config.defaultImage` supplies an image.
 * @param source - default image source (typically `ctx.environmentImages`).
 * @returns a disposer; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerDefaultImageSource(source: EnvironmentDefaultImageSource): () => void

/**
 * Dynamically probe all registered environment providers and host container runtime endpoints
 * (Docker Desktop, Colima, OrbStack, `/var/run/docker.sock`, Windows named pipe, Apple `container`, SSH)
 * without relying on boot-time state.
 * @param signal - cancels runtime probing.
 * @returns structured availability status (`ready`, `runtime-unavailable`, `image-missing`, `degraded-host`)
 *   and per-provider diagnostics.
 */
probeRuntimeAvailability(signal?: AbortSignal): Promise<RuntimeAvailabilityReport>

/**
 * Read the cached single-flight runtime availability report (default 60s TTL), refreshing asynchronously in the
 * background when stale so per-session resolution incurs zero blocking probe latency.
 * @param signal - cancels a cold initial probe when no cached snapshot exists yet.
 * @param options - optional TTL override (`maxAgeMs`).
 * @returns latest available {@link RuntimeAvailabilityReport}.
 */
cachedRuntimeAvailability?( signal?: AbortSignal, options?: { readonly maxAgeMs?: number | undefined }, ): Promise<RuntimeAvailabilityReport>

/**
 * Synchronously read the last probed runtime availability report without triggering I/O.
 * @returns cached {@link RuntimeAvailabilityReport}, or `undefined` before the first probe completes.
 */
peekRuntimeAvailability?(): RuntimeAvailabilityReport | undefined

/**
 * Canonical Sandbox Manager helper: probe availability, resolve defaults (including persistent `/workspace`
 * volumes and `env-gui` image), provision an environment, optionally start it, and degrade cleanly to Host
 * when `autoFallbackToHost` is enabled and no container runtime is running.
 * @param options - owner, profile, volume, fallback, and startup choices.
 * @returns the persisted record, observed runtime status, and optional degradation reason.
 */
createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult>

/**
 * Start or resume a stopped or suspended environment without acquiring a caller lease; idempotent while running.
 * @param id - target environment id.
 * @param signal - cancels capacity wait or provider start.
 * @returns the running environment record.
 */
startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord>

/**
 * Stop/suspend a running environment cleanly, preserving its persistent volumes.
 * @param id - target environment id.
 * @param options - optional force flag, hold, and cancellation signal.
 * @returns the stopped/suspended environment record.
 */
stopEnv(id: EnvironmentId, options?: EnvironmentSuspendOptions): Promise<EnvironmentRecord>

/**
 * Permanently destroy an environment; defaults `keepVolumes` to `false`.
 * @param id - target environment id.
 * @param options - volume retention, actor, and cancellation options.
 * @returns the destroyed environment record.
 */
destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord>

/**
 * Execute a structured command, shell script, or GUI lifecycle action inside an environment.
 * @param id - target environment id.
 * @param action - command, shell, or GUI action to run.
 * @param signal - cancels execution.
 * @returns structured action output and status.
 */
executeAction(id: EnvironmentId, action: SandboxActionRequest, signal?: AbortSignal): Promise<SandboxActionResult>

/**
 * Return the canonical live stream endpoint (`noVNC`/`desktop`, `vnc`, or `browser`/`cdp`) for an environment.
 * @param id - target environment id.
 * @param surface - requested stream surface; defaults to `'desktop'`.
 * @param signal - cancels provider lookup.
 * @returns stream endpoint URL, protocol, port, readiness, and human-takeover lock state.
 */
getStreamUrl(id: EnvironmentId, surface?: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint>

/**
 * Create a named snapshot of an environment through its provider and persist metadata in `environment_snapshots`.
 * @param id - target environment id.
 * @param options - snapshot label, actor, and cancellation signal.
 * @returns the persisted snapshot record.
 */
snapshotEnv(id: EnvironmentId, options: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord>

/**
 * Restore an environment from a persisted snapshot. Routes through `environment/restore-approval` unless
 * `options.approved` is explicitly `true`.
 * @param id - target environment id.
 * @param snapshotId - snapshot identifier belonging to `id`.
 * @param options - actor, pre-approval flag, and cancellation signal.
 * @returns the updated environment record.
 */
restoreEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord>

/**
 * Query normalized point-in-time resource statistics (`cpuPercent`, `memoryUsedMiB`, `memoryLimitMiB`, `pids`, `diskUsageMiB?`).
 * @param id - target environment id.
 * @param signal - cancels stats collection.
 * @returns normalized resource usage statistics.
 */
getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats>

/**
 * Register a resolver that maps a lease connection to its process service.
 * @param resolver - returns a launcher for connections it serves, else `undefined`.
 *   The plugin registers one for `remote-helper` connections first; later registrations are asked first.
 * @returns a disposer; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerProcessLauncher(resolver: EnvironmentProcessLauncherResolver): () => void

/**
 * Register an environment provider under its `kind`.
 * @param provider - provider implementation.
 * @returns a disposer that unregisters this provider; calling it again has no effect.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_EXISTS` when `provider.kind` is already registered.
 * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the service has disposed.
 */
registerProvider(provider: EnvironmentProvider): () => void

/**
 * List registered provider kinds in registration order.
 * @returns registered provider kind identifiers.
 */
listProviders(): readonly EnvironmentProviderKind[]

/**
 * Acquire a shared in-flight guard for one agent operation on `target` (`host`, `environment`, or `tab`). Fails
 * closed immediately with `ENVIRONMENT_INPUT_LEASED` when human takeover holds or is draining exclusive input.
 * @param target - host, environment, or tab target.
 * @param operation - dispatching provider and optional caller id.
 * @returns an idempotent guard released in `finally`.
 */
acquireTargetInputLease(target: InputLeaseTarget, operation: EnvironmentInputOperation): TargetInputGuard

/**
 * Acquire a shared in-flight guard for one agent operation (browser or desktop). Fails closed immediately
 * with `ENVIRONMENT_INPUT_LEASED` when human takeover holds or is draining exclusive input.
 * @param id - target environment id.
 * @param operation - dispatching provider and optional caller id.
 * @returns an idempotent guard released in `finally`.
 */
acquireInputLease(id: EnvironmentId, operation: EnvironmentInputOperation): EnvironmentInputGuard

/**
 * Request exclusive human input on `target` (`host`, `environment`, or `tab`). Synchronously blocks new agent
 * input dispatches and drains already-admitted in-flight operations up to `drainTimeoutMs` before granting control.
 * @param target - host, environment, or tab target.
 * @param owner - exclusive owner identifier (such as a takeover id or screen session id).
 * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
 * @returns the granted exclusive input lease carrying its release token and pin/renew/release controls.
 */
beginTargetExclusiveInput( target: InputLeaseTarget, owner: string, options?: ExclusiveInputOptions, ): Promise<ComputerInputLease>

/**
 * Request exclusive human input on `id`. Synchronously blocks all new agent input dispatches and drains
 * every already-admitted in-flight agent operation up to `drainTimeoutMs` before granting human input.
 * @param id - target environment id.
 * @param owner - exclusive owner identifier (such as a takeover id).
 * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
 * @returns the granted exclusive input lease carrying its release token.
 */
beginExclusiveInput( id: EnvironmentId, owner: string, options?: ExclusiveInputOptions, ): Promise<EnvironmentExclusiveInputLease>

/**
 * Release an active exclusive human input lease on `target` matching `token`, allowing agent operations to resume.
 * @param target - host, environment, or tab target.
 * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
 * @param returnReason - why control returned; defaults to `'human'`.
 * @returns `true` when the matching lease was released, `false` otherwise.
 */
endTargetExclusiveInput( target: InputLeaseTarget, token: EnvironmentInputLeaseToken, returnReason?: ComputerTakeoverReturnReason, ): boolean

/**
 * Release an active exclusive human input lease matching `token`, allowing agent operations to resume.
 * @param id - target environment id.
 * @param token - token returned by {@link beginExclusiveInput}.
 * @param returnReason - why control returned; defaults to `'human'`.
 * @returns `true` when the matching lease was released, `false` otherwise.
 */
endExclusiveInput( id: EnvironmentId, token: EnvironmentInputLeaseToken, returnReason?: ComputerTakeoverReturnReason, ): boolean

/**
 * Pin or unpin an exclusive human input lease on `target`. Pinning suspends automatic expiry (`"Stay paused"`).
 * @param target - host, environment, or tab target.
 * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
 * @param pinned - `true` to hold without auto-timeout, `false` to resume auto-timeout.
 * @returns `true` when the matching lease is active, `false` otherwise.
 */
pinTargetExclusiveInput(target: InputLeaseTarget, token: EnvironmentInputLeaseToken, pinned: boolean): boolean

/**
 * Reset the inactivity timeout on an active exclusive human input lease on `target` from now.
 * @param target - host, environment, or tab target.
 * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
 * @param autoReleaseAfterMs - optional replacement inactivity timeout in milliseconds.
 * @returns `true` when the matching lease is active, `false` otherwise.
 */
renewTargetExclusiveInput( target: InputLeaseTarget, token: EnvironmentInputLeaseToken, autoReleaseAfterMs?: number, ): boolean

/**
 * Report whether agent input dispatches on `target` are currently blocked by a draining or active exclusive lease.
 * @param target - host, environment, or tab target.
 * @returns `true` while exclusive human input is draining or active.
 */
isTargetInputBlocked(target: InputLeaseTarget): boolean

/**
 * Report whether agent input dispatches on `id` are currently blocked by a draining or active exclusive lease.
 * @param id - target environment id.
 * @returns `true` while exclusive human input is draining or active.
 */
isInputBlocked(id: EnvironmentId): boolean

/**
 * Count currently admitted in-flight shared agent input operations on `target`.
 * @param target - host, environment, or tab target.
 * @returns active shared operation count.
 */
activeTargetInputCount(target: InputLeaseTarget): number

/**
 * Count currently admitted in-flight shared agent input operations on `id`.
 * @param id - target environment id.
 * @returns active shared operation count.
 */
activeInputCount(id: EnvironmentId): number

/**
 * Inspect the current draining or active exclusive input lease on `target`.
 * @param target - host, environment, or tab target.
 * @returns point-in-time lease snapshot, or `undefined` when unblocked.
 */
activeTargetExclusiveInput(target: InputLeaseTarget): ComputerInputLeaseSnapshot | undefined

/**
 * Wait until `target` has no draining or active exclusive human input lease.
 * @param target - host, environment, or tab target.
 * @param signal - cancels waiting.
 * @returns resolution once no exclusive lease blocks `target`.
 */
waitForTargetInputAvailable(target: InputLeaseTarget, signal?: AbortSignal): Promise<void>

/**
 * Register a supervised Chromium instance running inside an environment so browser and desktop views share it.
 * @param browser - live supervised browser handle.
 * @returns an idempotent disposer that unregisters this handle.
 */
registerSupervisedBrowser(browser: EnvironmentSupervisedBrowser): () => void

/**
 * Look up the live supervised Chromium instance for an environment and optional owner/resident scope.
 * @param id - target environment id.
 * @param owner - optional owner/resident scope.
 * @returns the live supervised browser handle, or `undefined` when absent.
 */
getSupervisedBrowser(id: EnvironmentId, owner?: EnvironmentOwner): EnvironmentSupervisedBrowser | undefined

/**
 * List all live supervised Chromium instances registered for an environment.
 * @param id - target environment id.
 * @returns live supervised browser handles for `id`.
 */
listSupervisedBrowsers(id: EnvironmentId): readonly EnvironmentSupervisedBrowser[]
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)

<a id="ctxenvironmenttakeover--environmenttakeover"></a>

### `ctx.environmentTakeover` — `EnvironmentTakeover`

Tracks takeovers per Session. A takeover starts on a Session bound to an isolated environment (or an opted-in same-world Host browser), pauses the Agent's new tool calls, and ends by an explicit return, by the configured maximum duration, or when the binding or the Agent goes away. Each start and return is a logged `computer/takeover` Session event.

```ts cordis-catalog
/**
 * Read the takeover of one Session.
 * @param sessionId - Session to look up.
 * @returns the takeover in progress, or `undefined` when the Agent has control.
 */
current(sessionId: SessionId): TakeoverRecord | undefined

/**
 * Read the takeover state for a view.
 * @param sessionId - Session being viewed.
 * @returns the active takeover, including whether an attached viewer may claim it.
 */
view(sessionId: SessionId): TakeoverView | null

/**
 * List every takeover in progress, so a scheduler can treat the owner of a taken-over environment as busy.
 * @returns the records, oldest first.
 */
list(): readonly TakeoverRecord[]

/**
 * Add a summary producer that runs when control returns; the texts of all producers are joined in registration order.
 * @param summarizer - the producer.
 * @returns a disposer that removes the producer.
 */
registerSummarizer(summarizer: TakeoverSummarizer): () => void

/**
 * Add a listener that collects a baseline after the start is logged. Human input waits for all listeners to settle
 * or for the configured summary timeout. Listeners receive a signal that aborts on timeout.
 * @param listener - receives the new takeover.
 * @returns a disposer that removes the listener.
 */
onStart(listener: (takeover: TakeoverRecord, signal: AbortSignal) => void | Promise<void>): () => void

/**
 * Give the environment of an Agent to a human. The Agent's later tool calls wait until control returns.
 * @param agent - the Agent whose Session is bound to the environment.
 * @param surface - what the human takes over.
 * @param viewId - attached stream allowed to submit human input, including when claiming an approved takeover.
 * @param options - optional target and acquisition-reason overrides; defaults to `'environment'` (or `'host'` in
 *   same-world mode) and `'manual'`.
 * @returns the started or claimed takeover.
 * @throws EnvironmentViewError `VIEW_NOT_BOUND` or `VIEW_UNSUPPORTED` when the Agent has no isolated environment,
 *   `VIEW_SURFACE_UNAVAILABLE` without a display, `VIEW_TAKEOVER_ACTIVE` if another viewer owns input,
 *   `VIEW_CLOSED` while the plugin stops, or `VIEW_LOG_FAILED` if the start could not be logged.
 */
start(agent: Agent, surface: ViewSurface, viewId?: ViewId, options?: StartTakeoverOptions): TakeoverRecord

/**
 * Hand control back to the Agent: run the summarizers, log the return, and release the paused tool calls.
 * Concurrent calls share the first return. If the Session append fails, human input stays revoked and
 * Agent calls stay paused. A later call retries the same return record.
 * @param sessionId - Session whose takeover ends.
 * @param returnReason - why control returns.
 * @returns the ended takeover.
 * @throws EnvironmentViewError `VIEW_NO_TAKEOVER` when no takeover is in progress, or `VIEW_LOG_FAILED` on a failed append.
 * @remarks A desktop release failure rejects with `VIEW_INPUT_RELEASE_FAILED` before summarization or logging.
 * Human input stays revoked and Agent calls stay paused until the release is sent.
 */
returnControl(sessionId: SessionId, returnReason: ComputerTakeoverReturnReason): Promise<TakeoverRecord>

/**
 * Read this viewer's authority to apply human input.
 * @param sessionId - Session whose environment is viewed.
 * @param viewId - attached stream requesting input.
 * @returns the takeover id while this stream owns input.
 */
inputAuthority(sessionId: SessionId, viewId: ViewId): TakeoverId | undefined

/**
 * Let another view claim a takeover whose view ended, for example after a lost connection. The Agent keeps waiting.
 * @param sessionId - Session whose takeover it is.
 * @param viewId - the view that ended; ignored when it did not hold the input.
 */
releaseView(sessionId: SessionId, viewId: ViewId): void

/**
 * Dispatch one input operation after rechecking ownership. Return waits for the operation to settle.
 * @param sessionId - Session whose environment receives input.
 * @param viewId - attached stream submitting input.
 * @param apply - dispatches the input.
 * @returns false when input was refused, or true when it was applied.
 */
async applyInput(sessionId: SessionId, viewId: ViewId, apply: () => Promise<void>): Promise<boolean>

/**
 * Read whether a Session is paused independently of an active input takeover.
 * @param sessionId - Session to inspect.
 * @returns `true` while the Session is paused.
 */
isPaused(sessionId: SessionId): boolean

/**
 * Pause or resume a Session's Agent tool execution independently of interactive surface takeover.
 * @param sessionId - Session to pause or resume.
 * @param next - `true` to pause new tool calls, `false` to resume them.
 * @returns the resulting pause state.
 */
setPaused(sessionId: SessionId, next: boolean): boolean

/**
 * Keep tool calls paused between returning a manual tab takeover and acquiring the native sign-in lease.
 * @param sessionId - Session changing input owner.
 * @param begin - Starts the native handoff while the tool gate remains closed.
 * @returns The new sign-in state.
 */
async handoffToSignIn<T>(sessionId: SessionId, begin: () => Promise<T>): Promise<T>

/**
 * Wait while a human controls the Session's environment or while the Agent is paused. Used by the tool gate;
 * callable by any Host code that must not act on the environment during a takeover or pause.
 * @param sessionId - Session to wait on.
 * @param signal - stops this caller waiting.
 * @returns resolution once neither a takeover nor a standalone pause is active for the Session.
 */
async waitForReturn(sessionId: SessionId, signal: AbortSignal): Promise<void>
```

Types: [Agent](core.zh.md) · [SessionId](core.zh.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)

<a id="ctxenvironmentview--environmentviewcontroller"></a>

### `ctx.environmentView` — `EnvironmentViewController`

Typed Remote control of the environment view; it also owns the EnvironmentTakeover service.

```ts cordis-catalog
/**
 * Read what the Environment tab shows: the bound environment and any takeover.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the read.
 * @returns the environment facts and the takeover in progress; `environment` is `null` in the Host world.
 */
@Remote status(agent: Agent, signal: AbortSignal): EnvironmentViewStatus

/**
 * Start or claim a takeover from an attached view. The Agent's later tool calls wait until control returns.
 * @param agent - Session owner supplied by the Gateway.
 * @param surface - the surface the human takes over.
 * @param viewId - id sent in the attached view's ready frame.
 * @param signal - cancels the call before it changes anything.
 * @returns the started or claimed takeover.
 */
@Remote startTakeover(agent: Agent, surface: ViewSurface, viewId: ViewId, signal: AbortSignal): TakeoverView

/**
 * Change only the requesting desktop stream's grant, independently of any Agent approvals.
 * @param agent - Session owner supplied by the Gateway.
 * @param viewId - attached desktop stream.
 * @param takeoverId - takeover for which the user confirmed the change.
 * @param enabled - true only after explicit confirmation.
 * @param signal - cancels a pending request.
 * @returns whether this takeover holds a browsing grant.
 */
@Remote setTakeoverBrowsing(agent: Agent, viewId: ViewId, takeoverId: TakeoverId, enabled: boolean, signal: AbortSignal): boolean

/**
 * Hand control back to the Agent.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels this caller's wait; the return itself still completes.
 * @returns resolution once the return is logged and the Agent's paused tool calls are released.
 * @remarks A desktop button release failure rejects with `environmentView/input-release-failed` and keeps tools paused.
 */
@Remote async returnTakeover(agent: Agent, signal: AbortSignal): Promise<void>

/**
 * Toggle standalone Agent pause/resume independently of interactive surface takeover.
 * @param agent - Session owner supplied by the Gateway.
 * @param paused - `true` to pause tool execution, `false` to resume.
 * @param signal - cancels the call before it changes state.
 * @returns resulting pause state.
 */
@Remote setPaused(agent: Agent, paused: boolean, signal: AbortSignal): boolean

/**
 * List desks for the Computer Dock Desktop Strip (`This computer`, active browser tab, and agent computers).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the read.
 * @returns Ordered desk list, agents without computers, and `DK-4` container runtime readiness.
 */
@Remote async listDesks(agent: Agent, signal: AbortSignal): Promise<DeskListSnapshot>

/**
 * Capture `152×95` thumbnails strictly on demand for currently visible Desktop Strip items.
 * @param agent - Session owner supplied by the Gateway.
 * @param deskIds - Visible desk ids to sample.
 * @param signal - cancels capture.
 * @returns Encoded thumbnails keyed by desk id.
 */
@Remote async captureDeskThumbnails(agent: Agent, deskIds: readonly string[], signal: AbortSignal): Promise<DeskThumbnailBatch>

/**
 * Execute one DK-3 agent computer lifecycle action (`start-runtime`, `give`, `wake`, `sleep`, `restart`, `reset`, `remove`).
 * @param agent - Session owner supplied by the Gateway.
 * @param request - Lifecycle command.
 * @param signal - cancels execution.
 * @returns Refreshed Desktop Strip snapshot.
 */
@Remote async deskLifecycle(agent: Agent, request: DeskLifecycleRequest, signal: AbortSignal): Promise<DeskListSnapshot>

/**
 * Open or reveal full-screen mode when clicking `"Expand"` on `This computer` (`DK-1`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the request.
 * @returns Opened screen session outcome or structured unavailability.
 */
@Remote async openFullScreen(agent: Agent, signal: AbortSignal): Promise<OpenFullScreenResult>

/**
 * Coordinate BT-2 browser-tab sign-in handoff (`begin`, `bounds`, or `handback`) from the Computer Dock.
 * @param agent - Session owner supplied by the Gateway.
 * @param action - `'begin'`, `'bounds'`, or `'handback'`.
 * @param bounds - Dock viewport rect in logical DIPs, or `null`.
 * @param signal - cancels the transition.
 * @returns Current sign-in handoff state.
 */
@Remote async browserTabSignIn( agent: Agent, action: 'begin' | 'bounds' | 'handback', bounds: DockBoundsRect | null, signal: AbortSignal, ): Promise<DeskSignInState>

/**
 * Read the unified Settings › Computer use snapshot (`Browser`, `Full screen`, `Agents' computers`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels live probes.
 * @returns Complete settings snapshot.
 */
@Remote async getComputerUseSettings(agent: Agent, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot>

/**
 * Apply partial updates to Settings › Computer use (`BT-3`, `CU-11`, `DK-7`).
 * @param agent - Session owner supplied by the Gateway.
 * @param patch - Nested settings changes.
 * @param signal - cancels persistence or probes.
 * @returns Refreshed settings snapshot.
 */
@Remote async updateComputerUseSettings( agent: Agent, patch: ComputerUseSettingsPatch, signal: AbortSignal, ): Promise<ComputerUseSettingsSnapshot>

/**
 * Force a live re-probe of the local container runtime (`DK-4` / `DK-7`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels probing.
 * @returns Updated local container runtime readiness and onboarding options.
 */
@Remote async reprobeContainerRuntime(agent: Agent, signal: AbortSignal): Promise<ContainerRuntimeReadiness>

/**
 * Clear persistent cookies and storage for one agent's isolated browser partition (`BT-3`).
 * @param agent - Session owner supplied by the Gateway.
 * @param partitionKey - Agent or resident partition identifier.
 * @param signal - cancels cleanup.
 */
@Remote async clearAgentBrowserPartition(agent: Agent, partitionKey: string, signal: AbortSignal): Promise<void>

/**
 * Save `"How you like things done"` natural-language full-screen preferences (`CU-11`).
 * @param agent - Session owner supplied by the Gateway.
 * @param preferencesText - Preference text edited by the user.
 * @param signal - cancels persistence.
 * @returns Stored preference text.
 */
@Remote async saveScreenPreferences(agent: Agent, preferencesText: string, signal: AbortSignal): Promise<string>

/**
 * Try screen control on this computer: load, displays, one picture kept in memory, pointer, input path.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the check.
 * @returns every step with its result.
 */
@Remote async checkComputerUse(agent: Agent, signal: AbortSignal): Promise<readonly ComputerUseCheckStep[]>

/**
 * Reset the full-screen first-use introduction sheet flag so `"Show again"` displays it (`CU-11`).
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the request.
 */
@Remote resetFirstUseSheet(agent: Agent, signal: AbortSignal): void

/**
 * Subscribe to Host-side changes behind {@link controlPlane} and {@link listDesks}.
 * @param listener - callback receiving the invalidated state scopes.
 * @returns disposer removing `listener`.
 */
onStateChanged(listener: (scopes: readonly EnvironmentStateChangeScope[]) => void): () => void

/**
 * Stream invalidations whenever background runtime/overlay/desk probes, SSH profile changes,
 * or environment lifecycle transitions update {@link controlPlane} or {@link listDesks}.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the stream.
 * @returns `ready` once subscribed, followed by `changed` frames naming the updated scopes.
 */
@Remote({ mode: 'stream' }) async *followState(agent: Agent, signal: AbortSignal): AsyncIterable<EnvironmentStateChangeFrame>

/**
 * Read the unified Environment Control Plane: selectable Host/Container/SSH targets, lifecycle health,
 * snapshots, Docker reachability, pause state, and CUA L0/L1/L2 telemetry.
 * Answers immediately from last known runtime and SSH profile state, refreshing stale probes behind the call.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - cancels the read.
 * @returns registered target states and cached telemetry; does not probe or sample container resource usage inline.
 */
@Remote async controlPlane(agent: Agent, signal: AbortSignal): Promise<EnvironmentControlPlane>

/**
 * Switch the Session's active execution target, relocating device and folder together at once
 * and completing the environment connection in the background.
 * @param agent - Session owner supplied by the Gateway.
 * @param targetId - target identifier from {@link controlPlane}.
 * @param signal - cancels the switch.
 * @returns refreshed control-plane snapshot (with `chooseFolder: true` when an SSH host has no known folder yet).
 */
@Remote async switchTarget(agent: Agent, targetId: string, signal: AbortSignal): Promise<EnvironmentControlPlane>

/**
 * Bind the Session to an execution target at a specific workspace directory inside that target,
 * relocating device and folder together at once and connecting in the background.
 * @param agent - Session owner supplied by the Gateway.
 * @param targetId - target identifier from {@link controlPlane} (`'host'`, `'ssh:<alias>'`, `'container:*'`, or environment id).
 * @param workspacePath - absolute workspace directory path inside the target environment.
 * @param signal - cancels the binding switch.
 * @returns refreshed control-plane snapshot.
 */
@Remote async selectTargetDirectory( agent: Agent, targetId: string, workspacePath: string, signal: AbortSignal, ): Promise<EnvironmentControlPlane>

/**
 * Run a container lifecycle control (`start`, `stop`, `snapshot`, `restore`, or `reset`) on the bound environment.
 * @param agent - Session owner supplied by the Gateway.
 * @param action - lifecycle operation to execute.
 * @param snapshotId - snapshot id required when `action === 'restore'`.
 * @param label - optional snapshot label when `action === 'snapshot'`.
 * @param signal - cancels the operation.
 * @returns refreshed control-plane snapshot.
 */
@Remote async containerAction( agent: Agent, action: ContainerActionKind, snapshotId: string | null, label: string | null, signal: AbortSignal, ): Promise<EnvironmentControlPlane>

/**
 * Solidify the active Session's recorded CUA trajectory into a deterministic zero-token routine skill.
 * Gracefully returns `{ skillName, stepCount: 0, telemetry }` when no CUA steps have been recorded yet.
 * @param agent - Session owner supplied by the Gateway.
 * @param name - optional human-chosen skill name override.
 * @param signal - cancels the compilation.
 * @returns compiled skill name, step count, and refreshed CUA telemetry when mounted.
 */
@Remote async compileRoutine(agent: Agent, name: string | null, signal: AbortSignal): Promise<CompileRoutineResult>

/**
 * Attach one surface of the Session's environment to a stream: screen frames and takeover changes flow down, and the
 * human's input flows up. Only the stream that started or claimed a takeover can send human input.
 * @param agent - Session owner supplied by the Gateway.
 * @param surface - the surface to show.
 * @param signal - physical Remote stream cancellation; the environment keeps running.
 * @returns the ready frame, then screen and takeover frames until the stream ends.
 */
@Remote({ mode: 'stream' }) attach(agent: Agent, surface: ViewSurface, signal: AbortSignal): RemoteStream<ViewFrame, ViewInput>
```

Types: [Agent](core.zh.md) · [RemoteStream](typert.zh.md)

Source: [`packages/experimental/client-ui-environment-view/src/index.ts`](../../packages/experimental/client-ui-environment-view/src/index.ts)

<a id="computer-events"></a>

### `computer/*` events

<a id="computertakeover--emit"></a>

#### `computer/takeover` — emit

A Session committed `computer/takeover` to its durable log.

```ts cordis-catalog
/**
 * A Session committed `computer/takeover` to its durable log.
 * @mode emit
 * @param sessionId - the Session whose computer target changed hands.
 * @param data - the logged takeover record.
 */
'computer/takeover'(sessionId: SessionId, data: ComputerTakeoverData): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/client-ui-environment-view/src/session-events.ts`](../../packages/experimental/client-ui-environment-view/src/session-events.ts)

<a id="egress-events"></a>

### `egress/*` events

<a id="egressaudit--emit"></a>

#### `egress/audit` — emit

Emitted after every credential gateway, forward-proxy, DNS, git-credential, policy, or taint decision. Event payloads never carry credential values or Host filesystem paths. Listener failures are contained.

```ts cordis-catalog
/**
 * Emitted after every credential gateway, forward-proxy, DNS, git-credential, policy, or taint decision.
 * Event payloads never carry credential values or Host filesystem paths. Listener failures are contained.
 * @param event - structured egress audit record.
 * @mode emit
 */
'egress/audit'(event: EgressAuditEvent): void
```

Source: [`packages/experimental/environment-egress/src/types.ts`](../../packages/experimental/environment-egress/src/types.ts)

<a id="environment-events"></a>

### `environment/*` events

<a id="environmentbound--emit"></a>

#### `environment/bound` — emit

A Session committed `environment/bound` to its durable log.

```ts cordis-catalog
/**
 * A Session committed `environment/bound` to its durable log.
 * @mode emit
 * @param sessionId - the Session that was bound.
 * @param data - the logged environment facts.
 */
'environment/bound'(sessionId: SessionId, data: EnvironmentBoundData): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/environment/src/session-events.ts`](../../packages/experimental/environment/src/session-events.ts)

<a id="environmentchanged--emit"></a>

#### `environment/changed` — emit

A Session committed `environment/changed` to its durable log.

```ts cordis-catalog
/**
 * A Session committed `environment/changed` to its durable log.
 * @mode emit
 * @param sessionId - the Session whose binding changed.
 * @param data - the logged change.
 */
'environment/changed'(sessionId: SessionId, data: EnvironmentChangedData): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/environment/src/session-events.ts`](../../packages/experimental/environment/src/session-events.ts)

<a id="environmentlifecycle--emit"></a>

#### `environment/lifecycle` — emit

Emitted after every suspend, resume, destroy, snapshot, restore, restore refusal, and on-demand service start or stop. Payloads carry ids and kinds only: never credential values or Host paths. Listener failures are contained.

```ts cordis-catalog
/**
 * Emitted after every suspend, resume, destroy, snapshot, restore, restore refusal, and on-demand service
 * start or stop. Payloads carry ids and kinds only: never credential values or Host paths.
 * Listener failures are contained.
 * @param event - the lifecycle change.
 * @mode emit
 */
'environment/lifecycle'(event: EnvironmentLifecycleEvent): void
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)

<a id="environmentpause--emit"></a>

#### `environment/pause` — emit

Standalone Agent pause state toggled for a Session.

```ts cordis-catalog
/**
 * Standalone Agent pause state toggled for a Session.
 * @mode emit
 * @param sessionId - Session whose pause state changed.
 * @param paused - `true` when paused, `false` when resumed.
 */
'environment/pause'(sessionId: SessionId, paused: boolean): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)

<a id="environmentrestore-approval--waterfall"></a>

#### `environment/restore-approval` — waterfall

Ask composed answerers whether a snapshot restore may replace an environment's state. Return an outcome to decide or call `next()` to delegate; with no answerer the outcome is `'unavailable'` and the restore is refused.

```ts cordis-catalog
/**
 * Ask composed answerers whether a snapshot restore may replace an environment's state. Return an outcome to
 * decide or call `next()` to delegate; with no answerer the outcome is `'unavailable'` and the restore is refused.
 * @param request - restore being asked about.
 * @param next - delegates to the next answerer.
 * @mode waterfall
 */
'environment/restore-approval'( request: EnvironmentRestoreApprovalRequest, next: () => Promise<EnvironmentApprovalOutcome>, ): Promise<EnvironmentApprovalOutcome>
```

Source: [`packages/experimental/environment/src/host-types.ts`](../../packages/experimental/environment/src/host-types.ts)

<a id="environmenttakeover-input-ready--emit"></a>

#### `environment/takeover-input-ready` — emit

A takeover's attached viewer can begin submitting input.

```ts cordis-catalog
/**
 * A takeover's attached viewer can begin submitting input.
 * @mode emit
 * @param sessionId - Session whose viewer can now submit input.
 */
'environment/takeover-input-ready'(sessionId: SessionId): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)

<a id="environmenttakeover-input-revoked--emit"></a>

#### `environment/takeover-input-revoked` — emit

Human input was revoked while a takeover return is pending.

```ts cordis-catalog
/**
 * Human input was revoked while a takeover return is pending.
 * @mode emit
 * @param sessionId - Session whose takeover is returning.
 */
'environment/takeover-input-revoked'(sessionId: SessionId): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/client-ui-environment-view/src/takeover.ts`](../../packages/experimental/client-ui-environment-view/src/takeover.ts)
<!-- END GENERATED cordis-surface -->
