/** Unit tests for scripts/verify-entity-surface-coverage.ts proving rejection of raw sessionId JSX leaks. */

import { describe, expect, it } from 'vitest'
import { checkRawSessionIdJsx } from './verify-entity-surface-coverage.ts'

describe('verify-entity-surface-coverage', () => {
  it('rejects bare {link.sessionId} / {run.sessionId} JSX text and accepts <EntityChip kind="session" id={...} />', () => {
    const bad = '<span>{link.sessionId}</span><button>{run.sessionId}</button>'
    const violations = checkRawSessionIdJsx(bad, 'Thread.tsx')
    expect(violations).toHaveLength(2)
    expect(violations.every(v => v.rule === 'raw-session-id-jsx')).toBe(true)

    const good = '<EntityChip kind="session" id={link.sessionId} size="sm" />'
    expect(checkRawSessionIdJsx(good, 'Thread.tsx')).toEqual([])
  })
})
