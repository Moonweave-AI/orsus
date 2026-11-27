---
kind: upgrade-guide
description: "劳动力离职升级常驻成员存储，以持久化与审批绑定的准入冻结。"
---

# 劳动力离职重启与凭证授权

[English](guide.md) | 中文

## 变更

过去，如果常驻成员的准入在冻结前中断，处于 `offboarding` 的常驻成员仍可能打开线程。现在 Workforce 启动时，为已处于 `offboarding` 的记录补建缺失的冻结。

在对账结束之前，常驻成员的线程打开和职责投递都被拒绝；之后，劳动力记录为 `offboarding` 或 `archived` 的常驻成员继续被拒绝：`ctx.residents.openThread` 以 `ResidentAdmissionDenied` 拒绝，`ctx.duties.deliver` 以原因 `lifecycle` 丢弃事件。常驻成员的凭证读取和记录替换会对台账管理的名称查询同一份授权台账。只要存在任何一行台账记录，该名称即为受管；常驻成员此时需要对该确切名称的有效授权，已撤销的授权永远不授权。此前没有任何检查；没有台账记录的名称（提供方 API 密钥）以及此前聘用、没有台账行的常驻成员保持原有访问。在发起 Agent 之外的调用不受限制。

自定义 `CredentialProvider` 子类现在必须实现受保护的 `resolveCredential`、`readCredentialRecord` 和 `modifyCredentialRecord`，而不是覆盖 `resolve`、`readRecord` 和 `modifyRecord`。

常驻成员的凭证授权存放在域 `workforce_credential_grant`。撤销常驻成员会将其授权标为已撤销，已撤销的 id 保持撤销。共享提供方密钥继续保留。离职流程见[已移除的组织流程](../retired-organization-workflows/guide.zh.md)。

## 迁移

1. 停止使用该配置文件的旧版 Host，再用同一配置文件启动新版 Host。它会将 `resident` 存储单元从版本 1 或 2 升级到版本 3，并保留现有准入暂停。旧版 Host 会拒绝打开版本 3。无需修改文件。Workforce 打开时会创建凭证授权域。
2. 如果你继承了 `CredentialProvider`，请把三个覆盖方法改名为受保护的 `resolveCredential`、`readCredentialRecord` 和 `modifyCredentialRecord`。
3. 确认仍处于 `offboarding` 的常驻成员不能打开线程。
4. 见[劳动力包参考](../../../../packages/experimental/workforce/README.zh.md)。
