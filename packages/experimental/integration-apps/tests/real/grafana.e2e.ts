/**
 * Grafana against a real local server. Runs only when `GRAFANA_URL` and `GRAFANA_TOKEN` are set
 * (the server needs one dashboard with UID `orsus-check`).
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { grafana } from '../../src/apps/grafana.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const CreatedDataSource = z.object({ datasource: z.object({ uid: z.string() }) })
const ProvisionedRule = z.object({ uid: z.string(), folderUID: z.string() })
const RawAnnotation = z.object({ id: z.number(), text: z.string().nullish(), tags: z.array(z.string()).nullish() })

/** Direct test-setup call to the local Grafana server for fixtures outside the app's own write operations. */
async function setupApi(method: string, path: string, body?: object): Promise<unknown> {
  const base = env('GRAFANA_URL').replace(/\/+$/u, '')
  const response = await fetch(`${base}/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env('GRAFANA_TOKEN')}`,
      accept: 'application/json',
      ...body === undefined ? {} : { 'content-type': 'application/json' },
    },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Grafana setup ${method} ${path} failed with ${response.status}: ${text.slice(0, 200)}`)
  return text === '' ? null : JSON.parse(text)
}

/** Ignore 404 during best-effort cleanup of test fixtures. */
async function cleanupApi(method: string, path: string): Promise<void> {
  const base = env('GRAFANA_URL').replace(/\/+$/u, '')
  const response = await fetch(`${base}/${path}`, {
    method,
    headers: { authorization: `Bearer ${env('GRAFANA_TOKEN')}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok && response.status !== 404) {
    const text = await response.text()
    throw new Error(`Grafana cleanup ${method} ${path} failed with ${response.status}: ${text.slice(0, 200)}`)
  }
}

/** Provision an always-firing Grafana Managed Alert rule in a 10s rule group. */
async function createFiringRule(
  folderUid: string,
  group: string,
  title: string,
  labels: Readonly<Record<string, string>>,
  summary: string,
): Promise<void> {
  await setupApi('PUT', `api/v1/provisioning/folder/${encodeURIComponent(folderUid)}/rule-groups/${encodeURIComponent(group)}`, {
    title: group,
    folderUid,
    interval: 10,
    rules: [{
      title,
      ruleGroup: group,
      folderUID: folderUid,
      condition: 'A',
      data: [{
        refId: 'A',
        datasourceUid: '__expr__',
        relativeTimeRange: { from: 600, to: 0 },
        model: { refId: 'A', type: 'math', expression: '1', datasource: { type: '__expr__', uid: '__expr__' } },
      }],
      noDataState: 'Alerting',
      execErrState: 'Alerting',
      for: '0s',
      annotations: { summary },
      labels,
    }],
  })
}

/** Wait until a matching active alert appears in Grafana Alertmanager. */
async function waitForAlert(filter: readonly string[], context: ReturnType<typeof appContext>): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const listed = await run(grafana, 'alerts.list', { active: true, silenced: false, inhibited: false, filter }, context)
    const rows = listed.data as readonly Record<string, unknown>[]
    if (rows.length > 0 && rows[0] !== undefined) return rows[0]
    await new Promise((resolve) => { setTimeout(resolve, 1_000) })
  }
  throw new Error(`Timed out waiting for alert matching ${filter.join(', ')}`)
}

