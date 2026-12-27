# 公开公告与实习职位链接

在「应用」选择来源即可检查首页。四个公告应用使用发布方的固定地址，无需登录。用 `notices.list` 读取当前页，或用 `notices.search` 和 `{"keyword":"00001"}` 在本地筛选本页的标题、发布方或证券代码。筛选后按结果上限返回。本页无匹配项不代表历史上没有相关记录。

| 应用 | 发布方和范围 | 核实要点 |
|---|---|---|
| `hkexnews` | [港交所披露易](https://www.hkexnews.hk/listedco/listconews/index/lci.html?lang=zh)，主板上市公司近七日中文披露首页 | 发布时间采用香港时间。详情以链接中的发行人文件为准。GEM 和衍生产品另有索引。 |
| `cninfo` | [巨潮资讯](https://www.cninfo.com.cn/new/index)，首页最新公告 | 证券代码保留前导零。请打开公告详情核实文件及后续更正。 |
| `cada` | [中国汽车流通协会](https://www.cada.cn/Trends/list_89_1.html)，协会公告第一页 | 属于行业协会发布的通知，使用前请核对发文主体和适用会员范围。 |
| `rail-12306` | [中国铁路 12306](https://www.12306.cn/mormhweb/zxdt/index_zxdt.html)，当前公开公告 | 日期取自公告原文路径。乘车日期请查阅公告正文，实时余票请在 12306 核实。应用不办理购票或监控余票。 |

可选的 `notice.published` 订阅首次仅记录当前页。后续轮询按新发现的公告编号触发，同时保留发现时间与原始发布日期。两次轮询之间已移出首页的公告可能遗漏，同一编号下的更正不会再次触发。登录页或验证页会导致读取失败。应用不使用发布方的登录会话。

## 信息流订阅

信息流预设包含 [Intel 投资者关系](https://www.intc.com/news-events/press-releases/rss) 的公司新闻稿、[香港联交所参与者通告](https://www.hkex.com.hk/Services/RSS-Feeds/The-Stock-Exchange-of-Hong-Kong-Limited?sc_lang=zh-HK) 和[日本邮便国际邮递服务公告](https://www.post.japanpost.jp/rss/int.xml)。新闻稿代表公司自身表述。交易所通告面向市场参与者。邮政公告说明邮路及服务条件变化，无法访问个人包裹记录。

## 实习职位发现

`shixiseng` 使用 [Brave 网页搜索 API](https://api-dashboard.search.brave.com/documentation/services/web-search)。连接检查、刷新概览和搜索会消耗 Brave 套餐额度，可能产生费用。只需提供 Brave API 密钥。`jobs.list` 查询实习职位，`jobs.search` 将 `{"keyword":"上海 数据分析"}` 等关键词发送给 Brave。请勿在查询中填写个人信息。应用从前 20 条搜索结果中筛选[实习僧](https://www.shixiseng.com/home)职位直链，移除跟踪参数并标注搜索来源。收录信息可能过期，请打开职位原页确认雇主、岗位条件及投递期限。应用不会登录招聘账户、投递简历或后台轮询。
