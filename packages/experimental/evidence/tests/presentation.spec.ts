import { describe, expect, it } from 'vitest'
import type { ToolResult } from '@moonweaveai/cantilune-tools'
import {
  presentAddCall,
  presentAddResult,
  presentLinkCall,
  presentLinkResult,
  presentQueryCall,
  presentQueryResult,
  presentVerifyCall,
  presentVerifyResult,
} from '../src/presentation.ts'

function result(meta: ToolResult['meta'], isError = false): ToolResult {
  return { content: [], isError, ...meta === undefined ? {} : { meta } }
}

describe('call cards', () => {
  it('title each pending call with a clipped, single-line subject', () => {
    const long = `Line one\n${'x'.repeat(100)}`
    expect(presentAddCall({ text: long })).toEqual({ card: 'generic', title: `Record claim: Line one ${'x'.repeat(50)}…`, kind: 'edit', rawInput: long })
    expect(presentAddCall({ text: 'Short.' }).title).toBe('Record claim: Short.')
    expect(presentLinkCall({ claimId: 'claim-1' })).toEqual({ card: 'generic', title: 'Link a source to claim-1', kind: 'edit', rawInput: 'claim-1' })
  })

  it('shows a verification as a search and a retraction as a delete', () => {
    expect(presentVerifyCall({ claimId: 'claim-1' })).toEqual({ card: 'generic', title: 'Verify claim-1', kind: 'search', rawInput: 'claim-1' })
    expect(presentVerifyCall({ claimId: 'claim-1', retract: true, reason: 'Wrong table.' })).toEqual({ card: 'generic', title: 'Retract claim-1', kind: 'delete', rawInput: 'Wrong table.' })
    expect(presentVerifyCall({ claimId: 'claim-1', retract: true })).toMatchObject({ rawInput: 'claim-1' })
    expect(presentVerifyCall({ claimId: 'claim-1', retract: false })).toMatchObject({ kind: 'search' })
  })

  it('titles a query with its claim id or text filter, or lists all claims', () => {
    expect(presentQueryCall({})).toEqual({ card: 'generic', title: 'List claims', kind: 'search' })
    expect(presentQueryCall({ claimId: 'claim-1', text: 'ignored' })).toEqual({ card: 'generic', title: 'Query claims: claim-1', kind: 'search', rawInput: 'claim-1' })
    expect(presentQueryCall({ text: 'accuracy' }).title).toBe('Query claims: accuracy')
  })
})

describe('result cards', () => {
  it('summarize an add from the persisted metadata', () => {
    expect(presentAddResult({ text: 't' }, result({ sources: 2, alreadyRecorded: false }))).toEqual({ card: 'generic', title: 'Claim recorded with 2 sources' })
    expect(presentAddResult({ text: 't' }, result({ sources: 1, alreadyRecorded: true }))).toEqual({ card: 'generic', title: 'Claim already recorded with 1 source' })
  })

  it('summarize a link, a verification, and a query', () => {
    expect(presentLinkResult({ claimId: 'c' }, result({ relation: 'contradicts' }))).toEqual({ card: 'generic', title: 'Source contradicts the claim' })
    expect(presentVerifyResult({ claimId: 'c' }, result({ status: 'contradicted', recorded: true }))).toEqual({ card: 'generic', title: 'Claim is now contradicted' })
    expect(presentVerifyResult({ claimId: 'c' }, result({ status: 'retracted', recorded: false }))).toEqual({ card: 'generic', title: 'Claim stays retracted' })
    expect(presentQueryResult({}, result({ total: 1 }))).toEqual({ card: 'generic', title: '1 claim' })
    expect(presentQueryResult({}, result({ total: 4 }))).toEqual({ card: 'generic', title: '4 claims' })
  })

  it('keep the raw result for a failure or metadata of another shape', () => {
    const failed = result({ sources: 1 }, true)
    for (const view of [
      presentAddResult({ text: 't' }, failed),
      presentLinkResult({ claimId: 'c' }, failed),
      presentVerifyResult({ claimId: 'c' }, failed),
      presentQueryResult({}, failed),
    ]) expect(view).toBeUndefined()
    for (const meta of [undefined, ['list'], 'text', null, {}]) {
      expect(presentAddResult({ text: 't' }, result(meta))).toBeUndefined()
      expect(presentLinkResult({ claimId: 'c' }, result(meta))).toBeUndefined()
      expect(presentVerifyResult({ claimId: 'c' }, result(meta))).toBeUndefined()
      expect(presentQueryResult({}, result(meta))).toBeUndefined()
    }
  })
})
