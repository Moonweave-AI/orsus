---
description: "工作区域的浏览器实体缓存：用 query 加载实体类，跟随变更流，运行带撤销的操作，并为容器提供选择器数据源。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-workspace-store

[English](README.md) | 中文

## 概述

工作区存储在浏览器中保存当前登录成员的工作区实体。页面向它请求一种实体类（如 `label`），读取带加载与错误状态的列表，并通过它运行操作。存储用 Host 变更流让每个已加载的实体类保持最新，因此一个界面里的改动会到达所有界面。它是提供 `ctx.workspaceStore` 的 Web Client 插件。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在挂载工作区域的 Web profile 中启用该插件；组织 profile 已挂载。它没有配置字段。它等待 `ctx.remote` 和 `ctx.uiSpaceMemberAccess`，并在成员登录后启动。

### 添加实体类

产品领域把自己的实体类合并进 `WorkspaceKinds`，这样存储的每个方法都有对应类型。

```ts ignore-check
declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds { goal: GoalEntity }
}
```

`GoalEntity` 继承 `EntityBase`（`id` 与 `rev`）。Host 上的实体类所有者用 `workspaceDomain.registerKind` 注册同名实体类。

### 在容器中读取

容器在 inject 工厂的 `hooks` 隔间里注册数据源，由渲染器绑定成 hook。组件只收到普通 props，从不订阅。

```ts ignore-check
ctx.inject(['workspaceStore'], (scope) => {
  const store = scope.workspaceStore
  void store.load('goal')
  scope.slots.register({ name: 'goals.page', inject: () => ({
    hooks: { goals: store.selectKind('goal'), open: store.selectList('goal', goal => !goal.archived) },
    act: (name, input) => store.act(name, input),
  }) }, GoalsPage)
})
```

- `getState`、`getVersion`、`subscribe`、`find(kind, id)` 和 `all(kind)` 与设计实验室的存储一样读取缓存。
- `selectKind`、`selectEntity`、`selectList`、`select` 和 `project` 返回数据源，其快照在所选值变化前保持同一引用。`project(kind, fn)` 对每个实体的每个修订只投影一次，例如带有当前成员已读标记与暂缓时间的收件箱行。
- `load(kind)` 启动一次加载；`refetch(kind?)` 重新加载。实体类视图包含 `status`（`idle`、`loading`、`ready`、`error`）、`refreshing`、`error`、`items` 和 `byId`。重新加载失败后，视图会在错误旁保留原有条目。
- `act(name, input, { force?, optimistic? })` 运行操作，并在变更的实体进入缓存后返回。结果是实验室的 `Result`：`ok` 带 `value`、`id`、`patches` 和 `undo` 句柄；`pending` 带审批项；`in-use` 带占用项；`refused`、`invalid` 或 `forbidden` 带 `I18nText` 原因；调用未得出结论时为 `unavailable`。`undo.undo()` 运行 `workspace.undo`；再次调用返回第一次的结果。
- `read(kind, id)` 从 Host 读取一个实体而不缓存，因为列表不含文档 `body` 这类大字段。成功时返回实体或 `null`，失败时返回错误。
- `activity(filter)` 读取一页活动日志。行不会被缓存。

除非调用传入 `optimistic`，否则不做乐观更新。只对不会因成员可见原因失败的操作使用它；调用失败时会移除这些编辑。

页面用 `readPluginEntity`（缓存的 `plugin` 实体）和 `readDocumentPreview`（`previewDocAsset` 的结果）读取无类型的 Host 值；两者都丢弃类型不符的字段。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 挂载 `workspace` Remote，跟随成员租约，提供存储 |
| [`src/client/store.ts`](src/client/store.ts) | 缓存、加载、补丁排序、流监督、操作、撤销 |
| [`src/client/select.ts`](src/client/select.ts) | 快照稳定的派生数据源 |
| [`src/client/types.ts`](src/client/types.ts) | 实体类映射、视图、结果与 Remote 端口 |

