---
description: "SSH 环境提供方：通过现有 SSH 辅助程序，将已配置的 SSH 别名绑定为持久远端环境。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-ssh

[English](README.md) | 中文

## 概述

向 `ctx.environments` 注册 `ssh` 提供方（`isolation: 'remote'`）。每个已配置的 SSH 别名成为一条持久环境记录，其 `connect()` 返回传输为 `ssh` 的 `remote-helper` 连接，每个运行中的环境由一个 `@moonweaveai/dsh-ssh` 辅助程序会话支撑，并以 `@moonweaveai/dsh-remote-helper` 的 `RemoteHelperConnection` 形式提供。挂起、停止与销毁都会释放该会话，使辅助程序清理其管理的远端范围；远端主机、其文件以及这些范围之外的进程从不被创建、删除或停止。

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

当智能体或工作会话需要一台可达的 POSIX 主机（例如 GPU 服务器或构建机）作为其持久计算机，并通过与容器提供方相同的 `ctx.environments` 租约使用它时，选择本包。主机需要 `@moonweaveai/dsh-ssh` 已部署的版本匹配辅助程序制品，且 SSH 别名需要在本地 OpenSSH 配置中具备可用的非交互认证与 known-host 条目。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-environment-ssh'
  config:
    aliases:
      gpu-box:
        launch:
          kind: executable
        helper: /opt/cantilune/helper
        helperHash: '<64 lowercase hex characters>'
        workspace: /srv/work
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `aliases` | 必填 | OpenSSH 主机别名到其辅助程序坐标的映射。至少一个别名；名称以字母或数字开头，仅含字母、数字、`_`、`.` 与 `-`。 |
| `aliases.<alias>.launch` | 必填 | `{ kind: executable }` 或 `{ kind: node-script, node, bootstrapPath?, bootstrapHash? }`，使用远端绝对路径，且引导路径与哈希成对出现。 |
| `aliases.<alias>.helper` | 必填 | 已安装辅助程序入口的远端绝对路径。 |
| `aliases.<alias>.helperHash` | 必填 | 该辅助程序的小写 SHA-256；摘要不同则拒绝连接。 |
| `aliases.<alias>.workspace` | 必填 | 远端默认工作区绝对路径，作为环境的工作区路径上报。 |
| `aliases.<alias>.requestTimeoutMs`、`maxFrameBytes`、`maxPending`、`leaseMs` | `@moonweaveai/dsh-ssh` 默认值 | 原样传给 SSH 连接。 |

本插件需要 `environments` 服务，因此请先挂载 `@moonweaveai/dsh-experimental-environment`。未知键（包括别名及其 `launch` 内部）、空别名映射、无效别名、相对路径、格式错误的哈希、越界的超时与帧限制以及未成对的引导字段在加载时失败。将 `ssh` 加入环境插件的 `providers` 列表，`resolve()` 才会选择它。

### 绑定别名

环境通过其镜像引用指明别名。`sshImageRef(alias)` 构造摘要锁定的引用 `ssh/<alias>@sha256:0…0`；全零摘要满足服务的锁定规则，因为 SSH 主机没有 OCI 镜像。

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/dsh-experimental-environment'
import { sshImageRef } from '@moonweaveai/dsh-experimental-environment-ssh'

declare const ctx: Context
declare const owner: EnvironmentOwner, actor: EnvironmentActor, holder: EnvironmentLeaseHolder

const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef('gpu-box') })
const record = await ctx.environments.provision(spec, owner, actor)
const lease = await ctx.environments.lease(record.id, holder)
const connection = lease.connection // { kind: 'remote-helper', transport: 'ssh', connection, close() }
```

`connection.connection.request(method, params, zodResult, signal?)` 发送一次辅助程序 RPC，并返回按调用方 `zod` schema 解析后的响应；辅助程序失败以 `@moonweaveai/dsh-remote-helper` 抛出的 `RemoteOperationError` 到达调用方。`provision()` 对未指向任何已配置别名的镜像返回 `ENVIRONMENT_INPUT_INVALID`。

<a id="understand-the-implementation"></a>
## 理解实现

**生命周期。** `create()` 记录别名及其工作区，不联系主机。由首个租约触发的 `start()` 为每个环境打开一条已校验的辅助程序链路；主机不可达或辅助程序摘要不符时，租约以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败，服务会将该环境记为 `failed`。同一环境的所有连接句柄共享该链路。`stop()`、`pause()`（空闲挂起）与 `remove()` 关闭句柄并释放链路；下一次租约重新打开新链路。与打开过程竞争的 stop 会取消该打开，等待中的 `start()` 或 `connect()` 以 `ENVIRONMENT_INVALID_STATE` 失败；调用方自己的 `signal` 只会让该调用方停止等待，不会取消其他调用方共享的打开。

**链路所有权。** 每条链路在私有 Cordis 上下文中拥有一个 `SshConnection`，因此任意数量的别名可共存，而不占用 Host 的 `ctx.ssh` 槽位。提供方拥有它打开的每条链路，并在插件释放时一并释放；记录保持持久。进程重启前持久为 `running` 的环境会在下一次 `connect()` 时重新连接。

**探测。** `probe()` 在 Linux 与 macOS 客户端（`@moonweaveai/dsh-ssh` 支持的平台）上报告 `available`，不联系任何主机。可达性由 `start()` 检查。

**用量统计。** `stats()` 在运行时报告规格中分配的内存与零 CPU 秒；不采样远端主机的真实用量。

<a id="further-exploration"></a>
## 延伸阅读

- [环境包](../environment/README.zh.md)：`ctx.environments` 服务、租约与宿主机容量限制。
- [SSH 包](../../ssh/ssh/README.zh.md)：此处复用的辅助程序协议、流安全与连接行为。
- [环境子系统](../../../docs/subsystems/environments.zh.md)：生命周期状态机与提供方接口。

<a id="model-experience"></a>
## 模型体验

### SSH 环境提供方

#### 模型看到什么

`ssh` 提供方不注册提示文本或工具模式。挂载在已绑定环境之上的工具保持其名称与模式不变。

#### Token 影响

无直接 token 影响。

#### KV 缓存影响

本包不追加或修改任何模型可见消息，因此既有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **别名由镜像引用携带。** `EnvironmentSpec` 没有提供方专属字段，因此 `ssh/<alias>@sha256:0…0` 引用即绑定本身。增加专用规格字段需要修改 `environment` 包。
- **丢失的 SSH 会话不会被修复。** `@moonweaveai/dsh-ssh` 连接不会重连，因此会话断开后请求持续失败，直到环境被挂起并重新租用。首次启动失败的环境为 `failed`，需用新记录重新绑定。
- **无快照、卷或隔离。** `snapshot()` 与 `restore()` 以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败，`keepVolumes` 无意义，出站 `network` 姿态仅被记录，不在远端主机上强制执行。
- **尚未挂载绑定。** 在此连接之上挂载文件系统、子进程与沙箱提供方的 `environment-binding` 预设行，随后续工作包交付。
- **每个环境一个辅助程序会话。** 绑定到同一别名的两个环境会打开两个 SSH 会话。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
