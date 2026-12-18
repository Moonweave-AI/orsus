# 计算机操作

[English](computer-use.md) | 中文

Orsus 将电脑操作发送到调用智能体绑定的桌面。Cua Driver 指可选的上游集成。


[macOS CUA 提供方](../../packages/experimental/cua-macos/README.zh.md)使用[共享 CUA 对象与执行器](../../packages/experimental/cua/README.zh.md)，通过 User Questions 和配置档设置执行应用授权。

## 选择提供方

挂载[电脑操作注册表](../../packages/computer-use/computer-use/README.zh.md)和目标环境对应的提供方。两种上游 Cua Driver 集成都须显式启用。

| 提供方 | 运行时 |
|---|---|
| [Cua Driver MCP](../../packages/experimental/computer-use-cua-driver-mcp/README.zh.md) | 通过 MCP 连接已安装的 `cua-driver` 可执行文件 |
| [Cua Driver 原生](../../packages/experimental/computer-use-cua-driver-native/README.zh.md) | 随 npm 依赖安装的平台原生运行时 |
| [环境桌面](../../packages/experimental/computer-use-env/README.zh.md) | 在绑定给智能体的环境内运行的虚拟 Linux 桌面 |
| [本机屏幕](../../packages/experimental/computer-use-host-screen/README.zh.md) | 操作系统授权且支持用户接管的本机显示器 |

`ctx.computerUse.resolveFor` 根据智能体的隔离模式选择优先级最高的适用提供方。本机和隔离环境提供方可以共存，`any` 注册独占。重名或同范围同优先级的注册会被拒绝。同时只能有一个提供方发布共享的 `cua` 工具。缺少执行器时，隔离目标无法向本机发送操作。

## 生命周期和桌面共享

提供方在关闭工具和自有资源期间保留注册。启动失败会释放此次尝试的注册。MCP 提供方在重连期间保留注册。

[屏幕会话](../../packages/experimental/screen-session/README.zh.md)在用户接管和等待审批时暂停派发操作。停止会取消待执行的工作，无法撤销操作系统已收到的输入。[智能体浏览器标签页](../../packages/experimental/browser-use-electron-tab/README.zh.md)使用独立分区，人工登录时锁定智能体输入。

## 结果和平台要求

工具使用常规执行流程和 Session 日志。支持图像的模型路由在挂载附件存储时接收持久化截图；不支持图像的路由接收现有 MCP 图像诊断。提供方 README 负责说明安装、权限和平台限制。

## 环境桌面

[`computer-use-env`](../../packages/experimental/computer-use-env/README.zh.md)为绑定到隔离环境的智能体提供该环境内的虚拟桌面，而不是宿主机屏幕。首次 `cua` 调用会在环境回环地址上启动 Xvfb 与 XFCE（或无头 Wayland 合成器）和一个 VNC 服务器；桌面在配置的空闲时间后停止，下一次调用时再次启动。截图、AT-SPI 可访问性树以及 `xdotool` 或 `ydotool` 输入通过远程辅助程序运行，截图与 macOS 提供方使用相同的图像缩放和卸载规则。它注册为唯一的 `ctx.computerUse` 提供方，并复用共享的 `cua` 请求模式和对象 API。没有环境绑定或绑定到宿主机自身世界的智能体会被拒绝。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcomputeruse--computeruseregistry"></a>

### `ctx.computerUse` — `ComputerUseRegistry`

Owns one optional provider registration in the shared computer-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: ComputerUseProviderName): () => Promise<void>
```

Source: [`packages/computer-use/computer-use/src/index.ts`](../../packages/computer-use/computer-use/src/index.ts)
<!-- END GENERATED cordis-surface -->
