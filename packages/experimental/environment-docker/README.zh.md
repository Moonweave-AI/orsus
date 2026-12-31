---
description: "兼容 Docker 的环境提供方：将智能体环境作为无 root、非特权容器运行在每个环境独立的内部网络上，经 Engine API Unix 套接字控制。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-docker

[English](README.md) | 中文

## 概述

向 `ctx.environments` 注册 `docker` 提供方（`isolation: 'container'`）。每个环境是兼容 Docker 的 Engine（Docker Engine、无 root Podman、OrbStack、Colima、Docker Desktop）上的一个容器，通过其 Unix 套接字以 Engine HTTP API 访问，从不经由 CLI。容器以非 root 用户运行，没有特权、宿主网络或 capability，根文件系统只读并使用具名卷，且位于每个环境独立、除出站服务的 Unix 套接字外没有出站路由的内部网络上。`connect()` 返回传输为 `exec-stdio` 的 `remote-helper` 连接，连向镜像中安装的辅助程序。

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

同一智能体电脑的并发连接检查共用正在进行的解析。后续重试会重新检查环境。

`openPort()` 通过一次 Engine exec 运行中继（使用 `bridgeRuntime`，为空时用 `node`）连到容器的回环端口，不发布任何端口。辅助程序会话丢失（如休眠或 Engine 重启后）时会被丢弃，下一次 `connect()` 会新建会话。 `dataStreams` 为 `admin-only` 时，提供 `mux` 命令的辅助程序（0.2.0-beta.8 起的镜像）用一次 Engine exec 传输全部数据流；较旧的辅助程序为每个流各用一次 exec。

### 何时选择

