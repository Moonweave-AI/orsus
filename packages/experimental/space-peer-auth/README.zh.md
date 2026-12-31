---
description: "在原生 Web 与浏览器 Worker 传输上，把常驻成员档案调用绑定到现有的人类 Space 登录。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-space-peer-auth

[English](README.md) | 中文

## 概述

将常驻成员档案与组织页面调用绑定到当前有效的人类 Space 登录。只接受回环地址的 Host 还会无需提示地把本机所有者绑定到该空间唯一的人类所有者成员。绑定在原始登录的过期时间结束，成员资格被移除时也会立即结束。浏览器或 Worker Client 可切换自己的绑定，Host 所有者的其他 Remote 调用仍按原有身份处理。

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
- name: '@moonweaveai/orsus-experimental-space-peer-auth'
```

挂载 Space 界面后，密码登录和 SAML 登录会通过本包的可选 Client 提供器交换 Host 登录令牌。Host 未绑定成员的浏览器只能列出 Space；成员登录会自动打开，用户每选择一个 Space 打开一次。Client 只为当前空间、成员和 Connection 代际保留绑定。重新登录、退出登录、切换空间、断开连接或卸载插件都会结束本地授权并清除当前成员身份。如果释放请求未能到达 Host，绑定仍随原始登录过期。

<a id="enterprise-browser-sign-in"></a>
### 企业浏览器登录

在原生 Web Host 上挂载本包，并在插件配置中填写用户实际访问的 Web 基准 URL。保留浏览器使用的协议、主机、端口及可选的反向代理挂载路径。

```yaml
- name: '@moonweaveai/orsus-experimental-space-peer-auth'
  config:
    saml:
      publicBaseUrl: https://orsus.example.com/
```

在 Space 身份设置中，将受信任的身份提供方（IdP）SAML 元数据 URL 保存为 `samlMetadataUrl`。Web 部署、元数据及 IdP 登录地址使用 HTTPS。回环 HTTP 仅用于本地开发。Host 从元数据读取一个 SAML 2.0 IdP 实体及其 HTTP Redirect 登录地址与签名证书。登录地址必须接受未签名的认证请求。在 IdP 中将带末尾斜线的公开基准 URL 配置为服务提供方的实体 ID 和受众。将 `<publicBaseUrl>space-sso/acs` 配置为 HTTP POST 断言接收地址。签署响应和断言，并发送与目录外部成员 ID 相同的稳定 `NameID`。IdP 的分配策略决定哪些用户可经 SAML 加入 Space 成为成员。

使用反向代理挂载路径时，将 `<publicBaseUrl>space-sso/` 转发至同一 Host 的 `/space-sso/` 路由，并像 Web 应用一样移除公开路径前缀。保留浏览器的 `Origin` 与 Cookie。在同一个浏览器标签页完成整个跳转流程。`saml.attemptLifetimeMs` 默认 300000，`saml.maxPendingAttempts` 默认每个 Host 128 次，`saml.metadataTimeoutMs` 默认 5000。启动、回调和兑换需要同一个运行中的 Host 处理。Host 重启或插件重新加载后，成员要重新开始登录。

在 Space 成员登录对话框中选择企业 SSO，通过 IdP 验证，返回后核对成员名称。兑换成功后，使用与密码登录相同的有效成员资格及限定作用域的 Peer 交换。尝试超时或 IdP 配置变化时，重新打开登录。回调要求浏览器接收用于 IdP 跨站 POST 的安全 Cookie。SAML 依赖原生 HTTP 监听器与可选的 Space Client 提供器。

### 本机所有者绑定

当 Host 的 Connection 不接受任何远程权限（`allowsRemoteAuthorities` 为 false，例如桌面端和回环 Web Host）时，未受限的所有者 Peer 调用 `verifiedSpaceMember` 会得到该空间的人类所有者成员，这些页面无需登录。若挂载了 Web 服务器，它还必须绑定在回环地址：绑定到局域网地址的 Host 即使 `trustedHosts` 为空也不会绑定，配置了非回环 `trustedHosts` 的 Host 同样不会绑定。因此远程 Web 用户仍需显式的密码或 SAML 登录。没有 Web 服务器的 Host 没有网络监听，视为本机。绑定在每次调用时读取，所以之后把 Web 服务器绑定到局域网地址会立即结束绑定。

在这样的本机 Host 上，任何已认证的 API 凭据都以该所有者身份行事：Host 接纳的每个未受限所有者 Peer（桌面窗口、同机浏览器，以及 Connection 认证的其他凭据持有者）在这些页面中都是该空间的所有者成员。请把本机 Host 凭据视为该空间的所有者访问权限。连接中断时，调用租约失效。Client 可在恢复期间保留原所有者的只读显示标记。授权遭拒、新连接建立或成员权限变化时撤回该标记。到达不了任何 Host 的检查，或 Client 因丢弃连接而结束的检查请求，保留该标记。

```yaml
- name: '@moonweaveai/orsus-experimental-space-peer-auth'
  config:
    localOwner:
      enabled: true        # false keeps the explicit sign-in on every Host
      spaceId: '<space id>' # absent selects the only active Space; several active Spaces bind nothing
      principalId: '<id>'   # absent selects the only active human owner member; needs spaceId
      bootstrap: true       # false never creates the owner member below
