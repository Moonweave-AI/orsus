---
description: "Apple container 环境提供方：在 Apple 芯片的 macOS 26 及以上系统为每个容器运行独立 Linux 虚拟机，并通过 vsock 或 exec-stdio 连接。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-apple-container

[English](README.md) | 中文

## 概述

向 `ctx.environments` 注册 `apple-container` 提供方（`isolation: 'vm'`）。每个容器通过 `container` CLI 在 Apple 芯片的 macOS 26 及以上系统运行于独立的 Linux 微虚拟机中，挂载均为显式声明且绝不默认包含宿主机主目录。环境仅支持离线：每个虚拟机都以 `--network none` 创建，`balanced` 或 `strict` 出站姿态会被拒绝。`connect()` 在可用时返回经 `vsock` 连接的 `remote-helper` 连接，否则回退到 `exec-stdio`，并将数据流置于每个实例私有的 `/run/orsus-helper` 套接字目录中。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

在 Apple 芯片的 macOS 26 及以上系统中，当常驻智能体或隔离工作会话需要通过 `ctx.environments` 获得硬件虚拟化的“每容器一虚拟机”隔离时，选择本包。运行需要已安装 Apple `container` CLI 并启动系统服务（`container system start`），以及在 `/opt/orsus/helper` 内置远端辅助程序的按摘要锁定 Linux `arm64` 镜像。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-environment-apple-container'
  config:
    binaryPath: container
    transport: auto
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `binaryPath` | `'container'` | Apple `container` CLI 的可执行文件名或路径。 |
| `minDarwinMajor` | `25` | `probe()` 接受的最低 Darwin 内核主版本（`25` 对应 macOS 26）。 |
| `transport` | `'auto'` | 连接传输策略：`'auto'` 可用时优先使用 `vsock`，否则回退到 `exec-stdio`；`'vsock'` 或 `'exec-stdio'` 固定单一传输。 |
| `vsockAdminPort` | `5252` | 辅助程序管理 RPC 通道监听的客户机 vsock 端口。 |
| `vsockHandshakeTimeoutMs` | `5000` | 混合 vsock 宿主机套接字握手的超时毫秒数。 |
| `helperPath` | `'/opt/orsus/helper'` | 容器镜像中远端辅助程序入口的 POSIX 绝对路径。 |
| `helperIntegrityPath` | `'/opt/orsus/helper.sha256'` | 未配置 `helperHash` 时镜像内辅助程序 SHA-256 摘要文件的 POSIX 绝对路径。 |
| `helperHash` | 省略 | 可选的宿主机固定小写 64 位 SHA-256 辅助程序摘要；设置时覆盖读取 `helperIntegrityPath`。 |
| `helperLaunch` | `{ kind: 'executable' }` | `{ kind: 'executable' }` 或 `{ kind: 'node-script', node, bootstrapPath?, bootstrapHash? }`。 |
| `workspace` | `'/workspace'` | 容器内默认工作区的 POSIX 绝对路径。 |
| `readOnlyRootfs` | `true` | 以只读方式挂载容器根文件系统，并附加可写 `/tmp` tmpfs。 |
| `volumesDirectory` | `~/.orsus/environments/apple-container/volumes` | 存放各环境持久卷子目录的宿主机根目录；若等于或包含宿主机主目录则拒绝加载。 |
| `socketDirectory` | `'/tmp/orsus-ac-<uid>'` | 存放各环境 `/run/orsus-helper` Unix 套接字挂载的宿主机短路径目录（最多 64 字节）。 |
| `defaultCpus`、`defaultMemoryMiB` | `2`、`1024` | 提供方配置中经校验的资源默认值。 |
| `commandTimeoutMs`、`stopTimeoutSeconds`、`killGraceMs`、`maxOutputBytes` | `30000`、`10`、`3000`、`1048576` | 控制 CLI 超时、优雅停止秒数、`SIGTERM` 到 `SIGKILL` 的宽限时间与单流输出上限。 |
| `requestTimeoutMs`、`maxFrameBytes`、`maxPending`、`leaseMs` | `30000`、`67108864`、`128`、`30000` | 远端辅助程序 RPC 超时、帧大小上限、并发上限与心跳租约窗口。 |

由于本插件注入 `environments`，请先挂载 `@moonweaveai/orsus-experimental-environment`。未知键、格式错误的路径或哈希、未成对的引导字段、宿主机主目录挂载、越界超时以及超过 64 字节的 `socketDirectory` 均会在注册前于加载阶段报错。

### 创建与连接

此示例要求 Apple 的 `container` 运行时可解析[镜像目录](../environment-images/README.zh.md)选中的 GUI 摘要。此运行时与桌面应用托管的 Docker 引擎使用不同的镜像存储。需要联网或自动导入随附 GUI 归档时，请使用 [Docker 提供方](../environment-docker/README.zh.md)。

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'

declare const ctx: Context
declare const owner: EnvironmentOwner
declare const actor: EnvironmentActor
declare const holder: EnvironmentLeaseHolder

