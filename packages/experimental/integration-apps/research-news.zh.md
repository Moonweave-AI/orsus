# 科研动态与会议论文

[English](research-news.md)

在「插件 → 应用」选择机构或会议并检查连接。各应用通过 HTTPS 读取公开资料，无需账号。打开概览时获取当前页面。网站可用性、索引延迟和匿名访问配额都会影响结果。

## 机构动态

用 `news.list` 读取标题和原文链接。用 `news.search` 并传入 `{"query":"vision"}` 可在本地筛选同一页的标题。索引提供日期时一并显示。若页面中已找不到可识别的条目，连接检查会报错。

| 应用 | 收录范围 |
| --- | --- |
| `meta-ai` | [Meta 新闻室人工智能公告](https://about.fb.com/news/tag/ai/)，来自[专题订阅源](https://about.fb.com/news/tag/ai/feed/) |
| `stanford-hai` | [斯坦福 HAI 官网新闻](https://hai.stanford.edu/news) |
| `deepseek-news` | [DeepSeek API 更新日志](https://api-docs.deepseek.com/updates/)，附章节链接 |
| `qwen-news` | 按创建时间排列的[通义千问公开模型仓库](https://huggingface.co/Qwen)，有任务标签时一并显示 |
| `zhipu-news` | [智谱模型与产品发布记录](https://docs.bigmodel.cn/cn/update/new-releases)，各条目共用发布日志链接 |
| `shanghai-ai-lab` | [上海人工智能实验室](https://www.shlab.org.cn/)首页新闻卡片 |

## 会议论文

用 `papers.list` 查看当前索引页，或用 `papers.search` 查询。可选参数为 `query`、`year` 和 `page`（1–100）。例如，`{"query":"vision","year":2024,"page":1}` 会把主题和年份发送给索引服务。每次请求最多读取 100 条候选记录。可通过返回的 DOI 或出版链接核对原文。

[OpenAlex](https://help.openalex.org/api/) 按主要出版来源限定会议范围，涵盖 [EMNLP](https://openalex.org/S4363608991)（`emnlp`）、[CoRL](https://openalex.org/S4306506823)（`corl`）、[ICRA](https://openalex.org/S4210217939)（`icra`）和 [Robotics: Science and Systems](https://openalex.org/S4306420803)（`robotics-rss`）。应用逐条核对来源 ID。发表时间和作者名单以索引为准。

`eccv` 通过 [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) 查找 Springer 章节，仅保留指定年份 Computer Vision – ECCV 正式论文集中的记录。主题用于筛选章节标题。剔除其他卷和研讨会后可能不足一页或整页为空。未指定年份时选取最近的偶数年。概览无匹配章节时再检查上一届。查询往届论文请明确指定年份。
