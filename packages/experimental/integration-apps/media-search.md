# Media search

English | [中文](media-search.zh.md)

In Plugins, select a design service and connect it. The check searches for “Mount Rainier” and requests one result. The overview requests up to five for the same query. Both use the provider’s quota. Credentials belong in the connection form. Each operation sends the keywords to one fixed HTTPS host.

| Provider | Setup | Operation and result |
| --- | --- | --- |
| [Openverse](https://api.openverse.org/v1/) | Anonymous | `images.search` returns creator, source and available license details. Images without a source page are omitted. |
| [Wikimedia Commons](https://www.mediawiki.org/wiki/API:Imageinfo) | Anonymous | `files.search` searches the File namespace and returns description pages. A short plain-text artist credit may omit details from the original markup. |
| [Are.na](https://www.are.na/developers/explore/search) | Personal access token from [account settings](https://www.are.na/settings). Search requires Premium. | `blocks.search` finds image blocks visible to this account. The collector may differ from the artist. |
| [Pexels](https://www.pexels.com/api/documentation/) | Pexels API key | `photos.search` returns photographer credits, profiles and photo pages. Preserve the photographer and Pexels credit with the photo link. |
| [Unsplash](https://unsplash.com/documentation) | Application Access Key. Keep the Secret Key private. | `photos.search` returns photo and photographer links with referral parameters. Preserve both links and the [required credits](https://help.unsplash.com/en/articles/2511315-guideline-attribution). |
| [Sketchfab](https://sketchfab.com/developers/data-api/v3) | Anonymous | `models.search` returns model viewer pages, creator profiles and any license label the API supplies. |

Enter a `query` of 1–256 characters and an optional `limit` of 1–20, default 10. Each operation requests the first page only. The connection’s item and byte limits still apply. A `more` flag indicates additional results. Narrow the keywords to refine the selection. Commons can report a busy search service even with HTTP 200. Wait before retrying. For HTTP 401 or 403, check the public API access policy.

These operations return metadata and links. They never fetch media files or previews, trigger a download, or publish content. Check the original page for full attribution, license terms and usage restrictions before reusing a work. Missing license information grants no permission. Only share connected account results with authorized readers.
