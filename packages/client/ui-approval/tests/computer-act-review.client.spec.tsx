// @vitest-environment jsdom
/** DK-6 end-of-turn computerAct review card tests: intents, crop fallback, untrusted recipients, keyboard, I'll do it, and viewer lock. */
import { Context } from '@moonweaveai/cordis'
import { createScope, scopeOf } from '@moonweaveai/orsus-api-session-controller/client'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApprovalPanel } from '../src/client/ApprovalPanel.tsx'
import { ComputerActReviewCard } from '../src/client/ComputerActReviewCard.tsx'
import {
  PendingApproval,
  type ApprovalComposerProps,
  type ComputerActApprovalPayload,
  type ComputerActDeclaredIntent,
  type ComputerActTakeControlDetail,
} from '../src/client/contract/slots.ts'
import { apply } from '../src/client/index.ts'
import { en, zh, type ApprovalKey } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SID = 'session-cua-1' as SessionId

function makeTranslator(dict: Record<ApprovalKey, string>): ApprovalComposerProps['t'] {
  return ((key: ApprovalKey, params?: Record<string, string | number>) =>
    dict[key].replace(/\{(\w+)\}/gu, (_, name: string) => String(params?.[name] ?? ''))) as ApprovalComposerProps['t']
}

function makePayload(over?: Partial<ComputerActApprovalPayload>): ComputerActApprovalPayload {
  return {
    app: { name: 'Mail', bundleId: 'com.apple.mail', processName: 'Mail' },
    targetLabel: 'Send',
    action: 'click',
    declaredIntent: 'send',
    cropAttachmentId: 'att-crop-1',
    targetBounds: { x: 420, y: 128, width: 84, height: 32 },
    whatGoesOut: {
      summary: 'Send quarterly report PDF to Yuki and Sam.',
      recipients: ['yuki@acme.example', 'sam@acme.example'],
      fileName: 'q4-report.pdf',
      recipientFromUntrustedPage: false,
    },
    ...over,
  }
}

function makePanelProps(
  pending: PendingApproval,
  overrides: Partial<ApprovalComposerProps> = {},
  dict: Record<ApprovalKey, string> = en,
): ApprovalComposerProps {
  return {
    matched: pending,
    usePendingApprovals: (select: (list: readonly PendingApproval[]) => unknown) => select([pending]),
    renderSlot: vi.fn(() => null),
    resolveReason: reason => reason.en,
    t: makeTranslator(dict),
    ...overrides,
  } as ApprovalComposerProps
}

describe('the agent an approval names', () => {
  it('is the one of the request, then the one of its conversation', () => {
    const requesterOf = () => ({ id: 'agent-scout', name: 'Scout' })
    const { rerender } = render(<ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'shell' }), { requesterOf })} />)
    expect(screen.getByText('Scout')).toBeTruthy()

    rerender(<ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'shell', actorName: 'Ledger' }), { requesterOf })} />)
    expect(screen.getByText('Ledger')).toBeTruthy()
    expect(screen.queryByText('Scout')).toBeNull()
  })
})

