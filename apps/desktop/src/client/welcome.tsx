/** Mount the local React renderer before Electron reveals the welcome window. */
// tokens.css owns every `--dsw-*` color and its dark rebind; design-platform.css only aliases them to `--dsx-*`.
// Without it the aliases resolve to nothing and the window shows the native material under default-colored text.
import '@moonweaveai/orsus-client-ui-theme/src/styles/tokens.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/base.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/design-platform.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/scrollbar.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/gradient-shadow-text.css'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Welcome } from './WelcomePage.tsx'
import type { WelcomeApi } from '../welcome-api.ts'

declare global {
  interface Window {
    orsusWelcome: WelcomeApi
  }
}

const palette = window.matchMedia('(prefers-color-scheme: dark)')
const syncPalette = (): void => {
  document.documentElement.toggleAttribute('data-ds-dark-theme', palette.matches)
  document.body.toggleAttribute('data-ds-dark-theme', palette.matches)
}
syncPalette()
palette.addEventListener('change', syncPalette)
window.addEventListener('pagehide', () => { palette.removeEventListener('change', syncPalette) }, { once: true })

const container = document.getElementById('root')
if (container === null) throw new Error('desktop welcome: missing React root')
const root = createRoot(container)
flushSync(() => { root.render(<Welcome api={window.orsusWelcome} />) })
window.addEventListener('pagehide', () => { root.unmount() }, { once: true })
