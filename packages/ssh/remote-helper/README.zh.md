---
description: "传输无关的 remote-helper 协议、模式校验、流认证、产物校验、租期管理与传输注册表。"
kind: "package-reference"
---

# @moonweaveai/dsh-remote-helper

[English](README.md) | 中文

## 概述

`dsh-remote-helper` 拥有共享的远端辅助程序线路协议、Zod 校验模式、TLS-PSK 流认证、产物校验、租期到期、`HelperTransport` seam 以及 `ctx.remoteHelper` 传输与连接注册表。`@moonweaveai/dsh-ssh` 等具体传输实现 `HelperTransport`，而 `@moonweaveai/dsh-fs-remote-helper`、`@moonweaveai/dsh-subprocess-remote-helper` 和 `@moonweaveai/dsh-sandbox-remote-helper` 消费任意具名 `RemoteHelperConnection`。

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

挂载 `RemoteHelperService` 以注册传输（`registerTransport`）、基于传输打开连接（`connect`），或为远端辅助程序提供方发布具名连接（`registerConnection`）。提供方优先在 `ctx.remoteHelper` 中解析 `connection` 名称，再回退到同名 Cordis 服务（例如 `ctx.ssh`），因此既有 SSH 组合无需额外配置即可继续工作。具名连接被替换或移除时（例如 `ssh` 插件重载），提供方会重启并重新绑定；名称两者都不匹配时记录警告，提供方继续等待。

实现 `HelperTransport`（`kind`、`open(signal): Promise<HelperChannel>`、`close()`）即可在新的传输载体上承载分帧 RPC 流和原始数据流。`RemoteHelperClient` 执行带版本握手，通过 `verifyHelperArtifact` 校验辅助程序摘要、运行形式及可选 PTC 引导摘要，通过 `startHelperHeartbeat` 维持心跳循环，并通过 `authenticateStream` 认证每条数据流。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`SshRpcPeer` 使用有界长度前缀对 JSON 消息分帧，并为心跳、关闭、进程终止和文本流关闭保留独立容量。`authenticateStream` 使用 TLSv1.2 `PSK-AES256-GCM-SHA384` 将每条数据流绑定到管理通道签发的 256 位预共享密钥，且从不以负载字节发送该密钥。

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
- 其余传输（`exec-stdio` 与 `vsock`）将在后续工作中接入 `HelperTransport`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