```

当所选空间没有活跃的人类所有者成员时，Host 在加载时恰好创建一个：以桌面用户命名的 `local-user` 主体（平台未报告名称时为 `Owner`）、一个活跃的 `owner` 成员关系，以及操作者为 `local-owner-bootstrap` 的空间活动记录。注册表写入是单飞的，并在队列内重新检查所有者，因此重复或并发加载只会添加一个成员。`enabled` 或 `bootstrap` 为 false、`principalId` 固定了成员、存在多个活跃空间且未设置 `spaceId`、空间已归档、空间已有任何人类所有者，或 Host 不是仅限回环时，都不会创建。启用了 `localOwner.bindOrganization` 或指定了空间的 profile 也会在匹配空间创建时检查所有者。组织绑定会保存首次获准的空间，并在每次使用时重新验证所有者。

所有者成员在每次调用时从 Space 注册表读取，因此空间被归档、所有者被移除或出现第二个所有者（选择变得有歧义）都会在下一次调用时结束绑定。没有绑定空间时，只接受回环地址的 Host 仍会为所有者自己的 Peer 响应 `space/createSpace`，因此还没有任何空间的人也能创建空间。已显式登录的 Peer 保留该成员的身份，携带凭据请求头的请求绝不会被当作所有者。绑定只适用于同一 Host 的 Peer，不适用于受一元限制或已结束的 Peer。 Client 仅在所选空间与 Host 返回的身份所属空间一致时使用本机所有者租约。切换空间会终止原成员的视图投影。

Client 通过 `spaceMemberSearch/localOwner` Remote 得知该绑定：它针对传输 Peer 返回 `{ owner }`（没有适用的绑定时为 `null`），并忽略任何凭据请求头。可选的 Client 提供者 `spaceLocalOwnerBinding` 在建立连接、成员或空间状态改变后查询，Host 报告所有者时持有一个租约；没有显式登录时，Space 界面把该租约视为已登录成员的访问权限，因此首页、收件箱、规划和自动化无需登录提示即可加载。查询失败会连同 Remote 错误码记录到控制台，页面保持未登录状态。所有者被移除或空间被归档会在下一次 Host 调用时结束绑定；Client 收到对应事件后会重新获取租约，并在 Host 回答之前保留所有者正在看的页面。

挂载 HTTP 监听器时，已验证的 Space 所有者可通过 `spacePublicLinks` 为指定的已保存文本修订发布或撤销只读链接。`publishPageLink` 仅返回一次带访问令牌的 URL，并替换原链接；`validDays` 使链接在 7 天或 30 天后失效。`getPublicLink` 返回链接状态，但不返回令牌。URL 采用已配置的 Web 应用地址或监听器的绑定地址。Client 将回环地址标记为仅本机可用。没有 HTTP 监听器的桌面 IPC 或 Worker 部署无法提供公开链接。 链接不存在或已撤销时均显示相同的简短提示，并按浏览器语言偏好选择简体中文或英语。页面会排版文档文本；其中提到的成员、页面、数据库或文件只以名称或通用词显示，不含标识或链接。

只有所有者开启后（带 `comments` 的 `publishPageLink`，或 `setPageLinkComments`），链接才接收评论；新链接默认不接收。开启后页面列出公开评论，并给没有账号的访客一个纯表单，名字可不填。页面不运行脚本，不显示成员、邮箱或内部评论。以下情况拒绝提交：来自其他网站、不是表单编码、内容为空或超长、超过链接或网络地址的每小时上限、达到页面上限，以及链接已撤销、过期或已关闭评论。插件配置 `publicComments` 设置 `maxTextLength`（2000）、`maxNameLength`（60）、`perLinkPerHour`（30）、`perAddressPerHour`（10）和 `maxPerPage`（200），以及 `trustedProxies`（默认无）。每小时计数只保存在内存中。地址取自连接套接字，因此经反向代理时，请把 `trustedProxies` 设为代理的 IP 地址或 CIDR 网段；否则按地址的上限由所有访客共用。只有来自所列地址的连接才读取其 `X-Forwarded-For`（从右向左，跳过所列代理），因为其他人可以在其中写任意值；不是纯 IP 地址（不带端口）的值按套接字地址处理，也不读取标准的 `Forwarded` 头。IPv4 映射地址按 IPv4 计，IPv6 访客按 /64 网段限制。不是地址或网段的条目会在加载时报错。

[从文件页新建会话](../../api/session-controller/README.zh.md)时，Host 要求调用者是当前所选空间已验证的所有者或管理员，并检查当前挂载及其写入主机。首次启动时可使用本地所有者绑定。退出已注册的账户、切换空间或禁用本地所有者自动绑定后，原项目不会保留隐式访问权。如果工作区不匹配、路径属于其他空间或调用者已改变，则拒绝请求。通过检查后，在所选空间记录会话发起人。

只有当前控制者可以更改[桌面接管](../client-ui-environment-view/README.zh.md)期间的公网授权。在 Space 中，登录账户必须是 owner、admin 或 member。guest 获得的会话编辑授权不包含这项权限。

在属于某个 Space 的 Session 中，Host 只接受 owner、admin 或 member 的发送、停止和回答；guest、非成员和身份不明的调用方会以 `remote-access/denied` 被拒绝。member 只能恢复自己的 Session，owner 或 admin 可恢复任意 Session。账户登录时，本机使用者按该账户的角色行事；在该账户并非 owner 的 Space 中，Host 把请求里的 `owner` 记为该账户，并拒绝指名他人的请求。不属于任何 Space 的 Session 显示在最早的活跃 Space 中，因此该 Space 的 guest 在 owner 或 admin 授权之前只能阅读，且始终不能恢复；其他调用方在其中仍保有 Space owner 的权限，未登录账户、在本机使用的 Host 也是如此。编辑请求以会话标题指称会话，没有标题时称为未命名会话（`an untitled Session`），从不显示会话 id。没有标题的会话在编辑申请中以空标题表示，由各位读者的界面用自己的语言称呼。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节</summary>

[Host 适配器](src/index.ts) 用登录换取独立 Peer 和连接凭据。Host 保存连接凭据与登录令牌的哈希值。[Client 适配器](src/client/index.ts) 仅在当前身份的内存中保留连接凭据，并且只通过精确路由或档案 RPC 的请求头发送。首页、收件箱、规划页、档案、组织图与编制页的空间成员调用均使用[精确一元路由允许列表](src/protocol.ts)。这包括常驻成员暂停或恢复职责、圈子历史和归档操作、编制申请评审会话，以及试用期延期和裁决。各控制器仍按当前成员身份检查相应权限。目标页加入 `goalsPage/getTree`、`goalsPage/createObjective`、`goalsPage/updateObjective`、`goalsPage/removeObjective`、`goalsPage/setArchived`、`goalsPage/addKeyResult`、`goalsPage/removeKeyResult` 和 `goalsPage/checkIn`。目标控制器检查配置的空间、活跃人类成员的写权限、目标归属，以及转让或手工测量所需的权限。自动化编辑器加入 `automationsPage/list`、`automationsPage/save`、`automationsPage/deleteRule`、`automationsPage/test` 和 `automationsPage/history`；其控制器重新核对调用者与授权人，`test` 不执行任何动作。知识页加入 `knowledgePage/ask`、`knowledgePage/saveAsPage` 和 `knowledgePage/makeTask`。聊天页每个调用一条路由：`chatPage/listChannels`、`chatPage/openDirect`、`chatPage/workContext`、`chatPage/getTimeline`、`chatPage/markRead`、`chatPage/getRunReply`、`chatPage/getAttachment`、`chatPage/listReferences`、`chatPage/post`、`chatPage/convertToTask`、`chatPage/reassign`、`chatPage/freeze` 和 `chatPage/escalate`。任务预览加入 `planner/getTask`。组织治理加入 `orgGovernance/getBoard`、`orgGovernance/dispatch` 和 `orgGovernance/setFrozen`；其控制器要求调用者是组织所有者。[允许列表覆盖测试](tests/page-allowlist.host.spec.ts)记录了其他各方法不在列表中的原因。表单视图加入 `form/getEditor`、`form/saveSettings` 和 `form/submit`。档案方法的请求体承载业务参数。空间搜索只接收查询，并按已绑定成员的当前权限返回最多八个普通页面标识。Host 沿用 Space 注册表的搜索，并读取成员当前有权查看的版本以匹配正文。档案控制器通过 `verifiedSpaceMember(invocation.peer)` 读取有效 Space 成员，并按当前身份页权限判断访问。Host 在内存中将此身份与确切的 Peer 实例关联。会话 principal 使用其现有声明类型。 绑定响应包含登录剩余有效期。浏览器扣除交换耗时后，按本地单调时钟结束连接租约。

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

警告：`localOwner.bootstrap` 开启时（默认），加载本插件会写入 Space 数据：为没有所有者的空间添加一个所有者成员和一条活动记录。之后若空间新增第二个人类所有者，选择变得有歧义，绑定随之停止。

决策记录，本机所有者绑定：Orsus 账户保护的是桌面应用本身，而 Host 所有者已通过 `owner` 操作者拥有全部 Space 操作。因此本包不读取账户状态；它从回环 Connection 和 Space 成员名册推导成员，该成员无需存储凭据。对不带凭据的请求，传输解析器返回传输 Peer，使精确路由允许列表无需凭据即可放行所有者。Client 在调用 Host 之前就对成员页面设门，因此仅有 Host 绑定仍会让页面停在登录提示上；Client 因此需要自己的租约，取自 `localOwner` 的答复。已否决：登录事件缓存（账户服务不发出登录事件）和第二个共享绑定 Peer（它会让一个连接借用另一个连接的 Peer 行事）。

</details>
