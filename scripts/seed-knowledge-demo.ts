/* oxlint-disable typescript/no-non-null-assertion -- Every lookup follows the insertion of the same key. */
/**
 * Fills an isolated DSH home with a Space, a mounted directory, docs, files, and open tabs that resemble the design lab's
 * seed, so a Web Host started on that home shows the Docs and Files pages with comparable data.
 *
 * Usage: `node --import tsx/esm scripts/seed-knowledge-demo.ts --home <empty directory> --password <owner password>`
 *
 * The script refuses the default home and any home that already holds a Space. Stop the Host before seeding.
 * @module scripts/seed-knowledge-demo
 */

import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import * as storageJson from '@moonweaveai/dsh-storage-json'
import * as storageDomain from '@moonweaveai/dsh-storage-domain'
import SpaceRegistry from '@moonweaveai/dsh-space'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import * as domainPlugin from '@moonweaveai/dsh-experimental-workspace-domain'
import * as knowledge from '@moonweaveai/dsh-experimental-workspace-knowledge'
import type { WorkspaceActor } from '@moonweaveai/dsh-experimental-workspace-domain'

/** One doc of the demo tree; `body` may name files as `{file:<path>}`, replaced by a `dsh-file:` link. */
export interface DemoDoc {
  readonly key: string
  readonly title: string
  readonly kind: 'page' | 'db' | 'folder'
  readonly parent: string | null
  readonly fav?: boolean
  readonly body?: string
}

/** One file of the demo directory; `ageDays` sets the modification time and `by` the agent that wrote it. */
export interface DemoFile {
  readonly path: string
  readonly body: string
  readonly ageDays: number
  readonly by?: string
}

/** Body of the Q4 launch plan: the lab page's paragraph with mentions, checklist, callout, table, and code. */
const Q4_PLAN = [
  'v2.0 ships on December 20. This plan sets scope, cadence and who owns what: [Atlas](mention:atlas) runs engineering and [Scout](mention:scout) handles notes and feedback. The beta pass rate of 90% is the only hard gate for the launch.',
  '',
  'Checklist: [launch-checklist.md]({file:docs/launch-checklist.md}), the [runbook]({file:docs/runbook.md}) and the [weekly sync]({doc:sync}). Tasks CAN-142 and CAN-139.',
  '',
  '## Goals',
  '',
  '- [x] Freeze the v2.0 scope',
  '- [x] Staging seed data is ready',
  '- [ ] Reach a 90% beta pass rate (per user)',
  '- [ ] Smoke test the desktop installers',
  '',
  '> [!note] Beta freeze is December 9. Scope changes after the freeze need Chika\u2019s approval and are logged in the release tracker.',
  '',
  '## Timeline',
  '',
  '| Milestone | Date | Owner | Basis |',
  '| --- | --- | --- | --- |',
  '| Beta freeze | Dec 9 | Chika Komari | 90% per user |',
  '| Release candidate | Dec 14 | Atlas | Installer smoke passes |',
  '| Public launch | Dec 18 | Chika Komari | No blocking bugs |',
  '| Retrospective | Dec 25 | Scout | Beta and launch data |',
  '',
  '## Rollback',
  '',
  'If sign-in failures rise, roll back to the last stable release first, then investigate. The command:',
  '',
  '```',
  'dsh release rollback --to v1.9.4 --reason "login failures"',
  'dsh release status',
  '```',
  '',
].join('\n')

