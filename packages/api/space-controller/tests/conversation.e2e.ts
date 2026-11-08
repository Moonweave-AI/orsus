/** Private AI conversations use production sessions and survive a complete profile restart. */
import { spawn } from 'node:child_process'
import { copyFile, cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const credentials = process.env['CANTILUNE_SPACE_TEST_CREDENTIALS']

async function launch(home: string, replay: boolean, restore?: { agentId: string; sessionId: string }, mention = false):
Promise<{ agentId: string; sessionId: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx/esm',
    fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url)), '--profile', 'web', '--patch',
    fileURLToPath(new URL('./fixtures/conversation.patch.yml', import.meta.url)), '--no-open', '--port', '0'], {
    cwd: fileURLToPath(new URL('../../../..', import.meta.url)),
    env: { ...process.env, DSH_HOME: home, CANTILUNE_SPACE_CONVERSATION_MENTION: mention ? '1' : '0',
      ...(replay ? { CANTILUNE_API_KEY: '', CANTILUNE_SPACE_CONVERSATION_REPLAY:
        fileURLToPath(new URL(mention ? './fixtures/recorded-mention/session.jsonl'
          : './fixtures/recorded-conversation/session.jsonl', import.meta.url)) } : {}),
      ...(restore === undefined ? {} : { CANTILUNE_SPACE_CONVERSATION_AGENT: restore.agentId,
        CANTILUNE_SPACE_CONVERSATION_SESSION: restore.sessionId }),
    }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const closed = new Promise<void>(resolve => child.once('close', () => { resolve() }))
  let output = ''
  let diagnostic = ''
  try {
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error(`conversation profile timed out: ${diagnostic.slice(-3000)}`)) }, 120_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString()
        const failure = /SPACE_CONVERSATION_FAILURE (.+)\n/.exec(output)
        if (failure !== null) { clearTimeout(timeout); reject(new Error(failure[1])); return }
        const receipt = /SPACE_CONVERSATION_RESULT (.+)\n/.exec(output)
        if (receipt === null) return
        clearTimeout(timeout)
        const result: unknown = JSON.parse(receipt[1]!)
        expect(result).toMatchObject({ restored: restore !== undefined })
        if (typeof result !== 'object' || result === null || !('agentId' in result) || typeof result.agentId !== 'string'
          || !('sessionId' in result) || typeof result.sessionId !== 'string') { reject(new Error('profile returned no identity')); return }
        resolve({ agentId: result.agentId, sessionId: result.sessionId })
      })
      child.stderr.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-6000) })
      child.once('error', (error) => { clearTimeout(timeout); reject(error) })
      child.once('close', (code) => { clearTimeout(timeout); reject(new Error(`conversation profile exited ${String(code)}: ${diagnostic.slice(-3000)}`)) })
    })
  } finally {
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 5_000)
    await closed
    clearTimeout(force)
  }
}

async function exercise(replay: boolean, mention = false): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-conversation-'))
  try {
    if (!replay && credentials !== undefined) await copyFile(credentials, join(home, '.credentials.yaml'))
    const first = await launch(home, replay, undefined, mention)
    const restored = await launch(home, replay, first, mention)
    expect(restored).toEqual(first)
    const recording = process.env['CANTILUNE_SPACE_CONVERSATION_RECORDING']
    if (recording !== undefined) await cp(join(home, 'sessions'), recording, { recursive: true })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

it.skipIf(!credentials && !process.env['CANTILUNE_API_KEY'])('opens an isolated real-model conversation and restores it after host restart', () => exercise(false), 250_000)
it('replays the recorded conversation with private actor scopes and restores its persisted session', () => exercise(true), 250_000)

it.skipIf(!credentials && !process.env['CANTILUNE_API_KEY'])('answers a pinned comment with real image and file inputs and restores its logged evidence', () => exercise(false, true), 250_000)
it('replays a recorded mention with pinned comment text and durable attachments after host restart', () => exercise(true, true), 250_000)