async function run(): Promise<void> {
  const spec = await ctx.environments.resolve({
    provider: 'apple-container',
    desktopProfile: 'gui',
    network: { posture: 'disabled' },
    volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
  })
  const record = await ctx.environments.provision(spec, owner, actor)
  const lease = await ctx.environments.lease(record.id, holder)
  const connection = lease.connection // { kind: 'remote-helper', transport: 'vsock' | 'exec-stdio', connection, close() }
  await lease.release()
}
```

<a id="understand-the-implementation"></a>
## 理解实现

**探测。** `probe()` 检查 `platform === 'darwin'`、`arch === 'arm64'`、Darwin 内核主版本 >= `minDarwinMajor`、`container --version` 与 `container system status`。任一条件不满足都会返回 `available: false` 及可操作原因，绝不回退到 `host`。

**控制与隔离。** `create()` 在 `volumesDirectory` 下分配每个实例私有（`0o700`）的套接字目录与显式卷目录，确认无符号链接且不是宿主机主目录，随后不经 shell 直接调用 `container create`，并传入已清除凭据的环境变量（移除 `*KEY*`、`*SECRET*`、`*TOKEN*`、`*PASSWORD*`）。每个派生的 CLI 子进程均受跟踪，在取消、超时或释放时经 `SIGTERM` 与 `killGraceMs` 后的 `SIGKILL` 等待退出静默。`remove()` 删除容器虚拟机及其套接字目录，并仅在 `keepVolumes` 为 `false` 时删除卷目录。

**传输选择。** `connect()` 将并发调用合并为一条由实例拥有的辅助程序握手。在 `transport: 'auto'` 下，提供方查询可选的 `vsockDialerFactory` 或解析 `container inspect <id>` 中的混合 vsock 套接字路径以打开 `VsockTransport`；当 vsock 不可用或就绪前失败时，释放失败尝试并改用基于 `container exec -i` 与绑定挂载 `/run/orsus-helper` 目录的 `ExecStdioTransport`。就绪前依据配置的 `helperHash` 或从 `helperIntegrityPath` 读取的 SHA-256 校验辅助程序制品摘要。

**用量统计与重启。** `stats()` 从 `container stats --no-stream --format json` 读取机器可读 JSON，若不可用则回退到 `container inspect`。持久化记录在插件重载时恢复跟踪，运行中的容器在下一次 `connect()` 时重新建立连接。

<a id="further-exploration"></a>
## 延伸阅读

- [环境包](../environment/README.zh.md)：`ctx.environments` 服务、租约与宿主机容量限制。
- [环境镜像包](../environment-images/README.zh.md)：内置 `/opt/orsus/helper` 的按摘要锁定 `env-core` 与 `env-gui` 配方。
- [远端辅助程序包](../../ssh/remote-helper/README.zh.md)：`ExecStdioTransport`、`VsockTransport`、`hybridVsockDialer` 与 TLS-PSK 流认证。
- [环境子系统](../../../docs/subsystems/environments.zh.md)：生命周期状态机与提供方接口。

<a id="model-experience"></a>
## 模型体验

### Apple container 环境提供方

#### 模型看到什么

`apple-container` 提供方不注册提示文本或工具模式。挂载在已绑定 Apple container 环境之上的工具保持其既有名称与模式不变。

#### Token 影响

无直接 token 影响。

#### KV 缓存影响

本包不追加或修改任何模型可见消息，因此既有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **所有者本机验收等待安装 Apple `container`（D3）。** 单元测试与隔离探测测试通过伪 CLI 运行器在所有宿主机上运行；真实虚拟机的所有者本机预期测试在 Apple 芯片 macOS 26 及以上系统安装并启动 Apple `container` 之前自动跳过。
- **仅支持离线。** 本提供方没有出站接缝（无转发代理、DNS 转发器、凭据网关或污染切换），因此每个虚拟机都以 `--network none` 创建。规格的出站姿态为 `balanced` 或 `strict` 时，`create()` 与 `reconfigure()` 以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败；本提供方声明 `supportedEgressPostures: ['disabled']`，因此 `ctx.environments.resolve()` 对这些姿态会跳过它并尝试下一个列出的提供方（在默认 `providers: [apple-container, docker]` 与 `defaultEgressPosture: balanced` 下选用 Docker）。需要联网的环境请使用 Docker 提供方。
- **不支持 GPU 直通。** Apple container Linux 微虚拟机不暴露宿主机 GPU；请求 `resources.gpus > 0` 的创建或重配会以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败。
- **所有者卷不共享。** `scope: 'owner'` 的卷从实例自己的卷目录挂载，因此每个环境各有一份；只有 `environment-docker` 共享它。
- **不支持虚拟机快照或在线暂停。** 未实现 `snapshot()`、`restore()` 与 `pause()`；空闲挂起会停止容器虚拟机同时保留持久卷，`snapshot()` 与 `restore()` 以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败。
- **断开的辅助程序会话不会自动重连。** `RemoteHelperClient` 不会重连，因此辅助程序崩溃或虚拟机重启后请求会持续失败，直到环境被挂起并重新租用。
- **原生 XPC 控制桥延后。** 当前控制层调用 `container` CLI 的机器可读命令；进程内 XPC 或 Virtualization.framework vsock 拨号器可通过 `vsockDialerFactory` 接入，无需修改提供方接口。
- **智能体绑定预设行另行交付。** 将 `fs-remote-helper`、`subprocess-remote-helper` 与 `sandbox-remote-helper` 挂载到租用连接的预设行由 `environment-binding` 工作包交付。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
