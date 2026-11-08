import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { itchFollowingFeed } from '../../src/feed-sources/wave4/d12-itch-following.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://itch.io'
const account = '<script>I = {current_user: {id: 120}}</script>'
const tab = '<div class="feed_header"><a class="header_tab active" data-label="tab_my_feed" href="/my-feed">My feed</a></div>'
const event = (user: string, id: string, subject: string) => `<div class="event_row">
  <div class="event_user_action"><a class="event_source_user" data-label="event_user" href="https://${user}.itch.io">${user}</a>
  <strong>added to a collection</strong><a class="event_time" data-label="event_permlink" href="/event/${id}">1 hour ago</a></div>
  <div class="event_main_content"><a class="object_title">${subject}</a></div></div>`

function session(pages: Readonly<Record<string, string>>) {
  let dom: JSDOM | undefined
  return feedPageFixture({
    async goto(url: string) {
      const content = pages[url]
      if (!content) throw new Error('Unexpected itch.io page')
      dom?.window.close()
      dom = new JSDOM(content, { url, runScripts: 'dangerously' })
    },
    async evaluate<Args extends unknown[]>(fn: (...args: Args) => unknown, ...args: Args): Promise<unknown> {
      if (!dom) throw new Error('Missing itch.io page')
      return dom.window.eval(`(${fn.toString()})(...${JSON.stringify(args)})`)
    },
  })
}

it('reads the same native account’s followed creator updates and excludes featured substitutions', async () => {
  const page = session({
    [origin + '/feed']: account,
    [origin + '/my-followings']: account + '<main><h1>Following</h1><a href="https://artist.itch.io">artist</a></main>',
    [origin + '/my-feed']: account + tab + '<div class="events_page"><div class="feed_column">'
      + event('artist', '402', 'Own followed release') + event('featured', '403', 'Staff suggestion') + '</div></div>',
  })
  await page.goto(origin + '/feed')
  const command = itchFollowingFeed.commands.F2
  if (command?.driver !== 'local') throw new Error('Missing itch.io reader')
  await expect(command.authPage?.verifyActor(page)).resolves.toBe('120')
  await expect(command.read({ page, args: {}, fetch: vi.fn() })).resolves.toEqual([
    { id: 'event:402', title: 'Own followed release', url: origin + '/event/402', summary: 'artist added to a collection' },
  ])
})

it('refuses another account and does not use the public feed as the signed-in result', async () => {
  const command = itchFollowingFeed.commands.F2
  if (command?.driver !== 'local') throw new Error('Missing itch.io reader')
  const page = session({
    [origin + '/feed']: account,
    [origin + '/my-followings']: account.replace('120', '121') + '<main><a href="https://artist.itch.io">artist</a></main>',
  })
  await page.goto(origin + '/feed')
  await expect(command.read({ page, args: {}, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const guest = session({ [origin + '/feed']: '<script>I = {current_user: null}</script>' })
  await guest.goto(origin + '/feed')
  await expect(command.authPage?.verifyActor(guest)).resolves.toBeNull()
  await expect(command.read({ page: guest, args: {}, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
