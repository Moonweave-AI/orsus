# 工作流连接

[English](workflow.md) | 中文

在插件页添加 HTTPS 连接。按下表填写服务根地址，保留部署路径前缀，再在凭据栏中填写专用只读令牌。检查连接，打开工作流视图，按工作流 ID 限制智能体的访问范围。如果服务不支持对应的令牌认证，可使用私有网关验证令牌，仅放行下表列出的查询请求。

免费分类指自托管的社区版软件。托管套餐、基础设施和访问网关可能另行收费。

| 服务 | 连接方式与权限 | 返回的元数据 |
| --- | --- | --- |
| [Flowise](https://docs.flowiseai.com/api-reference/chatflows) | 填写服务器根地址和有权列出当前工作区对话流程的 Bearer 令牌。仅支持预测的密钥无法列出流程。 | 对话流程 ID、名称及服务提供的部署状态 |
| [Langflow](https://docs.langflow.org/api-flows) | 填写服务器根地址和用户 API 密钥。请求在 `x-api-key` 头中携带密钥，要求只返回流程摘要并排除示例。 | 流程 ID 和名称 |
| [Activepieces](https://www.activepieces.com/docs/endpoints/flows/list) | 填写服务器根地址、项目 ID 和管理控制台生成的具有项目读取权限的 API 密钥。不支持 API 密钥的社区版需要兼容网关。如果返回的项目不符，整次响应将被拒绝。 | 流程 ID、当前版本名称及启用状态 |
| [Node-RED](https://nodered.org/docs/api/admin/methods/get/flows/) | 填写管理 API 根地址和具有 `flows.read` 权限的 Bearer 令牌。Orsus 请求第 2 版响应，仅保留标签页。 | 标签页 ID、名称及启用状态 |
| [Prefect](https://github.com/PrefectHQ/prefect/blob/main/src/prefect/server/api/flows.py) | 填写包含账号和工作区路径的云端工作区 API 根地址，或以 `/api` 结尾的服务器 API 根地址。使用云端 API 密钥或网关 Bearer 令牌。 | 通过只读 `POST flows/filter` 查询已注册流程的 ID 和名称 |
| [Dagster](https://github.com/dagster-io/dagster/blob/master/python_modules/dagster-graphql/dagster_graphql/client/client_queries.py) | 填写 `/graphql` 之前的部署根地址。使用 [Dagster+ 用户令牌](https://docs.dagster.io/api/graphql/graphql-client) 或接受 `Dagster-Cloud-Api-Token` 的网关。固定 GraphQL 查询按代码库获取作业名称。 | 作业名称和由 URL 编码的位置、代码库及作业名称组成的 ID |
| [Temporal](https://github.com/temporalio/api/blob/master/temporal/api/workflowservice/v1/service.proto) | 填写 HTTP API 根地址、命名空间及可列出执行记录的 Bearer 令牌。仅支持 gRPC 的端点需要 HTTP 网关。 | 工作流 ID、类型名称及执行状态。多次运行可能共用工作流 ID。 |

## 限制

`workflows.list` 读取服务返回的第一页，可选填 `workflow` ID 在该页精确筛选。返回条数受 Host 上限约束。筛选结果为空不能说明工作流不存在。服务可能在列表响应中附带完整定义。Orsus 在返回元数据前丢弃节点、脚本、设置、输入、凭据和运行载荷。工作流名称和 ID 中请勿包含敏感内容。响应超出大小限制或格式错误会导致检查失败。这些连接不能编辑或部署工作流。

使用 Flowise [预测功能](https://docs.flowiseai.com/using-flowise/prediction)时，在连接中单独填写[流程密钥](https://docs.flowiseai.com/configuration/authorization/chatflow-level)。工作区令牌用于列出和查询流程。请选择可信的已部署 `CHATFLOW`。每次审批 `chatflows.predict` 时需核对 `workflow` UUID、`name` 和单个问题 `question`。Orsus 在发送前复核 ID、名称、部署状态和类型。服务端可以在不更改 ID 和名称的情况下修改节点，请在批准前检查工具及可能产生的费用。连接器不接受上传或配置覆盖，只返回流程 ID 和回答文本。结果不确定时，请先查看服务端记录再决定是否重试。

测试使用模拟 HTTPS 响应。实际部署时请核对服务版本、权限及可见的 ID。
