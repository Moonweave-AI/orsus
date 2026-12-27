// @vitest-environment jsdom
/** Composer: attachments and references, mention editing by keyboard, reply routing, and send outcomes. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { ThreadComposer, type ThreadComposerProps, conversationScope, renderTextWithMentions } from '../src/messages/Thread.tsx'
import { OutboxList, useOutbox } from '../src/messages/outbox.tsx'
import { createDirectory } from '../src/messages/model.ts'
import { en } from '../src/messages/locales.ts'
import type { GroupEntity, PersonEntity } from '../src/messages/entities.ts'
import type { ActOutcome } from '../src/messages/types.ts'

afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
  vi.unstubAllGlobals()
})

const t = makeTranslate(en)

const person = (id: string, name: string, patch: Record<string, unknown> = {}): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind: 'agent', name, status: 'active', self: false, ...patch })

const dir = createDirectory([
  person('me', 'Chika', { kind: 'human', self: true }),
  person('h2', 'Alex', { kind: 'human', title: 'Designer' }),
  person('a1', 'Atlas', { model: 'fable' }),
  person('a2', 'Nova'),
  person('a3', 'Echo'),
])

const group = (patch: Record<string, unknown> = {}): GroupEntity => ({
  id: EntityId('g1'), rev: 1, kind: 'group', name: 'Launch', members: ['me', 'h2', 'a1', 'a2'], lead: 'a1', left: [], trashed: false,
  readOnly: false, sec: 'groups', unread: 0, muted: false, needs: false, by: 'me', ...patch,
})

const ok = (): Promise<ActOutcome> => Promise.resolve({ ok: true, value: undefined })

function Composer(props: Omit<ThreadComposerProps, 'outbox'>) {
  const outbox = useOutbox([], props.self)
  return (
    <>
      <OutboxList t={t} outbox={outbox} conv={props.group.id} scope={conversationScope(props.self, props.group)} disabled={false} />
      <ThreadComposer {...props} outbox={outbox} />
    </>
  )
}

function mount(patch: Partial<ThreadComposerProps> = {}) {
  const onSend = vi.fn<ThreadComposerProps['onSend']>(ok)
  const props: Omit<ThreadComposerProps, 'outbox'> = { t, dir, self: 'me', group: group(), onSend, ...patch }
  const view = render(<Composer {...props} />)
  const box = screen.getByRole('textbox', { name: en.message })
  return { ...view, box, onSend, props }
}

function caret(node: Node, offset: number): void {
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

/** Replace the editor content with one text node, put the caret at its end, and report the edit. */
function type(box: HTMLElement, text: string): Text {
  const node = document.createTextNode(text)
  box.textContent = ''
  box.appendChild(node)
  caret(node, node.data.length)
  fireEvent.input(box)
  return node
}

const chips = (box: HTMLElement) => [...box.querySelectorAll('[data-mention-chip]')].map(chip => chip.getAttribute('data-mention-chip'))

/** Type `@name` and pick the offered person. */
function mention(box: HTMLElement, name: string): void {
  const node = document.createTextNode(`@${name}`)
  box.appendChild(node)
  caret(node, node.data.length)
  fireEvent.input(box)
  fireEvent.click(screen.getByRole('option', { name: new RegExp(name) }))
}

const file = (name: string, size = 4, mediaType = 'text/plain'): File => {
  const value = new File(['data'], name, { type: mediaType })
  Object.defineProperty(value, 'size', { value: size })
  return value
}

function choose(container: HTMLElement, files: readonly File[] | null): void {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  fireEvent.change(input)
}

