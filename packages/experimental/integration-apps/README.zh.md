---
description: "@moonweaveai/orsus-experimental-integrations 的内置应用定义：35 个自托管与自有账户应用，覆盖代码、任务、文件、研究、搜索、设计、数据、监控、AI、订阅、消息、办公与页面。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-integration-apps

[English](README.md) | 中文

## 概述

连接 35 个自托管与自有账户产品，覆盖代码服务器、任务看板、文件、研究、搜索、设计、数据、监控、AI、订阅源、聊天、邮件、日历、通讯录、文档与知识库，使成员可以查看账户实时内容，智能体可以通过 Orsus 读取、更改或关注它们。每次更改都会在批准前预览确切内容并留下回执，机密始终留在凭据库中。请将本包与 `@moonweaveai/orsus-experimental-integrations` 一同加载；缺少本包时，内置应用均无法连接。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

### 何时加载

当成员和智能体需要连接这些内置产品的账户，而不仅仅是浏览目录或挂载自定义应用插件时，请将本包与 [@moonweaveai/orsus-experimental-integrations](../integrations/README.zh.md) 一同加载。如果部署只注册自定义应用定义，可以省略本包。

### 最小配置

本插件依赖 `integrations` 服务，自身不接受配置字段。请在 `cordis.yml` 中同时挂载两个插件（`org-system-profile` 组合包已同时挂载两者）：

```yaml
- name: '@moonweaveai/orsus-experimental-integrations'
- name: '@moonweaveai/orsus-experimental-integration-apps'
```

### 已注册应用

[src/apps.ts](src/apps.ts) 导出的全部 35 个定义都会注册到 `ctx.integrations`。会改变状态的操作带有影响标记（`write`、`send` 或 `delete`），除非成员修改连接规则，否则默认需要批准；只读应用不执行写入。每个已注册应用都提供 1 到 3 个实时视图，标有范围的应用支持成员将智能体限制在账户的选定部分内。选定的文件夹包含其下的内容，访问时指明该文件夹及其内部路径。选定架构后，`query.select` 会被拒绝。

