// @vitest-environment jsdom
/** Share link copy, version history, import and export dialogs, and database CSV export. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { Outcome } from '../src/client/controller.ts'
import { DatabaseSurface } from '../src/client/DatabaseSurface.tsx'
import {
  DeleteDialog, ImportExportDialog, ManageTemplatesDialog, MoveDialog, SaveTemplateDialog, ShareDialog, TemplatesDialog,
  TrashDialog, downloadDoc,
} from '../src/client/Dialogs.tsx'
import { getCustomTemplates, setCustomTemplates, type CustomTemplate } from '../src/client/templates.ts'
import { HistoryDialog, withoutChange } from '../src/client/HistoryDialog.tsx'
import { en } from '../src/client/locales.ts'
import { DocsController } from '../src/client/controller.ts'
import { PageLinks, type LinkDays, type PageLinkRemote, type PageLinkState } from '../src/client/page-link.ts'
import type { DocEntity, DocRevision, Person } from '../src/client/types.ts'
import { doc } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.stubGlobal('CSS', { highlights: new Map() })
})

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const NOW = 1_000_000_000
const refused: Outcome = { ok: false, key: 'reason.generic' }
const ok = (value: unknown = null): Outcome => ({ ok: true, value } as Outcome)

function fakeCommands(run: (action: string, args: unknown) => Promise<Outcome>, remote?: PageLinkRemote) {
  const commands = {
    flush: vi.fn(async () => {}),
    run: vi.fn(run), reloadBody: vi.fn(), refreshBody: vi.fn(), spaceTitle: () => 'Acme', mayShare: vi.fn(async () => true),
    links: new PageLinks(() => remote),
    /** The real publication order, over this fake's `run` and `links`. */
    publishLink(page: DocEntity, days: LinkDays, comments?: boolean) {
      return DocsController.prototype.publishLink.call(this as never, page, days, comments)
    },
  }
  return commands
}

/** A publication Remote that answers like the Host of a Space owner. */
function fakeLinks(initial: PageLinkState = { available: true, enabled: false, reachability: 'local-only' }) {
  return {
    getPublicLink: vi.fn(async () => ({ ok: true as const, value: initial })),
    publishPageLink: vi.fn(async (request: { validDays?: 7 | 30 }) => ({
      ok: true as const,
      value: { url: 'http://localhost/public/abc', reachability: 'local-only' as const, ...request.validDays === undefined ? {} : { expiresAt: NOW } },
    })),
    revokePageLink: vi.fn(async () => ({ ok: true as const, value: { revoked: true } })),
    setPageLinkComments: vi.fn(async () => ({ ok: true as const, value: { changed: true } })),
  }
}

function dialogProps(commands: ReturnType<typeof fakeCommands>) {
  return {
    t, lang: 'en', now: NOW, commands: commands as never, docs: [], people, report: vi.fn(), onClose: vi.fn(),
  }
}

/** Replaces download plumbing that jsdom lacks and records each download. */
function stubDownloads() {
  const create = vi.fn((blob: Blob) => `blob:${blob.type}`)
  const revoke = vi.fn()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
  const names: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(this: HTMLAnchorElement) { names.push(this.download) })
  return { create, revoke, names }
}

describe('ManageTemplatesDialog', () => {
  it('leaves no private copy when the member may not delete the Space template', async () => {
    localStorage.clear()
    const commands = fakeCommands(async () => refused)
    const source = { getSnapshot: () => ({ templates: [{ id: 'tpl-space', rev: 1, title: 'Weekly', body: '# Weekly', used: 0, isDefault: false }] }) }
    render(<ManageTemplatesDialog {...dialogProps(commands)} commands={{ ...commands, source } as never} />)
    fireEvent.click(screen.getByRole('button', { name: en['tpl.actions'] }))
    fireEvent.click(await screen.findByText(en['tpl.makePrivate']))
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('deleteDocTemplate', { id: 'tpl-space' }) })
    expect(screen.getAllByRole('button', { name: en['tpl.actions'] })).toHaveLength(1)
  })
})

describe('ManageTemplatesDialog default', () => {
  it('writes only the new default, which the Host makes the single one', async () => {
    localStorage.clear()
    const commands = fakeCommands(async () => ok())
    const row = (id: string, isDefault: boolean) => ({ id, rev: 1, title: id, body: '# b', used: 0, isDefault })
    const source = { getSnapshot: () => ({ templates: [row('tpl-old', true), row('tpl-new', false)] }) }
    render(<ManageTemplatesDialog {...dialogProps(commands)} commands={{ ...commands, source } as never} />)
    fireEvent.click(screen.getAllByRole('button', { name: en['tpl.actions'] })[1]!)
    fireEvent.click(await screen.findByText(en['tpl.setDefault']))
    await waitFor(() => { expect(commands.run).toHaveBeenCalled() })
    expect(commands.run.mock.calls).toEqual([['saveDocTemplate', expect.objectContaining({ id: 'tpl-new', isDefault: true })]])
  })
})

