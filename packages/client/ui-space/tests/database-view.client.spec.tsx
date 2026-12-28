// @vitest-environment jsdom
/** Database interactions write to the production SQLite ledger. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useSyncExternalStore, type ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { databaseSystemFields, STANDARD_TASK_PROPERTY_IDS } from '@moonweaveai/orsus-space/types'
import DataTree from '@moonweaveai/orsus-data-tree'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import SpaceController from '../../../api/space-controller/src/index.ts'
import { SpaceScreenStore, type SpaceTitleDraft } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpacePageAttributes } from '../src/client/SpacePageAttributes.tsx'
import { api } from './space-api.ts'
import { SpaceDatabaseView } from '../src/client/SpaceDatabaseView.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

vi.mock('mathjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('mathjs')>()
  return {
    ...actual,
    evaluate: (expression: string, scope?: object) => {
      const failure: unknown = 'evaluator failed with a non-Error value'
      if (expression === 'thrown-non-error') throw failure
      const result: unknown = actual.evaluate(expression, scope)
      return result
    },
  }
})

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  cleanup()
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

interface DatabaseOptions {
  /** Route row inspection to recorded side and center peeks instead of page navigation. */
  peeks?: boolean
  readonlySchema?: boolean
  bare?: boolean
  detailControls?: boolean
  noViews?: boolean
  query?: boolean
  avatars?: Record<string, string>
  /** Agents listed only as former holders, and withheld from the assignable agents. */
  former?: readonly string[]
}

async function database(options: DatabaseOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-database-view-'))
  const ctx = new Context()
  resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'database.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(OrsusToolRegistry)
  const controller = new SpaceController(ctx)
  const { space } = await controller.createSpace({ title: 'Measurements' })
  const { page } = await controller.createPage({
    spaceId: space.id,
    title: 'Results',
    kind: 'organization',
    bodyKind: 'prose',
    mediaType: 'text/plain',
  })
  const definition = await controller.defineDatabase({
    actorId: 'owner',
    pageId: page.id,
    properties: [
      { name: 'Reading', type: 'number' },
      { name: 'Checked', type: 'checkbox' },
    ],
  })
  let titleDrafts: Record<string, SpaceTitleDraft> = {}
  let selectedViewId: string | null = definition.view.id
  let pending = Promise.resolve()
  let openedPageId: string | null = null
  const inspected: string[] = []
  let propertiesOpened = false
  const refresh = () => {
    mounted.rerender(content())
  }
  const commit = (operation: () => Promise<unknown>) => {
    pending = operation().then(() => {
      refresh()
    })
  }
  const content = () => {
    const snapshot = ctx.spaceRegistry.snapshot(space.id)
    return (
      <SpaceDatabaseView
        pages={snapshot.pages}
        {...(options.detailControls === true ? { detailControls: true } : {})}
        {...(options.peeks === true ? { onInspectRow: (id: string) => { inspected.push(`side:${id}`) },
          onInspectCenter: (id: string) => { inspected.push(`center:${id}`) } } : {})}
        assignment={options.bare === true ? undefined : {
          agents: snapshot.agents.filter(agent => options.former?.includes(agent.id) !== true),
          ...(options.former === undefined ? {} : { former: snapshot.agents.filter(agent => options.former?.includes(agent.id) === true) }),
          avatars: options.avatars ?? {},
          onAssign: async (pageId, agentId) => {
            await controller.updatePage({ pageId, actorId: 'owner', expectedHeadId: ctx.spaceRegistry.getPage(pageId)!.headRevisionId,
              assigneeAgentId: agentId }); refresh()
          },
          onExecute: async (pageId) => {
            const result = await controller.prepareRecordRun({ pageId, actorId: 'owner',
              expectedHeadId: ctx.spaceRegistry.getPage(pageId)!.headRevisionId, previewId: null,
              instruction: 'Review this record', inputPageIds: [], sessionId: null })
            return result.previewId !== null
          } }}
        {...(options.bare === true ? {} : {
          buttonAgents: snapshot.agents.map(agent => ({ id: agent.id, name: agent.name })),
          triggers: snapshot.triggers,
          onConfigureButton: (pageId: string, propertyId: string, agentId: string) => {
            const result = controller.addTrigger({ spaceId: space.id, databasePageId: ctx.spaceRegistry.getPage(pageId)!.parentId!, propertyId, agentId, authorizedBy: 'owner' }).then(() => { refresh(); return true })
            pending = result.then(() => {})
            return result
          },
        })}
        members={snapshot.principals
          .filter(principal =>
            snapshot.members.some(member => member.principalId === principal.id && member.status === 'active'),
          )
          .map(principal => ({ id: principal.id, name: principal.displayName }))}
        titleDrafts={titleDrafts}
        onTitleDraft={(pageId, title, expectedTitle) => {
          titleDrafts = { ...titleDrafts, [pageId]: { title, expectedTitle, status: 'editing', error: null } }
          refresh()
        }}
        onDiscardTitleDraft={(pageId) => {
          const { [pageId]: discarded, ...rest } = titleDrafts
          if (discarded !== undefined) titleDrafts = rest
          refresh()
        }}
        onRename={(pageId, title, expectedTitle) => {
          const result = controller.updatePage({
            pageId, title, expectedTitle, actorId: 'owner',
            expectedHeadId: ctx.spaceRegistry.getPage(pageId)!.headRevisionId,
          }).then(() => {
            const { [pageId]: discarded, ...rest } = titleDrafts
            if (discarded !== undefined) titleDrafts = rest
            refresh()
            return true
          })
          pending = result.then(() => {})
          return result
        }}
        databaseId={page.id}
        values={snapshot.propertyValues}
        properties={snapshot.databases.find(item => item.pageId === page.id)?.properties ?? []}
        schemaRevision={snapshot.databases.find(item => item.pageId === page.id)?.revision ?? 0}
        {...(options.readonlySchema === true ? {} : { onSaveProperty: (input: Parameters<NonNullable<ComponentProps<typeof SpaceDatabaseView>['onSaveProperty']>>[0]) => {
          const result = controller.savePropertyDefinition({ ...input, pageId: page.id, scope: 'database', actorId: 'owner' })
            .then((saved) => { refresh(); return saved.previewId === null }, () => false)
          pending = result.then(() => {})
          return result
        } })}
        onRemoveProperty={(propertyId, expectedRevision) => {
          const result = controller.removePropertyDefinition({ propertyId, expectedRevision, pageId: page.id, scope: 'database', actorId: 'owner' })
            .then((saved) => { refresh(); return saved.previewId === null }, () => false)
          pending = result.then(() => {})
          return result
        }}
        dependencies={snapshot.dependencies}
        views={options.noViews === true ? [] : snapshot.views}
        {...(options.query === true ? { queryRows: snapshot.pages.filter(item => item.parentId === page.id) } : {})}
        selectedViewId={selectedViewId}
        t={translate}
        onSelectView={(id) => {
          selectedViewId = id
          refresh()
        }}
        onCreateView={({ name, kind }) => {
          commit(async () => {
            const saved = await controller.saveView({ actorId: 'owner',
              spaceId: space.id,
              databasePageId: page.id,
              name,
              kind,
              filterPropertyId: null,
              filterEquals: null,
              sortPropertyId: null,
              groupPropertyId: null,
            })
            selectedViewId = saved.view.id
          })
          return pending.then(() => true, () => false)
        }}
        onProperties={() => {
          propertiesOpened = true
        }}
        onAddRow={() => {
          commit(() =>
            controller.submitForm({
              actorId: 'owner',
              databasePageId: page.id,
              title: 'New measurement',
              values: [],
            }),
          )
        }}
        onButton={(pageId, propertyId) => {
          commit(() => controller.executePropertyButton({ pageId, propertyId, actorId: 'owner' }))
        }}
        onCell={(pageId, propertyId, text, expectedText) => {
          const result = controller.setProperty({ pageId, propertyId, text, actorId: 'owner', expectedText }).then(
            () => {
              refresh()
              return true
            },
            () => {
              refresh()
              return false
            },
          )
          pending = result.then(() => {})
          return result
        }}
        onOpen={(id) => {
          openedPageId = id
        }}
        onView={(patch) => {
          commit(async () => {
            const { sortDirection, ...configuration } = patch
            const saved = await controller.saveView({ actorId: 'owner',
              spaceId: space.id,
              databasePageId: page.id,
              ...(selectedViewId === null ? {} : { viewId: selectedViewId }),
              name: snapshot.views.find(view => view.id === selectedViewId)?.name ?? 'Measurements',
              kind: snapshot.views.find(view => view.id === selectedViewId)?.kind ?? 'table',
              ...configuration,
              ...(sortDirection === undefined ? {} : { sortDirection }),
            })
            selectedViewId = saved.view.id
          })
        }}
      />
    )
  }
  const mounted = render(content())
  return {
    controller,
    space,
    page,
    definition,
    ctx,
    refresh,
    options,
    withdrawSchemaEditor: () => {
      options.readonlySchema = true
      refresh()
    },
    settled: () => pending,
    openedPage: () => openedPageId,
    inspected: () => inspected,
    propertiesOpened: () => propertiesOpened,
  }
}

it('keeps empty schema visible and persists inline cell edits and checkbox values', async () => {
  const host = await database()
  expect(screen.getByRole('columnheader', { name: 'Reading' })).toBeTruthy()
  expect(screen.getByRole('columnheader', { name: 'Checked' })).toBeTruthy()
  expect(screen.getAllByRole('tab')).toHaveLength(1)
  expect(screen.queryByRole('tab', { name: 'Calendar' })).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'New row' })[0]!)
    await host.settled()
  })
  const row = host.ctx.spaceRegistry.snapshot(host.space.id).pages.find(item => item.parentId === host.page.id)!
  const input = screen.getByRole('spinbutton', { name: 'Reading' })
  fireEvent.change(input, { target: { value: '7' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect((input as HTMLInputElement).value).toBe('')
  await act(async () => {
    fireEvent.change(input, { target: { value: '42' } })
    fireEvent.blur(input)
    await host.settled()
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: 'Checked' }))
    await host.settled()
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: 'Checked' }))
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).propertyValues).toContainEqual(
    expect.objectContaining({ pageId: row.id, text: 'false' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: 'Checked' }))
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).propertyValues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ pageId: row.id, text: '42' }),
      expect.objectContaining({ pageId: row.id, text: 'true' }),
    ]),
  )
  fireEvent.click(screen.getByRole('button', { name: 'New measurement' }))
  expect(host.openedPage()).toBe(row.id)
  fireEvent.click(within(screen.getAllByRole('columnheader').at(-1)!).getByRole('button'))
  expect(screen.getByRole('textbox', { name: en['db.columnName'] })).toBeTruthy()
})

