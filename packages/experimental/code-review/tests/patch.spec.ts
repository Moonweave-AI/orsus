import { describe, expect, it } from 'vitest'
import { isGenerated, parseHunks, parsePatch, reviewFile, unquotePath } from '../src/patch.ts'

const PATCH = [
  'diff --git a/src/a b.ts b/src/a b.ts',
  'index 111..222 100644',
  '--- a/src/a b.ts\t',
  '+++ b/src/a b.ts\t',
  '@@ -1,3 +1,3 @@ export function a() {',
  ' one',
  '-two',
  '+2',
  ' three',
  '\\ No newline at end of file',
  'diff --git a/old.ts b/new.ts',
  'similarity index 90%',
  'rename from old.ts',
  'rename to new.ts',
  'diff --git a/logo.png b/logo.png',
  'new file mode 100644',
  'Binary files /dev/null and b/logo.png differ',
  'diff --git a/gone.txt b/gone.txt',
  'deleted file mode 100644',
  '--- a/gone.txt',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-x',
  '-diff --git a/not-a-file b/not-a-file',
  '',
].join('\n')

describe('parsePatch', () => {
  it('reads changed, renamed, binary, and deleted files', () => {
    const files = parsePatch(PATCH)
    expect(files.map(file => [file.path, file.status, file.previousPath, file.binary])).toEqual([
      ['src/a b.ts', 'modified', undefined, false],
      ['new.ts', 'renamed', 'old.ts', false],
      ['logo.png', 'added', undefined, true],
      ['gone.txt', 'deleted', undefined, false],
    ])
    expect(files[0]?.hunks).toEqual([{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' one', '-two', '+2', ' three'] }])
    expect(files[3]?.hunks[0]).toMatchObject({ newStart: 1, newLines: 0, lines: ['-x', '-diff --git a/not-a-file b/not-a-file'] })
  })

  it('keeps reading after a hunk and keeps an empty context line', () => {
    expect(parseHunks('@@ -1 +1 @@\n-a\n+b\n@@ -9,2 +9,2 @@\n\n-c\n+d\n')).toMatchObject([
      { oldStart: 1, oldLines: 1, lines: ['-a', '+b'] },
      { oldStart: 9, lines: [' ', '-c', '+d'] },
    ])
  })

  it('decodes quoted paths', () => {
    expect(unquotePath('"a/\\346\\226\\207.md"')).toBe('a/文.md')
    expect(unquotePath('"a/tab\\there"')).toBe('a/tab\there')
  })
})

describe('reviewFile', () => {
  const file = { path: 'pnpm-lock.yaml', status: 'modified' as const, binary: false, hunks: parseHunks('@@ -1 +1,2 @@\n-a\n+b\n+c') }

  it('counts lines and marks generated files', () => {
    expect(reviewFile(file, 100)).toMatchObject({ additions: 2, deletions: 1, generated: true, diff: { kind: 'text', before: true, after: true } })
    expect(isGenerated('src/index.ts')).toBe(false)
  })

  it('serves no lines for a file over the limit or a binary file', () => {
    expect(reviewFile(file, 2).diff.kind).toBe('oversized')
    expect(reviewFile({ ...file, binary: true }, 100).diff.kind).toBe('binary')
  })
})
