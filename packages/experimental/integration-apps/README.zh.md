---
description: "通过 Orsus 连接应用账户、读取数据、审批更改并订阅更新。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-integration-apps

[English](README.md) | 中文

## 概述

从插件页连接自托管服务或个人账户。成员可以查看实时内容，为智能体限制可用的操作，并在应用支持时让新事件触发自动化。写入、发送和删除默认需要批准。连接依赖 `@moonweaveai/orsus-experimental-integrations`，密钥保留在凭据库。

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

[src/apps.ts](src/apps.ts) 导出的定义都会注册到 `ctx.integrations`。会改变状态的操作带有影响标记（`write`、`send` 或 `delete`），除非成员修改连接规则，否则默认需要批准；只读应用不执行写入。每个已注册应用都提供 1 到 3 个实时视图，标有范围的应用支持成员将智能体限制在账户的选定部分内。选定的文件夹包含其下的内容，访问时指明该文件夹及其内部路径。选定架构后，`query.select` 会被拒绝。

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
| Google Colab（`colab`） | 通过 Google 官方的 `google-colab-cli` 读取计算单元余额、列出实例、启动 CPU、GPU 或 TPU 实例、在上面运行代码并停止实例 | 用户在 Google 页面登录，再粘贴页面显示的验证码 | `runtimes.start`（write，每次都询问并标明硬件型号）、`runtimes.run`（write）、`runtimes.stop`（write） | 无 | 有：运行中的实例、计算单元 |
| FreshRSS（`freshrss`） | 列出订阅源、未读计数与文章；更改文章状态；标记流为已读；添加或移除订阅源 | 用户名与 API 密码（`user`、`apiPassword`） | `entries.set-state`（write）、`stream.mark-read`（write）、`subscriptions.add`（write）、`subscriptions.remove`（delete） | 轮询：`entry.published` | 有：未读（行操作 `entries.set-state`）、已收藏、订阅源 |
| Miniflux（`miniflux`） | 列出订阅源、分类与文章；阅读文章；设置状态；切换收藏；添加、刷新或删除订阅源 | 访问令牌（`token`）或密码（`user`、`password`） | `entries.set-status`（write）、`entries.toggle-bookmark`（write）、`feeds.create`（write）、`feeds.refresh`（write）、`feeds.delete`（delete） | 轮询 + webhook：`entry.created`、`entry.saved`（仅 webhook） | 有：未读、收藏、订阅源（范围：订阅源） |
| Matrix（`matrix`） | 列出与查看房间；读取最近与历史消息；发送或撤回消息；创建、加入或离开房间 | 访问令牌（`token`） | `messages.send`（send）、`messages.redact`（delete）、`rooms.create`（write）、`rooms.join`（write）、`rooms.leave`（write） | 轮询：`message.received` | 有：最近消息、房间（范围：房间） |
| QQ（`qq`） | 列出频道、好友、群成员和历史消息；官方机器人只在开启关注时接收消息，读不到更早的历史；发送文字、Markdown 和文件；两分钟内撤回 | QQ 官方机器人（`bot`：AppID、AppSecret）、本地 QQ 采集（`local-qq`）或 OneBot v11 桥接（`onebot`，NapCat/LLOneBot/Lagrange） | `messages.send`、`messages.media`、`messages.reply`、`messages.group`（send）、`messages.recall`（delete） | 轮询（机器人网关）+ webhook（HMAC，OneBot）：`message.received`、`directory.updated` | 有：QQ 群聊、QQ 好友、最近会话（Windows）或当前账号 |
| 微信（`wechat`） | 通过内置 `wechatauto-replica` 读取会话、群聊、好友、成员、全类型消息、朋友圈、标签与防撤回记录，解密媒体文件，并支持发送文字、文件、转发、拍一拍、撤回、朋友圈互动与备注修改（发送上限为每个连接每天 200 次，同一群每 3 秒一条文字） | 本机微信（`wechatauto`，自动识别） | `messages.send`、`messages.media`、`messages.forward`、`messages.pat`（send）；`messages.recall`（delete）；`moments.interact`、`contacts.remark`（write） | 实时 WAL 监听 + 轮询：`message.received`、`message.recalled`、`directory.updated` | 有：最近会话、群聊名单、好友名单 |
| 企业微信（`wecom`） | 读取企业通讯录成员、微信客服会话、群聊详情及全类型客服消息；支持成员单发、群聊发送或群机器人推送 | CorpID + Secret + AgentId（`app`）、群机器人（`webhook-bot`）或直接令牌（`token`） | `messages.send`、`messages.group`（send） | 轮询 + webhook：`message.received`、`directory.updated` | 有：企业成员、客服与入口、已连接账号 |
| Telegram（`telegram`） | 发现活跃会话与群组、读取群管理员、通过 `getUpdates` 实时接收全类型消息并发送回复 | BotFather 令牌（`token`） | `messages.send`（send） | 轮询 + webhook：`message.received` | 有：活跃会话、已连接账号 |
| 钉钉（`dingtalk`） | 接收全类型机器人回调并支持单聊、群聊与自定义群机器人自动发送 | 内部应用 AppKey、AppSecret 与 RobotCode（`robot`）或群机器人（`webhook-bot`） | `messages.send`、`messages.group`（send） | webhook：`message.received` | 有：已连接账号 |
| Slack（`slack`）、Discord（`discord`）、飞书（`feishu`）、Microsoft Teams（`teams`） | 列出群聊/频道与联系人/成员，解析图片、文件、卡片、富文本等全类型消息，支持单聊与群聊发送 | Slack/Discord 机器人令牌、飞书自建应用（`app`）/群机器人（`webhook-bot`）/令牌或 Graph 委托令牌 | `messages.send`（send） | 多会话轮询（`watch: *` 或飞书自建应用自动轮询）+ webhook：`message.received`、`directory.updated` | 有：群聊与会话、通讯录、已连接账号 |
| Mattermost（`mattermost`） | 列出团队与频道；读取与搜索消息及话题；发送、编辑或删除消息；添加表情回应 | 访问令牌（`token`） | `posts.send`（send）、`posts.edit`（send）、`posts.delete`（delete）、`reactions.add`（send） | 轮询 + webhook：`post.created` | 有：最近消息、频道、团队（范围：频道） |
| ntfy（`ntfy`） | 拉取主题消息；检查服务状态与账户配额；发布、清空或删除通知 | 访问令牌（`token`）、密码（`user`、`password`）或无需登录（`none`） | `messages.publish`（send）、`messages.clear`（write）、`messages.delete`（delete） | 无 | 有：账户配额、服务状态 |
| Zulip（`zulip`） | 列出频道、主题与消息；发送频道消息或私信；编辑或删除消息；添加表情回应 | 邮箱与 API 密钥（`email`、`apiKey`） | `messages.send-channel`（send）、`messages.send-direct`（send）、`messages.edit`（send）、`messages.delete`（delete）、`reactions.add`（send） | 轮询 + webhook：`message.received` | 有：未读、提及我、频道（范围：频道） |
| 日历（CalDAV）（`calendar`） | 列出日历；列出近期或区间日程；读取、创建、更新与删除日程 | 用户名与密码（`user`、`password`） | `events.create`（write）、`events.update`（write）、`events.delete`（delete） | 轮询：`event.changed`、`event.removed` | 有：今天、近期日程、日历（范围：日历） |
| 通讯录（CardDAV）（`contacts`） | 列出通讯录；搜索、读取、创建、更新与删除联系人 | 用户名与密码（`user`、`password`） | `contacts.create`（write）、`contacts.update`（write）、`contacts.delete`（delete） | 无 | 有：联系人、通讯录（范围：通讯录） |
| 邮件（IMAP / SMTP）（`mail`） | 列出邮箱；通过 IMAP 搜索与阅读邮件；创建草稿；通过 SMTP 发送邮件 | IMAP 与 SMTP 主机、可选端口与 TLS 开关、用户名与应用密码（`imapHost`、`imapPort`、`smtpHost`、`smtpPort`、`user`、`password`、`tls`） | `drafts.create`（write）、`messages.send`（send） | 轮询：`message.received` | 有：未读邮件、收件箱、文件夹（范围：文件夹） |
| Paperless-ngx（`paperless`） | 搜索与读取 OCR 文档；列出标签与往来方；更新文档；添加备注；删除文档；创建标签 | 访问令牌（`token`） | `documents.update`（write）、`documents.note`（write）、`documents.delete`（delete）、`tags.create`（write） | 轮询：`document.added` | 有：最近文档、往来方、标签 |
| BookStack（`bookstack`） | 列出与阅读书籍及页面；搜索知识库内容；创建、更新与删除页面 | API 令牌 ID 与密钥（`tokenId`、`tokenSecret`） | `pages.create`（write）、`pages.update`（write）、`pages.delete`（delete） | 无 | 有：最近页面、书籍（范围：书籍） |
| Joplin（`joplin`） | 列出笔记本、笔记与标签；搜索与阅读笔记；创建、更新或删除笔记；新建笔记本 | 授权令牌（`token`） | `notes.create`（write）、`notes.update`（write）、`folders.create`（write）、`notes.delete`（delete） | 轮询：`note.changed` | 有：笔记、待办（行操作 `notes.update`）、笔记本（范围：笔记本） |

