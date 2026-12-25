/** CSS checks for the completed-turn footer's content spacing. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/chat/${name}`, import.meta.url)), 'utf8')

describe('completed-turn spacing', () => {
  it('combines the flow and footer offsets around turn-tail content', () => {
    const flow = read('ChatView.module.css')
    expect(flow).toMatch(/margin-top:\s*var\(--dsw-chat-flow-gap, 7px\)/)
    // A Turn and an input keep a wider gap, and a named agent's rows align under its name.
    const inputSpacing = new RegExp(
      /\[data-chat-flow-kind="turn-process"\], \[data-chat-flow-kind="user"\], \[data-chat-flow-kind="steering"\]/.source
      + /[\s\S]*?\{\s*--dsw-chat-flow-gap:\s*18px;/.source,
    )
    expect(flow).toMatch(inputSpacing)
    expect(flow).toMatch(/--dsw-agent-indent:\s*40px/)
    const tail = read('TurnTailNodeView.module.css')
    expect(tail).toMatch(/\.root\s*\{[^}]*gap:\s*7px/s)
    const actions = read('MessageIconActions.module.css')
    expect(actions).toMatch(/\.actions\s*\{[^}]*height:\s*calc\(20px \+ var\(--dsw-content-font-delta\)\)/s)
    expect(actions).toMatch(/\.actions\s*\{[^}]*margin-block:\s*-4px -8px/s)
  })
})
