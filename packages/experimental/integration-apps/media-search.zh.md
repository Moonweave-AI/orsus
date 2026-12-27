# 素材搜索

[English](media-search.md) | 中文

在插件页选择设计服务并连接。连接检查以“Mount Rainier”为关键词请求一条结果，概览使用同一关键词，最多请求五条。两者均占用服务商配额。请在连接表单中填写凭据。每个操作只把关键词发往所选服务的固定 HTTPS 地址。

| 服务 | 连接方式 | 操作与返回内容 |
| --- | --- | --- |
| [Openverse](https://api.openverse.org/v1/) | 匿名 | `images.search` 返回创作者、来源和可用的许可信息，略过没有来源页面的图片。 |
| [维基共享资源](https://www.mediawiki.org/wiki/API:Imageinfo) | 匿名 | `files.search` 在文件命名空间搜索，返回文件说明页。简短的纯文本署名可能省略原网页中的细节。 |
| [Are.na](https://www.are.na/developers/explore/search) | 使用[账号设置](https://www.are.na/settings)中的个人访问令牌。搜索需要 Premium 订阅。 | `blocks.search` 查找该账号可见的图片块。收藏者和原作者可能不同。 |
| [Pexels](https://www.pexels.com/api/documentation/) | Pexels API 密钥 | `photos.search` 返回摄影师署名、个人主页和作品页面。保留摄影师及 Pexels 署名和照片链接。 |
| [Unsplash](https://unsplash.com/documentation) | 应用的 Access Key。请妥善保管 Secret Key。 | `photos.search` 返回含来源参数的作品和摄影师链接。保留这两种链接及[规定的署名](https://help.unsplash.com/en/articles/2511315-guideline-attribution)。 |
| [Sketchfab](https://sketchfab.com/developers/data-api/v3) | 匿名 | `models.search` 返回模型展示页、创作者主页和接口提供的许可标签。 |

`query` 为 1 至 256 个字符的关键词。可选参数 `limit` 为 1 至 20，默认 10。每次仅请求第一页，仍受连接条目数和字节数限制。`more` 表示还有更多结果，可缩小关键词范围后再次搜索。即使返回 HTTP 200，维基共享资源也可能提示搜索繁忙，请稍后重试。遇到 HTTP 401 或 403，请查看公开接口访问政策。

这些操作只返回元数据和链接，不获取媒体文件或预览、不触发下载、不发布作品。使用作品前请到来源页面查看完整署名、许可条款和使用限制。缺失许可信息不代表获得授权。账号内可见的搜索结果仅可与有权查看的人分享。
