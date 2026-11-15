---
description: "在原生 Web 与浏览器 Worker 传输上，把常驻成员档案调用绑定到现有的人类 Space 登录。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-space-peer-auth

[English](README.md) | 中文

## 概述

将常驻成员档案调用绑定到当前有效的人类 Space 登录。绑定在原始登录的过期时间结束，成员资格被移除时也会立即结束。浏览器或 Worker Client 可切换自己的绑定，Host 所有者的其他 Remote 调用仍按原有身份处理。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在提供 Connection 和 Space 注册表的 Host 配置中，与常驻成员档案控制器一同挂载。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-space-peer-auth'
```

挂载 Space 界面后，密码登录和 SAML 登录会通过本包的可选 Client 提供器交换 Host 登录令牌。Client 只为当前空间、成员和 Connection 代际保留绑定。重新登录、退出登录、切换空间、断开连接或卸载插件都会结束本地授权并清除当前成员身份。如果释放请求未能到达 Host，绑定仍随原始登录过期。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节</summary>

[Host 适配器](src/index.ts) 用登录换取独立 Peer 和连接凭据。Host 保存连接凭据与登录令牌的哈希值。[Client 适配器](src/client/index.ts) 仅在当前身份的内存中保留连接凭据，并且只通过精确路由或档案 RPC 的请求头发送。首页读取 `home/getToday`、收件箱的 `inbox/list` 和 `inbox/decide` 与常驻成员档案路由和空间搜索同在这份精确一元允许列表上。规划页的 `planner/getView` 和 `planner/place`、组织图的 `orgChart/getChart`、信号雷达的 `signalsPage/listStories`，以及编制页的十一个 `workforcePage/*` 方法（`listCircles`、`listRequisitions`、`createRequisition`、`decideRequisition`、`listResidents`、`listArchived`、`previewOffboarding`、`startOffboarding`、`resumeOffboarding`、`proposeRehire`、`decideProposal`），也在同一份允许列表上。仪表盘页每个调用一条路由：`dashboardPage/list`、`dashboardPage/get`、`dashboardPage/create`、`dashboardPage/save` 和 `dashboardPage/rewriteSummary`。目标页加入只读路由 `goalsPage/getTree`；其控制器单独核对配置的空间标识。自动化编辑器加入 `automationsPage/list`、`automationsPage/save`、`automationsPage/deleteRule`、`automationsPage/test` 和 `automationsPage/history`；其控制器重新核对调用者与授权人，`test` 不执行任何动作。知识页加入 `knowledgePage/ask`、`knowledgePage/saveAsPage` 和 `knowledgePage/makeTask`。聊天页每个调用一条路由：`chatPage/listChannels`、`chatPage/getTimeline`、`chatPage/post`、`chatPage/convertToTask`、`chatPage/reassign`、`chatPage/freeze` 和 `chatPage/escalate`。表单视图加入 `form/getEditor`、`form/saveSettings` 和 `form/submit`。档案方法的请求体承载业务参数。空间搜索只接收查询，并按已绑定成员的当前权限返回最多八个普通页面标识。Host 沿用 Space 注册表的搜索，并读取成员当前有权查看的版本以匹配正文。档案控制器通过 `verifiedSpaceMember(invocation.peer)` 读取有效 Space 成员，并按当前身份页权限判断访问。Host 在内存中将此身份与确切的 Peer 实例关联。会话 principal 使用其现有声明类型。 绑定响应包含登录剩余有效期。浏览器扣除交换耗时后，按本地单调时钟结束连接租约。

Host Network Inspector 观察出站 Fetch。原生 Web 桥接器和浏览器 Worker 通道通过各自的入站适配器交付这些请求。浏览器开发者工具可以显示浏览器自身的请求。

</details>

<a id="further-exploration"></a>
## 进一步阅读

- [Client Connection](../../client/connection/README.zh.md) 说明传输与请求信任。
- [Space 注册表](../../workspace/space/README.zh.md) 说明登录与成员资格。
- [Remote 访问控制](../../api/remote-access/README.zh.md) 说明 Gateway 授权。

<a id="model-experience"></a>
## 模型体验

无，此包在 Connection 上认证人类用户的档案请求。

#### KV Cache 影响

模型请求的前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 原生 Web 和浏览器 Worker 的一元请求可以传递受限身份。流式请求、直接 Gateway 调用和仅支持解码后 RPC 的 Client 传输无法传递连接凭据。
- Worker 认证需要现有 Space 登录。新的密码登录依赖 Space Host 的 scrypt 和常量时间比较 API。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作备注</summary>

无。

</details>