当智能体需要在已运行兼容 Docker 的 Engine 的机器上拥有自己的持久计算机，使其文件、进程与网络与 Host 及其他智能体隔开时，选择本包。镜像必须按摘要锁定，并在 `/opt/orsus/helper` 携带辅助程序，其 SHA-256 位于同一目录，如 `@moonweaveai/orsus-experimental-environment-images` 的 `env-core` 镜像。macOS 上若已安装 `apple-container`，请优先使用它；Docker Desktop、OrbStack 或 Colima 的 Engine 套接字可用于控制，但辅助程序的数据流需要 Host 与容器共享的套接字目录，macOS 上基于虚拟机的 Engine 无法提供。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-environment-docker'
  config:
    socketPath: /run/user/1000/podman/podman.sock
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `socketPath` | `''` | Engine 套接字：Unix 套接字（`unix://` 或绝对路径）、Windows 命名管道（`npipe:////./pipe/<name>` 或 `\\.\pipe\<name>`）或 `'auto'`。为空时在设置 `DOCKER_HOST` 时读取它；否则为空与 `'auto'` 都会在运行时按 `probeOrder` 探测候选套接字。 |
| `probeOrder` | `['docker-desktop', 'colima', 'orbstack', 'podman-machine', 'podman-rootless', 'docker-engine', 'docker-desktop-wsl2']` | 自动发现（`socketPath: ''` 或 `'auto'`）期间按顺序探测的本地容器运行时种类。非空且不可重复；配置 `customSockets` 时可包含 `'custom'`。 |
| `probeTimeoutMs` | `2000` | 运行时检测期间单个候选 Engine API 套接字探测的超时毫秒数（`1` 到 `2147483647`）。 |
| `customSockets` | `[]` | 当 `probeOrder` 包含 `'custom'` 时额外探测的已校验 Unix 套接字或 Windows 命名管道；非空时要求 `probeOrder` 包含 `'custom'`。 |
| `sizePresets`、`defaultSizePreset` | `small`（2 vCPU / 4096 MiB / 20 GiB）、`medium`（4 vCPU / 8192 MiB / 40 GiB）、`large`（8 vCPU / 16384 MiB / 80 GiB）；`'medium'` | 经校验的智能体计算机规格档位，通过 `ctx.containerRuntime` 提供给设置页展示容量与资源开销。 |
| `apiVersion` | `''` | Engine API 版本前缀，须为 `1.41` 或更新。为空时使用 Engine 自身最新的版本，从其无版本前缀的 `/version` 文档读取一次，因此拒绝旧版本的 Engine（Docker Engine 29 需要 1.44 或更新）无需设置即可使用。探测会拒绝 API 早于 `1.41` 或早于显式取值的 Engine。 |
| `namePrefix` | `orsus` | 容器、网络与卷名称的前缀，也是 `orsus.prefix` 标签的值。 |
| `networkSubnetRange`、`networkSubnetPrefix` | `10.213.0.0/16`、`28` | 每个环境的内部网络从中取子网的私有 IPv4 范围，以及单个子网的前缀长度（从范围自身的前缀长度到 `29`）。范围必须位于 `10.0.0.0/8`、`172.16.0.0/12` 或 `192.168.0.0/16` 之内，并从其网络地址开始。默认值可容纳 4096 个子网，且位于 Docker 默认地址池之外。 |
| `networkSubnetAttempts` | `16` | Engine 以重叠为由拒绝子网时，为一个网络请求子网的次数上限，1 到 1000。 |
| `dataStreams` | `''` | 辅助程序数据流（进程、终端与 PTC 输出）如何到达 Host。`sockets` 绑定挂载仅所有者可访问的 Host 目录并拨号其中的 Unix 套接字，需要 Engine 与 Host 共用内核。`admin-only` 不挂载 Host 目录：每个数据流通过 Engine exec 运行一个小型桥接程序（`bridgeRuntime`，或镜像内辅助程序的 `stream-bridge` 模式），因此在绑定挂载的 Unix 套接字到不了 Host 的环境中也可用。为空时 Linux 选 `sockets`，其他系统选 `admin-only`。Windows 上的 `sockets` 在加载时失败；探测在 Colima、Docker Desktop、OrbStack 与无 root Engine 上拒绝它。 |
| `socketRoot` | `''` | 仅 `sockets` 模式：存放每个环境一个辅助程序套接字目录的 Host 目录。为空时使用 `<home>/.orsus/environment-sockets`，加载时以 `0700` 创建它及缺失的父目录。显式路径必须为绝对路径，存在时必须是由 Host 用户拥有、权限为 `0700` 的非符号链接目录，且其父目录必须存在，否则插件加载失败。该路径还须为最长的辅助程序套接字路径（`socketRoot` 加 44 字节）留出空间，使其不超过 Unix 限制（Linux 为 107 字节，macOS 为 103 字节）；过长的根目录在加载时失败并给出允许的长度。每个环境目录以环境 id 的 12 字符哈希命名，以 `0700` 创建，并在使用前以同样方式检查（`lstat`、非符号链接、属主、无组或其他用户权限）。VM 中运行的 Engine 必须与其 VM 共享该路径。 |
| `user` | `1000:1000` | 容器的非 root 用户及可选的组；`0` 与 `root` 会被拒绝。 |
| `workspacePath` | `/workspace` | 工作目录及上报的工作区路径。 |
| `workspaceVolume`、`workspaceVolumePath` | `true`、`/workspace` | 在 `workspaceVolumePath` 挂载一个默认命名卷，使工作区在只读根文件系统之上可写。针对该挂载路径或名为 `workspace-default` 的请求卷会取代它。该卷与环境的其他对象使用同样的标签，挂起时保留，随环境删除（`keepVolumes` 时除外）。`workspaceVolumePath` 必须是规范化的绝对路径，且不在辅助进程保留目录内。 |
| `agentVolumes` | `true` | 在 `/home/agent` 与 `/cache`（电脑镜像中智能体的主目录和 `uv`/`pixi` 下载目录）挂载命名卷，使设置与下载内容在只读根文件系统之上得以保留。针对任一路径或名为 `home-default`、`cache-default` 的请求卷会取代对应的卷。标签、挂起与删除规则与工作区卷相同。 |
| `helperPath`、`helperIntegrityPath` | `/opt/orsus/helper`、`/opt/orsus/helper.sha256` | 镜像内的辅助程序及保存其 SHA-256 的文件。 |
| `bridgeRuntime` | `node` | 仅 `admin-only`：运行内置数据流桥接脚本的 Node 程序（镜像 `PATH` 上的程序名或规范化绝对路径）。为空则运行辅助程序自带的 `stream-bridge` 模式，它在 CPU 争用下启动慢数倍。 |
| `streamLingerMs` | `3000` | 仅 `admin-only`：Host 结束输入流或控制流后，桥接程序等待辅助程序关闭其套接字的毫秒数。数据流关闭后，Host 最多等待其两倍时长让桥接 exec 停止，然后通过容器结束仍然残存的桥接进程。 |
| `relayCommand` | `['node', '/opt/orsus/egress-relay.mjs']` | 出站中继的程序与参数；提供方为每个中继追加一条 `<kind>:<port>=<socket>` 路由。`sockets` 下它是容器的第一个进程；`admin-only` 下它在 Engine exec 中运行，路由之前带 `--tunnel --max-streams=<n> --window=<bytes>`。镜像必须提供它。 |
| `egressTunnelMaxStreams` | `64` | 仅 `admin-only`：一个环境的出站隧道的并发连接数，1 到 4096；中继拒绝更多连接。 |
| `egressTunnelWindowBytes` | `65536` | 仅 `admin-only`：每条隧道连接每个方向可未确认的数据字节数，16384 到 16 MiB；它限定每条连接缓冲的字节数。 |
| `egressTunnelRestarts` | `3` | 仅 `admin-only`：出站中继的 exec 结束后的重启次数，以及其首次启动的重试次数，0 到 100。全部重启都失败时环境停止，下一次 `connect()` 会重新启动它。 |
| `egressTunnelRestartDelayMs` | `1000` | 仅 `admin-only`：每次中继重启或重试之前的停顿，1 毫秒到 2147483647 毫秒。 |
| `rootlessDaemon` | `any` | `require` 使探测拒绝以 root 运行的守护进程。 |
| `runtimeClass` | `''` | OCI 运行时，例如 `runsc`（gVisor）或 `kata`；为空时选用 Engine 默认值。Engine 缺少它时探测失败。 |
| `platform` | `''` | 拉取与创建所用的 `linux/amd64` 或 `linux/arm64`；为空时选用 Engine 自身的平台。 |
| `pull` | `missing` | `never` 在镜像缺失时失败，而不是拉取。`containerRuntime.useRegistryMirror()` 从镜像加速器拉取缺失的镜像，固定的摘要保持不变。 |
| `gpuDriver` | `nvidia` | 环境请求 GPU 时使用的设备驱动；须为普通驱动名，例如 `nvidia` 或 `cdi`。 |
| `gpuCapabilities` | `[]` | 在 `gpu` 之外请求的能力，如 `compute`、`utility` 或 `video`；为空则沿用驱动自身的默认值。列出 `gpu` 本身或重复项会在加载时失败。 |
| `pidsLimit`、`tmpfs`、`tmpfsSizeMiB` | `768`、`['/tmp', '/var/tmp']`、`256` | 进程数上限，以及只读根文件系统之上的可写 tmpfs 挂载。 |
| `requestTimeoutMs`、`pullTimeoutMs`、`stopTimeoutSeconds` | `30000`、`600000`、`10` | 单次 Engine 请求的期限、单次拉取的期限与停止宽限期。 |
| `maxFrameBytes`、`maxPending`、`leaseMs` | `4194304`、`32`、`60000` | 辅助程序的帧大小、并发与租约设置。 |
| `computerImagePin`, `computerDirectory`, `imageDownloadAttempts` | `''`、`''`、`5` | 发布版电脑镜像的固定文件（留空读取桌面运行时的 `computer-image.json`）、归档与引擎状态的存放目录（留空为 `~/.orsus/computer`），以及一次可续传下载的尝试次数。 |
| `engineStartTimeoutMs` | `60000` | 等待 Orsus 启动的引擎应答的时间：Linux 上为无 root Podman 服务，Windows 上为 WSL 内的 Docker。 |
| `connectionIdleMs` | `60000` | 空闲的 Engine 连接为下一次请求保持打开的时间。 |
| `wslDistribution`、`wslSource`、`wslSetupTimeoutMs` | `orsus-computer`、`Ubuntu-24.04`、`1800000` | Windows：Orsus 创建的 WSL2 发行版、以该名称下载的系统，以及一次设置的时限。 |

