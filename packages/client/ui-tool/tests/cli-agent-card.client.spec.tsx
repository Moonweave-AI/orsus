// @vitest-environment jsdom
/** The card of a call that hands a task to a coding agent of another vendor. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { zh } from '@moonweaveai/orsus-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import type { ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'
import { useDisclosure } from '@moonweaveai/orsus-client-ui-chat/src/client/chat/use-disclosure.ts'
import { GenericToolCard, type GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'

afterEach(cleanup)

const t = ((key: string, values: Record<string, string> = {}) =>
  ((zh as Record<string, string>)[key] ?? key).replaceAll(/\{(\w+)\}/gu, (_whole, name: string) => values[name] ?? '')) as GenericToolCardProps['t']

function card(toolName: string, text: string, isError: boolean): HTMLElement {
  const argsRaw = '{"description":"Check the build","prompt":"Check it"}'
  const block: ToolResultNode = {
    kind: 'tool-result', seq: 1, time: 1_000, callId: 'c1', name: toolName, args: PartialArguments.fromText(argsRaw),
    call: { name: toolName, argsRaw }, callTime: 500, content: [{ type: 'text', text }], isError, subCalls: [],
  }
  return render(
    <GenericToolCard callId="c1" toolName={toolName} phase="result" block={block} t={t}
      openFile={() => {}} loadImage={() => Promise.reject(new Error('unused'))}
      useDisclosure={useDisclosure} inspect={undefined} />,
  ).container
}

/** The line of the card; a failed call opens itself, and an open row shows an arrow in place of its icon. */
const line = (shown: HTMLElement): HTMLElement => shown.querySelector<HTMLElement>('[data-disclosure-row]')!

describe('card of a coding agent call', () => {
  it('says in words why the agent failed, and names it with its own mark once folded', () => {
    const recorded = 'subagent-codex: Product subagent failure (product: Codex; stage: initialize; category: too-old)'
    const shown = card('subagent_codex', recorded, true)
    expect(line(shown).textContent).toContain('Codex 的版本太旧')
    expect(line(shown).textContent).not.toContain('Product subagent failure')
    expect(shown.textContent).toContain(recorded)
    fireEvent.click(line(shown))
    expect(line(shown).querySelector('[data-cli-mark="codex"]')).not.toBeNull()
  })

  it('keeps a text the agent wrote itself', () => {
    expect(line(card('subagent_claude_code', 'My own words', true)).textContent).toContain('My own words')
  })

  it('marks a finished call and names the agent beside its task', () => {
    const shown = card('subagent_claude_code', 'Done', false)
    expect(line(shown).querySelector('[data-cli-mark="claude-code"]')).not.toBeNull()
    expect(line(shown).textContent).toContain('Claude Code · ')
  })
})
