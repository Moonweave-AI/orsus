// @vitest-environment jsdom
/** Trusted-folder controls: offer, confirm, withdraw, refusals, and registration on both pages. */

import { Context } from '@moonweaveai/cordis'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { TestRemote } from '@moonweaveai/orsus-client-test-runtime'
import { foldersEn as en } from '../src/client/locales.ts'
import { createTrustedFolders, type OpenFolder, type SkillFoldersRemote } from '../src/client/trusted-folders.ts'
import { TrustedFoldersNotice, TrustedFoldersSection, type TrustedFoldersProps } from '../src/client/TrustedFolders.tsx'
import { apply } from '../src/client/index.ts'

afterEach(cleanup)

const t = ((key: keyof typeof en, params: Record<string, string> = {}) =>
  en[key].replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')) as TrustedFoldersProps['t']

type Folder = { folder: string; skills: string[] }
type View = { trusted: Folder[]; untrusted: Folder[] }
const offered: View = { trusted: [], untrusted: [{ folder: '/work/repo', skills: ['alpha', 'beta'] }] }
const granted: View = { trusted: [{ folder: '/work/repo', skills: ['alpha', 'beta'] }], untrusted: [] }
const ok = (value: View) => Promise.resolve({ ok: true as const, value })
const fail = (code: string) => Promise.resolve({ ok: false as const, error: { code, message: 'disk is full' } as never })

function mount(Control: typeof TrustedFoldersNotice, remote: Partial<SkillFoldersRemote>, opener?: OpenFolder) {
  const changed = vi.fn()
  const face = createTrustedFolders({
    list: () => ok(offered), trust: () => ok(granted), withdraw: () => ok(offered), ...remote,
  }, changed, () => opener)
  const { hooks, ...actions } = face
  const useTrustedFolders = ((select: (state: unknown) => unknown) => {
    const state = useSyncExternalStore(listener => hooks.trustedFolders.subscribe(listener), () => hooks.trustedFolders.getSnapshot())
    return select(state)
  }) as TrustedFoldersProps['useTrustedFolders']
  const view = render(<Control t={t} useTrustedFolders={useTrustedFolders} {...actions} />)
  return { view, changed }
}

describe('trusted-folder controls', () => {
  it('asks before trusting, naming the folder, and drops cached catalogs after the Host accepts', async () => {
    const trust = vi.fn(() => ok(granted))
    const { changed } = mount(TrustedFoldersSection, { trust })
    await screen.findByText('Skills: alpha, beta')
    expect(screen.queryByRole('heading', { name: en['folders.trusted'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['folders.open'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['folders.trust'] }))
    expect(screen.getByRole('dialog').textContent).toContain('/work/repo')
    fireEvent.click(screen.getByRole('button', { name: en['folders.cancel'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trust).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: en['folders.trust'] }))
    fireEvent.click(screen.getAllByRole('button', { name: en['folders.trust'] }).at(-1)!)
    await screen.findByRole('button', { name: en['folders.withdraw'] })
    expect(trust).toHaveBeenCalledWith('/work/repo')
    expect(changed).toHaveBeenCalledOnce()
  })

  it('withdraws a trusted folder, keeping the lists and saying why when the Host fails', async () => {
    const withdraw = vi.fn(() => fail('skill-folders/rejected'))
    const { changed } = mount(TrustedFoldersSection, { list: () => ok(granted), withdraw })
    fireEvent.click(await screen.findByRole('button', { name: en['folders.withdraw'] }))
    expect((await screen.findByRole('alert')).textContent).toContain('disk is full')
    expect(screen.getByText('/work/repo')).toBeTruthy()
    expect(changed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['folders.retry'] }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('names the skills of a trusted folder on the Skills page, and none for a folder that is gone', async () => {
    mount(TrustedFoldersNotice, { list: () => ok({ trusted: [...granted.trusted, { folder: '/work/gone', skills: [] }], untrusted: [] }) })
    expect(await screen.findByText('Skills: alpha, beta')).toBeTruthy()
    expect(screen.getByText(en['folders.trustedHint'])).toBeTruthy()
    expect(screen.getByText('/work/gone')).toBeTruthy()
    expect(screen.getAllByText(/^Skills:/)).toHaveLength(1)
  })

  it('shows nothing on the Skills page when there is nothing to offer or the caller is not the owner', async () => {
    const list = vi.fn(() => ok({ trusted: [], untrusted: [] }))
    const first = mount(TrustedFoldersNotice, { list })
    await waitFor(() => { expect(list).toHaveBeenCalled() })
    expect(first.view.container.textContent).toBe('')
    cleanup()
    const refused = vi.fn(() => fail('skill-folders/forbidden'))
    const second = mount(TrustedFoldersNotice, { list: refused })
    await waitFor(() => { expect(refused).toHaveBeenCalled() })
    expect(second.view.container.textContent).toBe('')
  })

  it('explains an empty list as a page and reads it again from its button', async () => {
    const list = vi.fn(() => ok({ trusted: [], untrusted: [] }))
    mount(TrustedFoldersSection, { list })
    expect(await screen.findByRole('heading', { name: en['folders.emptyTitle'] })).toBeTruthy()
    expect(screen.getByText(en['folders.emptyHint'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['folders.open'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['folders.check'] }))
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
  })

  it('opens a folder from the empty page and says when it has no skills, then offers one that has', async () => {
    const list = vi.fn(() => ok({ trusted: [], untrusted: [] }))
    const opener = vi.fn<OpenFolder>().mockResolvedValueOnce(null).mockResolvedValueOnce({ path: '/work/plain' })
      .mockResolvedValueOnce({ path: '/work/repo' }).mockResolvedValueOnce({ path: '/work/other' })
    mount(TrustedFoldersSection, { list }, opener)
    const open = await screen.findByRole('button', { name: en['folders.open'] })
    fireEvent.click(open)
    await waitFor(() => { expect(opener).toHaveBeenCalledTimes(1) })
    expect(list).toHaveBeenCalledTimes(1)
    fireEvent.click(open)
    expect(await screen.findByText(t('folders.noSkills', { folder: '/work/plain' }))).toBeTruthy()
    expect(list).toHaveBeenCalledTimes(2)
    list.mockImplementation(() => ok(offered))
    fireEvent.click(screen.getByRole('button', { name: en['folders.open'] }))
    expect(await screen.findByText('/work/repo')).toBeTruthy()
    expect(screen.getByRole('button', { name: en['folders.trust'] })).toBeTruthy()
    // The button stays below a filled list, and names the folder it opened.
    fireEvent.click(screen.getByRole('button', { name: en['folders.open'] }))
    expect(await screen.findByText(t('folders.opened', { folder: '/work/other' }))).toBeTruthy()
  })

  it('says why a folder could not be opened', async () => {
    mount(TrustedFoldersSection, { list: () => ok({ trusted: [], untrusted: [] }) }, () => Promise.reject(new Error('folder is gone')))
    fireEvent.click(await screen.findByRole('button', { name: en['folders.open'] }))
    expect((await screen.findByRole('alert')).textContent).toContain('folder is gone')
  })

  it('reads the lists again when a folder became a Workspace but could not be linked, and keeps the reason', async () => {
    const list = vi.fn(() => ok(offered)).mockImplementationOnce(() => ok({ trusted: [], untrusted: [] }))
    mount(TrustedFoldersSection, { list }, () => Promise.reject(new Error('linked to another Space')))
    fireEvent.click(await screen.findByRole('button', { name: en['folders.open'] }))
    expect(await screen.findByText('/work/repo')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('linked to another Space')
  })

  it('says nothing about the skills of an opened folder until its list is read', async () => {
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof ok>>>()
    const list = vi.fn<SkillFoldersRemote['list']>(() => answer.promise).mockImplementationOnce(() => ok({ trusted: [], untrusted: [] }))
    mount(TrustedFoldersSection, { list }, () => Promise.resolve({ path: '/work/plain' }))
    fireEvent.click(await screen.findByRole('button', { name: en['folders.open'] }))
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
    expect(screen.queryByText(t('folders.noSkills', { folder: '/work/plain' }))).toBeNull()
    answer.resolve({ ok: true, value: { trusted: [], untrusted: [] } })
    expect(await screen.findByText(t('folders.noSkills', { folder: '/work/plain' }))).toBeTruthy()
  })

  it('shows placeholder rows until the first answer arrives', () => {
    mount(TrustedFoldersSection, { list: () => new Promise(() => {}) })
    expect(screen.getByRole('status', { name: en['folders.loading'] })).toBeTruthy()
  })

  it('offers a retry in place of the settings section when the first read fails', async () => {
    const list = vi.fn(() => fail('gateway/internal'))
    mount(TrustedFoldersSection, { list })
    expect((await screen.findByRole('alert')).textContent).toContain('disk is full')
    fireEvent.click(screen.getByRole('button', { name: en['folders.retry'] }))
    await waitFor(() => { expect(list).toHaveBeenCalledTimes(2) })
  })

  it('tells a non-owner in the settings section, and reports a failed first read on the Skills page', async () => {
    mount(TrustedFoldersSection, { list: () => fail('skill-folders/forbidden') })
    expect(await screen.findByRole('heading', { name: en['folders.lockedTitle'] })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    mount(TrustedFoldersNotice, { list: () => fail('gateway/internal') })
    expect((await screen.findByRole('alert')).textContent).toContain('disk is full')
  })

  it('ignores an older answer that arrives after a newer one', async () => {
    let release = () => {}
    const face = createTrustedFolders({
      list: () => new Promise((resolve) => { release = () => { resolve({ ok: true, value: offered }) } }),
      trust: () => ok(granted),
      withdraw: () => ok(offered),
    }, () => {}, () => undefined)
    face.refresh()
    face.trust('/work/repo')
    await Promise.resolve()
    release()
    await Promise.resolve()
    expect(face.hooks.trustedFolders.getSnapshot().view).toEqual(granted)
  })

  it('registers on the Skills page and in settings once the Host namespace is mounted', async () => {
    const ctx = new Context()
    const slots = new SlotRegistry(ctx)
    slots.register({
      name: 'root',
      children: { 'skills.folders': { kind: 'list', scope: 'root' }, 'settings.section': { kind: 'list', scope: 'root' } },
    } as never, () => null)
    ctx.provide('uiConversation', { userText: { register: () => {} } } as never)
    ctx.provide('locale', { register: () => () => {}, bind: () => (key: string) => key } as never)
    ctx.provide('sessions', {} as never)
    ctx.provide('sidebarRight', {} as never)
    ctx.provide('inputTriggers', { registerSource: () => () => {} } as never)
    new TestRemote(ctx, { skills: {}, skillFolders: { list: () => ok(offered) } })
    const fiber = ctx.plugin({ inject: ['slots', 'locale', 'remote', 'inputTriggers'], apply })
    await fiber.await()
    await waitFor(() => { expect(slots.entries('skills.folders')).toHaveLength(1) })
    const [section] = slots.entries('settings.section')
    expect((section?.options as { id: string }).id).toBe('trusted-folders')
    await ctx.fiber.dispose()
  })
})
