---
kind: upgrade-guide
description: "SSH 文件系统、子进程与沙箱提供方包改名为 remote-helper 包，辅助程序协议与模式导出迁移至 @moonweaveai/cantilune-remote-helper。"
---

# SSH 提供方包改名为 `*-remote-helper`

[English](guide.md) | 中文

## 变更

三个远端执行提供方包已改名，以支持任意 `HelperTransport` 而非仅限 OpenSSH；共享协议、校验模式、TLS-PSK 流认证、产物校验与租期辅助函数也已从 `@moonweaveai/cantilune-ssh` 迁移至 `@moonweaveai/cantilune-remote-helper`。

| 原包名或导出 | 替代项 |
|---|---|
| `@moonweaveai/cantilune-fs-ssh`（`SshFileSystem`） | `@moonweaveai/cantilune-fs-remote-helper`（`RemoteHelperFileSystem`） |
| `@moonweaveai/cantilune-subprocess-ssh`（`SshSubprocessRuntime`） | `@moonweaveai/cantilune-subprocess-remote-helper`（`RemoteHelperSubprocessRuntime`） |
| `@moonweaveai/cantilune-sandbox-ssh`（`SshSandboxProvider`） | `@moonweaveai/cantilune-sandbox-remote-helper`（`RemoteHelperSandboxProvider`） |
| `@moonweaveai/cantilune-ssh/protocol`、`@moonweaveai/cantilune-ssh/schemas` | `@moonweaveai/cantilune-remote-helper` |
| `@moonweaveai/cantilune-ssh/src/protocol`、`/src/schemas`、`/src/stream-security`、`/src/verification`（`dsh-ssh` 的 `./src/*` 导出） | `@moonweaveai/cantilune-remote-helper/src/protocol`、`/src/schemas`、`/src/stream-security`、`/src/verification`（其自身的 `./src/*` 导出），或 `@moonweaveai/cantilune-remote-helper` 根入口的同名导出 |

每个改名后的提供方都接受可选的 `config.connection` 字符串（默认 `'ssh'`），用于指定 `ctx.remoteHelper` 中的具名连接或同名 Cordis 服务，而不是指定 SSH 主机别名。通过 `@moonweaveai/cantilune-ssh` 运行时的行为保持不变。在自定义 `cordis.yml` 配置组合、补丁层或直接包导入中引用旧包名的部署会受影响。

## 迁移

1. 在自定义 `cordis.yml` 配置组合、覆盖层与 `package.json` 清单中替换旧包名（`config.connection` 默认为 `"ssh"`，搭配 `@moonweaveai/cantilune-ssh` 时可省略）：

```yaml
- id: fs
  name: "@moonweaveai/cantilune-fs-remote-helper"
- id: subprocess
  name: "@moonweaveai/cantilune-subprocess-remote-helper"
- id: sandbox
  name: "@moonweaveai/cantilune-sandbox-remote-helper"
```

2. 将 TypeScript 导入中的 `SshFileSystem`、`SshSubprocessRuntime` 与 `SshSandboxProvider` 更新为 `RemoteHelperFileSystem`、`RemoteHelperSubprocessRuntime` 与 `RemoteHelperSandboxProvider`，并将 `@moonweaveai/cantilune-ssh/protocol` 或 `@moonweaveai/cantilune-ssh/schemas` 导入替换为 `@moonweaveai/cantilune-remote-helper`。对 `@moonweaveai/cantilune-ssh/src/protocol`、`src/schemas`、`src/stream-security` 或 `src/verification` 的深层导入不再可解析，因为这些模块已不在 `dsh-ssh` 中；请改为从 `@moonweaveai/cantilune-remote-helper/src/<模块>` 或包根入口导入。
3. 重新安装依赖并启动配置组合，确认在配置的远端连接上无缺包错误且检查通过。
