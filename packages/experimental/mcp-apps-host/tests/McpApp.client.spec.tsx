// @vitest-environment jsdom
/** An app card loads its document, runs it in the locked frame, and tears the channel down with the card. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { McpApp, type McpAppActions } from '../src/client/McpApp.tsx'
import { en } from '../src/client/locales.ts'
import type { McpAppEntry } from '../src/client/node.ts'
import { APP_CSP, WRAPPER_CSP } from '../src/client/sandbox.ts'
import { appView, settle } from './frame.client.ts'

afterEach(cleanup)

const entry: McpAppEntry = { seq: 4, callId: ToolCallId('call-1'), uri: 'ui://demo/app', server: 'demo', resultText: 'original result' }

function fixture(overrides: Partial<McpAppActions> = {}) {
  const load = vi.fn(async () => appView('<p>hello app</p>'))
  const callTool = vi.fn(async () => ({ ok: true as const, result: { content: [], isError: false } }))
  const actions: McpAppActions = { load, callTool, ...overrides }
  const view = render(<McpApp entry={entry} actions={actions} t={makeTranslate(en)} />)
  return { actions, callTool, view, frame: () => view.container.querySelector('iframe') }
}

it('renders the document in a frame without same-origin access, popups, or top navigation', async () => {
  const { view, frame } = fixture()
  await waitFor(() => { expect(frame()).not.toBeNull() })
  const iframe = frame()!
  expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
  expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(iframe.getAttribute('src')).toBeNull()
  expect(iframe.getAttribute('srcdoc')).toContain(WRAPPER_CSP)
  expect(iframe.getAttribute('srcdoc')).toContain(APP_CSP)
  expect(iframe.getAttribute('srcdoc')).toContain('&lt;p&gt;hello app&lt;/p&gt;')
  expect(iframe.getAttribute('title')).toBe('Interactive app from demo')
  expect(view.getByText('App from demo')).toBeTruthy()
})

it('shows a loading status, then a retryable failure that reloads', async () => {
  const load = vi.fn<McpAppActions['load']>().mockRejectedValueOnce(new Error('gone')).mockResolvedValue(appView('<p>ok</p>'))
  const { view, frame } = fixture({ load })
  expect(view.getByRole('status').textContent).toBe('Loading app')
  await view.findByText('The app could not be loaded.')
  expect(frame()).toBeNull()
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  await waitFor(() => { expect(frame()).not.toBeNull() })
  expect(load).toHaveBeenCalledTimes(2)
})

it('runs the handshake, forwards tool calls under the entry, and delivers the original result', async () => {
  const { callTool, frame } = fixture()
  await waitFor(() => { expect(frame()).not.toBeNull() })
  const win = frame()!.contentWindow as Window
  const posted = vi.spyOn(win, 'postMessage')
  const send = (data: unknown): void => { window.dispatchEvent(new MessageEvent('message', { data, origin: 'null', source: win })) }
  send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
  send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mcp__demo__echo', arguments: { a: 1 } } })
  await waitFor(() => { expect(posted).toHaveBeenCalledTimes(2) })
  expect(callTool).toHaveBeenCalledWith(entry, 'mcp__demo__echo', { a: 1 }, expect.any(AbortSignal))
  expect(posted.mock.calls[0]![0]).toMatchObject({ method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'original result' }] } })
})

it('delivers an empty result when the call produced no text', async () => {
  const bare = { ...entry, resultText: undefined }
  const actions: McpAppActions = { load: async () => appView('<p/>'), callTool: vi.fn() }
  const view = render(<McpApp entry={bare} actions={actions} t={makeTranslate(en)} />)
  await waitFor(() => { expect(view.container.querySelector('iframe')).not.toBeNull() })
  const win = view.container.querySelector('iframe')!.contentWindow as Window
  const posted = vi.spyOn(win, 'postMessage')
  window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', method: 'ui/notifications/initialized' }, origin: 'null', source: win }))
  expect(posted.mock.calls[0]![0]).toMatchObject({ params: { content: [] } })
})

it('clamps the requested frame height', async () => {
  const { frame } = fixture()
  await waitFor(() => { expect(frame()).not.toBeNull() })
  const win = frame()!.contentWindow as Window
  const resize = (height: number): void => { act(() => { window.dispatchEvent(new MessageEvent('message', {
    data: { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height } }, origin: 'null', source: win,
  })) }) }
  resize(5000)
  expect(frame()!.style.height).toBe('1000px')
  resize(10)
  expect(frame()!.style.height).toBe('80px')
  resize(412.2)
  expect(frame()!.style.height).toBe('413px')
})

it('cancels the load and stops answering the app when the card unmounts', async () => {
  let seen: AbortSignal | undefined
  const never = new Promise<ReturnType<typeof appView>>(() => {})
  const first = fixture({ load: (_entry, signal) => { seen = signal; return never } })
  first.view.unmount()
  expect(seen?.aborted).toBe(true)
  const { callTool, view, frame } = fixture()
  await waitFor(() => { expect(frame()).not.toBeNull() })
  const win = frame()!.contentWindow as Window
  view.unmount()
  window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', method: 'ui/notifications/initialized' }, origin: 'null', source: win }))
  expect(callTool).not.toHaveBeenCalled()
})

it('ignores a document or failure that settles after the card unmounts', async () => {
  const late = Promise.withResolvers<ReturnType<typeof appView>>()
  const failing = Promise.withResolvers<ReturnType<typeof appView>>()
  const done = fixture({ load: () => late.promise })
  done.view.unmount()
  late.resolve(appView('<p>late</p>'))
  const broken = fixture({ load: () => failing.promise })
  broken.view.unmount()
  failing.reject(new Error('late failure'))
  await Promise.resolve()
  expect(document.querySelector('iframe')).toBeNull()
})

it('applies the host frame bounds and reports the host version in the handshake', async () => {
  const load = vi.fn(async () => ({ ...appView('<p/>'), frame: { minHeight: 150, initialHeight: 200, maxHeight: 400 }, hostVersion: '7.8.9' }))
  const { frame } = fixture({ load })
  await waitFor(() => { expect(frame()).not.toBeNull() })
  expect(frame()!.style.height).toBe('200px')
  const win = frame()!.contentWindow as Window
  const posted = vi.spyOn(win, 'postMessage')
  const send = (data: unknown): void => { act(() => { window.dispatchEvent(new MessageEvent('message', { data, origin: 'null', source: win })) }) }
  send({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 9000 } })
  expect(frame()!.style.height).toBe('400px')
  send({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 5 } })
  expect(frame()!.style.height).toBe('150px')
  send({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} })
  await waitFor(() => { expect(posted).toHaveBeenCalled() })
  expect(posted.mock.calls[0]![0]).toMatchObject({ result: { hostInfo: { name: 'cantilune', version: '7.8.9' } } })
})

it('stops the app and drops its channel when the frame loads a second document', async () => {
  const { callTool, view, frame } = fixture()
  await waitFor(() => { expect(frame()).not.toBeNull() })
  const win = frame()!.contentWindow as Window
  // jsdom loads the srcdoc once; that load is counted first and the next one is a navigation.
  await settle()
  fireEvent.load(frame()!)
  expect(frame()).toBeNull()
  expect(view.getByRole('alert').textContent).toContain('The app tried to leave its frame and was stopped.')
  window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', method: 'ui/notifications/initialized' }, origin: 'null', source: win }))
  window.dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }, origin: 'null', source: win }))
  expect(callTool).not.toHaveBeenCalled()
})

it('mounts a fresh frame and handshake after a stopped app is retried', async () => {
  const { callTool, view, frame } = fixture()
  await waitFor(() => { expect(frame()).not.toBeNull() })
  await settle()
  fireEvent.load(frame()!)
  fireEvent.click(view.getByRole('button', { name: 'Retry' }))
  await waitFor(() => { expect(frame()).not.toBeNull() })
  expect(frame()).not.toBeNull()
  const win = frame()!.contentWindow as Window
  const send = (data: unknown): void => { window.dispatchEvent(new MessageEvent('message', { data, origin: 'null', source: win })) }
  send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
  send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mcp__demo__echo', arguments: {} } })
  await waitFor(() => { expect(callTool).toHaveBeenCalledTimes(1) })
})