it('creates a saved view from the compact menu and filters actual rows', async () => {
  const host = await database()
  const propertyId = host.definition.database.properties[0]!.id
  await host.controller.submitForm({
    actorId: 'owner',
    databasePageId: host.page.id,
    title: 'First',
    values: [{ propertyId, text: '4' }],
  })
  await host.controller.submitForm({
    actorId: 'owner',
    databasePageId: host.page.id,
    title: 'Second',
    values: [{ propertyId, text: '9' }],
  })
  host.refresh()
  const saveView = vi.spyOn(host.controller, 'saveView')
  const viewName = { name: en['database.viewName'] }
  fireEvent.click(screen.getByRole('button', { name: en['database.saveView'] }))
  const abandoned = screen.getByRole('textbox', viewName)
  fireEvent.change(abandoned, { target: { value: 'Unsaved measurements' } })
  fireEvent.keyDown(abandoned, { key: 'Escape' })
  expect(screen.queryByRole('textbox', viewName)).toBeNull()
  expect(saveView).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: en['database.saveView'] }))
  fireEvent.change(screen.getByRole('textbox', viewName), {
    target: { value: 'Checked measurements' },
  })
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'Create view' }).at(-1)!)
    await host.settled()
  })
  expect(screen.getByRole('tab', { name: 'Checked measurements' }).getAttribute('aria-selected')).toBe('true')
  const filter = { name: en['database.filter'] }
  fireEvent.click(screen.getByRole('button', filter))
  expect(screen.getAllByRole('button', filter)).toHaveLength(2)
  fireEvent.pointerDown(screen.getByRole('columnheader', { name: 'Reading' }))
  expect(screen.getAllByRole('button', filter)).toHaveLength(1)
  expect(saveView).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', filter))
  fireEvent.click(screen.getAllByRole('button', { name: 'Filter' }).at(-1)!)
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reading' }))
    await host.settled()
  })
  const equals = screen.getByRole('textbox', { name: 'Equals' })
  await act(async () => {
    fireEvent.change(equals, { target: { value: '9' } })
    fireEvent.blur(equals)
    await host.settled()
  })
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: 'First' })).toBeNull()
  })
  expect(screen.getByRole('button', { name: 'Second' })).toBeTruthy()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views.at(-1)).toMatchObject({
    filterPropertyId: propertyId,
    filterEquals: '9',
  })
})

it('keeps sort direction in the detail toolbar menu and persists the keyboard selection', async () => {
  const host = await database({ detailControls: true })
  const sort = screen.getByRole('button', { name: en['database.sort'] })
  expect(screen.queryByRole('tablist', { name: en['space.sortDirection'] })).toBeNull()
  sort.focus()
  fireEvent.click(sort)
  const field = screen.getByRole('button', { name: en['space.sortBy'] })
  expect(document.activeElement).toBe(field)
  const direction = screen.getByRole('tab', { name: en['space.sortAsc'], selected: true })
  direction.focus()
  await act(async () => {
    fireEvent.keyDown(direction, { key: 'ArrowRight' })
    await host.settled()
  })
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: en['space.sortDesc'], selected: true }))
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views[0]).toMatchObject({
    sortPropertyId: null, sortDirection: 'desc',
  })
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(sort.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(sort)
  expect(screen.queryByRole('tablist', { name: en['space.sortDirection'] })).toBeNull()
})

it('shows stored record metadata and regroups Table rows after editing a formula', async () => {
  const host = await database()
  const registry = host.ctx.spaceRegistry
  const definition = () => registry.snapshot(host.space.id).databases.find(item => item.pageId === host.page.id)!
  const columns = [
    { name: 'Created at', type: 'created-time' },
    { name: 'Creator', type: 'created-by' },
    { name: 'Edited at', type: 'last-edited' },
    { name: 'Record ID', type: 'unique-id' },
    { name: 'Calculated', type: 'formula' },
  ] as const
  for (const column of columns) {
    await host.controller.addProperty({ ...column, pageId: host.page.id, actorId: 'owner', expectedRevision: definition().revision })
  }
  const formula = definition().properties.find(property => property.name === 'Calculated')!
  const reading = host.definition.database.properties[0]!
  const member = await registry.inviteMember(host.space.id, null, 'Lab recorder', 'admin', 'fixture-lab-recorder')
  const authored = await host.controller.submitForm({ databasePageId: host.page.id, title: 'Recorded measurement',
    actorId: member.principalId, values: [{ propertyId: reading.id, text: '4' }, { propertyId: formula.id, text: '=children + 2' }] })
  await host.controller.submitForm({ databasePageId: host.page.id, title: 'Imported measurements', actorId: null,
    values: [{ propertyId: formula.id, text: '=[1, 2]' }] })
  host.refresh()

  const authoredRow = within(screen.getByRole('button', { name: authored.page.title }).closest('tr')!)
  expect(authoredRow.getByLabelText('Created at').textContent).toBe(authored.page.createdAt)
  expect(authoredRow.getByLabelText('Creator').textContent).toBe('Lab recorder')
  expect(authoredRow.getByLabelText('Edited at').textContent).toBe(authored.page.updatedAt)
  expect(authoredRow.getByLabelText('Record ID').textContent).toBe(authored.page.id.slice(0, 8))
  const importedRow = within(screen.getByRole('button', { name: 'Imported measurements' }).closest('tr')!)
  expect(importedRow.getByLabelText('Creator').textContent).toBe('')
  expect(importedRow.getByText('=[1, 2]', { selector: 'output' })).toBeDefined()

  const group = en['database.group']
  fireEvent.click(screen.getByRole('button', { name: group }))
  fireEvent.click(screen.getAllByRole('button', { name: group }).at(-1)!)
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: formula.name }))
    await host.settled()
  })
  expect(registry.snapshot(host.space.id).views.find(view => view.id === host.definition.view.id)?.groupPropertyId).toBe(formula.id)
  expect(screen.getByText('2', { selector: 'td' })).toBeDefined()
  expect(screen.getByText('=[1, 2]', { selector: 'td' })).toBeDefined()

  const editFormula = async (expression: string): Promise<void> => {
    const row = screen.getByRole('button', { name: authored.page.title }).closest('tr')!
    const editor = within(row).getByRole('textbox', { name: formula.name })
    await act(async () => {
      fireEvent.change(editor, { target: { value: expression } })
      fireEvent.blur(editor)
      await host.settled()
    })
  }
  await editFormula('=children == 0')
  expect(screen.getByText('true', { selector: 'td' })).toBeDefined()
  expect(screen.queryByText('2', { selector: 'td' })).toBeNull()
  await editFormula('=children +')
  expect(screen.getByText(`=children + — ${en['db.formulaInvalid']}`, { selector: 'td' })).toBeDefined()
  expect(screen.queryByText(/Unexpected end/iu)).toBeNull()
  expect(registry.snapshot(host.space.id).propertyValues
    .find(value => value.pageId === authored.page.id && value.propertyId === formula.id)?.text).toBe('=children +')
  await editFormula('=thrown-non-error')
  expect(screen.getByText('=thrown-non-error', { selector: 'td' })).toBeDefined()
  await editFormula('="verified"')
  expect(screen.getByText('verified', { selector: 'td' })).toBeDefined()
  expect(screen.queryByText(/^=children \+ — /u, { selector: 'td' })).toBeNull()
})

it('counts and sums only populated values on explicitly linked records', async () => {
  const host = await database()
  const { controller } = host
  const snapshot = () => host.ctx.spaceRegistry.snapshot(host.space.id)
  const reading = host.definition.database.properties[0]
  if (reading === undefined) throw new Error('The database did not retain the Reading column')
  const submit = (title: string, values: { propertyId: string; text: string }[]) =>
    controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title, values })
  const { page: populated } = await submit('Linked measurement', [{ propertyId: reading.id, text: '4' }])
  const { page: empty } = await submit('Linked blank measurement', [{ propertyId: reading.id, text: '' }])
  const { page: unrelated } = await submit('Unrelated measurement', [{ propertyId: reading.id, text: '9' }])
  const columns = [
    { name: 'Source', type: 'relation' }, { name: 'Secondary source', type: 'relation' },
    { name: 'Total', type: 'rollup' }, { name: 'Populated readings', type: 'rollup' },
  ] as const
  const definition = () => snapshot().databases.find(item => item.pageId === host.page.id)
  for (const column of columns) {
    const current = definition()
    if (current === undefined) throw new Error('The database schema was unavailable')
    await controller.addProperty({ ...column, actorId: 'owner', expectedRevision: current.revision, pageId: host.page.id })
  }
  const propertyId = (name: string): string => {
    const id = definition()?.properties.find(item => item.name === name)?.id
    if (id === undefined) throw new Error(`The database did not retain ${name}`)
    return id
  }
  const values = [
    { propertyId: propertyId('Source'), text: populated.id },
    { propertyId: propertyId('Secondary source'), text: empty.id },
    { propertyId: propertyId('Total'), text: `sum:${reading.id}` },
    { propertyId: propertyId('Populated readings'), text: `count:${reading.id}` },
  ]
  const { page: summary } = await submit('Summary', values)
  await act(async () => { host.refresh() })

  const row = (title: string) => {
    const element = screen.getByRole('button', { name: title }).closest('tr')
    if (element === null) throw new Error('The record did not render a row')
    return within(element)
  }
  const output = (column: string): string | null => {
    const cell = row(summary.title).getByRole('textbox', { name: column }).closest('td')
    if (cell === null) throw new Error('The rollup did not render a cell')
    return within(cell).getByRole('status').textContent
  }
  const read = (pageId: string) => snapshot().propertyValues.find(item => item.pageId === pageId && item.propertyId === reading.id)?.text
  const edit = async (title: string, text: string): Promise<void> => {
    const input = row(title).getByRole('spinbutton', { name: reading.name })
    await act(async () => {
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: text } })
      fireEvent.blur(input)
      await host.settled()
    })
  }
  expect(read(empty.id)).toBe('')
  expect(output('Total')).toBe('4')
  expect(output('Populated readings')).toBe('1')

  await edit(empty.title, '6')
  expect(read(empty.id)).toBe('6')
  expect(output('Total')).toBe('10')
  expect(output('Populated readings')).toBe('2')

  await edit(populated.title, '')
  expect(read(populated.id)).toBe('')
  expect(read(unrelated.id)).toBe('9')
  expect(output('Total')).toBe('6')
  expect(output('Populated readings')).toBe('1')
  expect(snapshot().propertyValues.filter(item => item.pageId === summary.id)).toEqual(expect.arrayContaining(
    values.map(value => expect.objectContaining({ ...value, pageId: summary.id }) as object),
  ))
})

