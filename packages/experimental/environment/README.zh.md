---
description: "持久、隔离的智能体环境、内置 host 提供方、引用计数租约与宿主机容量限制。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment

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
- name: '@moonweaveai/dsh-experimental-environment'
  config:
    providers:
      - apple-container
      - docker
    idleSuspendMinutes: 30
    destroyAfterDays: 30
    maxRunningEnvironments: 8
    maxTotalMemoryMiB: 12288
    leaseWaitSeconds: 120
    guiIdleStopMinutes: 10
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providers` | `['apple-container', 'docker']` | 面向隔离请求（常驻智能体）按优先级探测的提供方列表；绝不静默回退到 `host`。 |
| `sessionProviders` | `['host']` | 当请求指定 `profile: 'session'` 时按优先级探测的提供方列表。 |
| `idleSuspendMinutes` | `30` | 运行中的环境在活跃租约归零后等待自动空闲挂起的分钟数。 |
| `destroyAfterDays` | `30` | 空闲环境在具备销毁资格前保留的天数（保留持久卷）。 |
| `maxRunningEnvironments` | `8` | 宿主机级并发运行或启动中环境的上限数量。 |
| `maxTotalMemoryMiB` | `12288` | 宿主机级所有运行或启动中环境的内存分配总上限（MiB）。 |
| `leaseWaitSeconds` | `120` | 排队租约等待宿主机容量的最长秒数；超时后以 `ENVIRONMENT_CAPACITY` 失败。 |
| `guiIdleStopMinutes` | `10` | 环境内惰性显示、VNC 与浏览器栈空闲后自动停止的分钟数。 |
| `defaultImage` | 缺省 | 可选的摘要锁定 OCI 镜像引用，由 `resolve()` 为非 `host` 提供方补全；未锁定摘要的标签会在加载时以 `IMAGE_NOT_PINNED` 失败。 |
| `defaultCpus` | `2` | `resolve()` 补全的默认虚拟 CPU 数。 |
| `defaultMemoryMiB` | `1024` | `resolve()` 补全的默认内存分配（MiB）。 |
| `defaultGpus` | `0` | `resolve()` 补全的默认 GPU 数。 |
| `defaultEgressPosture` | `'balanced'` | `resolve()` 为非 `host` 提供方补全的默认出站网络策略（`host` 为 `'disabled'`）。 |

本插件依赖 `storageDomain`。未知配置键、重复或空白提供方名称、越界限额、值为 `null` 的 `defaultImage` 及未锁定摘要的 `defaultImage` 均在加载阶段失败。

### 使用服务

`ctx.environments` 暴露 `EnvironmentService` 接口：

| 方法 | 用途 |
|---|---|
| `resolve(request, signal?)` | 按配置顺序探测候选提供方，选择首个响应者，校验摘要锁定，并返回冻结的 `EnvironmentSpec`。无提供方响应时抛出携带所有探测结果的 `ENVIRONMENT_PROVIDER_UNAVAILABLE`。 |
| `provision(spec, owner, actor, signal?)` | 写入 `provisioning` 记录，调用提供方分配实例，并通过比较并交换转换到 `stopped`（创建失败时转入 `failed`）。 |
| `lease(id, holder, signal?)` | 获取引用计数的 `EnvironmentLease`。首个租约在宿主机容量限制下启动或恢复环境；排队租约按 `work` 优先于 `heartbeat` 调度，超时 `leaseWaitSeconds` 后失败。 |
| `snapshot(id, label, actor, signal?)` | 通过提供方创建快照并将 `EnvironmentSnapshotRecord` 持久化到 `environment_snapshots`。 |
| `restore(id, snapshot, actor, signal?)` | 通过提供方将环境恢复到已保存快照并递增 `revision`。 |
| `suspend(id, options?)` | 挂起运行中的环境（优先调用 `pause()`，缺省时回退到 `stop()`），释放容量槽位并唤醒排队租约。存在活跃租约时默认拒绝，除非传入 `force: true`。 |
| `destroy(id, actor, { keepVolumes }, signal?)` | 取消排队等待者、使活跃租约过期、停止并移除提供方实例，并将记录标记为 `destroyed`。 |
| `updateRecord(id, expectedRevision, patch)` | 基于 `revision` 执行比较并交换以更新可变规格字段；遇到并发修改时抛出 `ENVIRONMENT_CONFLICT`。环境运行期间修改 `image`、`volumes` 或 `resources` 会以 `ENVIRONMENT_INVALID_STATE` 失败；`resources.memoryMiB` 超过 `maxTotalMemoryMiB` 会以 `ENVIRONMENT_CAPACITY` 失败。 |
| `get(id)` / `list(filter?)` | 按 id 读取单条记录，或按 `owner`、`ownerKind`、`provider`、`state` 筛选列表。 |
| `getSnapshot(id)` / `listSnapshots(environmentId)` | 读取单个快照或列出指定环境的全部快照。 |
| `listLeases(environmentId?)` / `activeLeaseCount(id)` | 列出持久租约行或读取进程内活跃租约引用计数。 |
| `stats(id, signal?)` | 从所属提供方读取实时 CPU、内存、磁盘与 GPU 用量统计。 |
| `registerProvider(provider)` / `listProviders()` | 按 `kind` 注册 `EnvironmentProvider`（返回幂等注销函数），或列出已注册提供方类型。 |

### 绑定智能体

`environment-binding` 行（`@moonweaveai/dsh-experimental-environment/binding`）提供 `ctx.environmentBindings`。其 `mode` 为 `own`、`project`、`host`（默认）、`ephemeral` 或 `none`。未显式绑定的智能体在创建时租用一个环境，并记录 `environment/bound`。`host` 共享宿主世界的同一条记录，`project` 按项目共享，`own` 归驻留者（或 Session）所有，`ephemeral` 归 Session 所有。子智能体继承父智能体的环境，fork 保持不变。`/environment` 可显示绑定、绑定为 `own`、`project`、`host` 或 `ephemeral`，或释放绑定；回合进行中发起的变更在下一个回合边界生效并记录 `environment/changed`。驻留者章程声明的绑定不能被该命令修改。

<a id="understand-the-implementation"></a>
## 理解实现

**存储域。** 记录保存在 `environment` 域（版本 1）的三张表中：`environments`、`environment_leases` 与 `environment_snapshots`。对 `environments` 的每次写入都在单域原子事务中校验 `revision`（比较并交换）。启动时，上次进程遗留的 `active` 租约行会被标记为 `expired`，已持久化的 `running` 环境会回填容量调度器并启动空闲挂起计时器。

**选择与隔离。** `resolve()` 绝不会在隔离提供方不可用时静默回退到 `host`。当 `profile` 缺省或为 `'isolated'` 时，仅探测 `config.providers`（或请求显式指定的列表）。所有非 `host` 镜像引用必须携带小写 `sha256` 或 `sha512` 摘要，未锁定标签会以 `IMAGE_NOT_PINNED` 拒绝。

**租约与容量队列。** 租约按环境引用计数。并发到达的首批租约合并到同一次 `provider.start()` 调用中，不重复占用宿主机容量。最后一个租约释放后启动 `idleSuspendMinutes` 计时器；到期前再次获取租约会取消该计时器。当 `maxRunningEnvironments` 或 `maxTotalMemoryMiB` 饱和时，启动请求进入等待队列，`work` 优先于 `heartbeat`，同优先级按先来先服务排队。单个环境的 `memoryMiB` 超过 `maxTotalMemoryMiB` 时会立即以 `ENVIRONMENT_CAPACITY` 失败。插件卸载时，排队等待者收到 `ENVIRONMENT_CLOSED`，活跃租约过期并关闭连接，在途写入排空后再关闭存储域。

**生命周期串行化。** 同一环境的租约启动、挂起、销毁、快照、恢复与 `updateRecord` 逐个执行。仅当环境运行中或其启动正在进行时才占用容量，因此启动失败或被取消、挂起与销毁都会释放容量。`updateRecord` 在写入前调用提供方可选的 `reconfigure()`，使调度器状态、空闲计时器与提供方规格保持一致；存在活动租约时，`restore()` 以 `ENVIRONMENT_INVALID_STATE` 失败。启动失败会使 `stopped` 或 `suspended` 环境转为 `failed`。

**连接。** 租约连接为 `{ kind: 'host', providers }` 或 `{ kind: 'remote-helper', transport, connection, close() }`，其中 `connection` 是 `@moonweaveai/dsh-remote-helper` 的 `RemoteHelperConnection`（`ready`、`ptcLaunch`、`request()`、`connectStream()`、`dispose()`）。租约结束后发起的调用以 `ENVIRONMENT_LEASE_EXPIRED` 失败；请通过释放租约结束使用。

**校验与恢复。** 卷名匹配 `[A-Za-z0-9][A-Za-z0-9_.-]*`；挂载路径唯一、为绝对路径且已规范化，并避开 `/`、`/opt/cantilune` 与 `/run/cantilune-helper`。镜像引用为 `name@sha256:<64 位十六进制>` 或 `name@sha512:<128 位十六进制>`。启动时，上次进程遗留的 `provisioning` 记录转为 `failed`，并带有重启原因 `failureReason`。

<a id="further-exploration"></a>
## 延伸阅读

- [环境子系统](../../../docs/subsystems/environments.zh.md)——完整生命周期状态机、提供方接口、错误码与容量调度规则。
- [存储域](../../storage/storage-domain/README.zh.md)——支撑 `environment` 域的 schema 校验与单域原子事务。

<a id="model-experience"></a>
## 模型体验

### 环境生命周期服务

#### 模型看到什么

`ctx.environments` 服务层不直接注册提示词文本或工具 schema。`environment-binding` 行增加运行时上下文分区 `environment:facts`：环境 id、提供方、隔离级别、操作系统、工作区、镜像、显示以及出站网络的放行与拒绝域名数，内容由已记录的 `environment/bound` 事件重建。

#### Token 影响

服务本身无直接 token 影响。绑定行会为已绑定智能体的运行时上下文增加三行短文本。

#### KV 缓存影响

这些事实位于运行时上下文快照中，处于缓存前缀之后，因此绑定变更不会使缓存失效。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **隔离运行时提供方位于独立包中。** 本包提供 `ctx.environments` 服务与内置 `host` 提供方（`isolation: 'same-world'`）；`ssh` 提供方位于 `environment-ssh`，容器与虚拟机提供方（`environment-docker`、`environment-apple-container`）为独立包；它们均通过 `registerProvider()` 注册。
- **尚未包含自动销毁清扫任务。** 每条环境记录已校验并持久化 `destroyAfterDays` 与 `guiIdleStopMinutes`；后台销毁清扫与惰性 GUI 停止定时器归属后续生命周期控制工作包。
- **`environment-binding` 行不负责按智能体挂载提供方。** 该行把租到的连接以 `environment:<agentId>` 注册到 `ctx.remoteHelper`，shell、fs、终端等提供方行由部署组合负责。按智能体隔离这些提供方需要 `agent-preset-registry` 中的隔离组，已计划为后续工作包。
- **临时环境的销毁归属 Session 结束。** `ephemeral` 模式创建归 Session 所有的环境；Session 结束时销毁它随 Session 生命周期工作包（S1-9）交付，在此之前记录保留。
- **设置分区暂无对应的 Host 动作。** 智能体设置分区发送 `setAgentEnvironment`；把它应用到驻留者章程的 Host 处理器不属于本包。
- **尚无 `environment` 模型工具。** 模型从运行时上下文读取环境事实，并通过 `/environment` 修改。
- **`host` 提供方不支持快照。** 对 `host` 环境调用 `snapshot()` 或 `restore()` 会返回 `ENVIRONMENT_UNSUPPORTED_OPERATION`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
