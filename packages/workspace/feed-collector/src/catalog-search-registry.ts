/** Explicit search strategy, canonical domains, and URL/content filtering specs for all 485 catalog feed sources. */
import type { FeedCatalogEntry } from './catalog.ts'
import { feedCatalog } from './catalog.ts'
import { indexedFeedSearchRoutes, nativeFeedSearchRoutes } from './public-api.ts'
import { publicWebSite } from './public-web-sites.ts'

/** Live search strategy assigned to each catalog source. */
export type CatalogSearchStrategy =
  | 'direct-api'
  | 'native-route'
  | 'scoped-site'
  | 'private-account'
  | 'instance-url'

/** Search routing, domain scope, and URL hygiene rules for one catalog source. */
export interface CatalogSourceSearchSpec {
  /** Primary search strategy for this catalog source. */
  readonly strategy: CatalogSearchStrategy
  /** Canonical public domains allowed for site-scoped live search (empty for private-account and instance-url). */
  readonly domains: readonly string[]
  /** Subdomain prefixes rejected as recruitment, admin, login, or marketing hosts. */
  readonly blockedHostPrefixes?: readonly string[]
  /** Path patterns rejected as login, homepage, category, or internal search index pages. */
  readonly blockedPathPatterns?: readonly RegExp[]
  /** Path patterns that at least one matched URL pathname must satisfy. */
  readonly requiredPathPatterns?: readonly RegExp[]
  /** Optional platform identity tokens used to boost or disambiguate site queries. */
  readonly queryBoostTokens?: readonly string[]
}

/** Audit summary verifying search specification coverage across the catalog. */
export interface CatalogSearchCoverageAudit {
  /** Total catalog entries audited. */
  readonly total: number
  /** Count of catalog entries per strategy. */
  readonly byStrategy: Readonly<Record<CatalogSearchStrategy, number>>
  /** Catalog source names lacking a valid strategy or required canonical domain. */
  readonly unmapped: readonly string[]
  /** Catalog source names whose configured domains fail hostname validation. */
  readonly invalidDomains: readonly string[]
}

const VALID_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i

/** Sources whose live search is served by a keyless direct public API adapter. */
const DIRECT_API_SOURCES = new Set<string>([
  'Bilibili',
  '哔哩哔哩',
  'YouTube',
  'YouTube Shorts',
  'YouTube频道Atom',
  '稀土掘金',
  '掘金',
  '微博',
  'Crates.io',
  'OpenReview',
  'OpenAlex',
  'Semantic Scholar',
  'DBLP',
  'Docker Hub',
  'Steam',
  'Apple Music',
  'Mastodon',
  'PyPI',
  'Hacker News',
  'GitHub',
  'GitHub中国开发者关注',
  'GitHub Trending',
  'GitHub Releases',
  'arXiv',
  'Reddit',
  'Dev.to',
  'Stack Overflow',
  'Wikipedia',
  '维基百科',
  '微信读书',
  '今日头条',
  'npm',
  'RubyGems',
  'Packagist',
  'Hugging Face',
  'HuggingFace中文社区',
  'Crossref',
  'Apple Podcasts',
  'Apple Podcasts中文内容',
  'Bangumi番组计划',
  'MyAnimeList',
])

/** Mailbox, personal workspace, and private-sync sources that never perform public web fallback search. */
const PRIVATE_ACCOUNT_SOURCES = new Set<string>([
  '幕布',
  'Flomo',
  'BeReal',
  'Google Discover',
  'Google Alerts邮件流',
  'Gmail',
  'Outlook.com',
  'Microsoft 365 Exchange Online',
  'Yahoo Mail',
  'iCloud Mail',
  'Proton Mail',
  'Fastmail',
  'Zoho Mail',
  '163邮箱',
  '126邮箱',
  'QQ邮箱',
  '新浪邮箱',
  '阿里企业邮箱',
  '腾讯企业邮箱',
  'Yandex Mail',
  'GMX Mail',
  'Mail.ru',
  'Substack邮件订阅',
  'Notion数据库更新',
  'Google Drive变更流',
  'Google Calendar更新',
  'Jira项目事件',
  'Linear项目动态',
  'Trello看板动态',
  'Asana项目动态',
  'ClickUp动态',
  'Confluence页面动态',
  '飞书文档与多维表格更新',
  '语雀知识库更新',
  'GitHub通知流',
  'Discord公开公告频道',
  'Slack公开工作区公告',
  'Microsoft Teams频道公告',
  'Matrix公开房间公告',
])