describe('ShareDialog copy link', () => {
  it('reports the copied link even when the clipboard write is rejected or the clipboard is absent', async () => {
    const writeText = vi.fn(async () => { throw new Error('denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const props = dialogProps(fakeCommands(async () => ok()))
    render(<ShareDialog {...props} doc={doc('plan')} />)
    fireEvent.click(screen.getByRole('button', { name: en['share.copyLink'] }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith(expect.stringContaining('#/docs/plan')) })
    expect(props.report).toHaveBeenCalledWith({ ok: true, value: null }, en['share.copied'])
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    fireEvent.click(screen.getByRole('button', { name: en['share.copyLink'] }))
    expect(props.report).toHaveBeenCalledTimes(2)
  })
})

describe('ShareDialog access', () => {
  const pick = async (label: string, option: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: label }))
    fireEvent.click(await screen.findByRole('option', { name: option }))
  }
  const general = en['share.general']

  it('restricts the page, opens it again, and offers only the roles the Host stores', async () => {
    const commands = fakeCommands(async () => ok())
    const props = { ...dialogProps(commands), docs: [doc('top', { title: 'Product' })] }
    const page = doc('plan', { parent: 'top', by: 'ana', shares: [{ who: 'ana', role: 'edit' }, { who: 'agent-scout', role: 'view' }] })
    const view = render(<ShareDialog {...props} doc={page} />)
    expect(screen.getByText(en['share.general.workspace'].replace('{space}', 'Acme'))).toBeTruthy()
    expect(screen.getAllByText('Ana')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en['role.canView'] }))
    expect([
      ...await screen.findAllByRole('menuitemradio'),
      ...screen.getAllByRole('menuitem'),
    ].map(item => item.textContent)).toEqual([en['role.canEdit'], en['role.canView'], en['share.remove']])
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['role.canEdit'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('shareDoc', { doc: 'plan', who: 'agent-scout', role: 'edit' }) })
    await pick(general, en['share.workspace'])
    expect(commands.run).toHaveBeenCalledTimes(1)
    await pick(general, en['share.restricted'])
    await waitFor(() => { expect(props.report).toHaveBeenLastCalledWith(ok(), en['share.stopped']) })
    expect(commands.run).toHaveBeenLastCalledWith('setDocAccess', { doc: 'plan', restricted: true })
    view.rerender(<ShareDialog {...props} doc={{ ...page, restricted: true }} />)
    expect(screen.getByText(en['share.general.desc'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['share.inherit.resume'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenLastCalledWith('setDocAccess', { doc: 'plan', restricted: false }) })
    view.rerender(<ShareDialog {...props} doc={page} />)
    fireEvent.click(screen.getByRole('button', { name: en['share.inherit.stop'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenLastCalledWith('setDocAccess', { doc: 'plan', restricted: true }) })
  })

  it('names the restricted page above and lets the Host refuse to open the page below it', async () => {
    const commands = fakeCommands(async () => ({ ok: false, key: 'reason.doc.parent-restricted' }),
      fakeLinks({ available: false, enabled: false, reason: 'unsupported-document' }))
    const props = { ...dialogProps(commands), docs: [doc('top', { title: 'Payroll' })] }
    const view = render(<ShareDialog {...props} doc={doc('plan', { parent: 'top', restrictedBy: 'top' })} />)
    expect(screen.getByText(en['share.general.above'].replace('{parent}', 'Payroll'))).toBeTruthy()
    await pick(general, en['share.workspace'])
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith({ ok: false, key: 'reason.doc.parent-restricted' }, en['share.inherited']) })
    await pick(general, en['share.publicLink'])
    expect(await screen.findByText(en['reason.doc.parent-restricted'])).toBeTruthy()
    view.rerender(<ShareDialog {...props} docs={[]} doc={doc('plan', { restrictedBy: 'gone' })} />)
    expect(screen.queryByText(en['share.inherit'])).toBeNull()
  })

  it('publishes a link for the chosen time, shows its address once, and revokes it after a confirmation', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const links = fakeLinks()
    const commands = fakeCommands(async () => ok(), links)
    const props = dialogProps(commands)
    render(<ShareDialog {...props} doc={doc('plan', { title: 'Plan', headRevisionId: 'r7', restricted: true })} />)
    await waitFor(() => { expect(links.getPublicLink).toHaveBeenCalled() })
    await pick(general, en['share.publicLink'])
    expect(links.publishPageLink).not.toHaveBeenCalled()
    await pick(en['share.link.expires'], en['share.link.days'].replace('{count}', '30'))
    fireEvent.click(screen.getByRole('button', { name: en['share.link.publish'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['share.link.copy'] }))
    expect(commands.run).toHaveBeenCalledWith('setDocAccess', { doc: 'plan', restricted: false })
    expect(links.publishPageLink).toHaveBeenCalledWith({ pageId: 'plan', expectedRevisionId: 'r7', expectedTitle: 'Plan', validDays: 30 })
    expect(writeText).toHaveBeenCalledWith('http://localhost/public/abc')
    expect(screen.getByText(`${en['share.link.ready']} ${en['share.link.local']}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['share.revokeLinkAsk'] }))
    fireEvent.click(within(screen.getByRole('dialog', { name: en['share.revokeTitle'] })).getByRole('button', { name: en['cancel'] }))
    expect(links.revokePageLink).not.toHaveBeenCalled()
    await pick(general, en['share.restricted'])
    fireEvent.click(within(screen.getByRole('dialog', { name: en['share.revokeTitle'] })).getByRole('button', { name: en['share.revokeLink'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenLastCalledWith('setDocAccess', { doc: 'plan', restricted: true }) })
    expect(links.revokePageLink).toHaveBeenCalledWith({ pageId: 'plan' })
    expect(screen.queryByText(en['share.link.expires'])).toBeNull()
  })

  it('keeps comments off unless chosen, and turns them on or off for the open link', async () => {
    const links = fakeLinks()
    const props = dialogProps(fakeCommands(async () => ok(), links))
    render(<ShareDialog {...props} doc={doc('plan', { title: 'Plan', headRevisionId: 'r7' })} />)
    await waitFor(() => { expect(links.getPublicLink).toHaveBeenCalled() })
    await pick(general, en['share.publicLink'])
    const allow = (): HTMLElement => screen.getByRole('switch', { name: en['share.link.comments'] })
    expect(allow().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(allow())
    expect(links.setPageLinkComments).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['share.link.publish'] }))
    await waitFor(() => { expect(links.publishPageLink).toHaveBeenCalledWith(expect.objectContaining({ comments: true })) })
    await waitFor(() => { expect((allow() as HTMLButtonElement).disabled).toBe(false) })
    expect(allow().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(allow())
    await waitFor(() => { expect(allow().getAttribute('aria-checked')).toBe('false') })
    expect(links.setPageLinkComments).toHaveBeenCalledWith({ pageId: 'plan', comments: false })
    links.setPageLinkComments.mockResolvedValueOnce({ ok: false } as never)
    fireEvent.click(allow())
    await waitFor(() => { expect(props.report).toHaveBeenLastCalledWith({ ok: false, key: 'share.link.failed' }) })
  })

  it('replaces an existing link without an end and reports a refused publication or revocation', async () => {
    const links = fakeLinks({ available: true, enabled: true, reachability: 'configured' })
    links.publishPageLink.mockResolvedValueOnce({ ok: false } as never)
    links.revokePageLink.mockResolvedValueOnce({ ok: false } as never)
    const props = dialogProps(fakeCommands(async () => ok(), links))
    render(<ShareDialog {...props} doc={doc('plan', { headRevisionId: null })} />)
    expect(await screen.findByText(en['share.link.once'])).toBeTruthy()
    await pick(en['share.link.expires'], en['share.link.never'])
    fireEvent.click(screen.getByRole('button', { name: en['share.link.replace'] }))
    await waitFor(() => { expect(props.report).toHaveBeenLastCalledWith({ ok: false, key: 'share.link.failed' }) })
    fireEvent.click(screen.getByRole('button', { name: en['share.link.replace'] }))
    expect(await screen.findByText(en['share.link.noEnd'])).toBeTruthy()
    expect(links.publishPageLink).toHaveBeenLastCalledWith({ pageId: 'plan', expectedRevisionId: '', expectedTitle: 'plan' })
    fireEvent.click(screen.getByRole('button', { name: en['share.revokeLinkAsk'] }))
    fireEvent.click(within(screen.getByRole('dialog', { name: en['share.revokeTitle'] })).getByRole('button', { name: en['share.revokeLink'] }))
    await waitFor(() => { expect(props.report).toHaveBeenLastCalledWith({ ok: false, key: 'share.link.failed' }) })
    expect(screen.getByText(en['share.link.expires'])).toBeTruthy()
  })

  it('keeps the published address while the page mounts again, and forgets it when the dialog closes', async () => {
    const links = fakeLinks()
    const commands = fakeCommands(async () => ok(), links)
    const page = doc('plan', { headRevisionId: 'r1' })
    const view = render(<ShareDialog {...dialogProps(commands)} doc={page} />)
    await waitFor(() => { expect(commands.links.view.getSnapshot()?.link).not.toBe('loading') })
    await pick(general, en['share.publicLink'])
    fireEvent.click(screen.getByRole('button', { name: en['share.link.publish'] }))
    view.unmount()
    links.getPublicLink.mockResolvedValue({ ok: true, value: { available: true, enabled: true, reachability: 'local-only' } })
    render(<ShareDialog {...dialogProps(commands)} doc={page} />)
    expect(await screen.findByRole('button', { name: en['share.link.copy'] })).toBeTruthy()
    commands.links.close()
    expect(commands.links.view.getSnapshot()).toBeNull()
  })

  it('keeps a restricted page private when it cannot be opened for the link', async () => {
    const links = fakeLinks()
    const props = dialogProps(fakeCommands(async () => refused, links))
    render(<ShareDialog {...props} doc={doc('plan', { restricted: true })} />)
    await waitFor(() => { expect(links.getPublicLink).toHaveBeenCalled() })
    await pick(general, en['share.publicLink'])
    fireEvent.click(await screen.findByRole('button', { name: en['share.link.publish'] }))
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(refused) })
    expect(links.publishPageLink).not.toHaveBeenCalled()
  })

  it('says why a link is not possible and shows a member who may not share the list without controls', async () => {
    const states: [PageLinkRemote | undefined, string][] = [
      [undefined, en['share.link.ownerOnly']],
      [fakeLinks({ available: false, enabled: false, reason: 'no-http-server' }), en['share.link.noServer']],
      [fakeLinks({ available: false, enabled: false, reason: 'unsupported-document' }), en['share.link.unsupported']],
    ]
    for (const [links, text] of states) {
      render(<ShareDialog {...dialogProps(fakeCommands(async () => ok(), links))} doc={doc('plan')} />)
      await pick(general, en['share.publicLink'])
      expect(await screen.findByText(text)).toBeTruthy()
      cleanup()
    }
    const commands = { ...fakeCommands(async () => ok()), mayShare: vi.fn(async () => false) }
    render(<ShareDialog {...dialogProps(commands)} doc={doc('plan', { shares: [{ who: 'agent-scout', role: 'edit' }] })} />)
    expect(await screen.findByText(en['share.viewer.desc'])).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: en['share.add'] })).toBeNull()
    expect(screen.queryByRole('button', { name: general })).toBeNull()
    expect(screen.getByText(en['role.canEdit'])).toBeTruthy()
  })
})

describe('HistoryDialog', () => {
  const revisions: DocRevision[] = [
    { id: 'r3', sequence: 3, text: 'one\n\ntwo by Scout\n\nthree', authorId: 'ana', createdAt: NOW - 60_000, current: true },
    { id: 'r2', sequence: 2, text: 'one\n\ntwo by Scout', authorId: 'agent-scout', createdAt: NOW - 120_000, current: false },
    { id: 'r1', sequence: 1, text: 'one\n\ntwo with [a link](https://x.test)', authorId: 'ana', createdAt: NOW - 3_600_000, current: false, name: 'First draft' },
  ]
  const open = async (run: (action: string) => Outcome, listed = revisions) => {
    const commands = fakeCommands(async action => action === 'listDocRevisions' ? ok({ revisions: listed }) : run(action))
    const props = dialogProps(commands)
    render(<HistoryDialog {...props} doc={doc('plan')} />)
    const list = await screen.findByRole('listbox', { name: en['menu.history'] })
    const rows = () => within(list).getAllByRole('option')
    return { commands, props, rows }
  }
  const confirm = (name: string) => { fireEvent.click(within(screen.getAllByRole('dialog').at(-1)!).getByRole('button', { name })) }

  it('opens on the version before the current one and describes each version', async () => {
    const { rows } = await open(() => ok())
    expect(rows().map(row => row.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
    expect(rows()[1]!.textContent).toContain(`Scout · ${en['person.agent']} · ${en['history.changedOne']}`)
    // An agent keeps its state dot while idle; a person has none.
    expect(rows()[1]!.querySelector('i[data-act]')).not.toBeNull()
    expect(rows()[0]!.querySelector('i[data-act], [data-status]')).toBeNull()
    expect(rows()[2]!.textContent).toContain('First draft')
    expect(rows()[2]!.textContent).toContain(en['history.created'])
    const diff = screen.getByLabelText(en['history.diff'])
    expect([...diff.children].map(line => line.textContent)).toEqual(['−two with a link', '+two by Scout'])
    fireEvent.click(rows()[0]!)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['history.restore'] }).disabled).toBe(true)
  })

  it('filters by name and by author and offers every version again when nothing matches', async () => {
    const { rows } = await open(() => ok(), [revisions[0]!, revisions[2]!])
    fireEvent.click(screen.getByRole('button', { name: en['history.namedOnly'] }))
    expect(rows()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en['history.agents'] }))
    expect(screen.queryByRole('option')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['history.showAll'] }))
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })

  it('restores a version after asking and shows the version this wrote', async () => {
    const { commands, props } = await open(() => ok())
    fireEvent.click(screen.getByRole('button', { name: en['history.restore'] }))
    expect(commands.run).not.toHaveBeenCalledWith('restoreDocRevision', expect.anything())
    confirm(en['history.restoreConfirm'])
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('restoreDocRevision', { id: 'plan', revisionId: 'r2' }) })
    await waitFor(() => { expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true') })
    expect(commands.refreshBody).toHaveBeenCalled()
    expect(props.report).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), en['history.restored'])
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('leaves the page alone when a restore is refused', async () => {
    const { commands, props } = await open(() => refused)
    fireEvent.click(screen.getByRole('button', { name: en['history.restore'] }))
    confirm(en['history.restoreConfirm'])
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(refused, en['history.restored']) })
    expect(commands.refreshBody).not.toHaveBeenCalled()
  })

  it('undoes one agent change and keeps later edits', async () => {
    const { commands, props } = await open(() => ok())
    fireEvent.click(screen.getByRole('button', { name: t('history.undo', { name: 'Scout' }) }))
    confirm(en['history.undoConfirm'])
    await waitFor(() => {
      expect(commands.run).toHaveBeenCalledWith('writeDoc', {
        id: 'plan', text: 'one\ntwo with [a link](https://x.test)\nthree\n', expectedHeadId: 'r3',
      })
    })
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), t('history.undone', { name: 'Scout' })) })
  })

  it('refuses to undo a change that was edited later', async () => {
    const { commands, props } = await open(() => ok(), [{ ...revisions[0]!, text: 'one\n\ntwo by Ana' }, revisions[1]!, revisions[2]!])
    fireEvent.click(screen.getByRole('button', { name: t('history.undo', { name: 'Scout' }) }))
    confirm(en['history.undoConfirm'])
    expect(props.report).toHaveBeenCalledWith({ ok: false, key: 'history.undoBlocked' })
    expect(commands.run).not.toHaveBeenCalledWith('writeDoc', expect.anything())
  })

  it('names a version, removes the name, and leaves it on Escape', async () => {
    const { commands, rows } = await open(() => ok())
    fireEvent.click(screen.getByRole('button', { name: en['history.nameIt'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['history.name'] }), { target: { value: ' Beta ' } })
    fireEvent.click(screen.getByRole('button', { name: en['history.saveName'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('nameDocRevision', { id: 'plan', revisionId: 'r2', name: 'Beta' }) })
    fireEvent.click(rows()[2]!)
    fireEvent.click(screen.getByRole('button', { name: en['history.rename'] }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: en['history.name'] }), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: en['history.name'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['history.rename'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['history.name'] }), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: en['history.saveName'] }))
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('nameDocRevision', { id: 'plan', revisionId: 'r1', name: null }) })
  })

  it('shows the empty state when the list is empty, unreadable or refused', async () => {
    for (const outcome of [ok(null), ok({}), refused]) {
      const props = dialogProps(fakeCommands(async () => outcome))
      render(<HistoryDialog {...props} doc={doc('plan')} />)
      expect(await screen.findByText(en['history.emptyTitle'])).toBeTruthy()
      cleanup()
    }
  })
})

describe('withoutChange', () => {
  it.each([
    ['restores removed text', 'a\n\nb\n\nc', 'a\n\nc', 'a\n\nc\n\nd', 'a\nb\nc\nd\n'],
    ['removes added text', 'a', 'a\n\nb', 'x\n\na\n\nb', 'x\na\n'],
    ['keeps a later removal elsewhere', 'a\n\nb', 'a\n\nB', 'B', 'b\n'],
    ['refuses when the added text was edited', 'a', 'a\n\nb', 'a\n\nbb', null],
  ])('%s', (_, prior, changed, current, expected) => {
    expect(withoutChange(prior, changed, current)).toBe(expected)
  })
})

describe('downloadDoc', () => {
  it('downloads a text payload through a temporary object URL', () => {
    const { create, revoke, names } = stubDownloads()
    downloadDoc('notes.md', '# hi', 'text/markdown;charset=utf-8')
    expect(names).toEqual(['notes.md'])
    expect(create).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:text/markdown;charset=utf-8')
  })

  it('does nothing when the browser cannot create object URLs', () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: undefined }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    downloadDoc('notes.md', '# hi', 'text/markdown')
    expect(click).not.toHaveBeenCalled()
  })
})

describe('ImportExportDialog', () => {
  const baseDoc = doc('plan', { title: 'My Plan' })
  const render_ = (commands: ReturnType<typeof fakeCommands>) => {
    const props = { ...dialogProps(commands), onOpen: vi.fn() }
    render(<ImportExportDialog {...props} doc={baseDoc} bodyText="a < b & c" />)
    return props
  }
  const choose = (file: File): void => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input, { target: { files: [file] } })
  }

  it('imports a CSV file as a new database with its rows', async () => {
    const commands = fakeCommands(async action => action === 'createDoc' ? ok({ id: 'new-db' }) : ok())
    const props = render_(commands)
    choose(new File(['\uFEFF"Name",Status,Owner,Date,Area,Risk,Note\r\n"Row A",x,Ana,2026-12-01,Core; Edge,low,hello\r\n,x\r\n'], 'C:\\Users\\ana\\tasks.csv'))
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('new-db') })
    expect(commands.run).toHaveBeenCalledWith('createDoc', { title: 'tasks', parent: null, kind: 'db' })
    expect(commands.run).toHaveBeenCalledWith('saveDbViews', {
      docId: 'new-db',
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true },
        { id: 'p-2', name: 'Status', type: 'text', show: true },
        { id: 'owner', name: 'Owner', type: 'person', show: true },
        { id: 'date', name: 'Date', type: 'date', show: true },
        { id: 'area', name: 'Area', type: 'multi_select', show: true },
        { id: 'risk', name: 'Risk', type: 'select', show: true },
      ],
    })
    expect(commands.run).toHaveBeenCalledWith('importDbCsv', {
      docId: 'new-db',
      rows: [
        { title: 'Row A', status: 'todo', owner: 'ana', date: '2026-12-01', area: ['Core', 'Edge'], risk: 'low', note: 'hello', values: { 'p-2': 'x' } },
        { title: en['title.untitled'], status: 'todo', owner: '', date: '', area: [], risk: 'low', values: { 'p-2': 'x' } },
      ],
    })
    expect(props.onClose).toHaveBeenCalled()
  })

  it.each([
    ['a CSV without data', new File(['Name,Status\n'], 'empty.csv'), en['db.csvInvalid']],
    ['another file type', new File(['x'], 'photo.png'), en['impexp.unsupported']],
    ['a file over the limit', new File(['x'.repeat(2_000_001)], 'big.md'), en['impexp.tooLarge']],
    ['a file that cannot be read', Object.assign(new File(['x'], 'gone.md'), { text: () => Promise.reject(new Error('gone')) }), en['impexp.unreadable']],
  ])('says why %s is not imported and creates nothing', async (_, file, message) => {
    const commands = fakeCommands(async () => ok({ id: 'x' }))
    render_(commands)
    choose(file)
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(commands.run).not.toHaveBeenCalled()
  })

  it('keeps quoted commas and line breaks of a CSV cell', async () => {
    const commands = fakeCommands(async action => action === 'createDoc' ? ok({ id: 'new-db' }) : ok())
    const props = render_(commands)
    choose(new File(['Name,Note\n"Row, one","first\nsecond"\n'], 'quoted.csv'))
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('new-db') })
    expect(commands.run).toHaveBeenCalledWith('importDbCsv', {
      docId: 'new-db', rows: [expect.objectContaining({ title: 'Row, one', note: 'first\nsecond' })],
    })
  })

  it('stays open when the new page is refused', async () => {
    const refusedCommands = fakeCommands(async () => refused)
    const refusedProps = render_(refusedCommands)
    choose(new File(['Name\nx\n'], 'x.csv'))
    await waitFor(() => { expect(refusedProps.report).toHaveBeenCalled() })
    expect(refusedProps.onOpen).not.toHaveBeenCalled()
  })

  it('imports Markdown as a page and exports Markdown or HTML', async () => {
    const commands = fakeCommands(async action => action === 'createDoc' ? ok({ id: 'new-page' }) : ok())
    const props = render_(commands)
    choose(new File(['# Body'], 'readme.md'))
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('new-page') })
    expect(commands.run).toHaveBeenCalledWith('createDoc', { title: 'readme', parent: null, kind: 'page', text: '# Body' })
    cleanup()

    const { names, create } = stubDownloads()
    const exporting = render_(fakeCommands(async () => ok()))
    fireEvent.click(screen.getByRole('tab', { name: en['impexp.export'] }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['impexp.exportAction']}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => { expect(names).toHaveLength(1) })
    fireEvent.click(screen.getByRole('tab', { name: en['impexp.export'] }))
    fireEvent.click(screen.getByRole('button', { name: en['impexp.format.html'] }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['impexp.exportAction']}\\s*Ctrl\\+Enter$`) }))
    await waitFor(() => { expect(names).toEqual(['my-plan.md', 'my-plan.html']) })
    expect(create).toHaveBeenCalledTimes(2)
    expect(exporting.onClose).toHaveBeenCalled()
  })
})