it('persists a dashboard as a named view over the same database', async () => {
  const host = await database()
  fireEvent.click(screen.getByRole('button', { name: 'Create view' }))
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }))
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'Create view' }).at(-1)!)
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views.at(-1)).toMatchObject({
    databasePageId: host.page.id,
    kind: 'dashboard',
    name: 'Dashboard',
  })
  host.refresh()
  expect(screen.getByRole('tab', { name: 'Dashboard' }).getAttribute('aria-selected')).toBe('true')
  // Without a record the parts would all repeat the same empty view, so it is shown once in their place.
  expect(screen.getAllByRole('heading', { name: en['db.empty'] })).toHaveLength(1)
  await host.controller.createPage({ spaceId: host.space.id, parentId: host.page.id, actorId: 'owner', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', title: 'First reading' })
  await act(async () => { host.refresh() })
  expect(screen.getByRole('heading', { name: 'Chart' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Board' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Table' })).toBeTruthy()
})

it('submits dated records through a saved Form and opens them in Timeline and Calendar', async () => {
  const host = await database()
  const snapshot = () => host.ctx.spaceRegistry.snapshot(host.space.id)
  const definition = () => snapshot().databases.find(item => item.pageId === host.page.id)!
  for (const property of [
    { name: 'Measured on', type: 'date' },
    { name: 'Finished on', type: 'date' },
    { name: 'Created at', type: 'created-time' },
    { name: 'Run analysis', type: 'button' },
  ] as const) {
    await host.controller.addProperty({ ...property, pageId: host.page.id, actorId: 'owner', expectedRevision: definition().revision })
  }
  await host.controller.submitForm({ databasePageId: host.page.id, actorId: 'owner', title: 'Unscheduled measurement', values: [] })
  host.refresh()

  const createView = async (kind: 'calendar' | 'timeline', name: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: en['database.saveView'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['database.viewName'] }), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: en[`view.${kind}`] }))
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: en['database.saveView'] }).at(-1)!)
      await host.settled()
    })
    expect(screen.getByRole('tab', { name, selected: true })).toBeDefined()
    expect(snapshot().views.find(view => view.name === name)).toMatchObject({ kind, databasePageId: host.page.id })
  }
  await createView('calendar', 'Measurement calendar')
  expect(screen.getByText(en['calendar.empty'])).toBeDefined()
  const calendarDay = (): string => {
    const calendar = screen.getByRole('button', { name: en['db.previousMonth'] }).closest('section')
    const day = calendar?.querySelector('time[datetime$="-15"]')?.getAttribute('datetime')
    if (day == null) throw new Error('Calendar did not render the fifteenth day')
    return day
  }
  const earlierDate = calendarDay()
  fireEvent.click(screen.getByRole('button', { name: en['db.nextMonth'] }))
  const laterDate = calendarDay()
  expect(laterDate > earlierDate).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en['db.previousMonth'] }))
  expect(calendarDay()).toBe(earlierDate)

  await createView('timeline', 'Measurement timeline')
  expect(screen.getByText(en['calendar.empty'])).toBeDefined()
  const measuredOn = definition().properties.find(property => property.name === 'Measured on')
  const finishedOn = definition().properties.find(property => property.name === 'Finished on')
  if (measuredOn === undefined || finishedOn === undefined) throw new Error('Measurement date properties are missing')
  const record = async (title: string, date: string, end?: string) => host.controller.submitForm({
    actorId: 'owner', databasePageId: host.page.id, title, values: [
      { propertyId: measuredOn.id, text: date },
      ...(end === undefined ? [] : [{ propertyId: finishedOn.id, text: end }]),
    ],
  })
  await record('Later observation', laterDate, earlierDate)
  const rangeEnd = `${earlierDate.slice(0, 8)}16`
  const { page: earlier } = await record('Earlier observation', earlierDate, rangeEnd)
  host.refresh()

  fireEvent.click(screen.getByRole('tab', { name: 'Measurement timeline' }))
  const timeline = screen.getByRole('list')
  const items = within(timeline).getAllByRole('listitem')
  expect(items.map(item => Array.from(item.querySelectorAll('time'), time => time.dateTime)))
    .toEqual([[earlierDate, rangeEnd], [laterDate]])
  const range = items[0]?.querySelector<HTMLElement>('[data-point="false"]')
  const point = items[1]?.querySelector<HTMLElement>('[data-point="true"]')
  expect(Number.parseFloat(range?.style.width ?? '')).toBeGreaterThan(Number.parseFloat(point?.style.width ?? ''))
  expect(within(timeline).queryByRole('button', { name: 'Unscheduled measurement' })).toBeNull()
  fireEvent.click(within(timeline).getByRole('button', { name: earlier.title }))
  expect(host.openedPage()).toBe(earlier.id)

  fireEvent.click(screen.getByRole('tab', { name: 'Measurement calendar' }))
  const dayOf = (name: string): string | undefined => screen.getByRole('button', { name }).closest('[data-outside]')
    ?.querySelector('time')?.dateTime
  expect(dayOf(earlier.title)).toBe(earlierDate)
  expect(screen.queryByRole('button', { name: 'Later observation' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['db.nextMonth'] }))
  expect(dayOf('Later observation')).toBe(laterDate)
  expect(screen.queryByRole('button', { name: earlier.title })).toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: 'Measurement timeline' }))
  expect(screen.getByText('Measured on – Finished on')).toBeDefined()
  const sortLabel = en['database.sort']
  fireEvent.click(screen.getByRole('button', { name: sortLabel }))
  fireEvent.click(screen.getAllByRole('button', { name: sortLabel }).at(-1)!)
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Finished on' }))
    await host.settled()
  })
  expect(screen.getByText('Finished on', { selector: 'p' })).toBeDefined()
  const explicit = within(screen.getByRole('list')).getAllByRole('listitem')
  expect(explicit.map(item => Array.from(item.querySelectorAll('time'), time => time.dateTime)))
    .toEqual([[earlierDate], [rangeEnd]])
})

it('uses task due dates in a saved Timeline without a Date column', async () => {
  const host = await database()
  const { controller } = host
  const record = { spaceId: host.space.id, parentId: host.page.id, actorId: 'owner', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' } as const
  const { page: later } = await controller.createPage({ ...record, title: 'Review the report' })
  const { page: earlier } = await controller.createPage({ ...record, title: 'Calibrate the meter' })
  const { page: unscheduled } = await controller.createPage({ ...record, title: 'Record later observations' })
  const earlyDate = '2026-11-10'
  const lateDate = '2026-11-12'
  for (const [page, date] of [[later, lateDate], [earlier, earlyDate]] as const) {
    await controller.updatePage({ pageId: page.id, actorId: 'owner', expectedHeadId: page.headRevisionId, dueAt: `${date}T00:00:00.000Z` })
  }
  const { view: timeline } = await controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id,
    name: 'Task schedule', kind: 'timeline', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
  await act(async () => { host.refresh() })
  fireEvent.click(screen.getByRole('tab', { name: timeline.name }))
  const schedule = within(screen.getByRole('list'))
  const entries = schedule.getAllByRole('listitem')
  expect(entries.map(item => item.querySelector('time')?.dateTime)).toEqual([earlyDate, lateDate])
  expect(within(entries[0]!).getByRole('button', { name: earlier.title })).toBeDefined()
  expect(within(entries[1]!).getByRole('button', { name: later.title })).toBeDefined()
  expect(schedule.queryByRole('button', { name: unscheduled.title })).toBeNull()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views.find(view => view.id === timeline.id)).toEqual(timeline)
})

it('keeps system status and assignee grouping independent in saved Board and List views', async () => {
  const host = await database()
  const registry = host.ctx.spaceRegistry
  const analyst = await registry.upsertAgent({ spaceId: host.space.id, name: 'Lab analyst', duty: 'Review measurements',
    instructions: '', modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const parent = { spaceId: host.space.id, parentId: host.page.id, actorId: 'owner', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain' } as const
  const { page: queued } = await host.controller.createPage({ ...parent, title: 'Queued measurement', assigneeAgentId: analyst.id,
    taskAgreement: { requestId: 'queued-measurement', objective: 'Verify the reading', acceptanceCriteria: 'Report the measured value' } })
  await host.controller.transitionTask({ pageId: queued.id, status: 'queued', actorId: 'owner' })
  const { page: draft } = await host.controller.createPage({ ...parent, title: 'Draft review' })
  const { page: notes } = await host.controller.submitForm({ databasePageId: host.page.id, actorId: 'owner',
    title: 'Background notes', values: [] })
  host.refresh()

  const createView = async (kind: 'board' | 'list', name: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: en['database.saveView'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['database.viewName'] }), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: en[`view.${kind}`] }))
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: en['database.saveView'] }).at(-1)!)
      await host.settled()
    })
    expect(screen.getByRole('tab', { name, selected: true })).toBeDefined()
  }
  const setControl = async (control: 'group' | 'filter', name: string): Promise<void> => {
    const label = en[`database.${control}`]
    fireEvent.click(screen.getByRole('button', { name: label }))
    fireEvent.click(screen.getAllByRole('button', { name: label }).at(-1)!)
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); await host.settled() })
  }
  const group = (label: string, count: number) => within(screen.getByRole('heading', { name: `${label} ${count}` }).closest('section')!)
  const saved = (name: string) => registry.snapshot(host.space.id).views.find(view => view.name === name)

  await createView('board', 'Task status board')
  expect(group(en['status.queued'], 1).getByRole('button', { name: queued.title })).toBeDefined()
  expect(group(en['status.draft'], 1).getByRole('button', { name: draft.title })).toBeDefined()
  expect(group(en['database.emptyValue'], 1).getByRole('button', { name: notes.title })).toBeDefined()
  await setControl('group', en['database.status'])
  expect(group(en['db.none'], 1).getByRole('button', { name: notes.title })).toBeDefined()
  fireEvent.click(group(en['status.queued'], 1).getByRole('button', { name: queued.title }))
  expect(host.openedPage()).toBe(queued.id)

  await setControl('filter', en['database.status'])
  fireEvent.click(screen.getByRole('button', { name: en['db.equals'] }))
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: en['status.queued'] }))
    await host.settled()
  })
  expect(screen.queryByRole('button', { name: draft.title })).toBeNull()
  expect(screen.queryByRole('button', { name: notes.title })).toBeNull()
  expect(saved('Task status board')).toMatchObject({ kind: 'board', groupPropertyId: databaseSystemFields.status,
    filterPropertyId: databaseSystemFields.status, filterEquals: 'queued' })

  await createView('list', 'Tasks by analyst')
  expect(screen.getByRole('button', { name: draft.title })).toBeDefined()
  expect(screen.getByRole('button', { name: notes.title })).toBeDefined()
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: en['db.showAssignee'] }))
    await host.settled()
  })
  await setControl('group', en['task.assignee'])
  expect(group(analyst.name, 1).getByRole('button', { name: queued.title })).toBeDefined()
  expect(group(en['agent.unassigned'], 2).getByRole('button', { name: draft.title })).toBeDefined()
  fireEvent.click(group(en['agent.unassigned'], 2).getByRole('button', { name: notes.title }))
  expect(host.openedPage()).toBe(notes.id)
  expect(saved('Tasks by analyst')).toMatchObject({ kind: 'list', showAssignee: true, groupPropertyId: databaseSystemFields.assignee,
    filterPropertyId: null, filterEquals: null })

  fireEvent.click(screen.getByRole('tab', { name: 'Task status board' }))
  expect(group(en['status.queued'], 1).getByRole('button', { name: queued.title })).toBeDefined()
  expect(screen.queryByRole('button', { name: notes.title })).toBeNull()
})

