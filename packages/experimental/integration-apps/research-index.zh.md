# 公开研究索引

[English](research-index.md)

三个应用均匿名访问固定的 HTTPS 站点。查询词和分页参数会发送给对应站点。

## 维基百科

`wikipedia` 使用[英文维基百科 Action API](https://www.mediawiki.org/wiki/API:Revisions)。向 `pages.search` 提供 `query`，再将结果中的 `pageId` 传给 `pages.history`，即可查看修订编号、时间、大小和差异链接。搜索时将 `nextOffset` 作为 `offset` 继续查询，查看历史时将 `nextCursor` 作为 `cursor` 翻页。`changes.recent` 抽样展示主名字空间中已有词条的近期编辑。

## NVIDIA Research

`nvidia-research` 读取[官方论文索引](https://research.nvidia.com/publications)。`papers.list` 展示首页，`papers.search` 将 `query` 提交给站内搜索。`page` 从 1 开始。当 `nextOffset` 非空时，将其作为 `offset` 继续读取当页。读完当页后若仍有结果，将页码加一并重置偏移量。读取依赖网站的 HTML 结构，以论文链接标识记录，链接中可能包含年份。

这两个应用均支持 `entry.published`。首次轮询记录当前条目，此后报告新出现的修订编号或论文链接。两次轮询之间移出首页的变更可能遗漏。

## Europe PMC

`europe-pmc` 通过 [Europe PMC REST 服务](https://europepmc.org/RestfulWebService) 获取书目元数据。`papers.list` 展示近期关于学术出版的文献。向 `papers.search` 提供 `query`，例如 `TITLE:"scientific publishing"`，将 `nextCursor` 作为 `cursor` 翻页。向 `papers.read` 提供返回的 `source` 和 `id` 即可获取单条引文。结果不含摘要和全文。
