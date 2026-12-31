---
description: "持久、隔离的智能体环境、内置 host 提供方、引用计数租约与宿主机容量限制。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment

[English](README.md) | 中文

## 概述

`ctx.environments` 跨已注册提供方（`host`、`apple-container`、`docker`、`ssh` 与远端适配器）管理持久及临时执行环境。它将调用方请求解析为摘要锁定的规格，在 `environment` 存储域中通过比较并交换持久化记录，管理带自动空闲挂起的引用计数租约，并通过优先级队列强制执行宿主机级运行数与内存上限。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择它

当常驻智能体、工作 Session、子智能体或后台任务需要具备显式隔离选择、引用计数生命周期管理与宿主机级并发限制的具名执行环境时，选择本包。本包内置 `host` 提供方（`isolation: 'same-world'`），直接封装当前宿主上下文上挂载的本地 `ctx.fs`、`ctx.subprocess` 与 `ctx.sandbox`。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-environment'
  config:
    providers:
      - apple-container
      - docker
    idleSuspendMinutes: 30
    destroyAfterDays: 30
    maxRunningEnvironments: 10
    maxTotalMemoryMiB: 12288
    leaseWaitSeconds: 120
    guiIdleStopMinutes: 10
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providers` | `['apple-container', 'docker']` | 面向隔离请求（常驻智能体）按优先级探测的提供方列表；绝不静默回退到 `host`。 |
| `sessionProviders` | `['host']` | 当请求指定 `profile: 'session'` 时按优先级探测的提供方列表。 |
| `idleSuspendMinutes` | `30` | 运行中的环境在活跃租约归零后等待自动空闲挂起的分钟数；`setIdleSuspendDefault()` 可为之后的请求更换该值。 |
| `destroyAfterDays` | `30` | 已挂起环境在被销毁前保留的天数（保留持久卷）。保持 `stopped` 或 `failed` 的环境不会被清扫。 |
| `maxRunningEnvironments` | `10` | 宿主机级并发运行或启动中环境的上限数量。默认值可容纳 4 个 `env-gui`（1536 MiB）加 6 个 `env-core`（768 MiB）的组合，该组合也在默认 `maxTotalMemoryMiB` 之内；调低任一上限后该组合会排队。 |
| `maxTotalMemoryMiB` | `12288` | 宿主机级所有运行或启动中环境的内存分配总上限（MiB）。 |
| `leaseWaitSeconds` | `120` | 排队租约等待宿主机容量的最长秒数；超时后以 `ENVIRONMENT_CAPACITY` 失败。 |
| `guiIdleStopMinutes` | `10` | 环境内惰性显示、VNC 与浏览器栈空闲后自动停止的分钟数。 |
| `guiStartAttempts` | `4` | 按需图形服务在就绪前退出时，最多启动的次数。 |
| `guiProcessGraceMs` | `5000` | helper 在终止信号与强制结束按需 GUI 服务之间等待的毫秒数。 |
| `snapshotBeforeActions` | `[]` | 执行前先创建快照的动作类别（`environment-widen`、`environment-destroy`、`egress-widen`、`capability-install`）。快照失败会拒绝该动作。 |
| `destroyRetryMinutes` | `60` | 自动销毁失败后清扫任务重试前等待的分钟数。 |
| `metering` | `{ enabled: false, intervalSeconds: 300 }` | 将运行中环境的 CPU 秒数、GPU 秒数与磁盘用量记入 `ctx.budget`；启用但缺少 `ctx.budget` 时加载失败。 |
| `defaultImage` | 缺省 | 可选的摘要锁定 OCI 镜像引用，由 `resolve()` 为使用镜像的提供方补全。SSH 需显式指定主机别名引用，不计入本地容器运行时；未锁定摘要的标签会在加载时以 `IMAGE_NOT_PINNED` 失败。 |
| `defaultCpus` | `2` | `resolve()` 补全的默认虚拟 CPU 数。 |
| `defaultMemoryMiB` | `1024` | `resolve()` 补全的默认内存分配（MiB）。 |
| `defaultGpus` | `0` | `resolve()` 补全的默认 GPU 数。 |
| `defaultEgressPosture` | `'balanced'` | `resolve()` 为非 `host` 提供方补全的默认出站网络策略（`host` 为 `'disabled'`）。 |

本插件依赖 `storageDomain`。未知配置键、重复或空白提供方名称、越界限额、值为 `null` 的 `defaultImage` 及未锁定摘要的 `defaultImage` 均在加载阶段失败。

### 使用服务

明确选择的提供方离线时，可调用 `prepareRuntime` 启动运行时。被动探测不会调用它。运行时启动后或引擎可用性发生变化时，服务发起一次共享的后台探测来更新运行时缓存。较早发出的探测无法覆盖新结果。同一居民以相同规格并发申请 Docker 环境时，只创建一次。创建期间申请的租约会等待提供方实例就绪。取消等待中的租约不会中断创建。

`ctx.environments` 暴露 `EnvironmentService` 接口：

| 方法 | 用途 |
|---|---|
| `resolve(request, signal?)` | 按配置顺序探测候选提供方，选择首个响应者，校验摘要锁定，并返回冻结的 `EnvironmentSpec`。无提供方响应时抛出携带所有探测结果的 `ENVIRONMENT_PROVIDER_UNAVAILABLE`。 |
| `provision(spec, owner, actor, signal?)` | 写入 `provisioning` 记录，调用提供方分配实例，并通过比较并交换转换到 `stopped`（创建失败时转入 `failed`）。 |
| `lease(id, holder, signal?)` | 获取引用计数的 `EnvironmentLease`。首个租约在宿主机容量限制下启动或恢复环境；排队租约按 `work` 优先于 `heartbeat` 调度，超时 `leaseWaitSeconds` 后失败。 |
| `snapshot(id, label, actor, signal?)` | 通过提供方创建快照并将 `EnvironmentSnapshotRecord` 持久化到 `environment_snapshots`。 |
| `restore(id, snapshot, actor, signal?)` | 先请求批准，再通过提供方将环境恢复到已保存快照并递增 `revision`。未得到 `allowed-once` 时以 `ENVIRONMENT_RESTORE_NOT_APPROVED` 失败。 |
| `snapshotBeforeAction(id, actionClass, actor, signal?)` | 仅当 `actionClass` 在 `snapshotBeforeActions` 中时创建快照，否则返回 `undefined`。 |
| `capacityStatus()` | 读取运行数量、已预留内存、队列长度与已配置上限。 |
| `ensureGui(id, signal?)` / `touchGui(id)` / `holdGui(id)` / `stopGui(id)` / `guiStatus(id)` | 启动、保活、在使用期间保持、停止或读取环境的按需显示、VNC 与浏览器服务。 |
| `registerLazyServiceSource(source)` / `registerProcessLauncher(resolver)` | 注册 `ensureGui` 所需的镜像到服务查询与连接到进程启动器查询；各自返回注销函数。 |
| `suspend(id, options?)` | 挂起运行中的环境（优先调用 `pause()`，缺省时回退到 `stop()`），释放容量槽位并唤醒排队租约。存在活跃租约时默认拒绝，除非传入 `force: true`。传入 `hold: { by, reason }` 时，挂起还会在记录上存储一个保持标记：此后每次租约都会以 `ENVIRONMENT_INVALID_STATE` 失败，直到人类调用 `releaseHold`。已处于挂起或停止状态的环境会在不改变状态的情况下存储该保持标记，并保留更早的保持标记。 |
| `restart(id, options?)` | 在保留租约的情况下停止并重新启动运行中的环境：每个租约都会重新连接，因此对话仍使用同一台电脑，电脑上的进程会结束。已挂起或停止的环境保持原样，由下一次租约启动。Host 环境以及被保持或已失败的环境会被拒绝。 |
| `releaseHold(id, actor)` | 移除已挂起环境的保持标记，使下次租约可恢复它。只有 `human` 执行者可以释放，其他执行者以 `ENVIRONMENT_INPUT_INVALID` 失败。重复调用无害。 |
| `destroy(id, actor, { keepVolumes }, signal?)` | 取消排队等待者、使活跃租约过期、停止并移除提供方实例，并将记录标记为 `destroyed`。 |
| `updateRecord(id, expectedRevision, patch)` | 基于 `revision` 执行比较并交换以更新可变规格字段；遇到并发修改时抛出 `ENVIRONMENT_CONFLICT`。环境运行期间修改 `image`、`volumes` 或 `resources` 会以 `ENVIRONMENT_INVALID_STATE` 失败；`resources.memoryMiB` 超过 `maxTotalMemoryMiB` 会以 `ENVIRONMENT_CAPACITY` 失败。 |
| `get(id)` / `list(filter?)` | 按 id 读取单条记录，或按 `owner`、`ownerKind`、`provider`、`state` 筛选列表。 |
| `getSnapshot(id)` / `listSnapshots(environmentId)` | 读取单个快照或列出指定环境的全部快照。 |
| `listLeases(environmentId?)` / `activeLeaseCount(id)` | 列出持久租约行或读取进程内活跃租约引用计数。 |
| `stats(id, signal?)` | 从所属提供方读取实时 CPU、内存、磁盘与 GPU 用量统计。 |
| `registerProvider(provider)` / `listProviders()` | 按 `kind` 注册 `EnvironmentProvider`（返回幂等注销函数），或列出已注册提供方类型。 |

### 绑定智能体

同一驻留者按相同规格并发创建 Docker 环境时，多个请求共享一次创建。开启持久化后，章程绑定和手动创建桌面使用相同的所有者工作区卷与浏览器配置卷。未指定目标时，绑定优先选择运行中的匹配环境。明确选择某个环境 ID 时，记录的所有者、提供方和镜像必须匹配。记录消失时会报告失败，不会新建替代环境或切回宿主机。

`environment-binding` 行（`@moonweaveai/orsus-experimental-environment/binding`）提供 `ctx.environmentBindings`，并发布线级投影 `environmentBinding`（`{ current, failed, connection: 'ready' | 'connecting' | 'failed', failure? }`）。其 `mode` 为 `own`、`project`、`host`（默认）、`ephemeral` 或 `none`。`working-directory/change` 位置为 `ssh` 或 `environment` 的 Session 由该 `{ location, path }` 对推导绑定：`agent/created` 在后台启动连接而不阻塞 Session 创建，`workingDirectory` 领域检查、`agent/pre-step` 与 `tools/pre-execute` 等待连接就绪；连接失败时以指明设备与文件夹的本地化 `EnvironmentError`（`retryable: true`、`actions: ['retry', 'choose-folder']`）中止该轮次，绝不回退到宿主机；`mode` 仅在 Session 位置为 `host` 时生效。`host` 共享宿主世界的同一条记录，`project` 按项目共享，`own` 归驻留者（或 Session）所有，`ephemeral` 归 Session 所有，并在该 Session 的智能体被释放、重新绑定或销毁时连同其卷一并销毁。对隔离绑定，该行把租约的辅助连接以 `environment:<agentId>` 注册到 `ctx.remoteHelper`，并在该智能体的预设组合上叠加 `fs-remote-helper`、`subprocess-remote-helper`、`sandbox-remote-helper` 与 `bash-sandbox` shell，它们仅为该智能体隔离，其工具经此连接访问环境。叠加还会隔离一个 `sandboxPolicy`，其 `workspaceRoot` 是环境工作区（模式与 Session 覆盖仍来自宿主策略，宿主读取拒绝被丢弃），以及一个从 Session 远端工作文件夹起步并在配置了位置时将 `cd` 持久记录为 `working-directory/change` `{ cwd, location }` 的 `workingDirectory`（`directory-world`）。宿主挂载了 `terminals` 或 `ptcRuntime` 时，叠加会在同一组隔离提供方之上挂载 `terminal` 与 `terminal-bash`，或经辅助程序启动的 `ptc-runtime-node`，使用其包默认值。释放、重新绑定与智能体释放先移除叠加，再移除连接，最后释放租约。重新绑定到相同分区时保留临时环境，只有绑定真正结束才销毁它。获取失败会记录原因为 `failed` 且可携带 `failure` 的 `environment/changed`。同一智能体的绑定变更逐个执行。子智能体继承父智能体的环境与工作文件夹，fork 保持不变。`/environment` 可显示绑定、绑定为 `own`、`project`、`host`、`ephemeral` 或 `ssh:<alias>`，或释放绑定；回合进行中发起的变更在下一个回合边界生效并记录 `environment/changed`。驻留者章程声明的绑定不能被该命令修改，而首次章程附着会让位于日志中已记录的用户显式设备选择（`source: 'command'`）。该行监听 `orsus-experimental-resident` 的 `resident/charter-attach` 事件，驻留者线程在打开其智能体时发出该事件：该行应用章程的 `environment` 分区、声明认领，并在章程修改后的下一个回合边界重新绑定。本包依赖 `orsus-experimental-resident` 取得分区类型（`CharterEnvironment`）；resident 不依赖本包。`maintain(agent, step)` 把一个步骤排入队列，在下一个轮次边界旧租约释放之后、新租约获取之前运行；`maintenance(agent)` 报告排队的标签和最近的结果；抛出异常的步骤会被记录，但不会阻止重新绑定。`orsus-experimental-tool-environment` 用它执行恢复、GPU 变更和镜像变更。

<a id="understand-the-implementation"></a>
## 理解实现

**存储域。** 记录保存在 `environment` 域（版本 1）的三张表中：`environments`、`environment_leases` 与 `environment_snapshots`。对 `environments` 的每次写入都在单域原子事务中校验 `revision`（比较并交换）。启动时，上次进程遗留的 `active` 租约行会被标记为 `expired`，已持久化的 `running` 环境会回填容量调度器并启动空闲挂起计时器。

**选择与隔离。** `resolve()` 绝不会在隔离提供方不可用时静默回退到 `host`。当 `profile` 缺省或为 `'isolated'` 时，仅探测 `config.providers`（或请求显式指定的列表）。`supportedEgressPostures` 不含所请求姿态的提供方会被跳过并尝试下一个；若因此没有可用提供方，`ENVIRONMENT_PROVIDER_UNAVAILABLE` 带有 `unsupportedPosture`，并写明该姿态和已尝试的提供方。所有非 `host` 镜像引用必须携带小写 `sha256` 或 `sha512` 摘要，未锁定标签会以 `IMAGE_NOT_PINNED` 拒绝。

**租约与容量队列。** 租约按环境引用计数。并发到达的首批租约合并到同一次 `provider.start()` 调用中，不重复占用宿主机容量。最后一个租约释放后启动 `idleSuspendMinutes` 计时器；到期前再次获取租约会取消该计时器。当 `maxRunningEnvironments` 或 `maxTotalMemoryMiB` 饱和时，启动请求进入等待队列，`work` 优先于 `heartbeat`，同优先级按先来先服务排队。单个环境的 `memoryMiB` 超过 `maxTotalMemoryMiB` 时会立即以 `ENVIRONMENT_CAPACITY` 失败。插件卸载时，排队等待者收到 `ENVIRONMENT_CLOSED`，活跃租约过期并关闭连接，在途写入排空后再关闭存储域。

**生命周期串行化。** 同一环境的租约启动、挂起、销毁、快照、恢复与 `updateRecord` 逐个执行。仅当环境运行中或其启动正在进行时才占用容量，因此启动失败或被取消、挂起与销毁都会释放容量。`updateRecord` 在写入前调用提供方可选的 `reconfigure()`，使调度器状态、空闲计时器与提供方规格保持一致；存在活动租约时，`restore()` 以 `ENVIRONMENT_INVALID_STATE` 失败。启动失败会使 `stopped` 或 `suspended` 环境转为 `failed`。

**空闲挂起与销毁。** 服务拥有一个可注入的时钟。无租约的运行中环境在 `idleSuspendMinutes` 后挂起。销毁清扫任务为最早到期的已挂起环境（`suspendedAt`，缺省取 `lastLeaseAt`，再缺省取 `createdAt`，加上 `destroyAfterDays`）布置一个计时器，并拆分为低于 24.8 天计时器上限的步长。配置了 `environment-destroy` 时先创建快照，再在生命周期闸门内重新确认环境仍处于挂起且已到期（期间获批的租约会使其保持运行），然后保留卷销毁，失败后在 `destroyRetryMinutes` 后重试。销毁服务时清除全部计时器。

**恢复批准。** `restore()` 先校验状态、租约、快照与提供方支持，再在生命周期闸门之外触发瀑布事件 `environment/restore-approval`，因此未答复的提问不会阻塞租约。只有 `allowed-once` 才会继续；`rejected`、`cancelled`、`unavailable`、监听器抛错或无应答以及中止都会以 `ENVIRONMENT_RESTORE_NOT_APPROVED` 拒绝。调用提供方前会在闸门内再次校验。

**按需 GUI。** `ensureGui()` 获取内部系统租约，通过为租约连接解析出的启动器启动镜像声明的服务（由 `environment-images` 注册），并等待各服务的 `settleMs`。显示服务最先启动；其余服务在所需服务运行后同时启动。提前退出会以 `ENVIRONMENT_GUI_FAILED` 使启动失败并结束其余服务。`guiIdleStopMinutes` 内没有 `ensureGui()` 或 `touchGui()` 时，服务按相反顺序停止并释放租约，但 `holdGui()` 保持期间不会停止。之后任一服务退出会停止其余服务。插件为每个 `remote-helper` 连接注册一个启动器：通过 helper 的进程请求在 helper 工作区启动各服务，丢弃其输出，并按 `guiProcessGraceMs` 结束它们。解析器按最新注册优先询问；没有解析器服务的连接（`host` 连接）以 `ENVIRONMENT_GUI_UNAVAILABLE` 失败，helper 请求失败则报告 `ENVIRONMENT_GUI_FAILED`。 就绪前退出的服务最多启动 `guiStartAttempts` 次；`browser` 和 `novnc` 仍失败时画面照常启动，运行中退出也不会停止画面。提供者支持时，`openPort(id, port, signal)` 返回通向运行中环境回环端口的字节流。带有 `--user-data-dir` 的服务启动前，`withClearServerNames()` 会在该 Chromium 配置中关闭加密的服务器名称，因为出站代理会拒绝它们；镜像中没有相应策略的环境也因此得到修复。

**配额准入。** `lease()` 默认排队。设置 `admission: 'refuse'` 的持有者会立即以 `ENVIRONMENT_CAPACITY` 失败，其 `capacity` 详情给出受限项（`running-count`、`total-memory`、`single-environment`、`wait-queue` 或 `wait-timeout`）、配置上限与当前用量。

**计量。** 启用 `metering.enabled` 后，每个运行中环境每隔 `intervalSeconds` 以及在挂起或销毁时被采样。CPU 秒数与 GPU 秒数的增量加上当前磁盘用量，通过 `ctx.budget.recordEnvironmentUsage()` 记入所有者的账户（resident 对应 resident，project 对应 project；session 与 human 所有者没有对应的账户类型，不计量）。启动后的第一次采样不计费，进程退出时上次采样之后的用量会丢失。

**生命周期事件。** 每次变更都会触发 Cordis 事件 `environment/lifecycle`（`suspended`、`hold-released`、`resumed`、`destroyed`、`snapshot-created`、`restored`、`restore-refused`、`gui-started`、`gui-stopped`）。该服务没有 Session，因此由绑定插件将其投射为 Session 事件。监听器抛错会被记录，不会使操作失败。

**连接。** 租约连接为 `{ kind: 'host', providers }` 或 `{ kind: 'remote-helper', transport, connection, close() }`，其中 `connection` 是 `@moonweaveai/orsus-remote-helper` 的 `RemoteHelperConnection`（`ready`、`ptcLaunch`、`request()`、`connectStream()`、`dispose()`）。租约结束后发起的调用以 `ENVIRONMENT_LEASE_EXPIRED` 失败；请通过释放租约结束使用。

**所有者卷。** `scope: 'owner'` 的卷由同一所有者的全部环境共享。`provision()` 与 `updateRecord()` 会在其名称后追加一次 `.o-<所有者类型>-<所有者 id 的 SHA-256 前 16 位十六进制>`，因此存储的名称已唯一对应该所有者，两个所有者不会共享同一卷。销毁一个环境时，提供方保留所有者卷；`keepVolumes` 对它不起作用。

**校验与恢复。** 卷名匹配 `[A-Za-z0-9][A-Za-z0-9_.-]*`；挂载路径唯一、为绝对路径且已规范化，并避开 `/`、`/opt/orsus`、`/run/orsus-helper`、`/run/orsus-egress` 及其祖先目录（`/opt`、`/run`）。镜像引用为 `name@sha256:<64 位十六进制>` 或 `name@sha512:<128 位十六进制>`。启动时，上次进程遗留的 `provisioning` 记录转为 `failed`，并带有重启原因 `failureReason`。

**工作区变更。** `listWorkspace()` 通过 `FileSystem` 按广度优先列出工作区文件，受条目数、深度和忽略目录名限制。无法读取目录或达到限制时，列表标记为不完整。`diffWorkspace()` 仅在基线完整时确认创建，在最终列表完整时确认删除。两个列表都包含的文件会按新鲜度和大小比较。`EnvironmentBindings.filesystemOf(agent)` 返回该 Agent 的文件工具使用的文件系统。

**临时环境。** `openEphemeral()` 以 `EPHEMERAL_ACTOR` 的身份创建环境并租用，返回的 `end()` 释放租约并销毁环境且不保留卷；启动失败时，先销毁半建好的环境再报告失败。`ephemeral` 绑定模式使用同一身份，并在拥有该环境的智能体结束时销毁环境；继承该绑定的子智能体从不销毁它。销毁失败会被记录，记录保持未销毁状态。环境提供方注册时，服务会销毁当前进程启动前由 `EPHEMERAL_ACTOR` 创建且尚未销毁的每条记录（不保留卷），因此崩溃或无序关闭在下次启动后不会留下任何残留。

<a id="further-exploration"></a>
## 延伸阅读

- [环境子系统](../../../docs/subsystems/environments.zh.md)——完整生命周期状态机、提供方接口、错误码与容量调度规则。
- [存储域](../../storage/storage-domain/README.zh.md)——支撑 `environment` 域的 schema 校验与单域原子事务。

<a id="model-experience"></a>
## 模型体验

### 环境生命周期服务

#### 模型看到什么

`ctx.environments` 服务层不直接注册提示词文本或工具 schema。`environment-binding` 行增加运行时上下文分区 `environment:facts`：环境 id、提供方、隔离级别、操作系统、工作区、镜像、显示以及出站网络的放行与拒绝域名数，内容取自当前绑定，已记录的 `environment/bound` 与 `environment/changed` 事件记录同一绑定，因此只有智能体持有环境时文本才会提到环境。连接存在限制时（例如只能提供文件访问的 SSH 主机），该分区多一句话说明限制及处理办法。

#### Token 影响

服务本身无直接 token 影响。绑定行会为已绑定智能体的运行时上下文增加三行短文本。

#### KV 缓存影响

这些事实位于运行时上下文快照中，处于缓存前缀之后，因此绑定变更不会使缓存失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **隔离运行时提供方位于独立包中。** 本包提供 `ctx.environments` 服务与内置 `host` 提供方（`isolation: 'same-world'`）；`ssh` 提供方位于 `environment-ssh`，容器与虚拟机提供方（`environment-docker`、`environment-apple-container`）为独立包；它们均通过 `registerProvider()` 注册。
- **具体提供方缺少快照。** `environment-docker`、`environment-apple-container` 与 `environment-ssh` 未实现可选的 `snapshot()` 与 `restore()` 提供方操作，因此在测试替身之外这些调用以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败。
- **尚未挂载启动器解析器。** `ensureGui()` 需要已注册的进程启动器解析器，由宿主侧 `remote-helper` 挂载负责。
- **计量会丢失尾部用量。** 进程在未经过挂起或销毁时停止，上次采样之后的用量不会被记录。
- **尚未包含自动销毁清扫任务。** 每条环境记录已校验并持久化 `destroyAfterDays` 与 `guiIdleStopMinutes`；后台销毁清扫与惰性 GUI 停止定时器归属后续生命周期控制工作包。
- **智能体预设之外的工具仍在宿主上。** 绑定智能体的文件、进程、沙箱、shell、终端与 PTC 工具只有在该智能体的预设组合挂载它们时才运行在环境中，因为绑定会叠加该组合（`agent-preset-registry` 的 `overlay()`）。注册在根上的工具不会被改道。Session 头部的 `cwd` 是环境中不存在的宿主路径，所以绑定的工具按环境内的路径（例如 `/workspace`）解析。宿主的 `working-directory` 仍记录宿主目录，但系统提示为绑定的智能体给出环境目录（该行通过 `orsus-working-directory` 的 `registerAgentDirectory` 注册），环境事实则给出工具使用的工作区。终端与 PTC 行使用包默认值而非宿主设置，因此 PTC 运行时始终每次调用启动一个新进程。
- **临时环境在无序关闭后到下次启动才销毁。** 整个上下文同时卸载时，环境服务可能先于正在结束的智能体关闭，此时销毁失败只被记录；残留的环境在下次启动、其提供方注册时被销毁。
- **设置分区暂无对应的 Host 动作。** 智能体设置分区发送 `setAgentEnvironment`；把它应用到驻留者章程的 Host 处理器不属于本包。
- **尚无 `environment` 模型工具。** 模型从运行时上下文读取环境事实，并通过 `/environment` 修改。
- **`host` 提供方不支持快照。** 对 `host` 环境调用 `snapshot()` 或 `restore()` 会返回 `ENVIRONMENT_UNSUPPORTED_OPERATION`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
