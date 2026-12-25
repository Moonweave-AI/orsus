---
kind: upgrade-guide
description: "Host 对 Session 操作强制执行 Space 角色，已登录账户不再以 Space owner 身份行事。"
---

# Host 在 Session 中强制执行 Space 角色

[English](guide.md) | 中文

## 变更

- guest 无法在 Space 的 Session 中发送、停止或批准；Host 拒绝该调用。
- 只有 owner 或 admin 能恢复其他成员的 Session，member 仍可恢复自己的。
- 账户登录时，Host 本机使用者拥有该账户的角色，并记为该账户。
- Gateway 监听器可通过新的 `remote/admit-call` waterfall 拒绝调用。

## 迁移

1. 需要在 Session 中操作的人，应授予 member 角色。
2. 要在 Host 本机管理 Space，请以该 Space 的 owner 账户登录。
