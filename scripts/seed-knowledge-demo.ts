/* oxlint-disable typescript/no-non-null-assertion -- Every lookup follows the insertion of the same key. */
/**
 * Fills an isolated Orsus home with a Space, a mounted directory, docs, files, and open tabs that resemble the design lab's
 * seed, so a Web Host started on that home shows the Docs and Files pages with comparable data.
 *
 * Usage: `node --import tsx/esm scripts/seed-knowledge-demo.ts --home <empty directory> --password <owner password>`
 *
 * The script refuses the default home and any home that already holds a Space. Stop the Host before seeding.
 * @module scripts/seed-knowledge-demo
 */

import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDemoSeedArgs } from './seed-demo-helpers.ts'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as storageJson from '@moonweaveai/orsus-storage-json'
import * as storageDomain from '@moonweaveai/orsus-storage-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import * as knowledge from '@moonweaveai/orsus-experimental-workspace-knowledge'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'

/** One doc of the demo tree; `body` may name files as `{file:<path>}`, docs as `{doc:<key>}`, or owner as `{owner}`. */
export interface DemoDoc {
  readonly key: string
  readonly title: string
  readonly kind: 'page' | 'db' | 'folder'
  readonly parent: string | null
  readonly icon?: string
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

/**
 * Body of the Q4 launch plan: the lab page's paragraph with mentions, checklist, callout, table and code, then a
 * paragraph below them that links the files, pages and tasks the plan refers to.
 */
const Q4_PLAN = [
  'v2.0 ships on December 20. This plan sets scope, cadence and who owns what: [Atlas](mention:atlas) runs engineering and [Scout](mention:scout) handles notes and feedback. The beta pass rate of 90% is the only hard gate for the launch.',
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
  '| Beta freeze | Dec 9 | [Chika Komari](mention:{owner}) | 90% per user |',
  '| Release candidate | Dec 14 | [Atlas](mention:atlas) | Installer smoke passes |',
  '| Public launch | Dec 20 | [Chika Komari](mention:{owner}) | No blocking bugs |',
  '| Retrospective | Dec 27 | [Scout](mention:scout) | Beta and launch data |',
  '',
  '## Launch tasks',
  '',
  ':::linked_db {"dbId":"{id:tracker}","viewKind":"table"}',
  '',
  '## Rollback',
  '',
  'If sign-in failures rise, roll back to the last stable release first, then investigate. The command:',
  '',
  '```',
  'orsus release rollback --to v1.9.4 --reason "login failures"',
  'orsus release status',
  '```',
  '',
  'Checklist: [launch-checklist.md]({file:docs/launch-checklist.md}), the [runbook]({file:docs/runbook.md}) and the [weekly sync]({doc:sync}). Tasks [CAN-142](task:CAN-142) and [CAN-139](task:CAN-139).',
  '',
  '> [!toggle] Open questions (2)',
  '',
].join('\n')
  // The lab renders its section headings at level 1 and marks the callout as written by Scout.
  .replace(/^## /gm, '# ')
  .replace('> [!note] ', '> [!note@scout] ')

/** Lab doc tree. */
export const DEMO_DOCS: readonly DemoDoc[] = [
  { key: 'product', title: 'Product', kind: 'folder', parent: null },
  { key: 'roadmap', title: 'Product roadmap', kind: 'page', parent: 'product', icon: 'map', body: '# Product roadmap\n\nSee the [README]({file:README.md}).\n' },
  { key: 'plan', title: 'Q4 launch plan', kind: 'page', parent: 'roadmap', icon: 'rocket', fav: true, body: Q4_PLAN },
  { key: 'checklist', title: 'Launch checklist', kind: 'page', parent: 'roadmap', icon: 'shield-check', body: '# Launch checklist\n\nSee [the file]({file:docs/launch-checklist.md}) and the [plan]({doc:plan}).\n' },
  { key: 'tracker', title: 'Release tracker', kind: 'db', parent: 'product', icon: 'table-2', fav: true, body: 'One row per release item: who owns it, when it lands, what blocks it. Members and agents can create, edit and delete rows.' },
  { key: 'notes', title: 'Meeting notes', kind: 'page', parent: 'product', icon: 'notebook-pen' },
  { key: 'sync', title: 'Weekly sync · Nov 30', kind: 'page', parent: 'notes', icon: 'scroll-text', body: '# Weekly sync\n\nFollow-up on [the plan]({doc:plan}).\n' },
  { key: 'eng', title: 'Engineering', kind: 'folder', parent: null },
  { key: 'auth', title: 'Auth architecture notes', kind: 'page', parent: 'eng', icon: 'layers' },
  { key: 'postmortem', title: 'Session timeout postmortem', kind: 'page', parent: 'eng', icon: 'bug' },
  { key: 'runbook', title: 'Incident triage runbook', kind: 'page', parent: 'eng', icon: 'wrench', body: '# Incident triage runbook\n\nRollback steps: [runbook.md]({file:docs/runbook.md}).\n' },
  { key: 'fin', title: 'Finance', kind: 'folder', parent: null },
  { key: 'invoices', title: 'November invoice list', kind: 'db', parent: 'fin', icon: 'landmark' },
  { key: 'close', title: 'Month-end close', kind: 'page', parent: 'fin', icon: 'timer' },
  { key: 'kb', title: 'Knowledge base', kind: 'page', parent: null, icon: 'book-open' },
]

const README_BODY = '# Launch checklist\n\nEverything the **v2.0 launch** needs before Dec 20.\n\n## Before beta ends\n\n- Fix the export crash (CAN-142)\n- Run the migration dry run\n- Confirm the status page copy\n\n## Notes\n\nUse `pnpm run build` before tagging. The release notes live in [Docs](#/docs).\n'

const LANDING_BODY = '<!doctype html>\n<html><body style="font-family: system-ui; padding: 24px">\n<h1>Orsus v2.0</h1>\n<p>A calm workspace for people and agents.</p>\n<button>Join the beta</button>\n</body></html>\n'

/** Lab file tree. Binary files hold placeholder bytes. */
export const DEMO_FILES: readonly DemoFile[] = [
  { path: 'README.md', body: README_BODY, ageDays: 2 },
  { path: 'landing.html', body: LANDING_BODY, ageDays: 0 },
  { path: 'q4-report.csv', body: 'month,revenue,cost\nOct,120,80\nNov,138,84\n', ageDays: 6 },
  { path: 'meeting-notes.txt', body: 'Weekly sync\n- Atlas finished the export fix\n- Yuki to review the onboarding flow\n', ageDays: 12, by: 'scout' },
  { path: 'docs/launch-checklist.md', body: README_BODY, ageDays: 3 },
  { path: 'docs/runbook.md', body: '# Runbook\n\n## Rollback\n\n1. Pause the rollout\n2. Restore the last snapshot\n', ageDays: 8, by: 'atlas' },
  { path: 'docs/年度复盘报告-最终版-v3-请勿删除-评审后修改-财务与工程联合会议纪要 🚀.md', body: '# 年度复盘\n\n- 目标达成率 92%\n- 风险：沙箱评审延期\n', ageDays: 5 },
  { path: 'design/onboarding-mock.png', body: 'PNG placeholder', ageDays: 1 },
  { path: 'design/logo.png', body: 'PNG placeholder', ageDays: 20 },
  { path: 'src/index.ts', body: "export const version = '2.0.0'\n", ageDays: 9 },
  { path: 'src/auth/login.ts', body: "import { session } from '../session';\n\n/** Signs the user in and returns the session token. */\nexport async function login(email: string, password: string) {\n  const res = await session.create({ email, password });\n  return res.token;\n}\n", ageDays: 4 },
  { path: 'archive/q3-report.csv', body: 'month,revenue,cost\nJul,96,70\nAug,101,72\nSep,112,78\n', ageDays: 60 },
]

/** Agent ids that write the files above; each is treated as a Full-autonomy resident. */
const AGENTS = ['scout', 'atlas'] as const

function applyLinks(body: string, files: ReadonlyMap<string, string>, docs: ReadonlyMap<string, string>, owner: string): string {
  return body
    .replace(/\{file:([^}]+)\}/g, (_, path: string) => `orsus://file/${files.get(path)!}`)
    .replace(/\{doc:([^}]+)\}/g, (_, key: string) => `page:${docs.get(key)!}`)
    .replace(/\{id:([^}]+)\}/g, (_, key: string) => docs.get(key)!)
    .replace(/\{owner\}/g, owner)
}