/** Multi-instance, self-hosted, and arbitrary-URL sources requiring a user-supplied instance URL. */
const INSTANCE_URL_SOURCES = new Set<string>([
  'RSS / Atom 任意网站',
  'JSON Feed任意网站',
  'ActivityPub实例',
  'Discourse论坛通用',
  'Discourse站点集群',
  'NodeBB论坛通用',
  'Flarum论坛通用',
  'WordPress自托管站点',
  '博客CMS公开API',
  '高校实验室公告',
  '学术会议CFP',
  'Podcast通用RSS',
  '政府公开数据公告',
  '官方产品Changelog',
  '招聘职位变动',
  '公开日历ICS',
  'Git提交Release Atom',
  'Shopify商店生态',
  'Notion公开主页',
  '飞书知识库公开页',
  'PeerTube',
])

const FIXED_NATIVE_ROUTE_SOURCES = new Set<string>([
  ...nativeFeedSearchRoutes
    .filter(route => !('instance' in route && route.instance === true))
    .map(route => route.sourceName),
  ...indexedFeedSearchRoutes.map(route => route.sourceName),
])

interface SourceRuleOverride {
  readonly domains: readonly string[]
  readonly blockedHostPrefixes?: readonly string[]
  readonly blockedPathPatterns?: readonly RegExp[]
  readonly requiredPathPatterns?: readonly RegExp[]
  readonly queryBoostTokens?: readonly string[]
}

