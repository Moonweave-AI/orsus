---
description: "传输无关的 remote-helper 协议、模式校验、流认证、产物校验、租期管理与传输注册表。"
kind: "package-reference"
---

# @moonweaveai/orsus-remote-helper

[English](README.md) | 中文

## 概述

`orsus-remote-helper` 拥有共享的远端辅助程序线路协议、Zod 校验模式、TLS-PSK 流认证、产物校验、租期到期、`HelperTransport` seam 以及 `ctx.remoteHelper` 传输与连接注册表。具体传输实现 `HelperTransport`：`ssh` 位于 `@moonweaveai/orsus-ssh`，`exec-stdio` 与 `vsock` 位于本包，而 `@moonweaveai/orsus-fs-remote-helper`、`@moonweaveai/orsus-subprocess-remote-helper` 和 `@moonweaveai/orsus-sandbox-remote-helper` 消费任意具名 `RemoteHelperConnection`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载 `RemoteHelperService` 即可使用预注册的 `exec-stdio` 与 `vsock` 传输、注册其他传输（`registerTransport`）、基于传输打开连接（`connect`），或为远端辅助程序提供方发布具名连接（`registerConnection`）。提供方优先在 `ctx.remoteHelper` 中解析 `connection` 名称，再回退到同名 Cordis 服务（例如 `ctx.ssh`），因此既有 SSH 组合无需额外配置即可继续工作。具名连接被替换或移除时，提供方会重启并重新绑定，且在 `followConnection` 重启期间抑制未解析连接警告；首次启动时名称两者都不匹配会记录警告并继续等待。

实现 `HelperTransport`（`kind`、`open(signal): Promise<HelperChannel>`、`close()`）即可在新的传输载体上承载分帧 RPC 流和原始数据流。`RemoteHelperClient` 执行带版本握手，通过 `verifyHelperArtifact` 校验辅助程序摘要、运行形式及可选 PTC 引导摘要，通过 `startHelperHeartbeat` 维持心跳循环，并通过 `authenticateStream` 认证每条数据流。若已连接的数据流在认证期间重置，`HelperChannel.streamResetHint` 可为 `TRANSPORT_STREAM_FAILED` 提供不含敏感信息的排查建议。取消操作、认证超时和其他 TLS 错误保留原有诊断。

本包提供两种载体。`ExecStdioTransport` 通过环境提供方打开的 `ExecSession` 的 stdio 承载管理 RPC，在 `hello` 握手时协商 `socketRoot` 使辅助程序在挂载进环境的宿主目录（默认环境内路径 `/run/orsus-helper`）内分配会话套接字，并在这些 Unix 套接字上拨号数据流。`VsockTransport` 为管理通道拨号客户机 vsock 端口，并为每条数据流拨号一个端口，端口号取自辅助程序发布路径 `<root>/vsock-<port>` 的后缀；`hybridVsockDialer` 适用于 Firecracker 与 Cloud Hypervisor 的宿主套接字，Apple Virtualization 提供方则自带 `VsockDialer`。构造传输前先用 `resolveExecStdioTransportConfig` 或 `resolveVsockTransportConfig` 解析设置；所有字段均显式给出，路径、期限与端口在加载时校验。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`SshRpcPeer` 使用有界长度前缀对 JSON 消息分帧，并为心跳、关闭、进程终止和文本流关闭保留独立容量；在断连或损坏帧时抛出按传输类型标注并声明结果未确认的类型化 `RemoteHelperTransportError`。`authenticateStream` 使用 TLSv1.2 `PSK-AES256-GCM-SHA384` 将每条数据流绑定到管理通道签发的 256 位预共享密钥，且从不以负载字节发送该密钥。 `isConnectionLoss(error)` 区分连接丢失与辅助程序的应答，连接丢失作为其他错误的原因时也能识别。电脑休眠的时间不计入租约。

每种载体都保持 `RemoteHelperClient` 的 TLS-PSK 流认证与产物校验不变，因此载体只被信任于搬运字节。`ExecStdioTransport` 与 `hybridVsockDialer` 还会校验宿主套接字与目录的所有权、非组／全局可写权限以及非符号链接套接字条目，并在抛出的错误消息中省略宿主文件系统路径。管理通道自身不带认证：exec-stdio 依赖提供方的 exec 会话，vsock 依赖客户机端口只被辅助程序镜像绑定。每个传输只打开一条通道、绝不重连、以 `requestTimeoutMs` 约束关闭静止，并在意外丢失时报告结果未确认。

`parseBridgeArguments` 与 `runStreamBridge` 实现辅助程序可执行文件的 `stream-bridge <path> [<linger ms>]` 模式：把 stdio 复制到绝对、规范（不含 `:`、换行或 NUL）路径处的辅助程序数据流套接字，该路径必须是辅助程序用户拥有的套接字；Engine 无法把 Unix 套接字送达 Host 的提供方在 exec 中运行它来承载数据流。半关闭双向传播：套接字的对端结束仅由辅助程序产生的数据流（`stdout`、`stderr`、`terminal`）的套接字时，桥接程序送出已收到的字节并退出，因为 Engine 只在 exec 进程退出时才报告其输出结束。Host 半关闭后，仅由辅助程序产生的输出流会保持打开，直到辅助程序结束它们。对于 `stdin` 和 `control`，Host 半关闭后，桥接程序在套接字关闭或可选的等待期结束时退出。

`HelperLease` 负责辅助程序侧的空闲租期到期并在正常关闭时干净取消。`RemoteHelperClient` 在传输丢失后绝不重连或重放结果不明的修改；释放时在可达前提下发送 `close`，先销毁 TLS 流再关闭底层套接字，并等待通道和传输进入静止状态。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [SSH 子系统](../../../docs/subsystems/ssh.zh.md) — 共享执行坐标、传输语义及 Cordis API。
- [SSH 连接](../ssh/README.zh.md) — OpenSSH `HelperTransport` 实现与部署前提。

-----

<a id="model-experience"></a>
## 模型体验

无，因为分帧、流认证、产物校验与连接注册均属于私有传输内部细节；所有面向模型的内容均由工具消费方负责。

#### KV Cache 影响

本包不贡献请求前缀内容。面向模型的工具与结果由消费方负责。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- 线路协议仍面向 POSIX 环境；不支持 Windows 辅助程序端点。
- 传输丢失后，在途远端操作的结果无法确认，且绝不自动重放。
- 已安装的辅助程序尚不发布 `vsock-<port>` 流路径，也不在 vsock 管理端口上监听；在客户机镜像工作落地前，`VsockTransport` 仅针对伪造辅助程序验证。
- `exec-stdio` 的真实环境验收需主动开启：`ORSUS_EXEC_STDIO_TEST_CONFIG` 指向 exec 命令与已挂载目录，缺少时测试跳过。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