| 应用 | 成员可执行的操作 | 登录方式 | 产生变更的操作 | 可触发自动化的变更 | 实时视图 |
|---|---|---|---|---|---|
| Forgejo（`forgejo`） | 搜索仓库与议题；读取议题、合并请求与文件；创建、评论或关闭议题；合并请求 | 访问令牌（`token`） | `issues.create`（send）、`issues.comment`（send）、`issues.set-state`（write）、`pull-requests.merge`（write） | 轮询 + webhook：`issue.opened`、`pull-request.opened`、`comment.added`（仅 webhook） | 有：合并请求、议题、仓库（范围：仓库） |
| Gitea（`gitea`） | 搜索仓库与议题；读取议题、合并请求与文件；创建、评论或关闭议题；合并请求 | 访问令牌（`token`） | `issues.create`（send）、`issues.comment`（send）、`issues.set-state`（write）、`pull-requests.merge`（write） | 轮询 + webhook：`issue.opened`、`pull-request.opened`、`comment.added`（仅 webhook） | 有：合并请求、议题、仓库（范围：仓库） |
| GitHub（`github`） | 搜索仓库与代码；读取议题、拉取请求与文件；创建、评论或关闭议题；合并拉取请求 | 访问令牌（`token`）；默认 `https://api.github.com`（可编辑） | `issues.create`（send）、`issues.comment`（send）、`issues.set-state`（write）、`pull-requests.merge`（write） | 轮询 + webhook：`issue.opened`、`pull-request.opened`、`comment.added`（仅 webhook） | 有：拉取请求、议题、仓库（范围：仓库） |
| GitLab（`gitlab`） | 搜索项目；读取议题、合并请求与文件；创建、评论或关闭议题；评论或合并合并请求 | 访问令牌（`token`） | `issues.create`（send）、`issues.comment`（send）、`issues.set-state`（write）、`merge-requests.comment`（send）、`merge-requests.merge`（write） | 轮询 + webhook：`issue.opened`、`merge-request.opened`、`comment.added`（仅 webhook） | 有：合并请求、指派的议题、项目（范围：项目） |
| OpenProject（`openproject`） | 列出项目与状态；列出、读取、创建、更新、评论与删除工作包 | API 令牌（`token`） | `work-packages.create`（write）、`work-packages.update`（write）、`work-packages.comment`（send）、`work-packages.delete`（delete） | 轮询：`work-package.created`、`work-package.updated` | 有：未关闭工作包、已关闭、项目（范围：项目） |
| Plane（`plane`） | 列出项目与状态；列出、搜索、读取、创建、更新、评论与删除工作项 | 工作区标识与访问令牌（`workspace`、`token`） | `work-items.create`（write）、`work-items.update`（write）、`work-items.comment`（send）、`work-items.delete`（delete） | 仅 webhook：`work-item.created`、`work-item.updated`、`comment.created` | 有：工作项、紧急项、项目（范围：项目） |
| Vikunja（`vikunja`） | 列出与创建项目；列出标签；列出、读取、创建、更新、评论与删除任务 | 访问令牌（`token`） | `projects.create`（write）、`tasks.create`（write）、`tasks.update`（write）、`tasks.comment`（send）、`tasks.delete`（write） | 轮询 + webhook：`task.created`、`task.updated`（仅 webhook）、`task.comment.created`（仅 webhook） | 有：未完成任务、即将到期（行操作 `tasks.update`）、项目（范围：项目） |
| Nextcloud（`nextcloud`） | 浏览、查看、读取、写入、移动与删除 WebDAV 文件与文件夹；列出共享与动态 | 用户名与应用密码（`user`、`password`） | `files.write`（write）、`folders.create`（write）、`files.move`（write）、`files.delete`（delete） | 轮询：`activity.recorded` | 有：文件、共享、动态（范围：文件夹） |
| S3 Storage（`s3`） | 列出存储桶与对象；查看、读取、写入与删除 S3 兼容存储中的对象 | 访问密钥 ID、密钥与可选区域（`accessKeyId`、`secretAccessKey`、`region`） | `objects.write`（write）、`objects.delete`（delete） | 无 | 有：存储桶（范围：存储桶） |
| WebDAV（`webdav`） | 在任意 RFC 4918 WebDAV 服务器上浏览、查看、读取、写入、新建文件夹、移动与删除文件 | 密码（`user`、`password`）、访问令牌（`token`）或无需登录（`none`） | `files.write`（write）、`folders.create`（write）、`files.move`（write）、`files.delete`（delete） | 无 | 有：文件、文件夹（范围：文件夹） |
| GROBID（`grobid`） | 检查服务状态；将学术引文、日期、机构与作者姓名解析为 TEI 或 BibTeX | 无需登录（`none`） | 无（只读） | 无 | 有：服务状态 |
| Zotero（`zotero`） | 列出并读取本地 Zotero 文献库中的条目、子条目、分类、标签与已保存搜索 | 无需登录（`none`） | 无（只读） | 轮询：`item.changed` | 有：最新文献、分类、笔记（范围：分类） |
| SearXNG（`searxng`） | 执行网页、新闻与图片搜索；获取搜索建议；读取实例配置与状态 | 无需登录（`none`）或密码（`user`、`password`） | 无（只读） | 无 | 有：搜索引擎、实例状态 |
| Kroki（`kroki`） | 检查服务状态；将 Mermaid、PlantUML、GraphViz、D2 等纯文本图表渲染为图形或链接 | 无需登录（`none`） | 无（只读） | 无 | 有：渲染引擎 |
| Penpot（`penpot`） | 列出团队与项目；列出、搜索、读取、创建、重命名与删除设计文件；回复评论 | 访问令牌（`token`） | `files.create`（write）、`files.rename`（write）、`files.delete`（delete）、`comments.reply`（send） | 无 | 有：项目、团队（范围：项目） |
| Metabase（`metabase`） | 搜索条目；列出数据库与集合；读取仪表盘与问题；执行查询；管理集合与问题卡片 | 访问令牌（`token`） | `collections.create`（write）、`dataset.query`（write）、`cards.create`（write）、`cards.delete`（delete） | 无 | 有：仪表盘、问题、数据库 |
| PostgreSQL（`postgresql`） | 列出架构与数据表；查看列、约束与索引；抽样行；执行只读 `SELECT` SQL 查询 | 数据库凭据（`host`、可选 `port`、`database`、`user`、`password`、可选 `tls`） | 无（只读） | 无 | 有：数据表、架构（范围：架构） |
| Grafana（`grafana`） | 搜索与读取仪表盘；列出数据源、批注、告警与静默规则；创建或删除批注与静默规则 | 访问令牌（`token`） | `annotations.create`（write）、`annotations.delete`（delete）、`silences.create`（write）、`silences.delete`（delete） | 轮询 + webhook：`alert.firing`、`alert.resolved`（仅 webhook） | 有：告警、仪表盘、静默规则（范围：仪表盘） |
| Prometheus（`prometheus`） | 执行瞬时与区间 PromQL 查询；查找时序；列出标签与标签值；查看告警、规则与采集目标；重载配置 | 密码（`user`、`password`）、访问令牌（`token`）或无需登录（`none`） | `config.reload`（write） | 轮询：`alert.firing` | 有：告警、采集目标、规则组 |
| Uptime Kuma（`uptime-kuma`） | 读取监控项、TLS 证书、状态页与心跳记录；发送推送心跳 | API 密钥（`apiKey`）、密码（`user`、`password`）或无需登录（`none`） | `push.send`（write） | 轮询：`monitor.down`、`monitor.up` | 有：监控项、离线、TLS 证书 |
| MLflow（`mlflow`） | 搜索与读取实验、运行记录、模型与模型版本；创建实验与运行；记录指标与参数 | 无需登录（`none`）、访问令牌（`token`）或密码（`user`、`password`） | `experiments.create`（write）、`runs.create`（write）、`runs.log-metric`（write）、`runs.log-parameter`（write） | 轮询：`model-version.created` | 有：实验、注册模型、模型版本 |
| Ollama（`ollama`） | 列出已安装与运行中的模型；查看模型信息；执行对话与向量嵌入；拉取或删除模型 | 无需登录（`none`）或访问令牌（`token`） | `models.pull`（write）、`models.delete`（delete） | 无 | 有：已安装模型、运行中 |
| OpenAI 兼容服务器（`openai-compatible`） | 在本地服务器上列出与查看模型；执行对话补全、文本补全与向量嵌入 | 无需登录（`none`）或访问令牌（`token`） | 无（只读） | 无 | 有：可用模型 |
| FreshRSS（`freshrss`） | 列出订阅源、未读计数与文章；更改文章状态；标记流为已读；添加或移除订阅源 | 用户名与 API 密码（`user`、`apiPassword`） | `entries.set-state`（write）、`stream.mark-read`（write）、`subscriptions.add`（write）、`subscriptions.remove`（delete） | 轮询：`entry.published` | 有：未读（行操作 `entries.set-state`）、已收藏、订阅源 |
| Miniflux（`miniflux`） | 列出订阅源、分类与文章；阅读文章；设置状态；切换收藏；添加、刷新或删除订阅源 | 访问令牌（`token`）或密码（`user`、`password`） | `entries.set-status`（write）、`entries.toggle-bookmark`（write）、`feeds.create`（write）、`feeds.refresh`（write）、`feeds.delete`（delete） | 轮询 + webhook：`entry.created`、`entry.saved`（仅 webhook） | 有：未读、收藏、订阅源（范围：订阅源） |
| Matrix（`matrix`） | 列出与查看房间；读取最近与历史消息；发送或撤回消息；创建、加入或离开房间 | 访问令牌（`token`） | `messages.send`（send）、`messages.redact`（delete）、`rooms.create`（write）、`rooms.join`（write）、`rooms.leave`（write） | 轮询：`message.received` | 有：最近消息、房间（范围：房间） |
| Mattermost（`mattermost`） | 列出团队与频道；读取与搜索消息及话题；发送、编辑或删除消息；添加表情回应 | 访问令牌（`token`） | `posts.send`（send）、`posts.edit`（send）、`posts.delete`（delete）、`reactions.add`（send） | 轮询 + webhook：`post.created` | 有：最近消息、频道、团队（范围：频道） |
| ntfy（`ntfy`） | 拉取主题消息；检查服务状态与账户配额；发布、清空或删除通知 | 访问令牌（`token`）、密码（`user`、`password`）或无需登录（`none`） | `messages.publish`（send）、`messages.clear`（write）、`messages.delete`（delete） | 无 | 有：账户配额、服务状态 |
| Zulip（`zulip`） | 列出频道、主题与消息；发送频道消息或私信；编辑或删除消息；添加表情回应 | 邮箱与 API 密钥（`email`、`apiKey`） | `messages.send-channel`（send）、`messages.send-direct`（send）、`messages.edit`（send）、`messages.delete`（delete）、`reactions.add`（send） | 轮询 + webhook：`message.received` | 有：未读、提及我、频道（范围：频道） |
| 日历（CalDAV）（`calendar`） | 列出日历；列出近期或区间日程；读取、创建、更新与删除日程 | 用户名与密码（`user`、`password`） | `events.create`（write）、`events.update`（write）、`events.delete`（delete） | 轮询：`event.changed`、`event.removed` | 有：今天、近期日程、日历（范围：日历） |
| 通讯录（CardDAV）（`contacts`） | 列出通讯录；搜索、读取、创建、更新与删除联系人 | 用户名与密码（`user`、`password`） | `contacts.create`（write）、`contacts.update`（write）、`contacts.delete`（delete） | 无 | 有：联系人、通讯录（范围：通讯录） |
| 邮件（IMAP / SMTP）（`mail`） | 列出邮箱；通过 IMAP 搜索与阅读邮件；创建草稿；通过 SMTP 发送邮件 | IMAP 与 SMTP 主机、可选端口与 TLS 开关、用户名与应用密码（`imapHost`、`imapPort`、`smtpHost`、`smtpPort`、`user`、`password`、`tls`） | `drafts.create`（write）、`messages.send`（send） | 轮询：`message.received` | 有：未读邮件、收件箱、文件夹（范围：文件夹） |
| Paperless-ngx（`paperless`） | 搜索与读取 OCR 文档；列出标签与往来方；更新文档；添加备注；删除文档；创建标签 | 访问令牌（`token`） | `documents.update`（write）、`documents.note`（write）、`documents.delete`（delete）、`tags.create`（write） | 轮询：`document.added` | 有：最近文档、往来方、标签 |
| BookStack（`bookstack`） | 列出与阅读书籍及页面；搜索知识库内容；创建、更新与删除页面 | API 令牌 ID 与密钥（`tokenId`、`tokenSecret`） | `pages.create`（write）、`pages.update`（write）、`pages.delete`（delete） | 无 | 有：最近页面、书籍（范围：书籍） |
| Joplin（`joplin`） | 列出笔记本、笔记与标签；搜索与阅读笔记；创建、更新或删除笔记；新建笔记本 | 授权令牌（`token`） | `notes.create`（write）、`notes.update`（write）、`folders.create`（write）、`notes.delete`（delete） | 轮询：`note.changed` | 有：笔记、待办（行操作 `notes.update`）、笔记本（范围：笔记本） |

