---
description: "SSH 环境提供方：通过现有 SSH 辅助程序，将已配置的 SSH 别名绑定为持久远端环境。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-ssh

[English](README.md) | 中文

## 概述

向 `ctx.environments` 注册 `ssh` 提供方（`isolation: 'remote'`）。每个已配置的 SSH 别名成为一条持久环境记录，其 `connect()` 返回传输为 `ssh` 的 `remote-helper` 连接，每个运行中的环境由一个 `@moonweaveai/orsus-ssh` 辅助程序会话支撑，并以 `@moonweaveai/orsus-remote-helper` 的 `RemoteHelperConnection` 形式提供。挂起、停止与销毁都会释放该会话，使辅助程序清理其管理的远端范围；远端主机、其文件以及这些范围之外的进程从不被创建、删除或停止。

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

当智能体或工作会话需要一台可达的 POSIX 主机（例如 GPU 服务器或构建机）作为其持久计算机，并通过与容器提供方相同的 `ctx.environments` 租约使用它时，选择本包。静态别名需要预装辅助程序。使用 `aliases: []` 时，可导入具体的 OpenSSH 别名或保存配置。对本机未知的服务器，`testConnection` 在 `hostKey` 中返回密钥类型和 SHA-256 指纹；请与服务器管理员核对后，将其作为 `trustFingerprint` 传回，密钥即写入 OpenSSH 的 known_hosts。以 `remember: false` 保存的密码或口令只保留在内存中，直到主机进程结束；不重新提交秘密而只修改 `remember`，会把已保存的秘密在内存与凭据保管库之间转移。认证可用 SSH 代理、本地私钥路径及所需口令，或密码。修改主机、端口、用户或认证方式会清除继承的凭据。先测试连接，浏览并选定远端工作区绝对路径，再绑定会话。首次租用时会部署辅助程序；主机上没有 Node.js 时，先把固定版本的 Node.js（保存在本机 `$ORSUS_HOME` 下）带过去。`listProfiles()` 在 `setup` 中报告当前步骤，`cancelConnection()` 可取消，`limit` 说明主机只能访问文件的原因。运行命令还需要 SSH 流转发，探测成功并不能确认命令可执行。已保存的密码或口令只属于一个配置及其用户、主机、端口和密钥文件，改动其中任何一项都需要重新输入。调用方从不指定凭据库条目：带 `credentialRef` 的请求会以 `ssh-profiles/secret-reference-refused` 拒绝。

挂载存储时，Host 会从 `$ORSUS_HOME/ssh-profiles.json` 导入缺失的配置，保留数据库中已有的同 ID 记录，写入成功后归档 JSON 文件。设置 `profilesJsonPath` 可单独使用指定 JSON 文件。过期的探测结果不会恢复已删除的配置或将已修改的配置标为健康。