/** Lab doc tree. */
export const DEMO_DOCS: readonly DemoDoc[] = [
  { key: 'product', title: 'Product', kind: 'folder', parent: null },
  { key: 'roadmap', title: 'Product roadmap', kind: 'page', parent: 'product', body: '# Product roadmap\n\nSee the [README]({file:README.md}).\n' },
  { key: 'plan', title: 'Q4 launch plan', kind: 'page', parent: 'roadmap', fav: true, body: Q4_PLAN },
  { key: 'checklist', title: 'Launch checklist', kind: 'page', parent: 'roadmap', body: '# Launch checklist\n\nSee [the file]({file:docs/launch-checklist.md}) and the [plan]({doc:plan}).\n' },
  { key: 'tracker', title: 'Release tracker', kind: 'db', parent: 'product', fav: true },
  { key: 'notes', title: 'Meeting notes', kind: 'page', parent: 'product' },
  { key: 'sync', title: 'Weekly sync · Nov 30', kind: 'page', parent: 'notes', body: '# Weekly sync\n\nFollow-up on [the plan]({doc:plan}).\n' },
  { key: 'eng', title: 'Engineering', kind: 'folder', parent: null },
  { key: 'auth', title: 'Auth architecture notes', kind: 'page', parent: 'eng' },
  { key: 'postmortem', title: 'Session timeout postmortem', kind: 'page', parent: 'eng' },
  { key: 'runbook', title: 'Incident triage runbook', kind: 'page', parent: 'eng', body: '# Incident triage runbook\n\nRollback steps: [runbook.md]({file:docs/runbook.md}).\n' },
  { key: 'fin', title: 'Finance', kind: 'folder', parent: null },
  { key: 'invoices', title: 'November invoice list', kind: 'db', parent: 'fin' },
  { key: 'close', title: 'Month-end close', kind: 'page', parent: 'fin' },
  { key: 'kb', title: 'Knowledge base', kind: 'page', parent: null },
]

const CHECKLIST = '# Launch checklist\n\nEverything the **v2.0 launch** needs before Dec 20.\n\n## Before beta ends\n\n- Fix the export crash (CAN-142)\n- Run the migration dry run\n- Confirm the status page copy\n'

/** Lab file tree. Binary files hold placeholder bytes. */
export const DEMO_FILES: readonly DemoFile[] = [
  { path: 'README.md', body: CHECKLIST, ageDays: 2 },
  { path: 'landing.html', body: '<!doctype html>\n<html><body><h1>Cantilune v2.0</h1><p>A calm workspace for people and agents.</p></body></html>\n', ageDays: 0 },
  { path: 'q4-report.csv', body: 'month,revenue,cost\nOct,120,80\nNov,138,84\n', ageDays: 6 },
  { path: 'meeting-notes.txt', body: 'Weekly sync\n- Atlas finished the export fix\n- Yuki to review the onboarding flow\n', ageDays: 12, by: 'scout' },
  { path: 'docs/launch-checklist.md', body: CHECKLIST, ageDays: 3 },
  { path: 'docs/runbook.md', body: '# Runbook\n\n## Rollback\n\n1. Pause the rollout\n2. Restore the last snapshot\n', ageDays: 8, by: 'atlas' },
  { path: 'design/onboarding-mock.png', body: 'PNG placeholder', ageDays: 1 },
  { path: 'design/logo.png', body: 'PNG placeholder', ageDays: 20 },
  { path: 'src/index.ts', body: "export const version = '2.0.0'\n", ageDays: 9 },
  { path: 'src/auth/login.ts', body: "import { session } from '../session'\n\n/** Signs the user in and returns the session token. */\nexport async function login(email: string, password: string) {\n  const res = await session.create({ email, password })\n  return res.token\n}\n", ageDays: 4 },
  { path: 'archive/.keep', body: '', ageDays: 40 },
  { path: 'logs/.keep', body: '', ageDays: 1 },
]

/** Agent ids that write the files above; each is treated as a Full-autonomy resident. */
const AGENTS = ['scout', 'atlas'] as const