describe('DatabaseSurface CSV export', () => {
  it('names the file after the database, or "database" when the title is empty', () => {
    const { names } = stubDownloads()
    for (const title of ['Product Roadmap', '']) {
      const db = doc('db', { kind: 'db', title, db: { views: [], schema: [], rows: [] } })
      const report = vi.fn()
      render(<DatabaseSurface t={t} lang="en" now={NOW} commands={fakeCommands(async () => ok()) as never} doc={db} docs={[db]} people={people} report={report} onOpenDoc={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: en['db.more'] }))
      fireEvent.click(screen.getByText(en['db.exportCsv']))
      expect(report).toHaveBeenCalledWith({ ok: true, value: null }, 'Exported 0 rows as CSV')
      cleanup()
    }
    expect(names).toEqual(['product-roadmap.csv', 'database.csv'])
  })
})

type Run = (action: string, args: unknown) => Promise<Outcome>

/** Commands over a fake `run`, with the Space's templates as the Host serves them. */
function templateCommands(templates: readonly Record<string, unknown>[] = [], run: Run = async () => ok({ id: 'made' })) {
  const commands = fakeCommands(run)
  return Object.assign(commands, { source: { getSnapshot: () => ({ templates }) } })
}
const hostTemplate = (id: string, over: Record<string, unknown> = {}) => (
  { id, rev: 3, title: id, body: `# ${id}`, used: 1, isDefault: false, createdBy: 'ana', ...over })
