# 信息流授权代理

[English](README.md) | 中文

Orsus 信息流主机通过 `auth.moonweaveai.org` 发起提供方授权。代理交换授权码、核验已连接账号，并将 OAuth 令牌保存在每个会话专用的 Durable Object 中。主机在凭据提供方保存代理会话的验证凭据。浏览器回调仅携带 OAuth 状态和提供方的短期授权码。

在仓库根目录运行 `pnpm install`，再运行 `pnpm --filter orsus-feed-auth-worker test` 和 `pnpm --filter orsus-feed-auth-worker run dry-run`。试运行使用本地 Wrangler CLI，不上传 Worker 或访问生产环境绑定。桌面端用户只需内置信息流插件和平台账号。

浏览器回调与桌面端共用中英文返回页。返回链接打开 `orsus://open`，不携带授权码或令牌。

部署沿用现有的 `cantilune-feed-oauth` Worker、自定义域名、KV 命名空间和 `FEED_*` 绑定。提供方密钥和 Bluesky 签名密钥通过 Worker 机密绑定提供。请关闭 OAuth 回调的请求 URL 跟踪，因为 URL 携带一次性授权码。

除浏览器回调外，新会话的每次操作都需要主机验证凭据。代理只从旧 KV 存储导入已完成的会话。断开连接会取消通过代理进行的访问。提供方支持撤销端点时，代理也会撤销平台令牌。上一版代理中尚未完成的授权需要重新发起。账号能否连接仍取决于提供方的 OAuth 应用配置、租户审批、付费权限及用户授权。

Stocktwits 使用官方 MCP 服务的公开动态客户端注册、PKCE 和 `read` 权限。代理在保存授权前通过已认证的 MCP 发现核验热门标的工具。连接账号后，客户端可按服务端声明的工具架构读取热门标的。

对于 Mastodon，代理仅向发起授权的主机传递一次短期授权码。主机直接向所选实例交换授权码，并在本地保留实例凭据、令牌和 PKCE 验证码。

Tumblr 账号的点赞列表使用现有读取权限。Asana 使用现有任务及动态权限读取选定 Premium 工作区中关注的任务。Linear 和 Jira 可通过已连接账号搜索原生议题并读取描述。Jira 要求现有读取权限仅对应一个可访问站点。

Google Calendar 在账号选定的日历中搜索事件，并读取事件描述。Drive 按文件名前缀搜索，详情返回文件元数据描述作为摘要。加星流返回账号的加星项目。Drive F5 为一个所选文件或文件夹读取有限的近期操作类型、操作者和时间。追加 `|people/accountId` 可筛选确切的操作者。Notion 搜索已共享的页面标题，并读取有限数量的区块文本。Exchange 和 Zoho 在已授权的邮箱中搜索，并读取指定邮件的正文。授权代理使用现有的读取授权执行这些操作。Slack 和 Teams 采集选定频道中的消息及有限数量的回复。

Roboflow Universe 使用公开动态 OAuth 注册并请求项目读取权限。请在来源面板选择**连接**，完成 Roboflow 授权后再搜索平台。授权代理在保存连接前检查权限，并核验官方 Universe 只读搜索工具。搜索结果提供公开数据集或模型的链接和目录描述。

