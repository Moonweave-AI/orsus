---
kind: package-bundle
description: 可选的消息运行时与浏览器配置 profile 层。
---

# @moonweaveai/cantilune-experimental-messages-profile

[English](README.md) | 中文

## 概述

此可选 bundle 组合原生消息插件及其 Web/Desktop 配置页面。`messages` 组件保持活跃以提供设置；`runtimeEnabled` 默认为 false，不打开存储。启用 bundle 不会执行消息采集或账号授权。

## 目录

- [组合](#composition)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="composition"></a>
## 组合

在插件页面的官方分组中启用“消息来源”。Loader 将 [cordis.patch.yml](cordis.patch.yml) 应用到 profile。允许查询前，在 `messages` 组件中设置私有存储位置及账号或会话授权。macOS Desktop 发布包自带经过校验的消息服务和微信读取器。显式配置的可执行程序优先。其他安装需单独提供经过校验的原生可执行程序。运行时关闭旧实例后再应用已接受的设置。行为和限制见[运行时](../messages/README.zh.md)及[配置页面](../client-ui-messages/README.zh.md)。

<a id="model-experience"></a>
## 模型体验

### 可选运行时激活

#### 模型可见内容

此 bundle 注册 `messages_get` 等只读消息工具。允许消息查询之前，工具返回结构化拒绝且不打开存储。

#### Token 影响

工具描述通过消息插件进入请求，拒绝结果可能进入工具历史。设置页不添加请求内容。

#### KV Cache 影响

启用或禁用 bundle 会改变已注册的工具集合。配置页面本身不增加请求内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 配置的原生读取器在启用后持续采集。每个微信来源仍需各自的密钥授权。
- 新建 profile 中此 bundle 默认为关闭。

### 开发备注

bundle 拥有稳定的 `messages` 组件 id 和浏览器页面配置键。两个子插件都不拥有对方的业务状态。
