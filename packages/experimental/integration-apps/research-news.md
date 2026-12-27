# Research news and conference proceedings

[中文](research-news.zh.md)

In Plugins → Apps, choose an institution or conference and check the connection. These readers make public HTTPS requests without an account. Opening the overview fetches a current page. Source availability, indexing delays and anonymous quotas affect results.

## Institutional updates

Use `news.list` to read titles and original links. `news.search` with `{"query":"vision"}` filters titles on that same page locally. Dates appear when the index supplies them. A page that no longer contains recognizable entries fails the connection check.

| App | Coverage |
| --- | --- |
| `meta-ai` | [Meta Newsroom AI announcements](https://about.fb.com/news/tag/ai/) from its [topic feed](https://about.fb.com/news/tag/ai/feed/) |
| `stanford-hai` | [Stanford HAI news](https://hai.stanford.edu/news) published on the institute site |
| `deepseek-news` | [DeepSeek API change log](https://api-docs.deepseek.com/updates/) with section links |
| `qwen-news` | [Qwen’s public model repositories](https://huggingface.co/Qwen) by creation date, with task labels when available |
| `zhipu-news` | [Zhipu model and product releases](https://docs.bigmodel.cn/cn/update/new-releases) with a shared release log link |
| `shanghai-ai-lab` | [Shanghai AI Laboratory](https://www.shlab.org.cn/) news cards on the home page |

## Proceedings

Use `papers.list` for the current index page or `papers.search` with optional `query`, `year` and `page` (1–100). For example, `{"query":"vision","year":2024,"page":1}` sends the topic and year to the index. Each request reads at most 100 candidate works. Follow the returned DOI or publication link to check the paper.

[OpenAlex](https://help.openalex.org/api/) searches only the primary venue for [EMNLP](https://openalex.org/S4363608991) (`emnlp`), [CoRL](https://openalex.org/S4306506823) (`corl`), [ICRA](https://openalex.org/S4210217939) (`icra`) and [Robotics: Science and Systems](https://openalex.org/S4306420803) (`robotics-rss`). The reader checks the source ID on every record. Publication dates and author lists follow the index.

`eccv` uses [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) to find Springer chapters and keeps only the exact Computer Vision – ECCV proceedings for the requested year. A topic filters chapter titles. Other volumes and workshops can leave a page short or empty. Without a year, the reader selects the most recent even year. If the overview finds no matching chapters, it checks the preceding edition. For searches, request the year explicitly to inspect older editions.
