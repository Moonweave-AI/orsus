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

Host 使用 TypeScript 已编译的 JavaScript 打包，使 Node 能在 profile 启动时加载 Remote 装饰器。

<details>
<summary>实现细节</summary>

[控制器](src/index.ts) 使用 `@moonweaveai/dsh-experimental-space-peer-auth` 中的 `verifiedSpaceMember(invocation.peer)` 验证调用者身份；在只接受回环地址的 Host 上，该调用返回该空间唯一的人类所有者成员，远程 Host 仍需显式的 Space 登录。每个方法只接受固定的请求字段；任何其他字段（包括与调用者相同的 `actor` 或 `principal`）都会在认证之后、查找常驻成员之前以 `gateway/bad-request` 拒绝。未知的常驻成员与身份页位于其他 Space 的常驻成员返回相同的 `resident-profile/not-found` 错误。`listFacts` 的 `limit` 取值为 1 到 100（默认 20），其他值会被拒绝；`reason` 不得为空且最多 500 个字符。控制器验证常驻成员的身份页属于调用者所在的 Space，调用者为有效的人类 Space 成员，且该成员持有必需的页面操作权限（档案与事实查询需要 `'read'`；事实更正与草案起草需要 `'write'`）。

`getProfile` 汇总常驻成员付款账户记录的当日及近 30 日模型费用。每日费用序列标明 Host 时区，没有费用记录的日期按零计。没有账户时省略费用。近期任务活动覆盖同一区间，最多列出 100 次执行，仅纳入任务及相应常驻线程会话均对调用者可见的记录。

记忆更正在 SQLite 中强制检查常驻成员归属与有效时间区间，对于不存在、不属于该常驻成员或已失效的事实统一返回 `resident-profile/fact-not-found` 错误。章程起草会暂存一条修订记录。Host 提供人类收件箱时，起草还会向发起的编辑者发送审批条目。应用时核对收件箱审批审计、提案所属的常驻智能体和当前章程版本。

控制器会核对章程引用，验证当前空间页面、人类成员、可用的智能体预设和已注册的技能。编制装配还须核对已批准的需求单版本、装配所用的角色主页和有效所有者的收件箱审计条目。下线和重新聘用审批还须匹配相应的生命周期变更。有可用的常驻智能体预设时，能力目录会合并 Host 技能和预设中模型可调用的技能。

</details>

启用 Duty 时，`getProfile` 返回职责接收的实际暂停状态。`setPaused` 要求调用者是当前 Space 在籍的人类所有者，目标是其可读取且未归档的同 Space 常驻成员。恢复操作解除该常驻成员的单独暂停，并返回全局暂停是否仍然生效。

<a id="further-exploration"></a>
## 进一步阅读

- [Space peer auth](../space-peer-auth/README.zh.md) 了解基于 Space 认证的 peer 绑定。
- [Resident](../resident/README.zh.md) 了解常驻成员配置、章程管理与线程状态。
- [Memory](../memory/README.zh.md) 了解记忆事实查询与失效处理。

<a id="model-experience"></a>
## 模型体验

无，此控制器通过 Remote RPC 处理人类用户的档案请求，不注册模型工具或提示词。

#### KV Cache 影响

在常驻成员轮次召回已更正的事实或读取更新后的章程之前，模型请求前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 事实更正目前仅标记事实为无效；替代新事实的生成由后续常驻成员记忆轮次处理。
- 章程审批使用绑定到草稿和常驻智能体的收件箱条目。基准版本过期时，当前章程继续生效。
- 身份页授权只在每次调用开始时检查一次。与 `draftCharter` 写入并发的授权撤销不会被发现，草案仍会被保存。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作备注</summary>

无。

</details>
