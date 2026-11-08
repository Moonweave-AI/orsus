/** Source-owned public website scopes. Subsections sharing a site use explicit path prefixes. */
import { publicArticleOrigin } from './public-article-reader.ts'

const websites = new Map<string, string>([
  ['微信公众号文章', 'https://mp.weixin.qq.com/s/'], ['今日头条', 'https://www.toutiao.com/article/'],
  ['芒果TV', 'https://www.mgtv.com/'], ['搜狐视频', 'https://tv.sohu.com/'],
  ['酷安', 'https://www.coolapk.com/'], ['机锋论坛', 'https://bbs.gfan.com/'],
  ['什么值得买社区', 'https://post.smzdm.com/'], ['机器之心', 'https://www.jiqizhixin.com/'],
  ['财新', 'https://www.caixin.com/'], ['21世纪经济报道', 'https://www.21jingji.com/'],
  ['人民网', 'https://www.people.com.cn/'], ['新华网', 'https://www.news.cn/'],
  ['央视新闻', 'https://news.cctv.com/'], ['网易新闻', 'https://news.163.com/'],
  ['腾讯新闻', 'https://news.qq.com/'], ['新浪新闻', 'https://news.sina.com.cn/'],
  ['GitCode', 'https://gitcode.com/'], ['GitLink', 'https://www.gitlink.org.cn/'],
  ['稀土掘金', 'https://juejin.cn/post/'], ['开源中国OSChina', 'https://www.oschina.net/'],
  ['51CTO', 'https://www.51cto.com/'], ['华为云开发者联盟', 'https://bbs.huaweicloud.com/blogs/'],
  ['东方财富股吧', 'https://guba.eastmoney.com/'], ['同花顺', 'https://news.10jqka.com.cn/'],
  ['富途牛牛社区', 'https://www.futunn.com/community/'], ['老虎社区', 'https://www.laohu8.com/'],
  ['财联社', 'https://www.cls.cn/'], ['华尔街见闻', 'https://wallstreetcn.com/'],
  ['金十数据', 'https://www.jin10.com/'], ['英为财情Investing.com', 'https://cn.investing.com/'],
  ['新浪财经', 'https://finance.sina.com.cn/'], ['理杏仁', 'https://www.lixinger.com/'],
  ['飞猪', 'https://www.fliggy.com/'], ['马蜂窝', 'https://www.mafengwo.cn/'],
  ['3DM游戏', 'https://www.3dmgame.com/'], ['游民星空', 'https://www.gamersky.com/'],
  ['游侠网', 'https://www.ali213.net/'], ['SteamCN社区', 'https://keylol.com/'], ['SteamDB', 'https://steamdb.info/'],
  ['Instagram', 'https://www.instagram.com/p/'], ['Tumblr', 'https://www.tumblr.com/'],
  ['Snapchat', 'https://www.snapchat.com/spotlight/'], ['LinkedIn', 'https://www.linkedin.com/posts/'],
  ['Vimeo', 'https://vimeo.com/'], ['Rumble', 'https://rumble.com/'],
  ['Instagram Reels', 'https://www.instagram.com/reel/'], ['Twitch Clips', 'https://clips.twitch.tv/'],
  ['Indie Hackers', 'https://www.indiehackers.com/post/'], ['4chan', 'https://boards.4chan.org/'],
  ['Write.as', 'https://write.as/'], ['Micro.blog', 'https://micro.blog/'], ['ConvertKit Kit', 'https://kit.com/'],
  ['Ko-fi', 'https://ko-fi.com/'], ['Fantia', 'https://fantia.jp/posts/'], ['Instructables', 'https://www.instructables.com/'],
  ['Product Hunt', 'https://www.producthunt.com/posts/'],
  ['ResearchGate', 'https://www.researchgate.net/publication/'], ['CVF Open Access', 'https://openaccess.thecvf.com/'],
  ['PMLR', 'https://proceedings.mlr.press/'], ['IEEE Xplore', 'https://ieeexplore.ieee.org/document/'],
  ['ScienceDirect', 'https://www.sciencedirect.com/science/article/'],
  ['Associated Press AP', 'https://apnews.com/article/'], ['BBC', 'https://www.bbc.com/news/'],
  ['The New York Times', 'https://www.nytimes.com/'], ['The Washington Post', 'https://www.washingtonpost.com/'],
  ['The Wall Street Journal', 'https://www.wsj.com/'], ['Bloomberg', 'https://www.bloomberg.com/news/'],
  ['CNN', 'https://www.cnn.com/'], ['The Economist', 'https://www.economist.com/'], ['Nikkei Asia', 'https://asia.nikkei.com/'],
  ['The Verge', 'https://www.theverge.com/'], ['Wired', 'https://www.wired.com/story/'],
  ['VentureBeat', 'https://venturebeat.com/'], ['HackerNoon', 'https://hackernoon.com/'],
  ['Nature News', 'https://www.nature.com/articles/'], ['Science Magazine', 'https://www.science.org/'],
  ['TradingView', 'https://www.tradingview.com/chart/'], ['Stocktwits', 'https://stocktwits.com/'],
  ['Yahoo Finance', 'https://finance.yahoo.com/'], ['Investing.com', 'https://www.investing.com/'],
  ['Seeking Alpha', 'https://seekingalpha.com/article/'], ['Benzinga', 'https://www.benzinga.com/'],
  ['MarketWatch', 'https://www.marketwatch.com/story/'], ['CoinDesk', 'https://www.coindesk.com/'],
  ['CoinMarketCap', 'https://coinmarketcap.com/currencies/'], ['Binance Square', 'https://www.binance.com/en/square/'],
  ['OKX Feed', 'https://www.okx.com/feed/'], ['DefiLlama', 'https://defillama.com/'], ['Dune', 'https://dune.com/'],
  ['Messari', 'https://messari.io/'], ['Glassnode', 'https://insights.glassnode.com/'], ['CryptoPanic', 'https://cryptopanic.com/news/'],
  ['Ebay', 'https://www.ebay.com/itm/'], ['AliExpress', 'https://www.aliexpress.com/item/'],
  ['Temu', 'https://www.temu.com/'], ['SHEIN', 'https://www.shein.com/'], ['Yelp', 'https://www.yelp.com/biz/'],
  ['Tripadvisor', 'https://www.tripadvisor.com/'], ['Expedia', 'https://www.expedia.com/'],
  ['HackerOne公开披露', 'https://hackerone.com/reports/'], ['Epic Games Store', 'https://store.epicgames.com/'],
  ['itch.io', 'https://itch.io/'], ['Game Jolt', 'https://gamejolt.com/games/'],
  ['Minecraft Planet Minecraft', 'https://www.planetminecraft.com/'], ['Bandcamp', 'https://daily.bandcamp.com/'],
  ['Mixcloud', 'https://www.mixcloud.com/'], ['Goodreads', 'https://www.goodreads.com/book/show/'],
  ['LINE TODAY', 'https://today.line.me/'], ['Kakao Brunchstory', 'https://brunch.co.kr/'],
  ['Naver Blog', 'https://blog.naver.com/'], ['Naver News', 'https://n.news.naver.com/article/'],
  ['Daum News', 'https://v.daum.net/v/'], ['Ameba Blog', 'https://ameblo.jp/'],
  ['Hatena Bookmark', 'https://b.hatena.ne.jp/entry/'], ['2chan Futaba', 'https://www.2chan.net/'],
  ['Bahamut巴哈姆特', 'https://gnn.gamer.com.tw/'], ['Dcard', 'https://www.dcard.tw/f/'],
  ['PTT', 'https://www.ptt.cc/bbs/'], ['Mobile01', 'https://www.mobile01.com/'],
  ['LIHKG连登', 'https://lihkg.com/thread/'], ['Telegram公开频道', 'https://t.me/s/'],
  ['安全通告CVE', 'https://www.cve.org/'], ['Groups.io', 'https://groups.io/g/'],
  ['Glassdoor', 'https://www.glassdoor.com/'], ['Wellfound', 'https://wellfound.com/jobs/'],
  ['Remote OK', 'https://remoteok.com/remote-jobs/'], ['Y Combinator Jobs', 'https://www.ycombinator.com/companies/'],
  ['智联招聘', 'https://www.zhaopin.com/'], ['猎聘', 'https://www.liepin.com/job/'],
  ['拉勾招聘', 'https://www.lagou.com/'], ['Meetup', 'https://www.meetup.com/'],
  ['腾讯文档公开页', 'https://docs.qq.com/doc/'], ['石墨文档公开页', 'https://shimo.im/docs/'],
  ['澎湃湃客', 'https://www.thepaper.cn/'], ['HuggingFace中文社区', 'https://huggingface.co/blog/zh/'],
  ['看准网', 'https://www.kanzhun.com/'], ['财联社盘中宝', 'https://www.cls.cn/detail/'],
  ['ACG喵站', 'https://www.mfuns.net/article/'], ['Fishbowl', 'https://www.fishbowlapp.com/post/'],
  ['Apple News', 'https://apple.news/'], ['Binance行情', 'https://www.binance.com/en/price/'],
  ['Trustpilot', 'https://www.trustpilot.com/review/'], ['Productboard公开Roadmap', 'https://portal.productboard.com/'],
  ['WhatsApp Channels', 'https://www.whatsapp.com/channel/'],
  ['Google Groups邮件列表', 'https://groups.google.com/g/'], ['AngelList Venture', 'https://www.angellist.com/blog/'],
])