async function main(): Promise<void> {
  const { home, password, owner: ownerName } = await parseDemoSeedArgs('seed-knowledge-demo')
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
  const owner = (await registry.inviteMember(space.id, null, ownerName, 'owner', password)).principalId
  const domain = ctx.workspaceDomain
  const human: WorkspaceActor = { kind: 'human', id: owner, spaceId: space.id }
  for (const id of AGENTS) residents.set(id, { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 3 } } })

  await mkdir(join(root, 'logs'), { recursive: true })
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
  await act('deleteFile', { id: files.get('archive/q3-report.csv')! })
  for (const path of ['README.md', 'src/auth/login.ts']) await act('openTab', { fileId: files.get(path)! })

  const docs = new Map<string, string>()
  for (const doc of DEMO_DOCS) {
    const parent = doc.parent === null ? null : docs.get(doc.parent)!
    const made = await act('createDoc', { title: doc.title, kind: doc.kind, parent })
    docs.set(doc.key, (made.value as { id: string }).id)
  }
  for (const doc of DEMO_DOCS) {
    const id = docs.get(doc.key)!
    if (doc.icon !== undefined) await act('setDocIcon', { id, icon: doc.icon })
    if (doc.body !== undefined) await act('writeDoc', { id, text: applyLinks(doc.body, files, docs, owner) })
    if (doc.fav === true) await registry.updatePage(id, { favorite: true })
  }
  await act('shareDoc', { doc: docs.get('plan')!, who: owner, role: 'edit' })
  await ctx.fiber.dispose()
  process.stdout.write(`Seeded ${space.id} in ${home}: ${DEMO_DOCS.length} docs, ${DEMO_FILES.length} files. Sign in as '${ownerName}'.\n`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