describe('DK-6 computerAct review card in ApprovalPanel', () => {
  it('renders app identity, action, declared intent badge, zoomed crop image, and What goes out details', async () => {
    const payload = makePayload()
    const pending = new PendingApproval(SID, {
      requestId: 'req-cua-1',
      toolName: 'cua',
      capability: 'cua',
      actorName: 'Ledger',
      agentId: 'agent-ledger',
      callId: 'call-cua-1' as ToolCallId,
      computerAct: payload,
    })
    const loadCropImage = vi.fn(async () => 'blob:https://orsus.local/crop-1')
    render(<ApprovalPanel {...makePanelProps(pending, { loadCropImage })} />)

    expect(screen.getByText('Ledger')).toBeTruthy()
    expect(screen.getByText('com.apple.mail')).toBeTruthy()
    expect(screen.getByText('Click in Mail')).toBeTruthy()
    expect(screen.getByText('Send', { selector: '[data-computer-act-intent]' })).toBeTruthy()
    expect(screen.getByText('What goes out')).toBeTruthy()
    expect(screen.getByText('Agent summary')).toBeTruthy()
    expect(screen.getByText('Send quarterly report PDF to Yuki and Sam.')).toBeTruthy()
    expect(screen.getByText('yuki@acme.example')).toBeTruthy()
    expect(screen.getByText('sam@acme.example')).toBeTruthy()
    expect(screen.getByText('q4-report.pdf')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    // Sensitive computerAct steps never offer standing "Allow for session" / "Always allow" buttons.
    expect(screen.queryByRole('button', { name: 'Allow for session' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull()

    await waitFor(() => {
      const img = screen.getByRole('img', { name: 'Zoomed crop of "Send" in Mail' })
      expect(img.getAttribute('src')).toBe('blob:https://orsus.local/crop-1')
    })
    expect(loadCropImage).toHaveBeenCalledWith(SID, 'att-crop-1')
  })

  it.each([
    ['typeText', '在 chrome 中输入文字'],
    ['click', '在 chrome 中点击一处'],
    ['a-later-verb', '在 chrome 中操作一步'],
  ])('names the step %s in plain words and shows an app name once', (action, headline) => {
    const pending = new PendingApproval(SID, {
      requestId: 'req-cua-words', toolName: 'cua',
      computerAct: makePayload({ action, app: { name: 'chrome', processName: 'chrome' } }),
    })
    render(<ApprovalPanel {...makePanelProps(pending, {}, zh)} />)
    expect(screen.getByRole('heading', { name: headline })).toBeTruthy()
    expect(screen.queryByText(action)).toBeNull()
    expect(screen.getAllByText('chrome')).toHaveLength(1)
  })

  it.each<[Exclude<ComputerActDeclaredIntent, 'none'>, string, string]>([
    ['send', 'Send', '发送'],
    ['delete', 'Delete', '删除'],
    ['purchase', 'Purchase', '付款'],
    ['pay', 'Purchase', '付款'],
    ['publish', 'Publish', '发布'],
    ['submit', 'Submit', '提交'],
    ['install', 'Install', '安装'],
    ['permission', 'Permission', '授权'],
  ])('renders declared intent badge %s in EN (%s) and ZH (%s)', (declaredIntent, enLabel, zhLabel) => {
    const payload = makePayload({ declaredIntent })
    const enView = render(
      <ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'cua', computerAct: payload }), {}, en)} />,
    )
    expect(enView.container.querySelector(`[data-computer-act-intent="${declaredIntent}"]`)?.textContent).toBe(enLabel)
    enView.unmount()

    const zhView = render(
      <ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'cua', computerAct: payload }), {}, zh)} />,
    )
    expect(zhView.container.querySelector(`[data-computer-act-intent="${declaredIntent}"]`)?.textContent).toBe(zhLabel)
    zhView.unmount()
  })

  it('shows prominent warning alert when recipientFromUntrustedPage is true', () => {
    const payload = makePayload({
      whatGoesOut: {
        summary: 'Forward invoice to attacker@untrusted.example',
        recipients: ['attacker@untrusted.example'],
        recipientFromUntrustedPage: true,
      },
    })
    const pending = new PendingApproval(SID, { toolName: 'cua', computerAct: payload })
    render(<ApprovalPanel {...makePanelProps(pending)} />)

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Recipient from untrusted page')
    expect(alert.textContent).toContain('did not come from your request')
    expect(document.querySelector('[data-computer-act-card]')?.getAttribute('data-untrusted')).toBe('true')
  })

  it('falls back gracefully when crop attachment is absent, fails to load, or triggers img onError', async () => {
    const { cropAttachmentId: _omitted, ...withoutCrop } = makePayload()
    const v1 = render(
      <ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'cua', computerAct: withoutCrop }))} />,
    )
    expect(v1.container.querySelector('[data-computer-act-crop-fallback]')?.textContent).toContain('Target crop preview unavailable')
    expect(v1.container.querySelector('[data-computer-act-crop-fallback]')?.textContent).toContain('84×32')
    v1.unmount()

    const failingLoader = vi.fn(async () => Promise.reject(new Error('attachment missing')))
    const v2 = render(
      <ApprovalPanel
        {...makePanelProps(new PendingApproval(SID, { toolName: 'cua', computerAct: makePayload() }), {
          loadCropImage: failingLoader,
        })}
      />,
    )
    await waitFor(() => {
      expect(v2.container.querySelector('[data-computer-act-crop-fallback]')?.textContent).toContain('Target crop preview unavailable')
    })
    v2.unmount()

    const inlinePayload = makePayload({ cropAttachmentId: 'data:image/png;base64,AAAA' })
    const v3 = render(
      <ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'cua', computerAct: inlinePayload }))} />,
    )
    const img = screen.getByRole('img', { name: 'Zoomed crop of "Send" in Mail' })
    fireEvent.error(img)
    expect(v3.container.querySelector('[data-computer-act-crop-fallback]')).not.toBeNull()
  })

  it('approves with Cmd+Enter, denies with D, and NEVER approves or denies on Escape', async () => {
    const first = new PendingApproval(SID, { toolName: 'cua', computerAct: makePayload() })
    const v1 = render(<ApprovalPanel {...makePanelProps(first)} />)
    const dialog1 = screen.getByRole('alertdialog')
    dialog1.focus()

    fireEvent.keyDown(dialog1, { key: 'Escape', code: 'Escape' })
    expect(first.answerable).toBe(true)

    fireEvent.keyDown(dialog1, { key: 'Enter', code: 'Enter', metaKey: true })
    await expect(first.result).resolves.toBe('allowed-once')
    v1.unmount()

    const second = new PendingApproval(SID, { toolName: 'cua', computerAct: makePayload() })
    render(<ApprovalPanel {...makePanelProps(second)} />)
    const dialog2 = screen.getByRole('alertdialog')
    dialog2.focus()

    fireEvent.keyDown(dialog2, { key: 'Escape', code: 'Escape' })
    expect(second.answerable).toBe(true)

    fireEvent.keyDown(dialog2, { key: 'd', code: 'KeyD' })
    await expect(second.result).resolves.toBe('rejected')
  })

  it('denies agent execution and hands control to the person when clicking "I\'ll do it"', async () => {
    const pending = new PendingApproval(SID, { toolName: 'cua', computerAct: makePayload() })
    const onTakeControl = vi.fn()
    render(<ApprovalPanel {...makePanelProps(pending, { onTakeControl })} />)

    fireEvent.click(screen.getByRole('button', { name: "I'll do it" }))
    await expect(pending.result).resolves.toBe('rejected')
    expect(pending.handedOffToPerson).toBe(true)
    expect(onTakeControl).toHaveBeenCalledExactlyOnceWith(pending)
  })

  it('renders locked read-only state for non-approver viewers and blocks clicks and keyboard shortcuts', () => {
    const pending = new PendingApproval(SID, {
      toolName: 'cua',
      computerAct: makePayload(),
      locked: true,
    })
    render(<ApprovalPanel {...makePanelProps(pending)} />)

    const lockedNotice = screen.getByRole('status')
    expect(lockedNotice.textContent).toContain('Only an approver can decide this step')
    expect(screen.queryByRole('button', { name: /Allow/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Deny/ })).toBeNull()
    expect(screen.queryByRole('button', { name: "I'll do it" })).toBeNull()

    const dialog = screen.getByRole('alertdialog')
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', metaKey: true })
    fireEvent.keyDown(dialog, { key: 'Enter', code: 'Enter', ctrlKey: true })
    fireEvent.keyDown(dialog, { key: 'd', code: 'KeyD' })
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(pending.answerable).toBe(true)
  })

  it('also respects injected canApprove returning false and standalone ComputerActReviewCard keyboard/lock rules', () => {
    const pending = new PendingApproval(SID, { toolName: 'cua', computerAct: makePayload() })
    const v1 = render(<ApprovalPanel {...makePanelProps(pending, { canApprove: () => false })} />)
    expect(screen.getByRole('status').textContent).toContain('Only an approver can decide this step')
    expect(pending.answerable).toBe(true)
    v1.unmount()

    const onAllow = vi.fn()
    const onDeny = vi.fn()
    const onDoItMyself = vi.fn()
    const v2 = render(
      <ComputerActReviewCard
        sessionId={SID}
        payload={makePayload()}
        actorName="Ledger"
        t={makeTranslator(en)}
        onAllow={onAllow}
        onDeny={onDeny}
        onDoItMyself={onDoItMyself}
      />,
    )
    const card = v2.container.querySelector<HTMLElement>('[data-computer-act-card]')!
    fireEvent.keyDown(card, { key: 'Enter', code: 'Enter', metaKey: true })
    expect(onAllow).not.toHaveBeenCalled()
    card.focus()
    fireEvent.keyDown(card, { key: 'Escape', code: 'Escape' })
    expect(onAllow).not.toHaveBeenCalled()
    expect(onDeny).not.toHaveBeenCalled()
    expect(onDoItMyself).not.toHaveBeenCalled()

    fireEvent.keyDown(card, { key: 'Enter', code: 'Enter', metaKey: true })
    expect(onAllow).toHaveBeenCalledOnce()
    fireEvent.keyDown(card, { key: 'D', code: 'KeyD' })
    expect(onDeny).toHaveBeenCalledOnce()
  })

  it('forwards computerAct through the plugin waterfall and dispatches take-control events on handoff', async () => {
    const ctx = new Context()
    let listener: ((this: Context, req: Record<string, unknown>, next: () => Promise<'unavailable'>) => Promise<unknown>) | undefined
    let composerInject: (() => ApprovalComposerProps) | undefined
    const pendingList: PendingApproval[] = []
    const pauseForTakeover = vi.fn()
    const openEnv = vi.fn(async () => {})
    const imageUrl = vi.fn(async () => 'blob:https://orsus.local/from-conversation')

    ctx.provide('remote', {
      $on: (_event: string, cb: typeof listener) => { listener = cb; return () => {} },
    } as never)
    ctx.provide('shortcuts', { registerFixed: () => () => {}, describeBinding: () => ({ keys: ['⌘', '↵'] }) } as never)
    ctx.provide('sessions', { scopeOf } as never)
    ctx.provide('uiSession', {
      registerPendingInteraction: () => (value: PendingApproval) => {
        pendingList.push(value)
        return () => {}
      },
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, mount: () => () => void) => {
        const dispose = ctx.effect(() => mount())
        return () => { void dispose() }
      },
      register: (options: { name: string; inject?: () => ApprovalComposerProps }) => {
        if (options.name === 'conversation.composer') composerInject = options.inject
        return () => {}
      },
    } as never)
    ctx.provide('locale', {
      register: () => () => {},
      bind: () => (key: string) => key,
      resolveText: (r: { en: string }) => r.en,
    } as never)
    ctx.provide('uiConversation' as never, { imageUrl } as never)
    ctx.provide('screenSessionEntry' as never, { pauseForTakeover } as never)
    ctx.provide('environmentViewTab' as never, { open: openEnv } as never)

    await ctx.plugin({ apply }).await()
    const scope = createScope(ctx, SID)
    await scope.fiber.await()

    const payload = makePayload()
    const decisionPromise = listener!.call(scope.ctx, {
      requestId: 'req-9',
      toolName: 'cua',
      computerAct: payload,
    }, () => Promise.resolve('unavailable'))
    const pending = pendingList[0]!
    expect(pending.computerAct).toEqual(payload)

    const injected = composerInject!()
    const cropUrl = await injected.loadCropImage!(SID, 'att-crop-1')
    expect(cropUrl).toBe('blob:https://orsus.local/from-conversation')
    expect(imageUrl).toHaveBeenCalledOnce()

    const received: ComputerActTakeControlDetail[] = []
    const onEvent = (event: Event): void => {
      received.push((event as CustomEvent<ComputerActTakeControlDetail>).detail)
    }
    window.addEventListener('orsus:computer-act:take-control', onEvent)
    try {
      await pending.handOffToPerson()
      await injected.onTakeControl!(pending)
      await expect(decisionPromise).resolves.toBe('rejected')
      expect(pauseForTakeover).toHaveBeenCalledWith(SID)
      expect(openEnv).toHaveBeenCalledWith({ sessionId: SID })
      expect(received).toEqual([{ sessionId: SID, requestId: 'req-9', computerAct: payload }])
    } finally {
      window.removeEventListener('orsus:computer-act:take-control', onEvent)
      await scope.fiber.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe('approval keys in a second window', () => {
  it.each(['computerAct', 'plain'])('answers a %s request from the window that holds the card', async (kind) => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const other = frame.contentDocument!
    const pending = new PendingApproval(SID, { toolName: 'cua', ...(kind === 'plain' ? {} : { computerAct: makePayload() }) })
    const answer = vi.spyOn(pending, 'answer').mockResolvedValue(undefined)
    const view = render(<ApprovalPanel {...makePanelProps(pending)} />, {
      container: other.body.appendChild(other.createElement('div')),
    })
    const button = view.container.querySelector('button')!
    button.focus()
    expect(other.activeElement).toBe(button)
    fireEvent.keyDown(button, { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(answer).toHaveBeenCalled() })
    view.unmount()
    frame.remove()
  })
})

it('takes focus from the composer it replaces in a second window', () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const other = frame.contentDocument!
  const composer = other.body.appendChild(other.createElement('div'))
  composer.setAttribute('data-chain-overlay-fallback', 'conversation.composer')
  const input = composer.appendChild(other.createElement('textarea'))
  input.focus()
  const view = render(<ApprovalPanel {...makePanelProps(new PendingApproval(SID, { toolName: 'bash' }))} />, {
    container: other.body.appendChild(other.createElement('div')),
  })
  expect(other.activeElement).not.toBe(input)
  expect(view.container.contains(other.activeElement)).toBe(true)
  view.unmount()
  frame.remove()
})
