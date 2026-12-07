---
kind: upgrade-guide
description: "Docker 环境提供方现在在 /workspace 挂载默认命名卷，环境会多出早期版本不会创建的一个卷。"
---

# Docker 环境提供方挂载默认工作区卷

English | [中文](guide.md)

## 变更

早期版本只挂载环境请求中列出的卷，因此除非请求为 `/workspace` 声明卷，该路径属于只读根文件系统。现在 `@moonweaveai/cantilune-experimental-environment-docker` 为每个环境创建一个命名卷 `<namePrefix>-vol-<id>-workspace-default` 并挂载到 `/workspace`。该卷带有提供方的环境标签，挂起时保留，环境被销毁且未指定 `keepVolumes` 时一并删除。针对同一挂载路径或名为 `workspace-default` 的请求卷会取代它。

受影响的是 Docker 提供方的运维者，以及依赖只读 `/workspace` 的调用方。

## 迁移

1. 要保持早期行为，请在提供方的 `cordis.yml` 配置中设置 `workspaceVolume: false`。
2. 要挂载到其他位置，请把 `workspaceVolumePath` 设为不在辅助进程保留目录内的规范化绝对路径。
3. 已在 `/workspace` 声明卷的请求无需修改。
4. 用 `docker volume ls --filter label=cantilune.environment=<id>` 确认：仅当默认卷启用时才会列出它。