本插件需要 `environments` 服务，因此请先挂载 `@moonweaveai/orsus-experimental-environment`，并将 `docker` 加入其 `providers` 列表。未知键、无效的 `DOCKER_HOST`（既非 Unix 套接字也非 Windows 命名管道）、无效或重复的 `probeOrder` 或 `customSockets`、显式配置或 Engine 报告的早于 `1.41` 的 Engine API、root `user`、相对路径或保留路径、`sockets` 模式下不可用的显式 `socketRoot`、重复的 `tmpfs` 路径以及越界数值或规格档位，在加载时失败。启动时已配置但无应答或缺失的套接字不会使加载失败；`probe()` 与 `ctx.containerRuntime` 会报告状态，`resolve()` 在 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 中列出它且绝不静默回退到 Host。

### 创建环境

自动探测套接字且未设置 `DOCKER_HOST` 时，若没有外部运行时响应，支持此功能的桌面版会在首次使用时启动专用引擎。状态探测不会启动引擎。并发请求共享同一次启动和镜像准备。联网拉取前，提供方会检查指定的摘要引用和镜像 ID，再加载与之匹配且通过校验的随包归档（如有）。创建容器前会核对导入的镜像 ID。仅有 `:local` 标签无法满足摘要约束。

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-images'

declare const ctx: Context
declare const owner: EnvironmentOwner, actor: EnvironmentActor, holder: EnvironmentLeaseHolder