function applyLinks(body: string, files: ReadonlyMap<string, string>, docs: ReadonlyMap<string, string>): string {
  return body.replace(/\{file:([^}]+)\}/g, (_, path: string) => `dsh-file:${files.get(path)!}`).replace(/\{doc:([^}]+)\}/g, (_, key: string) => `page:${docs.get(key)!}`)
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { home: { type: 'string' }, password: { type: 'string' }, owner: { type: 'string', default: 'Chika Komari' } } })
  if (values.home === undefined || values.password === undefined) throw new Error('usage: seed-knowledge-demo --home <empty directory> --password <owner password>')
  const home = resolve(values.home)
  const defaults = new Set([resolve(homedir(), '.dsh'), ...process.env.DSH_HOME === undefined ? [] : [resolve(process.env.DSH_HOME)]])
  if (defaults.has(home)) throw new Error(`refusing to seed the default home ${home}; pass an isolated directory`)
  await mkdir(join(home, 'storages'), { recursive: true })
  const root = join(home, 'demo-workspace')
  await mkdir(root, { recursive: true })

  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(storageJson, { root: join(home, 'storages') })
  await ctx.plugin(storageDomain, { backend: 'json', routes: {} })
  ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  ctx.provide('humanInbox', { post: () => Promise.reject(new Error('seed does not post approvals')), onChange: () => () => undefined } as never)
  const residents = new Map<string, unknown>()
  ctx.provide('residents', { get: (id: string) => residents.get(id) } as never)
  await ctx.plugin(domainPlugin, domainPlugin.Config({}))
  await ctx.plugin(knowledge, knowledge.Config({}))

  const workspace = await ctx.workspaceRegistry.create(root, 'Demo')
  const registry = ctx.spaceRegistry
  if (registry.listSpaces().length > 0) throw new Error(`${home} already holds a Space; seed an empty home`)
  const space = await registry.createSpace('Acme', workspace.id)
  await registry.attachMount(space.id, workspace.id, null, null, 'demo')
  const owner = (await registry.inviteMember(space.id, null, values.owner, 'owner', values.password)).principalId
  const domain = ctx.workspaceDomain
  const human: WorkspaceActor = { kind: 'human', id: owner, spaceId: space.id }
  for (const id of AGENTS) residents.set(id, { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 3 } } })

  for (const file of DEMO_FILES) {
    const path = join(root, file.path)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, file.body)
    const at = new Date(Date.now() - file.ageDays * 86_400_000)
    await utimes(path, at, at)
  }
  const act = async (name: string, input: unknown, actor: WorkspaceActor = human) => {
    const result = await domain.act(name, input, actor)
    if (!result.ok) throw new Error(`${name} failed: ${result.status} ${JSON.stringify('reason' in result ? result.reason : null)}`)
    return result
  }
  await act('syncFiles', {})
  const files = new Map<string, string>()
  const byPath = (parent: string | null, path: string): void => {
    for (const row of domain.query('file', {}, human).items) {
      if (row.parent === parent) {
        const here = path === '' ? (row.name as string) : `${path}/${(row.name as string)}`
        files.set(here, String(row.id))
        byPath(String(row.id), here)
      }
    }
  }
  byPath(null, '')
  for (const file of DEMO_FILES) if (file.by !== undefined) await act('writeFile', { id: files.get(file.path)!, body: file.body }, { kind: 'agent', id: file.by, spaceId: space.id })
  await act('deleteFile', { id: files.get('archive/.keep')! })
  for (const path of ['README.md', 'src/auth/login.ts']) await act('openTab', { fileId: files.get(path)! })

  const docs = new Map<string, string>()
  for (const doc of DEMO_DOCS) {
    const parent = doc.parent === null ? null : docs.get(doc.parent)!
    const made = await act('createDoc', { title: doc.title, kind: doc.kind, parent })
    docs.set(doc.key, (made.value as { id: string }).id)
  }
  for (const doc of DEMO_DOCS) {
    const id = docs.get(doc.key)!
    if (doc.body !== undefined) await act('writeDoc', { id, text: applyLinks(doc.body, files, docs) })
    if (doc.fav === true) await registry.updatePage(id, { favorite: true })
  }
  await act('shareDoc', { doc: docs.get('plan')!, who: owner, role: 'edit' })
  await ctx.fiber.dispose()
  process.stdout.write(`Seeded ${space.id} in ${home}: ${DEMO_DOCS.length} docs, ${DEMO_FILES.length} files. Sign in as '${values.owner}'.\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