it('sorts a saved Gallery by numbers or text and opens a task dependency', async () => {
  const host = await database({ peeks: true })
  const { controller, ctx } = host
  const snapshot = () => ctx.spaceRegistry.snapshot(host.space.id)
  const reading = host.definition.database.properties[0]
  const label = await controller.savePropertyDefinition({ pageId: host.page.id, scope: 'database', actorId: 'owner',
    expectedRevision: host.definition.database.revision, name: 'Sample label', type: 'text' })
  if (reading === undefined || label.propertyId === null) throw new Error('The Gallery needs number and text properties')
  const task = { spaceId: host.space.id, actorId: 'owner', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' } as const
  const { page: primary } = await controller.createPage({ ...task, parentId: host.page.id, title: 'Primary sample' })
  const { page: followup } = await controller.createPage({ ...task, parentId: host.page.id, title: 'Follow-up sample' })
  const { page: prerequisite } = await controller.createPage({ ...task, title: 'Calibrate the meter' })
  for (const [pageId, count, sample] of [[primary.id, '10', 'Alpha'], [followup.id, '2', 'Zulu']] as const) {
    await controller.setProperty({ pageId, actorId: 'owner', propertyId: reading.id, text: count, expectedText: null })
    await controller.setProperty({ pageId, actorId: 'owner', propertyId: label.propertyId, text: sample, expectedText: null })
  }
  await controller.savePlan({ taskPageId: primary.id, items: [], dependsOn: [prerequisite.id] })
  await act(async () => { host.refresh() })

  const galleryName = 'Sample gallery'
  const saveView = en['database.saveView']
  fireEvent.click(screen.getByRole('button', { name: saveView }))
  const viewName = screen.getByRole('textbox', { name: en['database.viewName'] })
  const form = viewName.closest('form')
  if (form === null) throw new Error('The view creator did not render a form')
  fireEvent.change(viewName, { target: { value: galleryName } })
  fireEvent.click(within(form).getByRole('button', { name: en['view.gallery'] }))
  await act(async () => {
    fireEvent.click(within(form).getByRole('button', { name: saveView }))
    await host.settled()
  })
  expect(screen.getByRole('tab', { name: galleryName, selected: true })).toBeDefined()
  fireEvent.click(within(screen.getAllByRole('article')[0]!).getByRole('button', { name: /^(Primary|Follow-up) sample$/u }))
  expect(host.inspected().at(-1)).toMatch(/^center:/u)

  const galleryOrder = () => screen.getAllByRole('article').map(card =>
    within(card).getByRole('button', { name: /^(Primary|Follow-up) sample$/u }).getAttribute('aria-label'))
  const sort = async (name: string): Promise<void> => {
    const sortLabel = en['database.sort']
    const gallery = within(screen.getByRole('region', { name: en['database.title'] }))
    const trigger = gallery.getByRole('button', { name: sortLabel })
    fireEvent.click(trigger)
    const picker = screen.getAllByRole('button', { name: sortLabel }).find(button => button !== trigger)
    if (picker === undefined) throw new Error('The sort menu did not render a property picker')
    fireEvent.click(picker)
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name }))
      await host.settled()
    })
    fireEvent.click(trigger)
  }
  await sort(reading.name)
  expect(galleryOrder()).toEqual([followup.title, primary.title])
  expect(snapshot().views.find(view => view.name === galleryName)).toMatchObject({ kind: 'gallery', sortPropertyId: reading.id })
  await sort('Sample label')
  expect(galleryOrder()).toEqual([primary.title, followup.title])
  expect(snapshot().views.find(view => view.name === galleryName)).toMatchObject({ kind: 'gallery', sortPropertyId: label.propertyId })

  fireEvent.click(screen.getByRole('tab', { name: host.definition.view.name }))
  fireEvent.click(screen.getByRole('tab', { name: galleryName }))
  expect(galleryOrder()).toEqual([primary.title, followup.title])
  const dependency = translate('db.dependsOn', { title: prerequisite.title })
  expect(screen.queryByRole('button', { name: prerequisite.title })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: dependency }))
  expect(host.openedPage()).toBe(prerequisite.id)

  const card = screen.getByRole('button', { name: primary.title }).closest('article')
  if (card === null) throw new Error('The primary sample did not render a Gallery card')
  const readingInput = within(card).getByRole('spinbutton', { name: reading.name })
  const save = vi.spyOn(controller, 'setProperty')
  await act(async () => {
    fireEvent.focus(readingInput)
    fireEvent.change(readingInput, { target: { value: '12' } })
    fireEvent.blur(readingInput)
    await host.settled()
  })
  const readingWrite = { pageId: primary.id, propertyId: reading.id, text: '12', expectedText: '10', actorId: 'owner' }
  expect(save).toHaveBeenCalledExactlyOnceWith(readingWrite)
  fireEvent.focus(readingInput)
  fireEvent.blur(readingInput)
  expect(save).toHaveBeenCalledExactlyOnceWith(readingWrite)
  expect(snapshot().propertyValues).toContainEqual(expect.objectContaining({ pageId: primary.id, propertyId: reading.id, text: '12' }))
  expect(galleryOrder()).toEqual([primary.title, followup.title])
})

it('dispatches each button activation and rejects missing or revoked authorization', async () => {
  const host = await database()
  await host.controller.addProperty({
    actorId: 'owner',
    expectedRevision: host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .databases.find(database => database.pageId === host.page.id)!.revision,
    pageId: host.page.id,
    name: 'Analyze',
    type: 'button',
  })
  const property = host.ctx.spaceRegistry
    .snapshot(host.space.id)
    .databases[0]!.properties.find(item => item.name === 'Analyze')!
  const row = await host.controller.submitForm({
    actorId: 'owner',
    databasePageId: host.page.id,
    title: 'Experiment',
    values: [],
  })
  await expect(
    host.controller.executePropertyButton({ pageId: row.page.id, propertyId: property.id, actorId: 'owner' }),
  ).rejects.toThrow('button has no authorized operation configured')
  const agent = await host.controller.upsertAgent({
    actorId: 'owner',
    spaceId: host.space.id,
    name: 'Analyst',
    duty: 'Analyze this experiment',
    instructions: 'Read the referenced experiment and describe its measurements.',
    modelId: 'orsus-official/deepseek-flash',
    toolPreset: 'workspace-write',
    mayOwnTasks: true,
    avatar: { kind: 'monogram' },
  })
  const { view: gallery } = await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id,
    name: 'Experiment gallery', kind: 'gallery', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
  host.refresh()
  const authorize = vi.spyOn(host.controller, 'addTrigger')
  const configure = { name: en['property.configureButton'] }
  const authorizeButton = { name: en['property.authorizeButton'] }
  fireEvent.click(screen.getByRole('button', configure))
  fireEvent.click(screen.getByRole('option', { name: 'Analyst' }))
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).triggers).toHaveLength(0)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', authorizeButton))
    await host.settled()
  })
  const triggers = () => host.ctx.spaceRegistry.snapshot(host.space.id).triggers
  const authorized = triggers()
  expect(authorized).toEqual([
    expect.objectContaining({ propertyId: property.id, agentId: agent.agent.id, authorizedBy: 'owner' }),
  ])
  const execute = vi.spyOn(host.controller, 'executePropertyButton')
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }))
    await host.settled()
  })

  fireEvent.click(screen.getByRole('tab', { name: gallery.name }))
  const card = within(screen.getByRole('article'))
  const configButton = card.getByRole('button', configure)
  fireEvent.click(configButton)
  fireEvent.click(screen.getByRole('option', { name: agent.agent.name }))
  fireEvent.keyDown(screen.getByRole('button', authorizeButton), { key: 'Escape' })
  expect(screen.queryByRole('listbox', { name: en['property.chooseAgent'] })).toBeNull()
  expect(authorize).toHaveBeenCalledTimes(1)
  expect(triggers()).toEqual(authorized)

  fireEvent.click(configButton)
  fireEvent.click(screen.getByRole('option', { name: agent.agent.name }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', authorizeButton))
    await host.settled()
  })
  const authorization = { spaceId: host.space.id, databasePageId: host.page.id,
    propertyId: property.id, agentId: agent.agent.id, authorizedBy: 'owner' }
  expect(authorize.mock.calls).toEqual([[authorization], [authorization]])
  expect(triggers()).toEqual(authorized)
  await act(async () => {
    fireEvent.click(card.getByRole('button', { name: 'Analyze' }))
    await host.settled()
  })
  const run = { pageId: row.page.id, propertyId: property.id, actorId: 'owner' }
  expect(execute.mock.calls).toEqual([[run], [run]])
  const snapshot = host.ctx.spaceRegistry.snapshot(host.space.id)
  expect(
    snapshot.comments.filter(comment => comment.pageId === row.page.id && comment.parentId === null),
  ).toHaveLength(2)
  expect(
    snapshot.receipts.filter(
      receipt => receipt.operation === 'property-button' && receipt.status === 'succeeded',
    ),
  ).toHaveLength(2)
  await host.ctx.spaceRegistry.setMember(host.space.id, 'editor', 'admin')
  await host.ctx.spaceRegistry.removeMember(host.space.id, 'owner', 'editor')
  await expect(
    host.controller.executePropertyButton({ pageId: row.page.id, propertyId: property.id, actorId: 'editor' }),
  ).rejects.toThrow()
})

