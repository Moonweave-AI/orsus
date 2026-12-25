/**
 * Ledger's three computer-use Sessions of the v7 demo: an agent browser tab, this computer, and Ledger's own computer.
 * Each log holds the recorded Tool calls up to an unanswered approval, so the turn stays open.
 * @module scripts/seed-computer-demo
 */

import type { SessionEvent, SessionSeq } from '@moonweaveai/orsus-session'
import { MessageId, ToolCallId } from '@moonweaveai/orsus-llm/brand'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { ApprovalRequestId } from '@moonweaveai/orsus-user-approval'
import type {} from '@moonweaveai/orsus-tools'

/** One recorded computer operation: the Tool, its arguments, and what the step did. */
interface ComputerStep {
  readonly tool: 'browser_navigate' | 'browser_snapshot' | 'browser_click' | 'browser_type' | 'cua'
  readonly args: object
  readonly caption: string
}

/** One seeded computer-use Session. */
export interface ComputerDemoSession {
  readonly id: string
  readonly title: string
  readonly user: string
  readonly say: string
  /** Present when the Agent works on its own computer instead of the Host's world. */
  readonly ownComputer?: true
  readonly steps: readonly ComputerStep[]
  /** The operation waiting for approval, with the consequence shown to the approver. */
  readonly pending: ComputerStep & { readonly consequence: string }
}

const open = (url: string, caption: string): ComputerStep => ({ tool: 'browser_navigate', args: { url }, caption })
const page = (caption: string): ComputerStep => ({ tool: 'browser_snapshot', args: {}, caption })
const press = (selector: string, caption: string): ComputerStep => ({ tool: 'browser_click', args: { selector }, caption })
const fill = (selector: string, text: string, caption: string): ComputerStep => (
  { tool: 'browser_type', args: { selector, text }, caption })
const cua = (method: string, params: object, caption: string): ComputerStep => (
  { tool: 'cua', args: { method, params }, caption })

/** The three Sessions in the order the computer group lists them. */
export const COMPUTER_DEMO_SESSIONS: readonly ComputerDemoSession[] = [
  {
    id: 'product-cu-browser',
    title: 'Request leave for Dec 22–23',
    user: 'Request annual leave for Dec 22–23 in Acme People. Reason: family matters.',
    say: 'I’ll do this in my own browser tab and ask you before submitting.',
    steps: [
      open('https://people.acme.co', 'Open people.acme.co'),
      page('Look at the page · sign-in required'),
      page('Look at the home page'),
      press('#request-time-off', 'Click “Request time off”'),
      press('#leave-type-annual', 'Choose “Annual leave”'),
      fill('#dates', 'Dec 22 – Dec 23', 'Fill in the dates'),
      fill('#reason', 'Family matters', 'Fill in the reason'),
      page('Check the form · 2 working days'),
    ],
    pending: {
      ...press('#submit', 'Click “Submit”'),
      consequence: 'Submits annual leave for Dec 22–23 to HR and asks Sam Chen to approve',
    },
  },
  {
    id: 'product-cu-screen',
    title: 'Export the Q4 deck and email Yuki',
    user: 'Export the Q4 deck as a PDF and send it to Yuki, cc Sam.',
    say: 'I’ll export the deck and draft the email with my own pointer. You can keep working. I’ll wait for your approval before sending.',
    steps: [
      cua('getScreenshot', {}, 'Look at Q4 Review.key'),
      cua('click', { x: 364, y: 284 }, 'Click File › Export To › PDF…'),
      cua('click', { x: 668, y: 758 }, 'Click “Next…”'),
      cua('click', { x: 668, y: 690 }, 'Click “Export”'),
      cua('pressKey', { key: 'Meta+N' }, 'Open Mail and start a new message'),
      cua('setValue', { value: 'yuki@acme.co' }, 'To: Yuki'),
      cua('setValue', { value: 'sam@acme.co' }, 'Cc Sam Chen'),
      cua('typeText', { text: 'Revenue grew 18% in Q4, led by APAC.' }, 'Write the summary and attach the PDF'),
    ],
    pending: {
      ...cua('click', { x: 860, y: 16 }, 'Click “Send”'),
      consequence: 'Sends Q4 Review.pdf to yuki@acme.co, cc sam@acme.co',
    },
  },
  {
    id: 'product-cu-vm',
    title: 'Send Yuki last week’s sign-ups',
    user: 'Pull last week’s sign-ups from the Acme dashboard into a spreadsheet and email it to Yuki.',
    say: 'I’ll do this on my own computer, not yours, and ask before sending.',
    ownComputer: true,
    steps: [
      cua('openUrl', { url: 'https://dash.acme.co' }, 'Open dash.acme.co'),
      cua('getScreenshot', {}, 'Read the weekly sign-ups table'),
      cua('click', { x: 740, y: 250 }, 'Click “Export CSV”'),
      cua('openFile', { path: 'signups.csv' }, 'Open signups.csv in Sheets'),
      cua('typeText', { text: '=SUM(B2:B8)' }, 'Add a total row'),
      cua('getScreenshot', {}, 'Check the total · 1,284'),
      cua('pressKey', { key: 'Control+N' }, 'Start an email to Yuki'),
      cua('typeText', { text: 'Last week had 1,284 sign-ups, 9% more than the week before.' }, 'Write the summary and attach signups.xlsx'),
    ],
    pending: {
      ...cua('click', { x: 120, y: 820 }, 'Click “Send”'),
      consequence: 'Sends signups.xlsx and a summary to yuki@acme.co',
    },
  },
]

