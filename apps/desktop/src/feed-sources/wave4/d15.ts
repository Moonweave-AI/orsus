/** Native search and detail bindings for bundled, read-only OpenCLI commands. */
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, type FeedCommand, type FeedDetailProjection, type FeedFields, type FeedSourceOptions, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { giteeDetail } from './d04.ts'
import { bossEmployerOpenings, bossJobDetail, bossRecommendations } from './d04-boss.ts'
import { jobs51Employer, jobs51Login, jobs51Recommendations, jobs51Subscriptions } from './d04-51job.ts'
import { reutersTrending } from './d11-reuters-trending.ts'
import { reutersArticleDetail, reutersAuthorUpdates } from '../wave6/source11-news.ts'
import { glassdoorJobDetail, glassdoorRecommendedJobs } from './d13-glassdoor-recruiter.ts'
import { linkedInFollowedCompanyJobs } from './d13-linkedin-jobs.ts'
import { linkedInJobDetail, linkedInJobUrl } from './d15-linkedin-detail.ts'
import { packageDetails } from './d15-package-details.ts'
import { pubMedArticle } from './d15-pubmed.ts'
import { giteeDailyTrending, krArticleDetail, krArticleUrl, krPopularityRanking } from './d15-rankings.ts'
import { steamRecommendations } from './d15-steam.ts'
import { bilibiliVideoDetail } from '../wave7/bilibili-av-detail.ts'

type CommandOptions = Pick<FeedCommand, 'authentication' | 'authCookies' | 'maxRequests'>
const publicRead = { authentication: 'anonymous' } as const
const keyword = '(?=[^\\r\\n]*\\S)[^\\x00-\\x1F\\x7F]{1,160}'
const digits = '[1-9][0-9]{0,19}'
const x = 'https://x.com'
const weibo = 'https://weibo.com'
const bili = 'https://www.bilibili.com'
const kr = 'https://www.36kr.com'
const facebook = 'https://www.facebook.com'
const reddit = 'https://www.reddit.com'
const linkedIn = 'https://www.linkedin.com'
const youtube = 'https://www.youtube.com'
const zhipin = 'https://www.zhipin.com'
const jobs51 = 'https://we.51job.com'
const indeed = 'https://www.indeed.com'
const reuters = 'https://www.reuters.com'
const steam = 'https://store.steampowered.com'
const articleRows = { id: 'url', title: 'title', publishedAt: 'date' }

function signedIn(url: string, names: NonNullable<FeedCommand['authCookies']>['names']): CommandOptions {
  return { authentication: 'required', authCookies: { url, names } }
}

function search(
  flow: FeedFlow, site: string, origin: string, fields: FeedFields, argument = 'query',
  args: FeedCommand['args'] = {}, options: CommandOptions = publicRead,
): NonNullable<FeedSourceOptions['search']> {
  return { flow, command: {
    site, name: 'search', args, networkOrigins: [origin], fields, ...options,
    input: { kind: 'query', argument, pattern: keyword },
  } }
}

function detail(
  site: string, name: string, origin: string, fields: FeedFields, argument: string, pattern: string,
  input: 'id' | 'url' = 'id', options: CommandOptions = publicRead, args: FeedCommand['args'] = {},
  detailProjection?: FeedDetailProjection,
): NonNullable<FeedSourceOptions['detail']> {
  return { input, command: {
    site, name, args, networkOrigins: [origin], fields, ...options, ...(detailProjection && { detailProjection }),
    input: { kind: input === 'url' ? 'url' : 'account', argument, pattern },
  } }
}

