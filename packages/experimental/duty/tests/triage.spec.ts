/**
 * Unit tests for the daily resident triage session subsystem (P2-B2).
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { SessionId } from '@moonweaveai/dsh-session'
import type { SessionEvent } from '@moonweaveai/dsh-session'
import type { Agent } from '@moonweaveai/dsh-agent'
import { createUserMessage, type LlmCallConfig, type UserMessage } from '@moonweaveai/dsh-llm'
import { DutyId, ResidentId, TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import {
  parseModelRoute,
  formatTriagePrompt,
  parseTriageOutput,
  extractTriageReply,
  createTriageSessionHandler,
  installTriageModelRoute,
  TriggerEventId,
  type TriggerEvent,
  type TriageCandidate,
} from '../src/index.ts'

describe('Duty Triage Subsystem', () => {
  const residentAlpha = ResidentId('res-alpha')
  const dutyMonitor = DutyId('duty-monitor')
  const eventId1 = TriggerEventId('trig-1')

  let clock: ReturnType<typeof createFakeClock>

  const createSampleEvent = (overrides?: Partial<TriggerEvent>): TriggerEvent => ({
    id: eventId1,
    kind: 'security-alert',
    origin: { source: 'webhook-guard', ref: 'alert-999' },
    trust: 'verified',
    dedupeKey: 'sec-alert-1',
    occurredAt: new Date('2026-11-10T08:30:00.000Z'),
    payload: [{ type: 'text', text: 'Suspicious login detected' }],
    ...overrides,
  })

  beforeEach(() => {
    clock = createFakeClock(new Date('2026-11-10T09:00:00.000Z'))
  })

  describe('parseModelRoute', () => {
    it('splits route with provider and model', () => {
      const parsed = parseModelRoute('anthropic/claude-3-5-haiku-20241022')
      expect(parsed).toEqual({
        provider: 'anthropic',
        model: 'claude-3-5-haiku-20241022',
      })
    })

    it('handles route without provider', () => {
      const parsed = parseModelRoute('fast-haiku')
      expect(parsed).toEqual({
        model: 'fast-haiku',
      })
    })
  })

  describe('formatTriagePrompt', () => {
    it('formats candidate event details into the triage prompt', () => {
      const candidate: TriageCandidate = {
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }
      const prompt = formatTriagePrompt(candidate)
      expect(prompt).toContain('resident agent "res-alpha"')
      expect(prompt).toContain('duty "duty-monitor"')
      expect(prompt).toContain('trig-1')
      expect(prompt).toContain('webhook-guard (alert-999)')
      expect(prompt).toContain('Suspicious login detected')
      expect(prompt).toContain('"act": boolean')
    })

    it('formats candidate without origin ref cleanly', () => {
      const candidate: TriageCandidate = {
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent({ origin: { source: 'schedule-timer' } }),
      }
      const prompt = formatTriagePrompt(candidate)
      expect(prompt).toContain('Source: schedule-timer')
      expect(prompt).not.toContain('undefined')
    })
  })

  describe('parseTriageOutput', () => {
    it('parses valid json object', () => {
      const parsed = parseTriageOutput(JSON.stringify({
        act: true,
        priority: 'urgent',
        topicKey: 'security:urgent',
        reason: 'Immediate containment required',
      }))
      expect(parsed).toEqual({
        act: true,
        priority: 'urgent',
        topicKey: 'security:urgent',
        reason: 'Immediate containment required',
      })
    })

    it('strips markdown code fence with json tag', () => {
      const raw = '```json\n{"act": false, "reason": "False positive"}\n```'
      const parsed = parseTriageOutput(raw)
      expect(parsed).toEqual({
        act: false,
        reason: 'False positive',
      })
    })

    it('strips markdown code fence without language tag', () => {
      const raw = '```\n{"act": true}\n```'
      const parsed = parseTriageOutput(raw)
      expect(parsed).toEqual({
        act: true,
      })
    })

    it('returns null for invalid json text', () => {
      expect(parseTriageOutput('not json')).toBeNull()
    })

    it('returns null when json does not match schema', () => {
      expect(parseTriageOutput('{"act": "not-boolean"}')).toBeNull()
      expect(parseTriageOutput('{"priority": "invalid-level"}')).toBeNull()
    })
  })

  describe('extractTriageReply', () => {
    const dummyUserMsg = createUserMessage({
      source: { kind: 'duty-triage', residentId: residentAlpha, day: '2026-11-10' },
      content: [{ type: 'text', text: 'Prompt' }],
    })

    it('extracts completed assistant reply matching message id and ignores non-text blocks', () => {
      const events: SessionEvent[] = [
        { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
        {
          type: 'user/message',
          seq: 1,
          data: {
            id: dummyUserMsg.id,
            source: { kind: 'duty-triage', residentId: residentAlpha, day: '2026-11-10' },
            message: dummyUserMsg,
          },
        } as unknown as SessionEvent,
        {
          type: 'assistant/message',
          seq: 2,
          data: {
            turn: 1,
            interrupted: false,
            message: {
              content: [
                { type: 'image', media: 'image/png' } as unknown as ContentBlock,
                { type: 'text', text: '{"act": true, "reason": "Relevant alert"}' },
              ],
            },
          },
        } as unknown as SessionEvent,
        {
          type: 'turn/end',
          seq: 3,
          data: { turn: 1, reason: { kind: 'completed' } },
        } as unknown as SessionEvent,
      ]

      const reply = extractTriageReply(events, dummyUserMsg.id)
      expect(reply).toEqual({
        eventSeq: 2,
        text: '{"act": true, "reason": "Relevant alert"}',
      })
    })

    it('returns undefined if turn was interrupted', () => {
      const events: SessionEvent[] = [
        { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
        {
          type: 'user/message',
          seq: 1,
          data: {
            id: dummyUserMsg.id,
            source: { kind: 'duty-triage', residentId: residentAlpha, day: '2026-11-10' },
            message: dummyUserMsg,
          },
        } as unknown as SessionEvent,
        {
          type: 'assistant/message',
          seq: 2,
          data: {
            turn: 1,
            interrupted: true,
            message: { content: [{ type: 'text', text: 'interrupted' }] },
          },
        } as unknown as SessionEvent,
        {
          type: 'turn/end',
          seq: 3,
          data: { turn: 1, reason: { kind: 'completed' } },
        } as unknown as SessionEvent,
      ]

      expect(extractTriageReply(events, dummyUserMsg.id)).toBeUndefined()
    })

    it('returns undefined if turn end reason was not completed', () => {
      const events: SessionEvent[] = [
        { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
        {
          type: 'user/message',
          seq: 1,
          data: {
            id: dummyUserMsg.id,
            source: { kind: 'duty-triage', residentId: residentAlpha, day: '2026-11-10' },
            message: dummyUserMsg,
          },
        } as unknown as SessionEvent,
        {
          type: 'assistant/message',
          seq: 2,
          data: {
            turn: 1,
            interrupted: false,
            message: { content: [{ type: 'text', text: 'stopped' }] },
          },
        } as unknown as SessionEvent,
        {
          type: 'turn/end',
          seq: 3,
          data: { turn: 1, reason: { kind: 'aborted' } },
        } as unknown as SessionEvent,
      ]

      expect(extractTriageReply(events, dummyUserMsg.id)).toBeUndefined()
    })

    it('returns undefined if no matching user message exists', () => {
      const events: SessionEvent[] = [
        { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
        {
          type: 'turn/end',
          seq: 1,
          data: { turn: 1, reason: { kind: 'completed' } },
        } as unknown as SessionEvent,
      ]

      expect(extractTriageReply(events, dummyUserMsg.id)).toBeUndefined()
    })
  })

  describe('createTriageSessionHandler', () => {
    it('opens daily triage thread, submits prompt, and parses positive triage decision', async () => {
      const openedTopics: TopicKey[] = []
      let sentMessage: UserMessage | undefined
      const sessionId = SessionId('sess-triage-1')

      const events: SessionEvent[] = []

      const fakeAgent = {
        id: sessionId,
        followup: (msg: UserMessage) => {
          sentMessage = msg
          events.push(
            { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
            {
              type: 'user/message',
              seq: 1,
              data: {
                id: msg.id,
                source: msg.source,
                message: msg,
              },
            } as unknown as SessionEvent,
            {
              type: 'assistant/message',
              seq: 2,
              data: {
                turn: 1,
                interrupted: false,
                message: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        act: true,
                        priority: 'high',
                        topicKey: 'incident-2026',
                        reason: 'High priority incident',
                      }),
                    },
                  ],
                },
              },
            } as unknown as SessionEvent,
            {
              type: 'turn/end',
              seq: 3,
              data: { turn: 1, reason: { kind: 'completed' } },
            } as unknown as SessionEvent,
          )
        },
        whenIdle: async () => {},
        session: { id: sessionId },
      } as unknown as Agent

      const mockResidents: Partial<ResidentService> = {
        openThread: async (_id, topic) => {
          openedTopics.push(topic)
          return fakeAgent
        },
      }

      const handler = createTriageSessionHandler(mockResidents as ResidentService, {
        clock,
        triageModel: 'anthropic/claude-3-5-haiku-20241022',
        readSessionEvents: async () => events,
      })

      const decisions = await handler([{
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }])

      expect(openedTopics).toEqual([TopicKey('triage:2026-11-10')])
      expect(sentMessage?.source.kind).toBe('duty-triage')
      expect(decisions).toHaveLength(1)
      expect(decisions[0]).toEqual({
        eventId: eventId1,
        act: true,
        dutyId: dutyMonitor,
        priority: 'high',
        topicKey: TopicKey('incident-2026'),
        reason: 'High priority incident',
      })
    })

    it('handles negative triage decision with reason', async () => {
      const sessionId = SessionId('sess-triage-negative')
      const events: SessionEvent[] = []

      const fakeAgent = {
        id: sessionId,
        followup: (msg: UserMessage) => {
          events.push(
            { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
            {
              type: 'user/message',
              seq: 1,
              data: { id: msg.id, source: msg.source, message: msg },
            } as unknown as SessionEvent,
            {
              type: 'assistant/message',
              seq: 2,
              data: {
                turn: 1,
                interrupted: false,
                message: {
                  content: [{ type: 'text', text: '{"act": false, "reason": "Benign routine check"}' }],
                },
              },
            } as unknown as SessionEvent,
            {
              type: 'turn/end',
              seq: 3,
              data: { turn: 1, reason: { kind: 'completed' } },
            } as unknown as SessionEvent,
          )
        },
        whenIdle: async () => {},
        session: { id: sessionId },
      } as unknown as Agent

      const mockResidents: Partial<ResidentService> = {
        openThread: async () => fakeAgent,
      }

      const handler = createTriageSessionHandler(mockResidents as ResidentService, {
        clock,
        readSessionEvents: async () => events,
      })
      const decisions = await handler([{
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }])

      expect(decisions[0]).toEqual({
        eventId: eventId1,
        act: false,
        dutyId: dutyMonitor,
        reason: 'Benign routine check',
      })
    })

    it('returns safe fallback when assistant output is missing or incomplete', async () => {
      const sessionId = SessionId('sess-triage-incomplete')
      const fakeAgent = {
        id: sessionId,
        followup: () => {},
        whenIdle: async () => {},
        session: { id: sessionId },
      } as unknown as Agent

      const mockResidents: Partial<ResidentService> = {
        openThread: async () => fakeAgent,
      }

      const handler = createTriageSessionHandler(mockResidents as ResidentService, {
        clock,
        readSessionEvents: async () => [],
      })
      const decisions = await handler([{
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }])

      expect(decisions[0].act).toBe(false)
      expect(decisions[0].reason).toContain('failed to produce completed output')
    })

    it('returns safe fallback when assistant output cannot be parsed as JSON', async () => {
      const sessionId = SessionId('sess-triage-unparseable')
      const events: SessionEvent[] = []

      const fakeAgent = {
        id: sessionId,
        followup: (msg: UserMessage) => {
          events.push(
            { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
            {
              type: 'user/message',
              seq: 1,
              data: { id: msg.id, source: msg.source, message: msg },
            } as unknown as SessionEvent,
            {
              type: 'assistant/message',
              seq: 2,
              data: {
                turn: 1,
                interrupted: false,
                message: {
                  content: [{ type: 'text', text: 'I am not sure what to do.' }],
                },
              },
            } as unknown as SessionEvent,
            {
              type: 'turn/end',
              seq: 3,
              data: { turn: 1, reason: { kind: 'completed' } },
            } as unknown as SessionEvent,
          )
        },
        whenIdle: async () => {},
        session: { id: sessionId },
      } as unknown as Agent

      const mockResidents: Partial<ResidentService> = {
        openThread: async () => fakeAgent,
      }

      const handler = createTriageSessionHandler(mockResidents as ResidentService, {
        clock,
        readSessionEvents: async () => events,
      })
      const decisions = await handler([{
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }])

      expect(decisions[0].act).toBe(false)
      expect(decisions[0].reason).toContain('could not be parsed as valid JSON')
    })

    it('handles openThread or execution errors safely', async () => {
      const mockResidents: Partial<ResidentService> = {
        openThread: async () => {
          throw new Error('Resident storage closed')
        },
      }

      const handler = createTriageSessionHandler(mockResidents as ResidentService, { clock })
      const decisions = await handler([{
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }])

      expect(decisions[0].act).toBe(false)
      expect(decisions[0].reason).toContain('Resident storage closed')
    })

    it('passes through trigger when readSessionEvents is undefined', async () => {
      const mockResidents: Partial<ResidentService> = {
        openThread: async () => ({
          followup: () => {},
          session: { id: SessionId('sess-no-reader') },
        } as unknown as Agent),
      }
      const handler = createTriageSessionHandler(mockResidents as ResidentService, { clock })
      const decisions = await handler([{
        residentId: residentAlpha,
        dutyId: dutyMonitor,
        event: createSampleEvent(),
      }])
      expect(decisions[0].act).toBe(true)
    })

    it('handles non-Error thrown values and outputs without optional fields', async () => {
      const sessionId = SessionId('sess-triage-minimal')
      const events: SessionEvent[] = []

      const fakeAgent = {
        id: sessionId,
        followup: (msg: UserMessage) => {
          events.push(
            { type: 'turn/start', seq: 0, data: { turn: 1 } } as unknown as SessionEvent,
            {
              type: 'user/message',
              seq: 1,
              data: { id: msg.id, source: msg.source, message: msg },
            } as unknown as SessionEvent,
            {
              type: 'assistant/message',
              seq: 2,
              data: {
                turn: 1,
                interrupted: false,
                message: {
                  content: [{ type: 'text', text: '{"act": true}' }],
                },
              },
            } as unknown as SessionEvent,
            {
              type: 'turn/end',
              seq: 3,
              data: { turn: 1, reason: { kind: 'completed' } },
            } as unknown as SessionEvent,
          )
        },
        whenIdle: async () => {},
        session: { id: sessionId },
      } as unknown as Agent

      let shouldThrowString = true
      const mockResidents: Partial<ResidentService> = {
        openThread: async () => {
          if (shouldThrowString) {
            shouldThrowString = false
            throw 'string rejection'
          }
          return fakeAgent
        },
      }

      const handler = createTriageSessionHandler(mockResidents as ResidentService, {
        clock,
        readSessionEvents: async () => events,
      })
      const decisions = await handler([
        {
          residentId: residentAlpha,
          dutyId: dutyMonitor,
          event: createSampleEvent({ id: TriggerEventId('trig-err') }),
        },
        {
          residentId: residentAlpha,
          dutyId: dutyMonitor,
          event: createSampleEvent({ id: TriggerEventId('trig-minimal') }),
        },
      ])

      expect(decisions[0].act).toBe(false)
      expect(decisions[0].reason).toContain('string rejection')

      expect(decisions[1]).toEqual({
        eventId: TriggerEventId('trig-minimal'),
        act: true,
        dutyId: dutyMonitor,
      })
    })
  })

  describe('installTriageModelRoute', () => {
    it('redirects agent/request call for triage agents and calls next', async () => {
      const ctx = new Context()
      const triageSessionId = SessionId('sess-triage-test')
      const normalSessionId = SessionId('sess-normal-test')

      const isTriage = (s: SessionId) => s === triageSessionId
      const dispose = installTriageModelRoute(ctx, 'anthropic/claude-3-5-haiku-20241022', isTriage)

      const fakeTriageAgent = {
        session: { id: triageSessionId },
      } as unknown as Agent

      const fakeNormalAgent = {
        session: { id: normalSessionId },
      } as unknown as Agent

      const baseConfig: LlmCallConfig = {
        provider: 'openai',
        model: 'gpt-4o',
      }

      const triageResult = await ctx.bail('agent/request', {
        agent: fakeTriageAgent,
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      }, async () => baseConfig)

      expect(triageResult).toEqual({
        provider: 'anthropic',
        model: 'claude-3-5-haiku-20241022',
      })

      const normalResult = await ctx.bail('agent/request', {
        agent: fakeNormalAgent,
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      }, async () => baseConfig)

      expect(normalResult).toEqual(baseConfig)

      dispose()
    })

    it('redirects agent/request call for route without provider', async () => {
      const ctx = new Context()
      const triageSessionId = SessionId('sess-triage-test-2')

      const isTriage = (s: SessionId) => s === triageSessionId
      const dispose = installTriageModelRoute(ctx, 'fast-haiku', isTriage)

      const fakeTriageAgent = {
        session: { id: triageSessionId },
      } as unknown as Agent

      const baseConfig: LlmCallConfig = {
        provider: 'openai',
        model: 'gpt-4o',
      }

      const triageResult = await ctx.bail('agent/request', {
        agent: fakeTriageAgent,
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      }, async () => baseConfig)

      expect(triageResult).toEqual({
        provider: 'openai',
        model: 'fast-haiku',
      })

      dispose()
    })
  })
})
