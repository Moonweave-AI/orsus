---
description: "面向组合 POSIX 文件、进程与沙箱提供方的部署者，说明 OpenSSH 连接配置及远端辅助进程生命周期。"
kind: "package-reference"
---

# @moonweaveai/orsus-ssh

[English](README.md) | 中文

## 概述

`@moonweaveai/orsus-ssh` 将 macOS、Linux 或 Windows Harness 主机连接到 POSIX SSH 主机上已安装或自动引导的辅助程序。部署方持有的 OpenSSH 主机别名或经校验的连接提供认证与主机身份；配套的文件系统、子进程和沙箱提供方共享该连接。连接在就绪前验证已安装产物的摘要；辅助程序在连接关闭或租期到期时负责远端清理。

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

在自定义 `orsus` 配置组合中，将本服务与 [`fs-remote-helper`](../fs-remote-helper/README.zh.md)、[`subprocess-remote-helper`](../subprocess-remote-helper/README.zh.md) 和 [`sandbox-remote-helper`](../sandbox-remote-helper/README.zh.md) 组合。主机运行 Harness、模型传输和 Session 存储；远端机器提供文件与进程。headless 配置组合支持这种安排。

### 部署前提

远端需运行 Linux 或 macOS；本地客户端支持 Linux、macOS 以及 Windows（`ssh.exe`）。启动前配置主机别名、凭据与已知主机记录：本服务强制启用 `PermitLocalCommand=no`，默认 `StrictHostKeyChecking=yes` 与 `ForwardAgent=no`，清除未请求转发（`ClearAllForwardings=yes`），并在未提供延迟 `resolveSecret`（`SSH_ASKPASS`）时启用 `BatchMode=yes`。`authentication: 'password'` 时只尝试一次密码与 keyboard-interactive，不使用任何密钥；`'key'` 时只使用公钥。askpass 程序就是当前运行的 Node 可执行文件，通过 `NODE_OPTIONS` 设置预加载脚本，因此没有任何 shell 或 `.cmd` 文件读取提问内容。在 Windows 上，如果 askpass 程序的路径含有非 ASCII 字符，`ssh.exe` 就找不到它；此时 Orsus 只给出程序名，把它所在的文件夹放在 `PATH` 最前面，并在一个私有文件夹中启动 `ssh.exe`，因此用户自己 SSH 配置里的相对路径也从该文件夹算起。密码或口令只回答关于所配置服务器或密钥的提问，每个 `ssh` 进程只回答一次；跳板机和两步验证的提问得不到任何秘密。早于 8.4 的 OpenSSH 客户端不说明提问来自哪台服务器，因此不使用 keyboard-interactive 登录；经跳板机或代理命令连接时也不启用 askpass 程序。登录或主机密钥被拒绝后，自动重连即停止。`readHostKey` 返回未知服务器密钥的 SHA-256 指纹，只有把用户接受的指纹传回时才保存密钥；发生变化的密钥一律拒绝。

一次辅助会话只用一个 OpenSSH 客户端：管理调用和所有程序流都经过它。服务器无需允许端口或套接字转发。`SshSessionPool` 在检查服务器、准备环境和启动辅助程序之间保留已登录的客户端，因此首次连接只登录一次。登录最长可用 60 秒；连接端口限时 15 秒；每条准备命令各自限定无响应时间。每 5 秒一次的保活用于发现断开的连接。HTTP 代理环境变量不会传给 SSH。检查时会按 SHA-256 报告服务器上已有哪些 helper 文件；缺失或内容不同的文件由启动 helper 的同一条命令写入，检查显示的延迟是一个往返时间。

同时运行多个 VPN 工具时，对有多个地址的主机名会并行尝试，把先回应的地址交给 OpenSSH，主机密钥仍按主机名查找；`ProxyJump` 或 `ProxyCommand` 由客户端处理。`diagnoseSshRoute` 可指出缺少 Tailscale 或 NetBird 路由（`100.64.0.0/10`）、代理工具给出的占位地址（`198.18.0.0/15`）、端口关闭、主机名无法解析或服务器响应缓慢。

安装 [SSH helper 可执行文件发行包](../ssh-helper-runtime/README.zh.md)，或已构建的 helper 脚本及其匹配的 Node 依赖。运行时必须位于工作区和可写临时目录之外，也必须位于后端会替换的临时目录树之外，例如 bwrap 的私有 `/tmp`；工作区仍可位于 `/tmp` 下。摘要校验在辅助程序启动后发现非预期的已安装产物；它不能保证可写部署文件的执行安全，也不能认证恶意 SSH 主机。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `host` | 必填 | 已有的 OpenSSH 主机别名 |
| `knownHostsFile` | 省略 | 部署方提供的已验证主机密钥文件的绝对路径。指定后须用实际主机名或 IP 直连，忽略 OpenSSH 配置与其他主机密钥文件，禁止 `accept-new` 和 `proxyJump`，不会写入密钥文件。 |
| `launch` | 必填 | `{ kind: "executable" }`，或 `{ kind: "node-script", node: "/absolute/node" }` |
| `helper`、`workspace` | 必填 | 远端 helper 入口和默认工作区的绝对路径 |
| `helperHash` | 必填 | 已安装辅助程序入口的小写 SHA-256 |
| `launch.bootstrapPath`、`launch.bootstrapHash` | 省略 | 成对提供的远端 PTC 脚本及摘要；仅用于 `node-script` |
| `requestTimeoutMs` | `30000` | 连接与管理请求的截止时限，范围为 1 至 2,147,483,647 毫秒 |
| `maxFrameBytes` | `67108864` | 每条 JSON 消息的负载上限，最大为 64 MiB |
| `maxPending` | `128` | 普通未完成请求的数量上限；心跳与有界清理请求使用预留容量 |
| `leaseMs` | `30000` | 辅助进程心跳租期，范围为 3000 至 600000 毫秒 |