const localTemplate = (id: string, over: Partial<CustomTemplate> = {}): CustomTemplate => (
  { id, title: id, scope: 'mine', body: `# ${id}`, isDefault: false, used: 0, ...over })
const click = (name: string | RegExp): void => { fireEvent.click(screen.getByRole('button', { name })) }

describe('TemplatesDialog', () => {
  const open = (commands: ReturnType<typeof templateCommands>, docs: DocEntity[] = [], parent: DocEntity | null = null) => {
    const props = { ...dialogProps(commands), docs, parent, onOpen: vi.fn(), onManage: vi.fn() }
    render(<TemplatesDialog {...props} />)
    return props
  }
  const create = (): void => { click(new RegExp(`^${en['new.create']}`)) }
  const title = (value: string): void => { fireEvent.change(screen.getByLabelText(en['title.label']), { target: { value } }) }
  const describeIt = (value: string): void => {
    fireEvent.change(screen.getByPlaceholderText(en['new.desc']), { target: { value } })
  }

  it.each([
    ['blank', 'page', 'Why\n'],
    ['meeting', 'page', `Why\n\n${en['tpl.body.meeting']}`],
    ['brief', 'page', `Why\n\n${en['tpl.body.brief']}`],
    ['runbook', 'page', `Why\n\n${en['tpl.body.runbook']}`],
    ['decision', 'page', `Why\n\n${en['tpl.body.decision']}`],
    ['checklist', 'page', `Why\n\n${en['tpl.body.checklist']}`],
    ['db', 'db', null],
  ] as const)('creates the %s starter', async (id, kind, text) => {
    setCustomTemplates([])
    const commands = templateCommands()
    const props = open(commands)
    click(en[`starter.${id}`])
    expect(screen.getByRole('status').textContent).toBe(en[`new.${id}.desc`])
    describeIt(' Why ')
    create()
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.run.mock.calls).toEqual([
      ['createDoc', { title: en['title.untitled'], parent: null, kind }],
      ...text === null ? [] : [['writeDoc', { id: 'made', text }]],
    ])
    expect(props.onOpen).toHaveBeenCalledWith('made')
  })

  it('starts on the default Space template, numbers a repeated title, and applies its properties and icon', async () => {
    setCustomTemplates([])
    const commands = templateCommands([hostTemplate('Weekly', {
      isDefault: true, meta: { status: 'draft', icon: 'star' },
    })])
    const parent = doc('top', { title: 'Product' })
    const props = open(commands, [parent, doc('n', { title: 'Notes', parent: 'top' })], parent)
    expect(screen.getByRole('status').textContent).toBe(en['tpl.scopeSpace'])
    title(' notes ')
    expect(screen.getByRole('status').textContent).toContain(t('new.dup', { title: 'notes' }))
    create()
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.run.mock.calls).toEqual([
      ['createDoc', { title: 'notes (2)', parent: 'top', kind: 'page' }],
      ['useDocTemplate', { id: 'Weekly' }],
      ['setDocMeta', { id: 'made', status: 'draft' }],
      ['setDocIcon', { id: 'made', icon: 'star' }],
      ['writeDoc', { id: 'made', text: '# Weekly' }],
    ])
  })

  it('counts the use of a template kept in this browser and copies the columns of a database template', async () => {
    setCustomTemplates([
      localTemplate('Retro', { scope: 'space' }),
      localTemplate('Tracker', { body: '', db: { views: [], schema: [{ id: 'name', name: 'Name', type: 'text', show: true }] } }),
    ])
    const commands = templateCommands()
    const first = open(commands)
    click('Retro')
    expect(screen.getByRole('status').textContent).toBe(en['tpl.scopeLocal'])
    create()
    await waitFor(() => { expect(first.onClose).toHaveBeenCalled() })
    expect(getCustomTemplates().map(tpl => tpl.used)).toEqual([1, 0])
    cleanup()
    const second = open(commands)
    click('Tracker')
    expect(screen.getByRole('status').textContent).toBe(en['tpl.scopeMine'])
    commands.run.mockClear()
    create()
    await waitFor(() => { expect(second.onClose).toHaveBeenCalled() })
    expect(commands.run.mock.calls).toEqual([['createDoc', {
      title: en['title.untitled'], parent: null, kind: 'db', views: [], schema: [{ id: 'name', name: 'Name', type: 'text', show: true }],
    }]])
    setCustomTemplates([])
  })

  it('closes without opening a page when creation is refused, and offers template management', async () => {
    setCustomTemplates([])
    const commands = templateCommands([], async () => refused)
    const props = open(commands)
    click(en['tpl.manageTitle'])
    expect(props.onManage).toHaveBeenCalled()
    create()
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(props.report).toHaveBeenCalledWith(refused)
    expect(props.onOpen).not.toHaveBeenCalled()
  })
})

