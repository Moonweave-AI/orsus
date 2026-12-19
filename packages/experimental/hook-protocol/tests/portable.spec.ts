/** Portable Agent Plugins 1.1.0 hook output codec and shell-free process runner tests. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PORTABLE_HOOK_TIMEOUT_MS,
  parsePortableHookOutput,
  runPortableHook,
} from '@moonweaveai/orsus-hook-protocol'

const tempDirs: string[] = []

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('parsePortableHookOutput', () => {
  it('treats blank exit-0 stdout as no opinion and rejects empty JSON objects, unknown fields, and nonzero exits', () => {
    const noOpinion = parsePortableHookOutput('PreToolUse', 0, '  \n\t ', '')
    expect(noOpinion.valid).toBe(true)
    expect(noOpinion.decision).toBeUndefined()
    expect(noOpinion.additionalContext).toBeUndefined()
    expect(parsePortableHookOutput('PreToolUse', 0, '{}', '').valid).toBe(false)
    expect(parsePortableHookOutput('PreToolUse', 0, '{"decision":"allow","extra":1}', '').valid).toBe(false)
    const exitTwo = parsePortableHookOutput('PreToolUse', 2, '', 'blocked')
    expect(exitTwo.valid).toBe(false)
    expect(exitTwo.exitCode).toBe(2)
    expect(exitTwo.decision).toBeUndefined()
    expect(parsePortableHookOutput('PreToolUse', 1, '{"decision":"deny","reason":"x"}', '').valid).toBe(false)
    expect(parsePortableHookOutput('Stop', 0, '{"decision":"continue","reason":""}', '').valid).toBe(false)
  })

  it('decodes all five portable hook events against their closed schemas', () => {
    expect(parsePortableHookOutput('SessionStart', 0, '{"additional_context":"hello"}', ''))
      .toMatchObject({ valid: true, additionalContext: 'hello' })
    expect(parsePortableHookOutput('PostToolUse', 0, '{"additional_context":"note"}', ''))
      .toMatchObject({ valid: true, additionalContext: 'note' })
    expect(parsePortableHookOutput('UserPromptSubmit', 0, '{"additional_context":"ctx"}', ''))
      .toMatchObject({ valid: true, additionalContext: 'ctx' })
    expect(parsePortableHookOutput('UserPromptSubmit', 0, '{"decision":"deny","reason":"nope"}', ''))
      .toMatchObject({ valid: true, decision: 'deny', reason: 'nope' })
    expect(parsePortableHookOutput('PreToolUse', 0, '{"decision":"allow"}', ''))
      .toMatchObject({ valid: true, decision: 'allow' })
    expect(parsePortableHookOutput('PreToolUse', 0, '{"decision":"deny","reason":"policy"}', ''))
      .toMatchObject({ valid: true, decision: 'deny', reason: 'policy' })
    expect(parsePortableHookOutput('Stop', 0, '{"decision":"continue","reason":"keep going"}', ''))
      .toMatchObject({ valid: true, decision: 'continue', reason: 'keep going' })
  })
})

describe('runPortableHook', () => {
  it('runs without a shell, enforces PLUGIN_ROOT/PLUGIN_DATA precedence, closes stdin after one JSON object, and enforces bounds', async () => {
    expect(DEFAULT_PORTABLE_HOOK_TIMEOUT_MS).toBe(30_000)
    const pluginRoot = await makeTemp('ap-hook-root-')
    const pluginDataDir = await makeTemp('ap-hook-data-')

    const ok = await runPortableHook(
      {
        command: process.execPath,
        args: [
          '-e',
          'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{const p=JSON.parse(d);process.stdout.write(JSON.stringify({additional_context:JSON.stringify({root:process.env.PLUGIN_ROOT,data:process.env.PLUGIN_DATA,cwd:process.cwd(),arg:process.argv[1],ev:p.hook_event_name})}))})',
          '$(not-expanded)',
        ],
      },
      {
        event: 'SessionStart',
        payload: { hook_event_name: 'SessionStart', session_id: 's1', cwd: '/work' },
        pluginRoot,
        pluginDataDir,
        baseEnv: { PLUGIN_ROOT: '/spoofed', PLUGIN_DATA: '/spoofed' },
        signal: new AbortController().signal,
      },
      () => Date.now(),
    )
    expect(ok.output.valid).toBe(true)
    const echoed = JSON.parse(ok.output.additionalContext ?? '{}') as Record<string, string>
    expect(echoed['arg']).toBe('$(not-expanded)')
    expect(echoed['ev']).toBe('SessionStart')
    expect(echoed['root']).toBe(pluginRoot)
    expect(echoed['data']).toBe(pluginDataDir)

    // Output byte cap kills oversized output.
    const capped = await runPortableHook(
      { command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(4096))'] },
      {
        event: 'SessionStart',
        payload: { hook_event_name: 'SessionStart', session_id: 's1', cwd: '/work' },
        pluginRoot,
        pluginDataDir,
        maxOutputBytes: 128,
        signal: new AbortController().signal,
      },
      () => Date.now(),
    )
    expect(capped.output.valid).toBe(false)
    expect(capped.output.error).toContain('exceeded')

    // Timeout kills a hanging handler cleanly.
    const timedOut = await runPortableHook(
      { command: process.execPath, args: ['-e', 'setTimeout(()=>{}, 5000)'] },
      {
        event: 'PreToolUse',
        payload: { hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/work' },
        pluginRoot,
        pluginDataDir,
        timeoutMs: 100,
        signal: new AbortController().signal,
      },
      () => Date.now(),
    )
    expect(timedOut.output.valid).toBe(false)
    expect(timedOut.output.error).toContain('timed out')

    // Abort cancels a running handler cleanly.
    const controller = new AbortController()
    const aborting = runPortableHook(
      { command: process.execPath, args: ['-e', 'setTimeout(()=>{}, 5000)'] },
      {
        event: 'PreToolUse',
        payload: { hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/work' },
        pluginRoot,
        pluginDataDir,
        timeoutMs: 5000,
        signal: controller.signal,
      },
      () => Date.now(),
    )
    setTimeout(() => { controller.abort() }, 50)
    const aborted = await aborting
    expect(aborted.output.valid).toBe(false)
    expect(aborted.output.error).toContain('aborted')
  })
})