将验证后的 `ctx.ssh.ptcLaunch` 作为 [`NodePtcRuntime`](../../ptc-runtime/ptc-runtime-node/README.zh.md) 的 `launch` 配置。可执行文件部署包含 worker；脚本部署使用 PTC 时需要两个引导字段，仅使用文件系统和 Bash 时可以省略。脚本引导未配置时，getter 会拒绝访问。调用方提供 `ptcBootstrap` 时，`bootstrapRemoteHelper` 会填写这两个字段：它把 worker 源码保存在 `~/.cache/orsus` 中的 helper 旁边，并在握手时校验其摘要。客户端在就绪前拒绝不匹配的协议版本、运行形式和 helper 摘要。

`bootstrapRemoteHelper` 通过 `/bin/sh` 在服务器上查找 `node`，不运行任何登录脚本：`PATH`，nvm、fnm、volta、asdf、mise、n、conda、Homebrew、snap 与 `~/.local` 的目录，以及 `~/.cache/orsus`。它依次询问版本（以版本号命名的目录优先，从新到旧），每次调用限时三秒，取第一个能运行辅助程序的版本（22.14 及以上，23 系列为 23.7 及以上）。同时建立的多个连接共用一次下载，连接同一服务器时共用一次传输。服务器上一个也没有时，传入了 `runtime` 的调用方会得到固定版本的官方发行版（`linux` 或 `darwin`，`x64` 或 `arm64`）：本机通过 Orsus 的代理设置下载一次，校验 SHA-256，再经 SSH 把程序及其许可证发送到 `~/.cache/orsus/node-<version>`。服务器不需要联网，也不需要管理员权限，但需要有 `gzip` 和 `tar`。传输没有总时限，通过 `onProgress` 报告进度，取消即停止。无法运行它的服务器（musl、早于 2.28 的 glibc、早于 13.5 的 macOS、其他处理器、空间不足、`noexec`）只提供文件访问，结果中的 `limit` 说明原因。

服务器账户的启动文件可能在命令之前输出内容（`.bashrc` 里的 `echo`、conda 的提示）。客户端让服务器先打印一个随机标记，只读取标记之后的数据，最多跳过 1 MiB；标记始终没有出现时，错误信息会给出服务器打印的内容。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

辅助程序以 `mux` 参数启动：`[长度][流编号][类型][数据]` 格式的帧在 0 号流上承载管理 RPC，每条程序管道另用一条流，各有 256 KiB 窗口，因此无人读取的流只阻塞自己。程序 stdout 无法伪造管理回复。SSH 传输拥塞会影响所有流。

每个流预留项都有一个随机 256 位 TLS 预共享密钥，仅由管理 RPC 传递。TLS 认证两端并保护流中的每个字节；密钥绝不作为流前缀发送。套接字目录为私有目录（`0700`），套接字使用 `0600` 权限。替换可写套接字路径无法冒充端点或获知流密钥；攻击者仍可中断服务或转发不透明的 TLS 记录。

连接释放会结束客户端，并等待尚在建立的流结束，再删除本地资源。传输丢失会拒绝待处理操作并使当前会话失效。辅助进程在 SSH EOF、终止信号或心跳到期时启动托管清理。启用 `autoReconnect` 时，`ReconnectingRemoteHelperConnection` 仅以有界指数退避重连控制/管理会话；在途不可逆操作绝不会自动重放，其远端结果在对账前保持未知。

启动或进程结果失败后，预留项在原生进程范围清空后释放；有界完成缓存保留原始拒绝结果，供后续读取。辅助程序关闭也会等待已在进行的端点与目录清理。

终端启用 shell 活动观察时，根进程退出会保留 reservation 及其剩余工作。活动 RPC 继续访问 provider；明确终止时先等待进程范围完全停稳，再释放端点并记录完成结果。helper 连接卸载和租约到期仍保留原有的终止权限。

连接会禁用 helper 的 SIGUSR1 调试器激活：脚本调用使用 `--disable-sigusr1`，可执行文件调用通过 `NODE_OPTIONS` 提供该标志。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [SSH 子系统](../../../docs/subsystems/ssh.zh.md) — 执行坐标、传输语义及生命周期归属。
- [POSIX SSH 决策](../../../.agents/notes/implemented/architecture/2026-09-11-posix-ssh-runtime.zh.md) — 理由、替代方案及必要验证。

-----

<a id="model-experience"></a>
## 模型体验

无，因为主机别名、认证与流能力令牌属于私有部署细节，每项面向模型的操作均由消费方负责。

#### KV Cache 影响

本提供方不贡献请求前缀内容。面向模型的工具与结果由消费方负责。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- 在途不可逆操作绝不会跨重连自动重放；调用方必须显式对账未知结果。
- 辅助程序自动引导仅面向 POSIX（`linux`/`darwin`）远端主机。无法运行辅助程序的主机使用仅支持文件操作的回退方式；命令、终端和 PTC 在该主机上会失败，并说明原因和应安装什么。
- 自带的 Node.js 是 `node-runtime.ts` 中固定的版本；更早的版本会保留在 `~/.cache/orsus` 中，直到有人删除。
- Web 工作区界面的路径仍假定可访问主机文件系统；请使用 headless 或所有消费方都遵守提供方路径语义的自定义组合。
- TLS 流密钥不防御远端操作系统级进程内存检查或调试。文件效果策略保留所选沙箱后端的限制。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