### 地址、机密、限制与付费使用

[@moonweaveai/orsus-experimental-integrations](../integrations/README.zh.md) 为本包注册的每个应用负责服务器地址校验、机密保存、运行限制和付费使用控制。

**地址。** 对于 `self-hosted` 和 `fixed` 应用，集成服务要求使用 `http:` 或 `https:`，移除内嵌凭据、查询串、片段和末尾斜杠，将每次 `AppHttp` 请求限制在连接的基准地址之内，并在 DNS 解析前后拒绝格式错误的主机、云元数据主机名以及链路本地或云元数据 IP 段。对于 `fields` 应用（`mail` 与 `postgresql`），应用会生成不含密码的展示地址，不使用 `context.http`，通过 `assertServerHost` 检查输入的主机名，且仅允许在连接 localhost 时关闭 TLS。

**机密。** 标为 `kind: 'secret'` 的表单字段保存在 `ctx.credentials` 的 `integrations/<connection>` 记录中，绝不出现在连接行或日志里。HTTP 应用在每次请求发出前通过 `AuthMethod.authorize` 注入凭据；`s3`、`mail` 与 `postgresql` 通过 `context.secret(key)` 为单次调用读取已保存的值。返回数据、URL、错误、预览和回执都会由集成服务移除机密。

**限制。** 请求时限、响应体大小上限、读取重试、`maxItems` 条数上限、结果与批准字数上限、回执保留和投递去重均由集成服务配置决定（详见[集成服务文档](../integrations/README.zh.md#use-this-package)）。直连协议应用还自行限制套接字和查询：`mail` 限制连接、套接字和操作超时并将单封邮件读取限制在 4 MiB；`postgresql` 在 `READ ONLY` 事务中执行每条查询，并施加 `statement_timeout`（默认 10 秒，上限 30 秒）和外层行数限制。

**修改与列表。** `events.update` 和 `contacts.update` 只改写已存储的 iCalendar 或 vCard 文本中被指定的属性，重复规则、提醒、时区、参与人回复、照片和地址都会保留。重复日程的时间修改作用于整个系列；如果会打乱排除日期、单独修改过的场次或重复规则，则拒绝修改。日程列表中每个场次占一行；当服务器不展开且本包无法计算该规则时，以 `recurrence: 'not-computed'` 标明；日程或单个场次为 `cancelled` 或 `tentative` 时带有 `status`。GitLab 轮询每轮最多读取 20 个所属项目中所有作者的新议题和合并请求，最久未检查的项目优先。

**付费使用。** 集成服务在 `freeOnly` 设置开启时（默认 `true`）会拒绝所有 `cost: 'metered'` 的应用。本包中有 34 个应用声明 `cost: 'free'`，GitHub 声明 `cost: 'own-account'`（适用成员自有账户与套餐），没有任何应用声明 `cost: 'metered'`。

<a id="understand-the-implementation"></a>
## 理解实现

**注册。** [src/index.ts](src/index.ts) 声明 `inject = ['integrations']`，并通过 `ctx.effect(() => ctx.integrations.registerApp(app), ...)` 注册 [src/apps.ts](src/apps.ts) 中的每一项；插件释放时会注销所有应用，但保留已保存的连接。

**共享协议模块。** 复用逻辑放在具体应用文件之外：[src/apps/gitea-family.ts](src/apps/gitea-family.ts) 服务于 Forgejo 与 Gitea，[src/protocols/webdav.ts](src/protocols/webdav.ts) 服务于 WebDAV 与 Nextcloud，[src/protocols/dav.ts](src/protocols/dav.ts) 与 [src/protocols/ical.ts](src/protocols/ical.ts) 服务于日历与通讯录，[src/locales.ts](src/locales.ts) 保存应用的双语错误文案。

**新增应用。** 每个应用包含四个部分：

1. **定义文件** — 在 `src/apps/<id>.ts` 中使用 `@moonweaveai/orsus-experimental-integrations/define` 的 `defineApp` 与 `operation`，声明 `id`、`name`、双语 `summary` 与 `examples`、`family`、`cost`、`server`、`auth`、`operations`（Zod `input`、明确的 `effect`，以及每个非读取操作的 `preview`）、可选 `events`（`triggers`、`poll` 和／或 `webhook`）、`tested` 和只读 `check`；随后追加到 [src/apps.ts](src/apps.ts) 的 `apps` 数组中。
2. **展示定义** — 在定义中填写 `presentation`，包含 `#rrggbb` 的 `accent`、1 到 3 个由固定默认输入的读取操作驱动的实时 `views`（可带 `write` 行操作）、覆盖每个 `read` 操作的 `results` 视图、覆盖每个 `send` 操作的 `drafts` 表单，以及可选的 `scope` 读取操作和输入参数名。
3. **测试** — 添加 `tests/<id>.spec.ts`，使用本地协议测试服务器（`tests/support/app-server.ts` 或 `tests/support/mail-server.ts`）覆盖登录、拒绝、读取、写入与预览、分页、错误映射、展示字段以及轮询或 webhook；[tests/definitions.spec.ts](tests/definitions.spec.ts) 会自动校验 `apps` 中的每一项，真实服务器检查放在 `tests/real/` 下。
4. **目录条目** — 在 [catalogue.json](../integrations/catalogue.json) 中新增或更新对应产品条目并设置 `"app": "<id>"`，使插件页将已审核目录条目与已注册应用关联起来。

<a id="model-experience"></a>
## 模型体验

### 已注册操作与输入

#### 模型看到的内容

本包自身不注册任何工具或系统提示词文本；当模型调用 `connector_find` 时，`@moonweaveai/orsus-experimental-integrations` 会从本包注册的定义中，按会话可用的账户返回匹配的操作标识、英文 `description` 说明、由各操作 Zod `input` 派生的 JSON 输入结构以及是否需要批准。

#### 令牌影响

加载本包不会向基础请求前缀增加任何令牌；每次 `connector_find` 回答只包含匹配的操作，且受 `@moonweaveai/orsus-experimental-integrations` 的 `findOperations` 与 `resultChars` 限制。

#### KV 缓存影响

将 `connector_find` 结果追加在更早的轮次之后会保持请求前缀；加载本包不会改动工具定义，也不会使此前的提示词前缀失效。

### 操作输出与批准预览

#### 模型看到的内容

当模型调用 `connector_call` 时，所选应用的 `run` 函数返回紧凑的 JSON `data`、可选 `url` 与可选 `more` 标记（应用内部先截断，再受 `@moonweaveai/orsus-experimental-integrations` 的 `resultChars` 限制），并全部标记为不可信；每个非读取操作还会生成纯文本 `preview` 供批准成员查看，而不会注入系统提示词。

#### 令牌影响

每次 `connector_call` 追加其参数与一个结果，大小取决于返回条数和各应用内的文本截断，并受 `@moonweaveai/orsus-experimental-integrations` 的 `resultChars` 上限约束。

#### KV 缓存影响

每次 `connector_call` 追加在更早的对话历史之后，不会改动工具描述，也不会使更早的缓存前缀失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **真实服务器验证覆盖** — 有 15 个应用针对各自真实的服务器完成了验证（`Forgejo`、`Vikunja`、`Gitea`、`Grafana`、对接 Conduit 的 `Matrix`、`ntfy`、`Prometheus`、`SearXNG`、对接 VersityGW 的 `S3 Storage`、对接 Radicale 的 `Calendar` 与 `Contacts`、完成登录／读取／非抓取写入与空轮询验证的 `FreshRSS`、`Miniflux`、对接 GreenMail 的 `Mail`，以及 `PostgreSQL`）。其余 20 个应用（`GitHub`、`GitLab`、`OpenProject`、`Plane`、`Nextcloud`、`WebDAV`、`GROBID`、`Zotero`、`Kroki`、`Penpot`、`Metabase`、`Uptime Kuma`、`MLflow`、`Ollama`、`OpenAI-compatible server`、`Mattermost`、`Zulip`、`Paperless-ngx`、`BookStack` 与 `Joplin`）仅在单元测试中针对记录或模拟的协议应答完成了验证，所有检查均未使用任何厂商账户。
- **未做实机验证的回调与传输路径** — 入站 webhook（`events.webhook`）仅在单元测试中以记录负载验证；`mail` 与 `postgresql` 的实机检查运行在本地明文连接上，TLS 校验与非 localhost 拒绝由单元测试覆盖；`freshrss` 的实机订阅添加与文章轮询受本地测试服务器的 SSRF 防护拦截而未能实测。
- **尚未包含 OAuth 2 登录** — 35 个内置应用目前均未定义 `oauth2` 登录方式，全部采用表单字段或本地无登录访问（`none`）。
- **通讯录目录链接** — `contacts` 已注册且可使用，但 [catalogue.json](../integrations/catalogue.json) 中的 Radicale 条目目前仅链接到 `calendar`，尚无单独链接到 `contacts` 的目录条目。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

None.

</details>