const spec = await ctx.environments.resolve({
  provider: 'docker',
  image: ctx.environmentImages.resolve('env-core').ref,
  volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
})
const record = await ctx.environments.provision(spec, owner, actor)
const lease = await ctx.environments.lease(record.id, holder)
const connection = lease.connection // { kind: 'remote-helper', transport: 'exec-stdio', connection, close() }
```

`provision()` 拉取缺失的镜像（除非 `pull` 为 `never`），然后创建网络、卷、仅所有者可访问的套接字目录（仅 `sockets` 模式）和一个已停止的容器。每个网络取得 `networkSubnetRange` 中未与 Engine 上任何网络重叠的最低子网；范围已满，或 Engine 以重叠为由拒绝每一次请求时，以 `ENVIRONMENT_CAPACITY` 失败，消息写明要修改的设置。创建失败会移除已创建的对象；若该清理也失败，错误会说明还剩多少对象，`provider.listOwned()` 会列出它们的名称。

**GPU 透传。** `resources.gpus` 大于零的环境会得到一个 Engine 设备请求 `{ Driver: gpuDriver, Count: gpus, Capabilities: [['gpu', ...gpuCapabilities]] }`，因此 Engine 所在主机需要 NVIDIA Container Toolkit，镜像必须是 `env-gpu` 或其他可运行 CUDA 的镜像。Engine 在容器启动时检查该请求：主机没有这种支持时，`start()` 以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败，消息写明驱动与修复办法，环境变为 `failed`；请求 0 个 GPU 即可不带 GPU 运行。容器运行期间，`stats()` 报告 `gpuSeconds`，即 GPU 数量乘以容器最近一次启动以来的秒数，环境服务将其计为 GPU 时间。在 GPU 环境中启动的任务通过绑定环境的进程在其中运行，并按[环境子系统](../../../docs/subsystems/environments.zh.md#gpu-and-remote-compute)所述跨轮次收取。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制——点击展开</summary>

**隔离默认值。** 每个容器创建时都带有 `Privileged: false`、使用用户自定义内部网络而非宿主网络、`CapDrop: ['ALL']`、`no-new-privileges`、Engine 默认的 seccomp 与 AppArmor 配置（绝不使用 `unconfined`）、只读根文件系统、私有 IPC、init 进程、进程数上限，以及来自规格的内存（无 swap）与 CPU 限制。可写空间只有规格中的具名卷、默认工作区卷和配置的 tmpfs 挂载。挂载的 Host 路径是位于 `/run/orsus-helper` 的每环境辅助程序套接字目录，以及仅在 `sockets` 模式挂载出站接入时以只读方式挂载的出站服务每环境套接字目录；`socketRoot` 以 `0700` 模式创建并经 `lstat` 校验（非符号链接、归 Host 有效 UID 所有、其他用户不可访问），每个环境辅助目录同样在设为可写前校验为归 Host 有效 UID 所有的非符号链接目录，使映射后的无 root 用户能创建套接字，同时经由根目录仍不可被他人访问。

**WSL2 设置。** 每条命令都指明 Orsus 发行版（`--distribution`、`--exec`），因此默认发行版（常为 `docker-desktop`）与二次 shell 展开都不起作用。数值只从标准输出读取，任何语言或 UTF-16 编码的 `wsl.exe` 提示都不会干扰读取。已有的发行版会被接管：WSL1 转为 WSL2，中断的软件包安装会补完；只有当磁盘已丢失（WSL 在挂载磁盘时报告）且本机从未完成过设置时，才删除并重新创建发行版。失败的步骤会报告问题代码与读到的内容，设置页用使用者的语言说明。

**WSL2 安装期间的代理。** 镜像网络模式下，Windows 回环地址上的代理直接使用。其他情况下，在安装结束前由一个中继在 Windows 回环地址监听，发行版内的 `python3` 监听器经一个 `wsl.exe` 进程的标准输入输出转送；没有任何端口在网络上监听，因此 Windows Defender 防火墙不会弹出询问，也无需管理员权限。向该隧道发出的请求得不到回应且网络不是镜像模式时，中继改在 WSL 网络的 Windows 地址上监听：取发行版的默认网关，否则取网段包含发行版 `eth0` 地址的 Windows 网卡地址。仍然失败时，尝试不经代理下载，错误中写明读到的内容。所有 WSL2 发行版共享同一网络，因此中继只服务能用本次安装生成的随机密钥登录的客户端（HTTP Basic；SOCKS 代理则用 SOCKS5 用户名和密码）；密钥经 `WSLENV` 传给 Orsus 发行版，不出现在命令行上。隧道提前结束或传不过数据时，错误信息附带其错误输出的最后几行，其中不含登录信息。

**网络。** 每个环境拥有一个 `Internal` 桥接网络，它的子网单独取自 `networkSubnetRange`，不启用 IPv6，因此容器没有默认路由，也没有外部 DNS。出站服务通过 `EgressSeam` 接入：创建或重建容器时，它收到网络名称与规格中的策略，返回要添加的环境变量、hosts 条目、挂载与中继，以及一个释放句柄。接入点取自 `createEnvironmentDockerPlugin` 的 `egress` 选项，否则取自已挂载 `@moonweaveai/orsus-experimental-environment-egress` 时的 `ctx.egress` 服务（每次接入时读取，因此与挂载顺序无关）。`network.posture` 不是 `disabled` 却没有接入点时，`create()` 与 `reconfigure()` 会在任何 Engine 对象变化之前以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败；容器绝不会在出站开放或缺失的情况下运行。接入失败（包括 `EGRESS_UPSTREAM_ERROR`）同样使创建失败。Host 与网桥上不存在任何出站监听器。

**出站中继。** 出站服务只在每环境目录中的 Unix 套接字上监听，提供方以只读方式将该目录绑定挂载进容器。带出站接入的容器的 `Cmd` 为 `relayCommand` 加每个中继一个路由参数（`tcp:<port>=<socket>` 或 `dns:<port>=<socket>`），因此中继作为 init 进程之下的第一个进程运行，监听容器自己的 `127.0.0.1` 并转发到套接字；`HTTP_PROXY`、`HTTPS_PROXY`、`ORSUS_DNS_SERVER` 与网关 hosts 条目都指向该环回地址。中继是 `env-core` 镜像中的 `egress-relay.mjs`，该镜像没有 `socat`。由于绑定挂载为只读（`readOnly: true`），容器进程可以连接 `0666` 套接字，而即使容器与 Host UID 相同，内核也会拒绝 `unlink`、`symlink` 或 `rename`，每个容器也只会拿到自己的目录。该路径是 `sockets` 模式；`admin-only` 使用下面的隧道。

**出站隧道。** `dataStreams: admin-only` 下，容器不挂载出站目录并保留镜像自己的命令，因为虚拟机 Engine（Colima、Docker Desktop、OrbStack）中的容器无法连接绑定挂载上的 Host Unix 套接字。容器运行且其接入存在后，`start()` 与 `connect()` 在每次容器运行中通过一个 Engine exec 运行 `relayCommand --tunnel --max-streams=<n> --window=<bytes> <routes>`，并最多等待 `requestTimeoutMs` 以收到它的 `READY` 帧。中继监听相同的环回端口，它接受的每个连接成为 exec 的 stdin 与 stdout 上带帧协议的一条子流：9 字节头（类型、流 id、载荷长度）加至多 16 KiB 的载荷，帧类型有 `OPEN`（路由序号）、`DATA`、`END`（半关闭）、`RESET`、`WINDOW`（额度）与 `READY`。每条子流每个方向有 `egressTunnelWindowBytes` 的额度，同时至多运行 `egressTunnelMaxStreams` 条，因此缓冲区有界。Host 用接入的 `connect(socket)` 应答 `OPEN`，它与 Unix 套接字中继一样打开到代理、网关或 DNS 套接字的连接，因此策略、审计、凭据注入与污染保持不变；每次 `OPEN` 都读取当前接入，因此重新接入的出站服务无需重启中继即可生效。违反协议的帧会结束隧道。exec 结束时，隧道在 `egressTunnelRestartDelayMs` 之后重启，最多 `egressTunnelRestarts` 次；全部重启都失败时，提供方停止容器，`connect()` 以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败，其原因是种类为 `lost` 的 `TunnelError`。隧道失败不包含 Host 路径与 Engine 文本。`stop()`、`remove()` 与 `dispose()` 会关闭隧道。

**重启。** 当出站接入点已挂载时，`hydrate()` 在后台为每个姿态不是 `disabled` 的已恢复环境重新接入出站服务；若 `ctx.egress` 尚未挂载（例如 `environment-egress` 仍在异步启动），则不会提前停止运行中的容器，并在 `ctx.egress` 挂载后自动接入（或在 `start()`/`connect()` 时惰性接入，仅在使用时出站确实缺席才以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 显式失败）。被挂载的目录在 Host 重启后依然存在，因此仍在运行的容器无需重建即可使用新的接入；`admin-only` 模式下中继 exec 随 Host 进程结束，因此接入存在后由提供方启动新的 exec。已停止的容器只在其接入存在之后才启动，因为 Engine 在启动时才解析绑定挂载源。若已挂载的出站服务接入失败，提供方会停止容器并保持停止，`connect()` 以带原因的 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败；下一次 `start()`（或恢复中的 `connect()`）会重试接入并恢复 `running`。`stop()`、`reconfigure()`、`remove()` 与 `dispose()` 都会中止并等待进行中的重新接入，并释放落到已移除或已释放实例上的接入。同一进程内 `ctx.egress` 卸载后再次挂载时，提供方会丢弃过期的接入，并把每个姿态不是 `disabled` 的实例重新接入新服务。

**基于 Engine 的出站用例。** `tests/egress-adversarial.e2e.ts` 通过容器内中继，在真实容器中运行密钥、HTTPS 拒绝、即时放宽、污染切换与抓取页面注入用例；Host 名称解析到回环服务器，因此没有流量离开本机；在 Colima、Docker Desktop 与 OrbStack 上这些用例通过隧道运行，在 Linux Engine 的 `sockets` 模式下通过挂载的套接字运行。没有 Engine 套接字响应或未设置 `ORSUS_ENV_IMAGE` 时会跳过，`tests/egress-host.spec.ts` 在没有 Engine 的情况下覆盖其 Host 侧。

**名称与卷。** 容器、网络与卷的名称由环境 id 派生（`<prefix>-<id>`、`<prefix>-net-<id>`、`<prefix>-vol-<id>-<name>`），并带有 `orsus.prefix` 与 `orsus.environment` 标签，因此无需保存状态即可移除。默认工作区卷名为 `<prefix>-vol-<id>-workspace-default`。卷只属于一个环境；以 `keepVolumes` 保留的卷以该名称留在 Engine 中。`scope: 'owner'` 的卷（名称已带有环境服务追加的所有者后缀）命名为 `<prefix>-ovol-<name>` 且只带前缀标签，因此同一所有者的全部环境挂载同一个 Engine 卷；移除环境或创建失败都不会删除它。

**可写卷所有权。** 首次启动或 Host 恢复后的首次辅助连接之前，提供方以配置的智能体用户检查可写命名卷的根目录。对带有该提供方标签、归 root 所有且不可写的卷根目录，临时容器将其所有者设为该用户；临时容器无网络、根文件系统只读，仅保留 `CHOWN` 能力。这也能修复早前运行保留的 Chromium 配置卷。文件内容、子项所有权、权限模式、只读卷和 Host 绑定挂载均不改变，智能体仍为非 root 用户且不增加能力。初始化失败会拒绝就绪并移除临时辅助容器；停止操作取消并等待其退出。镜像需要 `sh`、`id`、`stat` 和 `chown`。

**生命周期。** `start()` 启动容器；`stop()` 与空闲挂起先释放辅助程序会话，再停止容器，这会结束其进程但保留卷。`remove()` 先移除容器，失败则就此停止，然后依次处理网络、未保留的卷与套接字目录，逐项尝试并一并报告所有失败。`reconfigure()` 为替换后的镜像、卷列表或资源重建已停止的容器。`dispose()` 关闭会话、停止容器并释放出站接入；网络、卷与容器保留，持久为运行中的记录会在下一次 `connect()` 时重启其容器。 `connect()` 也会启动自行停止的容器，并在保留的卷上重建于 Orsus 之外被移除的容器。Engine 没有应答时，会先唤醒它再请求一次。连接丢失时正在运行的命令和终端会结束；文件保留。

**辅助程序连接。** `connect()` 从镜像读取辅助程序摘要，打开一个附带 stdio 的 `helperPath` exec，并向 `RemoteHelperClient` 提供 `exec-stdio` 传输，其数据流在 `sockets` 模式下使用共享套接字目录。在 `admin-only` 模式下容器挂载私有 tmpfs 而不是 Host 目录，`openStream` 在 Engine exec 中运行 `<bridgeRuntime> -e <script> <path> <streamLingerMs>`（`bridgeRuntime` 为空时运行 `<helperPath> stream-bridge <path> <streamLingerMs>`；不经 shell；路径是单个参数，须为绝对、规范、位于辅助程序套接字根内且不含 `:`、换行与 NUL），把 exec 的 stdio 暴露为私有本地监听器上的套接字（仅所有者可访问的临时目录，Windows 上为不可猜测的命名管道），监听器只接受一个连接，并在数据流关闭时结束 exec。辅助程序的 TLS-PSK 认证与其他载体一样在该套接字上运行；启动 exec 时的 Engine 失败，或桥接程序在发送任何字节前结束（其路径不是套接字，通常因 exec 仍在启动时辅助程序已释放预留），是不含 Host 路径、并带有桥接程序最后一段标准错误文本的 `TRANSPORT_STREAM_FAILED`。**数据流关闭。** 半关闭双向传播，因为 Engine 只在 exec 进程退出时才报告其输出结束。辅助程序结束仅由它产生的数据流（`stdout`、`stderr`、`terminal`）的套接字时，桥接程序送出已收到的字节并退出，从而结束本地套接字，随后该套接字的持有者关闭自己的一侧。辅助程序会立即结束 `stdin` 的自身一侧，并在 Host 仍可能写入时结束 `control` 的自身一侧，因此这些桥接程序会持续运行，直到 Host 结束该数据流。Host 半关闭后，仅由辅助程序产生的输出流会保持打开，直到辅助程序结束它们。对于 `stdin` 和 `control`，Host 半关闭时开始计算 `streamLingerMs`。辅助程序关闭套接字或等待期结束后，桥接程序退出。每次数据流关闭后，Host 在两倍 `streamLingerMs` 内向 Engine 确认 exec 已停止；残存的桥接进程通过容器结束（用 `bridgeRuntime` 扫描 `/proc` 中与其完全相同的命令行；Engine API 没有 exec 终止接口）。失败，或 `bridgeRuntime` 为空且进程残存时，关闭通道或传输会在其余清理完成后以 `TRANSPORT_STREAM_FAILED` 拒绝，该进程存活至容器停止。同一环境的所有句柄共用一个会话。Engine 的多路复用流在无 TTY 下解码；stderr 的最后 2048 个字符作为 exec 的诊断信息保留。

**探测与运行时服务。** `probe()` 与 `ctx.containerRuntime` 在 `probeTimeoutMs` 期限内按 `probeOrder`（显式 `socketPath` 或 `DOCKER_HOST` 优先）经 `/version` 与 `/info` 探测候选套接字，识别 `docker-desktop`、`colima`、`orbstack`、`podman-machine`、`podman-rootless`、`docker-engine`、`docker-desktop-wsl2` 与 `custom` 以及架构、无 root/安全元数据与宿主机 CPU/内存容量，并拒绝 `20.10.24` 及更早版本的 Docker Engine（需要高于 `20.10.24` 的版本，使 Linux 上的 `--internal` 网络不添加默认路由）。无运行时应答时，检测返回 `ENVIRONMENT_PROVIDER_UNAVAILABLE`、分操作系统安装引导（`darwin`：Docker Desktop 或 Colima；`win32`：带 WSL2 的 Docker Desktop；`linux`：Docker Engine 或无 root Podman）及配置的规格档位，绝不回退到 Host；`ctx.containerRuntime` 将本地容器可用性与 `ctx.environments` 上其他已注册提供方清晰区分，并通过 `createContainerRuntimeRemote` 暴露窄只读远端面板。失败文本从不包含套接字路径或其他 Host 路径；Engine 的错误文本只保留在错误的 `detail` 上。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [环境包](../environment/README.zh.md)：`ctx.environments` 服务、租约与宿主机容量限制。
- [镜像目录](../environment-images/README.zh.md)：按摘要锁定的 `env-core`、`env-gui` 与 `env-gpu` 引用及共享缓存卷。
- [远程辅助程序](../../ssh/remote-helper/README.zh.md)：此处使用的 `exec-stdio` 传输与辅助程序协议。
- [环境子系统](../../../docs/subsystems/environments.zh.md)：生命周期状态机与提供方接口。

<a id="model-experience"></a>
## 模型体验

### Docker 环境提供方

#### 模型看到什么

`docker` 提供方不注册提示文本或工具模式。挂载在已绑定环境之上的工具保持其名称与模式不变。

#### Token 影响

无直接 token 影响。

#### KV 缓存影响

本包不追加或修改任何模型可见消息，因此既有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **Docker Engine 必须高于 20.10.24。** Linux 上的 Docker Engine 20.10.24 及更早版本仍会为 `--internal` 网络添加默认路由；`probe()` 会拒绝这些版本。
- **数据流在 Linux Engine 上使用 `sockets` 模式，其他环境使用 Engine exec。** Docker Desktop、OrbStack、Colima 或 Podman machine 的 Engine 运行在虚拟机中，其绑定挂载无法把 Unix 套接字带回 Host。此时提供方运行在 `admin-only` 模式，每个进程、终端和 PTC 数据流多一次 Engine exec 和一次本地套接字转发；它需要 `PATH` 上有 `node` 的镜像（`env-core` 及其派生镜像具备），或在 `bridgeRuntime` 为空时需要辅助程序带有 `stream-bridge` 模式。`sockets` 模式下容器用户要写入由 Host 拥有的 `0700` 套接字目录，因此它必须映射到 Host 用户（原生 Linux Engine 上使用相同的数值 `user`）；无 root Engine 会重映射用户，需要 `admin-only`。
- **GPU 透传需要 NVIDIA 硬件才能端到端验证。** 单元测试检查 Engine 请求与拒绝消息；在 GPU 容器中运行 `nvidia-smi -L` 是所有者本机测试（`tests/gpu.e2e.ts` 配合 `ORSUS_ENV_GPU_IMAGE`）。`gpuSeconds` 统计预留的 GPU 时间，而非利用率。
- **没有快照。** `snapshot()` 与 `restore()` 以 `ENVIRONMENT_UNSUPPORTED_OPERATION` 失败；容器 commit 会漏掉保存工作成果的卷。
- **环境卷只属于一个环境。** 以 `keepVolumes` 保留的卷不会被之后的环境接管；要跨环境共享，使用 `scope: 'owner'` 的卷。
- **丢失的辅助程序会话不会被修复。** 辅助程序崩溃后请求持续失败，直到环境被挂起并重新租用；Engine API 没有 exec 终止操作，因此忽略 stdin EOF 的辅助程序会运行到其容器停止。
- **镜像完整性依赖镜像本身。** 预期的辅助程序摘要读取自只读镜像根，非 root 用户无法修改；它并不证明镜像由可信配方构建。
- **不支持私有注册表。** 拉取不发送注册表凭据；请先把私有镜像加载进 Engine，并设置 `pull: never`。
- **隧道需要中继带隧道模式的镜像。** `admin-only` 运行 `egress-relay.mjs --tunnel`；该模式出现之前构建的镜像（较旧的 `env-core`）会使 `start()` 以 `ENVIRONMENT_PROVIDER_UNAVAILABLE` 失败。同一环境的所有连接共用一个 exec 的 stdio，因此吞吐量取决于一个 Engine exec 能承载的量。
- **出站配置变更需要新容器。** `sockets` 模式下，中继端口、`relayCommand` 与出站 `socketRoot` 在容器创建时固定。`admin-only` 模式下，端口或 `relayCommand` 的变更在下一次中继启动，也就是下一次容器启动时生效。
- **`reconfigure()` 失败会留下没有容器的环境。** 旧容器在创建新容器之前被移除，因此请销毁该环境后重新创建。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
