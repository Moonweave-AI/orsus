---
description: "在 sdk-minimal profile 上把看门狗监视器作为独立 orsus 进程运行的 profile 层。"
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-watchdog-profile

[English](README.md) | 中文

## 概述

`orsus-experimental-watchdog-profile` 把 [watchdog](../watchdog/README.zh.md) 监视器作为独立的 `orsus` 进程运行。该层在 `sdk-minimal` profile 上插入一行 `watchdog`；该 profile 提供进程外壳，但不提供 Host 的任何服务。该进程不持有 Session、凭据或存储访问权限，通过 SDK 和受限的 watchdog Gateway 端点操作 Host。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 启动监视器

只有 `orsus` 能启动监视器；本包没有 bin。导出 Host 使用的看门狗专用凭据，把本包加入 `sdk-minimal` profile，并在 stdin 保持打开的情况下启动：

```sh
export ORSUS_WATCHDOG_TOKEN="$(cat /path/to/token)"
orsus plugin --profile sdk-minimal add @moonweaveai/orsus-experimental-watchdog-profile
sleep infinity | orsus --profile sdk-minimal
```

`sdk-minimal` 运行时在 stdio 上提供其 JSON-RPC 对端，并在 stdin 关闭时干净退出，退出码为 0。请在会于退出后重启它的监督者下运行该命令；`restartOnHeartbeatTimeout: true` 会让监视器在 Host 宕机后以 `SIGTERM` 结束自身，以供此用途。监视器对每条触发的规则和每个失败的 Host 请求向标准错误写一行。

### 配置

该行的默认值即[监视器设置](../watchdog/README.zh.md#use-this-package)：`hostHeartbeatTimeoutSeconds` 为 60，`stuckTurnMinutes` 为 30，`loopRepeatThreshold` 为 4，`breakerWindowMinutes` 为 15，`externalSendRateLimit` 为 5，`checkIntervalSeconds` 为 5，`hostUrl` 为 `http://127.0.0.1:3080`。通过以行 id `watchdog` 为目标的用户 patch 覆盖任一值。令牌只从 `tokenEnv` 指定的环境变量读取。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节</summary>

本包的运行时内容是 [`cordis.patch.yml`](cordis.patch.yml)。其行加载 `@moonweaveai/orsus-experimental-watchdog/monitor`，该插件不声明任何注入服务，因此可在极简树中挂载。[`verify-application-entrypoints`](../../../scripts/verify-application-entrypoints.ts) 保持[应用启动](../../../docs/architecture.zh.md)规则：本包不添加 bin、可执行源文件或根脚本。进程级测试用此 patch 启动 `orsus --profile sdk-minimal`，对接启用了真实 Connection 和 Gateway 的无密钥 Host。测试检查循环轮次的取消、标准错误上的宕机记录，以及 stdin 关闭后的退出码。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Watchdog](../watchdog/README.zh.md) 定义规则、凭据配置和 Host 服务。
- [SDK minimal](../../bundle/sdk-minimal/README.zh.md) 是基础 profile。

<a id="model-experience"></a>
## 模型体验

无，因为监视进程不运行模型，也不贡献模型上下文。

#### KV Cache 影响

本包不增加请求 token，因此既不延长也不破坏可复用的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些是当前包的约束，不是任务积压列表：

- **stdin 必须保持打开。** `sdk-minimal` 运行时在 stdin 到达文件末尾时结束；该管道由监督者负责。
- **不会自动重启 Host。** 宕机会被报告，并在配置时仅重启监视器。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
