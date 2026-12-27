# TensorBoard 与 LangGraph

[English](experiment-services.md)

在「插件 → 应用」中连接 Orsus 主机可以访问的服务。回环地址指该主机。请填写部署根地址，保留必要的路径前缀。使用凭据时，除回环地址外必须使用 HTTPS。只有服务明确允许时才选择免登录。可在应用页面为智能体选择运行记录、助手或线程。成员可见范围由服务器账户权限决定。

## TensorBoard

连接支持[标量插件](https://github.com/tensorflow/tensorboard/blob/master/tensorboard/plugins/scalar/http_api.md)的 TensorBoard，例如 `http://127.0.0.1:6006`。代理可使用 Bearer 令牌或 HTTP Basic 凭据。连接时读取标量标签索引。索引为空可能表示还没有记录标量的运行。

1. 用 `runs.list` 获取运行名称和标签数量。
2. 用 `tags.list` 指定完整运行名称，例如 `{"run":"train"}`。结果省略标签描述。
3. 用 `scalars.history` 指定运行和标签，例如 `{"run":"train","tag":"loss","fromStep":100,"throughStep":500}`。起止步数均可省略，包含边界。每个点有 Unix 秒时间戳、步数和值。重复步数按服务器顺序保留。

前两个列表的偏移量从零开始。历史查询默认返回最后一页，偏移量从筛选结果末尾倒数。每次增加本页返回的点数即可读取更早的一页。TensorBoard 可能在返回前采样。主机会在本地筛选前执行响应字节上限，缩小步数区间不能减少服务器响应大小。

## LangGraph Agent Server

按部署要求选择 LangSmith API 密钥、自定义 Bearer 令牌或免登录。连接时检查[助手搜索](https://docs.langchain.com/langsmith/agent-server-api/assistants/search-assistants)权限。查询线程还需要[线程搜索](https://docs.langchain.com/langsmith/agent-server-api/threads/search-threads)权限。两者都通过只读 POST 请求指定返回字段。

- `assistants.search` 可指定图 ID 和偏移量。结果包含助手 ID、图 ID、名称、版本和资源标识。
- `threads.search` 可按 `idle`、`busy`、`interrupted` 或 `error` 筛选，并指定偏移量。结果包含线程 ID、资源标识、状态和更新时间。两个搜索的偏移量均从零开始。未限制范围时可按本页返回行数递增。
- `threads.status` 使用线程结果中的 `resource`，包含 `thread:` 前缀。空结果表示服务器没有返回可见的匹配线程。
- `resources.list` 提供有数量上限的首批授权选项。即使 UUID 相同，助手和线程的标识前缀也不同。授权助手不会自动授权线程。受限列表可能在服务器分页后省略未授权的行。

如需[新建助手](https://docs.langchain.com/langsmith/agent-server-api/assistants/create-assistant)，请使用有查询和创建权限的凭据登录。调用 `assistants.create` 时，填写已获授权助手的 `resource` 和 `graphId`，再指定新名称 `name`。逐次审批后，Orsus 会[核对来源助手](https://docs.langchain.com/langsmith/agent-server-api/assistants/get-assistant)，使用图的默认配置创建独立助手。新 ID 不会自动加入授权列表。结果不确定时，请先检查助手列表再决定是否重试。

即使服务器忽略字段选择，连接器也会丢弃多余内容。它不请求线程状态数据、消息历史、中断内容，也不会启动运行。查询或创建时返回的助手配置会被丢弃。获得授权的读者仍可看到标识、名称和标量标签。