Messari 报告正文通过 Blockworks Intel 账号登录，使用公开 OAuth 客户端注册和 PKCE。授权代理向官方 MCP 服务请求已留存的报告 ID，核对报告与所选作者，连接账号有权访问时才返回 Markdown 正文。如果发布方拒绝读取或返回空报告，公开元数据仍可查看。[Blockworks 账号登录](https://blockworks.com/insights/we-re-opening-up-blockworks-mcp-to-everyone)

ClickUp 授权使用官方 MCP 只读权限。输入 `workspaceId/listId` 可查看列表动态或该列表中本人关注的任务。输入 `workspaceId/taskId/authorId` 可查看指定作者在任务中的评论。每次读取返回有限数量的任务与评论。

飞书授权使用一次性本地回调。请在运行信息流主机的同一台电脑上打开授权页面。F2 接受飞书 Docx 文档直链，读取最多 8 KiB 的文本快照。F5 接受文档网址、竖线及作者的 open ID，读取该作者的评论与回复。授权代理申请两项只读工具权限和离线访问权限。既有评论授权仍可用于 F5，需重新连接后才能使用 F2。[飞书 MCP 工具](https://open.feishu.cn/document/mcp_open_tools/supported-tools?lang=zh-CN)

Google Calendar 历史读取选定日历中过去 30 天已结束的日程。输入日历 ID 或 `primary`。Roboflow F2 订阅和 F5 更新接受指定的 `workspace/project` 或精确的 Universe 项目网址，显示授权项目返回的版本。

eBay 关注与观察列表读取需要发布者获批的 eBay 应用及 API 权限。在 Worker 配置 `FEED_EBAY_CLIENT_ID`、`FEED_EBAY_CLIENT_SECRET` 和 `FEED_EBAY_RUNAME`。eBay 应用的接受和拒绝跳转网址必须指向代理回调。目前连接器使用美国站点。 F5 通过获批的 Browse 应用读取指定美国站卖家在指定类目中新上架的商品。打开已采集商品时会重新核对卖家、类目及站点，再读取卖家撰写的描述。发行方与 eBay 的协议须涵盖预定的展示、数据保留期限及模型使用方式。[eBay API 许可协议](https://developer.ebay.com/join/api-license-agreement)

WordPress.com 阅读器 F2 需要发行方注册 OAuth 应用并设置代理回调。配置 `FEED_WORDPRESS_CLIENT_ID` 和 `FEED_WORDPRESS_CLIENT_SECRET`。输入 `reader` 后，通过阅读器与用户权限读取原生关注页及文章正文。断开连接会移除代理授权。账号所有者也可在 WordPress.com 的已连接应用中撤销该应用的授权。[WordPress.com OAuth](https://developer.wordpress.com/docs/api/oauth2/) · [阅读器关注接口](https://developer.wordpress.com/docs/api/1.1/get/read/following/)

Eventbrite F5 使用获批的 App Partner OAuth 应用，列出已授权组织中指定主办方发布的公开活动。配置 `FEED_EVENTBRITE_CLIENT_ID`、`FEED_EVENTBRITE_CLIENT_SECRET` 和 `FEED_EVENTBRITE_APPROVED=true`，并注册代理回调。输入 `organizationId/organizerId`。打开已采集活动时，代理会重新核对其公开状态、所属组织和主办方，再读取完整 HTML 正文。断开连接会移除代理授权。账号所有者可在 Eventbrite 管理已连接的应用。[Eventbrite OAuth](https://www.eventbrite.com/platform/docs/app-oauth-flow)

Plurk F2 使用发行方注册的 OAuth 1.0a 应用。配置 `FEED_PLURK_CONSUMER_KEY` 和 `FEED_PLURK_CONSUMER_SECRET`。应用对官方读取请求签名，从主页时间线的最近 20 条动态中筛选前 30 位关注对象发布的原创帖子。断开连接会移除代理授权。账号所有者可在 Plurk 登录会话设置中撤销访问。[Plurk API](https://www.plurk.com/API) · [Plurk 登录会话](https://www.plurk.com/settings/sessions)

Expedia F5 显示获许可的投资者新闻标题、发布日期和原文链接。取得所需展示权利后，配置 `FEED_EXPEDIA_Q4_API_KEY` 和 `FEED_EXPEDIA_PRESS_VIEWING_LICENSE=enabled`。在主机凭据提供方中设置 `ORSUS_FEED_EXPEDIA_SEAT`，并在 `FEED_PUBLISHER_SEATS` 中为凭据摘要配置 `expediaPressLicense: true` 和 `expiresAt`。该席位接受 F5 的 `newsroom` 选择。结果不进入自动采集、持久保存或模型工具。

Confluence 使用官方 Rovo OAuth 读取关注页面和版本，并搜索页面。选择已授权站点的 cloud ID 即可读取关注页面或搜索页面文本。要读取指定作者的版本，请输入 `cloudId/pageId/authorAccountId`。组织权限可能限制工具访问。

Product Hunt 关注流需要由发布者注册的公开 PKCE 应用。将公开客户端标识配置到 `FEED_PRODUCTHUNT_CLIENT_ID`，并在应用中注册代理回调。商业使用需取得 Product Hunt 批准。读取器逐页核验已登录用户及其关注的创作者和话题，再返回近期发布。

VK 使用由发布者注册的 VK ID 应用，配置代理回调、S256 以及 `wall` 和 `friends` 权限。配置 `FEED_VK_CLIENT_ID`，并在 VK 为应用授予所需社交 API 方法后将 `FEED_VK_SOCIAL_API_APPROVED` 设为 `true`。代理核验 VK 账号，只调用预先指定的读取方法，并在断开连接时撤销 VK ID 授权。读取范围包括推荐帖子、关注对象的帖子、所选社区或作者主页的帖子，以及已收藏的帖子。[VK ID 授权](https://github.com/VKCOM/vkid-web-sdk/blob/master/src/auth/auth.ts) · [VK 社交 API 架构](https://github.com/VKCOM/vk-api-schema)

Discord 公告流使用已注册的应用、S256 和 `identify`、`guilds.members.read` 权限。注册代理回调并配置 `FEED_DISCORD_CLIENT_ID` 和 `FEED_DISCORD_CLIENT_SECRET`。由获授权的服务器管理员在目标服务器安装发布者的机器人。设置 `DISCORD_BOT_TOKEN`，并在 Discord 允许 Message Content intent 后将 `DISCORD_MESSAGE_CONTENT_ENABLED` 设为 `true`。在所选频道授予机器人查看频道及读取消息历史的权限，F2 目标频道还需管理 Webhook 权限。代理会独立检查已登录用户的相应权限。F2 读取一个指定目标频道收到的关注公告转发，F3 读取一个指定频道，F5 读取一个公告频道内指定作者的帖子。[Discord OAuth 元数据](https://discord.com/.well-known/oauth-authorization-server) · [Discord 权限](https://docs.discord.com/developers/topics/permissions)

Etsy F5 使用发布者获批的 Etsy API 应用，按确切的数字店铺 ID 读取在售公开商品。配置 `FEED_ETSY_KEYSTRING` 和 `FEED_ETSY_SHARED_SECRET`。美联社 F5 只读取确切获许可署名下符合条件的标题。配置 `FEED_AP_API_KEY`，并仅在许可协议允许在应用中查看这些元数据时启用 `FEED_AP_VIEWING_LICENSE`。这两条流仅供主机所有者查看，不进入已保存信息流、自动采集或模型工具。[Etsy API 参考](https://developers.etsy.com/documentation/reference#operation/findAllActiveListingsByShop) · [美联社媒体使用说明](https://api.ap.org/media/v/docs/Usage_Instructions_and_Restrictions.htm)

为每个获授权的主机和出版方分别生成随机 32 字节的 base64url 席位凭据，通过主机已配置的凭据提供方设置 `ORSUS_FEED_ETSY_SEAT` 或 `ORSUS_FEED_AP_SEAT`。在 Worker 机密 `FEED_PUBLISHER_SEATS` 的 JSON 对象中，用凭据字符串的 SHA-256 摘要作为键，摘要采用 base64url 编码。每个席位须提供毫秒级 Unix 到期时间 `expiresAt`，以及 `etsy: true`，或 `apMetadataLicense: true` 和明确的 `apBylines` 列表。美联社另需将 `FEED_AP_VIEWING_LICENSE` 设为 `enabled`。从 Worker 绑定中删除摘要即可撤销席位。每次请求均检查美联社许可及获准署名。普通 OAuth 会话无法访问使用出版方密钥的信息流。

Nextdoor 公开视图需要获批的美国 Displaying Content 应用，以及在应用中展示帖子摘要的许可。在 Worker 上设置 `FEED_NEXTDOOR_DISPLAY_CLIENT_ID`、`FEED_NEXTDOOR_DISPLAY_CLIENT_SECRET` 和 `FEED_NEXTDOOR_DISPLAY_APPROVED=true`。通过主机的凭据提供方配置 `ORSUS_FEED_NEXTDOOR_SEAT`，在 `FEED_PUBLISHER_SEATS` 中按凭据摘要添加记录，包含 `expiresAt` 和 `nextdoorDisplayLicense: true`。F3 请求 `openid content_api.search_post`。F4 和公共机构 F5 请求 `openid partner_api`。代理在每次读取后丢弃应用令牌，并返回帖子摘要和 Nextdoor 的归因链接。[Displaying Content 授权](https://developer.nextdoor.com/reference/displaying-get-access-token)

Nextdoor 的本人帖子 F5 需要独立获批的 Publish API 应用。许可协议涵盖 Orsus 的账号读取用途时，注册代理回调，并设置 `FEED_NEXTDOOR_PUBLISH_CLIENT_ID`、`FEED_NEXTDOOR_PUBLISH_CLIENT_SECRET` 和 `FEED_NEXTDOOR_PUBLISH_APPROVED=true`。代理请求 `openid post:read profile:read`，把授权绑定到发起时的 OAuth 状态，仅收录已连接且通过验证的邻居本人发布的帖子。应用使用尚未过期的令牌续期，过期后需要重新授权。[Publish API 授权](https://developer.nextdoor.com/reference/sharing-get-authorization-code)

AliExpress F5 读取已登录卖家本人获授权店铺近期创建的在售商品。配置 `FEED_ALIEXPRESS_CLIENT_ID` 和 `FEED_ALIEXPRESS_CLIENT_SECRET` 并注册代理回调。发布者应用获准读取卖家资料和商品列表后，将 `FEED_ALIEXPRESS_SELLER_READ_ENABLED` 设为 `true`。断开连接会清除代理授权。卖家可在 AliExpress 卖家中心撤销应用授权。[AliExpress 卖家 OAuth](https://developer.alibaba.com/docs/doc.htm?articleId=120687&docType=1&treeId=727)

Outlook.com 沿用现有 Microsoft 客户端 ID，在 Microsoft `consumers` 租户发起独立的个人账号授权。应用注册必须支持个人 Microsoft 账号。代理仅接受必要的个人资料和 Mail.Read 权限以及常规 OAuth 身份权限。个人邮箱会话无法读取 Microsoft 365 Exchange 或 Teams 路线。[Microsoft Graph 邮件概览](https://learn.microsoft.com/en-us/graph/api/resources/mail-api-overview)

Trustpilot 评论查看需要获准访问 Business Units 评论 API 的密钥及相应展示权利。配置 `FEED_TRUSTPILOT_API_KEY` 和 `FEED_TRUSTPILOT_VIEWING_LICENSE=enabled`。在主机凭据提供方配置 `ORSUS_FEED_TRUSTPILOT_SEAT`，并在 `FEED_PUBLISHER_SEATS` 中加入其摘要、`trustpilotReviewLicense: true`、明确的 `trustpilotBusinessUnits` 列表和 `expiresAt`。F3 和 F5 返回一个获许可商业单位的近期公开评论及回复，仅供查看。代理省略评论者的账号字段。[Trustpilot Business Units API](https://developers.trustpilot.com/business-units-api)

SoundCloud、MyAnimeList、DeviantArt 和 Nexus Mods 使用发布者注册的 OAuth 客户端。为各平台配置 `FEED_<PROVIDER>_CLIENT_ID`、`FEED_<PROVIDER>_CLIENT_SECRET` 和 `FEED_<PROVIDER>_APPROVED=true`，Nexus Mods 使用 `NEXUSMODS`。请注册代理回调，并仅在发布者权限允许信息流保留内容和用于模型时启用对应平台。SoundCloud 读取近期关注曲目和指定标签，DeviantArt 读取关注的作品和指定标签，MyAnimeList 读取账号的动画推荐，Nexus Mods 读取跟踪的模组及其当前更新。这些来源也可通过已连接账号进行原生搜索和读取条目详情。令牌刷新会核验同一平台账号。