it('renames a row in place and selects real related pages and members by label', async () => {
  const host = await database()
  await host.controller.addProperty({
    actorId: 'owner',
    expectedRevision: host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .databases.find(database => database.pageId === host.page.id)!.revision,
    pageId: host.page.id,
    name: 'Related page',
    type: 'relation',
  })
  await host.controller.addProperty({
    actorId: 'owner',
    expectedRevision: host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .databases.find(database => database.pageId === host.page.id)!.revision,
    pageId: host.page.id,
    name: 'Assignee',
    type: 'person',
  })
  const target = await host.controller.createPage({
    spaceId: host.space.id,
    title: 'Reference measurements',
    kind: 'content',
    bodyKind: 'prose',
    mediaType: 'text/plain',
  })
  const person = await host.controller.inviteMember({
    spaceId: host.space.id,
    actorId: 'owner',
    name: 'Ada',
    role: 'member',
    password: 'local-test-password',
  })
  const row = await host.controller.submitForm({
    databasePageId: host.page.id,
    actorId: 'owner',
    title: 'Editable',
    values: [],
  })
  host.refresh()
  const title = screen.getByRole('textbox', { name: 'Rename Editable' })
  await act(async () => {
    fireEvent.change(title, { target: { value: 'Renamed measurement' } })
    fireEvent.blur(title)
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.getPage(row.page.id)?.title).toBe('Renamed measurement')
  const scope = within(screen.getByRole('button', { name: 'Renamed measurement' }).closest('tr')!)
  fireEvent.click(scope.getByRole('button', { name: 'Related page' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: 'Reference measurements' }))
    await host.settled()
  })
  fireEvent.click(scope.getByRole('button', { name: 'Assignee' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: 'Ada' }))
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).propertyValues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ pageId: row.page.id, text: target.page.id }),
      expect.objectContaining({ pageId: row.page.id, text: person.member.principalId }),
    ]),
  )
  const renamed = screen.getByRole('textbox', { name: 'Rename Renamed measurement' })
  fireEvent.change(renamed, { target: { value: 'Discarded' } })
  fireEvent.keyDown(renamed, { key: 'Escape' })
  expect(host.ctx.spaceRegistry.getPage(row.page.id)?.title).toBe('Renamed measurement')
  await host.ctx.spaceRegistry.removeMember(host.space.id, 'owner', person.member.principalId)
  host.refresh()
  expect(
    within(scope.getByRole('button', { name: 'Assignee' })).getByText('Unavailable option'),
  ).toBeTruthy()
})

it('suggests stored multi-select values and clears the edited row without changing other rows', async () => {
  const host = await database()
  await host.controller.addProperty({
    actorId: 'owner',
    expectedRevision: host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .databases.find(database => database.pageId === host.page.id)!.revision,
    pageId: host.page.id,
    name: 'Labels',
    type: 'multi-select',
  })
  const property = host.ctx.spaceRegistry
    .snapshot(host.space.id)
    .databases[0]!.properties.find(item => item.name === 'Labels')!
  const { page: existing } = await host.controller.submitForm({
    databasePageId: host.page.id,
    actorId: 'owner',
    title: 'Existing',
    values: [{ propertyId: property.id, text: 'Reviewed, Published' }],
  })
  const row = await host.controller.submitForm({
    databasePageId: host.page.id,
    actorId: 'owner',
    title: 'New',
    values: [],
  })
  host.refresh()
  const setProperty = vi.spyOn(host.controller, 'setProperty')
  const scope = within(screen.getByRole('button', { name: 'New' }).closest('tr')!)
  const labels = scope.getByRole('button', { name: 'Labels' })
  fireEvent.click(labels)
  expect(screen.getByRole('option', { name: 'Reviewed' })).toBeTruthy()
  expect(screen.getByRole('option', { name: 'Published' })).toBeTruthy()
  fireEvent.pointerDown(screen.getByRole('columnheader', { name: 'Labels' }))
  expect(labels.getAttribute('aria-expanded')).toBe('false')
  expect(setProperty).not.toHaveBeenCalled()
  fireEvent.click(labels)
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: 'Reviewed' }))
    await host.settled()
  })
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Search or create an option' }), { target: { value: 'New label' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create “New label”' }))
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).propertyValues).toContainEqual(
    expect.objectContaining({
      pageId: row.page.id,
      propertyId: property.id,
      text: 'Reviewed, New label',
    }),
  )
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: 'Reviewed', selected: true }))
    await host.settled()
  })
  expect(within(labels).getByText('New label')).toBeDefined()
  expect(within(labels).queryByText('Reviewed')).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: en['db.none'] }))
    await host.settled()
  })
  const target = { pageId: row.page.id, propertyId: property.id, actorId: 'owner' }
  expect(setProperty.mock.calls).toEqual([
    [{ ...target, text: 'Reviewed', expectedText: null }],
    [{ ...target, text: 'Reviewed, New label', expectedText: 'Reviewed' }],
    [{ ...target, text: 'New label', expectedText: 'Reviewed, New label' }],
    [{ ...target, text: '', expectedText: 'New label' }],
  ])
  expect(labels.getAttribute('aria-expanded')).toBe('false')
  expect(within(labels).getByText(en['database.emptyValue'])).toBeDefined()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).propertyValues).toEqual(expect.arrayContaining([
    expect.objectContaining({ pageId: row.page.id, propertyId: property.id, text: '' }),
    expect.objectContaining({ pageId: existing.id, propertyId: property.id, text: 'Reviewed, Published' }),
  ]))
})

it('retains the original cell revision and draft through competing edits and rejected saves', async () => {
  const host = await database()
  const propertyId = host.definition.database.properties[0]!.id
  await host.controller.submitForm({
    actorId: 'owner',
    databasePageId: host.page.id,
    title: 'Concurrent',
    values: [{ propertyId, text: '4' }],
  })
  host.refresh()
  const row = host.ctx.spaceRegistry.snapshot(host.space.id).pages.find(item => item.parentId === host.page.id)!
  const input = screen.getByRole('spinbutton', { name: 'Reading' })
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: '7' } })
  await host.controller.setProperty({ pageId: row.id, propertyId, text: '9', actorId: 'owner', expectedText: '4' })
  host.refresh()
  expect(screen.getByRole('spinbutton', { name: 'Reading' })).toBe(input)
  expect(input.getAttribute('value')).toBe('7')
  await act(async () => {
    fireEvent.blur(input)
    await host.settled()
  })
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(input.getAttribute('value')).toBe('7')
  expect(
    host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .propertyValues.find(value => value.pageId === row.id && value.propertyId === propertyId)?.text,
  ).toBe('9')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input.getAttribute('value')).toBe('9')
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: '10' } })
  await act(async () => {
    fireEvent.blur(input)
    await host.settled()
  })
  expect(input.getAttribute('aria-invalid')).toBe('false')
  expect(
    host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .propertyValues.find(value => value.pageId === row.id && value.propertyId === propertyId)?.text,
  ).toBe('10')
})

it('distinguishes an absent cell from a concurrently saved empty string', async () => {
  const host = await database()
  const propertyId = host.definition.database.properties[0]!.id
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Empty', values: [] })
  host.refresh()
  const row = host.ctx.spaceRegistry.snapshot(host.space.id).pages.find(item => item.parentId === host.page.id)!
  const input = screen.getByRole('spinbutton', { name: 'Reading' })
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: '6' } })
  await host.controller.setProperty({ pageId: row.id, propertyId, text: '', actorId: 'owner', expectedText: null })
  host.refresh()
  await act(async () => {
    fireEvent.blur(input)
    await host.settled()
  })
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(input.getAttribute('value')).toBe('6')
  expect(
    host.ctx.spaceRegistry
      .snapshot(host.space.id)
      .propertyValues.find(value => value.pageId === row.id && value.propertyId === propertyId)?.text,
  ).toBe('')
})

it('selects and opens a real file page without offering ordinary prose as files', async () => {
  const host = await database()
  await host.controller.addProperty({ actorId: 'owner', expectedRevision: 0, pageId: host.page.id, name: 'Attachment', type: 'file' })
  const property = host.ctx.spaceRegistry.snapshot(host.space.id).databases[0]!.properties.find(item => item.name === 'Attachment')!
  const file = await host.controller.createPage({ spaceId: host.space.id, title: 'notes.txt', kind: 'content', bodyKind: 'file', mediaType: 'text/plain', text: 'Measured result' })
  const row = await host.controller.submitForm({ databasePageId: host.page.id, actorId: 'owner', title: 'Measurement', values: [] })
  host.refresh()
  const scope = within(screen.getByRole('button', { name: 'Measurement' }).closest('tr')!)
  fireEvent.click(scope.getByRole('button', { name: 'Attachment' }))
  expect(screen.queryByRole('option', { name: 'Results' })).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: 'notes.txt' }))
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).propertyValues).toContainEqual(
    expect.objectContaining({ pageId: row.page.id, propertyId: property.id, text: file.page.id }),
  )
  fireEvent.click(scope.getByRole('button', { name: 'Open page' }))
  expect(host.openedPage()).toBe(file.page.id)
})

