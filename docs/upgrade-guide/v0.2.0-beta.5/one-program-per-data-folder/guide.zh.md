---
kind: upgrade-guide
description: "同一数据文件夹上的第二个 Orsus 程序（例如与桌面应用并行的 `orsus web`）现在会启动失败，而不是共用数据库。"
---

# 一个数据文件夹只运行一个 Orsus 程序

[English](guide.md) | 中文

## 变更

此前，桌面应用与 `orsus web` 可以在同一数据文件夹上同时运行。两者各自持有 `storages/orsus.sqlite` 的视图，因此可能相互覆盖记录。现在先启动的程序占用数据库，第二个程序等待 `ownerWaitMs`（8 秒）后启动失败，并说明持有者及其进程号。`storages/` 中还会出现 `orsus.sqlite.owner-lock`、`orsus.sqlite.owner.json`，以及 `orsus.sqlite.backups/` 中的备份。

## 迁移

1. 关闭两个程序中的一个，或继续使用占用文件夹的那个。
2. 若确实需要同时运行两个，用 `ORSUS_HOME` 为第二个指定独立的数据文件夹。
3. 如需调整备份份数或频率，在 `@moonweaveai/orsus-storage-sqlite` 的 `config` 中设置 `backupKeep` 或 `backupIntervalMs`（`0` 表示不备份）。
4. 启动第二个程序进行验证：它会说明哪个程序占用了文件夹。