<a id="connect-by-task"></a>
### 按用途连接

| 用途 | 入口和范围 |
| --- | --- |
| 项目与文档 | 项目和截止日期 [EN](projects.md) · [中文](projects.zh.md) · Notion、Logseq 和思源笔记 [EN](knowledge.md) · [中文](knowledge.zh.md) · Google 和 Microsoft 办公应用 [EN](office.md) · [中文](office.zh.md) |
| 模型与计算 | 模型、数据集和图像队列 [EN](ai.md) · [中文](ai.zh.md) · 工作负载和受控调度 [EN](compute.md) · [中文](compute.zh.md) |
| 通信与工作流 | 消息、群组和通知 [EN](more-messaging.md) · [中文](more-messaging.zh.md) · 查看工作流 [EN](workflow.md) · [中文](workflow.zh.md) |
| 素材与数据 | 图片和三维模型 [EN](media-search.md) · [中文](media-search.zh.md) · 扩展与开放目录 [EN](registry-search.md) · [中文](registry-search.zh.md) · 经济与公共数据 [EN](public-data.md) · [中文](public-data.zh.md) |
| 即时通信与邮件 | Signal、iMessage、RCS、WPS 和腾讯会议 [EN](account-communications.md) · [中文](account-communications.zh.md) · 桥接聊天室、JMAP 和 Apprise [EN](open-messaging.md) · [中文](open-messaging.zh.md) |
| 会议与推送 | 会议室与通话状态 [EN](meetings.md) · [中文](meetings.zh.md) · Web Push 和 WebSub [EN](push-services.md) · [中文](push-services.zh.md) |
| 数据与公告 | 统计数据、政策与法规 [EN](public-statistics.md) · [中文](public-statistics.zh.md) · 披露、招聘与出行 [EN](disclosures.md) · [中文](disclosures.zh.md) |
| 本地模型与实验服务 | 本地推理服务器 [EN](local-inference.md) · [中文](local-inference.zh.md) · 训练记录与智能体 [EN](experiment-services.md) · [中文](experiment-services.zh.md) · 百科与论文 [EN](research-index.md) · [中文](research-index.zh.md) |
| 科研与出版 | 推理与实验 [EN](model-tools.md) · [中文](model-tools.zh.md) · 实验室动态与会议论文 [EN](research-news.md) · [中文](research-news.zh.md) · 新闻与媒体搜索 [EN](media-news.md) · [中文](media-news.zh.md) |
| 生活与设备 | 家庭、地点和预算 [EN](life.md) · [中文](life.zh.md) · [NetBird](https://docs.netbird.io/api/resources/peers)、[Tailscale](https://tailscale.com/api) 与 [Headscale](https://headscale.net/stable/ref/remote-cli/) 只读设备列表 |
| 文件与笔记 | [Syncthing](https://docs.syncthing.net/dev/rest.html) 查看设备和同步目录。[rclone](https://rclone.org/rc/) 浏览已配置的远端。启用 [Obsidian Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) 后可读取仓库、提取双链和追加 Markdown |
| 订阅 | 选择 RSSHub 或站点的公开 RSS、Atom、JSON Feed 地址。分别填写源站和以 `/` 开头的路径，路径可带查询参数。不要填写含口令的私有链接 |

启用订阅后，首次轮询记录当前条目，之后以 `entry.published` 报告新增条目。条目按来源标识去重，缺少标识时使用链接或标题和日期。发布方在两次轮询之间移除的内容可能无法采集。

**Pinterest 灵感画板。** 使用已授权账号的 OAuth 访问令牌。只读连接使用 `boards:read` 和 `pins:read` 查看[画板](https://developers.pinterest.com/docs/api/v5/boards-list/)与[收藏的 Pin](https://developers.pinterest.com/docs/api/v5/boards-list_pins/)。[账号内搜索](https://developers.pinterest.com/docs/api/v5/search_user_pins-list/)支持关键词或 Pin ID，可能还需 `boards:read_secret` 和 `pins:read_secret`。[v5 公开规范](https://github.com/pinterest/api-description/blob/main/v5/openapi.yaml)未提供 Lens 以图搜图接口。选择**整理画板**时使用正式 API，需要 `boards:write` 和 `pins:write`。[创建画板](https://developers.pinterest.com/docs/api/v5/boards-create/)和[收藏 Pin](https://developers.pinterest.com/docs/api/v5/pins-save/)需逐次批准。请核对可见范围。若操作结果不明，请先用 `boards.get` 和 `boards.pins` 回读，再决定是否重试。

**Crossref 引文核对。** 连接无需账号。`citations.verify` 仅向 [Crossref Works API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) 发送 DOI，在本地核对题名 `title`、按原顺序填写的作者全名 `authors` 和期刊或书名 `source`。结果保留双方的值和登记记录链接。比较忽略大小写和连续空白。冲突优先于缺证，缺少字段或查无记录时标记为 `insufficient`。元数据匹配无法证明论文支持引述的观点。

**逐次审批。** LangGraph 可以基于已部署的图创建助手。Flowise 可以向可信的已部署对话流程发送问题。查看列表不会运行流程。运行流程可能调用工具并产生上游费用。

**rclone 文本读取。** 可将智能体的访问范围限定在选定的远端。已认证的 [RC 服务器开放文件读取](https://rclone.org/rc/#rc-serve)后，调用 `files.read` 可按已配置的远端名称和相对路径读取单个文件。支持不超过 16 KiB 的 UTF-8 纯文本、Markdown、CSV、TSV 和 JSON，返回 SHA-256 摘要。若提供预期摘要，校验不符则拒绝返回内容。此操作不会开启服务器文件读取或写入文件。

**所选笔记之间的链接。** 调用 Obsidian 的 `notes.read`（`path`）或 Logseq、思源笔记的 `pages.read`（`id`）时，传入数组并把目标笔记放在首位。结果包含目标正文、所选来源、带行号和引文的链接，以及所选范围内指向目标的反向链接。思源笔记使用原始 Kramdown。系统只在本地匹配链接，不打开链接目标。Obsidian 短名称须在所选范围内唯一。来源和链接数量均受条目上限约束，每篇最多分析 20,000 个字符。`more` 表示结果有截断。

**[GDELT](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)。** `articles.search` 和 `coverage.timeline` 使用英文主题，可通过 `sourceLanguage` 和 `sourceCountry` 筛选，例如 Spanish 和 Mexico。趋势默认显示总体报道占比，把 `groupBy` 设为 `language` 或 `country` 可按报道语种或媒体所在国分组。

**[changedetection.io](https://changedetection.io/docs/api_v1/index.html)。** 调用 `watches.list` 时单独传入已有监控的 `watchId`。无快照返回 `empty`，仅一次快照标为基线 `baseline`，两次及以上返回最近两次的时间戳和最多 320 个字符的文本差异。不会触发重新检查。以上两个服务遇到 HTTP 429 均停止请求。

### Google Colab

Orsus 运行 Google 官方命令行工具 `google-colab-cli` 0.8.1，因此 Google 看到的是该工具及其自身的登录身份。首次连接时，会把固定版本的 `uv`、Python 3.12 以及按哈希锁定依赖的该工具下载到 Orsus 数据目录的 `colab` 文件夹。随后对话框给出 Google 登录页面；用户登录后复制页面显示的验证码，并在 10 分钟内粘贴回来。登录文件保存在只有用户本人账户可读的文件夹中，移除账号会停止由 Orsus 启动的实例并删除该文件夹。启动实例每次都会询问并标明硬件型号。由于该工具无法得知实例上是否有代码在运行，Orsus 不会自行停止实例；重启后仍会列出实例、显示运行时长并提供停止按钮。Google 称该工具只支持 Linux 和 macOS；在 Windows 上，Orsus 以 UTF-8 模式启动它。

### 地址、机密、限制与付费使用

[@moonweaveai/orsus-experimental-integrations](../integrations/README.zh.md) 为本包注册的每个应用负责服务器地址校验、机密保存、运行限制和付费使用控制。

**地址。** 对于 `self-hosted` 和 `fixed` 应用，集成服务要求使用 `http:` 或 `https:`，移除内嵌凭据、查询串、片段和末尾斜杠，将每次 `AppHttp` 请求限制在连接的基准地址之内，并在 DNS 解析前后拒绝格式错误的主机、云元数据主机名以及链路本地或云元数据 IP 段。对于 `fields` 应用（`mail` 与 `postgresql`），应用会生成不含密码的展示地址，不使用 `context.http`，通过 `assertServerHost` 检查输入的主机名，且仅允许在连接 localhost 时关闭 TLS。

**机密。** 标为 `kind: 'secret'` 的表单字段保存在 `ctx.credentials` 的 `integrations/<connection>` 记录中，绝不出现在连接行或日志里。HTTP 应用在每次请求发出前通过 `AuthMethod.authorize` 注入凭据；`s3`、`mail` 与 `postgresql` 通过 `context.secret(key)` 为单次调用读取已保存的值。返回数据、URL、错误、预览和回执都会由集成服务移除机密。

**限制。** 请求时限、响应体大小上限、读取重试、`maxItems` 条数上限、结果与批准字数上限、回执保留和投递去重均由集成服务配置决定（详见[集成服务文档](../integrations/README.zh.md#use-this-package)）。直连协议应用还自行限制套接字和查询：`mail` 限制连接、套接字和操作超时并将单封邮件读取限制在 4 MiB；`postgresql` 在 `READ ONLY` 事务中执行每条查询，并施加 `statement_timeout`（默认 10 秒，上限 30 秒）和外层行数限制。

**修改与列表。** `events.update` 和 `contacts.update` 只改写已存储的 iCalendar 或 vCard 文本中被指定的属性，重复规则、提醒、时区、参与人回复、照片和地址都会保留。重复日程的时间修改作用于整个系列；如果会打乱排除日期、单独修改过的场次或重复规则，则拒绝修改。日程列表中每个场次占一行；当服务器不展开且本包无法计算该规则时，以 `recurrence: 'not-computed'` 标明；日程或单个场次为 `cancelled` 或 `tentative` 时带有 `status`。GitLab 轮询每轮最多读取 20 个所属项目中所有作者的新议题和合并请求，最久未检查的项目优先。

**费用。** 默认开启的 `freeOnly` 会拦截标记为 `metered` 的应用，包括可派发任务的 Nomad。自有账户仍受提供商的套餐、配额和许可条件约束。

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

- **Windows 上的 QQ。** 本机 QQ 连接优先使用已授权的消息源或 OneBot v11 桥接。仅有一个可识别的本机账号且没有完整读取器时，连接可读取 Windows 聊天通知。通知可能缺失、截断或合并，按标题分组，时间取通知到达时间。预览标记为 `previewOnly`，不含原始附件，只产生 `preview.updated`。无通知时显示等待。每个连接在内存中最多保留 500 条预览，断开连接时清除。已投递的事件遵循集成服务的保留规则。文件变更仅提示重新读取，`desktopRefreshMs` 默认合并 1,500 毫秒内的变更。
- **Windows 上的微信。** 微信完全通过内置的 `wechatauto-replica` Python 运行时对接已运行的 Windows 微信 4.x（`4.1.12+`）客户端；非 Windows 主机会返回明确的平台不支持提示。
- **本机验收。** 在 Windows 上设置 `ORSUS_TEST_DESKTOP_CHATS=1` 运行 [实机测试](tests/real/windows-chat.e2e.ts)。每个账号须返回至少一条本地日期为今天的聊天记录。通知不计入验收。仅当 `ORSUS_TEST_DESKTOP_PRINT=1` 时输出样本原文。
- **聊天账号。** 常规测试使用模拟服务。官方接口要求 [QQ 机器人](https://bot.q.qq.com/wiki/develop/api-v2/)。发送权限和送达状态需单独确认。轮询以最新一页为起点，突发消息超出一页时可能遗漏。[消息渠道](../channels/README.zh.md)独立处理签名回调。
- **验证范围** — 测试使用本地 HTTP 服务和固定响应。实际账户的授权、可用范围和版本需要在对应的连接页面核实。
- **未做实机验证的回调与传输路径** — 入站 webhook（`events.webhook`）仅在单元测试中以记录负载验证；`mail` 与 `postgresql` 的实机检查运行在本地明文连接上，TLS 校验与非 localhost 拒绝由单元测试覆盖；`freshrss` 的实机订阅添加与文章轮询受本地测试服务器的 SSRF 防护拦截而未能实测。
- **OAuth 登录。** Google 和 Microsoft 办公应用需要提供商登记的客户端与可用的回调地址。没有可核实的账户标识时，重新授权会创建独立连接。
- **设备范围。** 设备列表只显示管理接口返回的状态。远程终端仍需单独配置 SSH。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

None.

</details>