`removeHost` 删除已保存的主机、关闭其连接并忘记密码；OpenSSH 配置文件中列出的主机则改为隐藏，配置文件从不改动，`restoreHost` 可让它重新显示。`renameHost` 设置显示名称。服务器、端口、用户、跳板机和密钥都相同的第二个条目会被拒绝，`github.com` 等代码托管服务不会被列出。`checkHosts` 每次并行拨号四台已保存的主机，不做登录。释放后的连接保持 `idleConnectionSeconds` 秒，再次使用该主机无需重新登录；编辑或移除主机会关闭它。移除或隐藏主机也会销毁它的环境记录，因此任何列表都不再显示它；当某个对话或智能体正持有其中一条记录时，移除会以 `ssh-profiles/in-use` 被拒绝。单独登录的检查或文件夹列表会先给登录 60 秒，之后才开始计算步骤时限；列出已保存主机的文件夹时使用它的共享会话。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-environment-ssh'
  config:
    aliases:
      gpu-box:
        launch:
          kind: executable
        helper: /opt/orsus/helper
        helperHash: '<64 lowercase hex characters>'
        workspace: /srv/work
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `aliases` | 可选 | 静态 OpenSSH 主机别名，使用动态配置时可为空列表。设备选择器仅在没有已保存配置时通过 `importSshConfig({ alias })` 导入所选别名。名称以字母或数字开头，仅含字母、数字、`_`、`.` 与 `-`。 |
| `knownHostsFile` | OpenSSH 默认值 | 部署方指定的 known_hosts 文件绝对路径。仅允许直连并严格校验，忽略本地 SSH 配置，禁用 ProxyJump。`knownHostFingerprint` 仅供展示。 |
| `sshConfigPath` | `~/.ssh/config` | 导入别名时读取的文件。 |
| `idleConnectionSeconds` | `300` | 释放后的连接为下次使用保持打开的秒数；`0` 表示立即关闭。默认 300。 |
| `overlayCacheTtlMs` | `30000` | 已发现的 Tailscale 与 ZeroTier overlay 节点在内存中保持新鲜的毫秒数，过期后在后台刷新；`0` 禁用 overlay 节点发现。 |
| `overlayTimeoutMs` | `3000` | 后台读取本地 Tailscale 或 ZeroTier CLI 状态时的单次超时毫秒数。 |
| `aliases.<alias>.launch` | 必填 | `{ kind: executable }` 或 `{ kind: node-script, node, bootstrapPath?, bootstrapHash? }`，使用远端绝对路径，且引导路径与哈希成对出现。 |
| `aliases.<alias>.helper` | 必填 | 已安装辅助程序入口的远端绝对路径。 |
| `aliases.<alias>.helperHash` | 必填 | 该辅助程序的小写 SHA-256；摘要不同则拒绝连接。 |
| `aliases.<alias>.workspace` | 必填 | 远端默认工作区绝对路径，作为环境的工作区路径上报。 |
| `aliases.<alias>.requestTimeoutMs`、`maxFrameBytes`、`maxPending`、`leaseMs` | `@moonweaveai/orsus-ssh` 默认值 | 原样传给 SSH 连接。 |
| `aliases.<alias>.gpus` | `0` | 主机向绑定到该别名的环境提供的 GPU 数量，0 到 1024 的整数。环境在 `resources.gpus` 中至多请求这么多；`create()` 与 `reconfigure()` 对更多的请求以 `ENVIRONMENT_INPUT_INVALID` 拒绝。主机的 GPU 由绑定到该别名的所有环境共享。 |

本插件需要 `environments` 服务，因此请先挂载 `@moonweaveai/orsus-experimental-environment`。未知键（包括别名及其 `launch` 内部）、重复或无效的别名、相对路径、格式错误的哈希、越界的超时与帧限制以及未成对的引导字段在加载时失败。会话绑定需在 `sessionProviders` 中加入 `ssh`，通用环境配置则使用 `providers`。

### 绑定别名

环境通过其镜像引用指明别名。`sshImageRef(alias)` 构造摘要锁定的引用 `ssh/<alias>@sha256:0…0`；全零摘要满足服务的锁定规则，因为 SSH 主机没有 OCI 镜像。

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import { sshImageRef } from '@moonweaveai/orsus-experimental-environment-ssh'

declare const ctx: Context
declare const owner: EnvironmentOwner, actor: EnvironmentActor, holder: EnvironmentLeaseHolder

