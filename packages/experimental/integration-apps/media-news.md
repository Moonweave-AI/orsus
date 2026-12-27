# News indexes and media references

English | [中文](media-news.zh.md)

In Plugins, connect a publisher and open its overview. The six public connections require no account. Each `entries.list` call reads the current index in source order, removes duplicate links and returns up to the connection’s item limit. Results contain headlines and links, plus publication times where available.

| Connection | Source | Coverage |
| --- | --- | --- |
| Southern Weekly | [In-depth reporting](https://www.infzm.com/contents?term_id=202) | Article titles and links in the in-depth section |
| Phoenix | [News](https://news.ifeng.com/) | Story links in the news stream |
| AFP News Agency | [Official channel](https://www.youtube.com/channel/UC86dbj-lbDks_hZ5gRKL49Q) | Recent news video entries in the channel’s Atom feed |
| DW News | [Official channel](https://www.youtube.com/channel/UCknLrEdhRCp1aegoMqRaCZg) | Recent news video entries in the channel’s Atom feed |
| Financial Times | [World RSS](https://www.ft.com/world?format=rss) | World news headlines |
| GameSpot | [All content RSS](https://www.gamespot.com/feeds/mashup/) | Article and video links |

An optional `entry.published` automation records the first index without sending earlier entries. Subsequent polls identify new links. A link that leaves the index between polls can be missed. The two Chinese directories provide no absolute publication timestamp, so their events use detection time. If a directory changes or stops returning recognizable entries, its check fails.

These connections do not retrieve full articles or video files. The AFP and DW connections cover official video channels only. Publisher access, subscription and regional requirements still apply when opening links.

## Account connections

- [Xigua Video](https://open.douyin.com/platform/resource/docs/openapi/video-management/xigua/search-video/account-video-list/) requires an approved app with `xigua.video.data` permission and user authorization. Supply the user’s access token and matching `open_id`. Replace expired tokens. Use `videos.list` for titles, publication times, plays and comment counts from that account. If `more` is true, pass `nextCursor` as `cursor` to continue.
- [Mobbin](https://docs.mobbin.com/api/quickstart) uses a workspace API key. Checking the connection and opening the overview both run a web login screen search and can consume credits. Use [screen search](https://docs.mobbin.com/api-reference/screens/search-screens-with-natural-language) through `screens.search` with a `query` of 1–500 characters and a `platform` of `ios` or `web`. Results contain app names, platforms and Mobbin links. Image URLs and files are omitted.

Both account operations return up to ten items within the connection limit. Use the credential fields for tokens and keys. Only share account results with authorized readers.
