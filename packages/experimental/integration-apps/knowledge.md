# Read and append to pages in Notion, Logseq and SiYuan

English | [中文](knowledge.zh.md)

All three connections offer `pages.list`. Pass the returned `id` to `pages.read` to read a page. The connection can limit agents and automations to selected pages.

The separate write operation `pages.append` previews the destination and full text (up to 2,000 characters). It appends one Notion paragraph, one Logseq block or SiYuan Markdown. Check the destination before retrying a write that lost its reply.

The integration host needs network access to the configured server. A loopback URL refers to the machine running that host.

- **Notion** — Give an internal connection Read content access, share the relevant pages with it and supply the connection token. Only grant Insert content for [appending paragraphs](https://developers.notion.com/reference/patch-block-children). The connection checks the bot identity, searches visible page titles with an optional `query`, and accepts the previous result’s `nextCursor` as `cursor`. It reads Markdown v2. See [search by title](https://developers.notion.com/reference/post-search) and [retrieve page as Markdown](https://developers.notion.com/reference/retrieve-page-markdown).
- **Logseq** — Start the [local HTTP server](https://docs.logseq.com/#/page/local%20http%20server) with an authorization token and open a graph. The default server is `http://127.0.0.1:12315`. The connection filters the graph’s page list by an optional name fragment (`query`) before applying `offset`. Every page operation checks the current graph name against the connected account. Keep that graph open through completion. The page name identifies its [block tree](https://plugins-doc.logseq.com/logseq/Editor/getPageBlocksTree).
- **SiYuan** — Enter the API token from Settings → About and the kernel address, normally `http://127.0.0.1:6806`. The connection checks notebook access and lists document paths with a fixed read-only query ordered by path and ID. The [kernel API](https://github.com/siyuan-note/siyuan/blob/master/docs/API.md) exports a selected document as Markdown.

For Logseq and SiYuan, `offset` starts at zero. While `more` is true, increase `offset` by the number of results returned. A page read returns up to 20,000 characters. On a read, `more` indicates clipping or incomplete content reported by Notion. Check the original document before treating an excerpt as complete.
