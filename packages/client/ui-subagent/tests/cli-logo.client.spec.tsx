// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { HARNESS_FAMILIES, type HarnessDescriptor } from '@moonweaveai/orsus-subagent/harness-types'
import { en } from '../src/client/locales.ts'
import { CliLogo } from '../src/client/workers/CliLogo.tsx'
import { cliMentionSource } from '../src/client/workers/mentions.ts'
import { CliReference, cliReferenceRule, followAgentNames } from '../src/client/workers/user-text.tsx'

const agent = (id: string, displayName: string, patch: Partial<HarnessDescriptor> = {}): HarnessDescriptor =>
  ({ id, displayName, installed: true, enabled: true, protocol: 'acp', health: 'ready', ...patch }) as HarnessDescriptor
const agents = [agent('orsus', 'Orsus Native'), agent('gemini-cli', 'Gemini CLI'), agent('codex', 'Codex'), agent('pi', 'Pi')]

afterEach(cleanup)

it.each(HARNESS_FAMILIES.filter(id => id !== 'orsus' && id !== 'acp-custom'))('draws the logo of %s and no letters', (id) => {
  const { container } = render(<CliLogo id={id} dot="ongoing" />)
  expect(container.querySelector(`svg[data-cli-mark="${id}"] path`)).not.toBeNull()
  expect(container.querySelector('[data-state="ongoing"]')).not.toBeNull()
  expect(container.textContent).toBe('')
})

it('finds a CLI name in a sent message as the Host does, with every word of the name', () => {
  const rule = cliReferenceRule(agents)
  const context = { read: () => undefined }
  const text = '@Codex and @gemini cli compare; see @codex/config.toml, a@pi.dev and @Pipeline'
  expect(rule.match(text, 0, context)).toEqual({ id: 'cli-agent', start: 0, end: 6, data: { id: 'codex', name: 'Codex' } })
  expect(rule.match(text, 1, context)).toEqual({ id: 'cli-agent', start: 11, end: 22, data: { id: 'gemini-cli', name: 'Gemini CLI' } })
  expect(rule.match(text, 12, context)).toBeUndefined()
  expect(rule.match('@orsus', 0, context)).toBeUndefined()
  expect(rule.match('no name', 0, context)).toBeUndefined()
  const node = rule.match('ask @gemini', 0, context) as Parameters<typeof CliReference>[0]['node']
  const { container } = render(<CliReference {...{ node, raw: '@gemini' } as Parameters<typeof CliReference>[0]} />)
  expect(container.textContent).toBe('Gemini CLI')
  expect(container.querySelector('svg[data-cli-mark="gemini-cli"]')).not.toBeNull()
})

it('registers again only when a name appears or changes', () => {
  const workers = createSnapshotStore({ agents: agents.slice(0, 1) })
  const removed = vi.fn()
  const register = vi.fn(() => removed)
  const stop = followAgentNames(workers, register)
  workers.set({ agents: [agent('orsus', 'Orsus Native', { health: 'missing' })] })
  expect(register).toHaveBeenCalledTimes(1)
  workers.set({ agents })
  expect(register).toHaveBeenCalledTimes(2)
  expect(removed).toHaveBeenCalledTimes(1)
  stop()
  expect(removed).toHaveBeenCalledTimes(2)
})

it('writes a picked CLI agent as a chip that sends the name the Host reads', async () => {
  let known: readonly HarnessDescriptor[] = agents
  const source = cliMentionSource(() => known, makeTranslate(en))
  const [candidate] = await source.candidates({} as never, { query: 'gem' } as never)
  const pick = { candidate } as Parameters<typeof source.onPick>[0]
  const outcome = source.onPick(pick)
  expect(outcome).toEqual({ insert: {
    source: 'cli-agents', ref: '@Gemini CLI', label: 'Gemini CLI', appearance: 'cli-gemini-cli', clipboardText: '@Gemini CLI',
  } })
  expect(source.codec?.clipboardText('@Gemini CLI')).toBe('@Gemini CLI')
  await expect(source.codec?.serialize('@Gemini CLI', new AbortController().signal)).resolves.toBe('@Gemini CLI')
  known = []
  expect(source.onPick(pick)).toEqual({ text: '@Gemini CLI ' })
})
