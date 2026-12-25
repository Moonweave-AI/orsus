// @vitest-environment jsdom
/** The link state of an open share dialog: refusals, lost connections, and answers that arrive late. */
import { expect, it, vi } from 'vitest'
import { PageLinks, type PageLinkRemote, type PageLinkState } from '../src/client/page-link.ts'

const page = { id: 'plan', title: 'Plan', headRevisionId: 'r1' }
const off: PageLinkState = { available: true, enabled: false }
const on: PageLinkState = { available: true, enabled: true, expiresAt: 5 }

function remote(patch: Partial<PageLinkRemote> = {}): PageLinkRemote {
  return {
    getPublicLink: async () => ({ ok: true, value: off }),
    publishPageLink: async () => ({ ok: true, value: { url: 'http://x/1', reachability: 'configured' } }),
    setPageLinkComments: async () => ({ ok: true, value: { changed: true } }),
    revokePageLink: async () => ({ ok: true, value: { revoked: true } }),
    ...patch,
  }
}

it('tells a refusal from a call that could not be made', async () => {
  const refusals: [PageLinkRemote | undefined, 'refused' | 'failed'][] = [
    [undefined, 'refused'],
    [remote({ getPublicLink: async () => ({ ok: false, error: { code: 'space-public-link/refused' } }) }), 'refused'],
    [remote({ getPublicLink: async () => ({ ok: false }) }), 'failed'],
    [remote({ getPublicLink: () => Promise.reject(new Error('connection lost')) }), 'failed'],
  ]
  for (const [host, expected] of refusals) {
    const links = new PageLinks(() => host)
    await links.open('plan')
    expect(links.view.getSnapshot()).toMatchObject({ docId: 'plan', link: expected })
    expect(await links.publish(page, null, async () => true)).toBe(host !== undefined)
    expect(await links.revoke('plan')).toBe(host !== undefined)
  }
})

it('ignores the answer for a page whose dialog was closed or replaced', async () => {
  let answer: (state: PageLinkState) => void = () => {}
  const getPublicLink = vi.fn<PageLinkRemote['getPublicLink']>()
    .mockImplementationOnce(() => new Promise((resolve) => { answer = (value) => { resolve({ ok: true, value }) } }))
    .mockResolvedValue({ ok: true, value: off })
  const links = new PageLinks(() => remote({ getPublicLink }))
  const first = links.open('plan')
  await links.open('notes')
  answer(on)
  await first
  expect(links.view.getSnapshot()).toMatchObject({ docId: 'notes', link: off })
  links.close()
  links.choose(true)
  expect(links.view.getSnapshot()).toBeNull()
})

it('does not read the link while a publication runs, and leaves a closed dialog closed when it ends', async () => {
  let publish: () => void = () => {}
  const getPublicLink = vi.fn<PageLinkRemote['getPublicLink']>(async () => ({ ok: true, value: off }))
  const links = new PageLinks(() => remote({ getPublicLink,
    publishPageLink: () => new Promise((resolve) => { publish = () => { resolve({ ok: true, value: { url: 'http://x/2', reachability: 'configured' } }) } }) }))
  await links.open('plan')
  const running = links.publish(page, 7, async () => true)
  await links.open('plan')
  expect(getPublicLink).toHaveBeenCalledTimes(1)
  links.close()
  publish()
  expect(await running).toBe(true)
  expect(links.view.getSnapshot()).toBeNull()

  await links.open('plan')
  const revoked = links.revoke('plan')
  links.close()
  expect(await revoked).toBe(true)
  expect(links.view.getSnapshot()).toBeNull()
})

it('switches visitor comments only for a Host that can, and not on a closed dialog', async () => {
  expect(await new PageLinks(() => undefined).setComments('plan', true)).toBe(false)
  let done: () => void = () => {}
  const links = new PageLinks(() => remote({
    getPublicLink: async () => ({ ok: true, value: on }),
    setPageLinkComments: () => new Promise((resolve) => { done = () => { resolve({ ok: true, value: { changed: true } }) } }),
  }))
  await links.open('plan')
  const switched = links.setComments('plan', true)
  links.close()
  done()
  expect(await switched).toBe(true)
  expect(links.view.getSnapshot()).toBeNull()
})

it('drops the end time of a revoked link', async () => {
  const links = new PageLinks(() => remote({ getPublicLink: async () => ({ ok: true, value: on }) }))
  await links.open('plan')
  expect(await links.revoke('plan')).toBe(true)
  expect(links.view.getSnapshot()?.link).toEqual({ available: true, enabled: false })
})

it('leaves the dialog of another page alone when a revocation answers late', async () => {
  let done: () => void = () => {}
  const links = new PageLinks(() => remote({
    getPublicLink: async () => ({ ok: true, value: on }),
    revokePageLink: () => new Promise((resolve) => { done = () => { resolve({ ok: true, value: { revoked: true } }) } }),
  }))
  await links.open('plan')
  const revoked = links.revoke('plan')
  await links.open('notes')
  done()
  expect(await revoked).toBe(true)
  expect(links.view.getSnapshot()).toMatchObject({ docId: 'notes', link: on })
})
