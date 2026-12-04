/** Rendering of AT-SPI nodes for the model. */
import { describe, expect, it } from 'vitest'
import { renderTree, TreeReply } from '../src/atspi.ts'

describe('renderTree', () => {
  it('indents by depth and shows text, and details only on request', () => {
    const { elements } = TreeReply.parse({
      truncated: false,
      elements: [
        { index: 0, depth: 0, role: 'frame', name: 'W', text: '', states: ['showing'], actions: [], bounds: null },
        { index: 1, depth: 1, role: 'text', name: 'Body', text: 'hi', states: ['editable'], actions: ['activate'], bounds: [1, 2, 3, 4] },
      ],
    })
    expect(renderTree(elements, false)).toBe('[0] frame "W"\n  [1] text "Body" = "hi"')
    expect(renderTree(elements, true)).toBe('[0] frame "W" {showing}\n  [1] text "Body" = "hi" {editable} actions: activate @1,2,3,4')
  })
})
