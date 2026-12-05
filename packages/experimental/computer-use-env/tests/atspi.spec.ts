/** AT-SPI observation and action identity, with a scripted accessibility registry for the Python program. */
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { ATSPI_SOURCE, ElementReply, renderTree, TreeReply } from '../src/atspi.ts'

describe('renderTree', () => {
  it('indents by depth and shows text, and details only on request', () => {
    const reply = TreeReply.parse({
      status: 'tree',
      truncated: false,
      elements: [
        { index: 0, depth: 0, reference: ':1.2:/window', role: 'frame', name: 'W', text: '', states: ['showing'], actions: [], bounds: null },
        { index: 1, depth: 1, reference: ':1.2:/body', role: 'text', name: 'Body', text: 'hi', states: ['editable'], actions: ['activate'], bounds: [1, 2, 3, 4] },
      ],
    })
    if (reply.status !== 'tree') throw new Error('expected a tree')
    const { elements } = reply
    expect(renderTree(elements, false)).toBe('[0] frame "W"\n  [1] text "Body" = "hi"')
    expect(renderTree(elements, true)).toBe('[0] frame "W" {showing}\n  [1] text "Body" = "hi" {editable} actions: activate @1,2,3,4')
  })
})

const REGISTRY = String.raw`
import json, sys
from types import ModuleType, SimpleNamespace as NS

bus = NS(bus_name=':1.2')
class Node:
    def __init__(self, name, path, role, children=(), box=None):
        self.name, self.path, self.role, self.children, self.box = name, path, role, children, box
        self.app = bus
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, i): return self.children[i]
    def get_process_id(self): return 42
    def get_name(self): return self.name
    def get_role_name(self): return self.role
    def get_state_set(self): return NS(get_states=lambda: [], contains=lambda state: False)

def change(node, operation):
    print(json.dumps({'changed': node.path, 'operation': operation}), file=sys.stderr)
    return True

def extents(node, coord):
    return None if node.box is None else NS(**dict(zip(['x', 'y', 'width', 'height'], node.box)))

saved = Node('Field', '/original', 'text')
inserted = Node('Field', '/new', 'text')
layout = sys.argv.pop()
decorated = layout in ('decorated', 'ambiguous')
controls = {'inserted': [inserted, saved], 'removed': [inserted]}.get(layout, [saved])
left = Node('Document', '/replacement' if layout == 'replaced' else '/left', 'frame', controls,
            [6, -2, 809, 628] if decorated else [10, 20, 800, 600])
right = Node('Document' if decorated else 'Dialog', '/right', 'frame', [Node('Sibling field', '/sibling', 'text')],
             [10, 20, 800, 600] if layout == 'ambiguous' else [20, 30, 400, 300])
app = Node('Writer', '/app', 'application', [left, right])

gi = sys.modules['gi'] = ModuleType('gi')
gi.require_version = lambda *args: None
repo = sys.modules['gi.repository'] = ModuleType('gi.repository')
repo.Atspi = NS(
    get_desktop=lambda index: Node('Desktop', '/desktop', 'desktop', [app]),
    Component=NS(get_extents=extents), CoordType=NS(SCREEN=0), StateType=NS(DEFUNCT=1, SHOWING=2),
    Action=NS(get_action_name=lambda node, i: 'activate', get_n_actions=lambda node: 1,
              do_action=lambda node, i: change(node, 'activate')),
    EditableText=NS(set_text_contents=change),
)
`

const python = spawnSync('python3', ['--version'], { timeout: 5000 }).status === 0
const documentScope = JSON.stringify({ title: 'Document', bounds: [[10, 20, 800, 600]] })

function runAccessibility(command: string, scope: string, layout: string, ...args: string[]): { reply: unknown; effects: string } {
  const result = spawnSync('python3', ['-c', `${REGISTRY}\n${ATSPI_SOURCE}`, command, '42', '30', '10', scope, ...args, layout], {
    encoding: 'utf8', timeout: 5000,
  })
  expect(result.status, result.stderr || result.error?.message).toBe(0)
  return { reply: JSON.parse(result.stdout), effects: result.stderr.trim() }
}

describe.skipIf(!python)('AT-SPI program', () => {
  it('scopes a window tree to its matching top-level object and refuses an unmatched window', () => {
    const tree = TreeReply.parse(runAccessibility('tree', documentScope, 'before').reply)
    expect(tree).toMatchObject({ status: 'tree', elements: [{ reference: ':1.2:/left' }, { reference: ':1.2:/original' }] })
    expect(runAccessibility('tree', JSON.stringify({ title: 'Unknown', bounds: [[10, 20, 800, 600]] }), 'before').reply)
      .toEqual({ status: 'stale-scope' })
  })

  it('selects the GTK frame without exposing a same-title sibling and refuses two matching roots', () => {
    const scope = JSON.stringify({ title: 'Document', bounds: [[10, 20, 800, 600], [6, -2, 809, 628]] })
    expect(TreeReply.parse(runAccessibility('tree', scope, 'decorated').reply))
      .toMatchObject({ status: 'tree', elements: [{ reference: ':1.2:/left' }, { reference: ':1.2:/original' }] })
    expect(runAccessibility('tree', scope, 'ambiguous').reply).toEqual({ status: 'stale-scope' })
  })

  it.each(['set-value', 'do-action'])('keeps %s bound to the observed object when an identical control is inserted', (command) => {
    const observed = TreeReply.parse(runAccessibility('tree', documentScope, 'before').reply)
    if (observed.status !== 'tree') throw new Error('expected a tree')
    const root = observed.elements[0].reference
    const element = observed.elements[1]?.reference
    if (element === undefined) throw new Error('expected a text field')
    const action = runAccessibility(command, documentScope, 'inserted', root, element, 'activate')
    expect(ElementReply.parse(action.reply)).toEqual({ status: 'action', ok: true })
    expect(JSON.parse(action.effects)).toEqual({ changed: '/original', operation: 'activate' })

    const removed = runAccessibility(command, documentScope, 'removed', root, element, 'activate')
    expect(ElementReply.parse(removed.reply)).toEqual({ status: 'stale-element' })
    expect(removed.effects).toBe('')
  })

  it('refuses a retained action after its window is replaced with an identical-looking window', () => {
    const replaced = runAccessibility('set-value', documentScope, 'replaced', ':1.2:/left', ':1.2:/original', 'changed')
    expect(ElementReply.parse(replaced.reply)).toEqual({ status: 'stale-element' })
    expect(replaced.effects).toBe('')
  })
})