it('recovers a conflicting cell draft that reaches an already-mounted Gallery card', async () => {
  const host = await api()
  let view: ReturnType<typeof render> | undefined
  try {
    const space = await host.space.createSpace('Shared station reports')
    const controller = host.ctx.spaceController
    const { page: catalog } = await controller.createPage({ spaceId: space.id, actorId: 'owner', kind: 'organization',
      title: 'Station readings', bodyKind: 'prose', mediaType: 'text/plain' })
    const { database } = await controller.defineDatabase({ pageId: catalog.id, actorId: 'owner',
      properties: [{ name: 'Reading', type: 'number' }] })
    const property = database.properties[0]
    if (property === undefined) throw new Error('The database did not retain the Reading column')
    const { page: row } = await controller.submitForm({ databasePageId: catalog.id, actorId: 'owner',
      title: 'Morning reading', values: [{ propertyId: property.id, text: '4' }] })
    const { view: gallery } = await controller.saveView({ spaceId: space.id, databasePageId: catalog.id, actorId: 'owner',
      name: 'Station Gallery', kind: 'gallery', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
    const write = vi.fn(host.api.setProperty)
    const store = new SpaceScreenStore({ ...host.api, setProperty: write })
    await store.refresh()
    await store.selectPage(catalog.id)
    store.selectDatabaseView(gallery.id)
    const actions = createSpaceActions(store)
    const unused = (): never => { throw new Error('The Gallery fixture requested an unrelated action') }
    function Gallery() {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      const snapshot = state.snapshot
      if (snapshot === null) throw new Error('The Gallery did not have a saved snapshot')
      return <SpaceDatabaseView databaseId={catalog.id} pages={snapshot.pages}
        properties={database.properties} schemaRevision={database.revision} values={snapshot.propertyValues} members={[]}
        dependencies={snapshot.dependencies} views={snapshot.views} selectedViewId={state.selectedViewId}
        onSelectView={actions.selectDatabaseView} cellDrafts={state.cellDrafts} onCell={actions.setCell}
        onDiscardCell={actions.discardCellDraft} titleDrafts={state.titleDrafts} onRename={actions.renamePage}
        onTitleDraft={actions.updateTitleDraft} onDiscardTitleDraft={actions.discardTitleDraft}
        t={translate} onAddRow={unused} onButton={unused} onOpen={unused} />
    }
    view = render(<Gallery />)
    expect(screen.getByRole('tab', { name: gallery.name, selected: true })).toBeDefined()
    const input = { name: property.name }
    const card = within(screen.getByRole('article'))
    const mounted = card.getByRole('spinbutton', input)
    expect(mounted).toHaveProperty('value', '4')
    expect(mounted.getAttribute('aria-invalid')).toBe('false')

    const target = { pageId: row.id, propertyId: property.id, actorId: 'owner' }
    await controller.setProperty({ ...target, text: '9', expectedText: '4' })
    await act(async () => {
      expect(await actions.setCell(row.id, property.id, '7', '4')).toBe(false)
    })
    expect(card.getByRole('spinbutton', input)).toBe(mounted)
    expect(mounted).toHaveProperty('value', '7')
    expect(mounted.getAttribute('aria-invalid')).toBe('true')
    await act(async () => { await store.refresh() })
    fireEvent.click(card.getByRole('button', { name: en['editor.restoreServer'] }))
    expect(mounted).toHaveProperty('value', '9')
    expect(mounted.getAttribute('aria-invalid')).toBe('false')
    expect(store.getSnapshot().cellDrafts[row.id]).toBeUndefined()
    expect(write).toHaveBeenCalledExactlyOnceWith({ ...target, text: '7', expectedText: '4', previewId: null })
    expect(host.space.snapshot(space.id).propertyValues).toContainEqual(expect.objectContaining({
      pageId: row.id, propertyId: property.id, text: '9',
    }))
  } finally {
    view?.unmount()
    await host.dispose()
  }
})

it('opens an inherited relation from row properties after dismissing its schema menu', async () => {
  const host = await api()
  let opening: Promise<void> | undefined
  let view: ReturnType<typeof render> | undefined
  try {
    const space = await host.space.createSpace('Lab records')
    const controller = host.ctx.spaceController
    const record = { spaceId: space.id, actorId: 'owner', bodyKind: 'prose', mediaType: 'text/plain' } as const
    const { page: databasePage } = await controller.createPage({ ...record, kind: 'organization', title: 'Station reports' })
    const { database } = await controller.defineDatabase({ pageId: databasePage.id, actorId: 'owner',
      properties: [{ name: 'Reading', type: 'number' }] })
    const relationName = 'Reference record'
    const { propertyId: relationId } = await controller.savePropertyDefinition({
      pageId: databasePage.id, scope: 'database', actorId: 'owner',
      expectedRevision: database.revision, name: relationName, type: 'relation', icon: '🔗',
    })
    if (relationId === null) throw new Error('The database did not retain the relation column')
    const definition = host.space.snapshot(space.id).databases.find(item => item.pageId === databasePage.id)
    const { page: linked, revision } = await controller.createPage({ ...record, kind: 'content', title: 'Meter calibration',
      text: 'The meter was recalibrated before the survey.' })
    const { page: row } = await controller.submitForm({ databasePageId: databasePage.id, actorId: 'owner',
      title: 'Station report', values: [{ propertyId: relationId, text: linked.id }] })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectPage(row.id)
    const actions = createSpaceActions(store)
    function Fields() {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      if (state.snapshot === null) throw new Error('The row properties did not have a snapshot')
      return <SpacePageAttributes page={row} snapshot={state.snapshot} avatars={state.avatars} actions={actions}
        t={translate} onOpen={(id) => { opening = store.selectPage(id) }} />
    }
    view = render(<Fields />)
    const fields = within(screen.getByRole('region', { name: en['page.properties'] }))
    const menu = { name: translate('property.actions', { name: relationName }) }
    const edit = { name: en['property.edit'] }
    fireEvent.click(fields.getByRole('button', menu))
    const editItem = await screen.findByRole('menuitem', edit, { timeout: 5000 })
    fireEvent.keyDown(editItem, { key: 'Escape' })
    expect(screen.queryByRole('menuitem', edit)).toBeNull()
    expect(store.getSnapshot().pageId).toBe(row.id)

    await act(async () => {
      fireEvent.click(fields.getByRole('button', { name: linked.title }))
      if (opening === undefined) throw new Error('The relation did not open its linked page')
      await opening
    })
    const selected = store.getSnapshot()
    expect(selected).toMatchObject({ pageId: linked.id, body: { kind: 'text', text: 'The meter was recalibrated before the survey.' } })
    expect(selected.snapshot?.pages.find(item => item.id === linked.id)?.headRevisionId).toBe(revision.id)
    const snapshot = host.space.snapshot(space.id)
    expect(snapshot.databases.find(item => item.pageId === databasePage.id)).toEqual(definition)
    expect(snapshot.propertyValues).toContainEqual(expect.objectContaining({ pageId: row.id, propertyId: relationId, text: linked.id }))
  } finally {
    view?.unmount()
    if (opening !== undefined) await Promise.allSettled([opening])
    await host.dispose()
  }
})

it('keeps the view name and selection when the SQLite service is unavailable', async () => {
  const host = await database()
  fireEvent.click(screen.getByRole('button', { name: 'Create view' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), {
    target: { value: 'Keep this view name' },
  })
  const selected = screen.getByRole('tab', { selected: true }).textContent
  await host.ctx.fiber.dispose()
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'Create view' }).at(-1)!)
    try { await host.settled() } catch (error) {
      // The closed real storage service rejects the view write.
      expect(error).toBeInstanceOf(Error)
    }
  })
  expect(screen.getByRole('textbox', { name: 'View name' }).getAttribute('value')).toBe('Keep this view name')
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe(selected)
  expect(screen.getAllByRole('button', { name: 'Create view' }).at(-1)!.hasAttribute('disabled')).toBe(false)
})


it('creates an icon-labeled date column and commits only changed dates from the table', async () => {
  const host = await database()
  const { page: record } = await host.controller.submitForm({
    databasePageId: host.page.id, actorId: 'owner', title: 'Station observation', values: [],
  })
  await act(async () => { host.refresh() })

  const view = within(screen.getByRole('region', { name: en['database.title'] }))
  const titleColumn = view.getByRole('button', { name: en['title.placeholder'] })
  const viewBefore = host.ctx.spaceRegistry.snapshot(host.space.id).views
  fireEvent.click(titleColumn)
  const name = { name: en['db.columnName'] }
  fireEvent.change(screen.getByRole('textbox', name), { target: { value: 'Temporary title' } })
  fireEvent.keyDown(screen.getByRole('textbox', name), { key: 'Escape' })
  expect(screen.queryByRole('textbox', name)).toBeNull()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views).toEqual(viewBefore)

  fireEvent.click(within(view.getAllByRole('columnheader').at(-1)!).getByRole('button', { name: en['page.properties'] }))
  const columnName = 'Observed on'
  fireEvent.change(screen.getByRole('textbox', name), { target: { value: columnName } })
  fireEvent.click(screen.getByRole('button', { name: en['property.type'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['property.type.date'] }, { timeout: 5000 }))
  fireEvent.click(screen.getByRole('button', { name: en['page.icon'] }))
  fireEvent.change(await screen.findByLabelText('Search icons'), { target: { value: 'clock' } })
  fireEvent.click(await screen.findByRole('button', { name: 'time' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: en['body.save'] }))
    await host.settled()
  })
  const snapshot = () => host.ctx.spaceRegistry.snapshot(host.space.id)
  const column = snapshot().databases.find(item => item.pageId === host.page.id)?.properties.find(item => item.name === columnName)
  if (column === undefined) throw new Error('The new date column was unavailable')
  expect(column).toMatchObject({ type: 'date', icon: 'icon:lucide:clock:default' })

  const row = view.getByRole('button', { name: record.title }).closest('tr')
  if (row === null) throw new Error('The observation did not render a table row')
  const date = within(row).getByLabelText<HTMLInputElement>(columnName)
  expect(date.type).toBe('date')
  const save = vi.spyOn(host.controller, 'setProperty')
  const observed = '2026-11-09'
  await act(async () => {
    date.focus()
    fireEvent.change(date, { target: { value: observed } })
    fireEvent.keyDown(date, { key: 'Enter' })
    await host.settled()
  })
  const request = { pageId: record.id, propertyId: column.id, text: observed, actorId: 'owner', expectedText: null }
  expect(save).toHaveBeenCalledExactlyOnceWith(request)
  expect(date).toHaveProperty('value', observed)

  const originalValues = snapshot().propertyValues
  await act(async () => {
    date.focus()
    fireEvent.change(date, { target: { value: '2026-11-10' } })
    fireEvent.change(date, { target: { value: observed } })
    fireEvent.keyDown(date, { key: 'Enter' })
    await host.settled()
  })
  expect(save).toHaveBeenCalledExactlyOnceWith(request)
  expect(snapshot().propertyValues).toEqual(originalValues)
  expect(originalValues).toContainEqual(expect.objectContaining({ pageId: record.id, propertyId: column.id, text: observed }))
})

