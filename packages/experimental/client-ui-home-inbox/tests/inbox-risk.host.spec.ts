import { classifyApproval } from '@moonweaveai/dsh-client-ui-approval/client'
import { describe, expect, it } from 'vitest'
import { autonomyCall, describeApproval, inboxRisk, plainCall, plainKey, toolRisk } from '../src/inbox/risk.ts'

const TOOLS = [
  'bash', 'pwsh', 'exec_command', 'write_stdin', 'run_code', 'terminal_open', 'terminal_write', 'write', 'edit', 'apply_patch',
  'web_fetch', 'web_search', 'read', 'grep', 'custom_tool', 'delete_all', 'push',
]

describe('inbox risk', () => {
  it.each(TOOLS)('rates %s as the session approval card does', (tool) => {
    expect(toolRisk(tool)).toBe(classifyApproval(tool).risk)
    expect(inboxRisk({ kind: 'approval', toolCall: { toolName: tool } })).toBe(classifyApproval(tool).risk)
  })

  it('rates an autonomy draft by the tool in its text, never lower than the session card', () => {
    const draft = {
      kind: 'draft', title: 'Draft: bash', trigger: 'session resident-1',
      body: 'bash (write-domain) at autonomy level 1\nArguments: {"command":"echo probe"}',
    }
    expect(inboxRisk(draft)).toBe('high')
    expect(inboxRisk({ ...draft, title: 'Draft: read', body: draft.body.replace('bash', 'read') })).toBe('low')
  })

  it('rates items without a tool by kind', () => {
    expect(inboxRisk({ kind: 'requisition' })).toBe('medium')
    expect(inboxRisk({ kind: 'proposal' })).toBe('low')
  })
})

describe('autonomy text', () => {
  const body = 'bash (write-domain) at autonomy level 1\nThe turn carried untrusted input.\nArguments: {"command":"echo pro'

  it('reads a draft, its untrusted flag, session, and cut-off arguments', () => {
    const call = autonomyCall({ kind: 'draft', title: 'Draft: bash', body, trigger: 'session resident-1' })
    expect(call).toMatchObject({ state: 'draft', toolName: 'bash', untrusted: true, session: 'resident-1' })
    expect(plainCall(call!)).toEqual({ kind: 'generic' })
  })

  it('reads the command from complete leading fields of cut-off arguments', () => {
    expect(plainCall({ toolName: 'bash', arguments: '{"command":"echo a\\"b","timeout":12' })).toEqual({ kind: 'command', target: 'echo a"b' })
  })

  it('describes a report as already run and ignores other items', () => {
    const plain = describeApproval({ kind: 'brief', title: 'Ran: web_fetch', body: 'web_fetch (read-domain) at autonomy level 2\nArguments: {"url":"https://x.test"}' })
    expect(plain).toMatchObject({ ran: true, autonomy: true, call: { kind: 'fetch', target: 'https://x.test' } })
    expect(plainKey(plain!)).toBe('ran.fetch')
    expect(autonomyCall({ kind: 'draft', title: 'Draft: bash', body: 'unrelated' })).toBeUndefined()
    expect(autonomyCall({ kind: 'mention', title: 'Draft: bash', body })).toBeUndefined()
    expect(describeApproval({ kind: 'mention', title: 'Hi', body: '' })).toBeUndefined()
  })

  it('describes a stored tool call without marking it autonomy', () => {
    const plain = describeApproval({ kind: 'approval', toolCall: { toolName: 'edit', arguments: '{"path":"a.ts"}' } })
    expect(plain).toEqual({ call: { kind: 'write', target: 'a.ts' }, toolName: 'edit', arguments: '{"path":"a.ts"}' })
    expect(plainKey(plain!)).toBe('write')
  })

  it('reads a draft without arguments, session, or untrusted input, and with a trigger that is not a session', () => {
    const draft = { kind: 'draft', title: 'Draft: edit', body: 'edit (write-domain) at autonomy level 1' }
    expect(autonomyCall({ ...draft, trigger: 'schedule nightly' })).toEqual({ state: 'draft', toolName: 'edit', untrusted: false })
    expect(describeApproval({ ...draft, trigger: 'session s-1' })).toEqual({
      call: { kind: 'generic' }, toolName: 'edit', autonomy: true, session: 's-1',
    })
    expect(describeApproval(draft)).toEqual({ call: { kind: 'generic' }, toolName: 'edit', autonomy: true })
    expect(autonomyCall({ kind: 'brief', title: 'Ran: edit', body: draft.body })).toMatchObject({ state: 'ran' })
    expect(autonomyCall({ kind: 'draft', title: 'Ran: edit', body: draft.body })).toBeUndefined()
    expect(autonomyCall({ ...draft, body: `${draft.body}\nArguments: ` })).toEqual({ state: 'draft', toolName: 'edit', untrusted: false })
  })

  it('treats a missing title and body as no tool', () => {
    expect(inboxRisk({ kind: 'draft' })).toBe('low')
    expect(describeApproval({ kind: 'draft' })).toBeUndefined()
    expect(describeApproval({ kind: 'approval', toolCall: { toolName: 'x' } })).toEqual({ call: { kind: 'generic' }, toolName: 'x' })
  })
})
