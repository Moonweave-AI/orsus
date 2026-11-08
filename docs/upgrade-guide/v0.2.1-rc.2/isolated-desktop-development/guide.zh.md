---
kind: upgrade-guide
description: "自定义 Desktop 开发数据路径现在使用独立实例，未指定的数据目录也有独立的默认路径。"
---

# 自定义 Desktop 开发数据路径会选择独立实例

[English](guide.md) | 中文

## 变更

以前，只设置 `DSH_HOME` 或 `DSH_DESKTOP_USER_DATA_DIR` 时，另一个目录仍使用标准 Desktop 开发路径。现在，启动器为自定义实例的未指定目录分配独立的默认路径。在 macOS 上，自定义实例拥有单独的应用包，标准的 `Cantilune Dev.app` 继续使用标准 profile 并处理原 URL 协议。

## 迁移

1. 如果自定义启动依赖原先隐式选择的目录，请同时将 `DSH_HOME` 和 `DSH_DESKTOP_USER_DATA_DIR` 指向要使用的目录。标准路径相对于工作区分别为 `apps/desktop/.desktop-build/development/home` 和 `apps/desktop/.desktop-build/development/electron-user-data`。
2. 运行 `pnpm run start:desktop`，确认启动器打印的 `DSH_HOME` 和 `userData` 路径符合预期。要从 Finder 重新打开标准 macOS profile，请选择 `.desktop-build/development` 下的 `Cantilune Dev.app`。已有的标准应用包可使用同一工作区中匹配的已准备运行时重新打开。