describe('SaveTemplateDialog', () => {
  const open = (commands: ReturnType<typeof templateCommands>, page: DocEntity) => {
    const props = { ...dialogProps(commands), doc: page, bodyText: 'Body' }
    render(<SaveTemplateDialog {...props} />)
    return props
  }
  const name = (value: string): void => { fireEvent.change(screen.getByLabelText(en['tpl.name']), { target: { value } }) }
  const save = (): void => { click(new RegExp(`^${en['tpl.saveAction']}`)) }
  const full = doc('plan', {
    title: 'Plan', status: 'draft', project: 'p1', goal: 'g1', owner: 'ana', cover: 'blue', icon: 'star',
    db: { views: [], schema: [], rows: [] },
  })

  it('refuses an empty or taken name, then shares the page with its properties and columns', async () => {
    setCustomTemplates([])
    const commands = templateCommands([hostTemplate('Weekly')])
    const props = open(commands, full)
    name('  ')
    save()
    expect(screen.getByText(en['tpl.nameEmpty'])).toBeTruthy()
    name('weekly')
    expect(screen.getByText(en['tpl.nameTaken'])).toBeTruthy()
    save()
    expect(commands.run).not.toHaveBeenCalled()
    name(' Sprint ')
    fireEvent.keyDown(screen.getByLabelText(en['tpl.name']), { key: 'a' })
    fireEvent.keyDown(screen.getByLabelText(en['tpl.name']), { key: 'Enter' })
    expect(commands.run).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByLabelText(en['tpl.name']), { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.run).toHaveBeenCalledWith('saveDocTemplate', {
      title: 'Sprint', body: 'Body',
      meta: { status: 'draft', project: 'p1', goal: 'g1', owner: 'ana', cover: 'blue', icon: 'star' },
      db: { views: [], schema: [] },
    })
    expect(props.report).toHaveBeenCalledWith(ok({ id: 'made' }), t('tpl.saved', { title: 'Sprint' }))
  })

  it('stays open when the Host refuses the template', async () => {
    setCustomTemplates([])
    const commands = templateCommands([], async () => refused)
    const props = open(commands, doc('plan'))
    fireEvent.keyDown(screen.getByLabelText(en['tpl.name']), { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(refused, t('tpl.saved', { title: 'plan' })) })
    expect(commands.run).toHaveBeenCalledWith('saveDocTemplate', { title: 'plan', body: 'Body' })
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('keeps a template of one\'s own in this browser', async () => {
    setCustomTemplates([])
    const commands = templateCommands()
    const props = open(commands, doc('plan', { status: 'draft' }))
    click(en['tpl.scopeMine'])
    save()
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.run).not.toHaveBeenCalled()
    expect(getCustomTemplates()).toEqual([expect.objectContaining({
      title: 'plan', scope: 'mine', body: 'Body', meta: { status: 'draft' }, isDefault: false, used: 0,
    })])
    setCustomTemplates([])
  })
})

describe('ManageTemplatesDialog lifecycle', () => {
  const open = (commands: ReturnType<typeof templateCommands>) => {
    const props = dialogProps(commands)
    render(<ManageTemplatesDialog {...props} />)
    return props
  }
  const act_ = async (index: number, item: string): Promise<void> => {
    fireEvent.click(screen.getAllByRole('button', { name: en['tpl.actions'] })[index]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: item }))
  }
  const rowText = (): (string | null)[] => screen.getAllByRole('listitem').map(row => row.textContent)

  it('says how to make a template when there is none', () => {
    setCustomTemplates([])
    open(templateCommands())
    expect(screen.getByText(en['tpl.emptyTitle'])).toBeTruthy()
  })

  it('names who made each template, where it is kept and how often it was used', () => {
    setCustomTemplates([localTemplate('Mine'), localTemplate('Browser', { scope: 'space', isDefault: true })])
    open(templateCommands([hostTemplate('Team', { createdBy: 'agent-scout' }), hostTemplate('Gone', { createdBy: 'left' })]))
    const [team, gone, mine, browser] = rowText()
    expect(team).toContain(`${en['tpl.scopeShort']} · Scout · ${t('tpl.used', { count: 1 })}`)
    expect(gone).toContain(`${en['tpl.scopeShort']} · ${t('tpl.used', { count: 1 })}`)
    expect(mine).toContain(`${en['tpl.scopeMine']} · Ana`)
    expect(browser).toContain(`${en['tpl.default']}${en['tpl.scopeLocal']}`)
    setCustomTemplates([])
  })

  it('renames a template here or on the Host, and refuses a taken name', async () => {
    setCustomTemplates([localTemplate('Mine')])
    const commands = templateCommands([hostTemplate('Team')])
    open(commands)
    await act_(0, en['tpl.rename'])
    const field = () => screen.getByRole('textbox', { name: en['tpl.name'] })
    fireEvent.change(field(), { target: { value: 'mine' } })
    expect(screen.getByText(en['tpl.nameTaken'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['tpl.rename.save'] }).disabled).toBe(true)
    click(en['cancel'])
    expect(screen.queryByRole('textbox')).toBeNull()
    await act_(0, en['tpl.rename'])
    fireEvent.change(field(), { target: { value: ' Squad ' } })
    click(en['tpl.rename.save'])
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('saveDocTemplate', {
      id: 'Team', expectedRev: 3, title: 'Squad', body: '# Team',
    }) })
    await act_(1, en['tpl.rename'])
    fireEvent.change(field(), { target: { value: 'Own' } })
    click(en['tpl.rename.save'])
    expect(getCustomTemplates()[0]!.title).toBe('Own')
    setCustomTemplates([])
  })

  it('keeps one default across the browser and the Space', async () => {
    setCustomTemplates([localTemplate('Mine')])
    const commands = templateCommands([hostTemplate('Team', { isDefault: true }), hostTemplate('Other')])
    open(commands)
    await act_(2, en['tpl.setDefault'])
    expect(getCustomTemplates()[0]!.isDefault).toBe(true)
    await waitFor(() => { expect(commands.run.mock.calls).toEqual([['saveDocTemplate', {
      id: 'Team', expectedRev: 3, title: 'Team', body: '# Team', isDefault: false,
    }]]) })
    commands.run.mockClear()
    await act_(2, en['tpl.unsetDefault'])
    expect(getCustomTemplates()[0]!.isDefault).toBe(false)
    expect(commands.run).not.toHaveBeenCalled()
    setCustomTemplates([])
  })

  it('moves a template to the Space and back with its properties and columns', async () => {
    const extra = { meta: { status: 'draft' }, db: { views: [], schema: [] } }
    setCustomTemplates([localTemplate('Mine', extra)])
    const commands = templateCommands()
    open(commands)
    await act_(0, en['tpl.share'])
    await waitFor(() => { expect(getCustomTemplates()).toEqual([]) })
    expect(commands.run).toHaveBeenCalledWith('saveDocTemplate', { title: 'Mine', body: '# Mine', ...extra })
    cleanup()
    const team = templateCommands([hostTemplate('Team', { used: 4, ...extra })])
    open(team)
    await act_(0, en['tpl.makePrivate'])
    await waitFor(() => { expect(getCustomTemplates()).toEqual([expect.objectContaining({
      title: 'Team', scope: 'mine', body: '# Team', used: 4, ...extra,
    })]) })
    expect(team.run).toHaveBeenCalledWith('deleteDocTemplate', { id: 'Team' })
    setCustomTemplates([])
  })

  it('keeps the browser template when the Space refuses it', async () => {
    setCustomTemplates([localTemplate('Mine')])
    const props = open(templateCommands([], async () => refused))
    await act_(0, en['tpl.share'])
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(refused) })
    expect(getCustomTemplates()).toHaveLength(1)
    setCustomTemplates([])
  })

  it('deletes a template only after a confirmation', async () => {
    setCustomTemplates([localTemplate('Mine', { used: 2 })])
    const commands = templateCommands([hostTemplate('Team')])
    const props = open(commands)
    const confirm = (name: string): void => {
      fireEvent.click(within(screen.getAllByRole('dialog').at(-1)!).getByRole('button', { name }))
    }
    await act_(1, en['tpl.delete'])
    expect(screen.getByText(t('tpl.deleteBody', { count: 2 }))).toBeTruthy()
    confirm(en['cancel'])
    expect(getCustomTemplates()).toHaveLength(1)
    await act_(1, en['tpl.delete'])
    confirm(en['tpl.deleteConfirm'])
    expect(getCustomTemplates()).toEqual([])
    expect(props.report).toHaveBeenCalledWith({ ok: true, value: null }, en['tpl.deleted'])
    await act_(0, en['tpl.delete'])
    confirm(en['tpl.deleteConfirm'])
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('deleteDocTemplate', { id: 'Team' }) })
  })
})

