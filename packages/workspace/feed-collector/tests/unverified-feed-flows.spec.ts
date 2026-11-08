import { describe, expect, it } from 'vitest'
import { unverifiedFeedFlows } from '../src/unverified-feed-flows.ts'

describe('unverified feed flows', () => {
  it('retains the four narrower readers whose requested datasets remain incomplete', () => {
    expect(unverifiedFeedFlows.map(({ sourceName, flow, status }) => ({ sourceName, flow, status }))).toEqual([
      { sourceName: 'OpenXLab', flow: 'F2', status: 'browser_capture_design' },
      { sourceName: 'Fanbox', flow: 'F6', status: 'browser_capture_design' },
      { sourceName: 'SSRN', flow: 'F4', status: 'unresolved' },
      { sourceName: '机器之心', flow: 'F4', status: 'unresolved' },
    ])
    for (const entry of unverifiedFeedFlows) expect(entry.partialReason?.trim()).toBeTruthy()
  })
})
