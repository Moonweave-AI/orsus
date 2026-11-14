/** Interoperability: the peer client calls the served endpoint over loopback HTTP, backed by the real agent bus. */

import { createPublicKey } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { A2aPeers, callerMember, verifyAgentCard, type AgentCard } from '../src/index.ts'
import { CALLERS, setup, TOKENS, writeKeyFile, type A2aHarness } from './harness.ts'

function peersFor(h: A2aHarness, token: string): A2aPeers {
  return new A2aPeers({
    peers: [{ name: 'ada', url: `http://127.0.0.1:${h.runtime!.address!.port}/a2a/ada`, bearerTokenEnv: 'PEER_TOKEN' }],
    peerTimeoutMs: 5_000,
    peerMaxResponseBytes: 1_000_000,
  }, { fetch, env: { PEER_TOKEN: token } })
}

describe('A2A interoperability', () => {
  it('runs a task from SendMessage to a completed artifact and lists it', async () => {
    const h = await setup()
    const peers = peersFor(h, TOKENS.alice)
    const sent = await peers.sendMessage('ada', { text: 'Summarize the incident' })
    expect(sent.task.status.state).toBe('TASK_STATE_WORKING')
    expect(sent.trust).toBe('untrusted')

    await h.bus.send(h.ada, { to: callerMember({ id: 'alice' }), act: 'inform', content: 'Looking into it', threadId: sent.task.contextId as never })
    await h.bus.send(h.ada, { to: callerMember({ id: 'alice' }), act: 'accept', content: 'Root cause: expired certificate', threadId: sent.task.contextId as never })
    await h.runtime!.gateway!.drain()

    const done = await peers.getTask('ada', sent.task.id)
    expect(done.task.status.state).toBe('TASK_STATE_COMPLETED')
    expect(done.task.artifacts?.[0]?.parts[0]?.text).toBe('Root cause: expired certificate')
    expect(done.task.history?.map(message => message.role)).toEqual(['ROLE_USER', 'ROLE_AGENT', 'ROLE_AGENT'])
    await expect(peers.cancelTask('ada', sent.task.id)).rejects.toMatchObject({ code: 'peer-rejected' })
    await expect(peers.sendMessage('ada', { text: 'more', taskId: sent.task.id })).rejects.toThrow(/-32004/)
  })

  it('cancels an open task over the wire and tells the resident', async () => {
    const h = await setup()
    const peers = peersFor(h, TOKENS.alice)
    const { task } = await peers.sendMessage('ada', { text: 'Never mind soon' })
    expect((await peers.cancelTask('ada', task.id)).task.status.state).toBe('TASK_STATE_CANCELED')
    expect(h.followups).toHaveLength(2)
  })

  it('refuses an unknown token and keeps callers apart', async () => {
    const h = await setup()
    await expect(peersFor(h, 'not-a-token').sendMessage('ada', { text: 'x' })).rejects.toMatchObject({ code: 'peer-rejected' })
    const { task } = await peersFor(h, TOKENS.alice).sendMessage('ada', { text: 'mine' })
    await expect(peersFor(h, TOKENS.bob).getTask('ada', task.id)).rejects.toThrow(/-32001/)
  })

  it('serves a card whose signature verifies against the configured public key', async () => {
    const key = writeKeyFile()
    const h = await setup({ a2a: { residents: [{ id: 'ada' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com' }, cardSigning: { keyId: 'deploy-1', privateKeyFile: key.path } } })
    const response = await fetch(`http://127.0.0.1:${h.runtime!.address!.port}/a2a/ada/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKENS.bob}` } })
    const card = await response.json() as AgentCard
    expect(card.skills.map(skill => skill.id)).toEqual(['triage'])
    expect(verifyAgentCard(card, createPublicKey(key.publicPem))).toBe(true)
  })
})
