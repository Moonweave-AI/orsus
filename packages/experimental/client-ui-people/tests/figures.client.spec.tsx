// @vitest-environment jsdom
/** Focused tests for People figures, Chart StatRow & Sparks, and Member/Agent detail cards. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import {
  agentRunSparksByAgent, memberFigures, memberFiles, memberRecentWork, orgFinishedRunsFigure,
} from '../src/client/figures.ts'
import { Org } from '../src/client/Org.tsx'
import { PersonPeek } from '../src/client/Peek.tsx'
import { controller, model, people, t, useModelOf, useSwitchOfferedOf } from './support.client.tsx'
import type { OrgModel } from '../src/client/controller.ts'

const DAY = 86_400_000
const NOW = new Date(2026, 11, 24, 15, 0, 0).getTime()

function localMidnight(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

afterEach(() => {
  kit.clearAgentActivity('scout')
  cleanup()
  window.location.hash = ''
})

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
})

describe('figures derivations', () => {
  it('computes 7d org finished runs, 14d per-agent sparks, member figures, recent work, and files from real records', () => {
    const today = localMidnight(NOW)
    const scout = people.find(item => item.id === 'scout')!
    const yuki = people.find(item => item.id === 'yuki')!
    const runs = [
      {
        id: 'run-1', status: 'done', agent: 'scout', title: 'Audit competitors',
        startedAt: today + 1_000,
        result: { endedAt: today + 121_000, files: [{ path: 'reports/competitors.md', added: 24, deleted: 3 }] },
      },
      {
        id: 'run-2', status: 'done', agent: 'scout', title: 'Refresh pricing',
        startedAt: today - 2 * DAY + 1_000,
        result: { endedAt: today - 2 * DAY + 61_000 },
      },
      {
        id: 'run-prev', status: 'done', agent: 'scout', title: 'Prior week run',
        startedAt: today - 9 * DAY + 1_000,
        result: { endedAt: today - 9 * DAY + 31_000 },
      },
      {
        id: 'run-live', status: 'running', agent: 'scout', title: 'Active crawl',
        startedAt: today + 200_000,
      },
    ]
    const tasks = [
      { id: 'task-1', title: 'Publish Q4 pricing brief', status: 'done', assignee: 'scout', completedAt: today + 90_000 },
      { id: 'task-2', title: 'Approve Q4 launch plan', status: 'done', assignee: 'yuki', completedAt: today + 50_000 },
    ]
    const inbox = [
      {
        id: 'in-1', status: 'approved', kind: 'approval', title: 'Allow outbound webhook',
        agent: 'scout', decidedBy: 'yuki', at: today + 10_000, decidedAt: today + 190_000,
      },
    ]
    const files = [
      { id: 'file-1', name: 'pricing-sheet.xlsx', kind: 'file', by: 'scout', size: 4096, mod: today + 80_000 },
    ]
    const docs = [
      { id: 'doc-1', title: 'Market memo', owner: 'yuki', updatedAt: today + 70_000 },
    ]
    const slices = { runs, tasks, inbox, files, docs }

    expect(orgFinishedRunsFigure(undefined, NOW)).toBeUndefined()
    const orgFig = orgFinishedRunsFigure(runs, NOW)
    expect(orgFig?.value).toBe(2)
    expect(orgFig?.change).toBe(1)
    expect(orgFig?.days.length).toBeGreaterThanOrEqual(7)

    const sparks = agentRunSparksByAgent(runs, NOW)
    expect(sparks.get('scout')?.total).toBe(3)
    expect(sparks.get('scout')?.days.length).toBeGreaterThanOrEqual(7)
    expect(sparks.get('relay')).toBeUndefined()

    const agentFigs = memberFigures(slices, scout, NOW)
    expect(agentFigs.finished?.value).toBe(2)
    expect(agentFigs.worked?.value).toBe(180_000)
    expect(agentFigs.tasks?.value).toBe(1)
    expect(agentFigs.answer).toBeUndefined()

    const humanFigs = memberFigures(slices, yuki, NOW)
    expect(humanFigs.finished).toBeUndefined()
    expect(humanFigs.tasks?.value).toBe(1)
    expect(humanFigs.answer?.value).toBe(180_000)

    const scoutWork = memberRecentWork(slices, scout)
    expect(scoutWork.map(row => row.id)).toEqual(['run:run-live', 'run:run-1', 'task:task-1', 'run:run-2', 'run:run-prev'])

    const yukiWork = memberRecentWork(slices, yuki)
    expect(yukiWork.map(row => row.id)).toEqual(['inbox:in-1', 'task:task-2'])

    const scoutFiles = memberFiles(slices, scout)
    expect(scoutFiles.map(item => item.name)).toEqual(['reports/competitors.md', 'pricing-sheet.xlsx'])

    const yukiFiles = memberFiles(slices, yuki)
    expect(yukiFiles.map(item => item.name)).toEqual(['Market memo'])
  })
})

describe('Chart StatRow, deduplicated waiting tray, and member detail page', () => {
  it('renders top StatRow with 7d runs, 14d per-agent spark, and one deduplicated waiting control', () => {
    const now = Date.now()
    const today = localMidnight(now)
    const openInbox = vi.fn()
    const richModel: OrgModel = {
      ...model,
      people: model.people.map(person => person.id === 'scout'
        ? { ...person, waiting: [{ id: 'ap-1', title: 'Run pricing webhook', at: today + 1_000 }] }
        : person),
      approvals: [{ id: 'ap-1', agent: 'scout', title: 'Run pricing webhook' }],
      runs: [
        {
          id: 'r1', status: 'done', agent: 'scout', title: 'Competitor check',
          startedAt: today, result: { endedAt: today + 1_000 },
        },
      ],
    }

    kit.setAgentActivity('scout', 'approval')
    render(
      <Org
        t={t}
        useSwitchOffered={useSwitchOfferedOf()}
        useModel={useModelOf(richModel)}
        commands={controller()}
        openInbox={openInbox}
      />,
    )

    expect(screen.getByText('People & agents')).toBeTruthy()
    expect(screen.getByText('Runs finished')).toBeTruthy()
    // Waiting count appears once in the StatRow card (no duplicate top banner).
    expect(screen.getAllByText('Waiting on owners')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /waiting on owners/i }))
    expect(screen.getByText(/Scout → Yuki Lin: Run pricing webhook/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Decide in Inbox' }))
    expect(openInbox).toHaveBeenCalledOnce()

    // Scout's card on Chart includes its 14-day run count and state in words.
    const scoutBtn = screen.getByRole('button', { name: 'Scout, Researcher' })
    expect(scoutBtn.textContent).toContain('Waiting on you')
    expect(scoutBtn.textContent).toContain('1')
  })

  it('renders agent StatCards, recent work, capabilities, files, and full-page member route without empty blocks', () => {
    const now = Date.now()
    const today = localMidnight(now)
    const openEntity = vi.fn()
    const richModel: OrgModel = {
      ...model,
      runs: [
        {
          id: 'run-1', status: 'done', agent: 'scout', title: 'Weekly competitor sweep',
          startedAt: today,
          result: { endedAt: today + 2_000, files: [{ path: 'briefs/weekly.md', added: 10, deleted: 2 }] },
        },
      ],
      tasks: [
        { id: 'task-1', title: 'Draft competitor table', status: 'done', assignee: 'scout', completedAt: today + 1_000 },
      ],
      files: [
        { id: 'file-1', name: 'competitors.csv', kind: 'file', by: 'scout', size: 2048, mod: today + 1_500 },
      ],
    }

    window.location.hash = '#/org/member/scout'
    render(
      <Org
        t={t}
        useSwitchOffered={useSwitchOfferedOf()}
        useModel={useModelOf(richModel)}
        commands={controller()}
        openEntity={openEntity}
      />,
    )

    expect(screen.getByText('Runs finished')).toBeTruthy()
    expect(screen.getByText('Time worked')).toBeTruthy()
    expect(screen.getByText('Tasks done')).toBeTruthy()
    expect(screen.getByText('Recent work')).toBeTruthy()
    expect(screen.getByText('Weekly competitor sweep')).toBeTruthy()
    expect(screen.getByText('Draft competitor table')).toBeTruthy()
    expect(screen.getByText('What it may do')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Files' })).toBeTruthy()
    expect(screen.getByText('competitors.csv')).toBeTruthy()
    expect(screen.getByText('briefs/weekly.md')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Draft competitor table/ }))
    expect(openEntity).toHaveBeenCalledWith('task', 'task-1')

    fireEvent.click(screen.getByRole('button', { name: 'Back to Org & agents' }))
    expect(screen.getByRole('tab', { name: 'Chart' })).toBeTruthy()
  })

  it('omits unrecorded figures and empty sections on an idle member in PersonPeek', () => {
    render(
      <PersonPeek
        t={t}
        id="ming"
        commands={controller()} worksAlone={undefined}
        useModel={useModelOf(model)}
      />,
    )
    expect(screen.getByText('Ming')).toBeTruthy()
    expect(screen.queryByText('Recent work')).toBeNull()
    expect(screen.queryByText('Files')).toBeNull()
    expect(screen.queryByText('Runs finished')).toBeNull()
    expect(screen.queryByText('Usual answer time')).toBeNull()
  })
})
