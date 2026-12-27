# 经济数据、企业披露、政策与新闻

在「插件 → 应用」中选择来源，连接后查看概览。连接检查读取概览所用的首页。搜索会通过 HTTPS 将关键词或标识符发送给相应服务。每次操作只读取一份有数量上限的响应。空页或截断的结果不能证明没有相关记录。

向世界银行、IMF 和 GDELT 发送的匿名请求会在用户代理中标明 Orsus。遇到 HTTP 401 或 403，请查看服务商的公开接口访问政策。遇到连接错误，请检查网络与服务状态后重试。

## 经济数据

- [世界银行指标](https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structures)无需密钥。`indicators.list` 显示指标代码首页。`indicators.read` 接受三位大写经济体或地区代码、指标代码和起止年份，含首尾两年。例如 `{"country":"JPN","indicator":"NY.GDP.MKTP.CD","from":2019,"to":2024}`。单次最多请求 100 行，较长序列可分段查询。单位字段为空时，请核对指标名称。
- [IMF DataMapper](https://www.imf.org/external/datamapper/api/v1/help) 无需密钥。先用 `indicators.search` 搜索英文名称或代码，再用 `indicators.read` 指定经济体、指标和可选年份。例如 `{"country":"USA","indicator":"NGDP_RPCH","year":2024}`。年度序列可能包含估算或预测，比较前请核实发布版本和单位。
- [FRED](https://fred.stlouisfed.org/docs/api/fred/api_key.html) 要求每位用户使用自己的密钥。概览显示月度 FEDFUNDS，单位为百分比。用 `series.search` 搜索关键词，然后用 `series.read` 指定序列代码，可通过 `start` 和 `end` 指定 ISO 日期。小数以字符串保留原始精度，缺失值返回 null。密钥通过 HTTPS 查询参数发送，请勿记录完整请求网址。再分发前请核对[使用条款及第三方数据权利](https://fred.stlouisfed.org/docs/api/terms_of_use.html)。

**本产品使用 FRED® API，未经圣路易斯联邦储备银行认可或认证。**

## 企业披露和政策文件

- [SEC EDGAR](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) 需要真实机构名（ASCII）、联系邮箱和默认公司 CIK。Orsus 通过 User-Agent 发送机构名和邮箱。`filings.search` 接受数字字符串 CIK 和可选的精确表格类型，例如 `10-K`。它读取近期申报记录并返回索引链接，不含旧档案和全文检索。应用将请求尝试间隔限制在至少 110 毫秒。所有客户端和设备的总请求量都应遵守 [SEC 每秒十次的上限](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)。
- [Federal Register](https://www.federalregister.gov/developers/documentation/api/v1) 无需密钥。使用 `documents.search` 输入关键词，可指定从 1 开始的页码。请打开文件链接并对照正式出版版本核实条文及生效日期。

## 全球新闻

[GDELT DOC 2.0](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) 无需密钥。概览显示近 24 小时的气候新闻。`articles.search` 返回报道链接，`coverage.timeline` 返回相关报道占监测新闻的百分比。两者均接受查询词（如 `climate sourcecountry:france`）与时间范围 `24h`、`7d` 或 `30d`。超出上限的时间线保留最近的时间段。每两次请求至少间隔五秒，首次连接检查也计入。统计仅涵盖 GDELT 监测范围，请通过原文链接核实报道。
