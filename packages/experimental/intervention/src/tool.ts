/**
 * The `notify` model tool: a resident's single way to send a proactive message through the intervention policy.
 * @module @moonweaveai/orsus-experimental-intervention/tool
 */

import type { ResidentCharterService } from '@moonweaveai/orsus-experimental-resident'
import type { PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { InterventionError } from './errors.ts'
import type { InterventionService, NotifyResult } from './types.ts'

/** Name of the tool. */
export const NOTIFY_TOOL_NAME = 'notify'

const text = { type: 'string', required: true } as const
const signal = (what: string) => ({ type: 'number', required: true, description: what }) as const

const PARAMETERS = {
  title: { ...text, description: 'One line the human reads first.' },
  body: { ...text, description: 'The message: what happened, what it means, and what you suggest.' },
  value: signal('0 to 1: how much the human gains from seeing this.'),
  urgency: signal('0 to 1: how soon the message loses its value. 1 means within minutes.'),
  confidence: signal('0 to 1: how sure you are that it is correct and relevant.'),
  evidence: { type: 'array', items: { type: 'string' }, description: 'Links or short citations that support the message.' },
  deadline: { type: 'string', description: 'ISO 8601 instant after which the message is worthless.' },
  audience: { ...text, description: '`owner` for the person you answer to, or the principal id of another member.' },
} as const

const OUTPUT = {
  type: 'object',
  properties: {
    outcome: { type: 'string', required: true, enum: ['delivered', 'digest', 'dropped'] },
    reason: { type: 'string', required: true },
    score: { type: 'number', required: true },
    threshold: { type: 'number', required: true },
    routes: { type: 'array', required: true, items: { type: 'string' } },
    digestAt: { type: 'string' },
  },
  additionalProperties: false,
} as const

function parseDeadline(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const instant = Date.parse(value)
  if (Number.isNaN(instant)) throw new InterventionError(`deadline '${value}' is not an ISO 8601 instant`, 'INTERVENTION_INVALID_SIGNAL')
  return instant
}

function render(_args: unknown, value: unknown): [{ type: 'text'; text: string }] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

function present(result: NotifyResult) {
  return {
    outcome: result.outcome,
    reason: result.reason,
    score: Number(result.score.toFixed(3)),
    threshold: result.threshold,
    routes: [...result.routes],
    ...result.digestAt === undefined ? {} : { digestAt: new Date(result.digestAt).toISOString() },
  }
}

/**
 * Build the `notify` tool over the resident charter service and the intervention service.
 * @param charters - resolves the calling Session to its resident's charter.
 * @param service - the intervention service the tool calls.
 * @returns the tool definition.
 */
export function createNotifyTool(
  charters: Pick<ResidentCharterService, 'charterForSession'>,
  service: Pick<InterventionService, 'notify'>,
): Readonly<ToolDefinition> {
  return defineTool({
    name: NOTIFY_TOOL_NAME,
    description: 'Send the person you answer to, or another member, a message nobody asked for. The policy weighs your value, urgency and confidence against the cost of interrupting them now and their daily budget, then delivers it now, holds it for the next digest, or drops it. Give honest numbers: a low-value or low-confidence message is dropped. Do not retry a held or dropped message; the result says why.',
    parameters: PARAMETERS,
    output: { schema: OUTPUT, render },
    async execute(args, exec: ToolRunContext) {
      if (exec.agent === undefined) throw new InterventionError('notify requires a calling Agent', 'INTERVENTION_NO_OWNER')
      exec.signal.throwIfAborted()
      const charter = charters.charterForSession(exec.agent.session.id)
      const owner = charter.escalation.find(member => member.kind === 'human')
      let human: PrincipalId
      if (args.audience === 'owner') {
        if (owner === undefined) {
          throw new InterventionError('the charter names no human to notify; ask a member to add one to its escalation list', 'INTERVENTION_NO_OWNER')
        }
        human = owner.principal
      } else {
        human = args.audience
      }
      const result = await service.notify({
        resident: charter.residentId,
        human,
        audience: args.audience === 'owner' ? 'owner' : 'member',
        title: args.title,
        body: args.body,
        value: args.value,
        urgency: args.urgency,
        confidence: args.confidence,
        evidence: args.evidence,
        deadline: parseDeadline(args.deadline),
        sourceSessionId: exec.agent.session.id,
      })
      return present(result)
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Notify: ${args.title}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Notification decided' },
  })
}