it('creates columns and retries a stale column save against the reopened schema', async () => {
  const host = await database()
  const reading = host.definition.database.properties[0]
  if (reading === undefined) throw new Error('The database did not retain the reading column')
  const { page: sample } = await host.controller.submitForm({
    actorId: 'owner', databasePageId: host.page.id, title: 'Calibrated sample', values: [{ propertyId: reading.id, text: '24' }],
  })
  const snapshot = () => host.ctx.spaceRegistry.snapshot(host.space.id)
  const schema = () => snapshot().databases.find(item => item.pageId === host.page.id)
  const columnName = { name: en['db.columnName'] }
  await act(async () => { host.refresh() })
  fireEvent.click(screen.getByRole('button', { name: translate('property.actions', { name: 'Reading' }) }))
  fireEvent.change(screen.getByRole('textbox', { name: en['db.columnName'] }), { target: { value: 'Distance' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['body.save'] })); await host.settled() })
  expect(schema()?.properties.find(item => item.id === reading.id)?.name).toBe('Distance')
  expect(screen.getByRole('columnheader', { name: 'Distance' })).toBeTruthy()
  fireEvent.click(within(screen.getAllByRole('columnheader').at(-1)!).getByRole('button'))
  fireEvent.change(screen.getByRole('textbox', { name: en['db.columnName'] }), { target: { value: 'Notes' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['body.save'] })); await host.settled() })
  const before = schema()
  if (before === undefined) throw new Error('The edited schema was unavailable')
  expect(before.properties.map(property => property.name)).toEqual(['Distance', 'Checked', 'Notes'])
  fireEvent.click(screen.getByRole('button', { name: translate('property.actions', { name: 'Distance' }) }))
  const changed = await host.controller.savePropertyDefinition({ pageId: host.page.id, scope: 'database', actorId: 'owner',
    expectedRevision: before.revision, propertyId: reading.id, name: 'Remote distance', type: 'number', icon: '📏' })
  expect(changed).toMatchObject({ revision: before.revision + 1, previewId: null })
  const current = schema()
  const sampleValue = { pageId: sample.id, propertyId: reading.id, text: '24' }
  const proposed = 'Survey distance'
  fireEvent.change(screen.getByRole('textbox', columnName), { target: { value: proposed } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['body.save'] })); await host.settled() })
  expect(screen.getByRole('alert').textContent).toBe(en['editor.saveFailed'])
  expect(screen.getByRole('textbox', columnName)).toHaveProperty('value', proposed)
  expect(schema()).toEqual(current)
  expect(snapshot().propertyValues).toContainEqual(expect.objectContaining(sampleValue))

  await act(async () => { host.refresh() })
  fireEvent.pointerDown(screen.getByRole('columnheader', { name: 'Remote distance' }))
  expect(screen.getByRole('textbox', columnName)).toHaveProperty('value', proposed)
  fireEvent.click(screen.getByRole('button', { name: translate('property.actions', { name: 'Remote distance' }) }))
  const reopened = screen.getByRole('textbox', columnName)
  expect(reopened).toHaveProperty('value', 'Remote distance')
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(reopened, { target: { value: proposed } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['body.save'] })); await host.settled() })
  expect(screen.queryByRole('textbox', columnName)).toBeNull()
  expect(screen.getByRole('columnheader', { name: proposed })).toBeDefined()
  expect(schema()?.revision).toBe(before.revision + 2)
  expect(schema()?.properties.find(item => item.id === reading.id)).toMatchObject({ name: proposed, type: 'number', icon: '📏' })
  expect(snapshot().propertyValues).toContainEqual(expect.objectContaining(sampleValue))
})

it('persists chart types and numeric measures while sharing the same records across views', async () => {
  const host = await database()
  const reading = host.definition.database.properties[0]!.id
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'A', values: [{ propertyId: reading, text: '12' }] })
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'B', values: [{ propertyId: reading, text: '8' }] })
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id,
    viewId: host.definition.view.id, name: 'Totals', kind: 'chart', chartPropertyId: reading, chartType: 'bar',
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
  await act(async () => { host.refresh() })
  expect(within(screen.getByRole('figure', { name: 'Reading' })).getByRole('cell', { name: '20' })).toBeTruthy()
  const selectedView = () => host.ctx.spaceRegistry.snapshot(host.space.id).views.find(view => view.id === host.definition.view.id)
  const selectMeasure = async (name: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: en['db.measure'] }))
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name }, { timeout: 5000 }))
      await host.settled()
    })
  }
  await selectMeasure(en['db.count'])
  expect(selectedView()?.chartPropertyId).toBeNull()
  expect(within(screen.getByRole('figure', { name: en['db.count'] })).getByRole('cell', { name: '2' })).toBeDefined()
  await selectMeasure('Reading')
  expect(selectedView()?.chartPropertyId).toBe(reading)
  expect(within(screen.getByRole('figure', { name: 'Reading' })).getByRole('cell', { name: '20' })).toBeDefined()

  fireEvent.click(screen.getByRole('button', { name: en['db.chartType'] }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en['db.line'] })); await host.settled() })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views[0]!.chartType).toBe('line')
  expect(within(screen.getByRole('figure', { name: 'Reading' })).getByRole('cell', { name: '20' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['db.chartType'] }))
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en['db.donut'] })); await host.settled() })
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views[0]!.chartType).toBe('donut')
  expect(within(screen.getByRole('figure', { name: 'Reading' })).getByRole('img', { name: 'Reading' })).toBeTruthy()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).pages.filter(page => page.parentId === host.page.id)).toHaveLength(2)
})


it('keeps zero and negative donut values visible until a table edit makes the chart valid', async () => {
  const host = await database()
  const { controller, definition } = host
  const reading = definition.database.properties[0]
  const { propertyId: station } = await controller.savePropertyDefinition({ pageId: host.page.id, scope: 'database', actorId: 'owner',
    expectedRevision: definition.database.revision, name: 'Station', type: 'text' })
  if (reading === undefined || station === null) throw new Error('The chart needs a numeric measure and a grouping column')
  const submitSample = (title: string, group: string) => controller.submitForm({
    actorId: 'owner', databasePageId: host.page.id, title,
    values: [{ propertyId: reading.id, text: '0' }, { propertyId: station, text: group }],
  })
  const { page: north } = await submitSample('North sample', 'North')
  const { page: south } = await submitSample('South sample', 'South')
  const { view: donut } = await controller.saveView({
    actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id, name: 'Sample shares', kind: 'chart',
    chartPropertyId: reading.id, chartType: 'donut', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: station,
  })
  const snapshot = () => host.ctx.spaceRegistry.snapshot(host.space.id)
  await act(async () => { host.refresh() })

  const openDonut = () => {
    fireEvent.click(screen.getByRole('tab', { name: donut.name }))
    return within(screen.getByRole('figure', { name: reading.name }))
  }
  const editReading = async (sample: typeof north, text: string): Promise<void> => {
    fireEvent.click(screen.getByRole('tab', { name: definition.view.name }))
    const row = screen.getByRole('button', { name: sample.title }).closest('tr')
    if (row === null) throw new Error('The sample did not render a table row')
    const input = within(row).getByRole('spinbutton', { name: reading.name })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: text } })
    await act(async () => {
      fireEvent.blur(input)
      await host.settled()
    })
    expect(snapshot().propertyValues).toContainEqual(expect.objectContaining({
      pageId: sample.id, propertyId: reading.id, text,
    }))
  }

  const values = (chart: ReturnType<typeof openDonut>, northValue: string, southValue: string): void => {
    expect(chart.getByRole('row', { name: `North ${northValue}` })).toBeDefined()
    expect(chart.getByRole('row', { name: `South ${southValue}` })).toBeDefined()
  }

  const zero = openDonut()
  expect(zero.getByRole('status').textContent).toBe(en['db.donutPositive'])
  values(zero, '0', '0')
  expect(zero.queryByRole('img', { name: reading.name })).toBeNull()

  await editReading(south, '5')
  await editReading(north, '-4')
  const mixed = openDonut()
  expect(mixed.getByRole('status').textContent).toBe(en['db.donutPositive'])
  values(mixed, '-4', '5')
  expect(mixed.queryByRole('img', { name: reading.name })).toBeNull()

  await editReading(north, '3')
  const recovered = openDonut()
  expect(recovered.getByRole('img', { name: reading.name })).toBeDefined()
  expect(recovered.queryByRole('status')).toBeNull()
  values(recovered, '3', '5')
  expect(snapshot().views.find(view => view.id === donut.id)).toEqual(donut)
})

it('keeps status independent and persists an optional assignee column per view', async () => {
  const host = await database()
  expect(screen.getByRole('columnheader', { name: en['database.status'] })).toBeTruthy()
  expect(screen.queryByRole('columnheader', { name: en['task.assignee'] })).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: en['db.showAssignee'] })); await host.settled() })
  expect(screen.getByRole('columnheader', { name: en['task.assignee'] })).toBeTruthy()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views[0]!.showAssignee).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en['title.placeholder'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['db.columnName'] }), { target: { value: 'Measurement' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['body.save'] })); await host.settled() })
  expect(screen.getByRole('columnheader', { name: 'Measurement' })).toBeTruthy()
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views[0]!.titleName).toBe('Measurement')
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).databases[0]!.properties).toHaveLength(2)
})

it('submits a saved view once, ignores IME Enter, and drops a cell edit abandoned while it saves', async () => {
  const host = await database()
  const saveView = vi.spyOn(host.controller, 'saveView')
  fireEvent.click(screen.getByRole('button', { name: en['database.saveView'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['database.viewName'] }), { target: { value: 'Once only' } })
  const form = screen.getByRole('textbox', { name: en['database.viewName'] }).closest('form')
  if (form === null) throw new Error('The saved view name is not inside its form')
  fireEvent.submit(form)
  fireEvent.submit(form)
  await act(async () => { await host.settled() })
  expect(saveView).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('tab', { name: 'Once only' }).getAttribute('aria-selected')).toBe('true')

  const propertyId = host.definition.database.properties[0]!.id
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Probe', values: [{ propertyId, text: '4' }] })
  await act(async () => { host.refresh() })
  const setProperty = vi.spyOn(host.controller, 'setProperty')
  const input = screen.getByRole('spinbutton', { name: 'Reading' })
  input.focus()
  fireEvent.change(input, { target: { value: '8' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(document.activeElement).toBe(input)
  expect(setProperty).not.toHaveBeenCalled()

  await act(async () => {
    fireEvent.blur(input)
    fireEvent.blur(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    await host.settled()
  })
  expect(setProperty).toHaveBeenCalledTimes(1)
})

it('closes an untouched column editor when the pointer leaves it', async () => {
  const host = await database()
  const columnName = { name: en['db.columnName'] }
  fireEvent.click(screen.getByRole('button', { name: translate('property.actions', { name: 'Reading' }) }))
  expect(screen.getByRole('textbox', columnName)).toBeTruthy()
  fireEvent.pointerDown(screen.getByRole('columnheader', { name: 'Checked' }))
  expect(screen.queryByRole('textbox', columnName)).toBeNull()
  const schema = host.ctx.spaceRegistry.snapshot(host.space.id).databases.find(item => item.pageId === host.page.id)
  expect(schema?.properties.map(item => item.name)).toEqual(['Reading', 'Checked'])
})

it('hands column creation to the properties page when the host offers no schema editor', async () => {
  const host = await database({ readonlySchema: true })
  expect(host.propertiesOpened()).toBe(false)
  fireEvent.click(within(screen.getAllByRole('columnheader').at(-1)!).getByRole('button'))
  expect(host.propertiesOpened()).toBe(true)
  expect(screen.queryByRole('textbox', { name: en['db.columnName'] })).toBeNull()
})

it('keeps an open column editor unsaved when the host withdraws schema editing before submit', async () => {
  const host = await database()
  const columnName = { name: en['db.columnName'] }
  fireEvent.click(screen.getByRole('button', { name: translate('property.actions', { name: 'Reading' }) }))
  fireEvent.change(screen.getByRole('textbox', columnName), { target: { value: 'Renamed reading' } })
  host.withdrawSchemaEditor()
  fireEvent.submit(screen.getByRole('textbox', columnName).closest('form')!)
  await host.settled()
  expect(screen.getByRole<HTMLInputElement>('textbox', columnName).value).toBe('Renamed reading')
  const schema = host.ctx.spaceRegistry.snapshot(host.space.id).databases.find(item => item.pageId === host.page.id)
  expect(schema?.properties.map(item => item.name)).toEqual(['Reading', 'Checked'])
})

type Host = Awaited<ReturnType<typeof database>>

async function pickControl(host: Host, control: 'filter' | 'sort' | 'group', name: string): Promise<void> {
  const label = en[`database.${control}`]
  const trigger = screen.getByRole('button', { name: label })
  fireEvent.click(trigger)
  fireEvent.click(screen.getAllByRole('button', { name: label }).at(-1)!)
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })); await host.settled() })
  fireEvent.click(trigger)
}

