// @vitest-environment jsdom
/** The turn tail renders one card per app received before the closing reply and nothing otherwise. */
import { createElement } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { McpAppsTail, type McpAppsInjected } from '../src/client/McpAppsTail.tsx'
import type { McpAppActions } from '../src/client/McpApp.tsx'
import { en } from '../src/client/locales.ts'
import type { McpAppEntry } from '../src/client/node.ts'
import { appView } from './frame.client.ts'

afterEach(cleanup)

const entry = (seq: number, uri: string): McpAppEntry => ({ seq, callId: ToolCallId(`call-${seq}`), uri, server: 'demo', resultText: undefined })

function tail(apps: McpAppEntry[] | undefined, closing = 10) {
  const load = vi.fn(async () => appView('<p>doc</p>'))
  const actions: McpAppActions = { load, callTool: vi.fn() }
  const actionsFor = vi.fn<McpAppsInjected['actionsFor']>(() => actions)
  const props = {
    sessionId: SessionId('s1'), seq: closing, t: makeTranslate(en), actionsFor,
    turn: { data: { get: () => apps === undefined ? undefined : { apps } } },
  }
  return { view: render(createElement(McpAppsTail, props as never)), actionsFor, load }
}

it('renders nothing when the turn received no apps or only later ones', () => {
  expect(tail(undefined).view.container.innerHTML).toBe('')
  expect(tail([entry(12, 'ui://demo/late')]).view.container.innerHTML).toBe('')
})

it('renders each earlier app once, bound to the viewed Session', async () => {
  const { view, actionsFor, load } = tail([entry(2, 'ui://demo/a'), entry(3, 'ui://demo/b'), entry(11, 'ui://demo/c')])
  await waitFor(() => { expect(view.container.querySelectorAll('iframe')).toHaveLength(2) })
  expect([...view.container.querySelectorAll('[data-mcp-app]')].map(node => node.getAttribute('data-mcp-app'))).toEqual(['ui://demo/a', 'ui://demo/b'])
  expect(actionsFor).toHaveBeenCalledWith('s1')
  expect(load).toHaveBeenCalledTimes(2)
})
