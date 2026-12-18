/** Load the desktop HTML as text in Node, matching the Worker's text module. */
import { readFileSync } from 'node:fs'

export function load(url, context, next) {
  if (url !== new URL('../../../apps/desktop/renderer/auth-return.html', import.meta.url).href) return next(url, context)
  const source = 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8'))
  return { format: 'module', source, shortCircuit: true }
}
