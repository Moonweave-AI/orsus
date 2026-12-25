import { describe, expect, it } from 'vitest'
import { cardExcerpt } from '../src/client/excerpt.ts'

describe('card excerpt', () => {
  it('shows plain words without marks or a repeat of the title', () => {
    expect(cardExcerpt('## Weekly sync - [x] Confirm the [owner](#/x)', 'Weekly sync · Nov 30')).toBe('Confirm the owner')
    expect(cardExcerpt('Launch checklist See the **file**', 'Launch checklist')).toBe('See the file')
    expect(cardExcerpt('Meeting notes from Tuesday', 'Meeting notes')).toBe('Meeting notes from Tuesday')
    expect(cardExcerpt('# Finance', 'Finance')).toBe('')
  })
})
