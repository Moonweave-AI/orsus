# Public notices and internship links

In Apps, select a source to check its first page. The four public notice apps use fixed publisher addresses and require no account. Run `notices.list` to read the page or `notices.search` with `{"keyword":"00001"}` to filter titles, issuers or security codes on that page. Filtering happens locally. The result limit applies after filtering. An empty match says nothing about older pages.

| App | Publisher and scope | What to verify |
|---|---|---|
| `hkexnews` | [HKEXnews](https://www.hkexnews.hk/listedco/listconews/index/lci.html?lang=en), first page of the Chinese seven-day Main Board index | Release timestamps use Hong Kong time. Read the linked issuer document for details. GEM and derivatives have separate indexes. |
| `cninfo` | [CNINFO](https://www.cninfo.com.cn/new/index), latest announcements on its homepage | Codes keep leading zeros. Open the announcement page for the document and subsequent corrections. |
| `cada` | [China Automobile Dealers Association](https://www.cada.cn/Trends/list_89_1.html), first association notice page | These are trade association announcements. Check the issuing body and covered members before applying them. |
| `rail-12306` | [China Railway 12306](https://www.12306.cn/mormhweb/zxdt/index_zxdt.html), current public notices | The date in the article path identifies publication. Verify travel dates in the notice and ticket availability in 12306. Orsus cannot book or monitor seat inventory. |

An optional `notice.published` watch records the first page as a baseline. Later polls report newly observed IDs with the observation time and the original publication field. Items that leave the page between polls can be missed. A same-ID correction does not produce a new event. A login or challenge page fails the read. No publisher session is used.

## Subscriptions

The feed presets include [Intel Investor Relations](https://www.intc.com/news-events/press-releases/rss) for company press releases, [SEHK participant circulars](https://www.hkex.com.hk/Services/RSS-Feeds/The-Stock-Exchange-of-Hong-Kong-Limited?sc_lang=zh-HK) for exchange notices and [Japan Post](https://www.post.japanpost.jp/rss/int.xml) for international mail service changes. Company press releases are the issuer’s own statements. Exchange circulars address participants. Postal service notices cover routes and conditions, with no access to individual shipment records.

## Internship discovery

`shixiseng` uses the [Brave Web Search API](https://api-dashboard.search.brave.com/documentation/services/web-search). A connection check, overview refresh or search uses your Brave quota and can incur charges. Supply only a Brave API key. `jobs.list` searches for internships and `jobs.search` sends a keyword such as `{"keyword":"上海 数据分析"}` to Brave. Keep personal details out of queries. The app filters the first 20 search hits to direct [Shixiseng](https://www.shixiseng.com/home) internship links, removes tracking parameters and returns titles with search attribution. A search hit can be stale. Open the original page to verify the employer, terms and application deadline. There is no account access, application submission or background polling.
