/** The title fallback for packages and modules whose metadata declares no title. */

import { describe, expect, it } from 'vitest'
import { humanTitle } from '../src/client/presentation.ts'

describe('humanTitle', () => {
  it('drops the harness scope, prefixes, and experimental marker and capitalizes the words', () => {
    expect(humanTitle('@moonweaveai/orsus-experimental-tool-bash')).toBe('Tool Bash')
    expect(humanTitle('@moonweaveai/orsus-client-ui-chat')).toBe('Ui Chat')
    expect(humanTitle('plain-plugin')).toBe('Plain Plugin')
  })

  it('keeps the name of a package under another scope as written', () => {
    expect(humanTitle('@acme/orsus-tool')).toBe('@acme/orsus-tool')
  })

  it('keeps the name when no readable word remains', () => {
    expect(humanTitle('orsus-')).toBe('orsus-')
  })
})
