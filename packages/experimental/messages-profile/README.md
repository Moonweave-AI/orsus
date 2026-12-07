---
kind: package-bundle
description: Optional message runtime and browser configuration profile layer.
---

# @moonweaveai/cantilune-experimental-messages-profile

English | [中文](README.zh.md)

## Summary

This optional bundle composes the native message plugin and its Web/Desktop configuration page. The `messages` row stays active to serve settings; `runtimeEnabled` starts false, so no store is opened. No message collection or account authorization is performed by enabling the bundle.

## Table of Contents

- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="composition"></a>
## Composition

Enable Messages from the Official group on the Plugins page. The Loader applies [cordis.patch.yml](cordis.patch.yml) over the profile. Open the `messages` component to set the private storage location and account or conversation grants before allowing queries. The macOS Desktop release carries the verified message service and WeChat reader. Explicit executable settings take precedence. Other installations require separately verified native executables. The runtime closes the previous instance before applying accepted changes. See the [runtime](../messages/README.md) and [configuration page](../client-ui-messages/README.md) for their behavior and limits.

<a id="model-experience"></a>
## Model Experience

### Optional runtime activation

#### What the model sees

The bundle registers read-only message tools such as `messages_get`. Until message queries are allowed, these tools return a typed refusal and open no store.

#### Token effect

Tool descriptions enter requests through the message plugin; refusal results may enter tool history. The settings page adds no request content.

#### KV Cache effect

Enabling or disabling the bundle changes the registered tool set. The configuration page itself adds no request content.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Configured native readers collect continuously when enabled. Each WeChat source still requires its own key authorization.
- This bundle starts switched off in newly created profiles.

### Dev Note

The bundle owns the stable `messages` row id and the browser page's configuration key. Neither child owns the other's business state.
