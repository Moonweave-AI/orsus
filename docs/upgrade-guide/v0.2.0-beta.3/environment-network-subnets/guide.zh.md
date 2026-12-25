---
kind: upgrade-guide
description: "每台 Docker 智能体计算机的内部网络现在从可配置的私有范围中取一个小子网。"
---

# 智能体计算机网络使用独立的子网范围

[English](guide.md) | 中文

## 变更

- `docker` 环境提供方为每个新的内部网络分配 `10.213.0.0/16` 中的一个 `/28` 子网，而不是 Engine 默认地址池中的地址块。已有网络保留原子网。
- `@moonweaveai/orsus-experimental-environment-docker` 新增设置 `networkSubnetRange`、`networkSubnetPrefix` 和 `networkSubnetAttempts`。
- 范围已满时，环境创建以 `ENVIRONMENT_CAPACITY` 失败。
- `EngineClient.createInternalNetwork` 的第三个参数现在是子网，位于取消信号之前。

## 迁移

1. 如果您的主机、VPN 或其他工具使用 `10.213.0.0/16` 中的地址，请将 `networkSubnetRange` 设为未被占用的私有范围。
2. 调用 `createInternalNetwork` 的代码需传入 CIDR 记法的 IPv4 子网。
3. 确认方法：创建一台智能体计算机，用 `docker network inspect` 查看其网络。
