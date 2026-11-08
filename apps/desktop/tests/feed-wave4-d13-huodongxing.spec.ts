import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const source = openCliFeedDescriptors.find(value => value.sourceName === '活动行')!
const command = source.commands.F2!
const probe = command.authPage!
const origin = 'https://www.huodongxing.com'
const organizer = '440390627213'
const target = `${origin}/org/${organizer}`
const actor = '123456789011'

function fixture(options: {
  followed?: boolean
  wrongActor?: boolean
  wrongOrganizer?: boolean
  guest?: boolean
  nextPage?: boolean
} = {}) {
  let location = new URL(probe.url)
  const page = feedPageFixture({
    goto(url: string) { location = new URL(url) },
    evaluate(program: (...args: never[]) => unknown, ...args: unknown[]): unknown {
      const event = { Id: 5884849023300, Title: '本月活动', IsPrivate: false, Status: 1, Organizers: [Number(organizer)], CreateDate: '/Date(1793184580000)/' }
      const buttons = [{ textContent: '关注', display: options.followed ? 'none' : '' }, { textContent: '已关注', display: options.followed ? '' : 'none' }]
      const window = {
        mUserState: { UserId: options.guest ? '' : actor },
        loginUser: { IsLogin: !options.guest, Account: options.wrongActor ? '123456789012' : actor },
        orgOfflineActivitys: [event, { ...event, Id: 5884849023301, IsPrivate: true },
          { ...event, Id: 5884849023302, Organizers: [789456789123] }, event],
        orgOfflineActivitysPageCount: options.nextPage ? 2 : 1,
      }
      return runInNewContext(`(${program.toString()})(...args)`, {
        args, location, window, URL, TextEncoder, TextDecoder, AbortController, AbortSignal, crypto: webcrypto,
        fetch: (url: string, init: RequestInit) => {
          if (url === `${origin}/org/moreevents`) {
            expect(options.nextPage).toBe(true)
            expect(init).toMatchObject({ method: 'POST', credentials: 'include', redirect: 'error' })
            const body = new URLSearchParams(new TextDecoder().decode(init.body as Uint8Array))
            expect(Object.fromEntries(body)).toEqual({ oid: organizer, type: '5', pi: '2', ps: '10', contentType: 'json' })
            return Response.json([event, { ...event, Id: 5884849023303, Title: '下一页活动' },
              { ...event, Id: 5884849023304, Organizers: [789456789123] }])
          }
          expect(url).toBe(`${origin}/account/ajaxislogin`)
          expect(init).toMatchObject({ method: 'GET', credentials: 'include', redirect: 'error' })
          return Response.json(options.guest ? 'false' : 'true')
        },
        document: {
          querySelector: (selector: string) => selector === '#h5code-img'
            ? { getAttribute: () => options.wrongOrganizer ? `${origin}/org/111111111111` : target } : {},
          querySelectorAll: () => buttons,
        },
        getComputedStyle: (element: { display: string }) => element,
        __name: (value: unknown) => value,
      })
    },
  })
  return page
}

it('reads only public events belonging to a verified followed organizer', async () => {
  const page = fixture({ followed: true })
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing 活动行 actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, command, page, 20, 10_000, target, timing)).resolves.toEqual([{
    id: '5884849023300', title: '本月活动', url: `${origin}/event/5884849023300`, publishedAt: '2026-10-28T10:49:40.000Z',
  }])
  await expect(runFeedCommand(source, command, fixture(), 20, 10_000, organizer, timing)).resolves.toEqual([])
  await expect(runFeedCommand(source, command, fixture({ guest: true }), 20, 10_000, organizer, timing))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(runFeedCommand(source, command, fixture({ followed: true, wrongActor: true }), 20, 10_000, organizer, timing))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(runFeedCommand(source, command, fixture({ followed: true, wrongOrganizer: true }), 20, 10_000, organizer, timing))
    .rejects.toThrow('活动行主办方关注状态或活动列表无法确认')
})

it('reads the selected organizer’s native next page and deduplicates activities across pages', async () => {
  const page = fixture({ followed: true, nextPage: true })
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing 活动行 actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, command, page, 20, 10_000, organizer, timing)).resolves.toMatchObject([
    { id: '5884849023300', title: '本月活动' }, { id: '5884849023303', title: '下一页活动' },
  ])
})
