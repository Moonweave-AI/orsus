/** Independent review recovery through the shipped Loader, tools, model loop, and SQLite ledger. */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('retains real scoped decisions after recovery and refuses missing, revoked, stale, or unavailable reviews', { retry: 0 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'native-review-lifecycle-'))
  const child = spawn(process.execPath, ['--import', 'tsx/esm',
    fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url)), '--profile', 'web', '--patch',
    fileURLToPath(new URL('./fixtures/review-lifecycle.patch.yml', import.meta.url)), '--no-open', '--port', '0'], {
    cwd: fileURLToPath(new URL('../../../..', import.meta.url)),
    env: { ...process.env, ORSUS_HOME: home, ORSUS_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const closed = new Promise<void>(resolve => child.once('close', () => { resolve() }))
  let output = '', errors = ''
  try {
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`Independent review composition did not settle: ${errors}`)) }, 90_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-32_000)
        const failure = /NATIVE_REVIEW_LIFECYCLE_FAILURE (.+)\n/.exec(output)
        if (failure !== null) { clearTimeout(timer); reject(new Error(failure[1])); return }
        const success = /NATIVE_REVIEW_LIFECYCLE_RESULT (.+)\n/.exec(output)
        if (success !== null) { clearTimeout(timer); const result: unknown = JSON.parse(success[1]!); resolve(result) }
      })
      child.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-12_000) })
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('close', (code) => { clearTimeout(timer); reject(new Error(`Independent review profile exited ${String(code)}: ${errors}`)) })
    })
    const automaticReason: unknown = expect.stringContaining('No untried independent')
    expect(result).toEqual([
      expect.objectContaining({ mode: 'approve', phase: 'approved', continuationCount: 1, calls: 5, taskStatus: 'done',
        independent: true, readOnly: true, accepted: 1, tools: ['canti_content_read', 'canti_task_query', 'canti_review_decide'], decisions: 1 }),
      expect.objectContaining({ mode: 'changes', phase: 'changes_requested', continuationCount: 1, calls: 5, taskStatus: 'rework',
        independent: true, accepted: 0, decisions: 1 }),
      expect.objectContaining({ mode: 'missing', phase: 'failed', failureCode: 'missing_decision', continuationCount: 1,
        calls: 3, taskStatus: 'review', accepted: 0, decisions: 0 }),
      expect.objectContaining({ mode: 'revoked', phase: 'failed', failureCode: 'decision_rejected', continuationCount: 0,
        calls: 2, accepted: 0, decisions: 0 }),
      // A later working edit neither retargets the review nor becomes approved: the submitted revision is accepted.
      expect.objectContaining({ mode: 'stale', phase: 'approved', failureCode: null, continuationCount: 1, calls: 5,
        taskStatus: 'done', accepted: 1, decisions: 1, reviewedSubmittedRevision: true, outputEditedLater: true }),
      expect.objectContaining({ mode: 'no_reviewer', phase: null, calls: 0, accepted: 0, decisions: 0,
        automaticReason }),
    ])
  } finally {
    child.kill('SIGTERM')
    const force = setTimeout(() => { child.kill('SIGKILL') }, 5_000)
    await closed
    clearTimeout(force)
    await rm(home, { recursive: true, force: true })
  }
})
