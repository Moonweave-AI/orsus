/** Applies lab prefs (theme, accent, density, language) to a document, following LAB-ARCH contracts. */
import { shared, type Prefs } from '../shared.ts'

export function applyPrefs(doc: Document, p: Prefs): void {
  const dark = p.theme === 'dark' || (p.theme === 'system' && doc.defaultView?.matchMedia('(prefers-color-scheme: dark)').matches === true)
  doc.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (dark) doc.body.setAttribute('data-ds-dark-theme', ''); else doc.body.removeAttribute('data-ds-dark-theme')
  doc.body.dataset.accent = p.accent
  doc.documentElement.dataset.density = p.density
  doc.documentElement.lang = p.lang === 'zh' ? 'zh-CN' : 'en'
}
/** Keep `doc` in sync with prefs (and the OS scheme for `system`). Returns a disposer. */
export function bindPrefs(doc: Document): () => void {
  const run = () => { applyPrefs(doc, shared.prefs.state) }
  run()
  const off = shared.prefs.subscribe(run)
  const mq = doc.defaultView?.matchMedia('(prefers-color-scheme: dark)')
  mq?.addEventListener('change', run)
  return () => { off(); mq?.removeEventListener('change', run) }
}