const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef('gpu-box') })
const record = await ctx.environments.provision(spec, owner, actor)
const lease = await ctx.environments.lease(record.id, holder)
const connection = lease.connection // { kind: 'remote-helper', transport: 'ssh', connection, close() }
```

`connection.connection.request(method, params, zodResult, signal?)` 发送一次辅助程序 RPC，并返回按调用方 `zod` schema 解析后的响应；辅助程序失败以 `@moonweaveai/orsus-remote-helper` 抛出的 `RemoteOperationError` 到达调用方。`provision()` 对未指向任何已配置别名的镜像返回 `ENVIRONMENT_INPUT_INVALID`。

**GPU 主机与集群。** 指向 GPU 服务器的别名声明其 `gpus` 供给，其上的环境请求不超过该值的数量；该数量是工作的上限，不是预留也不是设备过滤，设备由智能体所运行的命令自行选择（`CUDA_VISIBLE_DEVICES`）。指向集群调度器（Ray、Nomad、Slurm）头节点的别名把 `gpus` 保持为 0 或节点自身持有的数量，并用调度器自己的命令提交集群工作，例如 `ray job submit --no-wait`；GPU 工作由调度器安排。在环境中以后台任务启动的命令，在智能体的环境租约持续期间保持运行，智能体的绑定在其整个生命周期内持有租约，因此之后的轮次可用 `job_output` 收取其输出。释放最后一个租约后，环境在 `idleSuspendMinutes` 之后挂起，并结束其在主机上仍在运行的任务。

配置档案服务的 `listConfigHosts()` 返回用户 SSH 配置中的主机名，展开 `Include` 并按文件元数据缓存解析结果。`listProfiles()` 直接基于已存配置与内存缓存的 overlay 发现结果立即返回，过期时在后台刷新并通过 `follow()` 推送变更通知。从 SSH 配置文件导入的配置按别名连接，因此系统自带的 OpenSSH 客户端会应用整个主机条目，并使用本人的代理与 known_hosts；设置了 `sshConfigPath` 时改读该文件。条目中的端口转发与 `RemoteCommand` 不会使用。修改此类配置的主机、端口、用户、密钥或跳板机后，它变为手动配置。会话绑定失败时返回 `ssh-profiles/connect-failed`，并附带 SSH 客户端的原文。每次变化还会在根总线上发出 `ssh-profiles/changed` 事件，包含 `kind`（变化内容），以及仅涉及单台主机时的 `profileId` 或 `alias`。

<a id="understand-the-implementation"></a>
## 理解实现

**生命周期。** `create()` 记录别名及其工作区，不联系主机。由首个租约触发的 `start()` 为每个环境打开一条已校验的辅助程序链路；主机不可达或辅助程序摘要不符时，租约以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败，服务会将该环境记为 `failed`。同一环境的所有连接句柄共享该链路。`stop()`、`pause()`（空闲挂起）与 `remove()` 关闭句柄并释放链路；下一次租约重新打开新链路。与打开过程竞争的 stop 会取消该打开，等待中的 `start()` 或 `connect()` 以 `ENVIRONMENT_INVALID_STATE` 失败；调用方自己的 `signal` 只会让该调用方停止等待，不会取消其他调用方共享的打开。

**链路所有权。** 每条链路在私有 Cordis 上下文中拥有一个 `SshConnection`，因此任意数量的别名可共存，而不占用 Host 的 `ctx.ssh` 槽位。提供方拥有它打开的每条链路，并在插件释放时一并释放；记录保持持久。进程重启前持久为 `running` 的环境会在下一次 `connect()` 时重新连接。

**探测。** `probe()` 在 Linux、macOS 与 Windows 客户端（`@moonweaveai/orsus-ssh` 支持的平台）上报告 `available`，不联系任何主机。可达性由 `start()` 检查。

**用量统计。** `stats()` 在运行时报告规格中分配的内存与零 CPU 秒；不采样远端主机的真实用量。带 GPU 的环境还会报告 `gpuSeconds`，即请求的 GPU 数量乘以自启动以来的秒数（对持久为运行中的记录，自进程重启起算），环境服务将其计为 GPU 时间。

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
- **重连绝不重放不可逆操作。** 动态配置默认启用控制链路 `autoReconnect: true`，但传输断开时的在途请求直接失败，绝不自动重放。每次重新握手都会重新校验 `helperHash`。重试耗尽后，下次调用 `connect()` 会建立新链路。
- **无快照、卷或隔离。** `snapshot()` 与 `restore()` 以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败，`keepVolumes` 无意义，出站 `network` 姿态仅被记录，不在远端主机上强制执行。
- **动态配置默认严格校验主机密钥。** `upsertProfile`、`importSshConfig`、`testConnection` 与 `listRemoteDirectories` 默认 `strictHostKeyChecking: 'yes'`；修改连接设置或删除配置会释放原有的辅助程序链路。`testConnection` 与 `listRemoteDirectories` 还接受未保存的连接字段，以及仅用于该次请求、从不存储的 `secret`。
- **每个环境一个辅助程序会话。** 绑定到同一别名的两个环境会打开两个 SSH 会话。
- **动态配置要求主机安装 Node。** 连接时会把辅助程序和 PTC worker 上传到 `~/.cache/orsus`。既没有 Node 也没有已安装辅助程序的主机仍可连接，但仅支持文件操作；命令、终端和 PTC 会失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
