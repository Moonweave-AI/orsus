# 新闻目录与媒体参考

[English](media-news.md) | 中文

在插件页添加媒体连接并打开概览。下列六个公开来源无需登录。每次调用 `entries.list` 都会按来源顺序读取当前目录，去除重复链接，返回条数不超过连接上限。结果包括标题、链接和来源提供的发布时间。

| 连接 | 来源 | 收录范围 |
| --- | --- | --- |
| 南方周末 | [深度报道](https://www.infzm.com/contents?term_id=202) | 深度栏目的文章标题和链接 |
| 凤凰网 | [资讯](https://news.ifeng.com/) | 资讯列表中的报道链接 |
| 法新社 | [官方频道](https://www.youtube.com/channel/UC86dbj-lbDks_hZ5gRKL49Q) | 频道 Atom 订阅源中的近期新闻视频条目 |
| 德国之声 | [官方频道](https://www.youtube.com/channel/UCknLrEdhRCp1aegoMqRaCZg) | 频道 Atom 订阅源中的近期新闻视频条目 |
| 金融时报 | [世界新闻 RSS](https://www.ft.com/world?format=rss) | 世界新闻标题 |
| GameSpot | [全部内容 RSS](https://www.gamespot.com/feeds/mashup/) | 文章和视频链接 |

可为这些来源启用 `entry.published` 自动化。首次轮询只记录当前目录，不推送已有条目。后续轮询按链接识别新条目。在两次轮询之间离开目录的链接可能被遗漏。两个中文目录未提供绝对发布时间，事件时间取首次发现该链接的时间。若目录改版或未返回可识别的条目，连接检查会报错。

这些连接不读取文章全文或下载视频。法新社和德国之声仅覆盖官方视频频道。打开链接时仍须遵守来源网站的访问、订阅和地区限制。

## 需要授权的连接

- [西瓜视频](https://open.douyin.com/platform/resource/docs/openapi/video-management/xigua/search-video/account-video-list/)需要应用获批 `xigua.video.data` 权限，并取得用户授权。请填写用户访问令牌和对应的 `open_id`，令牌过期后需更换。用 `videos.list` 查看该账号的视频标题、发布时间、播放量和评论数。若 `more` 为真，将 `nextCursor` 作为 `cursor` 传入即可继续读取。
- [Mobbin](https://docs.mobbin.com/api/quickstart) 需要工作区 API 密钥。检查连接和打开概览都会搜索网页登录界面，可能消耗额度。用 `screens.search` 调用[界面搜索](https://docs.mobbin.com/api-reference/screens/search-screens-with-natural-language)时，`query` 为 1 至 500 个字符的描述，`platform` 可选 `ios` 或 `web`。结果包括应用名称、平台和 Mobbin 链接，不包含图片网址或文件。

两个授权连接每次最多返回十条结果，同时受连接条数上限约束。请在凭据栏中填写令牌和密钥，仅向有权限的读者分享账号结果。