describe('MoveDialog', () => {
  const docs = [
    doc('area', { title: 'Area' }), doc('plan', { title: 'Plan', parent: 'area' }), doc('sub', { title: 'Sub', parent: 'plan' }),
    doc('data', { title: 'Data', kind: 'db' }), doc('row', { title: 'Row page', parent: 'data' }),
    doc('team', { title: 'Team', icon: 'star' }),
  ]
  const open = () => {
    const commands = fakeCommands(async () => ok())
    const props = { ...dialogProps(commands), docs, doc: docs[1]! }
    render(<MoveDialog {...props} />)
    return { commands, props }
  }
  const option = (name: RegExp) => screen.getByRole<HTMLButtonElement>('option', { name })
  const move = () => screen.getByRole<HTMLButtonElement>('button', { name: en['move.action'] })

  it('offers pages but not databases, their rows, the page itself or its sub-pages', async () => {
    const { commands, props } = open()
    expect(screen.queryByRole('option', { name: /Row page/ })).toBeNull()
    expect(screen.queryByRole('option', { name: /Data/ })).toBeNull()
    expect(option(/Plan/).disabled).toBe(true)
    expect(option(/Sub/).textContent).toContain(en['move.self'])
    expect(move().disabled).toBe(true)
    fireEvent.click(option(/Team/))
    expect(option(/Team/).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(move())
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.run).toHaveBeenCalledWith('moveDoc', { id: 'plan', parent: 'team' })
    expect(props.report).toHaveBeenCalledWith(ok(), t('move.done', { title: 'Team' }))
  })

  it('moves to the top level, and says when no place matches a search', async () => {
    const { commands, props } = open()
    fireEvent.change(screen.getByRole('textbox', { name: en['move.search'] }), { target: { value: 'zzz' } })
    expect(screen.getByText(en['move.none'])).toBeTruthy()
    expect(screen.queryByRole('option')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: en['move.search'] }), { target: { value: '' } })
    fireEvent.click(option(new RegExp(en['new.top'])))
    expect(option(new RegExp(en['new.top'])).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(move())
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(commands.run).toHaveBeenCalledWith('moveDoc', { id: 'plan', parent: null })
    expect(props.report).toHaveBeenCalledWith(ok(), t('move.done', { title: en['new.top'] }))
  })
})

