import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { captureProbationFiles, ProbationCaptureConfig } from '../src/probation-runtime-files.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'probation-capture-'))
  roots.push(path)
  return path
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

describe('evaluation workspace capture', () => {
  it('validates retention limits and preserves the format default', () => {
    expect(ProbationCaptureConfig({})).toEqual({ maxFileContentBytes: 65536 })
    expect(ProbationCaptureConfig({ maxFileContentBytes: 0 })).toEqual({ maxFileContentBytes: 0 })
    for (const maxFileContentBytes of [-1, 1.5, Infinity, NaN]) {
      expect(() => ProbationCaptureConfig({ maxFileContentBytes })).toThrow()
    }
  })

  it('captures every file with stable slash keys and complete digests', async () => {
    const workspace = await root()
    await mkdir(join(workspace, 'nested'))
    await writeFile(join(workspace, 'z.txt'), 'last')
    await writeFile(join(workspace, 'a.txt'), 'first')
    await writeFile(join(workspace, 'nested', 'b.txt'), 'middle')
    const result = await captureProbationFiles(workspace, ProbationCaptureConfig({}))
    expect(Object.keys(result)).toEqual(['workspace/a.txt', 'workspace/nested/b.txt', 'workspace/z.txt'])
    expect(result['workspace/a.txt']).toEqual({ digest: digest('first'), content: 'first' })
    expect(result['workspace/nested/b.txt']).toEqual({ digest: digest('middle'), content: 'middle' })
    expect(await captureProbationFiles(workspace, ProbationCaptureConfig({}))).toEqual(result)
  })

  it('counts bytes, captures exact limits, and never retains oversized contents', async () => {
    const workspace = await root()
    await writeFile(join(workspace, 'small.txt'), '你好')
    await writeFile(join(workspace, 'empty.txt'), '')
    await writeFile(join(workspace, 'large.txt'), 'x'.repeat(131073))
    const config = ProbationCaptureConfig({ maxFileContentBytes: 6 })
    const result = await captureProbationFiles(workspace, config)
    expect(result['workspace/small.txt']).toEqual({ digest: digest('你好'), content: '你好' })
    expect(result['workspace/empty.txt']).toEqual({ digest: digest(''), content: '' })
    expect(result['workspace/large.txt']).toEqual({ digest: digest('x'.repeat(131073)), content: null })
    expect((await captureProbationFiles(workspace, ProbationCaptureConfig({ maxFileContentBytes: 5 })))['workspace/small.txt']?.content)
      .toBeNull()
  })

  it.skipIf(process.platform === 'win32')('refuses symlinks instead of reading outside the workspace', async () => {
    const workspace = await root()
    const outside = await root()
    await writeFile(join(outside, 'secret.txt'), 'secret')
    await symlink(join(outside, 'secret.txt'), join(workspace, 'link'))
    await expect(captureProbationFiles(workspace, ProbationCaptureConfig({}))).rejects.toMatchObject({ code: 'invalid-run' })
  })

  it('rejects incomplete capture rather than returning partial observations', async () => {
    const workspace = await root()
    await expect(captureProbationFiles(join(workspace, 'missing'), ProbationCaptureConfig({})))
      .rejects.toMatchObject({ code: 'invalid-run' })
  })
})
