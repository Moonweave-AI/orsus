---
kind: upgrade-guide
description: "即使本地构建的仓库名相同，Docker 环境也要求镜像符合指定摘要。"
---

# 用摘要指定本地 Docker 构建

[English](guide.md) | 中文

## 变更

过去，Docker 提供方在找不到指定摘要时会接受同一仓库的 `:local` 标签。现在只认指定摘要。缺少的 `orsus/env-gui@sha256:…` 引用由发行版的[电脑镜像](../computer-image-from-release/guide.zh.md)提供；缺少的其他镜像会被拉取，若设置了 `pull: never` 禁止下载，则创建失败。

## 迁移

1. 在目标引擎上运行 `docker image inspect --format '{{.Id}}' orsus/env-gui:local`，将示例标签替换为本地构建的标签。
2. 对于本地构建，使用上一步的仓库名和镜像 ID，在 `cordis.yml` 的环境配置中将 `defaultImage` 设为 `orsus/env-gui@sha256:<hex>`。对于仓库发布的构建，保留仓库摘要，在该引擎上加载相应镜像。
3. 新建环境，运行 `docker inspect --format '{{.Image}}' <container>`，确认返回预期的镜像 ID。
