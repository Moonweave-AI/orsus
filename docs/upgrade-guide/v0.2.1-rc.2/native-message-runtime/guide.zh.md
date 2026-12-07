---
kind: upgrade-guide
description: 消息插件的持久化配置需要经过校验的原生 SQLCipher 可执行程序。
---

# 使用原生消息运行时

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-experimental-messages` 的持久化配置使用 Rust SQLCipher 进程，不再打开 Node SQLite。设置组件保持活跃，`runtimeEnabled` 默认为 false；允许查询之前，工具拒绝读取。激活持久化存储时需要 `native` 配置。运行时或授权范围的已接受变更，在下一次查询前替换旧进程。`:memory:` 仍是显式合成测试模式。已有明文 `messages.sqlite` 文件不会被自动读取、转换或删除。

原生查询 JSON 在 `accounts` 下分组返回结果；返回的消息 ID 是不透明的原生 ID。内部 `executeQuery` 调用方需要等待其 promise。同步 `openService` 辅助函数只接受 `:memory:`。直接调用 `apply` 时传入 `Config` schema 返回的动态根引用。

原生存储向前迁移至 schema 6，包含持久化来源启用意图、QQ 原始收件记录和历史游标。旧原生程序拒绝打开已升级的存储；激活前请保留私有备份。 升级后删除采集记录时，系统会删除其已存附件，并保留消息标识，防止后续采集或导入恢复相同记录。

在 macOS Desktop 安装包中，将可执行文件和 SHA-256 两项同时留空，可选用经过校验的随包消息服务和微信读取器。显式配置的路径和 SHA-256 优先。可选的文章索引使用独立加密库。消息数据库仍使用 schema 6，消息和检查点仍可由支持该版本的服务读取。

## 迁移

1. 保留已有明文数据库及其授权来源导出。不要将其重命名为 `messages.sqlcipher`。
2. 将 `native.executable` 和 `native.sha256` 一并留空以使用经过校验的 Desktop 随包服务，或填写[已校验原生服务](../../../../packages/experimental/messages/service-rs/README.zh.md)的绝对路径及摘要。为 `native.timeoutMs`、`native.maxInflight` 和 `native.stopTimeoutMs` 设置正数上限。现有显式配置已获所需系统凭据授权时，保留该配置。
3. 设置 `runtimeEnabled: true`，并保留已授权的 `accountIds`、`conversationIds` 和私有 `home` 配置。激活插件前解锁系统凭据库。服务创建自己的加密 `messages.sqlcipher`，不会回退到明文。
4. 验证版本握手和授权消息查询成功。只通过已实现的授权导入路径重新导入来源数据；实验性明文数据库暂不支持自动迁移。

微信读取器与原生服务必须一起升级：读取器新增按表提交的进度帧。保留同一加密存储和来源 ID，才能继续使用增量位置。旧存储首次扫描会建立位置，后续启动从这些位置继续，并单独重试未完成媒体。旧读取器不支持此增量恢复。