const selectedSites = new Set([
  'RSS / Atom 任意网站', 'JSON Feed任意网站', '高校实验室公告', '学术会议CFP', 'Podcast通用RSS',
  'Mastodon', 'ActivityPub实例',
])

/** Additional index and result restrictions for sources whose publisher hosts other kinds of pages. */
export interface PublicWebSite {
  url: URL
  indexQualifier?: string
  path?: RegExp
  title?: RegExp
}

const pageRules = new Map<string, Omit<PublicWebSite, 'url'>>([
  ['腾讯文档公开页', { path: /^\/doc\/[A-Za-z0-9]{12,32}\/?$/ }],
  ['石墨文档公开页', { path: /^\/docs\/[A-Za-z0-9]{12,32}\/?$/ }],
  ['澎湃湃客', {
    indexQualifier: '"澎湃号·湃客"', path: /^\/newsDetail_forward_[1-9]\d{5,9}\/?$/,
    title: /_澎湃号·湃客_澎湃新闻(?:[-— ]+The Paper)?$/u,
  }],
  ['看准网', { path: /^\/(?:gsm\d+\/[^/]+|firm\/interview\/detail\/[\w~-]+)\.html$/ }],
  ['财联社盘中宝', { indexQualifier: '盘中宝', path: /^\/detail\/[1-9]\d{5,9}\/?$/,
    title: /^[【〖]盘中宝[^】〗]*[】〗]/u }],
  ['Apple News', { path: /^\/A[A-Za-z0-9_-]{20,24}\/?$/ }],
  ['Binance行情', { path: /^\/en\/price\/[a-z0-9-]+\/?$/ }],
  ['Productboard公开Roadmap', { path: /^\/[\w-]+\/[1-9]\d*-[\w-]+\/c\/[1-9]\d*-[\w-]+\/?$/ }],
  ['WhatsApp Channels', { path: /^\/channel\/[A-Za-z0-9]{16,32}(?:\/[1-9]\d*)?\/?$/ }],
  ['Google Groups邮件列表', { path: /^\/g\/[\w.-]+\/c\/[\w-]+(?:\/m\/[\w-]+)?\/?$/ }],
  ['Tistory', { path: /^\/(?:m\/)?(?:[1-9]\d*|entry\/[^/]+)\/?$/ }],
  ['Hatena Blog', { path: /^\/entry\/[^/]+(?:\/[^/]+)*\/?$/ }],
  ['5ch', { path: /^\/test\/read\.cgi\/[a-z0-9_]+\/[1-9]\d{8,11}(?:\/(?:l\d+|\d*-\d+))?\/?$/ }],
])

