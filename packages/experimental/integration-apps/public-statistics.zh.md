# 官方统计、政策与法律文件

[English](public-statistics.md)

在「插件 → 应用」中连接来源。概览通过读取实际响应检查连接。Data Commons 需要密钥，其他五个来源使用公开 HTTPS 接口。请遵守各来源的使用限制和再分发条款，引用数据时保留来源、单位和日期。

## 经济统计

- [OECD 数据浏览器](https://www.oecd.org/en/data/insights/data-explainers/2024/09/api.html) — `datasets.list` 和 `datasets.search` 覆盖 OECD.SDD.NAD 国民账户目录，可按编号或英文关键词搜索。`gdp.read` 接受单个经济体和年份，如 `{"economy":"USA","year":2023}`。读取 DF_TABLE1 第 2.0 版中的 B1GQ 年度观测值。比较前请核对价格基准、货币、单位和转换方式。原始数值对应的十进制倍率指数见 UNIT_MULT。条数上限可能截断部分口径。请遵守 [OECD API 使用建议](https://www.oecd.org/en/data/insights/data-explainers/2024/11/Api-best-practices-and-recommendations.html)。
- [国家统计局](https://www.stats.gov.cn/sj/zxfb/) — `releases.latest` 读取数据发布首页。`releases.search` 在本地筛选该页的中文标题，例如 `{"query":"居民消费价格"}`。日期取自公告链接。统计表请查看公告原文。搜索范围不包括历史分页和正文。
- [联合国可持续发展目标数据库](https://unstats.un.org/SDGAPI/swagger/) — `goals.list` 列出目标，`indicators.search` 按指标代码和英文描述筛选。`indicators.read` 接受指标、M49 数字地区代码、可选年份和页码。例如 `{"indicator":"1.1.1","areaCode":1,"page":1}` 读取世界估计值。页码从 1 开始。比较分组与单位时请保留维度和属性。连接范围限于可持续发展目标数据库。
- [Data Commons](https://docs.datacommons.org/api/rest/v2/) — 输入自己的 API 密钥。概览读取最新的全球人口观测值。`observations.read` 接受实体与变量的 DCID，可指定年份、ISO 日期或 `LATEST`。例如 `{"entity":"country/CAN","variable":"Count_Person","date":"2020"}`。[观测值查询](https://docs.datacommons.org/api/rest/v2/observation)通过只读 POST 发送，密钥放在请求头中。不同数据集的估计值和日期可能不同，比较时请保留 facet ID 和数据集名称。

## 政策与法律文件

- [国务院政策文件库](https://sousuo.www.gov.cn/zcwjk/) — `policies.list` 读取首页结果。`policies.search` 接受中文关键词和从 1 开始的页码，例如 `{"query":"养老","page":1}`。请通过原文链接核对文件内容和状态。满页表示可能还有下一页。政策文件库和统计局数据发布依赖网站的公开页面结构，访问限制或改版可能导致读取失败。
- [EUR-Lex](https://eur-lex.europa.eu/) — 概览以通用数据保护条例为例。`documents.read` 使用大写 CELEX 编号查询[欧盟出版局 CELLAR 数据库](https://op.europa.eu/en/web/cellar)，例如 `{"celex":"32016R0679"}`。有英语记录时返回英文标题、文件日期和 EUR-Lex 链接。法律效力、修订和适用情况请以原始发布文件为准。
