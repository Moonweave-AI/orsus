import { describe, expect, it } from 'vitest'
import { packName } from '../src/index.ts'
import suite from '../src/suite.ts'

describe('the life pack', () => {
  it('names itself and declares an evaluation suite with its thresholds and tasks', async () => {
    expect(packName).toBe('life')
    expect(suite).toMatchObject({ id: 'pack-life', thresholds: { minPassRate: 1 } })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBeGreaterThan(0)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeGreaterThanOrEqual(0)
  })
})
