/** The browser entrypoint of ui-plugin-manager is inert and exports PANEL_ID. */
import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply, inject, PANEL_ID } from '../src/client/index.ts'

describe('ui-plugin-manager browser stub', () => {
  it('exports the customize panel id and an inert apply', () => {
    expect(PANEL_ID).toBe('customize')
    expect(inject).toEqual([])
    expect(() => { apply(new Context()) }).not.toThrow()
  })
})