it('orders unassigned rows first by assignee, clears a control to none and toggles the add-view menu closed', async () => {
  const host = await database()
  const agent = await host.ctx.spaceRegistry.upsertAgent({ spaceId: host.space.id, name: 'Sorter', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const parent = { spaceId: host.space.id, parentId: host.page.id, actorId: 'owner', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain' } as const
  await host.controller.createPage({ ...parent, title: 'Assigned one', assigneeAgentId: agent.id,
    taskAgreement: { requestId: 'sorted-1', objective: 'Check', acceptanceCriteria: 'Done' } })
  await host.controller.createPage({ ...parent, title: 'Loose one' })
  await host.controller.createPage({ ...parent, title: 'Loose two' })
  await host.controller.createPage({ ...parent, title: 'Assigned two', assigneeAgentId: agent.id,
    taskAgreement: { requestId: 'sorted-2', objective: 'Check', acceptanceCriteria: 'Done' } })
  await act(async () => { host.refresh() })
  const order = () => screen.getAllByRole('button', { name: /^(Assigned|Loose) (one|two)$/u }).map(button => button.getAttribute('aria-label'))
  await pickControl(host, 'sort', en['task.assignee'])
  expect(order().slice(0, 2).sort()).toEqual(['Loose one', 'Loose two'])
  expect(order().slice(2).sort()).toEqual(['Assigned one', 'Assigned two'])
  await pickControl(host, 'sort', en['db.none'])
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views.find(view => view.id === host.definition.view.id))
    .toMatchObject({ sortPropertyId: null })
  const add = screen.getByRole('button', { name: en['database.saveView'] })
  fireEvent.click(add)
  expect(screen.getByRole('textbox', { name: en['database.viewName'] })).toBeTruthy()
  fireEvent.click(add)
  expect(screen.queryByRole('textbox', { name: en['database.viewName'] })).toBeNull()
  const reading = host.definition.database.properties[0]!.id
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id, viewId: host.definition.view.id,
    name: host.definition.view.name, kind: 'table', showAssignee: true, filterPropertyId: null, filterEquals: null,
    sortPropertyId: null, groupPropertyId: reading })
  await act(async () => { host.refresh() })
  expect(screen.getAllByRole('cell', { name: en['database.emptyValue'] }).find(cell => cell.hasAttribute('colspan'))?.getAttribute('colspan'))
    .toBe(String(2 + 4 + Object.keys(STANDARD_TASK_PROPERTY_IDS).length))
})

it('applies a control change to the saved view even when the page lists no views', async () => {
  const host = await database({ noViews: true })
  const reading = host.definition.database.properties[0]!
  await pickControl(host, 'group', reading.name)
  expect(host.ctx.spaceRegistry.snapshot(host.space.id).views).toContainEqual(
    expect.objectContaining({ databasePageId: host.page.id, groupPropertyId: reading.id }))
})

it('draws a grouped Table without assignment or button configuration and labels empty groups', async () => {
  const host = await database({ bare: true })
  const reading = host.definition.database.properties[0]!
  const button = await host.controller.savePropertyDefinition({ pageId: host.page.id, scope: 'database', actorId: 'owner',
    expectedRevision: host.definition.database.revision, name: 'Run', type: 'button' })
  expect(button.propertyId).not.toBeNull()
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Valued', values: [{ propertyId: reading.id, text: '3' }] })
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Blank', values: [] })
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id, viewId: host.definition.view.id,
    name: host.definition.view.name, kind: 'table', filterPropertyId: databaseSystemFields.assignee, filterEquals: null,
    sortPropertyId: null, groupPropertyId: reading.id })
  await act(async () => { host.refresh() })
  expect(screen.getAllByRole('cell', { name: en['database.emptyValue'] }).find(cell => cell.hasAttribute('colspan'))?.getAttribute('colspan'))
    .toBe(String(3 + 3))
  fireEvent.click(screen.getByRole('button', { name: en['database.filter'] }))
  fireEvent.click(screen.getByRole('button', { name: en['db.equals'] }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en['agent.unassigned']])
})

it('sums a saved chart measure over blank and non-numeric cells as zero', async () => {
  const host = await database()
  const reading = host.definition.database.properties[0]!.id
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Measured', values: [{ propertyId: reading, text: '12' }] })
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Blank', values: [] })
  const { page: invalid } = await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Invalid', values: [] })
  await host.ctx.spaceRegistry.setProperty(invalid.id, reading, 'not a number', 'owner', null)
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id,
    viewId: host.definition.view.id, name: 'Totals', kind: 'chart', chartPropertyId: reading,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
  await act(async () => { host.refresh() })
  expect(within(screen.getByRole('figure', { name: 'Reading' })).getByRole('cell', { name: '12' })).toBeTruthy()
})

it('draws a query collection chart as a bar until another chart type is chosen', async () => {
  const host = await database({ query: true })
  const reading = host.definition.database.properties[0]!.id
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'A', values: [{ propertyId: reading, text: '2' }] })
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'B', values: [] })
  await act(async () => { host.refresh() })
  fireEvent.click(screen.getByRole('tab', { name: en['view.chart'] }))
  expect(within(screen.getByRole('figure', { name: en['db.count'] })).getByRole('cell', { name: '2' })).toBeTruthy()
  expect(screen.getByRole('button', { name: en['db.chartType'] }).textContent).toContain(en['db.bar'])
})

it('labels an empty List group', async () => {
  const host = await database()
  const reading = host.definition.database.properties[0]!.id
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Valued', values: [{ propertyId: reading, text: '5' }] })
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Blank', values: [] })
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id, viewId: host.definition.view.id,
    name: 'Grouped', kind: 'list', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: reading })
  await act(async () => { host.refresh() })
  expect(screen.getByRole('heading', { name: `${en['database.emptyValue']} 1` })).toBeTruthy()
  expect(screen.getByRole('heading', { name: '5 1' })).toBeTruthy()
})

it('draws agent avatars in the assignee picker and clears an assignment through Unassigned', async () => {
  const image = await (async () => {
    const probe = await database()
    return probe.controller.putBlob({ mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC' })
  })()
  const host = await database({ avatars: { [image.blobId]: 'data:image/png;base64,AAAA' } })
  const upsert = (name: string, avatar: Parameters<typeof host.ctx.spaceRegistry.upsertAgent>[0]['avatar']) =>
    host.ctx.spaceRegistry.upsertAgent({ spaceId: host.space.id, name, duty: '', instructions: '', modelId: 'fixture/model',
      toolPreset: 'read', mayOwnTasks: true, avatar })
  const shown = await upsert('Shown', { kind: 'image', blobId: image.blobId })
  await upsert('Missing', { kind: 'image', blobId: 'unloaded-blob' })
  await upsert('Glyph', { kind: 'emoji', value: 'robot' })
  await upsert('Plain', { kind: 'monogram' })
  const { page: row } = await host.controller.createPage({ spaceId: host.space.id, parentId: host.page.id, actorId: 'owner',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', title: 'Assigned row', assigneeAgentId: shown.id,
    taskAgreement: { requestId: 'avatar-row', objective: 'Check', acceptanceCriteria: 'Done' } })
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id,
    viewId: host.definition.view.id, name: 'Assigned', kind: 'list', showAssignee: true,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
  await act(async () => { host.refresh() })
  fireEvent.click(screen.getAllByRole('button', { name: en['task.assignee'] }).at(-1)!)
  const items = screen.getAllByRole('menuitem')
  expect(items).toHaveLength(5)
  expect(items.find(item => item.textContent?.startsWith('M'))?.textContent).toBe('MMissing')
  expect(items.find(item => item.textContent?.includes('Shown'))?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
  expect(items.find(item => item.textContent?.includes('Missing'))?.querySelector('img')).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: en['agent.unassigned'] }))
    await host.settled()
  })
  expect(host.ctx.spaceRegistry.getPage(row.id)?.assigneeAgentId ?? null).toBeNull()
})

it('keeps a record assigned to a former holder readable in the picker', async () => {
  const former: string[] = []
  const host = await database({ former })
  const retired = await host.ctx.spaceRegistry.upsertAgent({ spaceId: host.space.id, name: 'Retired helper', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  former.push(retired.id)
  await host.controller.createPage({ spaceId: host.space.id, parentId: host.page.id, actorId: 'owner', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', title: 'Held row', assigneeAgentId: retired.id,
    taskAgreement: { requestId: 'former-row', objective: 'Check', acceptanceCriteria: 'Done' } })
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id,
    viewId: host.definition.view.id, name: 'Assigned', kind: 'list', showAssignee: true,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
  await act(async () => { host.refresh() })
  const picker = screen.getAllByRole('button', { name: new RegExp(`^${en['task.assignee']}`) }).at(-1)!
  expect(picker.textContent).toContain('Retired helper')
  fireEvent.click(picker)
  expect(screen.getAllByRole('menuitem').map(item => item.textContent).some(text => text?.includes('Retired helper'))).toBe(true)
})

it('groups records by assignee as Unassigned when the Table has no assignment directory', async () => {
  const host = await database({ bare: true })
  await host.controller.submitForm({ actorId: 'owner', databasePageId: host.page.id, title: 'Loose', values: [] })
  await host.controller.saveView({ actorId: 'owner', spaceId: host.space.id, databasePageId: host.page.id, viewId: host.definition.view.id,
    name: 'By assignee', kind: 'table', filterPropertyId: null, filterEquals: null, sortPropertyId: null,
    groupPropertyId: databaseSystemFields.assignee })
  await act(async () => { host.refresh() })
  expect(screen.getByText(en['agent.unassigned'])).toBeTruthy()
})
