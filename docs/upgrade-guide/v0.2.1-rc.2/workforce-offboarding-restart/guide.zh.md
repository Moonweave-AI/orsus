---
kind: upgrade-guide
description: "劳动力离职会冻结仍处于离职中的常驻成员的准入，并把凭证授权写入新的存储域。"
---

# 劳动力离职重启与凭证授权

[English](guide.md) | 中文

## 变更

如果 Host 在劳动力记录进入 `offboarding` 之后、常驻成员准入冻结之前停止，重启后该成员仍可能打开线程。现在离职 Host 在启动时会暂停职责，并冻结所有劳动力记录仍为 `offboarding` 的常驻成员的准入，而且这发生在发布 `ctx.workforceOffboardingHost` 之前。

通过随包提供的角色组装器复聘时，会按最新章程恢复该常驻成员。常驻成员的凭证授权存放在新域 `workforce_credential_grant`。离职将这些授权标为已撤销。之后的复聘只安装新批准列出的凭证名称，每个名称使用新的 id。已撤销的 id 保持撤销。共享提供方密钥继续保留。

## 迁移

1. 重启 Host。不需要修改文件；离职 Host 打开时会创建新域。
2. 确认仍处于 `offboarding` 的常驻成员不能打开线程，并且一次复聘批准会进入 `assembly`，且只带有该批准列出的凭证名称。
3. 见[劳动力包参考](../../../../packages/experimental/workforce/README.zh.md)。