describe('composer attachments and references', () => {
  it('asks before sharing a session with members who cannot open it, and attaches nothing when cancelled', async () => {
    const { box, onSend } = mount({
      sessions: [{ id: 's1', title: 'Private planning', agent: 'a1' }],
      onPreviewSession: async () => ({ ok: true, value: { preview: 'proof', outsiders: ['a1'] } }),
    })
    type(box, 'Plain text only')
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    fireEvent.click(screen.getByRole('button', { name: en.refSessions }))
    fireEvent.click(screen.getByRole('button', { name: /Private planning/ }))
    expect(await screen.findByText(en.shareOutsideTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => { expect(onSend).toHaveBeenCalledWith('g1', 'Plain text only', undefined, undefined, undefined, expect.any(String)) })
  })

  it('attaches files and references, removes one of each, and sends the rest with the message', async () => {
    const { container, box, onSend } = mount({
      sessions: [{ id: 's1', title: 'Pricing research', agent: 'a1' }],
      onPreviewSession: async () => ({ ok: true, value: { preview: 'confirmed', outsiders: [] } }),
      workspaceFiles: [{ id: 'f1', name: 'plan.md', size: 4096 }],
    })
    const attach = screen.getByRole('button', { name: en.attach })
    fireEvent.click(attach)
    expect(screen.getByText('4 KB')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /plan\.md.*KB/ }))
    fireEvent.click(attach)
    fireEvent.click(screen.getByRole('button', { name: /plan\.md.*KB/ }))
    expect(screen.getAllByRole('button', { name: 'Remove plan.md' })).toHaveLength(1)

    fireEvent.click(attach)
    fireEvent.click(screen.getByRole('button', { name: en.refSessions }))
    fireEvent.change(screen.getByRole('textbox', { name: en.searchThisCategory }), { target: { value: 'nothing' } })
    expect(screen.getByText(en.noMatchingReferences)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: en.searchThisCategory }), { target: { value: 'pric' } })
    fireEvent.click(screen.getByRole('button', { name: /Pricing research/ }))
    expect(await screen.findByRole('button', { name: 'Remove Pricing research' })).toBeTruthy()
    expect(screen.queryByText(en.shareOutsideTitle)).toBeNull()
    expect(onSend).not.toHaveBeenCalled()

    fireEvent.click(attach)
    fireEvent.click(screen.getByRole('button', { name: en.refPeople }))
    fireEvent.change(screen.getByRole('textbox', { name: en.searchThisCategory }), { target: { value: 'zz' } })
    expect(screen.getByText(en.noMatchingReferences)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: en.searchThisCategory }), { target: { value: 'nov' } })
    fireEvent.click(screen.getByRole('button', { name: /Nova/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Nova' }))

    fireEvent.click(attach)
    const picker = screen.getByRole('dialog', { name: en.addReference })
    fireEvent.keyDown(picker, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('dialog', { name: en.addReference })).toBeTruthy()
    fireEvent.pointerDown(picker)
    fireEvent.keyDown(picker, { key: 'a' })
    expect(screen.getByRole('dialog', { name: en.addReference })).toBeTruthy()
    fireEvent.keyDown(picker, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.addReference })).toBeNull()
    fireEvent.click(attach)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog', { name: en.addReference })).toBeNull()

    fireEvent.click(attach)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const chooser = vi.spyOn(input, 'click').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: en.chooseFromComputer }))
    expect(chooser).toHaveBeenCalledOnce()
    choose(container, null)
    choose(container, [])
    choose(container, [file('notes.txt', 2048), file('raw.bin', 3, ''), file('drop.txt')])
    fireEvent.click(screen.getByRole('button', { name: 'Remove drop.txt' }))
    expect(screen.getByText(/^2(\.0)? KB$/)).toBeTruthy()

    type(box, 'See these')
    fireEvent.click(screen.getByRole('button', { name: en.send }))
    await waitFor(() => { expect(onSend).toHaveBeenCalled() })
    expect(onSend).toHaveBeenCalledWith('g1', 'See these', undefined, [
      { name: 'notes.txt', mediaType: 'text/plain', data: 'ZGF0YQ==' },
      { name: 'raw.bin', mediaType: 'application/octet-stream', data: 'ZGF0YQ==' },
    ], [
      { kind: 'file', id: 'f1', name: 'plan.md' },
      { kind: 'session', id: 's1', name: 'Pricing research', preview: 'confirmed' },
    ], expect.any(String))
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull() })
  })

  it('refuses a file over the size limit and keeps it for removal', () => {
    const { container, box, onSend } = mount()
    choose(container, [file('huge.zip', 26 * 1024 * 1024)])
    expect(screen.getByText(en.over25Mb)).toBeTruthy()
    type(box, 'take this')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByRole('alert').textContent).toBe(en.attachmentTooLarge)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('clears the draft while files upload, and reports a file the browser cannot read', async () => {
    let finish: (outcome: ActOutcome) => void = () => {}
    const onSend = vi.fn(() => new Promise<ActOutcome>((resolve) => { finish = resolve }))
    const { container, box } = mount({ onSend })
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    fireEvent.click(screen.getByRole('button', { name: en.chooseFromComputer }))
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    fireEvent.click(screen.getByRole('button', { name: en.refPeople }))
    fireEvent.click(screen.getByRole('button', { name: /Echo/ }))
    choose(container, [file('a.txt')])
    type(box, 'uploading')
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(onSend).toHaveBeenCalledTimes(1) })
    expect(box.textContent).toBe('')
    expect(screen.queryByRole('button', { name: 'Remove a.txt' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove Echo' })).toBeNull()
    type(box, 'next draft')
    await act(async () => { finish({ ok: true, value: undefined }) })
    expect(box.textContent).toBe('next draft')

    vi.stubGlobal('FileReader', class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      readonly error = null
      readAsDataURL() { queueMicrotask(() => { this.onerror?.() }) }
    })
    choose(container, [file('b.txt')])
    type(box, 'again')
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain(en.attachmentUnreadable) })
    fireEvent.click(screen.getByRole('button', { name: en.putBack }))
    expect(box.textContent).toContain('again')
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('retries the original message apart from new attachments (also typing: %s)', async (typing) => {
    let finish: (outcome: ActOutcome) => void = () => {}
    const onSend = vi.fn<ThreadComposerProps['onSend']>(ok)
      .mockImplementationOnce(() => new Promise<ActOutcome>((resolve) => { finish = resolve }))
      .mockRejectedValueOnce(new Error('offline'))
    const { container, box, rerender, props } = mount({ onSend })
    type(box, 'First ')
    mention(box, 'Nova')
    choose(container, [file('first.txt')])
    fireEvent.click(screen.getByRole('button', { name: en.attach }))
    fireEvent.click(screen.getByRole('button', { name: en.refPeople }))
    fireEvent.click(screen.getByRole('button', { name: /Echo/ }))
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(onSend).toHaveBeenCalledTimes(1) })
    if (typing) type(box, 'Later')
    choose(container, [file('later.txt')])
    await act(async () => { finish({ ok: false, status: 'unavailable', reason: { key: 'x' } }) })
    expect(box.textContent).toBe(typing ? 'Later' : '')
    expect(chips(box)).toEqual([])
    expect(screen.getByRole('button', { name: 'Remove later.txt' })).toBeTruthy()
    rerender(<Composer {...props} group={group({ members: ['me', 'a1'] })} />)
    expect(screen.getByText(en.retryChanged)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(onSend).toHaveBeenCalledTimes(1)
    rerender(<Composer {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(onSend).toHaveBeenCalledTimes(2) })
    fireEvent.click(await screen.findByRole('button', { name: en.retry }))
    await waitFor(() => { expect(onSend).toHaveBeenCalledTimes(3) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onSend.mock.calls[1]).toEqual(onSend.mock.calls[0])
    expect(onSend.mock.calls[2]).toEqual(onSend.mock.calls[0])
    if (!typing) type(box, 'Later')
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(onSend).toHaveBeenCalledTimes(4) })
    expect(onSend.mock.calls[3]).toEqual(
      ['g1', 'Later', undefined, [expect.objectContaining({ name: 'later.txt' })], undefined, expect.any(String)])
    expect(onSend.mock.calls[3]?.[5]).not.toBe(onSend.mock.calls[0]?.[5])
  })

  it('keeps a message that could not be sent in the list, and puts it back into the box on request', async () => {
    const onSend = vi.fn<ThreadComposerProps['onSend']>()
      .mockResolvedValue({ ok: false, status: 'unavailable', reason: { key: 'x' } })
    const { box } = mount({ onSend })
    type(box, 'hold this')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.textContent).toBe('')
    expect((await screen.findByRole('alert')).textContent).toContain('Launch')
    fireEvent.click(screen.getByRole('button', { name: en.putBack }))
    expect(box.textContent).toBe('hold this')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('composer mentions and routing', () => {
  it('keeps the mention list open when Escape belongs to an input method', () => {
    const { box } = mount()
    type(box, '@')
    fireEvent.keyDown(box, { key: 'Escape', keyCode: 229 })
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0)
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('walks the mention list by keyboard and pointer, and shows what each person is', () => {
    const { box } = mount()
    type(box, '@')
    const options = () => screen.getAllByRole('option').map(option => [option.textContent, option.getAttribute('aria-selected')])
    expect(options().some(([text]) => text?.includes('Designer'))).toBe(true)
    expect(options().some(([text]) => text?.includes('fable'))).toBe(true)
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    expect(screen.getAllByRole('option').at(-1)?.getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseEnter(screen.getByRole('option', { name: /Atlas/ }))
    expect(screen.getByRole('option', { name: /Atlas/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseDown(screen.getByRole('option', { name: /Atlas/ }))
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(chips(box)).toEqual([])
    fireEvent.keyDown(box, { key: 'Tab' })
    expect(chips(box)).toEqual(['a1'])
  })

  it('reads the typed name from where the caret is', () => {
    const { box } = mount()
    const node = type(box, 'Hi @No')
    caret(box, 1)
    fireEvent.input(box)
    expect(screen.getByRole('option', { name: /Nova/ })).toBeTruthy()
    caret(box, 0)
    fireEvent.input(box)
    expect(screen.queryByRole('listbox', { name: en.mention })).toBeNull()
    box.prepend(document.createElement('br'))
    caret(box, 1)
    fireEvent.input(box)
    expect(screen.queryByRole('listbox', { name: en.mention })).toBeNull()
    window.getSelection()?.removeAllRanges()
    fireEvent.input(box)
    expect(screen.getByRole('option', { name: /Nova/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
    expect(chips(box)).toEqual(['a2'])
    expect(node.data).toBe('Hi ')
  })

  it('inserts an @ with a separating space from the toolbar, and picks into an empty box without a caret match', () => {
    const { box } = mount()
    type(box, 'ping')
    fireEvent.click(screen.getByRole('button', { name: en.mention }))
    expect(box.textContent).toBe('ping @')
    box.innerHTML = ''
    box.appendChild(document.createElement('br'))
    fireEvent.input(box)
    expect(box.childNodes).toHaveLength(0)
    box.appendChild(document.createElement('span'))
    fireEvent.click(screen.getByRole('button', { name: en.mention }))
    expect(box.textContent).toBe('@')
    fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
    expect(chips(box)).toEqual(['a2'])
  })

  it('removes a chip with Backspace from every caret position beside it', () => {
    const { box } = mount()
    const backspace = () => fireEvent.keyDown(box, { key: 'Backspace' })
    const reset = () => {
      box.innerHTML = ''
      window.getSelection()?.removeAllRanges()
      fireEvent.input(box)
      mention(box, 'Nova')
      return box.querySelector('[data-mention-chip]') as HTMLElement
    }
    const space = (chip: HTMLElement) => chip.nextSibling as Text

    // Caret at the start of the text behind the chip, then behind the single space, then inside longer text.
    let chip = reset()
    caret(space(chip), 0)
    expect(backspace()).toBe(false)
    expect(chips(box)).toEqual([])
    chip = reset()
    caret(space(chip), 1)
    expect(backspace()).toBe(false)
    expect(chips(box)).toEqual([])
    chip = reset()
    space(chip).data = ' more'
    caret(space(chip), 3)
    expect(backspace()).toBe(true)
    expect(chips(box)).toEqual(['a2'])

    // Caret addressed on the editor element itself.
    chip = reset()
    space(chip).remove()
    caret(box, 1)
    expect(backspace()).toBe(false)
    expect(chips(box)).toEqual([])
    chip = reset()
    caret(box, box.childNodes.length)
    expect(backspace()).toBe(false)
    expect(chips(box)).toEqual([])
    reset()
    box.appendChild(document.createElement('br'))
    caret(box, box.childNodes.length)
    expect(backspace()).toBe(true)
    expect(chips(box)).toEqual(['a2'])

    // No caret in the editor: the chip at the end goes, with or without its trailing space.
    chip = reset()
    window.getSelection()?.removeAllRanges()
    expect(backspace()).toBe(false)
    expect(chips(box)).toEqual([])
    chip = reset()
    space(chip).remove()
    window.getSelection()?.removeAllRanges()
    expect(backspace()).toBe(false)
    expect(chips(box)).toEqual([])
    chip = reset()
    space(chip).data = 'tail'
    window.getSelection()?.removeAllRanges()
    expect(backspace()).toBe(true)
    expect(chips(box)).toEqual(['a2'])
  })

  it('removes a chip by its button and closes the doubled space it leaves', () => {
    const { box } = mount()
    type(box, 'ask ')
    mention(box, 'Nova')
    const remove = screen.getByRole('button', { name: 'Remove Nova' })
    fireEvent.mouseDown(remove)
    fireEvent.click(remove)
    expect(box.textContent).toBe('ask ')
    box.innerHTML = ''
    fireEvent.input(box)
    mention(box, 'Nova')
    const chip = box.querySelector('[data-mention-chip]') as HTMLElement
    ;(chip.nextSibling as Text).data = ' first'
    fireEvent.click(screen.getByRole('button', { name: 'Remove Nova' }))
    expect(box.textContent).toBe('first')
  })

  it('writes chips, line blocks and spacing into the sent text', async () => {
    const { box, onSend } = mount()
    type(box, 'hello')
    mention(box, 'Nova')
    const chip = box.querySelector('[data-mention-chip]') as HTMLElement
    ;(chip.nextSibling as Text).data = 'now'
    const block = document.createElement('div')
    block.textContent = 'second'
    box.appendChild(block)
    box.appendChild(document.createComment('note'))
    fireEvent.input(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => { expect(onSend).toHaveBeenCalledWith('g1', 'hello @Nova now\nsecond', ['a2'], undefined, undefined, expect.any(String)) })
  })

  it('pastes plain text over the selection, or at the end when the caret is elsewhere', () => {
    const { box } = mount()
    const paste = (text: string) => fireEvent.paste(box, { clipboardData: { getData: () => text } })
    paste('')
    expect(box.textContent).toBe('')
    paste('first ')
    window.getSelection()?.removeAllRanges()
    paste('second')
    expect(box.textContent).toBe('first second')
  })

  it('ignores Enter and Backspace while an input method is composing', () => {
    const { box, onSend } = mount()
    type(box, 'ni')
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('invites an outsider who was mentioned, reports a refusal, or skips the mention', async () => {
    const onInvite = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 'forbidden', reason: { key: 'x' } })
      .mockReturnValue(undefined)
    const { box } = mount({ onInvite })
    type(box, 'hey ')
    mention(box, 'Nova')
    mention(box, 'Echo')
    fireEvent.click(screen.getByRole('button', { name: en.inviteAndMention }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.youDoNotHavePermission) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.inviteAndMention })) })
    expect(onInvite).toHaveBeenLastCalledWith('a3')
    const text = document.createTextNode(' and @Echo please')
    box.appendChild(text)
    fireEvent.input(box)
    fireEvent.click(screen.getByRole('button', { name: en.skipMention }))
    expect(chips(box)).toEqual(['a2'])
    expect(box.textContent).not.toContain('@Echo')
    expect(screen.queryByRole('button', { name: en.inviteAndMention })).toBeNull()
  })

  it('always names the agent the draft will reach', () => {
    const { box } = mount({ group: group({ nextRecipients: ['a2'] }) })
    const label = (name: string) => screen.getByRole('button', { name: `Reply · ${name}` }).textContent
    expect(label('Nova')).not.toContain('(lead)')
    type(box, 'Atlas, look at this')
    expect(label('Atlas')).toContain('Atlas (lead)')
    type(box, 'ask `@Atlas` later')
    expect(label('Atlas')).toBeTruthy()
    type(box, '@Atlas and @Nova both')
    expect(label('Atlas, Nova')).toBeTruthy()
    type(box, '@everyone hello')
    expect(label(en.routeAll)).toBeTruthy()
    type(box, '@Alex can you check')
    expect(label(en.routeNone)).toBeTruthy()
  })

  it('names who answers under each reply rule and lets the sender return to it', () => {
    const { rerender, props } = mount({ group: group({ replyMode: 'mention', nextRecipients: [] }) })
    fireEvent.click(screen.getByRole('button', { name: `Reply · ${en.routeNone}` }))
    expect(screen.getByRole('menuitemradio', { name: en.routeAutoMentioned })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    rerender(<Composer {...props} group={group({ replyMode: 'all', nextRecipients: ['a1', 'a2'] })} />)
    fireEvent.click(screen.getByRole('button', { name: `Reply · ${en.routeAll}` }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Nova' }))
    expect(screen.getByRole('button', { name: 'Reply · Nova' }).textContent).toContain('Nova')
    fireEvent.click(screen.getByRole('button', { name: 'Reply · Nova' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: en.routeAutoAll }))
    expect(screen.getByRole('button', { name: `Reply · ${en.routeAll}` })).toBeTruthy()
  })

  it('keeps channel tools with attachments, hides model IDs and preserves the offline placeholder', () => {
    const { rerender, props, box } = mount({
      group: group({ kind: 'dm', members: ['me', 'a1'] }),
      workerControl: <button>Run CLI</button>,
    })
    expect(screen.queryByText('fable')).toBeNull()
    const worker = screen.getByRole('button', { name: 'Run CLI' })
    expect(worker.parentElement?.contains(screen.getByRole('button', { name: en.attach }))).toBe(true)
    rerender(<Composer {...props} group={group({ kind: 'dm', members: ['me', 'a2'] })} offline />)
    expect(box.getAttribute('data-placeholder')).toBe(en.offlineDraftSaved.replace('{name}', 'Nova'))
    rerender(<Composer {...props} group={group({ kind: 'dm', members: [] })} />)
    expect(box.getAttribute('data-placeholder')).toBe(en.message2.replace('{p1}', 'Chika'))
    rerender(<Composer {...props} group={group()} offline />)
    expect(box.getAttribute('data-placeholder')).toBe(en.offlineDraftSaved.replace('{name}', 'Launch'))
  })

  it('counts working handoffs and stops them all from the bar or the send button', () => {
    const onStopAll = vi.fn()
    const handoff = { threadId: 't', from: 'a1', to: 'a2', hops: 1, state: 'working', cap: 4, granted: 0, grantable: 0, ceiling: 4 }
    const { box } = mount({ group: group({ handoffs: [handoff] }), onStopAll })
    for (const button of screen.getAllByRole('button', { name: en.stopAll })) fireEvent.click(button)
    expect(onStopAll).toHaveBeenCalledTimes(1)
    type(box, 'text')
    expect(within(screen.getByRole('textbox', { name: en.message }).parentElement!).getByRole('button', { name: en.send })).toBeTruthy()
  })

  it('places a prompt from the page into the box, replacing or appending', () => {
    const { rerender, props, box } = mount()
    rerender(<Composer {...props} draftPrompt={{ text: '  Run it  ', nonce: 1 }} />)
    expect(box.textContent).toBe('Run it')
    rerender(<Composer {...props} draftPrompt={{ text: '> quoted', nonce: 2, append: true }} />)
    expect(box.textContent).toBe('Run it\n> quoted')
    rerender(<Composer {...props} draftPrompt={{ text: 'Fresh', nonce: 3 }} />)
    expect(box.textContent).toBe('Fresh')
    rerender(<Composer {...props} draftPrompt={{ text: '   ', nonce: 4 }} />)
    expect(box.textContent).toBe('Fresh')
    box.innerHTML = ''
    rerender(<Composer {...props} draftPrompt={{ text: 'Added', nonce: 5, append: true }} />)
    expect(box.textContent).toBe('Added')
  })
})

describe('the CLI agents group of the @ list', () => {
  const cliAgents = [
    { id: 'codex', name: 'Codex', detail: 'Ready', group: 'CLI agents', icon: () => <i data-mark="codex" /> },
    { id: 'claude-code', name: 'Claude Code', detail: 'Ready', group: 'CLI agents', icon: () => <i data-mark="claude-code" /> },
  ]

  it('lists them after the people, shows the picked one with its mark and sends its name in the text', () => {
    const { box, onSend } = mount({ cliAgents })
    type(box, '@c')
    expect(screen.getByText('CLI agents')).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /Claude Code/ }))
    expect(box.textContent).toBe('Claude Code ')
    expect(box.querySelector('[data-mark="claude-code"]')).not.toBeNull()
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('g1', '@Claude Code', undefined, undefined, undefined, expect.any(String))
  })

  it('is picked by keyboard, and absent where no agent would receive the words', () => {
    const { box } = mount({ cliAgents })
    type(box, '@cod')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.textContent).toBe('Codex ')
    cleanup()
    const people = mount({ cliAgents, group: group({ members: ['me', 'h2'] }) })
    type(people.box, '@cod')
    expect(screen.queryByText('CLI agents')).toBeNull()
  })

  it('keeps picked names when a quote is appended, and accepts the same program twice', () => {
    const { rerender, props, box, onSend } = mount({ cliAgents })
    type(box, 'ask ')
    mention(box, 'Codex')
    box.appendChild(document.createTextNode('to plan, then '))
    mention(box, 'Codex')
    expect(chips(box)).toEqual(['cli:codex', 'cli:codex'])
    rerender(<Composer {...props} draftPrompt={{ text: '> quoted', nonce: 1, append: true }} />)
    expect(box.querySelectorAll('[data-mark="codex"]')).toHaveLength(2)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('g1', expect.stringMatching(/^ask @Codex +to plan, then @Codex +\n> quoted$/), undefined, undefined, undefined, expect.any(String))
  })

  it('does not take a picked program for a member whose name begins the same', () => {
    const people = createDirectory([...dir.all, person('a9', 'Claude')])
    const { box } = mount({ cliAgents, dir: people, onInvite: vi.fn() })
    type(box, '@claude c')
    fireEvent.click(screen.getByRole('option', { name: /Claude Code/ }))
    expect(screen.queryByRole('button', { name: en.inviteAndMention })).toBeNull()
    type(box, '@Claude hello')
    expect(screen.getByRole('button', { name: en.inviteAndMention })).toBeTruthy()
  })

  it('draws no program for a path, an address or a longer word', () => {
    const { container } = render(<>{renderTextWithMentions('see @Codex.md, @Codex-like, /@Codex and @Codex/a', createDirectory([], cliAgents))}</>)
    expect(container.querySelector('[data-mark]')).toBeNull()
    cleanup()
    render(<>{renderTextWithMentions('ask @Codex.', createDirectory([], cliAgents))}</>)
    expect(document.querySelectorAll('[data-mark="codex"]')).toHaveLength(1)
  })

  it('draws the mark beside the name in a sent message, and a member of the same name keeps their face', () => {
    const { container, rerender } = render(<>{renderTextWithMentions('@Claude Code compare', createDirectory([], cliAgents))}</>)
    expect(container.querySelector('[data-mark="claude-code"]')).not.toBeNull()
    expect(container.textContent).toBe('Claude Code compare')
    const member = { id: 'h9', kind: 'human', name: 'Codex', status: 'active' } as PersonEntity
    rerender(<>{renderTextWithMentions('@Codex hello', createDirectory([member], cliAgents))}</>)
    expect(container.querySelector('[data-mark]')).toBeNull()
  })
})
