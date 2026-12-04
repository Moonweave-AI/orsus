---
kind: upgrade-guide
description: "常驻成员不能再读取没有其有效授权的凭证名称；此前从未被任何授权提及的名称是可读的。"
---

# 劳动力凭证默认拒绝

[English](guide.md) | 中文

## 变更

过去，授权台账（`workforce_credential_grant`）中没有记录的凭证名称，在首次授权发出之前，所有常驻成员都能读取。现在，常驻成员只能通过对该确切名称的有效授权，或该名称列在新的 Workforce 设置 `credentials.residentOpenNames` 中，才能读取或替换它。从未被任何授权提及的名称一律拒绝。

该规则适用于常驻成员的所有凭证访问：在常驻发起者（包括其子代理和分叉）之下的 `ctx.credentials.resolve`、`readRecord` 和 `modifyRecord`，以及常驻成员所属环境经由 `environment-egress` 的凭证网关和 git 远程。未挂载 Workforce 授权台账的 Host 上，常驻成员所属环境的所有凭证都被拒绝。没有发起 Agent 的调用和人类成员访问不变。`ResidentCredentialGrants.manages` 被 `permits(resident, credential)` 取代。

受影响：运行常驻成员且依赖原有开放默认的 Host，包括常驻回合中读取的模型提供方密钥。

## 迁移

1. 列出常驻成员使用的名称，例如 `CANTILUNE_API_KEY` 或 `GITHUB_TOKEN`。
2. 对所有常驻成员都可读取的提供方密钥或基础设施引用，把它加入 `cordis.yml` 中 `workforce` 插件行：
   `config: { credentials: { residentOpenNames: [CANTILUNE_API_KEY] } }`。
3. 对只允许部分常驻成员使用的密钥，通过获批的 `ctx.workforceCredentialGrants.install(resident, approval, ['NAME'])` 授权。
4. 如果你调用了 `manages(credential)`，改为调用 `permits(resident, credential)`。
5. 确认常驻成员无法解析从未授权的名称，授权后可以解析，`revokeResident` 之后再次失去。参见 [workforce 包参考](../../../../packages/experimental/workforce/README.zh.md)。
