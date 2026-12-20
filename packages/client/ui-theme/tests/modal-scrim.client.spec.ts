/** Dialog, sheet, and drawer scrims are the light shared token with no backdrop filter. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8')

describe('modal scrims', () => {
  it('defines one light scrim and points the dialog mask token at it', () => {
    const tokens = read('ui-theme/src/styles/design-platform.css')
    expect(tokens.match(/--dsw-mask-scrim: [^;]+;/g)).toEqual(['--dsw-mask-scrim: rgb(9 9 11 / 18%);'])
    expect(tokens).toContain('--dsw-alias-bg-mask-1: var(--dsw-mask-scrim);')
  })

  it.each([
    ['ui-primitives/src/Modal.module.css', 'var(--dsw-alias-bg-mask-1)'],
    ['ui-layout/src/client/AppFrame.module.css', 'var(--dsw-scrim)'],
    ['ui-settings-general/src/client/SettingsRoot.module.css', 'var(--dsw-alias-bg-mask-1)'],
  ])('paints %s with the shared token and leaves the page unblurred', (path, token) => {
    const styles = read(path)
    expect(styles).toContain(`background: ${token};`)
    expect(styles).not.toContain('bg-mask-2')
    expect(styles).not.toMatch(/(?<![-\w])backdrop-filter\s*:/)
  })
})
