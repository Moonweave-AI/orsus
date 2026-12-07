import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const directory = new URL('../', import.meta.url)
const entry = new URL('lib/index.js', directory)

describe.skipIf(!existsSync(entry))('published ComfyUI provider', () => {
  it('imports the built plugin without using the MCP peer source export', () => {
    expect(readFileSync(entry, 'utf8')).not.toMatch(/['"]@moonweaveai\/cantilune-mcp-client\/src\//u)
    const plugin = execFileSync(process.execPath, ['--input-type=module', '-e', `
      const { apply, name } = await import('@moonweaveai/cantilune-experimental-media-comfyui')
      console.log(JSON.stringify([typeof apply, name]))
    `], { cwd: fileURLToPath(directory), encoding: 'utf8', timeout: 30_000 })
    expect(JSON.parse(plugin)).toEqual(['function', 'media-comfyui'])
  })
})
