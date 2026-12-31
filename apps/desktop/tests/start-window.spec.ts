/** The shell remembers which window the last start needed. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StartWindowMemory } from '../src/start-window.ts'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orsus-start-window-')) })
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const record = () => join(root, 'desktop', 'start-window.json')

it('leads to the welcome page only on a device where Orsus never ran', () => {
  const home = join(root, 'home')
  expect(new StartWindowMemory(root).read([undefined, home])).toEqual({ welcome: true, locale: null })
  mkdirSync(home)
  expect(new StartWindowMemory(root).read([undefined, home])).toBeUndefined()
})

it('hands the last answer of the Host to the next start and writes only a change', () => {
  const memory = new StartWindowMemory(root)
  memory.remember({ welcome: false, locale: 'zh' })
  expect(memory.last).toEqual({ welcome: false, locale: 'zh' })
  expect(new StartWindowMemory(root).read([])).toEqual({ welcome: false, locale: 'zh' })
  rmSync(record())
  memory.remember({ welcome: false, locale: 'zh' })
  expect(() => readFileSync(record())).toThrow('ENOENT')
  memory.remember({ welcome: true, locale: null })
  expect(new StartWindowMemory(root).read([])).toEqual({ welcome: true, locale: null })
})

it.each(['{', '{}', '{"welcome":"yes","locale":null}'])('knows nothing after a damaged record (%s)', (raw) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(join(root, 'desktop'))
  writeFileSync(record(), raw)
  expect(new StartWindowMemory(root).read([])).toBeUndefined()
})

it('keeps the start working when the record cannot be written or read', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mkdirSync(record(), { recursive: true })
  const memory = new StartWindowMemory(root)
  expect(memory.read([])).toBeUndefined()
  memory.remember({ welcome: true, locale: null })
  expect(memory.last).toEqual({ welcome: true, locale: null })
  expect(warn).toHaveBeenCalledTimes(2)
})
