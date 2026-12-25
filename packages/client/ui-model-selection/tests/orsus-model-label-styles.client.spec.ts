/**
 * OrsusModelLabel.module.css as CSS text. jsdom has no layout, so these read the declarations that let a width-capped
 * model trigger truncate the release name while the 1017 badge stays whole.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/OrsusModelLabel.module.css', import.meta.url)), 'utf8')
const declarationText = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

function declarations(selector: string): string[] {
  const rule = new RegExp(`(?:^|\\})\\s*${selector.replace(/[.[\]():*+^$\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(declarationText)
  if (rule === null) throw new Error(`OrsusModelLabel.module.css has no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('OrsusModelLabel.module.css truncation', () => {
  it('bounds the label by its container', () => {
    expect(declarations('.label')).toEqual(expect.arrayContaining(['display: inline-flex', 'min-width: 0', 'max-width: 100%']))
  })

  it('ellipsizes the name before the badge', () => {
    expect(declarations('.name')).toEqual(expect.arrayContaining(['min-width: 0', 'overflow: hidden', 'text-overflow: ellipsis']))
    expect(declarations('.badge')).toEqual(['flex: none'])
  })
})
