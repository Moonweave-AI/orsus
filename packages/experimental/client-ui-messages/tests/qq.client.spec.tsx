// @vitest-environment jsdom
/** Credentials remain outside revision-fenced configuration and are cleared after failed writes. */
import type { NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QQSection } from '../src/client/QQSection.tsx'
import { en, zh } from '../src/client/locales.ts'
import { invalidQQ, newQQ, qqValue } from '../src/client/qq-form.ts'
import { edits, readDraft } from '../src/client/form.ts'
const epoch = '00000000-0000-4000-8000-000000000002' as NativeMessageEpoch
afterEach(cleanup)
it('rejects missing account grants, colliding ports, and unbounded history pages before saving', () => {
  const draft = { ...newQQ(), account: '10001' }
  expect(invalidQQ(draft, ['10001'])).toEqual([])
  expect(invalidQQ(draft, [])).toContain('account')
  expect(invalidQQ({ ...draft, api_port: draft.web_port }, ['10001'])).toContain('api_port')
  expect(invalidQQ({ ...draft, history_pages: '1001' }, ['10001'])).toContain('history_pages')
  const form = readDraft({ supervision: { checkIntervalMs: 5000, retryIntervalMs: 5000 }, home: '/private/messages', accountIds: ['10001'], conversationIds: [], native: { executable: '/private/message-service', sha256: 'a'.repeat(64), timeoutMs: 10000, maxInflight: 4, stopTimeoutMs: 10000 } })
  const operations = edits({ ...form, qq: draft })
  expect(operations.find(op => op.path[0] === 'qqProvider')?.value).toEqual(qqValue(draft))
  expect(JSON.stringify(operations)).not.toContain('token')
})
it('masks credentials, clears a failed write, and does not treat process startup as message acceptance', async () => {
  const authorize = vi.fn().mockRejectedValue(new Error('synthetic secret must not be displayed'))
  const run = vi.fn(async () => {})
  render(<QQSection epoch={epoch} value={{ ...newQQ(), account: '10001' }} accounts={['10001']} disabled={false} ready health={{ state: 'running', online: false, authorization: 'idle' }} edit={() => {}} actions={{ run, authorize }} t={key => en[key]} />)
  const input = screen.getByLabelText(en.qqToken)
  expect(input).toHaveProperty('type', 'password')
  fireEvent.change(input, { target: { value: 'synthetic-token' } })
  fireEvent.click(screen.getByRole('button', { name: en.qqAuthorize }))
  await screen.findByText(en.qqFailed)
  expect(input).toHaveProperty('value', '')
  expect(screen.queryByText('synthetic secret must not be displayed')).toBeNull()
  expect(screen.queryByText(en.qqTokenStored)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['qqAction.start'] }))
  await waitFor(() => { expect(run).toHaveBeenCalledWith('10001', epoch, 'start') })
  expect(screen.getByText(en['qqState.running'], { exact: false })).toBeTruthy()
})
it('keeps user-facing copy free of token or mixed English provider/profile jargon and resets overridden QQ fields', () => {
  for (const val of Object.values(en)) expect(val).not.toMatch(/\btoken\b/iu)
  for (const val of Object.values(zh)) {
    expect(val).not.toMatch(/\btoken\b/iu)
    expect(val).not.toMatch(/\b(?:provider|profile)\b/iu)
  }
  const accepted = { ...newQQ(), account: '10001', web_port: '6099' }
  const edited = { ...accepted, web_port: '7099' }
  const edit = vi.fn()
  render(
    <QQSection
      epoch={epoch}
      value={edited}
      accounts={['10001']}
      disabled={false}
      ready
      health={undefined}
      edit={edit}
      actions={{ run: async () => {}, authorize: async () => {} }}
      t={key => en[key]}
      {...({ accepted } as Record<string, unknown>)}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: en.reset }))
  expect(edit).toHaveBeenCalledWith({ ...edited, web_port: '6099' })
})
