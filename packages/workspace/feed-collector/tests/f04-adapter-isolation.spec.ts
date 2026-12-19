/**
 * F04 adapter isolation and revocation tests: verifies cookie-free public route hygiene,
 * strict cross-account and cross-provider token isolation on `IssuerAccounts`, and clean
 * grant clearing on `GmxMailbox` disconnect.
 */

import type { CredentialRecord } from '@moonweaveai/orsus-credentials'
import { describe, expect, it, vi } from 'vitest'
import { GmxMailbox } from '../src/gmx.ts'
import { IssuerAccounts } from '../src/issuer-account.ts'
import { mailboxProviders } from '../src/mailbox-providers.ts'
import { routes } from '../src/routes.ts'

const limits = { maxItems: 30, maxBytes: 2_097_152, maxInputReads: 4 }

function memoryStore() {
  const records = new Map<string, CredentialRecord>()
  return {
    records,
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
  }
}

describe('F04 Feed adapter isolation and revocation', () => {
  it('keeps public fixed feed routes credential-free over HTTPS', () => {
    expect(routes.length).toBeGreaterThan(0)
    for (const route of routes) {
      const parsed = new URL(route.url)
      expect(parsed.protocol, `${route.sourceName}/${route.flow}`).toBe('https:')
      expect(parsed.username, `${route.sourceName}/${route.flow}`).toBe('')
      expect(parsed.password, `${route.sourceName}/${route.flow}`).toBe('')
    }
  })

  it('prevents cross-account and cross-provider token bleed and clears grants on revocation', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      // Connect Account A on GitHub
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(Response.json({ account: 'acct-a' }))
      // Disconnect Account A
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      // Connect Account B on GitHub
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(Response.json({ account: 'acct-b' }))
      // Read Account B succeeds with Account B proof
      .mockResolvedValueOnce(Response.json({ items: [{ id: '2', title: 'acct-b', url: 'https://github.com/acct-b' }] }))
      // Disconnect Account B
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    const store = memoryStore()
    const accounts = new IssuerAccounts(store, 'https://broker.example', new AbortController().signal, 60_000, fetchImpl, 60_000, limits)

    const pendingA = await accounts.begin('github')
    const proofA = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')
    await accounts.finish(pendingA!.state)
    const keyA = await accounts.accountKey('github')
    expect(keyA).toBeTruthy()

    // Cross-provider read using GitHub key fails cleanly with zero broker calls.
    const callsBeforeCross = fetchImpl.mock.calls.length
    expect(await accounts.read('codeberg', 'F2', undefined, undefined, undefined, keyA!)).toBeNull()
    expect(fetchImpl.mock.calls).toHaveLength(callsBeforeCross)

    expect(await accounts.disconnect('github')).toBe(true)
    expect(await accounts.accountKey('github')).toBeNull()

    const pendingB = await accounts.begin('github')
    const proofB = new Headers(fetchImpl.mock.calls[3]?.[1]?.headers).get('authorization')
    expect(proofB).not.toBe(proofA)
    await accounts.finish(pendingB!.state)
    const keyB = await accounts.accountKey('github')
    expect(keyB).toBeTruthy()
    expect(keyB).not.toBe(keyA)

    // Stale generation key from Account A cannot read Account B.
    const callsBeforeStale = fetchImpl.mock.calls.length
    expect(await accounts.read('github', 'F2', undefined, undefined, undefined, keyA!)).toBeNull()
    expect(fetchImpl.mock.calls).toHaveLength(callsBeforeStale)

    // Valid Account B key reads using Account B's proof header only.
    const items = await accounts.read('github', 'F2', undefined, undefined, undefined, keyB!)
    expect(items).toEqual([{ id: '2', title: 'acct-b', url: 'https://github.com/acct-b' }])
    expect(new Headers(fetchImpl.mock.calls[5]?.[1]?.headers).get('authorization')).toBe(proofB)

    // Revoking clears connections and rejects subsequent reads.
    expect(await accounts.disconnect('github')).toBe(true)
    expect(await accounts.connections()).toEqual([])
    expect(await accounts.read('github', 'F2', undefined, undefined, undefined, keyB!)).toBeNull()
  })

  it('clears GmxMailbox accountKey on disconnect so revoked app passwords are never reused', async () => {
    const provider = mailboxProviders.find(entry => entry.id === 'gmx')
    if (!provider) throw new Error('gmx provider missing')
    const store = memoryStore()
    const mailbox = new GmxMailbox(store, new AbortController().signal, 2_000, async (_signal, host) => {
      expect(host).toBe('imap.gmx.com')
      const replies = ['* OK IMAP', '+', 'A1 OK', 'A2 OK [READ-ONLY] INBOX']
      return {
        send: async () => undefined,
        readLine: async () => replies.shift() ?? 'A3 OK',
        readBytes: async () => { throw new Error('Unexpected readBytes') },
        close() {},
      }
    }, provider)
    expect(await mailbox.connectResult('owner@gmx.com', 'fixture-password')).toEqual({ ok: true, value: { account: 'owner@gmx.com' } })
    expect(await mailbox.accountKey()).toBeTruthy()
    expect(await mailbox.disconnect()).toBe(true)
    expect(await mailbox.accountKey()).toBeNull()
    const gmxRecord = store.records.get('feed-collector/gmx')
    expect(gmxRecord?.kind === 'grant' ? gmxRecord.payload : undefined).toEqual({ version: 1, disconnected: true })
  })
})
