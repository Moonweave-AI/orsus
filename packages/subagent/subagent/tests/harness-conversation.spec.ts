import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { cliMentions, personText } from '../src/harness-conversation.ts'
import { createStreamJsonReader, type HarnessStreamEvent } from '../src/harness-stream-json.ts'
import type { HarnessDescriptor } from '../src/harness-types.ts'

const agent = (id: string, displayName: string) => ({ id, displayName }) as HarnessDescriptor
const agents = [agent('claude-code', 'Claude Code'), agent('codex', 'Codex')]

describe('CLI mentions', () => {
  it('reads names and aliases, and leaves paths and addresses alone', () => {
    const found = cliMentions('@Claude Code @codex 整理税率规则', agents)
    expect(found.named.map(item => item.id)).toEqual(['claude-code', 'codex'])
    expect(found.rest).toBe('整理税率规则')
    expect(cliMentions('@claude fix it', agents).named).toHaveLength(1)
    expect(cliMentions('see @codex/config.toml, @codex.md, @codex-based and a@codex.dev', agents).named).toHaveLength(0)
  })

  it('reads a name that ends a sentence', () => {
    expect(cliMentions('Please ask @Codex. Then wait.', agents).named.map(item => item.id)).toEqual(['codex'])
    expect(cliMentions('ask @Claude Code.', agents).named.map(item => item.id)).toEqual(['claude-code'])
  })

  it('reads the name of a command whose id every object inherits', () => {
    expect(cliMentions('@Builder go', [agent('constructor', 'Builder')]).named).toHaveLength(1)
  })

  it('takes the words of a person only, including a verified chat message', () => {
    const chat = (author: string, trust: string) => createUserMessage({
      content: [{ type: 'text', text: `[CHAT MESSAGE]\ncontent_json: ${JSON.stringify('@Codex 看一下')}` }],
      source: { kind: 'chat', messageId: 'm1', channelId: 'c', author, trust } as never,
    })
    expect(personText(chat('human:li', 'verified'))).toEqual({ text: '@Codex 看一下', chatMessageId: 'm1', channelId: 'c' })
    expect(personText(chat('agent:r1', 'internal'))).toBeUndefined()
    expect(personText(chat('human:li', 'untrusted'))).toBeUndefined()
  })
})

describe('streamed JSON', () => {
  it('turns lines split across chunks into session, thinking, tool and text events', () => {
    const events: HarnessStreamEvent[] = []
    const reader = createStreamJsonReader((event) => { events.push(event) })
    const lines = [
      { type: 'system', session_id: 's1' },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'look' }, { type: 'tool_use', id: 'a', name: 'Grep', input: { q: 1 } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: '4' }] } },
      { type: 'result', result: 'done' },
    ].map(line => `${JSON.stringify(line)}\r\n`).join('')
    reader.push(`\uFEFF${lines.slice(0, 25)}`)
    reader.push(lines.slice(25))
    reader.end()
    expect(events.map(event => event.kind)).toEqual(['session', 'thinking', 'tool-call', 'tool-call'])
    expect(reader.text()).toBe('done')
  })
})