const WECHAT_ARTICLE_RULE: SourceRuleOverride = {
  domains: ['mp.weixin.qq.com'],
  requiredPathPatterns: [/^\/s(?:\/|$|\?)/i],
  blockedPathPatterns: [/^\/?$/, /\/cgi-bin\//i, /login/i, /acct/i],
  queryBoostTokens: ['微信公众平台'],
}

/** High-precision domain, subdomain, and path rules for platforms with noisy subdomains or index pages. */
const HIGH_PRECISION_RULES: ReadonlyMap<string, SourceRuleOverride> = new Map([
  ['微信公众号文章', WECHAT_ARTICLE_RULE],
  ['微信公众号订阅', WECHAT_ARTICLE_RULE],
  ['新智元', WECHAT_ARTICLE_RULE],
  ['小红书', {
    domains: ['www.xiaohongshu.com', 'xiaohongshu.com'],
    blockedHostPrefixes: ['job.', 'hr.', 'campus.', 'ark.', 'ad.', 'school.', 'oa.'],
    blockedPathPatterns: [/^\/?$/, /^\/explore\/?$/i, /\/login/i],
  }],
  ['快手', {
    domains: ['www.kuaishou.com', 'live.kuaishou.com'],
    blockedHostPrefixes: ['zhaopin.', 'hr.', 'open.', 'ad.'],
    blockedPathPatterns: [/^\/?$/, /^\/cate(\/|$)/i, /^\/search(\/|$)/i, /^\/new-reco/i],
  }],
  ['抖音', {
    domains: ['www.douyin.com'],
    blockedHostPrefixes: ['jobs.', 'zhaopin.', 'creator.', 'open.'],
    blockedPathPatterns: [/^\/?$/, /^\/discover\/?$/i, /^\/search(\/|$)/i],
  }],
  ['知乎', {
    domains: ['www.zhihu.com', 'zhuanlan.zhihu.com', 'zhihu.com'],
    blockedHostPrefixes: ['jobs.', 'hr.', 'campus.', 'ad.'],
    blockedPathPatterns: [/^\/?$/, /^\/signin/i, /^\/signup/i, /^\/search(\/|$)/i],
  }],
  ['知乎话题与圈子', {
    domains: ['www.zhihu.com', 'zhihu.com'],
    blockedHostPrefixes: ['jobs.', 'hr.', 'campus.'],
    blockedPathPatterns: [/^\/?$/, /^\/signin/i, /^\/search(\/|$)/i],
  }],
  ['知乎盐选', {
    domains: ['www.zhihu.com', 'zhihu.com'],
    blockedHostPrefixes: ['jobs.', 'hr.', 'campus.'],
    blockedPathPatterns: [/^\/?$/, /^\/signin/i, /^\/search(\/|$)/i],
  }],
  ['Bilibili', {
    domains: ['www.bilibili.com', 'bilibili.com'],
    blockedHostPrefixes: ['jobs.', 'hr.', 'passport.', 'account.'],
    blockedPathPatterns: [/^\/?$/, /^\/search(\/|$)/i, /\/login/i],
  }],
  ['哔哩哔哩', {
    domains: ['www.bilibili.com', 'bilibili.com'],
    blockedHostPrefixes: ['jobs.', 'hr.', 'passport.', 'account.'],
    blockedPathPatterns: [/^\/?$/, /^\/search(\/|$)/i, /\/login/i],
  }],
  ['微博', {
    domains: ['weibo.com', 's.weibo.com'],
    blockedHostPrefixes: ['passport.', 'login.', 'hr.', 'jobs.'],
    blockedPathPatterns: [/^\/?$/, /^\/login/i, /^\/signup/i],
  }],
  ['今日头条', {
    domains: ['www.toutiao.com', 'toutiao.com'],
    blockedHostPrefixes: ['jobs.', 'hr.', 'ad.', 'mp.'],
    blockedPathPatterns: [/^\/?$/, /^\/search(\/|$)/i, /\/login/i],
  }],
  ['豆瓣', {
    domains: ['www.douban.com', 'movie.douban.com', 'book.douban.com', 'douban.com'],
    blockedHostPrefixes: ['accounts.', 'jobs.', 'hr.'],
    blockedPathPatterns: [/^\/?$/, /^\/search(\/|$)/i, /\/login/i],
  }],
  ['即刻', {
    domains: ['web.okjike.com', 'okjike.com'],
    blockedHostPrefixes: ['jobs.', 'hr.'],
    blockedPathPatterns: [/^\/?$/, /\/login/i],
  }],
])

/** Explicit canonical domain table covering every public catalog source outside or overriding `public-web-sites.ts`. */
const EXPLICIT_SOURCE_DOMAINS: ReadonlyMap<string, readonly string[]> = new Map([
  // Chinese social, video, forums, reading & media
  ['Bilibili海外站', ['bilibili.tv']],
  ['微信视频号', ['channels.weixin.qq.com']],
  ['腾讯看点', ['kandian.qq.com', 'new.qq.com']],
  ['百度百家号', ['baijiahao.baidu.com']],
  ['LOFTER', ['www.lofter.com', 'lofter.com']],
  ['知识星球', ['wx.zsxq.com', 'zsxq.com']],
  ['豆瓣小组', ['www.douban.com', 'douban.com']],
  ['豆瓣阅读', ['read.douban.com']],
  ['豆瓣FM', ['douban.fm']],
  ['腾讯视频', ['v.qq.com']],
  ['爱奇艺', ['www.iqiyi.com', 'iqiyi.com']],
  ['优酷', ['www.youku.com', 'youku.com']],
  ['央视频', ['www.yangshipin.cn', 'yangshipin.cn']],
  ['AcFun', ['www.acfun.cn', 'acfun.cn']],
  ['百度贴吧', ['tieba.baidu.com']],
  ['V2EX', ['v2ex.com']],
  ['Linux.do', ['linux.do']],
  ['小众软件社区', ['meta.appinn.net', 'www.appinn.com']],
  ['52破解', ['www.52pojie.cn']],
  ['Chiphell', ['www.chiphell.com']],
  ['远景论坛', ['bbs.pcbeta.com', 'pcbeta.com']],
  ['恩山无线论坛', ['www.right.com.cn']],
  ['看雪论坛', ['bbs.kanxue.com', 'kanxue.com']],
  ['果壳', ['www.guokr.com', 'guokr.com']],
  ['一亩三分地', ['www.1point3acres.com']],
  ['电鸭社区', ['eleduck.com']],
  ['开源中国社区', ['www.oschina.net', 'oschina.net']],
  ['开源中国OSChina', ['www.oschina.net', 'oschina.net']],
  ['SegmentFault思否', ['segmentfault.com']],
  ['博客园', ['www.cnblogs.com', 'cnblogs.com']],
  ['ITPUB', ['blog.itpub.net', 'www.itpub.net']],
  ['微信读书', ['weread.qq.com']],
  ['得到', ['www.dedao.cn']],
  ['喜马拉雅专栏', ['www.ximalaya.com']],
  ['语雀公开知识库', ['www.yuque.com']],
  ['起点中文网', ['www.qidian.com', 'book.qidian.com']],
  ['少数派', ['sspai.com']],
  ['简书', ['www.jianshu.com', 'jianshu.com']],
  ['36氪', ['36kr.com']],
  ['虎嗅', ['www.huxiu.com', 'huxiu.com']],
  ['钛媒体', ['www.tmtpost.com', 'tmtpost.com']],
  ['爱范儿', ['www.ifanr.com', 'ifanr.com']],
  ['极客公园', ['www.geekpark.net', 'geekpark.net']],
  ['量子位', ['www.qbitai.com', 'qbitai.com']],
  ['IT之家', ['www.ithome.com', 'ithome.com']],
  ['搜狐新闻', ['www.sohu.com', 'news.sohu.com']],
  // Chinese developer, finance, commerce, audio & gaming
  ['Gitee', ['gitee.com']],
  ['Gitee国际与中国', ['gitee.com']],
  ['魔搭ModelScope', ['modelscope.cn']],
  ['OpenXLab', ['openxlab.org.cn']],
  ['稀土掘金', ['juejin.cn']],
  ['掘金', ['juejin.cn']],
  ['CSDN博客', ['blog.csdn.net']],
  ['CSDN资讯', ['csdn.net']],
  ['阿里云开发者社区', ['developer.aliyun.com']],
  ['腾讯云开发者社区', ['cloud.tencent.com']],
  ['百度智能云社区', ['cloud.baidu.com']],
  ['Datawhale社区', ['www.datawhale.cn', 'datawhalechina.github.io']],
  ['深度之眼', ['www.deepshare.net']],
  ['AI研习社', ['www.yanxishe.com']],
  ['牛客', ['www.nowcoder.com', 'nowcoder.com']],
  ['脉脉', ['maimai.cn']],
  ['Boss直聘', ['www.zhipin.com']],
  ['雪球', ['xueqiu.com']],
  ['东方财富', ['www.eastmoney.com', 'eastmoney.com']],
  ['第一财经', ['www.yicai.com', 'yicai.com']],
  ['格隆汇', ['www.gelonghui.com', 'gelonghui.com']],
  ['大智慧', ['www.gw.com.cn']],
  ['腾讯自选股', ['gu.qq.com']],
  ['集思录', ['www.jisilu.cn']],
  ['韭研公社', ['www.jiuyangongshe.com']],
  ['淘宝', ['www.taobao.com', 'item.taobao.com']],
  ['天猫', ['www.tmall.com', 'detail.tmall.com']],
  ['京东', ['www.jd.com', 'item.jd.com']],
  ['拼多多', ['www.pinduoduo.com']],
  ['唯品会', ['www.vip.com']],
  ['得物', ['www.dewu.com']],
  ['闲鱼', ['www.goofish.com']],
  ['1688', ['www.1688.com', 'detail.1688.com']],
  ['美团', ['www.meituan.com']],
  ['大众点评', ['www.dianping.com']],
  ['携程', ['www.ctrip.com', 'you.ctrip.com']],
  ['穷游', ['www.qyer.com', 'bbs.qyer.com']],
  ['小黑盒', ['www.xiaoheihe.cn']],
  ['汽车之家', ['www.autohome.com.cn']],
  ['懂车帝', ['www.dongchedi.com']],
  ['易车', ['www.yiche.com', 'news.yiche.com']],
  ['小宇宙', ['www.xiaoyuzhoufm.com', 'xiaoyuzhoufm.com']],
  ['喜马拉雅', ['www.ximalaya.com', 'ximalaya.com']],
  ['蜻蜓FM', ['www.qtfm.cn', 'www.qingting.fm']],
  ['荔枝FM', ['www.lizhi.fm']],
  ['网易云音乐', ['music.163.com']],
  ['QQ音乐', ['y.qq.com']],
  ['酷狗音乐', ['www.kugou.com']],
  ['Apple Podcasts中文内容', ['podcasts.apple.com']],
  ['TapTap', ['www.taptap.cn', 'taptap.cn']],
  ['米游社', ['www.miyoushe.com', 'miyoushe.com']],
  ['森空岛', ['www.skland.com']],
  ['库街区', ['www.kurobbs.com']],
  ['好游快爆', ['www.3839.com']],
  ['Bangumi番组计划', ['bgm.tv']],
  ['萌娘百科', ['zh.moegirl.org.cn']],
  // Global social, video, forums, blogs & newsletters
  ['X Twitter', ['x.com']],
  ['Bluesky', ['bsky.app']],
  ['Threads', ['threads.net']],
  ['Facebook', ['www.facebook.com', 'facebook.com']],
  ['Facebook Watch', ['www.facebook.com']],
  ['TikTok', ['www.tiktok.com', 'tiktok.com']],
  ['TikTok Live', ['www.tiktok.com']],
  ['Pinterest', ['www.pinterest.com', 'pinterest.com']],
  ['Twitch', ['www.twitch.tv', 'twitch.tv']],
  ['Mastodon', ['mastodon.social']],
  ['Lemmy', ['lemmy.world']],
  ['Misskey', ['misskey.io']],
  ['Pixelfed', ['pixelfed.social']],
  ['Pleroma Akkoma', ['pleroma.soykaf.com']],
  ['Nostr', ['njump.me', 'primal.net']],
  ['Lemon8', ['www.lemon8-app.com']],
  ['Nextdoor', ['nextdoor.com']],
  ['MeWe', ['mewe.com']],
  ['Truth Social', ['truthsocial.com']],
  ['GETTR', ['gettr.com']],
  ['VK', ['vk.com']],
  ['Odnoklassniki', ['ok.ru']],
  ['Plurk', ['www.plurk.com']],
  ['YouTube', ['www.youtube.com', 'youtube.com']],
  ['YouTube Shorts', ['www.youtube.com', 'youtube.com']],
  ['YouTube频道Atom', ['www.youtube.com', 'youtube.com']],
  ['Dailymotion', ['www.dailymotion.com']],
  ['Odysee', ['odysee.com']],
  ['Bitchute', ['www.bitchute.com']],
  ['Trovo', ['trovo.live']],
  ['Plex Discover', ['watch.plex.tv']],
  ['Reddit', ['www.reddit.com', 'reddit.com']],
  ['Hacker News', ['news.ycombinator.com']],
  ['Stack Overflow', ['stackoverflow.com']],
  ['Stack Exchange Network', ['stackexchange.com']],
  ['Quora', ['www.quora.com', 'quora.com']],
  ['Lobsters', ['lobste.rs']],
  ['LessWrong', ['www.lesswrong.com', 'lesswrong.com']],
  ['Alignment Forum', ['www.alignmentforum.org', 'alignmentforum.org']],
  ['9GAG', ['9gag.com']],
  ['Disqus公开讨论', ['disqus.com']],
  ['ResetEra', ['www.resetera.com']],
  ['NeoGAF', ['www.neogaf.com']],
  ['Blind', ['www.teamblind.com']],
  ['Dev.to', ['dev.to']],
  ['Hashnode', ['hashnode.com']],
  ['Medium', ['medium.com']],
  ['Substack', ['substack.com']],
  ['Ghost出版平台', ['ghost.org']],
  ['Hackaday', ['hackaday.com']],
  ['WordPress.com', ['wordpress.com']],
  ['Blogger Blogspot', ['blogspot.com']],
  ['Tumblr博客', ['www.tumblr.com', 'tumblr.com']],
  ['Bear Blog', ['bearblog.dev']],
  ['Buttondown', ['buttondown.com', 'buttondown.email']],
  ['Beehiiv', ['beehiiv.com']],
  ['Patreon', ['www.patreon.com']],
  ['Fanbox', ['fanbox.cc']],
  ['Gumroad', ['gumroad.com']],
  // Global developer, packages, academic & research
  ['GitHub', ['github.com']],
  ['GitHub中国开发者关注', ['github.com']],
  ['GitHub Releases', ['github.com']],
  ['GitHub Trending', ['github.com']],
  ['GitLab', ['gitlab.com']],
  ['Bitbucket', ['bitbucket.org']],
  ['Codeberg', ['codeberg.org']],
  ['SourceForge', ['sourceforge.net']],
  ['Hugging Face', ['huggingface.co']],
  ['Hugging Face Daily Papers', ['huggingface.co']],
  ['HuggingFace中文社区', ['huggingface.co']],
  ['Kaggle', ['www.kaggle.com', 'kaggle.com']],
  ['npm', ['www.npmjs.com', 'npmjs.com']],
  ['PyPI', ['pypi.org']],
  ['Crates.io', ['crates.io']],
  ['Docker Hub', ['hub.docker.com']],
  ['Homebrew', ['formulae.brew.sh', 'brew.sh']],
  ['F-Droid', ['f-droid.org']],
  ['Flathub', ['flathub.org']],
  ['AUR', ['aur.archlinux.org']],
  ['Maven Central', ['central.sonatype.com', 'mvnrepository.com']],
  ['NuGet', ['www.nuget.org']],
  ['RubyGems', ['rubygems.org']],
  ['Packagist', ['packagist.org']],
  ['VS Code Marketplace', ['marketplace.visualstudio.com']],
  ['JetBrains Marketplace', ['plugins.jetbrains.com']],
  ['Civitai', ['civitai.com']],
  ['Replicate', ['replicate.com']],
  ['arXiv', ['arxiv.org']],
  ['OpenReview', ['openreview.net']],
  ['OpenAlex', ['openalex.org']],
  ['DBLP', ['dblp.org']],
  ['Crossref', ['search.crossref.org', 'doi.org']],
  ['Semantic Scholar', ['www.semanticscholar.org', 'semanticscholar.org']],
  ['PubMed', ['pubmed.ncbi.nlm.nih.gov']],
  ['bioRxiv', ['www.biorxiv.org', 'biorxiv.org']],
  ['medRxiv', ['www.medrxiv.org', 'medrxiv.org']],
  ['SSRN', ['papers.ssrn.com', 'ssrn.com']],
  ['Papers with Code', ['paperswithcode.com']],
  ['Google Scholar', ['scholar.google.com']],
  ['Scholar Inbox', ['www.scholar-inbox.com']],
  ['ACL Anthology', ['aclanthology.org']],
  ['NeurIPS Proceedings', ['proceedings.neurips.cc']],
  ['ACM Digital Library', ['dl.acm.org']],
  ['Springer Nature Link', ['link.springer.com']],
  ['Zenodo', ['zenodo.org']],
  ['OSF', ['osf.io']],
  ['Figshare', ['figshare.com']],
  ['OpenML', ['www.openml.org']],
  ['Roboflow Universe', ['universe.roboflow.com']],
  // Global news, finance, commerce, gaming, anime, regional & jobs
  ['Google News', ['news.google.com']],
  ['Reuters', ['www.reuters.com', 'reuters.com']],
  ['TechCrunch', ['techcrunch.com']],
  ['Ars Technica', ['arstechnica.com']],
  ['MIT Technology Review', ['www.technologyreview.com', 'technologyreview.com']],
  ['The Guardian', ['www.theguardian.com', 'theguardian.com']],
  ['CNBC', ['www.cnbc.com', 'cnbc.com']],
  ['Engadget', ['www.engadget.com', 'engadget.com']],
  ['Wikipedia', ['en.wikipedia.org', 'wikipedia.org']],
  ['维基百科', ['zh.wikipedia.org']],
  ['CoinGecko', ['www.coingecko.com']],
  ['Amazon', ['www.amazon.com']],
  ['Etsy', ['www.etsy.com']],
  ['Product Hunt商店发现', ['www.producthunt.com']],
  ['Google Maps商家', ['maps.google.com']],
  ['Airbnb', ['www.airbnb.com']],
  ['Skyscanner', ['www.skyscanner.com']],
  ['Dribbble', ['dribbble.com']],
  ['Behance', ['www.behance.net', 'behance.net']],
  ['Pixiv', ['www.pixiv.net', 'pixiv.net']],
  ['DeviantArt', ['www.deviantart.com', 'deviantart.com']],
  ['ArtStation', ['www.artstation.com']],
  ['Letterboxd', ['letterboxd.com']],
  ['Spotify', ['open.spotify.com']],
  ['SoundCloud', ['soundcloud.com']],
  ['Steam', ['store.steampowered.com']],
  ['GOG', ['www.gog.com']],
  ['Nexus Mods', ['www.nexusmods.com']],
  ['Modrinth', ['modrinth.com']],
  ['Apple Music', ['music.apple.com']],
  ['Apple Podcasts', ['podcasts.apple.com']],
  ['Pocket Casts', ['pocketcasts.com']],
  ['MyAnimeList', ['myanimelist.net']],
  ['AniList', ['anilist.co']],
  ['Niconico', ['www.nicovideo.jp', 'nicovideo.jp']],
  ['note.com', ['note.com']],
  ['LINE VOOM', ['linevoom.line.me']],
  ['Tistory', ['tistory.com']],
  ['Hatena Blog', ['hatenablog.com', 'hatenablog.jp']],
  ['5ch', ['5ch.net', '5ch.io']],
  ['Kaskus', ['www.kaskus.co.id']],
  ['LinkedIn Jobs', ['www.linkedin.com']],
  ['Indeed', ['www.indeed.com']],
  ['Upwork', ['www.upwork.com']],
  ['We Work Remotely', ['weworkremotely.com']],
  ['Himalayas Jobs', ['himalayas.app']],
  ['前程无忧51job', ['www.51job.com']],
  ['脉脉招聘', ['maimai.cn']],
  ['BOSS直聘职位流', ['www.zhipin.com']],
  ['牛客求职讨论流', ['www.nowcoder.com']],
  ['脉脉职场动态', ['maimai.cn']],
  ['Eventbrite', ['www.eventbrite.com']],
  ['活动行', ['www.huodongxing.com']],
])

function resolveDomainsForName(sourceName: string): readonly string[] {
  const highPrecision = HIGH_PRECISION_RULES.get(sourceName)
  if (highPrecision) return highPrecision.domains
  const explicit = EXPLICIT_SOURCE_DOMAINS.get(sourceName)
  if (explicit) return explicit
  const site = publicWebSite(sourceName, undefined)
  if (site) return [site.url.hostname.toLowerCase()]
  const trimmed = sourceName.trim()
  if (VALID_DOMAIN_RE.test(trimmed)) return [trimmed.toLowerCase()]
  return []
}

/**
 * Resolve the search strategy, canonical domains, and URL/content filtering spec for a source name.
 * @param sourceName - Exact catalog source name.
 * @returns Explicit search spec covering strategy, domains, and anti-noise filters.
 */
export function resolveCatalogSearchSpecByName(sourceName: string): CatalogSourceSearchSpec {
  if (PRIVATE_ACCOUNT_SOURCES.has(sourceName)) {
    return { strategy: 'private-account', domains: [] }
  }
  if (INSTANCE_URL_SOURCES.has(sourceName)) {
    return { strategy: 'instance-url', domains: [] }
  }
  const override = HIGH_PRECISION_RULES.get(sourceName)
  const domains = resolveDomainsForName(sourceName)
  const site = publicWebSite(sourceName, undefined)
  const requiredPathPatterns = override?.requiredPathPatterns
    ?? (site?.path ? [site.path] : undefined)
  const queryBoostTokens = override?.queryBoostTokens
    ?? (site?.indexQualifier ? [site.indexQualifier] : undefined)
  const strategy: CatalogSearchStrategy = DIRECT_API_SOURCES.has(sourceName)
    ? 'direct-api'
    : FIXED_NATIVE_ROUTE_SOURCES.has(sourceName)
      ? 'native-route'
      : 'scoped-site'

  return {
    strategy,
    domains,
    ...(override?.blockedHostPrefixes && { blockedHostPrefixes: override.blockedHostPrefixes }),
    ...(override?.blockedPathPatterns && { blockedPathPatterns: override.blockedPathPatterns }),
    ...(requiredPathPatterns && { requiredPathPatterns }),
    ...(queryBoostTokens && { queryBoostTokens }),
  }
}

/**
 * Resolve the search strategy, canonical domains, and URL/content filtering spec for a catalog entry.
 * @param entry - Feed catalog entry.
 * @returns Explicit search spec for the catalog entry.
 */
export function resolveCatalogSearchSpec(entry: FeedCatalogEntry): CatalogSourceSearchSpec {
  return resolveCatalogSearchSpecByName(entry.name)
}

/**
 * Audit all catalog entries to verify 100% strategy assignment and valid canonical domain coverage.
 * @param entries - Catalog entries to audit (defaults to the full `feedCatalog`).
 * @returns Strategy counts plus any unmapped or invalid-domain entries.
 */
export function auditCatalogSearchCoverage(
  entries: readonly FeedCatalogEntry[] = feedCatalog,
): CatalogSearchCoverageAudit {
  const byStrategy: Record<CatalogSearchStrategy, number> = {
    'direct-api': 0,
    'native-route': 0,
    'scoped-site': 0,
    'private-account': 0,
    'instance-url': 0,
  }
  const unmapped: string[] = []
  const invalidDomains: string[] = []

  for (const entry of entries) {
    const spec = resolveCatalogSearchSpec(entry)
    byStrategy[spec.strategy]++
    if (spec.strategy === 'private-account' || spec.strategy === 'instance-url') {
      continue
    }
    if (spec.strategy === 'scoped-site' && spec.domains.length === 0) {
      unmapped.push(entry.name)
      continue
    }
    for (const domain of spec.domains) {
      if (!VALID_DOMAIN_RE.test(domain)) {
        invalidDomains.push(`${entry.name}:${domain}`)
      }
    }
  }

  return {
    total: entries.length,
    byStrategy,
    unmapped,
    invalidDomains,
  }
}
