/** ZIP extraction keeps files, permissions and links, and refuses entries that leave the target folder. */

import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, type ZippableFile } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { unpackZip } from './unpack-zip.ts'

const posix = process.platform !== 'win32'
const UNIX = 3
const bytes = (text: string) => new TextEncoder().encode(text)
const file = (text: string, mode = 0o644): ZippableFile => [bytes(text), { os: UNIX, attrs: (0o100000 | mode) * 0x10000 }]
const link = (target: string): ZippableFile => [bytes(target), { os: UNIX, attrs: 0o120777 * 0x10000 }]

let root: string
let dir: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orsus-unpack-zip-'))
  dir = join(root, 'out')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function archive(entries: Record<string, ZippableFile>): string {
  const path = join(root, 'archive.zip')
  writeFileSync(path, zipSync(entries))
  return path
}

describe('unpackZip', () => {
  it('writes files, empty folders and nested paths', async () => {
    await unpackZip(archive({ 'a.txt': file('one'), 'deep/er/b.txt': file('two'), 'empty/': [new Uint8Array(), {}] }), { dir })
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('one')
    expect(readFileSync(join(dir, 'deep/er/b.txt'), 'utf8')).toBe('two')
    expect(readdirSync(join(dir, 'empty'))).toEqual([])
  })

  it('creates a folder for an entry that only its Unix mode marks as one', async () => {
    await unpackZip(archive({ empty: [new Uint8Array(), { os: UNIX, attrs: 0o040755 * 0x10000 }] }), { dir })
    expect(readdirSync(join(dir, 'empty'))).toEqual([])
  })

  it.runIf(posix)('keeps the executable bit and drops set-user-ID', async () => {
    await unpackZip(archive({ run: file('#!/bin/sh\n', 0o4755), plain: file('text') }), { dir })
    expect(statSync(join(dir, 'run')).mode & 0o7777).toBe(0o755)
    expect(statSync(join(dir, 'plain')).mode & 0o111).toBe(0)
  })

  it.runIf(posix)('keeps the relative links of a macOS framework', async () => {
    await unpackZip(archive({
      'X.framework/Versions/Current': link('A'),
      'X.framework/X': link('Versions/Current/X'),
      'X.framework/Versions/A/X': file('binary', 0o755),
    }), { dir })
    expect(readlinkSync(join(dir, 'X.framework/Versions/Current'))).toBe('A')
    expect(readFileSync(join(dir, 'X.framework/X'), 'utf8')).toBe('binary')
  })

  it.each(['/etc', '../outside', 'inner/../../outside', '..', 'inner/..', 'C:\\outside', '\\\\host\\share', ''])('refuses a link to "%s"', async (target) => {
    await expect(unpackZip(archive({ 'inner/file': file('x'), escape: link(target) }), { dir })).rejects.toThrow('link leaves the target folder')
    expect(existsSync(join(dir, 'escape'))).toBe(false)
  })

  it('does not write a file through a link of the same archive', async () => {
    await expect(unpackZip(archive({ door: link('inner'), 'inner/a': file('a'), 'door/b': file('b') }), { dir })).rejects.toThrow('EEXIST')
    expect(lstatSync(join(dir, 'door')).isDirectory()).toBe(true)
    expect(readdirSync(join(dir, 'inner'))).toEqual(['a'])
  })

  it('refuses entry names that leave the target folder', async () => {
    await expect(unpackZip(archive({ '../outside.txt': file('x') }), { dir })).rejects.toThrow('invalid relative path')
    await expect(unpackZip(archive({ '/outside.txt': file('x') }), { dir })).rejects.toThrow('absolute path')
    expect(readdirSync(root).sort()).toEqual(['archive.zip', 'out'])
  })

  it('stops before the entry that the caller refuses', async () => {
    const onEntry = (name: string) => { if (name === 'bad') throw new Error('refused by the caller') }
    await expect(unpackZip(archive({ good: file('x'), bad: file('y') }), { dir, onEntry })).rejects.toThrow('refused by the caller')
    expect(readdirSync(dir)).toEqual(['good'])
  })

  it('reports a damaged archive', async () => {
    const path = join(root, 'damaged.zip')
    writeFileSync(path, readFileSync(archive({ 'a.txt': file('one') })).subarray(0, 40))
    await expect(unpackZip(path, { dir })).rejects.toThrow('End of central directory')
  })
})
