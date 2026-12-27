/** An ACP CLI's own model list is what the member chooses from, and the choice is sent the way ACP documents it. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { HarnessRunEvent } from '@moonweaveai/orsus-subagent'
import LocalSubprocessProvider from '@moonweaveai/orsus-subprocess-local'
import { launchAcpHarnessRun } from '../src/presets.ts'

const STAND_IN = `
const { appendFileSync } = require('node:fs')
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
let pending = ''
process.stdin.on('data', (chunk) => {
  const lines = (pending + chunk).split('\\n')
  pending = lines.pop()
  for (const line of lines) {
    const message = JSON.parse(line)
    if (message.method === 'initialize') reply(message.id, { protocolVersion: 1 })
    else if (message.method === 'session/new') reply(message.id, { sessionId: 's', configOptions: [{
      type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'small',
      options: [{ value: 'small', name: 'Small' }, { value: 'large', name: 'Large' }],
    }] })
    else if (message.method === 'session/set_config_option') {
      appendFileSync(process.argv[2], message.params.configId + '=' + message.params.value)
      reply(message.id, { configOptions: [] })
    } else if (message.method === 'session/prompt') reply(message.id, { stopReason: 'end_turn' })
  }
})
`

async function run(model: string) {
  const home = mkdtempSync(join(tmpdir(), 'orsus-acp-model-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const script = join(home, 'cli.cjs')
  const chosen = join(home, 'chosen')
  writeFileSync(script, STAND_IN)
  writeFileSync(chosen, '')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessProvider)
  const events: HarnessRunEvent[] = []
  const handle = await launchAcpHarnessRun(ctx, {
    runId: 'r', prompt: 'hi', label: 'hi', cwd: home, signal: new AbortController().signal,
    descriptor: { id: 'grok', command: process.execPath, args: [script, chosen], model } as never,
    onEvent: (event) => { events.push(event) },
  })
  const result = await handle.result
  await handle.dispose()
  return { result, events, chosen: readFileSync(chosen, 'utf8'), handle }
}

describe('ACP model choice', () => {
  it('reports the offered models and selects the chosen one', async () => {
    const { result, events, chosen, handle } = await run('large')
    expect(result.stopReason).toBe('completed')
    expect(chosen).toBe('model=large')
    expect(events.find(event => event.kind === 'session')).toMatchObject({ models: [{ id: 'small' }, { id: 'large' }] })
    expect(handle).not.toHaveProperty('steer')
  })

  it('says readably that a model is not offered', async () => {
    const { result, chosen } = await run('gone')
    expect(result).toMatchObject({ stopReason: 'error', diagnostic: 'The CLI does not offer the model "gone".' })
    expect(chosen).toBe('')
  })
})
