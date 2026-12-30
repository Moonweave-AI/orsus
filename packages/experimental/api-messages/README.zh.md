---
kind: package-reference
description: 为浏览器客户端提供已认证的来源管理和授权范围内的消息导出。
---

# @moonweaveai/orsus-experimental-api-messages

[English](README.md) | 中文

## 概述

此可选宿主插件通过已认证的 Typert Gateway 暴露消息运行时管理。它依赖消息运行时，不注册模型工具。[浏览器插件](../client-ui-customize/README.zh.md) 提供对应设置控件。

## 目录

- [管理](#management)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="management"></a>
## 管理

原生存储授权是绑定已接受目录和可执行程序摘要的显式认证操作。它先停止当前原生运行时，再以交互模式调用经过校验的程序；后台重连始终非交互。去正文的状态观察随 Remote 生命周期结束。历史扫描及取消针对已接受的来源名称。QQ 管理只使用 profile 设置中接受的 provider，不接受任意 URL、程序参数或发送操作。掩码签名 token 是只写原生凭据操作，不进入配置或响应字段。

导出按账号范围流式传输不可变 JSONL 快照，并包含预期记录数。`exportMaxBytes`、`exportMaxJobs` 和 `exportPageBytes` 分别限制保留数据、并行快照及单个原生页面，默认值为 256 MiB、两个任务和 256 KiB。取消流会关闭原生快照；进程退出会释放其内存。浏览器仅在完整接收后开始下载。删除要求明确确认账号并暂停原生采集，保留其他账号和会话，并撤销受影响的消费者及导出。删除范围和保留副本见[原生实现](../messages/service-rs/README.zh.md)。

导入接受第一版文本 JSONL 导出格式，目标必须是已暂停且授权的账号。控制器将暂存绑定到当前原生运行时 epoch；`exportMaxBytes` 和 `exportMaxJobs` 同样限制导入。原生存储验证每一行并核对记录数，最后在单次事务中提交完整归档。相同消息身份更新现有记录；重复导入未变化的记录不会增加修订。取消暂存或进程退出会丢弃未提交行。导入已采集记录不代表原始来源历史完整。

微信读取方法以已授权账号为参数：`wechatAccounts`、`wechatConversations`、`wechatMessages`（由新到旧）、`wechatContacts`、`wechatGroup`、`wechatImage` 和 `wechatFollow` 流。未授权的账号视为错误请求，运行时停用或不可用时返回稳定的消息错误码。`wechatFollow` 每隔 `changeIntervalMs`（默认 500）检查一次，先发出首个标记，之后只发出变化；首个标记之后，运行时重启等读取失败时继续检查，账号失去授权时结束。`wechatImage` 返回不超过 `imageMaxBytes`（默认 8 MiB）的 PNG、JPEG、GIF 或 WebP 图片，否则返回 null。`wechatDiscover` 和 `wechatConnect` 使用可选的本地接入 provider，未挂载时报告 `provider-disabled`。名称和消息正文是不可信数据。

<a id="model-experience"></a>
## 模型体验

### 宿主管理

#### 模型看到的内容

此包的方法均不是模型工具。后续 `messages_get` 查询反映已接受的授权及已提交的本地删除。

#### Token 影响

没有直接影响。状态、登录图片、凭据输入和导出流不进入模型请求。

#### KV 缓存影响

此包不修改提示词或工具定义。消息工具所有者决定后续结果。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 原生运行时及 provider 可用性是部署前提。provider 进程运行或登录成功不代表真实消息采集验收通过。媒体、集成微信重新授权及完整历史保证仍不可用。原生进程退出后不能恢复导出快照。

### 开发备注

运行时拥有进程替换、授权、来源任务和加密存储。此控制器拥有已认证 Remote 操作及其浏览器生命周期。