describe.skipIf(env('GRAFANA_URL') === '' || env('GRAFANA_TOKEN') === '')('a real Grafana server', () => {
  const context = (token = env('GRAFANA_TOKEN'), maxItems = 50) =>
    appContext(grafana, { baseUrl: env('GRAFANA_URL'), values: { token }, maxItems })

  it('checks sign-in, covers every read and write, pagination, presentation, not-found, and polling', async () => {
    const { account, version } = await grafana.check(context())
    expect(account).not.toBe('')
    expect(version).toMatch(/^\d+\.\d+/u)
    await expect(grafana.check(context(`glsa_${'0'.repeat(40)}`))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })

    const stamp = String(Date.now())
    const marker = `chk-${stamp}`
    const folderUid = `f-${stamp}`
    const alertFolderUid = `af-${stamp}`
    const pageFolderUid = `pg-${stamp}`
    const taggedDashUid = `d-${stamp}`
    const pageDashUids: string[] = []
    const annotationIds = new Set<number>()
    const silenceIds = new Set<string>()
    let createdDatasourceUid: string | undefined

    try {
      // 1. Dashboards: search existing dashboard, read it, and verify folder + tag search.
      const existingDashboards = await run(grafana, 'dashboards.search', { type: 'dash-db' }, context())
      expect(existingDashboards.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ uid: 'orsus-check', type: 'dash-db' }),
      ]))

      const readCheck = await run(grafana, 'dashboards.read', { dashboardUid: 'orsus-check' }, context())
      expect(readCheck.url).toContain('/d/orsus-check/')
      expect(readCheck.data).toMatchObject({ uid: 'orsus-check', title: 'Web' })
      expect((readCheck.data as object as { panels: readonly unknown[] }).panels).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 1 })]),
      )

      await setupApi('POST', 'api/folders', { uid: folderUid, title: `Folder ${marker}` })
      await setupApi('POST', 'api/dashboards/db', {
        dashboard: { uid: taggedDashUid, title: `Tagged ${marker}`, tags: [marker, 'ops'], panels: [] },
        folderUid,
        overwrite: true,
      })

      const foundFolder = await run(grafana, 'dashboards.search', { query: marker, type: 'dash-folder' }, context())
      expect(foundFolder.data).toEqual([expect.objectContaining({ uid: folderUid, title: `Folder ${marker}`, type: 'dash-folder' })])

      const foundTagged = await run(grafana, 'dashboards.search', { tags: [marker, 'ops'], type: 'dash-db' }, context())
      expect(foundTagged.data).toEqual([
        expect.objectContaining({ uid: taggedDashUid, title: `Tagged ${marker}`, folderUid, folderTitle: `Folder ${marker}`, tags: [marker, 'ops'] }),
      ])

      // 2. Data sources: create a temporary TestData source and read it back via datasources.list.
      const createdDs = CreatedDataSource.parse(await setupApi('POST', 'api/datasources', {
        name: `TestData ${marker}`,
        type: 'grafana-testdata-datasource',
        access: 'proxy',
      }))
      createdDatasourceUid = createdDs.datasource.uid
      const listedDs = await run(grafana, 'datasources.list', {}, context())
      expect(listedDs.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ uid: createdDatasourceUid, name: `TestData ${marker}`, type: 'grafana-testdata-datasource', access: 'proxy' }),
      ]))

      // 3. Annotations: create org-wide point annotation and dashboard region annotation, read back, filter, paginate limit, delete.
      const orgCreated = await run(grafana, 'annotations.create', {
        text: `Org event ${marker}`,
        tags: [marker, 'org'],
      }, context())
      const orgAnnId = (orgCreated.data as { id: number }).id
      annotationIds.add(orgAnnId)
      expect(orgAnnId).toBeGreaterThan(0)
      expect(orgCreated.preview).toContain(`Org event ${marker}`)

      const regionStart = new Date(Date.now() - 120_000).toISOString()
      const regionEnd = new Date(Date.now() - 60_000).toISOString()
      const dashCreated = await run(grafana, 'annotations.create', {
        dashboardUid: 'orsus-check',
        panelId: 1,
        time: regionStart,
        timeEnd: regionEnd,
        tags: [marker, 'deploy'],
        text: `Dash region ${marker}`,
      }, context())
      const dashAnnId = (dashCreated.data as { id: number }).id
      annotationIds.add(dashAnnId)
      expect(dashAnnId).toBeGreaterThan(0)

      const listedAllAnns = await run(grafana, 'annotations.list', { tags: [marker] }, context())
      const annRows = listedAllAnns.data as readonly Record<string, unknown>[]
      expect(annRows).toHaveLength(2)
      const orgRow = annRows.find(row => row['id'] === orgAnnId)
      const dashRow = annRows.find(row => row['id'] === dashAnnId)
      expect(orgRow).toMatchObject({ id: orgAnnId, dashboardUid: '', panelId: null, text: `Org event ${marker}`, author: account })
      expect(orgRow).not.toHaveProperty('timeEnd')
      expect(dashRow).toMatchObject({
        id: dashAnnId,
        dashboardUid: 'orsus-check',
        panelId: 1,
        time: regionStart,
        timeEnd: regionEnd,
        text: `Dash region ${marker}`,
        author: account,
      })

      const filteredAnns = await run(grafana, 'annotations.list', {
        dashboardUid: 'orsus-check',
        tags: [marker, 'deploy'],
        from: new Date(Date.now() - 180_000).toISOString(),
        to: new Date(Date.now() - 30_000).toISOString(),
      }, context())
      expect(filteredAnns.data).toEqual([expect.objectContaining({ id: dashAnnId, dashboardUid: 'orsus-check' })])

      const cappedAnns = await run(grafana, 'annotations.list', { tags: [marker] }, context(undefined, 1))
      expect(cappedAnns.data).toHaveLength(1)
      expect(cappedAnns.more).toBe(true)

      await expect(run(grafana, 'annotations.delete', { id: orgAnnId }, context())).resolves.toMatchObject({
        data: { id: orgAnnId, deleted: true },
      })
      annotationIds.delete(orgAnnId)
      const afterOrgDelete = await run(grafana, 'annotations.list', { tags: [marker] }, context())
      expect(afterOrgDelete.data).toEqual([expect.objectContaining({ id: dashAnnId })])

      // 4. Alerts & automation polling: first poll empty with AlertA firing, second poll reports only new AlertB, third poll empty.
      await setupApi('POST', 'api/folders', { uid: alertFolderUid, title: `Alerts ${marker}` })
      const alertAName = `AlertA-${marker}`
      const alertBName = `AlertB-${marker}`
      await createFiringRule(alertFolderUid, `ga-${stamp}`, alertAName, { suite: marker, which: 'first', severity: 'warning' }, `First ${marker}`)
      const firedA = await waitForAlert([`suite=${marker}`, 'which=first'], context())
      expect(firedA).toMatchObject({ name: alertAName, state: 'active', summary: `First ${marker}` })

      const startPoll = await grafana.events?.poll?.(context(), undefined)
      expect(startPoll?.events).toEqual([])
      expect(startPoll?.cursor).toBeTruthy()

      await createFiringRule(alertFolderUid, `gb-${stamp}`, alertBName, { suite: marker, which: 'second', severity: 'critical' }, `Second ${marker}`)
      const firedB = await waitForAlert([`suite=${marker}`, 'which=second'], context())
      expect(firedB).toMatchObject({ name: alertBName, state: 'active', summary: `Second ${marker}` })

      const secondPoll = await grafana.events?.poll?.(context(), startPoll?.cursor)
      expect(secondPoll?.events).toHaveLength(1)
      expect(secondPoll?.events[0]).toMatchObject({
        id: `alert.firing/${String(firedB['fingerprint'])}/${String(firedB['startsAt'])}`,
        trigger: 'alert.firing',
        subject: alertBName,
        data: {
          fingerprint: firedB['fingerprint'],
          name: alertBName,
          severity: 'critical',
          summary: `Second ${marker}`,
          startsAt: firedB['startsAt'],
        },
      })

      const thirdPoll = await grafana.events?.poll?.(context(), secondPoll?.cursor)
      expect(thirdPoll?.events).toEqual([])

      // 5. Silences: create active silence (muting AlertB) and pending silence (regex + negative matcher), read back both.
      const activeSilence = await run(grafana, 'silences.create', {
        matchers: [
          { name: 'suite', value: marker, isRegex: false, isEqual: true },
          { name: 'which', value: 'second', isRegex: false, isEqual: true },
        ],
        startsAt: new Date(Date.now() - 10_000).toISOString(),
        endsAt: new Date(Date.now() + 600_000).toISOString(),
        createdBy: 'orsus-check',
        comment: `Active silence ${marker}`,
      }, context())
      const activeSilenceId = (activeSilence.data as { silenceId: string }).silenceId
      silenceIds.add(activeSilenceId)
      expect(activeSilenceId).not.toBe('')

      const activeSilences = await run(grafana, 'silences.list', { state: 'active' }, context())
      expect(activeSilences.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: activeSilenceId, state: 'active', createdBy: 'orsus-check', comment: `Active silence ${marker}` }),
      ]))

      const unsilencedB = await run(grafana, 'alerts.list', { active: true, silenced: false, filter: [`suite=${marker}`, 'which=second'] }, context())
      expect(unsilencedB.data).toEqual([])
      const silencedB = await run(grafana, 'alerts.list', { active: false, silenced: true, filter: [`suite=${marker}`, 'which=second'] }, context())
      expect(silencedB.data).toEqual([expect.objectContaining({ name: alertBName, state: 'suppressed' })])

      const pendingSilence = await run(grafana, 'silences.create', {
        matchers: [
          { name: 'alertname', value: `Future-${marker}.*`, isRegex: true, isEqual: true },
          { name: 'env', value: 'prod', isRegex: true, isEqual: false },
        ],
        startsAt: new Date(Date.now() + 600_000).toISOString(),
        endsAt: new Date(Date.now() + 1_200_000).toISOString(),
        createdBy: 'orsus-check',
        comment: `Pending silence ${marker}`,
      }, context())
      const pendingSilenceId = (pendingSilence.data as { silenceId: string }).silenceId
      silenceIds.add(pendingSilenceId)
      expect(pendingSilence.preview).toContain('env!~prod')

      const pendingSilences = await run(grafana, 'silences.list', { state: 'pending' }, context())
      expect(pendingSilences.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: pendingSilenceId, state: 'pending', comment: `Pending silence ${marker}` }),
      ]))

      // 6. Presentation: live views, every result form, and dashboard scope against live Grafana answers.
      const { presentation } = grafana
      expect(presentation).toBeDefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(grafana, view.operation, view.input, context())
          expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          if (form !== undefined) {
            const row = (out.data as readonly unknown[])[0]
            for (const field of resultFields(form)) {
              expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }

        const readResults: Readonly<Record<string, unknown>> = {
          'dashboards.search': existingDashboards.data,
          'dashboards.read': readCheck.data,
          'datasources.list': listedDs.data,
          'annotations.list': afterOrgDelete.data,
          'alerts.list': [firedA],
          'silences.list': activeSilences.data,
        }
        for (const [opId, form] of Object.entries(presentation.results)) {
          const data = readResults[opId]
          const container = 'rows' in form && form.rows !== undefined ? readField(data, form.rows) : data
          expect(Array.isArray(container) && container.length > 0, `${opId} had no rows`).toBe(true)
          const row = (container as readonly unknown[])[0]
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        const { scope } = presentation
        expect(scope).toBeDefined()
        if (scope !== undefined) {
          const choices = await run(grafana, scope.operation, scope.input, context())
          const rows = choices.data as readonly unknown[]
          expect(rows.length).toBeGreaterThan(0)
          for (const row of rows) {
            expect(readField(row, scope.value)).toBeDefined()
            if (scope.label !== undefined) expect(readField(row, scope.label)).toBeDefined()
          }
          expect(rows.map(row => readField(row, scope.value))).toContain('orsus-check')
        }
      }

      // Expire silences and verify state change on read-back; delete remaining annotation.
      await expect(run(grafana, 'silences.delete', { id: activeSilenceId }, context())).resolves.toMatchObject({
        data: { silenceId: activeSilenceId, expired: true },
      })
      silenceIds.delete(activeSilenceId)
      await expect(run(grafana, 'silences.delete', { id: pendingSilenceId }, context())).resolves.toMatchObject({
        data: { silenceId: pendingSilenceId, expired: true },
      })
      silenceIds.delete(pendingSilenceId)

      const activeAfterExpire = await run(grafana, 'silences.list', { state: 'active' }, context())
      expect((activeAfterExpire.data as object[] as readonly { id: string }[]).map(row => row.id)).not.toContain(activeSilenceId)
      const expiredSilences = await run(grafana, 'silences.list', { state: 'expired' }, context())
      expect(expiredSilences.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: activeSilenceId, state: 'expired' }),
        expect.objectContaining({ id: pendingSilenceId, state: 'expired' }),
      ]))

      await expect(run(grafana, 'annotations.delete', { id: dashAnnId }, context())).resolves.toMatchObject({
        data: { id: dashAnnId, deleted: true },
      })
      annotationIds.delete(dashAnnId)
      await expect(run(grafana, 'annotations.list', { tags: [marker] }, context())).resolves.toMatchObject({ data: [] })

      // 7. Not-found checks.
      await expect(run(grafana, 'dashboards.read', { dashboardUid: `missing-${stamp}` }, context()))
        .rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(grafana, 'annotations.delete', { id: 999_999_999 }, context()))
        .rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(grafana, 'silences.delete', { id: '00000000-0000-0000-0000-000000000000' }, context()))
        .rejects.toMatchObject({ problem: 'not-found', status: 404 })

      // 8. Multi-page pagination on dashboards.search (> 100 items, crossing page 1 -> page 2).
      const pageTag = `pg-${stamp}`
      await setupApi('POST', 'api/folders', { uid: pageFolderUid, title: `Paging ${marker}` })
      const pageTotal = 105
      for (let start = 0; start < pageTotal; start += 15) {
        await Promise.all(Array.from({ length: Math.min(15, pageTotal - start) }, (_, offset) => {
          const number = start + offset + 1
          const dashUid = `p${stamp.slice(-6)}-${String(number).padStart(3, '0')}`
          pageDashUids.push(dashUid)
          return setupApi('POST', 'api/dashboards/db', {
            dashboard: { uid: dashUid, title: `Page ${marker} ${String(number).padStart(3, '0')}`, tags: [pageTag], panels: [] },
            folderUid: pageFolderUid,
            overwrite: true,
          })
        }))
      }

      const paged = await run(grafana, 'dashboards.search', { type: 'dash-db', tags: [pageTag] }, context(undefined, 102))
      const pagedRows = paged.data as object[] as readonly { uid: string }[]
      expect(pagedRows).toHaveLength(102)
      expect(paged.more).toBe(true)
      expect(new Set(pagedRows.map(row => row.uid)).size).toBe(102)

      const allPaged = await run(grafana, 'dashboards.search', { type: 'dash-db', tags: [pageTag] }, context(undefined, 200))
      const allPagedRows = allPaged.data as object[] as readonly { uid: string }[]
      expect(allPagedRows).toHaveLength(pageTotal)
      expect(allPaged.more).toBe(false)
      expect(new Set(allPagedRows.map(row => row.uid)).size).toBe(pageTotal)
    } finally {
      for (const id of silenceIds) {
        await cleanupApi('DELETE', `api/alertmanager/grafana/api/v2/silence/${encodeURIComponent(id)}`)
      }
      for (const id of annotationIds) {
        await cleanupApi('DELETE', `api/annotations/${id}`)
      }
      const rules = z.array(ProvisionedRule).safeParse(await setupApi('GET', 'api/v1/provisioning/alert-rules'))
      if (rules.success) {
        for (const rule of rules.data.filter(item => item.folderUID === alertFolderUid)) {
          await cleanupApi('DELETE', `api/v1/provisioning/alert-rules/${encodeURIComponent(rule.uid)}`)
        }
      }
      for (let start = 0; start < pageDashUids.length; start += 15) {
        await Promise.all(pageDashUids.slice(start, start + 15).map(dashUid => cleanupApi('DELETE', `api/dashboards/uid/${encodeURIComponent(dashUid)}`)))
      }
      await cleanupApi('DELETE', `api/dashboards/uid/${encodeURIComponent(taggedDashUid)}`)
      await cleanupApi('DELETE', `api/folders/${encodeURIComponent(pageFolderUid)}`)
      await cleanupApi('DELETE', `api/folders/${encodeURIComponent(alertFolderUid)}`)
      await cleanupApi('DELETE', `api/folders/${encodeURIComponent(folderUid)}`)
      if (createdDatasourceUid !== undefined) {
        await cleanupApi('DELETE', `api/datasources/uid/${encodeURIComponent(createdDatasourceUid)}`)
      }
      // Clean up auto-generated alert state annotations created by our temporary alert rules.
      const remainingAnns = z.array(RawAnnotation).safeParse(await setupApi('GET', 'api/annotations'))
      if (remainingAnns.success) {
        for (const ann of remainingAnns.data) {
          if ((ann.text ?? '').includes(marker) || (ann.tags ?? []).some(tag => tag.includes(marker))) {
            await cleanupApi('DELETE', `api/annotations/${ann.id}`)
          }
        }
      }
    }
  })
})
