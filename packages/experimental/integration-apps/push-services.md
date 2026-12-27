# Web Push and WebSub

English | [中文](push-services.zh.md)

Use one connection per destination. Public device and feed labels start with an ASCII letter or digit and can contain letters, digits, underscores, dots and hyphens up to 64 characters. Keep credentials out of labels, messages and agent prompts.

## Web Push

Register a browser through the [OneSignal Web SDK](https://documentation.onesignal.com/docs/en/web-sdk-setup) and obtain the user's permission. In Plugins, add Web Push with the app API key, app ID, OneSignal user ID, browser subscription ID and a device label. The connection uses your OneSignal account and plan.

Check `subscription.status` for the label, browser type and consent. Review the device, title and text before approving `notifications.send`. Orsus [checks the user](https://documentation.onesignal.com/reference/view-user) again and [targets one enabled web subscription](https://documentation.onesignal.com/reference/push-notification). A notification ID confirms provider acceptance. Check delivery in OneSignal before retrying an uncertain send.

## WebSub

Host [the subscriber](src/apps/websub-gateway.ts) on a dedicated HTTPS origin you control. Use the publisher's [WebSub](https://www.w3.org/TR/websub/) HTTPS hub and canonical topic links. The hub must support signed delivery. The gateway stores pending requests, lease expiry and receipt counters. It discards the body after checking the signature.

### Example deployment

Create a directory outside the repository. Copy the [entry point](examples/websub/index.ts), [configuration](examples/websub/wrangler.jsonc) and [subscriber](src/apps/websub-gateway.ts) into it, preserving their relative paths. A [named Durable Object](https://developers.cloudflare.com/durable-objects/api/namespace/) with [synchronous storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) owns one configuration. Use a new object name and callback for a different topic. Hosting can incur charges.

```sh
npm install zod@4
npm install --save-dev wrangler@4 typescript@5.9 @cloudflare/workers-types@4
npx tsc --strict --noEmit --allowImportingTsExtensions --target es2022 --lib es2022 --module esnext --moduleResolution bundler --types @cloudflare/workers-types examples/websub/index.ts
cd examples/websub
```

From that external project, provision `HUB`, `TOPIC`, `CONTROL`, `SECRET` and `CALLBACK` with `npx wrangler secret put NAME` for each binding. Generate three independent values with `openssl rand -hex 32` for the bearer token, hub signing secret and callback suffix respectively. Set `CALLBACK` to `https://<dedicated-host>/callback/<suffix>`. Keep request URLs, credentials and bodies out of logs. Restrict management traffic to your clients and allow the hub to reach the callback. Deploy with `npx wrangler deploy` and ensure the public host matches the callback origin.

### Check a subscription

In Plugins, add WebSub with the HTTPS origin, `CONTROL` and feed label `news`. Check `subscription.status`, then review and approve `subscription.change` with mode `subscribe`. HTTP 202 marks a pending request. A matching verification challenge within five minutes in this example activates the lease. Check status after a timeout or denial before trying again. Repeat `subscribe` before expiry to renew manually. Use `unsubscribe` and confirm inactivity before removing the gateway.

After the first poll, `feed.updated` reports the number of signed deliveries since the previous poll. Retries can increase the count. Expiry and last delivery use Unix milliseconds. This example limits bodies to 1 MiB and waits up to 15 seconds for hub response headers.
