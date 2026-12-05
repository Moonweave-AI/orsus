/** AT-SPI accessibility reads and actions through a Python program run inside the environment. @module */

import { z } from 'zod'

/**
 * Protocol constant: the Python program run as `<python> -c <source> <command> <arguments...>`. It prints one JSON line.
 * After `apps`, the commands share `<pid> <maxElements> <maxDepth> <scope JSON>`. `tree` observes the scope.
 * An X11 scope carries the window title and a list of exact screen rectangles for its client area and frame.
 * `inspect`, `set-value`, and `do-action` also take `<root reference> <element reference>` and, for mutations, the value or action.
 */
export const ATSPI_SOURCE = String.raw`
import sys, json
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

def safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default

def apps():
    desktop = Atspi.get_desktop(0)
    found = []
    for i in range(desktop.get_child_count()):
        app = safe(lambda: desktop.get_child_at_index(i))
        if app is not None:
            found.append({'pid': app.get_process_id(), 'name': app.get_name() or ''})
    return found

def application(pid):
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = safe(lambda: desktop.get_child_at_index(i))
        if app is not None and app.get_process_id() == pid:
            return app
    return None

def reference(node):
    # An AT-SPI object reference consists of a unique D-Bus name and an object path.
    return node.app.bus_name + ':' + node.path

def bounds(node):
    box = safe(lambda: Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN))
    return None if box is None else [box.x, box.y, box.width, box.height]

def children(node):
    for i in range(safe(lambda: node.get_child_count(), 0)):
        child = safe(lambda: node.get_child_at_index(i))
        if child is not None:
            yield child

def scope_root(app, scope):
    if scope is None:
        return app
    if 'title' in scope:
        matches = [child for child in children(app)
                   if child.get_name() == scope['title'] and bounds(child) in scope['bounds']]
    else:
        matches = [child for child in children(app) if child.get_state_set().contains(Atspi.StateType.SHOWING)]
    return matches[0] if len(matches) == 1 else None

def describe(node, index):
    states = safe(lambda: [s.value_nick for s in node.get_state_set().get_states()], [])
    text = safe(lambda: Atspi.Text.get_text(node, 0, min(Atspi.Text.get_character_count(node), 200)))
    actions = safe(lambda: [Atspi.Action.get_action_name(node, k) for k in range(Atspi.Action.get_n_actions(node))], [])
    return {
        'index': index, 'role': node.get_role_name(), 'name': node.get_name() or '', 'text': text, 'states': states,
        'actions': actions, 'bounds': bounds(node), 'reference': reference(node),
    }

def walk(app, limit, maxdepth):
    nodes, truncated = [], False
    def visit(node, depth):
        nonlocal truncated
        if len(nodes) >= limit:
            truncated = True
            return
        nodes.append((node, depth))
        if depth >= maxdepth:
            return
        for child in children(node):
            visit(child, depth + 1)
    visit(app, 0)
    return nodes, truncated

cmd = sys.argv[1]
if cmd == 'apps':
    print(json.dumps({'apps': apps()}))
else:
    pid, limit, maxdepth = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    app = application(pid)
    root = None if app is None else scope_root(app, json.loads(sys.argv[5]))
    if root is None:
        print(json.dumps({'status': 'stale-scope'}))
    elif cmd != 'tree' and reference(root) != sys.argv[6]:
        print(json.dumps({'status': 'stale-element'}))
    else:
        nodes, truncated = walk(root, limit, maxdepth)
        if cmd == 'tree':
            elements = [dict(describe(node, i), depth=depth) for i, (node, depth) in enumerate(nodes)]
            print(json.dumps({'status': 'tree', 'elements': elements, 'truncated': truncated}))
        else:
            matches = [(i, node, depth) for i, (node, depth) in enumerate(nodes)
                       if reference(node) == sys.argv[7] and not node.get_state_set().contains(Atspi.StateType.DEFUNCT)]
            if len(matches) != 1:
                print(json.dumps({'status': 'stale-element'}))
            else:
                index, node, depth = matches[0]
                if cmd == 'inspect':
                    print(json.dumps({'status': 'element', 'element': dict(describe(node, index), depth=depth)}))
                else:
                    arg = sys.argv[8]
                    if cmd == 'set-value':
                        ok = Atspi.EditableText.set_text_contents(node, arg)
                    else:
                        names = [Atspi.Action.get_action_name(node, k) for k in range(Atspi.Action.get_n_actions(node))]
                        ok = arg in names and Atspi.Action.do_action(node, names.index(arg))
                    print(json.dumps({'status': 'action', 'ok': bool(ok)}))
`

const Bounds = z.tuple([z.number(), z.number(), z.number(), z.number()])

/** One accessibility node as the program reports it. */
export const Element = z.object({
  index: z.number().int().nonnegative(), depth: z.number().int().nonnegative(),
  reference: z.string().min(1),
  role: z.string(), name: z.string(), text: z.string().nullable(),
  states: z.array(z.string()), actions: z.array(z.string()), bounds: Bounds.nullable(),
})
/** One accessibility node. */
export type Element = z.infer<typeof Element>

/** Reply of the `apps` command. */
export const AppsReply = z.object({ apps: z.array(z.object({ pid: z.number().int().positive(), name: z.string() })) })
const StaleScope = z.object({ status: z.literal('stale-scope') })
const StaleElement = z.object({ status: z.literal('stale-element') })
/** Reply of the `tree` command. Every successful tree starts at its scope root. */
export const TreeReply = z.discriminatedUnion('status', [
  StaleScope, z.object({ status: z.literal('tree'), elements: z.tuple([Element], Element), truncated: z.boolean() }),
])
/** Reply of an element action or a fresh geometry read. */
export const ElementReply = z.discriminatedUnion('status', [
  StaleScope, StaleElement,
  z.object({ status: z.literal('action'), ok: z.boolean() }),
  z.object({ status: z.literal('element'), element: Element }),
])

/**
 * Render nodes as the indented tree the model reads.
 * @param elements - nodes in visit order.
 * @param details - include states, actions, and screen bounds.
 * @returns one line per node, `[index] role "name" = "text"`.
 */
export function renderTree(elements: readonly Element[], details: boolean): string {
  return elements.map((element) => {
    const text = element.text === null || element.text === '' ? '' : ` = ${JSON.stringify(element.text)}`
    const extra = details
      ? ` {${element.states.join(',')}}${element.actions.length === 0 ? '' : ` actions: ${element.actions.join(',')}`}${element.bounds === null ? '' : ` @${element.bounds.join(',')}`}`
      : ''
    return `${'  '.repeat(element.depth)}[${element.index}] ${element.role} ${JSON.stringify(element.name)}${text}${extra}`
  }).join('\n')
}
