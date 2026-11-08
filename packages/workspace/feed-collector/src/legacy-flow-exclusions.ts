/** Exclude obsolete legacy readers before merging replacements. */
import type { FeedFlow } from './types.ts'

type LegacyFeedRegistry = 'host-fixed' | 'host-resource' | 'desktop'
type Exclusion = readonly [source: string, flow: FeedFlow]

const exclusions: Readonly<Record<LegacyFeedRegistry, readonly Exclusion[]>> = {
  'host-fixed': [
    ['Hacker News', 'F4'], // Algolia front-page search order rather than native Top order
    ['携程', 'F4'], // Promotional flight offers rather than a destination ranking
    ['npm', 'F4'], // Third-party search without an explicit popularity order
    ['Dailymotion', 'F1'], // Generic Trending order rather than account For You
    ['The Guardian', 'F4'], // Stale general Top Stories RSS rather than the current native Most Read list
    ['博客CMS公开API', 'F5'], // WordPress.org corporate news rather than selected CMS updates
    ['Micro.blog', 'F4'], // Manually curated Discover sample rather than a popularity rank
    ['WordPress.com', 'F4'], // Freshly Pressed editorial selections rather than a popularity rank
    ['Write.as', 'F4'], // Most recent public posts rather than a popularity rank
    ['Meetup', 'F4'], // Recommended events by relevance rather than popular events
    ['财新', 'F4'], // General homepage article list rather than a popularity rank
    ['雷峰网', 'F4'], // Industry news flashes rather than a popularity rank
    ['AngelList Venture', 'F4'], // Reports ordered by update time rather than popularity
    ['The Economist', 'F4'], // Leaders editorial category rather than a popularity rank
    ['Glassnode', 'F4'], // Market Pulse newsletter rather than a popularity rank
    ['MarketWatch', 'F4'], // Breaking news bulletins rather than a popularity rank
    ['招聘职位变动', 'F1'], // General Remotive listings ordered by date
    ['CoinGecko', 'F5'], // Alphabetical coin metadata rather than selected source updates
    ['Confluence页面动态', 'F2'], // Corporate Atlassian blog rather than the selected cloud workspace
    ['Spotify', 'F5'], // Corporate newsroom rather than selected creators' releases
    ['Nexus Mods', 'F3'], // General editorial announcements rather than selected mod discussions
    ['HackerOne公开披露', 'F3'], // Bounty program directory rather than report discussions
    ['SteamDB', 'F4'], // Steam Store bestseller list rather than SteamDB's ranking
    ['GitHub', 'F3'], // Global activity feed rather than selected community or repository threads
    ['知乎话题与圈子', 'F3'], // Circle directory rather than selected circle posts
    ['博客CMS公开API', 'F2'], // Single WordPress corporate RSS rather than chosen CMS subscriptions
    ['Game Jolt', 'F3'], // Community directory rather than selected community posts
    ['OpenML', 'F5'], // Study directory rather than dataset updates
    ['Scholar Inbox', 'F5'], // Conference directory rather than paper updates
    ['Replicate', 'F5'], // Corporate blog rather than selected model updates
    ['GitLab', 'F5'], // Corporate Atom rather than scoped repository activity
    ['少数派', 'F5'], // Site-wide RSS rather than selected author posts
    ['Dev.to', 'F5'], // Latest articles across all authors
    ['Dev.to', 'F3'], // Site-wide RSS rather than a selected tag
    ['Stack Overflow', 'F3'], // Site-wide questions rather than a selected tag
    ['OSF', 'F4'], // Recent preprints rather than popularity rank
    ['Letterboxd', 'F1'], // Journal updates rather than film or review recommendations
    ['Dribbble', 'F1'], // Courtside blog rather than recommended design projects
    ['Bahamut巴哈姆特', 'F1'], // General GNN gaming news RSS
    ['GitLab', 'F3'], // Recently updated projects rather than scoped project activity
    ['Matrix公开房间公告', 'F3'], // Room directory rather than room announcements
    ['AniList', 'F3'], // Trending films rather than selected list activity
    ['Bangumi番组计划', 'F3'], // Broadcast calendar rather than topic discussions
    ['Bluesky', 'F3'], // Feed generator directory rather than items in a custom feed
    ['Wellfound', 'F1'], // General remote jobs search rather than account recommendations
    ['Plurk', 'F1'], // Daily reshare ranking rather than recommendations
    ['Mixcloud', 'F1'], // Latest audio list rather than recommendations
    ['懂车帝', 'F1'], // Vehicle catalog rather than personalized short content
    ['Benzinga', 'F4'], // News sitemap without a ranking
    ['Y Combinator Jobs', 'F4'], // General jobs listing
    ['OpenML', 'F4'], // Fixed benchmark dataset membership
    ['PyPI', 'F4'], // Recently added packages
    ['Medium', 'F4'], // General Technology tag RSS
    ['Bloomberg', 'F4'], // General publisher RSS
    ['Airbnb', 'F5'], // Engineering blog rather than selected hosts
    ['Yelp', 'F5'], // Corporate blog rather than selected business updates
    ['CNN', 'F4'], // News sitemap without a ranking
    ['机器之心', 'F4'], // Article library ordered by publication time
    ['央视新闻', 'F4'], // General news list shared with publisher updates
    ['TechCrunch', 'F4'], // General publisher RSS
    ['The Verge', 'F4'], // General publisher RSS
    ['Wired', 'F4'], // General publisher RSS
    ['MIT Technology Review', 'F4'], // General publisher RSS
    ['CoinDesk', 'F4'], // General publisher RSS
    ['Cointelegraph', 'F4'], // General publisher RSS
    ['bioRxiv', 'F4'], // Latest preprints across all subjects
    ['medRxiv', 'F4'], // Latest preprints across all subjects
    ['PMLR', 'F4'], // Recently published proceedings volumes
    ['极客公园', 'F4'], // General publisher RSS
    ['InfoQ中国', 'F4'], // General publisher RSS
    ['arXiv', 'F4'], // Submission date ordering
    ['RubyGems', 'F4'], // Recently updated packages
    ['DBLP', 'F4'], // Chronological CoRR stream
    ['学术会议CFP', 'F4'], // Conference deadlines ordered by year
    ['Nikkei Asia', 'F4'], // General publisher RSS
    ['Remote OK', 'F4'], // General job publication feed
    ['CNBC', 'F4'], // General publisher RSS
    ['Engadget', 'F4'], // Latest news category RSS
    ['Nature News', 'F4'], // General Nature journal RSS
    ['Science Magazine', 'F4'], // General Science journal RSS
    ['The Wall Street Journal', 'F4'], // Latest world news RSS
    ['OpenReview', 'F4'], // Fixed venue search without ranking
    ['ACM Digital Library', 'F4'], // External citation index rather than the publisher award list
    ['拼多多', 'F1'], // The legacy public endpoint is distinct from the account's native recommendations.
    ['格隆汇', 'F3'], // Global livestream list
    ['爱奇艺', 'F5'], // Global movie catalog without a selected creator
    ['东方财富', 'F5'], // Announcements across all issuers
    ['东方财富', 'F3'], // Broad sectors without a selected community topic
    ['东方财富', 'F1'], // General latest market flashes
    ['AliExpress', 'F4'], // The direct endpoint redirects to an error page.
    ['Apple Music', 'F1'], // US most-played playlist chart
    ['Bluesky', 'F2'], // Following list of the fixed public account bsky.app
    ['Civitai', 'F1'], // Newest models
    ['CSDN博客', 'F3'], // Fixed Web category
    ['Discourse站点集群', 'F2'], // Public category directory
    ['富途牛牛社区', 'F1'], // Generic videos outside the community home
    ['富途牛牛社区', 'F3'], // Market topic directory without a selected topic
    ['富途牛牛社区', 'F4'], // Generic market headlines
    ['富途牛牛社区', 'F5'], // Global news flashes without an author
    ['Google News', 'F1'], // Fixed search for latest
    ['Himalayas Jobs', 'F1'], // Recent jobs without a recommendation signal
    ['Investing.com', 'F4'], // Desktop reads the publisher's Most Popular Analysis feed.
    ['Investing.com', 'F5'], // The publisher's RSS is readable in the anonymous Desktop browser.
    ['LinkedIn Jobs', 'F1'], // Anonymous US job search
    ['LinkedIn Jobs', 'F5'], // Anonymous US job search limited to one day
    ['Misskey', 'F1'], // Global public timeline
    ['OKX Feed', 'F1'], // Corporate support announcements
    ['OKX Feed', 'F4'], // Corporate announcements about new listings
    ['OKX Feed', 'F5'], // Corporate trading announcements
    ['QQ音乐', 'F1'], // Radio directory
    ['QQ音乐', 'F5'], // New tracks chart
    ['森空岛', 'F3'], // Game directory rather than selected topic posts
    ['Shopify商店生态', 'F4'], // Synthetic demo store
    ['Shopify商店生态', 'F5'], // Synthetic demo store
    ['Steam', 'F1'], // New game releases
    ['Steam', 'F3'], // Official news for one game
    ['Stocktwits', 'F1'], // The legacy Suggested API is unavailable.
    ['Stocktwits', 'F4'], // Trending symbols require the approved issuer connection.
    ['TapTap', 'F1'], // New Android games chart
    ['Tripadvisor', 'F4'], // Press release for one year and award category
    ['Yahoo Finance', 'F1'], // US trending tickers rather than recommendations
    ['Yelp', 'F1'], // Community posts from the official blog
    ['Yelp', 'F3'], // Engineering blog
    ['Yelp', 'F4'], // News posts from the official blog
    ['优酷', 'F1'], // Fixed movie search
    ['优酷', 'F4'], // Fixed movie search with a different sort order
    ['优酷', 'F5'], // Fixed movie search with a different sort order
    ['小众软件社区', 'F3'], // Editorial site RSS rather than community topics
    ['豆瓣阅读', 'F5'], // Global unfinished serial chart
    ['马蜂窝', 'F4'], // Group activity directory rather than destination travel-note ranking
    ['格隆汇', 'F5'], // Home page articles for all publishers
    ['腾讯自选股', 'F5'], // Fixed index news rather than a selected issuer
    ['腾讯视频', 'F4'], // Fixed channel rather than the official hot-search chart
    ['腾讯视频', 'F5'], // Fixed channel without a selected series
    ['腾讯自选股', 'F1'], // Hot stock chart
    ['英为财情Investing.com', 'F4'], // Desktop reads the publisher's Chinese analysis ranking.
    ['英为财情Investing.com', 'F5'], // The publisher's RSS is readable in the anonymous Desktop browser.
    ['集思录', 'F3'], // Fixed convertible-bonds topic
    ['韭研公社', 'F3'], // Fixed study_hot category
  ],
  'host-resource': [
    ['高校实验室公告', 'F4'], // General lab site RSS without ranked items
    ['Telegram公开频道', 'F4'], // Channel chronology without a popularity order
    ['懂车帝', 'F3'], // Car-series inventory rather than community posts
    ['Goodreads', 'F3'], // Book autocomplete rather than a selected community
    ['Matrix公开房间公告', 'F5'], // Room profile rather than ordered announcement updates
    ['TradingView', 'F2'], // Keyword search rather than followed-author updates
    ['Apple Podcasts', 'F2'], // Podcast directory lookup rather than subscribed episodes
    ['Mixcloud', 'F2'], // Following roster without published audio updates
    ['Nostr', 'F2'], // Public follows roster rather than relay events
    ['Matrix公开房间公告', 'F2'], // Alias resolution and room metadata rather than announcement subscriptions
    ['Kakao Brunchstory', 'F1'], // Keyword results rather than personalized recommendations
    ['Stocktwits', 'F2'], // Selected author's roster rather than the current account's following updates
    ['ActivityPub实例', 'F2'], // Aggregation of up to three public same-origin outboxes
    ['Dailymotion', 'F2'], // Public subscription directory
    ['GETTR', 'F2'], // Public following account roster
    ['Kaggle', 'F3'], // Dataset forum topics without the requested comments
    ['Pleroma Akkoma', 'F2'], // Aggregation of up to three public same-origin outboxes
    ['Twitch', 'F2'], // One selected public channel's live status
    ['Yahoo Finance', 'F5'], // The legacy US ticker RSS endpoint returns HTTP 404.
    ['QQ音乐', 'F2'], // Selected public singer rather than the account's followed artists
    ['雪球', 'F5'], // The public reader's WAF and sign-in responses shadow the authenticated replacement.
  ],
  desktop: [
    ['魔搭ModelScope', 'F4'], // Default mixed sort rather than a popularity rank
    ['界面新闻', 'F4'], // Chronological news flashes rather than the most-read list
    ['PubMed', 'F4'], // Latest publication dates rather than Trending Articles
    ['机锋论坛', 'F4'], // Magazine home editorial posts rather than popular forum threads
    ['猎聘', 'F4'], // General Beijing vacancies outside the popular roles module
    ['V2EX', 'F3'], // Site-wide latest rather than selected node posts
    ['懂车帝', 'F5'], // Vehicle model reviews rather than a selected creator
    ['猎聘', 'F5'], // Hard-coded employer rather than selected employer updates
    ['智联招聘', 'F5'], // Generic Beijing jobs rather than a selected employer
    ['知乎话题与圈子', 'F5'], // General author articles outside the selected circles
    ['2chan Futaba', 'F5'], // Anonymous /b threads without an author selector
    ['2chan Futaba', 'F3'], // Board directory rather than selected board threads
    ['机锋论坛', 'F5'], // General editorial headlines rather than selected forum member updates
    ['机锋论坛', 'F3'], // Editorial mobile news rather than forum threads
    ['汽车之家', 'F3'], // Vehicle brand catalog rather than forum posts
    ['脉脉招聘', 'F5'], // Sitemap prefix rather than updates from the selected employer
    ['Eventbrite', 'F1'], // Generic online-event search rather than current-account recommendations
    ['Eventbrite', 'F4'], // Generic search rather than the provider's native city ranking
    ['Facebook', 'F4'], // Events directory rather than ranked posts
    ['Indeed', 'F5'], // Generic dated search rather than one employer's updates
    ['拉勾招聘', 'F1'], // General search rather than current-account recommendations
    ['拉勾招聘', 'F4'], // Default relevance rather than a native popularity rank
    ['拉勾招聘', 'F5'], // Generic latest search rather than one employer's updates
    ['前程无忧51job', 'F1'], // Generic blank search rather than personal recommendation
    ['前程无忧51job', 'F5'], // Generic blank search rather than the selected employer
    ['Upwork', 'F4'], // Generic keyword relevance rather than a popularity ranking
    ['Upwork', 'F5'], // Unfiltered Most Recent rather than selected publisher updates
    ['1688', 'F1'], // Keyword product search
    ['36氪', 'F4'], // Native hotListData order replaces indiscriminate link scanning.
    ['Gitee', 'F4'], // Broad explore listing rather than the daily hot-project tab
    ['Gitee国际与中国', 'F3'], // Keyword search rather than selected repository issue activity
    ['Gitee国际与中国', 'F4'], // Broad explore listing rather than the daily hot-project tab
    ['Amazon', 'F1'], // Sales growth chart
    ['Booking.com', 'F1'], // Hotel search with fixed dates and destination
    ['Boss直聘', 'F1'], // Job search
    ['BOSS直聘职位流', 'F1'], // Job search
    ['Facebook', 'F1'], // Friend suggestions
    ['Facebook', 'F2'], // General home news feed
    ['Flomo', 'F6'], // General memo list
    ['Indeed', 'F1'], // Job search
    ['Dribbble', 'F4'], // Broad shots list rather than the explicit Popular view
    ['Dribbble', 'F5'], // The Host reader checks the selected portfolio.
    ['Product Hunt商店发现', 'F4'], // Store rank requires approved publisher access.
    ['招聘职位变动', 'F4'], // Empty keyword search in relevance order
    ['Instagram', 'F2'], // Following list for a supplied username
    ['Instagram', 'F5'], // Selected public profile posts through the matching source reader
    ['Instagram Reels', 'F1'], // General Explore posts
    ['Instagram Reels', 'F2'], // Following list for a supplied username
    ['Instagram Reels', 'F5'], // Requires native clips authored by the selected profile
    ['ITPUB', 'F5'], // Global forum RSS rather than an author's published work
    ['LinkedIn', 'F2'], // First-degree connections
    ['LinkedIn Jobs', 'F2'], // Job preferences
    ['LinkedIn Jobs', 'F4'], // LinkedIn search
    ['Pinterest', 'F1'], // Keyword pin search
    ['Pinterest', 'F2'], // General home recommendations
    ['Reddit', 'F2'], // Subscribed subreddit directory
    ['TikTok', 'F2'], // Following accounts
    ['TikTok Live', 'F2'], // Following accounts
    ['Yahoo Finance', 'F2'], // Single quote rather than a followed source or subscription
    ['京东', 'F6'], // Shopping cart
    ['一亩三分地', 'F5'], // Global latest topics rather than a selected author
    ['即刻', 'F2'], // The signed-in following timeline uses the current account.
    ['即刻', 'F3'], // The selected public topic now has a Host reader.
    ['即刻', 'F5'], // The selected public author now has a Host reader.
    ['大众点评', 'F1'], // Business search
    ['大众点评', 'F3'], // Fixed Shanghai attractions search rather than a selected community
    ['小宇宙', 'F5'], // The legacy OpenCLI command requires an external credential file.
    ['小宇宙', 'F6'], // The bundled account session replaces the external credential file.
    ['小红书', 'F1'], // Recommendations now verify the retained account.
    ['小红书', 'F5'], // Selected creator reads verify the exact native author.
    ['小红书', 'F6'], // The replacement binds saved notes to the current account.
    ['喜马拉雅', 'F2'], // Official web follow reader checks the retained account.
    ['抖音', 'F5'], // Selected creator updates use the provider's current feed.
    ['米游社', 'F2'], // The following timeline verifies the active account.
    ['米游社', 'F6'], // The saved posts reader verifies the active account.
    ['网易云音乐', 'F2'], // Uses the verified current account's followed artists.
    ['网易云音乐', 'F6'], // Uses the verified current account's liked songs.
    ['微信公众号文章', 'F2'], // Keyword search through Sogou
    ['微信公众号文章', 'F5'], // Keyword search without a selected publisher
    ['微信公众号订阅', 'F2'], // Fakeid-based publisher list rather than the account's subscriptions
    ['微信读书', 'F2'], // The official shelf reader verifies the retained account.
    ['微信读书', 'F6'], // The official notebook reader verifies the retained account.
    ['幕布', 'F5'], // The publisher document reader now verifies the retained actor.
    ['幕布', 'F6'], // The recent documents reader now verifies the retained actor.
    ['淘宝', 'F4'], // Product search
    ['淘宝', 'F6'], // Shopping cart
    ['知乎', 'F2'], // Public following roster rather than current-account moments
    ['知乎', 'F4'], // The replacement validates the account's current hot list.
    ['知乎', 'F5'], // The selected author's answers now have an account fence.
    ['知乎', 'F6'], // Saved entries instead of a collection directory
    ['知乎盐选', 'F6'], // General Zhihu collections
    ['知识星球', 'F2'], // Broad activity including non-topic events
    ['知识星球', 'F3'], // Replaced by exact selected-group topics
    ['闲鱼', 'F1'], // Product search
    ['雪球', 'F1'], // Popular posts
    ['雪球', 'F3'], // The selected stock reader checks the current account and symbol.
    ['雪球', 'F4'], // The replacement validates the native stock popularity list.
    ['雪球', 'F6'], // Securities watchlist rather than saved posts or viewing history
  ],
}

/** Check a legacy registration before merging replacement readers.
 * @param registry - Registry that contributed the legacy reader.
 * @param sourceName - Exact catalog source name.
 * @param flow - Catalog flow claimed by the reader.
 * @returns Whether this legacy reader must yield to the current flow registration.
 */
export function isLegacyFeedFlowExcluded(registry: LegacyFeedRegistry, sourceName: string, flow: FeedFlow): boolean {
  return exclusions[registry].some(([source, excludedFlow]) => source === sourceName && excludedFlow === flow)
}
