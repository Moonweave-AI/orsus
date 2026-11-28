// @vitest-environment jsdom
/** Message actions: reassign, freeze, escalate, and conversion, each with success, partial, and refused results. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { ChannelRun, Message } from '../src/chat/Message.tsx'
import { en } from '../src/chat/locales.ts'
import {
  ANALYST, BUILDER, GENERATED_AT, ME, VIEWER, card, channel, internal, message, ok, port, rejected,
} from './support.client.ts'

afterEach(cleanup)

type Port = ReturnType<typeof port>

function setup(patch: { port?: Port; message?: ReturnType<typeof message>; channel?: ReturnType<typeof channel> } = {}) {
  const scripted = patch.port ?? port()
  const onChanged = vi.fn()
  render(
    <ol>
      <Message
        message={patch.message ?? message({ card: card() })}
        channel={patch.channel ?? channel()}
        viewerId={VIEWER}
        generatedAt={GENERATED_AT}
        port={scripted}
        t={makeTranslate(en)}
        deliveries={undefined}
        onChanged={onChanged}
        onDismissDeliveries={vi.fn()}
      />
    </ol>,
  )
  return { scripted, onChanged }
}

const button = (name: string) => screen.getByRole('button', { name })

function openRunAction(action: string, scripted = port()) {
  const run = { sessionId: 'session-1', resident: ANALYST, canApprove: false, canManage: true }
  render(<ChannelRun run={run} message={message()} channel={channel()} port={scripted} t={makeTranslate(en)}
    onChanged={vi.fn()} onOpen={vi.fn()}>Reply</ChannelRun>)
  const trigger = button(en['run.actions'])
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
  return { trigger, scripted }
}

describe('native run confirmations', () => {
  it('returns focus to Agent actions on Escape and submits no reassignment', () => {
    const { trigger, scripted } = openRunAction(en['run.reassign'])
    const dialog = screen.getByRole('dialog', { name: en['run.reassignTitle'] })
    expect(document.activeElement).toBe(within(dialog).getByRole('combobox', { name: en['action.reassign.owner'] }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(scripted.reassign).not.toHaveBeenCalled()
  })

  it('requires a freeze reason and submits it for the selected run', async () => {
    const { scripted } = openRunAction(en['action.freeze'])
    const dialog = screen.getByRole('dialog', { name: en['run.freezeTitle'].replace('{name}', ANALYST.name) })
    const confirm = within(dialog).getByRole('button', { name: en['action.freeze'] })
    const reason = within(dialog).getByRole('textbox', { name: en['action.freeze.reason'] })
    fireEvent.change(reason, { target: { value: '  ' } })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.change(reason, { target: { value: ' Ready for release ' } })
    fireEvent.click(confirm)
    expect(await screen.findByText(en['result.freeze'])).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(scripted.freeze).toHaveBeenCalledExactlyOnceWith({ messageId: 'msg-1',
      run: { channelId: 'chan-1', sessionId: 'session-1' }, reason: 'Ready for release' }, undefined)
  })

  it('reassigns the selected run to the chosen resident and reports the handoff', async () => {
    const { scripted } = openRunAction(en['run.reassign'], port({
      reassign: () => Promise.resolve(ok({ taskWrite: 'channel' as const, delivery: { status: 'delivered' as const } } as never)),
    }))
    const dialog = screen.getByRole('dialog', { name: en['run.reassignTitle'] })
    fireEvent.change(within(dialog).getByRole('combobox', { name: en['action.reassign.owner'] }), { target: { value: BUILDER.id } })
    fireEvent.click(within(dialog).getByRole('button', { name: en['run.reassign'] }))
    expect((await screen.findByRole('status')).textContent).toBe(en['run.handoff'].replace('{name}', BUILDER.name))
    expect(scripted.reassign).toHaveBeenCalledExactlyOnceWith({ messageId: 'msg-1',
      run: { channelId: 'chan-1', sessionId: 'session-1' }, residentId: BUILDER.id }, undefined)
  })

  it('escalates the selected run and names the inbox that received it', async () => {
    const { scripted } = openRunAction(en['action.escalate'])
    const dialog = screen.getByRole('dialog', { name: en['run.escalateTitle'] })
    fireEvent.click(within(dialog).getByRole('button', { name: en['action.escalate'] }))
    expect((await screen.findByRole('status')).textContent).toBe(en['run.escalated'].replace('{name}', 'Lead'))
    expect(scripted.escalate).toHaveBeenCalledExactlyOnceWith({ messageId: 'msg-1',
      run: { channelId: 'chan-1', sessionId: 'session-1' } }, undefined)
  })

  it('shows a refused escalation inside its open confirmation', async () => {
    openRunAction(en['action.escalate'], port({ escalate: async () => rejected('no-channel-supervisor') }))
    const dialog = screen.getByRole('dialog', { name: en['run.escalateTitle'] })
    fireEvent.click(within(dialog).getByRole('button', { name: en['action.escalate'] }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe(en['reject.no-channel-supervisor'])
  })
})

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('reassign', () => {
  it('opens a panel with the channel\'s residents, focuses the owner field, and keeps Confirm off until one is chosen', () => {
    setup()
    fireEvent.click(button(en['action.reassign']))
    const select = screen.getByLabelText(en['action.reassign.owner']) as HTMLSelectElement
    expect(document.activeElement).toBe(select)
    expect(Array.from(select.options).map(option => option.textContent)).toEqual([en['action.reassign.pick'], 'Analyst', 'Builder'])
    expect((button(en['action.confirm']) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'res-builder' } })
    expect((button(en['action.confirm']) as HTMLButtonElement).disabled).toBe(false)
  })

  it('reports an assigned task, then reloads and closes the panel', async () => {
    const scripted = port({ reassign: () => Promise.resolve(ok({ taskId: 'task-9', taskWrite: 'assigned' as const })) })
    const { onChanged } = setup({ port: scripted })
    fireEvent.click(button(en['action.reassign']))
    fireEvent.change(screen.getByLabelText(en['action.reassign.owner']), { target: { value: 'res-builder' } })
    fireEvent.click(button(en['action.confirm']))
    const status = await screen.findByRole('status')
    expect(status.textContent).toBe(en['result.reassign.assigned'].replace('{name}', 'Builder').replace('{id}', 'task-9'))
    expect(scripted.reassign).toHaveBeenCalledWith({ messageId: 'msg-1', residentId: 'res-builder' })
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText(en['action.reassign.owner'])).toBeNull()
    expect(document.activeElement).toBe(status)
  })

  it('reports a handoff with no linked task', async () => {
    setup()
    fireEvent.click(button(en['action.reassign']))
    fireEvent.change(screen.getByLabelText(en['action.reassign.owner']), { target: { value: 'res-analyst' } })
    fireEvent.click(button(en['action.confirm']))
    expect((await screen.findByRole('status')).textContent).toBe(en['result.reassign.notLinked'].replace('{name}', 'Analyst'))
  })

  it('shows a partial result as a warning alert with the task, the unknown outcome, and the service detail', async () => {
    const scripted = port({
      reassign: () => Promise.resolve(ok({
        taskId: 'task-9', taskWrite: 'failed' as const, taskError: { code: 'task-write-failed', message: 'owner write unknown' },
      })),
    })
    const { onChanged } = setup({ port: scripted })
    fireEvent.click(button(en['action.reassign']))
    fireEvent.change(screen.getByLabelText(en['action.reassign.owner']), { target: { value: 'res-builder' } })
    fireEvent.click(button(en['action.confirm']))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      en['result.reassign.failed'].replace('{name}', 'Builder').replace('{id}', 'task-9').replace('{detail}', 'owner write unknown'),
    )
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('keeps the panel open and shows the refusal when the call is refused or throws', async () => {
    let calls = 0
    const scripted = port({ reassign: () => ++calls === 1 ? Promise.resolve(rejected('task-owner-seam')) : Promise.reject(new Error('offline')) })
    const { onChanged } = setup({ port: scripted })
    fireEvent.click(button(en['action.reassign']))
    fireEvent.change(screen.getByLabelText(en['action.reassign.owner']), { target: { value: 'res-builder' } })
    fireEvent.click(button(en['action.confirm']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.task-owner-seam'])
    expect(screen.getByLabelText(en['action.reassign.owner'])).toBeTruthy()
    fireEvent.click(button(en['action.confirm']))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
    expect(onChanged).not.toHaveBeenCalled()
    expect((button(en['action.confirm']) as HTMLButtonElement).disabled).toBe(false)
  })

  it('disables the form controls while the call is pending', async () => {
    const pending = deferred<RemoteResult<{ taskWrite: 'not-linked' }>>()
    setup({ port: port({ reassign: () => pending.promise }) })
    fireEvent.click(button(en['action.reassign']))
    fireEvent.change(screen.getByLabelText(en['action.reassign.owner']), { target: { value: 'res-builder' } })
    fireEvent.click(button(en['action.confirm']))
    expect((button(en['action.busy']) as HTMLButtonElement).disabled).toBe(true)
    expect((button(en['action.cancel']) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByLabelText<HTMLSelectElement>(en['action.reassign.owner']).disabled).toBe(true)
    expect((button(en['action.freeze']) as HTMLButtonElement).disabled).toBe(true)
    pending.resolve(ok({ taskWrite: 'not-linked' }))
    await screen.findByRole('status')
  })

  it('ignores a second submit while the first call is still pending', async () => {
    const pending = deferred<RemoteResult<{ taskWrite: 'not-linked' }>>()
    const scripted = port({ reassign: () => pending.promise })
    setup({ port: scripted })
    fireEvent.click(button(en['action.reassign']))
    fireEvent.change(screen.getByLabelText(en['action.reassign.owner']), { target: { value: 'res-builder' } })
    const form = screen.getByLabelText(en['action.reassign.owner']).closest('form') as HTMLFormElement
    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(scripted.reassign).toHaveBeenCalledTimes(1)
    pending.resolve(ok({ taskWrite: 'not-linked' }))
    await screen.findByRole('status')
  })

  it('says so when the channel has no resident to take over', () => {
    const scriptedNone = port()
    setup({ port: scriptedNone, channel: channel({ members: [ME] }) })
    fireEvent.click(button(en['action.reassign']))
    expect(screen.getByText(en['action.reassign.none'])).toBeTruthy()
    expect((button(en['action.confirm']) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.submit(screen.getByText(en['action.reassign.none']).closest('form') as HTMLFormElement)
    expect(scriptedNone.reassign).not.toHaveBeenCalled()
  })

  it('closes on Cancel and on Escape and returns focus to the button that opened it', () => {
    setup()
    const trigger = button(en['action.reassign'])
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button(en['action.cancel']))
    expect(screen.queryByLabelText(en['action.reassign.owner'])).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByLabelText(en['action.reassign.owner']), { key: 'a' })
    expect(screen.getByLabelText(en['action.reassign.owner'])).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText(en['action.reassign.owner']), { key: 'Escape' })
    expect(screen.queryByLabelText(en['action.reassign.owner'])).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('freeze', () => {
  it('needs a reason, sends it trimmed, and reports the frozen thread', async () => {
    const { scripted, onChanged } = setup()
    fireEvent.click(button(en['action.freeze']))
    const reason = screen.getByLabelText(en['action.freeze.reason']) as HTMLInputElement
    expect(document.activeElement).toBe(reason)
    expect((button(en['action.confirm']) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(reason, { target: { value: '  loop suspected ' } })
    fireEvent.submit(reason.closest('form') as HTMLFormElement)
    expect((await screen.findByRole('status')).textContent).toBe(en['result.freeze'])
    expect(scripted.freeze).toHaveBeenCalledWith({ messageId: 'msg-1', reason: 'loop suspected' })
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('shows a bus refusal', async () => {
    setup({ port: port({ freeze: () => Promise.resolve(rejected('freeze-forbidden', 'bus')) }) })
    fireEvent.click(button(en['action.freeze']))
    fireEvent.change(screen.getByLabelText(en['action.freeze.reason']), { target: { value: 'x' } })
    fireEvent.click(button(en['action.confirm']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.freeze-forbidden'])
  })
})

describe('escalate', () => {
  it('explains the action, confirms, and names who received it', async () => {
    const { scripted } = setup()
    fireEvent.click(button(en['action.escalate']))
    expect(screen.getByText(en['action.escalate.help'])).toBeTruthy()
    fireEvent.click(button(en['action.confirm']))
    expect((await screen.findByRole('status')).textContent).toBe(en['result.escalate'].replace('{name}', 'Lead'))
    expect(scripted.escalate).toHaveBeenCalledWith({ messageId: 'msg-1' })
  })

  it('shows a failure and lets the member confirm again', async () => {
    let calls = 0
    const scripted = port({
      escalate: () => Promise.resolve(++calls === 1 ? internal() : ok({ threadId: 't', threadState: 'open' as const, target: 'Lead' })),
    })
    setup({ port: scripted })
    fireEvent.click(button(en['action.escalate']))
    fireEvent.click(button(en['action.confirm']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    fireEvent.click(button(en['action.confirm']))
    expect((await screen.findByRole('status')).textContent).toBe(en['result.escalate'].replace('{name}', 'Lead'))
  })
})

describe('convert to task', () => {
  const plain = () => message({ author: ANALYST })

  it('offers conversion on a message of a convertible channel and reports the created task', async () => {
    const { scripted, onChanged } = setup({ message: plain() })
    expect(screen.queryByRole('button', { name: en['action.reassign'] })).toBeNull()
    fireEvent.click(button(en['action.convert']))
    expect((await screen.findByRole('status')).textContent).toBe(en['result.convert.written'].replace('{id}', 'task-1'))
    expect(scripted.convertToTask).toHaveBeenCalledWith({ messageId: 'msg-1' })
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('says when the message already had a task', async () => {
    setup({ message: plain(), port: port({ convertToTask: () => Promise.resolve(ok({ taskId: 'task-1', backlink: 'existing' as const })) }) })
    fireEvent.click(button(en['action.convert']))
    expect((await screen.findByRole('status')).textContent).toBe(en['result.convert.existing'].replace('{id}', 'task-1'))
  })

  it('warns that a created task lost its link, instead of reporting success', async () => {
    setup({ message: plain(), port: port({ convertToTask: () => Promise.resolve(ok({ taskId: 'task-1', backlink: 'failed' as const })) }) })
    fireEvent.click(button(en['action.convert']))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(en['result.convert.failed'].replace('{id}', 'task-1'))
  })

  it('shows a refusal or a thrown failure and re-enables the button', async () => {
    let calls = 0
    setup({ message: plain(), port: port({ convertToTask: () => ++calls === 1 ? Promise.resolve(rejected('space-mismatch')) : Promise.reject(new Error('offline')) }) })
    fireEvent.click(button(en['action.convert']))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reject.space-mismatch'])
    fireEvent.click(button(en['action.convert']))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
    expect((button(en['action.convert']) as HTMLButtonElement).disabled).toBe(false)
  })

  it('hides conversion when the channel cannot convert or the message already has a task, and then has no actions at all', () => {
    setup({ message: plain(), channel: channel({ canConvert: false }) })
    expect(screen.queryByRole('button', { name: en['action.convert'] })).toBeNull()
    cleanup()
    setup({ message: message({ taskId: 'task-1', refs: [{ kind: 'task', id: 'task-1' }] }) })
    expect(screen.queryByRole('button', { name: en['action.convert'] })).toBeNull()
    expect(screen.getByText(en['card.ref.task'].replace('{id}', 'task-1'))).toBeTruthy()
  })

  it('offers both card actions and conversion on a card message of a convertible channel', () => {
    setup()
    const group = screen.getByRole('group', { name: en['action.group'].replace('{act}', en['card.act.cfp']) })
    expect(within(group).getAllByRole('button').map(node => node.textContent)).toEqual([
      en['action.reassign'], en['action.freeze'], en['action.escalate'],
    ])
    expect(button(en['action.convert'])).toBeTruthy()
  })
})

describe('byline', () => {
  it('labels the viewer\'s own message and a message without edits', () => {
    setup({ message: message({ author: ME }), channel: channel({ canConvert: false }) })
    expect(screen.getByText(en['message.you'])).toBeTruthy()
    expect(screen.queryByText(en['message.edited'])).toBeNull()
    expect(BUILDER.kind).toBe('agent')
  })
})
