/** Which changes make an agent that works on its own look, over the composed controller. */
import { ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident'
import { SessionId } from '@moonweaveai/orsus-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import type { CreateAgentResult, WorksAloneSettings } from '../src/types.ts'
import { boot } from './lifecycle-harness.ts'

// Each case boots the whole organization composition.
vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

const settings: WorksAloneSettings = {
  enabled: true, instructions: 'Watch due tasks', everyMinutes: 60, events: ['task'], hours: null, timeZone: 'UTC',
  allow: 'ask', dailyLimit: 3,
}

describe('looks after a change', () => {
  it('does not look again at what the agent changes while it is working', async () => {
    const host = await boot(await makeDisk())
    const { residentId } = await host.must<CreateAgentResult>('createAgent', host.creation())
    await host.must('setWorksAlone', { residentId, settings })
    const runNow = vi.fn(async () => ({ started: true }))
    host.ctx.provide('heartbeat', { runNow, ticks: () => [], spec: () => undefined } as never)
    const session = SessionId('working')
    const threads = vi.spyOn(host.ctx.residents, 'threads').mockReturnValue([{
      residentId: ResidentId(residentId), topicKey: TopicKey('main'), sessionId: session, kind: 'work', state: 'open', lastActivityAt: 0,
    }])
    const live = vi.spyOn(host.ctx.agents, 'get').mockReturnValue({ status: 'running' } as never)
    const change = () => { host.ctx.emit('space/changed', { spaceId: host.identity.spaceId, reason: 'task-transition' }) }

    change()
    expect(runNow).not.toHaveBeenCalled()

    live.mockReturnValue({ status: 'idle' } as never)
    change()
    expect(runNow).toHaveBeenCalledExactlyOnceWith(ResidentId(residentId), { respectWindows: true, why: 'task' })
    threads.mockRestore()
    live.mockRestore()
    // Duty admission records the same change; let it write before the storage closes.
    await new Promise(resolve => setTimeout(resolve, 200))
    await stopHost(host.ctx)
  })
})
