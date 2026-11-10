---
description: "通过 Space peer 绑定进行鉴权的常驻成员档案、记忆更正与章程草案 Host 控制器。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-resident-profile-controller

[English](README.md) | 中文

## 概述

在 `residentProfile` 命名空间下公开 Remote RPC 端点的 Host 控制器。它通过 Space 成员 peer 绑定认证人类调用者，校验身份页权限，返回常驻成员档案与当前记忆事实，支持归属人类主体的记忆事实更正，并暂存章程修订草案。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在包含 Space 注册表、常驻成员运行时、记忆存储以及 Space peer 认证的 Host 配置中挂载。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-resident-profile-controller'
```

通过绑定到有效 Space 成员 peer 的 Client 连接，使用 Typert Remote RPC 调用各个端点。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节</summary>

[控制器](src/index.ts) 使用 `@moonweaveai/dsh-experimental-space-peer-auth` 中的 `verifiedSpaceMember(invocation.peer)` 验证调用者身份。提供不匹配或伪造的主体标识的请求均会被拒绝。控制器验证常驻成员的身份页属于调用者所在的 Space，调用者为有效的人类 Space 成员，且该成员持有必需的页面操作权限（档案与事实查询需要 `'read'`；事实更正与草案起草需要 `'write'`）。

记忆更正在 SQLite 中强制检查常驻成员归属与有效时间区间，对于不存在、不属于该常驻成员或已失效的事实统一返回 `resident-profile/fact-not-found` 错误。章程起草暂存一个 `state: 'draft'` 的修订记录，而不修改当前生效的章程版本。

</details>

<a id="further-exploration"></a>
## 进一步阅读

- [Space peer auth](../space-peer-auth/README.zh.md) 了解基于 Space 认证的 peer 绑定。
- [Resident](../resident/README.zh.md) 了解常驻成员配置、章程管理与线程状态。
- [Memory](../memory/README.zh.md) 了解记忆事实查询与失效处理。

<a id="model-experience"></a>
## 模型体验

### 常驻成员档案控制器

#### 模型看到的内容

此控制器是公开 `residentProfile` 端点的面向客户端 Remote 服务，不直接公开任何模型工具或提示词。常驻成员线程中的模型轮次通过更新后的记忆召回观察事实更正，并通过暂存的章程提议记录观察草案。

#### Token 影响

零直接提示词 token；更正事实会减少后续记忆召回的 token 数量，同时保留有效的历史记录。

#### KV Cache 影响

在常驻成员轮次中执行后续记忆召回或章程更新之前，模型请求前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 事实更正目前仅标记事实为无效；替代新事实的生成由后续常驻成员记忆轮次处理。
- 章程修订草案需要人类审核与批准后方可生效。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作备注</summary>

无。

</details>
