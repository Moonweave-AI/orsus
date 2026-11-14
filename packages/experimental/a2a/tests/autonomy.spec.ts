import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { AutonomyCapRecord, AutonomyCapService } from '@moonweaveai/dsh-experimental-autonomy'
import { setup } from './harness.ts'

function task(): Response {
  const body = { jsonrpc: '2.0', id: 1, result: { task: { id: 'r', contextId: 'c', status: { state: 'TASK_STATE_WORKING' } } } }
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
}

function recording(urls: string[]): typeof fetch {
  return ((url: string) => {
    urls.push(url)
    return Promise.resolve(task())
  }) as typeof fetch
}

const peers = [{ name: 'open', url: 'https://open.example.com/rpc' }]

describe('outbound peer calls under autonomy', () => {
  it('allows calls when no autonomy cap service is present', async () => {
    const urls: string[] = []
    const h = await setup({ a2a: { peers }, plugin: { fetch: recording(urls) } })
    await h.runtime!.peers.sendMessage('open', { text: 'hi' })
    expect(urls).toEqual(['https://open.example.com/rpc'])
  })

  it('denies a capped resident and an unnamed caller, and allows an uncapped resident', async () => {
    const urls: string[] = []
    const h = await setup({ a2a: { peers }, plugin: { fetch: recording(urls) } })
    const capped = ResidentId('capped')
    const caps: Partial<AutonomyCapService> = {
      capOf: id => id === capped ? { residentId: capped, level: 1 } as AutonomyCapRecord : undefined,
    }
    h.ctx.provide('autonomyCaps', caps as AutonomyCapService)
    const client = h.runtime!.peers
    await expect(client.sendMessage('open', { text: 'hi' }, { actor: capped })).rejects.toMatchObject({ code: 'peer-denied' })
    await expect(client.cancelTask('open', 'r', { actor: capped })).rejects.toMatchObject({ code: 'peer-denied' })
    await expect(client.sendMessage('open', { text: 'hi' })).rejects.toMatchObject({ code: 'peer-denied' })
    expect(urls).toEqual([])
    await client.sendMessage('open', { text: 'hi' }, { actor: ResidentId('ada') })
    expect(urls).toHaveLength(1)
  })
})
