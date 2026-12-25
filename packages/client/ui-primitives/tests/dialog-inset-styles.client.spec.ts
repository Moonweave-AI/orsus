import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

it('gives the split dialog the same inline inset as the plain dialog, and 14px on narrow windows', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../src/Dialog.module.css'), 'utf8')
  expect(css).toContain('.splitHeader, .splitBody, .splitFooter { padding-inline: var(--dsw-inset-dialog); }')
  expect(css.indexOf('.splitBody, .splitFooter { padding-inline: 14px; }'))
    .toBeGreaterThan(css.indexOf('var(--dsw-inset-dialog); }'))
})
