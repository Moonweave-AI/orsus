/** Mount the standalone floating screen-bar React renderer inside `orsus-app://screen-bar/`. */
import '@moonweaveai/orsus-client-ui-theme/src/styles/tokens.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/base.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/design-platform.css'
import '@moonweaveai/orsus-client-ui-theme/src/styles/scrollbar.css'
import { mountScreenBarApp } from '@moonweaveai/orsus-client-ui-screen-bar/src/client/bar-entry.tsx'

const palette = window.matchMedia('(prefers-color-scheme: dark)')
const syncPalette = (): void => {
  document.documentElement.toggleAttribute('data-ds-dark-theme', palette.matches)
  document.body.toggleAttribute('data-ds-dark-theme', palette.matches)
}
syncPalette()
palette.addEventListener('change', syncPalette)

const container = document.getElementById('root')
if (container === null) throw new Error('desktop screen-bar: missing React root')
const unmount = mountScreenBarApp(container)
window.addEventListener('pagehide', () => {
  palette.removeEventListener('change', syncPalette)
  unmount()
}, { once: true })