describe('DeleteDialog', () => {
  const open = (page: DocEntity, docs: DocEntity[], outcome: Outcome, lang = 'en') => {
    const commands = fakeCommands(async () => outcome)
    const props = { ...dialogProps(commands), lang, docs, doc: page, onDone: vi.fn() }
    render(<DeleteDialog {...props} />)
    return { commands, props }
  }

  it('lists what goes with the page and reports the deletion', async () => {
    const page = doc('plan', { kind: 'db', agent: { id: 'agent-scout' } as never })
    const link = (id: string) => doc(id, { title: id, mentions: { tasks: [], files: [], docs: ['plan'] } })
    const { commands, props } = open(page, [page, doc('sub', { parent: 'plan' }), link('A'), link('B')], ok())
    for (const text of [en['delete.trash'], t('delete.sub', { count: 1 }), t('delete.links', { count: 2, titles: 'A, B' }),
      en['delete.agent'], en['delete.db']]) expect(screen.getByText(text)).toBeTruthy()
    click(en['delete.confirm'])
    await waitFor(() => { expect(props.onDone).toHaveBeenCalledWith('plan') })
    expect(commands.run).toHaveBeenCalledWith('deleteDoc', { id: 'plan' })
    cleanup()
    open(page, [page, link('A'), link('B')], ok(), 'zh-CN')
    expect(screen.getByText(t('delete.links', { count: 2, titles: 'A、B' }))).toBeTruthy()
  })

  it('keeps the page open when the deletion is refused', async () => {
    const page = doc('plan')
    const { props } = open(page, [page], refused)
    expect(screen.getByText(en['delete.noLinks'])).toBeTruthy()
    click(en['delete.confirm'])
    await waitFor(() => { expect(props.onClose).toHaveBeenCalled() })
    expect(props.onDone).not.toHaveBeenCalled()
  })
})

describe('TrashDialog', () => {
  const DAY = 86_400_000
  const gone = (id: string, over: Partial<DocEntity> = {}) => doc(id, {
    title: id, trashed: true, trashedWith: id, ...over,
  })
  const docs = [
    doc('live', { title: 'Home' }),
    gone('Alpha', { parent: 'live', trashedAt: NOW - 3 * DAY, trashedBy: 'ana' }),
    gone('Beta', { kind: 'folder', trashedAt: NOW, trashedBy: 'agent-scout' }),
    gone('Child', { parent: 'Beta', by: 'ana' }),
  ]
  const open = (items: DocEntity[]) => {
    const commands = fakeCommands(async () => ok())
    const props = { ...dialogProps(commands), docs: items }
    render(<TrashDialog {...props} />)
    return { commands, props }
  }
  const rows = (): string[] => screen.queryAllByRole('listitem').map(row => row.textContent)
  const confirm = (name: string): void => {
    fireEvent.click(within(screen.getAllByRole('dialog').at(-1)!).getByRole('button', { name }))
  }

  it('says the trash is empty', () => {
    open([docs[0]!])
    expect(screen.getByText(en['trash.empty.title'])).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['trash.empty.action'] }).disabled).toBe(true)
  })

  it('lists the newest deletion first with where it came from, and filters by title and deleter', () => {
    open(docs)
    const [beta, alpha, child] = rows()
    expect(beta).toContain(`${en['trash.fromTop']} · ${en['trash.justDeleted']}`)
    expect(alpha).toContain(`${t('trash.from', { title: 'Home' })} · ${t('trash.daysAgo', { days: 3 })}`)
    expect(child).toContain(t('trash.fromDeleted', { title: 'Beta' }))
    click(en['trash.agents'])
    expect(rows()).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: en['trash.search'] }), { target: { value: 'alp' } })
    expect(screen.getByText(en['trash.none'])).toBeTruthy()
    click(en['trash.all'])
    expect(rows()).toHaveLength(1)
  })

  it('restores a page, moving one out of a deleted parent to the top level first', async () => {
    const { commands, props } = open(docs)
    click(en['trash.restoreTop'])
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(ok(), t('trash.restoredTop', { title: 'Child' })) })
    expect(commands.run.mock.calls).toEqual([['moveDoc', { id: 'Child', parent: null }], ['restoreDoc', { id: 'Child' }]])
    fireEvent.click(screen.getAllByRole('button', { name: en['trash.restore'] })[0]!)
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(ok(), t('trash.restored', { title: 'Beta' })) })
  })

  it('deletes one page or all of them for good after a confirmation', async () => {
    const { commands } = open(docs)
    fireEvent.click(screen.getAllByRole('button', { name: en['trash.forever'] })[0]!)
    expect(screen.getByText(t('trash.confirmOne', { title: 'Beta' }))).toBeTruthy()
    confirm(en['cancel'])
    expect(commands.run).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: en['trash.forever'] })[0]!)
    confirm(en['trash.forever'])
    await waitFor(() => { expect(commands.run.mock.calls).toEqual([['purgeDoc', { id: 'Beta' }]]) })
    commands.run.mockClear()
    click(en['trash.empty.action'])
    expect(screen.getByText(t('trash.confirmAll', { count: 3 }))).toBeTruthy()
    confirm(en['trash.forever'])
    await waitFor(() => { expect(commands.run.mock.calls.map(call => call[1])).toEqual([
      { id: 'Beta' }, { id: 'Alpha' }, { id: 'Child' },
    ]) })
  })
})

describe('ShareDialog states', () => {
  const pick = async (label: string, option: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: label }))
    fireEvent.click(await screen.findByRole('option', { name: option }))
  }

  it('shows the link loading, then that its state is unknown', async () => {
    let fail: () => void = () => undefined
    const links = fakeLinks()
    links.getPublicLink.mockImplementation(() => new Promise((_resolve, reject) => { fail = () => { reject(new Error('offline')) } }))
    render(<ShareDialog {...dialogProps(fakeCommands(async () => ok(), links))} doc={doc('plan')} />)
    await pick(en['share.general'], en['share.publicLink'])
    expect(screen.queryByText(en['share.link.unknown'])).toBeNull()
    fail()
    expect(await screen.findByText(en['share.link.unknown'])).toBeTruthy()
  })

  it('publishes for seven days, survives a refused clipboard, and revokes to the Space without restricting', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => { throw new Error('denied') }) }, configurable: true,
    })
    const links = fakeLinks()
    const commands = fakeCommands(async () => ok(), links)
    const props = dialogProps(commands)
    render(<ShareDialog {...props} doc={doc('plan', { headRevisionId: 'r1' })} />)
    await waitFor(() => { expect(links.getPublicLink).toHaveBeenCalled() })
    await pick(en['share.general'], en['share.publicLink'])
    await pick(en['share.link.expires'], en['share.link.days'].replace('{count}', '30'))
    await pick(en['share.link.expires'], en['share.link.days'].replace('{count}', '7'))
    fireEvent.click(await screen.findByRole('button', { name: en['share.link.publish'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['share.link.copy'] }))
    expect(links.publishPageLink).toHaveBeenCalledWith(expect.objectContaining({ validDays: 7 }))
    fireEvent.click(screen.getByRole('button', { name: en['share.revokeLinkAsk'] }))
    fireEvent.click(within(screen.getByRole('dialog', { name: en['share.revokeTitle'] }))
      .getByRole('button', { name: en['share.revokeLink'] }))
    await waitFor(() => { expect(props.report).toHaveBeenLastCalledWith({ ok: true, value: null }, en['share.revoked']) })
    expect(commands.run).not.toHaveBeenCalledWith('setDocAccess', { doc: 'plan', restricted: true })
  })

  it.each([
    [{}, fakeLinks({ available: true, enabled: true, reachability: 'configured' }), en['share.publicLink']],
    [{ restrictedBy: 'gone' }, undefined, en['share.restricted']],
    [{}, undefined, en['share.workspace']],
  ])('shows a member who may not share the general access (%o)', async (over, links, label) => {
    const commands = { ...fakeCommands(async () => ok(), links), mayShare: vi.fn(async () => false) }
    render(<ShareDialog {...dialogProps(commands)} doc={doc('plan', { shares: [{ who: 'agent-scout', role: 'view' }], ...over })} />)
    expect(await screen.findByText(en['share.viewer.desc'])).toBeTruthy()
    expect(await screen.findByText(label, { selector: 'span' })).toBeTruthy()
    expect(screen.getByText(en['role.canView'])).toBeTruthy()
    if ('restrictedBy' in over) {
      expect(screen.getByText(en['share.general.above'].replace('{parent}', en['share.aboveUnnamed']))).toBeTruthy()
    }
  })
})

