import { describe, expect, it } from 'vitest'
import { allowanceToolMatches } from '../src/allowances.ts'
import { safetyFloorVerdict, shellCommandOf } from '../src/safety-floor.ts'
import { agentOf, boot, charter, turnToken } from './harness.ts'

describe('umbrella capability allowances and shell safety floor', () => {
  it('matches both exact tool names and canonical capability umbrellas', () => {
    expect(allowanceToolMatches('web_fetch', 'web_fetch')).toBe(true)
    expect(allowanceToolMatches('run-code', 'bash')).toBe(true)
    expect(allowanceToolMatches('run-code', 'pwsh')).toBe(true)
    expect(allowanceToolMatches('terminal-input', 'terminal_send')).toBe(true)
    expect(allowanceToolMatches('plugin-write', 'workspace_act')).toBe(true)
    expect(allowanceToolMatches('widen-run', 'environment')).toBe(true)
    expect(allowanceToolMatches('run-code', 'web_fetch')).toBe(false)
  })

  it('blocks catastrophic host wipe commands and allows normal workspace commands', () => {
    expect(safetyFloorVerdict('rm -rf /')?.rule).toBe('delete-root')
    expect(safetyFloorVerdict('rm -rf ~')?.rule).toBe('delete-home')
    expect(safetyFloorVerdict('mkfs.ext4 /dev/sda1')?.rule).toBe('format-disk')
    expect(safetyFloorVerdict('dd if=/dev/zero of=/dev/disk0')?.rule).toBe('overwrite-disk')
    expect(safetyFloorVerdict(':(){ :|:& };:')?.rule).toBe('fork-bomb')
    expect(safetyFloorVerdict('rm -rf ./dist && pnpm test')).toBeUndefined()
    expect(shellCommandOf('bash', { command: 'ls -la' })).toBe('ls -la')
    expect(shellCommandOf('read', { file_path: 'a.ts' })).toBeUndefined()
  })

  it('enforces the safety floor even under explicit danger-full-access while passing normal sensitive calls', async () => {
    const host = await boot()
    const agent = agentOf('full-safety', host.ctx)
    host.bind(agent, charter({ 'write-domain': 4, 'message-human': 4, workforce: 4, 'external-send': 4 }))
    agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    const blocked = await host.run(agent, 'bash', { command: 'rm -rf /' })
    expect(blocked.error?.info?.code).toBe('AUTONOMY_SAFETY_FLOOR')

    // Mandatory human confirmation (external-send) still requires human approval even under danger-full-access.
    const send = await host.run(agent, 'mcp_send', { to: 'team@example.test' })
    expect(send.isError).toBe(true)
  })
})
