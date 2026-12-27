# Search registries and review watches

[中文](registry-search.zh.md)

Open **Plugins → Apps**, select the service, then choose **Connect**. The connection check runs the example query shown on the app page with a one-item limit. For changedetection.io it requests existing watch metadata. Search terms go to the selected service. Keep secrets out of queries.

| Service and setup | Read operation | Continue when `more` is true |
| --- | --- | --- |
| [MCP Registry](https://registry.modelcontextprotocol.io/docs), public | `servers.search` finds the latest published server versions by name. | Pass `nextCursor` as `cursor`. |
| [Open VSX](https://open-vsx.org/swagger-ui/index.html), public | `extensions.search` returns namespace, extension name and version. | Increase `offset` from zero by the number returned. |
| [Wikidata](https://www.wikidata.org/wiki/Wikidata:Data_access), public | `entities.search` finds item IDs and labels. Set `language` to a language code such as `zh` or use the default `en`. | Pass `nextOffset` as `offset`. |
| [Internet Archive](https://archive.org/advancedsearch.php), public | `items.search` accepts advanced search expressions such as `title:water AND mediatype:texts`. | Increase `page` starting at 1. |
| [Data.gov Catalog API](https://resources.data.gov/catalog-api/), enter an [API key](https://api.data.gov/signup/) | `datasets.search` queries GSA v4 for public dataset titles, descriptions and catalog links. | Pass `nextCursor` as `cursor`. |
| [changedetection.io](https://changedetection.io/docs/api_v1/), enter the instance base URL and API key from Settings | `watches.list` lists existing monitors, newest change first. An optional `query` filters displayed titles locally. Times are Unix seconds. | Narrow the title filter. The server returns the entire watch index in one response. |

Each search takes a `query` of 1–200 characters and returns at most ten matches, or three for Data.gov. The connection's item and byte limits also apply. Descriptions are excerpts. Narrow a query if a response exceeds the byte limit or the page or offset limit is reached. API quotas and access rules still apply.

The adapters make read-only requests. They never download packages, distributions, media or snapshots, contact listed servers or monitored websites, or create and recheck watches. Registry listings do not establish that a package is safe to install.
