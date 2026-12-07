---
kind: upgrade-guide
description: "Space 企业登录从接受 SAML 断言的 Remote 改为由浏览器发起的 SAML 交换。"
---

# Space SAML 使用浏览器登录

[English](guide.md) | 中文

## 变更

`space/loginSaml` 原先接受 Remote 调用者直接提供的断言。Space 企业登录现在从 Web 成员登录对话框发起，并依据该浏览器的请求验证身份提供方的响应。各 Space 中已有的 `samlMetadataUrl` 设置继续生效。

## 迁移

1. 移除对 `space/loginSaml` Remote 的直接调用。在 Web Host 上随 Space 界面挂载 `@moonweaveai/cantilune-experimental-space-peer-auth`，并将 `saml.publicBaseUrl` 设为已部署的 Web 基准 URL。
2. 参照[企业浏览器登录](../../../../packages/experimental/space-peer-auth/README.zh.md#enterprise-browser-sign-in)，在身份提供方中配置 Cantilune 的实体 ID、POST 回调及签名设置。
3. 在 Space 成员登录对话框中选择企业 SSO，完成身份提供方验证，确认 Space 显示预期成员。
