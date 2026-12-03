/** Child-process entry of the fake helper, launched by the fake `ssh` executable. */
import { join } from 'node:path'
import { fileRecorder, serveFakeHelper } from './fake-helper.ts'

const root = process.env.FAKE_HELPER_ROOT as string
const record = fileRecorder(process.env.FAKE_HELPER_EVENTS as string)
let next = 0
const stop = serveFakeHelper(process.stdin, process.stdout, {
  root,
  allocate: () => { const path = join(root, `s${next++}`); return { published: path, host: path } },
  record,
  crash: () => { process.exit(7) },
})
const shutdown = (): void => { void stop().finally(() => { process.exit(0) }) }
process.stdin.once('end', shutdown)
process.on('SIGTERM', shutdown)