/**
 * Identify the call that waits for approval.
 * @param session - the Session's demo script.
 * @returns the id the log and the stored approval share.
 */
export function pendingCallId(session: ComputerDemoSession): ToolCallId {
  return ToolCallId(`${session.id}-call-${session.steps.length + 1}`)
}

/**
 * Build the log of one computer-use Session.
 * @param session - the Session's demo script.
 * @param next - event clock yielding each event's sequence number and time.
 * @returns events from the turn start to the unanswered approval.
 */
export function buildComputerDemoEvents(
  session: ComputerDemoSession,
  next: (elapsedMs?: number) => { seq: SessionSeq; time: number },
): readonly SessionEvent[] {
  const source = { kind: 'model' as const, provider: 'anthropic', model: 'claude-haiku-4-5' }
  const events: SessionEvent[] = []
  events.push({ ...next(), type: 'turn/start', data: { turn: 1 } })
  events.push({
    ...next(), type: 'user/message', surfaceOp: 'append',
    data: { id: MessageId(`${session.id}-user`), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: session.user }] },
  })
  events.push({ ...next(), type: 'session/title', data: { title: session.title, messageSeqs: [], source: { kind: 'user' } } })
  if (session.ownComputer === true) {
    events.push({
      ...next(), type: 'environment/bound',
      data: {
        environmentId: EnvironmentId('env-ledger'), provider: 'docker', isolation: 'container',
        image: 'ubuntu:24.04', os: 'linux', workspacePath: '/workspace', display: 'available',
        egress: { posture: 'balanced', allow: 0, deny: 0 },
        mode: 'own', source: 'charter', owner: { kind: 'resident', id: 'ledger' },
      },
    })
  }
  const calls = [...session.steps, session.pending]
  for (const [index, step] of calls.entries()) {
    const turn = 1
    const stepNo = index + 1
    const callId = ToolCallId(`${session.id}-call-${stepNo}`)
    const args = JSON.stringify(step.args)
    events.push({ ...next(), type: 'step/start', data: { turn, step: stepNo } })
    if (index === 0) {
      events.push({ ...next(), type: 'request/context', data: { provider: 'anthropic', model: source.model, contextWindow: 200_000 } })
    }
    events.push({
      ...next(), type: 'assistant/message', surfaceOp: 'append',
      data: {
        turn, step: stepNo,
        message: {
          id: MessageId(`${session.id}-a${stepNo}`), role: 'assistant', source,
          content: [
            ...index === 0 ? [{ type: 'text' as const, text: session.say }] : [],
            { type: 'tool-call', id: callId, name: step.tool, arguments: args },
          ],
        },
        stream: [],
        usage: { inputTokens: 38_000, outputTokens: 0 },
      },
    })
    events.push({ ...next(), type: 'tool/call', data: { turn, step: stepNo, callId, name: step.tool, arguments: args } })
    if (step === session.pending) {
      events.push({
        ...next(), type: 'approval/asked',
        data: { id: ApprovalRequestId(`${session.id}-approval`), toolName: step.tool, callId, reason: session.pending.consequence },
      })
      break
    }
    events.push({
      ...next(600), type: 'tool/result', surfaceOp: 'append',
      data: {
        turn, step: stepNo,
        message: {
          id: MessageId(`${session.id}-r${stepNo}`), role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
          content: [{ type: 'text', text: step.caption }],
        },
      },
    })
    events.push({ ...next(), type: 'step/end', data: { turn, step: stepNo } })
  }
  return events
}
