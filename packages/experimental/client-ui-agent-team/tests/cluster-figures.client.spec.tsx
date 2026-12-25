// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { clusterFigures } from '../src/client/cluster-figures.ts'
import { ClusterFigures } from '../src/client/ClusterFigures.tsx'
import type { OrgRunRecord } from '../src/client/org-swarm-store.ts'
import { en } from '../src/client/locales.ts'

const now = new Date(2026, 11, 24, 15, 0, 0).getTime()
const at = (day: number, hour: number): number => new Date(2026, 11, day, hour, 0, 0).getTime()
const run = (id: string, agent: string, extra: Partial<OrgRunRecord>): OrgRunRecord => ({ id, title: id, agent, status: 'done', ...extra })
const t = ((key: string, args: Record<string, unknown> = {}) =>
  (en as Record<string, string>)[key]!.replace(/\{(\w+)\}/gu, (_, name: string) => String(args[name]))) as never

describe('clusterFigures', () => {
  it('has no figure without a recorded run', () => {
    expect(clusterFigures([], now)).toEqual({})
    const view = render(<ClusterFigures figures={{}} names={new Map()} now={now} t={t} />)
    expect(view.container.firstChild).toBeNull()
  })

  it('counts finished runs, recorded time and changed files', () => {
    const figures = clusterFigures([
      run('live', 'a', { status: 'running', startedAt: at(24, 14) }),
      run('old', 'a', { startedAt: at(22, 9), result: { endedAt: at(22, 10) } }),
      run('r1', 'a', {
        startedAt: at(23, 23), result: { endedAt: at(24, 2), files: [{ path: 'x', added: 4, deleted: 1 }, { path: 'y', added: 2 }] },
      }),
      run('r2', 'b', { startedAt: at(24, 9), result: { endedAt: at(24, 10), files: [{ path: 'x', added: 1, deleted: 0 }] } }),
      run('untimed', 'b', { result: { endedAt: at(24, 11) } }),
    ], now)
    expect(figures.finished?.total).toBe(4)
    expect(figures.finished?.days.map(day => day.count)).toEqual([1, 0, 3])
    expect(figures.time).toEqual({ ms: 3 * 3_600_000, agents: 2, parts: [{ id: 'a', ms: 2 * 3_600_000 }, { id: 'b', ms: 3_600_000 }] })
    expect(figures.files).toEqual({ count: 2, added: 7, deleted: 1 })

    const view = render(<ClusterFigures figures={figures} names={new Map([['a', 'Atlas']])} now={now} t={t} />)
    expect(view.container.textContent).toContain('2 agents')
    expect(view.container.textContent).toContain('Atlas')
    expect(view.container.textContent).toContain('+7 −1 lines')
  })

  it('names at most two agents beside the rest and keeps no line count for an incomplete file list', () => {
    const figures = clusterFigures(['a', 'b', 'c', 'd', 'e'].map((agent, index) => run(agent, agent, {
      startedAt: at(24, 1), result: { endedAt: at(24, 6 - index), files: [{ path: agent, added: 1 }], filesTotal: 3 },
    })), now)
    expect(figures.time?.parts.map(part => part.id)).toEqual(['a', 'b', undefined])
    expect(figures.files).toEqual({ count: 15 })
  })
})