const hostedSites = new Map<string, RegExp>([
  ['Tistory', /^(?!www\.)[a-z0-9-]+\.tistory\.com$/i],
  ['Hatena Blog', /^(?!www\.)[a-z0-9-]+\.(?:hatenablog\.com|hatenablog\.jp|hateblo\.jp|hatenadiary\.com|hatenadiary\.jp)$/i],
  ['5ch', /^(?!www\.)[a-z0-9-]+\.5ch\.io$/i],
  ['Notion公开主页', /^(?!www\.)[a-z0-9-]+\.notion\.site$/i],
])

/**
 * Determine how the source can restrict anonymous web search.
 * @param name - Catalog source name.
 * @returns Whether the scope is fixed or a public site explicitly supplied by the caller.
 */
export function publicWebScope(name: string): 'fixed' | 'site' | undefined {
  return websites.has(name) || publicArticleOrigin(name) !== undefined ? 'fixed'
    : selectedSites.has(name) || hostedSites.has(name) ? 'site' : undefined
}

/**
 * Resolve a fixed scope or a caller-selected HTTPS origin. Feed URLs, mailbox selectors, and account resources are not scopes.
 * @param name - Catalog source name.
 * @param resource - Explicitly selected site origin for a source supporting independent sites.
 * @returns The HTTPS scope and any additional index and result restrictions.
 */
export function publicWebSite(name: string, resource: string | undefined): PublicWebSite | undefined {
  const rules = pageRules.get(name)
  if (resource === undefined) {
    const fixed = websites.get(name) ?? publicArticleOrigin(name)
    return fixed === undefined ? undefined : { url: new URL(fixed), ...rules }
  }
  const hosted = hostedSites.get(name)
  if ((!hosted && !selectedSites.has(name)) || resource.length > 2048) return undefined
  const site = URL.parse(resource.trim())
  if (site?.protocol === 'https:' && !site.username && !site.password && !site.port && !site.hash && !site.search
    && site.pathname === '/' && /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(site.hostname)
    && (!hosted || hosted.test(site.hostname))) return { url: site, ...rules }
}
