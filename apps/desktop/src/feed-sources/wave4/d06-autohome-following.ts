/** Autohome's followed creator timeline and the current account's forum-post preview. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { readChejiahaoFollowedWorks } from './d06-autohome-creator-following.ts'

const profileOrigin = 'https://i.autohome.com.cn'
const forumOrigin = 'https://club.autohome.com.cn'
const own = profileOrigin + '/'
const authorLimit = 5
const workLimit = 8
const decimal = /^[1-9]\d{0,15}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function id(value: unknown): string | undefined {
  const candidate = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof candidate === 'string' && decimal.test(candidate) ? candidate : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const autohomeActor: FeedPageActor = {
  url: own,
  async verifyActor(page) {
    const actor: unknown = await page.evaluate(`(() => {
      if (location.origin !== ${JSON.stringify(profileOrigin)}) return null;
      const actor = String(window.currentId ?? '');
      const visible = document.querySelector('#TuserId')?.value;
      if (location.pathname === '/' && visible === undefined) return actor;
      return actor === visible && (location.pathname === '/' + actor || location.pathname === '/' + actor + '/') ? actor : null;
    })()`)
    return id(actor) ?? null
  },
}

async function readRoster(page: IPage, actor: string): Promise<string[]> {
  const profile = `${profileOrigin}/${actor}/`
  await page.goto(profile)
  const result = record(await page.evaluate<unknown>(`(() => {
    const expected = ${JSON.stringify({ profile, actor, profileOrigin })};
    if (location.origin === 'https://account.autohome.com.cn' && location.pathname === '/login') return { signedOut: true };
    if (location.origin + location.pathname.replace(/\\/?$/, '/') !== expected.profile
      || String(window.currentId) !== expected.actor
      || document.querySelector('#TuserId')?.value !== expected.actor) return null;
    const followingPath = '/' + expected.actor + '/following';
    const count = document.querySelector('a.state-mes[href="' + followingPath + '"] > span')?.textContent?.trim();
    const preview = document.querySelector('.attention-box .attention-people');
    const heading = preview?.querySelector('h3');
    const more = heading?.querySelector('a.morelink');
    const roster = more?.getAttribute('href') === followingPath
      && /(?:他|她|我)?关注的人/.test(heading.textContent);
    const urls = roster ? Array.from(preview.querySelectorAll('ul > li > a.people-img[href]'), link => link.href) : [];
    return { count, urls };
  })()`))
  if (result?.signedOut === true) throw new FeedAuthRequiredError()
  const count = text(result?.count)
  if (!count || !/^\d{1,12}$/.test(count) || !Array.isArray(result?.urls)) {
    throw new Error('Autohome did not show the signed-in account’s following preview')
  }
  const authors = result.urls.slice(0, authorLimit).map((value) => {
    const url = typeof value === 'string' && URL.parse(value)
    const match = url && /^\/([1-9]\d{0,15})\/?$/.exec(url.pathname)?.[1]
    if (!url || url.origin !== profileOrigin || url.username || url.password || !match) {
      throw new Error('Autohome did not identify the followed account')
    }
    return match
  })
  if (authors.length !== Math.min(Number(count), authorLimit) || new Set(authors).size !== authors.length) {
    throw new Error('Autohome did not confirm the followed authors shown in the preview')
  }
  return authors
}

interface ForumPost { id: string; title: string; url: string; publishedAt: string; summary: string }

async function readAuthor(page: IPage, author: string): Promise<ForumPost[]> {
  const profile = `${profileOrigin}/${author}/`
  await page.goto(profile)
  const result = record(await page.evaluate<unknown>(`(() => {
    if (location.origin + location.pathname.replace(/\\/?$/, '/') !== ${JSON.stringify(profile)}
      || document.querySelector('#TuserId')?.value !== ${JSON.stringify(author)}) return null;
    const list = document.querySelector('#myTopicListData');
    const name = document.querySelector('.user-center .user-name')?.textContent?.trim()
      || /^(.*)的首页_汽车之家$/.exec(document.title)?.[1]?.trim();
    const empty = document.querySelector('#myTopichtmls');
    const rows = Array.from(list?.querySelectorAll(':scope > li') ?? []).slice(0, ${workLimit}).map(card => {
      const link = card.querySelector('h4 > a[href]');
      return { url: link?.href, title: link?.textContent, date: card.querySelector('div')?.firstChild?.textContent };
    });
    return { name, rows, empty: Boolean(empty && getComputedStyle(empty).display !== 'none'
      && empty.textContent.includes('没发表过主帖')) };
  })()`))
  const name = text(result?.name)
  if (!name || !Array.isArray(result?.rows)) throw new Error('Autohome did not show the selected author’s post preview')
  const posts = result.rows.flatMap((value) => {
    const row = record(value)
    const url = typeof row?.url === 'string' && URL.parse(row.url)
    const post = url && /^\/bbs\/thread\/[0-9a-f]{16}\/([1-9]\d{0,15})-1\.html$/.exec(url.pathname)?.[1]
    const title = text(row?.title)
    const date = text(row?.date)
    const clock = date && /^(20\d{2})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})\s+发布在[：:]/.exec(date)
    if (!url || url.origin !== forumOrigin || url.username || url.password || !post || !title || !clock) return []
    const [, year, month = '', day = '', hour = '', minute] = clock
    const publishedAt = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute}:00+08:00`
    if (!Number.isFinite(Date.parse(publishedAt))) return []
    return [{ id: post, title, url: url.origin + url.pathname, publishedAt, summary: name }]
  })
  if (!posts.length && (result.rows.length || result.empty !== true)) throw new Error('Autohome did not confirm published posts for the followed author')
  return posts
}

async function readForumPreview(page: IPage, actor: string, limit: number) {
  const first = await readRoster(page, actor)
  const posts = new Map<string, ForumPost>()
  for (const author of first) {
    for (const post of await readAuthor(page, author)) posts.set(post.id, post)
  }
  if (first.length) {
    const current = await readRoster(page, actor)
    if (first.length !== current.length || first.some((author, index) => author !== current[index])) {
      throw new Error('Autohome following preview changed during collection')
    }
  }
  return [...posts.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt)).slice(0, limit)
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Autohome following requires the signed-in browser')
  await page.goto(own)
  const actor = await autohomeActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const rows = args.view === 'forumPosts' ? await readForumPreview(page, actor, limit) : await readChejiahaoFollowedWorks(page, actor, limit)
  await page.goto(own)
  if (await autohomeActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const following: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: own, authPage: autohomeActor,
  networkOrigins: [profileOrigin, 'https://chejiahao.m.autohome.com.cn'],
  args: { limit: 20 }, parameters: [{ name: 'limit' }, { name: 'view' }],
  inputChoices: { argument: 'view', values: ['creatorUpdates', 'forumPosts'] }, read: readFollowing,
}

/** Current account's native creator updates or recent main forum posts from the follow preview. */
export const wave4D06AutohomeFeeds = [
  defineFeedSource('汽车之家', 'https://www.autohome.com.cn', { F2: following }, { loginUrl: own }),
]
