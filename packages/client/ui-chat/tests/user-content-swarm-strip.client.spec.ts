import { describe, expect, it } from 'vitest'
import { stripLegacySwarmDirectivePrefix } from '../src/client/chat/UserContent.tsx'

describe('stripLegacySwarmDirectivePrefix', () => {
  it('strips legacy Swarm Mode crew header prefixes while preserving normal user text', () => {
    const polluted = `[Swarm Mode · Crew: test role (resident_id="765a6ed3-c203-41dc-8e2d-8483037e9735"), test role 3 (resident_id="0eb681ef-5dc5-4410-965f-a319c143c500")]
Coordinate this request as a multi-agent swarm using dispatch_swarm_wave, handoff_teammate, and record_team_insight. Delegate directly to the listed OTHER Org Resident agents.

现在呢喵`
    expect(stripLegacySwarmDirectivePrefix(polluted)).toBe('现在呢喵')
    expect(stripLegacySwarmDirectivePrefix('普通消息保持原样')).toBe('普通消息保持原样')
  })
})