const youtubeFields = { id: 'video_id', title: 'title', summary: 'published' }
const linkedInSession = signedIn(linkedIn, ['li_at'])
const job51Fields = { id: 'jobId', title: 'title', publishedAt: 'issueDate' }
const bossSession = signedIn(zhipin, [['wt2', 't']])
// OpenCLI calls the URL's public encryptJobId security_id.
const bossSearch = search('F1', 'boss', zhipin, { id: 'security_id', title: 'name' }, 'query', { limit: 15 }, bossSession)
const xSession = signedIn(x, ['auth_token', 'ct0'])
const weiboSession = signedIn(weibo, ['SUB', 'SUBP'])
const youtubeVideoId = /[A-Za-z0-9_-]{11}/
const youtubeShortsPath = new RegExp(`^/shorts/(${youtubeVideoId.source})/?$`)
const biliVideoUrl = /https:\/\/(?:www\.)?bilibili\.com\/video\/(BV[A-Za-z0-9]{10})\/?/
const youtubeDetail: NonNullable<FeedSourceOptions['detail']> = {
  ...detail('youtube', 'video', youtube, {
    id: 'videoId', title: 'title', publishedAt: 'publishDate', summary: 'description',
  }, 'url', youtubeVideoId.source, 'id', publicRead, {}, { kind: 'field-values', identity: ['videoId'] }),
  legacyId({ id, url }) {
    if (id !== url) return undefined
    const link = URL.parse(url)
    if (!link || (link.origin !== youtube && link.origin !== 'https://youtube.com') || link.username || link.password) return undefined
    const video = link.pathname === '/watch'
      ? link.searchParams.getAll('v').length === 1 ? link.searchParams.get('v') : undefined
      : youtubeShortsPath.exec(link.pathname)?.[1]
    if (video?.length === 11 && youtubeVideoId.test(video)) return video
  },
}

