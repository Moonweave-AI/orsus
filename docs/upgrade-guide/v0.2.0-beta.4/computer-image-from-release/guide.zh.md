---
kind: upgrade-guide
description: "代理电脑现在从发行版获取 Orsus 桌面镜像，Orsus 可在 Windows 和 Linux 上启动引擎。"
---

# 放行电脑镜像下载

[English](guide.md) | 中文

## 变更

引擎缺少的 `orsus/env-gui@sha256:…` 引用不再从镜像仓库拉取，也不经镜像加速源。桌面应用从发行版下载其 `computer-image.json` 指定的归档；没有该文件的宿主无法获取镜像。未设置 `socketPath` 或 `DOCKER_HOST` 时，Orsus 仍优先使用正在运行的引擎；否则在你要求时，可在 Linux 上启动 rootless Podman，或在 Windows 上建立自己的 WSL2 发行版（`orsus-computer`）。`environment-docker` 新增键：`computerImagePin`、`computerDirectory`、`imageDownloadAttempts`、`engineStartTimeoutMs`、`wslDistribution`、`wslSource`、`wslSetupTimeoutMs`。

## 迁移

1. 允许网络下载发行版资产，或在使用前自行在引擎上加载镜像。
2. 不使用桌面应用时，加载自己的镜像，或将 `computerImagePin` 指向发行版的固定文件。
3. 只想使用自己的引擎时，设置 `socketPath` 或 `DOCKER_HOST`。
4. 在设置中确认代理电脑已就绪，然后打开一台验证。
