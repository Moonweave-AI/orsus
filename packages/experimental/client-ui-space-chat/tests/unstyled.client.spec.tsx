// @vitest-environment jsdom
/** NewMessage and the run sheet still render when the style sheet defines none of their classes. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { NewMessage } from '../src/chat/NewMessage.tsx'
import { Thread } from '../src/chat/Thread.tsx'
import { en } from '../src/chat/locales.ts'
import { ANALYST, VIEWER, channel, list, message, ok, port, timeline } from './support.client.ts'

vi.mock('../src/chat/SpaceChat.module.css', () => ({ default: {} }))

afterEach(cleanup)

it('renders the sheet without class names', () => {
  render(<NewMessage list={list()} port={port()} t={makeTranslate(en)} onClose={vi.fn()} onCreated={vi.fn()} onOpenDirect={vi.fn()} />)
  expect(screen.getByRole('dialog', { name: en['new.title'] })).toBeTruthy()
})

it('opens a run sheet without a run sheet class', async () => {
  const run = { sessionId: 'sess', resident: ANALYST, canApprove: false }
  const scripted = port({ getTimeline: () => Promise.resolve(ok(timeline({ messages: [message({ runs: [run] })] }))) })
  render(<Thread channel={channel()} list={list()} onChannelChanged={vi.fn()} onListChanged={vi.fn()} onStates={vi.fn()}
    viewerId={VIEWER} port={scripted} t={makeTranslate(en)} onBack={vi.fn()} refresh={0} membersOpen={false} onMembers={vi.fn()}
    draft="" draftItems={[]} onDraftItems={vi.fn()} replyTo={undefined} onReply={vi.fn()} onDraft={vi.fn()} deliveries={{}}
    onDeliveries={vi.fn()} onDismiss={vi.fn()} onChannelRead={vi.fn()} accessSignal={undefined} longListThreshold={100}
    renderRun={owner => <p>{owner.region} region</p>} agentStepPollMs={4000} />)
  fireEvent.click(await screen.findByRole('button', { name: en['run.open'] }))
  expect(await screen.findByText('full region')).toBeTruthy()
})
