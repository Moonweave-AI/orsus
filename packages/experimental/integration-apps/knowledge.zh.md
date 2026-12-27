# 读取 Notion、Logseq 和思源笔记页面并追加内容

[English](knowledge.md) | 中文

这三个连接都支持用 `pages.list` 列出页面，再把返回的 `id` 传给 `pages.read` 读取页面。可在连接设置中将智能体和自动化的访问范围限定为选中的页面。

写入操作 `pages.append` 会预览目标和完整正文，正文上限为 2,000 个字符。它可在 Notion 追加一个段落，在 Logseq 追加一个区块，或在思源笔记中追加 Markdown。若写入后未收到响应，请先检查目标页面，再决定是否重试，以免重复写入。

运行集成服务的主机必须能访问配置的服务器。环回地址指向运行集成服务的机器。

- **Notion** — 给内部连接授予读取内容（Read content）权限，将相关页面共享给该连接并填入令牌。只有需要[追加段落](https://developers.notion.com/reference/patch-block-children)时才授予插入内容（Insert content）权限。连接会验证机器人身份。可用 `query` 搜索可见页面的标题，将上一页结果中的 `nextCursor` 作为下一次请求的 `cursor`。正文以 Markdown v2 格式读取。参阅[按标题搜索](https://developers.notion.com/reference/post-search)和[以 Markdown 读取页面](https://developers.notion.com/reference/retrieve-page-markdown)。
- **Logseq** — 配置授权令牌并启动[本地 HTTP 服务](https://docs.logseq.com/#/page/local%20http%20server)，打开目标图谱。默认地址为 `http://127.0.0.1:12315`。连接先按可选的页面名称片段（`query`）筛选，再应用 `offset`。每次操作页面前都会核对当前图谱名称与连接记录是否一致。请保持该图谱打开，直至操作完成。按页面名称读取对应的[区块树](https://plugins-doc.logseq.com/logseq/Editor/getPageBlocksTree)。
- **思源笔记** — 在“设置 → 关于”中复制 API 令牌，填入令牌和内核地址。默认地址通常为 `http://127.0.0.1:6806`。连接会检查笔记本访问权限，使用固定的只读查询列出文档路径，按路径和 ID 排序。选中文档后，通过[内核 API](https://github.com/siyuan-note/siyuan/blob/master/docs/API.md) 导出 Markdown。

Logseq 和思源笔记的 `offset` 从零开始。列出页面时，若 `more` 为真，将本次返回的条数加到 `offset` 上再请求下一页。每次读取正文最多返回 20,000 个字符。读取时，`more` 为真表示正文被截断，或 Notion 报告返回的内容不完整。需要全文时请核对原文档。
