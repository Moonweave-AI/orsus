/** Dialog, sheet, and drawer scrims are one shared token, painted once, with no backdrop filter. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8')

describe('modal scrims', () => {
  it('defines one scrim per theme and points the dialog mask token at it', () => {
    expect(read('ui-theme/src/styles/tokens.css').match(/--dsw-scrim: [^;]+;/g))
      .toEqual(['--dsw-scrim: rgb(0 0 0 / 32%);', '--dsw-scrim: rgb(0 0 0 / 48%);'])
    expect(read('ui-theme/src/styles/design-platform.css')).toContain('--dsw-alias-bg-mask-1: var(--dsw-scrim);')
  })

  it('paints the dialog scrim in one layer', () => {
    expect(read('ui-primitives/src/Modal.module.css').match(/var\(--dsw-(?:scrim|alias-bg-mask-1)\)/g)).toHaveLength(1)
  })

  it.each([
    ['ui-primitives/src/Modal.module.css', 'var(--dsw-modal-scrim, var(--dsw-alias-bg-mask-1))'],
    ['ui-layout/src/client/AppFrame.module.css', 'var(--dsw-scrim)'],
    ['ui-settings-general/src/client/SettingsRoot.module.css', 'var(--dsw-alias-bg-mask-1)'],
  ])('paints %s with the shared token and leaves the page unblurred', (path, token) => {
    const styles = read(path)
    expect(styles).toContain(`background: ${token};`)
    expect(styles).not.toContain('bg-mask-2')
    expect(styles).not.toMatch(/(?<![-\w])backdrop-filter\s*:/)
  })
})
