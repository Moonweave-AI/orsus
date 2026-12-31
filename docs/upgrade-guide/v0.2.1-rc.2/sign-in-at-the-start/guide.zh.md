---
kind: upgrade-guide
description: "Orsus 只在开始时要求登录一次，应用内的页面不再提供登录。"
---

# 只在开始时登录

[English](guide.md) | 中文

## 变更

- Orsus 内部的页面没有登录 Orsus、切换账号或切换 Space 成员的按钮。Orsus 在开始时要求登录，之后只在退出登录或登录已结束时再次要求。
- `ctx.uiSpaceMembers.openSignIn()` 由 `retry()` 取代。它重新读取 Space 及其成员，如果仍然没有成员，则打开开始时的登录。
- `@moonweaveai/orsus-client-ui-primitives` 导出 `MemberPageNotice` 与 `memberPageRetry`，取代 `MemberSignInGate` 与 `signInOpener`。

## 迁移

1. 将 `uiSpaceMembers.openSignIn()` 的调用改为 `uiSpaceMembers.retry()`。
2. 将 `MemberSignInGate` 改为 `MemberPageNotice`，并传入 `onRetry` 而不是 `onSignIn`。
3. 从自己的页面中移除登录 Orsus 的按钮。其他服务的登录仍由需要它们的页面提供。
