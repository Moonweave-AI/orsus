# Web Push 与 WebSub

[English](push-services.md) | 中文

每个目标单独建一个连接。设备和订阅源标签公开可见，以英文字母或数字开头，可包含英文字母、数字、下划线、点和连字符，最多 64 个字符。请勿在标签、消息和智能体提示中填写凭据。

## Web Push

通过 [OneSignal Web SDK](https://documentation.onesignal.com/docs/en/web-sdk-setup) 注册浏览器并征得用户许可。在插件中添加 Web Push，填写应用 API 密钥、应用 ID、OneSignal 用户 ID、浏览器订阅 ID 和设备标签。此连接使用你的 OneSignal 账号和套餐。

通过 `subscription.status` 检查标签、浏览器类型和授权状态。核对设备、标题和正文后再批准 `notifications.send`。Orsus 会[再次核对用户](https://documentation.onesignal.com/reference/view-user)，只向[一个启用的网页订阅](https://documentation.onesignal.com/reference/push-notification)发送通知。通知 ID 表示服务商已受理。若结果不确定，请先在 OneSignal 检查送达情况再重试。

## WebSub

在你控制的专用 HTTPS 域名上托管[订阅服务](src/apps/websub-gateway.ts)。使用发布方按 [WebSub 标准](https://www.w3.org/TR/websub/)提供的 HTTPS 中心地址和规范主题地址。中心须支持签名投递。网关保存待验证请求、租约到期时间和接收统计，验签后丢弃正文。

### 部署示例

在仓库外创建独立目录，保留相对路径复制[入口](examples/websub/index.ts)、[配置](examples/websub/wrangler.jsonc)和[订阅服务](src/apps/websub-gateway.ts)。每个[具名 Durable Object](https://developers.cloudflare.com/durable-objects/api/namespace/) 通过[同步存储](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)维护一组配置。更换主题时使用新的对象名和回调地址。托管服务可能收费。

```sh
npm install zod@4
npm install --save-dev wrangler@4 typescript@5.9 @cloudflare/workers-types@4
npx tsc --strict --noEmit --allowImportingTsExtensions --target es2022 --lib es2022 --module esnext --moduleResolution bundler --types @cloudflare/workers-types examples/websub/index.ts
cd examples/websub
```

在该独立项目中，逐一用 `npx wrangler secret put NAME` 设置 `HUB`、`TOPIC`、`CONTROL`、`SECRET` 和 `CALLBACK`。分别执行三次 `openssl rand -hex 32`，依次生成管理令牌、中心签名密钥和回调路径后缀。将 `CALLBACK` 设为 `https://<dedicated-host>/callback/<suffix>`。避免在日志中记录请求地址、凭据和正文。仅向自己的客户端开放管理接口，允许中心访问回调地址。使用 `npx wrangler deploy` 部署，确保公网访问域名与回调地址同源。

### 验证订阅

在插件中添加 WebSub，填写 HTTPS 根地址、`CONTROL` 和订阅源标签 `news`。检查 `subscription.status`，再审核并批准模式为 `subscribe` 的 `subscription.change`。HTTP 202 表示请求已受理，等待验证。本例要求中心在五分钟内发来匹配的验证请求，验证通过后租约生效。如超时或被拒绝，请先检查状态再重试。到期前再次使用 `subscribe` 手动续订。停用网关前，请使用 `unsubscribe` 并确认订阅已失效。

首次轮询后，`feed.updated` 会报告自上次轮询以来通过验签的投递次数。重试可能重复计数。到期时间和最近投递时间使用 Unix 毫秒时间戳。本例将正文限制为 1 MiB，等待中心响应头的时间上限为 15 秒。
