/** In-memory connector account for tool and service tests. */

import type {
  CalendarEvent, ConnectorAccount, ConnectorKind, EventInput, EventResponse, MailDraft, MailDraftInput, MailMessage, MailSummary,
  PushRequest, PushResponse,
} from '../src/index.ts'

/** Account double recording every provider call. */
export class FakeAccount implements ConnectorAccount {
  readonly calls: string[] = []
  readonly drafts = new Map<string, MailDraft>()
  readonly events = new Map<string, CalendarEvent>()
  started = 0
  disposed = 0
  startFailure: Error | undefined
  pushFailure: Error | undefined
  pushResponse: PushResponse = { status: 202 }
  pushes: PushRequest[] = []

  constructor(readonly instance: string, readonly kind: ConnectorKind = 'google') {
    this.events.set('ev-1', {
      id: 'ev-1', title: 'Planning', start: '2026-12-04T09:00:00Z', end: '2026-12-04T10:00:00Z', location: 'Room 4',
      description: 'Agenda', organizer: 'boss@example.com', attendees: ['owner@example.com'], response: 'needs-action',
    })
    this.events.set('ev-2', {
      id: 'ev-2', title: 'Focus', start: '2026-12-04T11:00:00Z', end: '2026-12-04T12:00:00Z', location: '',
      description: '', organizer: '', attendees: [], response: 'needs-action',
    })
  }

  async start(): Promise<void> {
    this.started += 1
    if (this.startFailure !== undefined) throw this.startFailure
  }

  async dispose(): Promise<void> { this.disposed += 1 }

  async handlePush(request: PushRequest): Promise<PushResponse> {
    this.pushes.push(request)
    if (this.pushFailure !== undefined) throw this.pushFailure
    return this.pushResponse
  }

  async searchMail(query: string, limit: number): Promise<readonly MailSummary[]> {
    this.calls.push(`searchMail:${query}:${limit}`)
    return [{ id: 'm-1', from: 'ann@example.com', subject: 'Quarterly plan', snippet: 'Draft attached', date: '2026-12-03T10:05:00Z' }]
  }

  async readMail(id: string): Promise<MailMessage> {
    this.calls.push(`readMail:${id}`)
    return { id, from: 'ann@example.com', subject: 'Quarterly plan', snippet: 's', date: '2026-12-03T10:05:00Z', to: ['owner@example.com'], cc: [], body: 'Hello' }
  }

  async createDraft(draft: MailDraftInput): Promise<string> {
    this.calls.push('createDraft')
    this.drafts.set('d-1', { id: 'd-1', to: draft.to, cc: draft.cc, subject: draft.subject, body: draft.body })
    return 'd-1'
  }

  async readDraft(id: string): Promise<MailDraft> {
    const draft = this.drafts.get(id)
    if (draft === undefined) throw new Error('no draft')
    return draft
  }

  async sendDraft(id: string): Promise<void> { this.calls.push(`sendDraft:${id}`) }

  async searchEvents(query: string, limit: number): Promise<readonly CalendarEvent[]> {
    this.calls.push(`searchEvents:${query}:${limit}`)
    return [...this.events.values()]
  }

  async readEvent(id: string): Promise<CalendarEvent> {
    const event = this.events.get(id)
    if (event === undefined) throw new Error('no event')
    return event
  }

  async createEvent(event: EventInput): Promise<string> {
    this.calls.push(`createEvent:${event.title}`)
    return 'ev-new'
  }

  async respondToEvent(id: string, response: EventResponse): Promise<void> { this.calls.push(`respond:${id}:${response}`) }
}
