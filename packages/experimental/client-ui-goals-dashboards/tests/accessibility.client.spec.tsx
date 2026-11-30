// @vitest-environment jsdom
/** Keyboard, labels, and long-list behavior of the Goals page. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from '@testing-library/react'
import {
  DEFAULT_LONG_LIST_THRESHOLD, GoalsDashboardsConfigError, longAttribute, resolveLongListThreshold,
} from '../src/client/long-list.ts'

afterEach(cleanup)

const sheet = (file: string) => readFileSync(resolve(import.meta.dirname, '../src', file), 'utf8')

describe('long-list threshold', () => {
  it('defaults, accepts positive integers, and marks only longer lists', () => {
    expect(resolveLongListThreshold(undefined)).toBe(DEFAULT_LONG_LIST_THRESHOLD)
    expect(resolveLongListThreshold(7)).toBe(7)
    expect(longAttribute(8, 7)).toBe('true')
    expect(longAttribute(7, 7)).toBeUndefined()
  })

  it.each([0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects %s with a typed error', (value) => {
    expect(() => resolveLongListThreshold(value)).toThrow(GoalsDashboardsConfigError)
  })

  it('names the error class', () => {
    expect(new GoalsDashboardsConfigError('x').name).toBe('GoalsDashboardsConfigError')
  })
})

describe('stylesheets', () => {
  it('skip off-screen layout for long lists and adapt on narrow screens', () => {
    const goals = sheet('goals/Goals.module.css')
    expect(goals).toContain('content-visibility: auto')
    expect(goals).toMatch(/@(?:container|media) \(max-width/)
  })
})