/** Pinned upstream native operations, with explicit session policy for each command. */
export const wave4D15Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('微博', weibo, {}, {
    loginUrl: `${weibo}/login`,
    search: search('F1', 'weibo', 'https://s.weibo.com', { id: 'id', title: 'title', publishedAt: 'time' }, 'keyword', {}, weiboSession),
    detail: detail('weibo', 'post', weibo, { id: 'id', title: 'text', publishedAt: 'created_at', content: 'text' },
      'id', '[A-Za-z0-9]{5,24}', 'id', weiboSession, {},
      { kind: 'field-values', identity: ['id', 'mblogid'], retainMatchedId: true, truncated: true }),
  }),
  defineFeedSource('Gitee国际与中国', 'https://gitee.com', { F4: giteeDailyTrending }, {
    search: search('F3', 'gitee', 'https://so.gitee.com', { id: 'url', title: 'name', summary: 'description' }, 'keyword'),
    detail: giteeDetail,
  }),
  defineFeedSource('Bilibili', bili, {}, {
    search: search('F3', 'bilibili', 'https://api.bilibili.com',
      { id: 'url', idCapture: biliVideoUrl, title: 'title', summary: 'desc' }, 'query', { type: 'video' }),
    detail: bilibiliVideoDetail,
  }),
  defineFeedSource('YouTube', youtube, {}, {
    search: search('F1', 'youtube', youtube, youtubeFields, 'query', { type: 'video' }), detail: youtubeDetail,
  }),
  defineFeedSource('YouTube Shorts', youtube, {}, {
    search: search('F1', 'youtube', youtube, youtubeFields, 'query', { type: 'shorts' }), detail: youtubeDetail,
  }),
  defineFeedSource('TikTok', 'https://www.tiktok.com', {}, {
    search: search('F1', 'tiktok', 'https://www.tiktok.com', { id: 'url', title: 'desc' }),
  }),
  defineFeedSource('X Twitter', x, {}, {
    loginUrl: 'https://x.com/i/flow/login',
    search: search('F1', 'twitter', x, { id: 'id', title: 'text', content: 'text', publishedAt: 'created_at' }, 'query', {}, xSession),
    detail: detail('twitter', 'thread', x, { id: 'id', title: 'text', content: 'text' },
      'tweet-id', digits, 'id', xSession, { limit: 50 }, { kind: 'matching-row', identity: ['id'] }),
  }),
  defineFeedSource('Facebook', facebook, {}, {
    search: search('F1', 'facebook', facebook, { id: 'url', title: 'title', summary: 'text' }, 'query', {}, signedIn(facebook, ['c_user', 'xs'])),
  }),
  defineFeedSource('Reddit', reddit, {}, {
    search: search('F1', 'reddit', reddit, { id: 'id', title: 'title', content: 'selftext' }, 'query', {}, signedIn(reddit, ['reddit_session'])),
  }),
  defineFeedSource('36氪', kr, { F4: krPopularityRanking }, {
    search: search('F5', '36kr', kr, { ...articleRows, idCapture: krArticleUrl }),
    detail: krArticleDetail,
  }),
  defineFeedSource('Reuters', reuters, { F4: reutersTrending, F5: reutersAuthorUpdates }, {
    publicVerificationUrl: `${reuters}/account/sign-in/`,
    search: search('F5', 'reuters', reuters, articleRows),
    detail: reutersArticleDetail,
  }),
  defineFeedSource('Medium', 'https://medium.com', {}, {
    search: search('F5', 'medium', 'https://medium.com', articleRows, 'keyword'),
  }),
  defineFeedSource('Substack', 'https://substack.com', {}, {
    search: search('F3', 'substack', 'https://substack.com', { ...articleRows, summary: 'description' }, 'keyword', { type: 'posts' }),
  }),
  defineFeedSource('前程无忧51job', jobs51, { F1: jobs51Recommendations, F2: jobs51Subscriptions, F5: jobs51Employer }, {
    loginUrl: jobs51Login,
    search: search('F1', '51job', jobs51, job51Fields, 'keyword'),
    detail: detail('51job', 'detail', 'https://jobs.51job.com', { ...job51Fields, content: 'description' }, 'jobId', '[0-9]{6,12}'),
  }),
  defineFeedSource('Boss直聘', zhipin, { F1: bossRecommendations, F5: bossEmployerOpenings }, { loginUrl: 'https://login.zhipin.com/', search: bossSearch, detail: bossJobDetail }),
  defineFeedSource('BOSS直聘职位流', zhipin, { F1: bossRecommendations, F5: bossEmployerOpenings }, {
    loginUrl: 'https://login.zhipin.com/', search: bossSearch, detail: bossJobDetail,
  }),
  defineFeedSource('Indeed', indeed, {}, {
    search: search('F1', 'indeed', indeed, { id: 'id', title: 'title' }),
    detail: detail('indeed', 'job', indeed, { id: 'id', title: 'title', content: 'description' },
      'id', '[a-fA-F0-9]{16}', 'id', publicRead, {}, { kind: 'matching-row', identity: ['id'] }),
  }),
  defineFeedSource('LinkedIn Jobs', linkedIn, { F2: linkedInFollowedCompanyJobs }, {
    loginUrl: 'https://www.linkedin.com/login',
    search: search('F1', 'linkedin', linkedIn, { id: 'url', idCapture: linkedInJobUrl, title: 'title' }, 'query', { details: false }, linkedInSession),
    detail: linkedInJobDetail,
  }),
  defineFeedSource('Glassdoor', 'https://www.glassdoor.com', { F1: glassdoorRecommendedJobs }, {
    loginUrl: 'https://www.glassdoor.com/recruiter/matches',
    detail: glassdoorJobDetail,
  }),
  defineFeedSource('Amazon', 'https://www.amazon.com', {}, {
    search: search('F1', 'amazon', 'https://www.amazon.com', { id: 'asin', title: 'title', url: 'product_url' }),
  }),
  defineFeedSource('豆瓣', 'https://movie.douban.com', {}, {
    search: search('F4', 'douban', 'https://search.douban.com', { id: 'url', title: 'title', summary: 'abstract' }, 'keyword', { type: 'movie' }),
  }),
  defineFeedSource('雪球', 'https://www.xueqiu.com', {}, {
    search: search('F4', 'xueqiu', 'https://xueqiu.com', { id: 'symbol', title: 'name' }),
  }),
  defineFeedSource('Steam', steam, { F1: steamRecommendations }, {
    search: search('F4', 'steam', steam, { id: 'id', title: 'name' }),
  }),
  defineFeedSource('npm', 'https://www.npmjs.com', {}, {
    search: search('F5', 'npm', 'https://registry.npmjs.org', { id: 'name', title: 'name', publishedAt: 'updated', summary: 'description' }),
    detail: packageDetails.npm,
  }),
  defineFeedSource('Docker Hub', 'https://hub.docker.com', {}, {
    search: search('F5', 'dockerhub', 'https://hub.docker.com', { id: 'image', title: 'image', summary: 'description' }),
    detail: packageDetails.docker,
  }),
  defineFeedSource('Flathub', 'https://flathub.org', {}, {
    search: search('F5', 'flathub', 'https://flathub.org', { id: 'appId', title: 'name', publishedAt: 'updatedAt', summary: 'summary' }),
    detail: packageDetails.flathub,
  }),
  defineFeedSource('Maven Central', 'https://central.sonatype.com', {}, {
    search: search('F5', 'maven', 'https://search.maven.org', { id: 'coordinate', title: 'coordinate', publishedAt: 'lastPublished' }),
  }),
  defineFeedSource('RubyGems', 'https://rubygems.org', {}, {
    search: search('F5', 'rubygems', 'https://rubygems.org', { id: 'gem', title: 'gem', summary: 'info' }),
  }),
  defineFeedSource('Packagist', 'https://packagist.org', {}, {
    search: search('F5', 'packagist', 'https://packagist.org', { id: 'package', title: 'package', summary: 'description' }),
  }),
  defineFeedSource('Crates.io', 'https://crates.io', {}, {
    search: search('F5', 'crates', 'https://crates.io', { id: 'name', title: 'name', publishedAt: 'updated', summary: 'description' }),
    detail: packageDetails.crates,
  }),
  defineFeedSource('微信读书', 'https://weread.qq.com', {}, {
    search: search('F1', 'weread', 'https://weread.qq.com', { id: 'bookId', title: 'title' }, 'query', {},
      { ...publicRead, maxRequests: 2 }),
  }),
  defineFeedSource('OpenReview', 'https://openreview.net', {}, {
    search: search('F5', 'openreview', 'https://api2.openreview.net', { id: 'id', title: 'title', publishedAt: 'pdate' }),
  }),
  defineFeedSource('DBLP', 'https://dblp.org', {}, {
    search: search('F5', 'dblp', 'https://dblp.org', { id: 'key', title: 'title' }),
  }),
  defineFeedSource('Google Scholar', 'https://scholar.google.com', {}, {
    search: search('F5', 'google-scholar', 'https://scholar.google.com', { id: 'url', title: 'title' }),
  }),
  defineFeedSource('Semantic Scholar', 'https://www.semanticscholar.org', {}, {
    search: search('F5', 'semanticscholar', 'https://api.semanticscholar.org', { id: 'paperId', title: 'title' }, 'query', {},
      { ...publicRead, maxRequests: 2 }),
  }),
  defineFeedSource('OpenAlex', 'https://openalex.org', {}, {
    search: search('F5', 'openalex', 'https://api.openalex.org', { id: 'id', title: 'title' }),
    detail: detail('openalex', 'work', 'https://api.openalex.org', { id: 'id', title: 'title', publishedAt: 'date', summary: 'abstract' },
      'id', 'W[0-9]{1,20}', 'id', publicRead, {}, { kind: 'matching-row', identity: ['id'] }),
  }),
  defineFeedSource('PubMed', 'https://pubmed.ncbi.nlm.nih.gov', {}, {
    detail: pubMedArticle,
  }),
  defineFeedSource('Dev.to', 'https://dev.to', {}, {
    detail: detail('devto', 'read', 'https://dev.to', { id: 'id', title: 'title', publishedAt: 'published_at', content: 'body' }, 'id', digits, 'id', publicRead, {}, { kind: 'matching-row', identity: ['id'] }),
  }),
]
