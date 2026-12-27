/**
 * Answers to an agent that works on its own: the question its look put into the Inbox is answered into the same
 * work session, which wakes the agent there.
 * @module @moonweaveai/orsus-experimental-workspace-comms/works-alone-answer
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-session'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** Start of the trigger of such an item; the work session id follows. */
const TRIGGER = 'works-alone:'

/**
 * The work session an item of a working-on-its-own agent came from.
 * @param item - inbox item.
 * @returns the session id, or undefined for any other item.
 */
export function workSessionOf(item: Pick<HumanInboxItem, 'basis'>): SessionId | undefined {
  const trigger = item.basis.trigger
  return trigger?.startsWith(TRIGGER) === true ? trigger.slice(TRIGGER.length) as SessionId : undefined
}

/** The live Agent of a work session that asked, resuming its thread when needed; undefined when the agent lost it. */
async function askingAgent(ctx: Context, item: HumanInboxItem, sessionId: SessionId): Promise<Agent | undefined> {
  if (item.from.kind !== 'agent') return undefined
  let agent = ctx.get('agents')?.get(sessionId)
  if (agent === undefined) {
    const thread = ctx.residents.threads(item.from.resident).find(entry => entry.sessionId === sessionId)
    if (thread === undefined) return undefined
    agent = await ctx.residents.openThread(item.from.resident, thread.topicKey)
  }
  return agent.id === sessionId ? agent : undefined
}

const said = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/**
 * Put a member's answer into the work session that asked, as their message.
 * @param ctx - Host context with the resident registry and the optional live agents.
 * @param item - the answered item.
 * @param sessionId - work session of the item.
 * @param text - what the member wrote.
 * @returns false when the agent no longer has that session, so nothing was sent.
 */
export async function answerWorkSession(ctx: Context, item: HumanInboxItem, sessionId: SessionId, text: string): Promise<boolean> {
  const agent = await askingAgent(ctx, item, sessionId)
  agent?.followup(said(text))
  return agent !== undefined
}

/**
 * Leave word in the work session that the member closed the question without answering. The agent is not woken; it
 * reads this when it next runs. A session that is gone needs no word.
 * @param ctx - Host context with the resident registry and the optional live agents.
 * @param item - the closed item.
 * @param sessionId - work session of the item.
 */
export async function declineWorkSession(ctx: Context, item: HumanInboxItem, sessionId: SessionId): Promise<void> {
  const asked = item.question?.questions[0]?.question ?? item.body
  // The Host has no language setting, so the words follow the question.
  const text = /\p{Script=Han}/u.test(asked)
    ? `不用了，这个问题我不回答：“${asked}”。不要再问同样的问题。`
    : `Not now. I am not answering this: "${asked}". Do not ask the same thing again.`
  const agent = await askingAgent(ctx, item, sessionId)
  agent?.inject(said(text))
}