describe('ImportExportDialog drop area', () => {
  it('imports a dropped or chosen file, naming a bare extension "Untitled", and ignores an empty choice', async () => {
    const commands = fakeCommands(async () => ok({ id: 'new-page' }))
    const props = { ...dialogProps(commands), onOpen: vi.fn() }
    render(<ImportExportDialog {...props} doc={doc('plan')} bodyText="" />)
    fireEvent.click(screen.getByRole('tab', { name: en['impexp.export'] }))
    fireEvent.click(screen.getByRole('tab', { name: en['impexp.import'] }))
    const area = screen.getByRole('button', { name: new RegExp(en['impexp.drop']) })
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const opened = vi.spyOn(input, 'click')
    fireEvent.click(area)
    expect(opened).toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [] } })
    expect(fireEvent.dragOver(area)).toBe(false)
    fireEvent.drop(area, { dataTransfer: { files: [] } })
    expect(commands.run).not.toHaveBeenCalled()
    fireEvent.drop(area, { dataTransfer: { files: [new File(['x'], '.md')] } })
    await waitFor(() => { expect(props.onOpen).toHaveBeenCalledWith('new-page') })
    expect(commands.run).toHaveBeenCalledWith('createDoc', { title: en['title.untitled'], parent: null, kind: 'page', text: 'x' })
  })
})

describe('ManageTemplatesDialog local rename', () => {
  it('leaves the other browser templates as they were', async () => {
    setCustomTemplates([localTemplate('One'), localTemplate('Two')])
    render(<ManageTemplatesDialog {...dialogProps(templateCommands())} />)
    fireEvent.click(screen.getAllByRole('button', { name: en['tpl.actions'] })[0]!)
    fireEvent.click(await screen.findByRole('menuitem', { name: en['tpl.rename'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['tpl.name'] }), { target: { value: 'First' } })
    click(en['tpl.rename.save'])
    expect(getCustomTemplates().map(tpl => tpl.title)).toEqual(['First', 'Two'])
    setCustomTemplates([])
  })
})

describe('HistoryDialog edge cases', () => {
  const rev = (id: string, text: string, over: Partial<DocRevision> = {}): DocRevision => (
    { id, sequence: 1, text, authorId: 'agent-scout', createdAt: NOW - 60_000, current: false, ...over })
  const open = async (listed: () => readonly DocRevision[], answer: Outcome = ok()) => {
    const commands = fakeCommands(async action => action === 'listDocRevisions' ? ok({ revisions: listed() }) : answer)
    const props = dialogProps(commands)
    const view = render(<HistoryDialog {...props} doc={doc('plan')} />)
    await screen.findByRole('dialog')
    return { commands, props, view }
  }
  const confirm = (name: string): void => {
    fireEvent.click(within(screen.getAllByRole('dialog').at(-1)!).getByRole('button', { name }))
  }

  it('shows tables and formulas in a change, and says when a version changed nothing', async () => {
    const table = '| A |\n| --- |\n| 1 |'
    await open(() => [rev('r3', `${table}\n\n$x^2$`), rev('r2', `${table}\n\n$x^2$`), rev('r1', 'start')])
    const list = await screen.findByRole('listbox', { name: en['menu.history'] })
    expect(within(list).getAllByRole('option')[0]!.textContent).toContain(en['history.noDiff'])
    expect(screen.getByLabelText(en['history.diff']).textContent).toContain('| A |')
    expect(screen.getByLabelText(en['history.diff']).textContent).toContain('x^2')
    fireEvent.click(within(list).getAllByRole('option')[0]!)
    expect(screen.getByLabelText(en['history.diff']).textContent).toBe(en['history.noDiff'])
  })

  it('leaves a name alone when unchanged, keeps the list when a name or undo is refused, and cancels a confirmation', async () => {
    const listed = [rev('r2', 'a', { current: true }), rev('r1', 'a', { name: 'Draft' })]
    const { commands, props } = await open(() => listed, refused)
    fireEvent.click(await screen.findByRole('button', { name: en['history.rename'] }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: en['history.name'] }), { key: 'a' })
    fireEvent.click(screen.getByRole('button', { name: en['history.saveName'] }))
    expect(commands.run).not.toHaveBeenCalledWith('nameDocRevision', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: en['history.rename'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['history.name'] }), { target: { value: 'New' } })
    fireEvent.click(screen.getByRole('button', { name: en['history.saveName'] }))
    await waitFor(() => { expect(props.report).toHaveBeenCalledWith(refused) })
    fireEvent.click(screen.getByRole('button', { name: en['history.restore'] }))
    confirm(en['cancel'])
    expect(commands.run).not.toHaveBeenCalledWith('restoreDocRevision', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: t('history.undo', { name: 'Scout' }) }))
    confirm(en['history.undoConfirm'])
    await waitFor(() => { expect(commands.run).toHaveBeenCalledWith('writeDoc', expect.anything()) })
    expect(commands.reloadBody).not.toHaveBeenCalled()
  })

  it('undoes nothing without a current version', async () => {
    const { commands, props } = await open(() => [rev('r1', 'a')])
    fireEvent.click(await screen.findByRole('button', { name: t('history.undo', { name: 'Scout' }) }))
    confirm(en['history.undoConfirm'])
    expect(commands.run).not.toHaveBeenCalledWith('writeDoc', expect.anything())
    expect(props.report).not.toHaveBeenCalled()
  })

  it('shows the empty state when no version is left after a restore', async () => {
    let listed: readonly DocRevision[] = [rev('r1', 'a')]
    await open(() => listed)
    fireEvent.click(await screen.findByRole('button', { name: en['history.restore'] }))
    listed = []
    confirm(en['history.restoreConfirm'])
    expect(await screen.findByText(en['history.emptyTitle'])).toBeTruthy()
  })

  it('ignores a version list that arrives after the dialog closed', async () => {
    let answer: (outcome: Outcome) => void = () => undefined
    const commands = fakeCommands(() => new Promise((resolve) => { answer = resolve }))
    const view = render(<HistoryDialog {...dialogProps(commands)} doc={doc('plan')} />)
    view.unmount()
    answer(ok({ revisions: [rev('r1', 'a')] }))
    await Promise.resolve()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
