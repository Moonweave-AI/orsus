/** Explicit source authorization owns its verified reader through cancellation and teardown. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { authorizeWeChat } from '../src/wechat-authorization.ts'
import { managedProcesses } from './processes.ts'

it.skipIf(process.platform === 'win32')('authorizes only a verified paused-source reader and passes current conversation grants', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wechat-authorization-'))
  const owner = await managedProcesses()
  const executable = join(home, 'reader.mjs')
  const output = join(home, 'arguments.json')
  const script = '#!/usr/bin/env node\nimport {writeFileSync} from "node:fs";\n' +
    `writeFileSync(${JSON.stringify(output)},JSON.stringify(process.argv.slice(2)));\n`
  await writeFile(executable, script, { mode: 0o700 })
  const source = { id: 'wechat', enabled: false, root: join(home, 'account/db_storage'), accountId: 'account',
    readerExecutable: executable, readerSha256: createHash('sha256').update(script).digest('hex'),
    intervalMs: 1000, timeoutMs: 5000, checkIntervalMs: 50, maxTextBytes: 1000, batchRows: 10, batchBytes: 2000 }
  try {
    await expect(authorizeWeChat({ ...source, readerSha256: '0'.repeat(64) }, [], owner.processes, new AbortController().signal)).rejects.toThrow('hash_mismatch')
    await authorizeWeChat(source, ['allowed'], owner.processes, new AbortController().signal)
    const args = JSON.parse(await readFile(output, 'utf8')) as string[]
    expect(args[0]).toBe('--authorize-credentials')
    expect(JSON.parse(args[1]!)).toMatchObject({ account: 'account', conversations: ['allowed'], root: source.root })
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(authorizeWeChat(source, [], owner.processes, cancelled.signal)).rejects.toThrow()
  } finally {
    await owner.close()
    await rm(home, { recursive: true })
  }
})
