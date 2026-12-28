// @vitest-environment jsdom
/** Per-person/per-board folding, board keyboard movement, and CSS and copy rules. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { IcsDialog } from '../src/client/calendar/Ics.tsx'
import { ExportDialog } from '../src/client/projects/ImportExport.tsx'
import { ProjectsBoard } from '../src/client/projects/ProjectsTableBoard.tsx'
import { summarizeProject } from '../src/client/projects/project-helpers.ts'
import { WorkProvider, buildModel, personFace, storeResultError } from '../src/client/projects/model.tsx'
import { en, zh } from '../src/client/locales.ts'
import { TODAY, containerProps, project, stateOf, t, task } from './support.client.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const id = (value: string): never => value as never
const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const tZh = makeTranslate(zh)

describe('Column folding persistence per person and board, keyboard navigation, and ProjectsBoard folding', () => {
  it('remembers folded columns per person and board, navigates and moves cards via keyboard, and folds ProjectsBoard', async () => {
    localStorage.setItem('orsus.work.taskView', 'board')
    const boardTasks = Array.from({ length: 25 }, (_, i) =>
      task({
        id: id(`CAN-${i + 1}`),
        title: `Task ${i + 1}`,
        status: i < 3 ? 'todo' : i < 5 ? 'progress' : 'done',
        project: 'launch',
      }),
    )

    const makePropsFor = (actorId: string, actorName: string) => containerProps({
      project: ready([project({ id: id('launch'), name: 'Launch' }), project({ id: id('other'), name: 'Other' })]),
      task: ready(boardTasks),
      label: ready([]),
      view: ready([]),
      milestone: ready([]),
      person: ready([{ id: actorId, rev: 1, name: actorName, kind: 'human', status: 'active', self: true }]),
    })

    const aliceProps = makePropsFor('alice', 'Alice')
    aliceProps.act.mockResolvedValue({ ok: true, value: null, id: 'a1' as never, patches: [] })
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...aliceProps} />
      </kit.LabToastContext.Provider>,
    )

    // 20 Done tasks -> Done starts folded automatically for Alice on 'all' board!
    expect(screen.getByRole('group', { name: 'Done' }).dataset['folded']).toBe('true')
    expect(screen.getByRole('group', { name: 'Todo' }).dataset['folded']).toBeUndefined()

    // Alice folds Backlog on 'all' board.
    const backlogFoldBtn = within(screen.getByRole('group', { name: 'Backlog' })).getByRole('button', { name: /Fold Backlog/i })
    fireEvent.click(backlogFoldBtn)
    expect(screen.getByRole('group', { name: 'Backlog' }).dataset['folded']).toBe('true')

    // Switching actor to Bob on the same 'all' board has Backlog open (per-person persistence!).
    const bobProps = makePropsFor('bob', 'Bob')
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...bobProps} />
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByRole('group', { name: 'Backlog' }).dataset['folded']).toBeUndefined()

    // Switching back to Alice restores Alice's folded Backlog!
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...aliceProps} />
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByRole('group', { name: 'Backlog' }).dataset['folded']).toBe('true')

    // Keyboard navigation on BoardView: ArrowDown/j moves focus, Enter opens card, Shift+ArrowRight moves card to next legal column!
    const firstTodoCard = document.querySelector<HTMLElement>('[data-row="CAN-1"]')!
    firstTodoCard.focus()
    fireEvent.keyDown(firstTodoCard, { key: 'j', keyCode: 229 })
    expect(document.activeElement).toBe(firstTodoCard)

    fireEvent.keyDown(firstTodoCard, { key: 'ArrowDown' })
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-row')).toBe('CAN-2')
    })

    const secondCard = document.querySelector<HTMLElement>('[data-row="CAN-2"]')!
    fireEvent.keyDown(secondCard, { key: 'Enter' })
    expect(screen.getByRole('complementary', { name: 'Task details' })).toBeTruthy()

    fireEvent.keyDown(secondCard, { key: 'ArrowRight', shiftKey: true })
    await waitFor(() => {
      expect(aliceProps.act).toHaveBeenCalledWith('updateTask', { id: 'CAN-2', patch: { status: 'progress' } }, undefined)
    })

    // ProjectsBoard folding: Finished column with >= 20 finished projects starts folded and can be unfolded!
    cleanup()
    const finishedProjects = Array.from({ length: 21 }, (_, idx) =>
      project({ id: id(`fin-${idx}`), name: `Finished ${idx}`, status: 'archived' }),
    )
    const activeProj = project({ id: id('act-1'), name: 'Active One', status: 'active' })
    const model = buildModel(
      stateOf({
        project: ready([activeProj, ...finishedProjects]),
        task: ready([]),
        person: ready([{ id: 'alice', rev: 1, name: 'Alice', kind: 'human', status: 'active', self: true }]),
      }),
      TODAY,
      vi.fn(async () => ({ ok: true as const, value: null, id: 'a1' as never, patches: [] })),
      t,
      'en',
      {
        activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        undo: async () => ({ ok: true, value: null, id: 'a1' as never, patches: [] }),
      },
    )
    const summaries = model.projects.map(p => summarizeProject(p, {
      tasks: [],
      milestones: [],
      runs: [],
      approvals: [],
      personOf: () => undefined,
      personName: () => '',
      fmt: () => '',
      today: TODAY,
      t,
    }))
    render(
      <WorkProvider model={model}>
        <ProjectsBoard summaries={summaries} onOpen={vi.fn()} onViewTasks={vi.fn()} onEdit={vi.fn()} onMilestones={vi.fn()} ro={false} />
      </WorkProvider>,
    )
    const finishedCol = screen.getByLabelText('Finished')
    expect(finishedCol.getAttribute('data-folded')).toBe('true')
    fireEvent.click(within(finishedCol).getByRole('button', { expanded: false }))
    expect(screen.getByLabelText('Finished').getAttribute('data-folded')).toBeNull()
  })
})

describe('Point 7 CSS hygiene, localized copy, and sanitized errors', () => {
  it('eliminates all :has() selectors, font-weight >= 600, and literal hex colors from projects.module.css and fixes responsive rules', () => {
    const projectsCss = readFileSync(resolve(__dirname, '../src/client/projects/projects.module.css'), 'utf8')
    const calendarCss = readFileSync(resolve(__dirname, '../src/client/calendar/calendar.module.css'), 'utf8')
    expect(projectsCss).not.toContain(':has(')
    expect(calendarCss).not.toContain(':has(')
    expect(projectsCss).not.toMatch(/font-weight:\s*(600|700|800|900|bold)/)
    expect(projectsCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(projectsCss).toContain('grid-template-columns: 96px minmax(0, 1fr)')
    expect(projectsCss).toContain('--pj-tl-left: 140px')
    expect(projectsCss).toContain('@container pj-main (max-width: 780px)')
    expect(calendarCss).toContain('@container cal-root (max-width: 680px)')
  })

  it('localizes ICS errors, Export column pills, gone.person in zh, and sanitizes storeResultError leaks', async () => {
    // 1. personFace in zh locale
    expect(personFace('departed-1', undefined, () => '', 'zh-CN').name).not.toBe('Former member')

    // 2. storeResultError never leaks raw hostError, validator detail, or dotted reason.key
    const hostLeak = storeResultError({
      ok: false,
      status: 'unavailable',
      reason: { key: 'workspace.unavailable', params: { hostError: 'SQLITE_BUSY: database is locked' } },
      error: { code: 'gateway/internal', message: 'SQLITE_BUSY' },
    }, t)
    expect(hostLeak).not.toContain('SQLITE_BUSY')
    expect(hostLeak).not.toBe(en['err.unavailable'])

    const detailLeak = storeResultError({
      ok: false,
      status: 'invalid',
      reason: { key: 'act.invalid-input', params: { detail: 'schemaKit internal token failure' } },
    }, t)
    expect(detailLeak).not.toContain('schemaKit')
    expect(detailLeak).toBe(en['err.invalidInput'])

    const dottedLeak = storeResultError({
      ok: false,
      status: 'refused',
      reason: { key: 'internal.dotted.reason' },
    }, tZh)
    expect(dottedLeak).not.toContain('internal.dotted.reason')

    // 3. ExportDialog in zh renders localized Chinese column names instead of raw English keys
    const zhModel = buildModel(
      stateOf({ project: ready([project()]), task: ready([task()]) }),
      TODAY,
      vi.fn(async () => ({ ok: true as const, value: null, id: 'a1' as never, patches: [] })),
      tZh,
      'zh-CN',
      {
        activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        undo: async () => ({ ok: true, value: null, id: 'a1' as never, patches: [] }),
      },
    )
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={zhModel}>
          <ExportDialog tasks={[...zhModel.tasks]} onClose={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    for (const label of ['ID', '标题', '状态', '优先级', '负责人', '项目', '标签', '截止日期']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
    cleanup()

    // 4. IcsDialog shows plain localized sentences without RFC tags and handles file.text() rejection
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={zhModel}>
          <IcsDialog onClose={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '导入' }))
    fireEvent.change(screen.getByLabelText('.ics'), { target: { value: 'PLAIN TEXT' } })
    const noEventAlert = screen.getByRole('alert').textContent ?? ''
    expect(noEventAlert).not.toContain('VEVENT')

    fireEvent.change(screen.getByLabelText('.ics'), {
      target: { value: 'BEGIN:VEVENT\nSUMMARY:评审\nEND:VEVENT' },
    })
    const errListText = [...screen.getByRole('dialog').querySelectorAll('li')].map(li => li.textContent ?? '').join(' ')
    expect(errListText.length).toBeGreaterThan(0)
    expect(errListText).not.toMatch(/DTSTART|DTEND|SUMMARY|VEVENT/)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    const brokenFile = { text: () => Promise.reject(new Error('EACCES')) }
    fireEvent.change(fileInput, { target: { files: [brokenFile] } })
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('无法读取')
    })
  })
})
