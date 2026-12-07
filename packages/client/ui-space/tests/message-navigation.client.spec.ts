// @vitest-environment node
/** Real recorded Session messages retain their exact Chat destinations after projection. */
import { readFile } from 'node:fs/promises'
import { Context } from '@moonweaveai/cordis'
import { expect, it } from 'vitest'
import { scanLog } from '@moonweaveai/cantilune-session-persistence-jsonl/src/format.ts'
import { ConversationNodeAssembler } from '@moonweaveai/cantilune-client-ui-conversation/client'
import { ConversationEventRegistry } from '@moonweaveai/cantilune-client-ui-conversation/src/client/conversation/event-registry.ts'
import { ConversationViewRegistry } from '@moonweaveai/cantilune-client-ui-conversation/src/client/conversation/view-registry.ts'
import { ConversationGroupRegistry } from '@moonweaveai/cantilune-client-ui-conversation/src/client/conversation/group-registry.ts'
import { assistantDefinition } from '@moonweaveai/cantilune-client-ui-chat/src/client/conversation-nodes/assistant.ts'
import { messageDefinition } from '@moonweaveai/cantilune-client-ui-chat/src/client/conversation-nodes/message.ts'
import { turnProcessDefinition } from '@moonweaveai/cantilune-client-ui-chat/src/client/conversation-nodes/turn-process.ts'
import { chatViewDefinition } from '@moonweaveai/cantilune-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import { processGroupDefinition } from '@moonweaveai/cantilune-client-ui-chat/src/client/conversation-nodes/process-groups.ts'
import { findMessageNode } from '@moonweaveai/cantilune-client-ui-chat/src/client/navigation.ts'
import type { ChatSnapshot, ChatNode } from '@moonweaveai/cantilune-client-ui-chat/client'

it('locates the original user message and settled assistant reply from a real recorded discussion', async () => {
  const ctx = new Context()
  try {
    const log = scanLog(await readFile(new URL('../../../api/space-controller/tests/fixtures/recorded-mention/session.jsonl', import.meta.url)))
    const definitions = new ConversationEventRegistry(ctx)
    const views = new ConversationViewRegistry(ctx)
    const groups = new ConversationGroupRegistry(ctx, views)
    definitions.register(messageDefinition)
    definitions.register(assistantDefinition)
    definitions.register(turnProcessDefinition)
    views.register(chatViewDefinition)
    groups.register(processGroupDefinition)
    const assembler = new ConversationNodeAssembler(definitions, views, groups)
    assembler.replaceWindow(log.events.map(event => ({ type: 'event', event })), false)
    assembler.activateTarget('chat')
    const snapshot = assembler.snapshot('chat') as ChatSnapshot
    const user = log.events.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    const assistant = log.events.find(event => event.type === 'assistant/message')
    if (user === undefined || assistant === undefined) throw new Error('The recorded discussion must contain both messages')
    expect(findMessageNode(snapshot.nodes.values(), user.seq)?.kind).toBe('user')
    const answer = findMessageNode(snapshot.nodes.values(), assistant.seq)
    expect(answer?.kind).toBe('assistant-step')
    if (answer?.kind !== 'assistant-step') throw new Error('The recorded reply must produce an assistant step')
    expect((answer as ChatNode<'assistant-step'>).data.finalNode?.seq).toBe(assistant.seq)
    const earlier = log.events.find(event => event.type === 'permission/preset')
    if (earlier === undefined) throw new Error('The real recording must contain its initial permission setup')
    expect(findMessageNode(snapshot.nodes.values(), earlier.seq)).toBeUndefined()
  } finally { await ctx.fiber.dispose() }
})
