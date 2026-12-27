# Public research indexes

[中文](research-index.zh.md)

Each app uses a fixed HTTPS origin and anonymous reads. The provider receives the search terms and pagination parameters.

## Wikipedia

`wikipedia` uses the [English Wikipedia Action API](https://www.mediawiki.org/wiki/API:Revisions). Call `pages.search` with `query`, then pass a result’s `pageId` to `pages.history` for revision IDs, times, sizes and links to differences. To continue, pass `nextOffset` as `offset` for search or `nextCursor` as `cursor` for history. `changes.recent` samples edits to existing articles in the main namespace.

## NVIDIA Research

`nvidia-research` reads the [official publication index](https://research.nvidia.com/publications). `papers.list` shows the first page. `papers.search` sends `query` to the site. Start at `page` 1 and follow each non-null `nextOffset` as `offset` on the same page. If more results remain after that, increment the page and reset the offset. The reader depends on the site's HTML. Publication links identify the records and may supply a year.

Both apps offer `entry.published`. The first poll records what is already visible. Later polls report newly observed revision IDs or publication links. Changes that leave the first page between polls can be missed.

## Europe PMC

`europe-pmc` uses the [Europe PMC REST service](https://europepmc.org/RestfulWebService) for bibliographic metadata. `papers.list` shows recent citations about scientific publishing. Use `papers.search` with a `query` such as `TITLE:"scientific publishing"` and pass `nextCursor` as `cursor` for another page. Supply the returned `source` and `id` to `papers.read` for one citation. Results omit abstracts and full text.
