/** Member appearance without a document or matchMedia (node run of the client tree). */
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import { stubConfigForm } from '@moonweaveai/cantilune-client-test-runtime'
import { ThemeRuntime, type ThemeSettings } from '@moonweaveai/cantilune-client-ui-theme/client'
import { DEFAULT_APPEARANCE } from '../src/member-appearance.ts'

describe('ThemeRuntime member appearance outside a browser', () => {
  it('applies preferences without touching the document', () => {
    const theme = new ThemeRuntime(new Context(), stubConfigForm<ThemeSettings>().scope)
    theme.applyMember({ ...DEFAULT_APPEARANCE, mode: 'dark' }, [])
    expect(theme.getTheme().preference).toBe('dark')
  })
})
