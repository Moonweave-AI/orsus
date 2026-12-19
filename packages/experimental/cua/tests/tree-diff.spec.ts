/** L3 compressed short-ID trees, structural diffing, and verified ActionResult contracts. */
import { describe, expect, it } from 'vitest'
import { ActionResult } from '../src/protocol.ts'
import {
  assignStableShortIds,
  computeTreeStateHash,
  diffUiTrees,
  normalizeUiRole,
  parseAxTreeText,
  renderCompressedTree,
  verifyPostActionDiff,
  type RawUiNode,
} from '../src/tree-diff.ts'

describe('L3 tree compression and stable short IDs', () => {
  it('assigns role-prefixed stable short IDs and prunes unlabeled structural wrappers', () => {
    const raw: RawUiNode[] = [
      { index: 0, depth: 0, role: 'AXWindow', name: 'Workspace' },
      { index: 1, depth: 1, role: 'AXGroup', name: '' },
      { index: 2, depth: 2, role: 'AXButton', name: 'Submit', actions: ['AXPress'], bounds: [10, 20, 80, 32] },
      { index: 3, depth: 2, role: 'AXTextField', name: 'Email', value: 'a@b.com', states: ['enabled', 'focused'] },
      { index: 4, depth: 2, role: 'hyperlink', name: 'Docs', actions: ['jump'] },
      { index: 5, depth: 2, role: 'page tab', name: 'Overview', states: ['selected'] },
    ]
    const compressed = assignStableShortIds(raw)
    expect(compressed).toHaveLength(5)
    expect(compressed.some(node => node.rawRole === 'AXGroup')).toBe(false)

    const submit = compressed.find(node => node.name === 'Submit')
    const email = compressed.find(node => node.name === 'Email')
    const docs = compressed.find(node => node.name === 'Docs')
    const tab = compressed.find(node => node.name === 'Overview')

    expect(submit?.shortId).toMatch(/^btn_[0-9a-f]{4}$/u)
    expect(email?.shortId).toMatch(/^inp_[0-9a-f]{4}$/u)
    expect(docs?.shortId).toMatch(/^lnk_[0-9a-f]{4}$/u)
    expect(tab?.shortId).toMatch(/^tab_[0-9a-f]{4}$/u)

    // Identical semantic path produces the exact same short ID across observations even if indices shift.
    const shifted = assignStableShortIds(raw.map(node => ({ ...node, index: (node.index ?? 0) + 100 })))
    expect(shifted.find(node => node.name === 'Submit')?.shortId).toBe(submit?.shortId)
    expect(renderCompressedTree(compressed)).toContain(`[${submit?.shortId}] button "Submit"`)
  })

  it('disambiguates identical sibling nodes deterministically and parses AT-SPI text trees', () => {
    const text = [
      '[0] application "Writer"',
      '  [1] push button "Save" {enabled,showing} actions: click @100,200,40,20',
      '  [2] push button "Save" {enabled,showing} actions: click @160,200,40,20',
      '  [3] text "Body" = "hello" {editable}',
    ].join('\n')
    const parsed = parseAxTreeText(text)
    expect(parsed).toHaveLength(4)
    const compressed = assignStableShortIds(parsed)
    const buttons = compressed.filter(node => node.role === 'button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.shortId).not.toBe(buttons[1]?.shortId)
    expect(buttons[1]?.shortId).toMatch(/^btn_[0-9a-f]{4}_2$/u)
    expect(normalizeUiRole('ControlType.CheckBox')).toBe('checkbox')
  })

  it('computes structural diffs and verified ActionResult outcomes', () => {
    const before = assignStableShortIds([
      { index: 0, depth: 0, role: 'window', name: 'Form' },
      { index: 1, depth: 1, role: 'textbox', name: 'Query', value: '' },
      { index: 2, depth: 1, role: 'button', name: 'Search', states: ['enabled'] },
    ])
    const after = assignStableShortIds([
      { index: 0, depth: 0, role: 'window', name: 'Form' },
      { index: 1, depth: 1, role: 'textbox', name: 'Query', value: 'orsus' },
      { index: 2, depth: 1, role: 'button', name: 'Clear', states: ['enabled'] },
    ])
    const diff = diffUiTrees(before, after)
    expect(diff.stateChanged).toBe(true)
    expect(diff.stateHash).not.toBe(diff.previousHash)
    expect(diff.added.map(node => node.name)).toEqual(['Clear'])
    expect(diff.removed.map(node => node.name)).toEqual(['Search'])
    expect(diff.changed).toHaveLength(1)
    expect(diff.changed[0]?.fields).toEqual(['value'])
    expect(diff.changed[0]?.beforeValue).toBeUndefined()
    expect(diff.changed[0]?.afterValue).toBe('orsus')

    const verified = verifyPostActionDiff(before, after)
    expect(verified.verified).toBe(true)
    expect(verified.stateChanged).toBe(true)
    expect(ActionResult.parse({
      dispatched: verified.dispatched,
      verified: verified.verified,
      stateChanged: verified.stateChanged,
      diffSummary: verified.diffSummary,
      stateHash: verified.stateHash,
    })).toMatchObject({ dispatched: true, verified: true, stateChanged: true })

    // A forged verified claim without diff evidence is still rejected.
    expect(ActionResult.safeParse({ dispatched: true, verified: true }).success).toBe(false)

    // Identical trees report no change with identical hashes.
    const unchanged = diffUiTrees(after, after)
    expect(unchanged.stateChanged).toBe(false)
    expect(unchanged.stateHash).toBe(computeTreeStateHash(after))
  })

  it('preserves RawUiNode.identifier through parseAxTreeText and assignStableShortIds', () => {
    const parsed = parseAxTreeText([
      '[0] AXWindow "Sign In" @0,0,400,300',
      '  [1] AXTextField "Secret" id:login-password {focused,secure} @20,80,200,28',
      '  [2] AXTextField "Search" id:"header search" {enabled} @20,20,200,28',
    ].join('\n'))
    expect(parsed[1]?.identifier).toBe('login-password')
    expect(parsed[1]?.states).toEqual(['focused', 'secure'])
    expect(parsed[2]?.identifier).toBe('header search')
    const compressed = assignStableShortIds(parsed)
    expect(compressed.find(node => node.name === 'Secret')?.identifier).toBe('login-password')
    expect(compressed.find(node => node.name === 'Search')?.identifier).toBe('header search')
  })

  it('parses real Swift AXTextFormatter syntax (subrole, bare focused, id=, actions=[], bounds=[])', () => {
    const parsed = parseAxTreeText([
      '- [0] AXWindow "Sign In" bounds=[0,0,400,300]',
      '  - [1] AXTextField subrole=AXSecureTextField focused valueWritable=true selectionWritable=true "Password" value="" id="login-password" actions=["Confirm"]',
      '  - [2] AXTextField valueWritable=true selectionWritable=true "Subject" value="" id="subject-line"',
    ].join('\n'))
    expect(parsed[1]).toMatchObject({
      index: 1,
      role: 'AXTextField',
      subrole: 'AXSecureTextField',
      name: 'Password',
      identifier: 'login-password',
      states: ['focused'],
      actions: ['Confirm'],
    })
    expect(parsed[2]).toMatchObject({
      index: 2,
      role: 'AXTextField',
      name: 'Subject',
      identifier: 'subject-line',
    })
    const compressed = assignStableShortIds(parsed)
    expect(compressed.find(node => node.name === 'Password')?.subrole).toBe('AXSecureTextField')
    expect(compressed.find(node => node.name === 'Password')?.identifier).toBe('login-password')
  })
})
