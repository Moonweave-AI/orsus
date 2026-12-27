# 搜索目录和查看监控项目

[English](registry-search.md)

在**插件 → 应用**中选择服务，再点**连接**。连接检查使用应用页展示的示例词查询一条记录。changedetection.io 则读取现有监控项目的元数据。搜索词会发送给所选服务，请勿在搜索词中包含密钥。

| 服务与设置 | 只读操作 | 当 `more` 为真时 |
| --- | --- | --- |
| [MCP Registry](https://registry.modelcontextprotocol.io/docs)，无需登录 | `servers.search` 按名称查找已发布的最新服务器版本。 | 将 `nextCursor` 传给 `cursor`。 |
| [Open VSX](https://open-vsx.org/swagger-ui/index.html)，无需登录 | `extensions.search` 返回命名空间、扩展名和版本。 | `offset` 从零开始，每次增加本次返回的条数。 |
| [Wikidata](https://www.wikidata.org/wiki/Wikidata:Data_access)，无需登录 | `entities.search` 查询条目标识符和标签。`language` 可设为 `zh` 等语言代码，默认是 `en`。 | 将 `nextOffset` 传给 `offset`。 |
| [Internet Archive](https://archive.org/advancedsearch.php)，无需登录 | `items.search` 支持 `title:water AND mediatype:texts` 这样的高级搜索表达式。 | `page` 从 1 开始递增。 |
| [Data.gov 目录 API](https://resources.data.gov/catalog-api/)，填写 [API 密钥](https://api.data.gov/signup/) | `datasets.search` 通过 GSA v4 查询公开数据集标题、描述和目录链接。 | 将 `nextCursor` 传给 `cursor`。 |
| [changedetection.io](https://changedetection.io/docs/api_v1/)，填写实例根地址和设置中的 API 密钥 | `watches.list` 按最近变化时间倒序列出现有监控项目。可选的 `query` 在本地筛选显示的标题。时间为 Unix 秒数。 | 缩小标题筛选范围。服务器一次返回整个监控索引。 |

每次搜索的 `query` 为 1–200 个字符，最多返回十条匹配项，Data.gov 最多三条。连接的条数和字节限制同样适用。描述仅为摘录。响应过大或达到页码、偏移量上限时，请缩小搜索范围。服务自身的配额和访问规则仍然有效。

适配器只读元数据，不下载软件包、数据文件、媒体或快照，不联系目录中的服务器或被监控的网站，也不创建监控或触发重新检查。目录收录不代表软件包可以安全安装。
