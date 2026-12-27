# 项目与知识库连接

[English](projects.md) | 中文

这五个只读连接使用各服务商的固定 API 地址，只能读取账号可见的内容。添加连接并完成账号检查后，可在概览中查找后续请求所需的 ID。在连接设置中，可将智能体的访问范围限定为选中的看板、项目、页面或工作区。请只在登录凭据栏填写凭据，避免将凭据写入任务指令。

| 服务 | 登录凭据 | 查询工作进展 |
| --- | --- | --- |
| [Trello](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/) | Power-Up API 密钥和有读取权限的成员令牌 | 用 `boards.list` 列出看板，再把看板 ID 传给 `cards.list`，查看开放卡片、所属列表 ID、截止日期和完成状态。 |
| [Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) | Atlassian 邮箱、云端站点 ID 和有权读取用户、项目及工单的限定权限 API 令牌 | 用 `projects.list` 查找项目 ID。调用 `issues.search` 时把数字项目 ID 作为 `project` 传入，可将 `unresolved` 设为真，仅查看未解决的工单。结果按截止日期排序。 |
| [Confluence Cloud](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) | Atlassian 邮箱、云端站点 ID 和有权读取当前用户及页面的限定权限 API 令牌 | 用 `pages.list` 按标题或空间 ID 筛选。把页面 ID 传给 `pages.read`，读取存储格式的标记文本，最多返回 20,000 个字符。 |
| [Todoist](https://developer.todoist.com/api/v1/) | “设置 → 集成”中的个人 API 令牌 | 用 `projects.list` 和 `tasks.list` 查看活跃任务。计划日期和最终截止日期分别显示。 |
| [ClickUp](https://developer.clickup.com/reference/getfilteredteamtasks) | “设置 → 应用”中的个人令牌 | 用 `workspaces.list` 获取工作区 ID，再传给 `tasks.list`，查看任务状态及以 UTC 表示的截止时间。 |

使用 [Atlassian 限定权限令牌](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/)时，可访问站点的 `/_edge/tenant_info` 路径查找云端站点 ID。Orsus 通过 Atlassian API 网关访问该 ID 对应的站点。每个连接都会在保存前检查当前用户。

列表受主机设置的条数上限约束。Jira 项目列表接受 `startAt`，工单查询结果中的 `nextPageToken` 可用于请求下一页。Todoist 每条结果都带有下一页的 `cursor`。ClickUp 任务页码从零开始。服务商返回的单页条数超过主机上限时，只显示该页开头的若干条。

这些连接不会修改项目、订阅更新或创建提醒。包内测试使用本地 HTTP 响应和模拟凭据。
