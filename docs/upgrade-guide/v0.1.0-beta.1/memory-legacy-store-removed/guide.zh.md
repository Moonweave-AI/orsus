---
kind: upgrade-guide
description: "桌面端发行的运行时包集合移除 @moonweaveai/orsus-experimental-memory-sqlite，统一改用 @moonweaveai/orsus-experimental-memory-pipeline。"
---

# 桌面端运行时移除旧版 `memory-sqlite`

[English](guide.md) | 中文

## 变更

桌面端发行的运行时包集合不再包含 `@moonweaveai/orsus-experimental-memory-sqlite`。桌面端打包与运行时校验会拒绝包含 `@moonweaveai/orsus-experimental-memory-sqlite` 的包集合描述文件、锁文件和物化运行时。

桌面端配置默认运行嵌入式模式的 `@moonweaveai/orsus-experimental-memory-pipeline`（`pipeline.v9`）与 `@moonweaveai/orsus-experimental-memory-embedded`（`<ORSUS_HOME>/memory/agent-memory.sqlite`）。磁盘上已有的旧版 `memory.sqlite` 数据库仍会在首次启动时由 `@moonweaveai/orsus-experimental-memory-embedded` 中的 `migrateLegacyMemorySqlite` 自动迁移；该迁移步骤直接通过 `node:sqlite` 读取旧库并先写出 `.bak.*` 备份，无需在运行时加载 `@moonweaveai/orsus-experimental-memory-sqlite`。

在自定义 `cordis.patch.yml` 覆盖层或本地插件中显式引用 `@moonweaveai/orsus-experimental-memory-sqlite` 的桌面端用户会受到影响，因为桌面端运行时不再提供该包。

## 迁移

1. 从自定义桌面端 `cordis.yml`、`cordis.patch.yml` 覆盖层和配置清单中移除所有引用 `@moonweaveai/orsus-experimental-memory-sqlite` 的插件行或依赖声明。
2. 改用 `@moonweaveai/orsus-experimental-memory-pipeline`，配置 `storageMode: embedded`、将 `path` 设为 `<ORSUS_HOME>/memory/agent-memory.sqlite`，并将 `legacySqlitePath` 指向原有的 `memory.sqlite` 文件（默认桌面端组合已包含此配置）。
3. 启动一次 Orsus 以对已有 `memory.sqlite` 执行先备份后迁移，随后确认旧数据库旁已生成 `.bak.*` 备份文件，且原有记忆可在“记忆”页面或 `ctx.memory.listFacts()` 中读取。
4. 校验桌面端构建或自定义打包目录时，运行 `node apps/desktop/scripts/memory-release-smoke.mjs --check-closure-only`（检查预准备的桌面端目录时可附加 `--desktop-dir <dir>`），确认输出的 JSON 包含 `"legacySqliteExcluded":true`。