存储在当前流上为每个实体记录已见过的最高修订；新的确认帧会重新开始计数，因为重启后的 Host 从头编号。补丁只有修订更高时才生效，删除会留下该修订，所以迟到的旧 `put` 无法让实体复活，而撤销重建的实体修订更高，会被接受。不带实体的 `put` 用 `workspace.get` 取回。没有人请求的实体类的补丁会被忽略。

首次连接和重连时，存储在 Host 确认流订阅后加载所有已请求的实体类。批次带有 `epoch` 和 `seq`。存储跳过同一 `epoch` 内已见过的序号。出现序号缺口、新的 `epoch`，或首个变更批次的 `seq` 大于 1 时，存储会重新加载所有已请求的实体类。重叠的重新加载会合并。流因成员被拒以外的任何原因失败或结束时，状态报告为 `closed`，并在停顿后重新打开，停顿从一秒起翻倍，最长三十秒。半开连接不会报错，所以存储还会观察沉默：某一代流在确认帧之前三十秒没有任何内容，或之后连续缺失 Host 的三个 beat，即视为已断，链路状态变为 `reconnecting`。存储随后向 Host 读取一次。Host 应答时只重启这一个流；Host 不应答，或重启后的流仍然沉默时，存储才要求 Connection 建立新连接。

`act` 或 `undo` 失败时返回 `unavailable`。如果是 Host 用自己的错误作答，`reason.params.hostError` 带有该消息，页面据此说明哪里失败，而不是报告连接丢失。`gateway/internal` 失败再用一次读取来区分：读取也失败则 Host 不可达，不带 `hostError`，存储同时要求建立新连接。实体类重新加载期间，加载开始后被补丁改动的实体保留补丁的版本，修订高于已加载副本的实体胜出。

短暂的丢失不对外公布。store 采用 Connection 的 `lossNoticeMs`（默认 5 秒）：在此期间 `link` 仍读作 `live`；没有成员租约时动作先等待；输入带 `requestId` 的动作每秒重发一次，直到 Host 接收或时间用完。

`ctx.uiSpaceMemberAccess` 发布的成员租约限定缓存范围。连接断开而成员的界面状态仍被保留时，已加载的实体继续可读，链路状态为 `reconnecting`，写入被拒绝；重连后仅当登录的是同一人时保留缓存。查询此人时若未到达 Host，最多重试五次；查询期间连接再次断开则保留现有行。已发出而连接丢失的动作或撤销返回 `unavailable` 并带 `reason.params.resultUnknown`，因为 Host 可能已经执行；只有带 `requestId` 的输入会重发。租约因其他原因结束或换成其他成员登录时，缓存被清空，流被替换，已请求的实体类为新成员重新加载。实体按当前登录成员可读的范围到达，因此收件箱已读标记、暂缓等按成员的标记不会混在一起。销毁时会停止流、取消进行中的调用，之后的调用返回 `unavailable`。

Host 只把已登录的成员（不是无需登录即绑定的本地所有者）绑定到单次调用，并以 `workspace/unauthenticated` 拒绝该成员的变更流。此时存储改用 `workspace.query` 加载已请求的实体类并报告 `live`。因此只读访客和其他任何已登录成员能立即看到自己的操作结果，但在实体类重新加载之前看不到他人的修改。例外是访问权限和角色：当 `space/changed` 通知表明编辑请求已提交、已决定或已撤回，访问权限已授予或已收回，或成员已加入或角色已更改时，存储会重新读取已请求的 `person`、`file_access` 和 `file` 实体类。有变更流的本地所有者也会做同样的读取，因为这类变化不改变文件修订号，而正在写入文件的 `stoppable` 标记可能改变。

</details>

<a id="further-exploration"></a>
## 进一步探索

- [工作区域](../workspace-domain/README.zh.md) — 此存储读取的 Host 注册表、操作、活动、撤销和 `workspace` Remote。
- [客户端存储](../../client/store/README.zh.md) — 保存状态的快照存储引擎。
- [实验性包](../README.zh.md) — 孵化状态与发布策略。

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器插件不注册任何面向模型的输入。

#### KV Cache 影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **整类缓存。** 被请求的实体类按成员可读范围整体缓存；缓存里没有服务端过滤或分页。
- **文案。** 原因是字典键；展示它们的页面各自拥有中英文文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
