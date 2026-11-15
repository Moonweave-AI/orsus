---
kind: upgrade-guide
description: "劳动力离职会冻结仍处于离职中的常驻成员的准入，并把凭证授权写入新的存储域。"
---

# 劳动力离职重启与凭证授权

[English](guide.md) | 中文

## 变更

如果 Host 在劳动力记录进入 `offboarding` 之后、常驻成员准入冻结之前停止，重启后该成员仍可能打开线程。现在离职 Host 在启动时会暂停职责，并冻结所有劳动力记录仍为 `offboarding` 的常驻成员的准入，而且这发生在发布 `ctx.workforceOffboardingHost` 之前。

在对账结束之前，常驻成员的线程打开和职责投递都被拒绝；之后，劳动力记录为 `offboarding` 或 `archived` 的常驻成员继续被拒绝：`ctx.residents.openThread` 以 `ResidentAdmissionDenied` 拒绝，`ctx.duties.deliver` 以原因 `lifecycle` 丢弃事件。常驻成员的凭证读取和记录替换会对台账管理的名称查询同一份授权台账。只要存在任何一行台账记录，该名称即为受管；常驻成员此时需要对该确切名称的有效授权，已撤销的授权永远不授权。此前没有任何检查；没有台账记录的名称（提供方 API 密钥）以及此前聘用、没有台账行的常驻成员保持原有访问。在发起 Agent 之外的调用不受限制。

自定义 `CredentialProvider` 子类现在必须实现受保护的 `resolveCredential`、`readCredentialRecord` 和 `modifyCredentialRecord`，而不是覆盖 `resolve`、`readRecord` 和 `modifyRecord`。

通过随包提供的角色组装器复聘时，会按最新章程恢复该常驻成员。常驻成员的凭证授权存放在新域 `workforce_credential_grant`。离职将这些授权标为已撤销。之后的复聘只安装新批准列出的凭证名称，每个名称使用新的 id。已撤销的 id 保持撤销。共享提供方密钥继续保留。

## 迁移

1. 重启 Host。不需要修改文件；离职 Host 打开时会创建新域。
2. 如果你继承了 `CredentialProvider`，请把三个覆盖方法改名为受保护的 `resolveCredential`、`readCredentialRecord` 和 `modifyCredentialRecord`。
3. 确认仍处于 `offboarding` 的常驻成员不能打开线程，并且一次复聘批准会进入 `assembly`，且只带有该批准列出的凭证名称。
4. 见[劳动力包参考](../../../../packages/experimental/workforce/README.zh.md)。
