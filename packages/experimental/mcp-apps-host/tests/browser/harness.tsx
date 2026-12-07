/** Browser harness: mounts the real app card in a chat page so a hostile app document runs in the real frame. */
import { createRoot } from 'react-dom/client'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import type {} from './harness-types.ts'
import { McpApp, type McpAppActions } from '../../src/client/McpApp.tsx'
import { en } from '../../src/client/locales.ts'

window.harnessCalls = []
window.harnessMessages = []
window.addEventListener('message', (event) => {
  const frame = document.querySelector('iframe')
  window.harnessMessages.push({ fromFrame: frame !== null && event.source === frame.contentWindow, data: event.data })
})

window.mountApp = (html) => {
  const actions: McpAppActions = {
    load: () => Promise.resolve({ server: 'demo', html, frame: { minHeight: 80, initialHeight: 200, maxHeight: 600 }, hostVersion: '9.9.9' }),
    callTool: (_entry, name, args) => {
      window.harnessCalls.push({ name, args })
      return Promise.resolve({ ok: true, result: { content: [{ type: 'text', text: 'ran' }], isError: false } })
    },
  }
  const entry = { seq: 1, callId: ToolCallId('call-1'), uri: 'ui://demo/app', server: 'demo', resultText: 'original result' }
  createRoot(document.getElementById('root')!).render(<McpApp entry={entry} actions={actions} t={makeTranslate(en)} />)
}
