// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ModelSwitchRow } from '../src/client/chat/ModelSwitchRow.tsx'
import { zh } from '../src/client/locale.ts'

afterEach(cleanup)

it('says which model was selected, with the agent mark and the listed name the slots supply', () => {
  const View = ModelSwitchRow as never as React.ComponentType<Record<string, unknown>>
  const node = { data: { provider: 'p', model: 'sonnet' } }
  const fallback = render(<View node={node} t={makeTranslate(zh)}
    renderSlot={(_key: string, _owner: unknown, opts?: { fallback?: string }) => opts?.fallback ?? null} />)
  expect(fallback.container.textContent).toBe('你把模型切换为 sonnet，从下一轮起生效')
  fallback.unmount()
  const filled = render(<View node={node} t={makeTranslate(zh)} renderSlot={(key: string) =>
    key === 'conversation.chat.model-name' ? 'Sonnet 5.6' : <i>A</i>} />)
  expect(filled.container.textContent).toBe('A你把模型切换为 Sonnet 5.6，从下一轮起生效')
})
