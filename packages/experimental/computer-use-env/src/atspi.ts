/** AT-SPI accessibility reads and actions through a Python program run inside the environment. @module */

import { z } from 'zod'

/**
 * Protocol constant: the Python program run as `<python> -c <source> <command> <arguments...>`. It prints one JSON line.
 * Commands: `apps`; `tree <pid> <maxElements> <maxDepth>`; `set-value <pid> <maxElements> <maxDepth> <index> <value>`;
 * `do-action <pid> <maxElements> <maxDepth> <index> <action>`. Element indices follow depth-first visit order.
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
    raise SystemExit('no accessible application with that pid')

def describe(node, index):
    states = safe(lambda: [s.value_nick for s in node.get_state_set().get_states()], [])
    box = safe(lambda: Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN))
    text = safe(lambda: Atspi.Text.get_text(node, 0, min(Atspi.Text.get_character_count(node), 200)))
    actions = safe(lambda: [Atspi.Action.get_action_name(node, k) for k in range(Atspi.Action.get_n_actions(node))], [])
    return {
        'index': index, 'role': node.get_role_name(), 'name': node.get_name() or '', 'text': text, 'states': states,
        'actions': actions, 'bounds': None if box is None else [box.x, box.y, box.width, box.height],
    }

def walk(app, limit, maxdepth):
    nodes, elements, truncated = [], [], False
    def visit(node, depth):
        nonlocal truncated
        if len(nodes) >= limit:
            truncated = True
            return
        nodes.append(node)
        elements.append(dict(describe(node, len(nodes) - 1), depth=depth))
        if depth >= maxdepth:
            return
        for i in range(safe(lambda: node.get_child_count(), 0)):
            child = safe(lambda: node.get_child_at_index(i))
            if child is not None:
                visit(child, depth + 1)
    visit(app, 0)
    return nodes, elements, truncated

cmd = sys.argv[1]
if cmd == 'apps':
    print(json.dumps({'apps': apps()}))
else:
    pid, limit, maxdepth = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    nodes, elements, truncated = walk(application(pid), limit, maxdepth)
    if cmd == 'tree':
        print(json.dumps({'elements': elements, 'truncated': truncated}))
    else:
        index, arg = int(sys.argv[5]), sys.argv[6]
        node = nodes[index]
        if cmd == 'set-value':
            ok = Atspi.EditableText.set_text_contents(node, arg)
        else:
            names = [Atspi.Action.get_action_name(node, k) for k in range(Atspi.Action.get_n_actions(node))]
            ok = arg in names and Atspi.Action.do_action(node, names.index(arg))
        print(json.dumps({'ok': bool(ok)}))
`

const Bounds = z.tuple([z.number(), z.number(), z.number(), z.number()])

/** One accessibility node as the program reports it. */
export const Element = z.object({
  index: z.number().int().nonnegative(), depth: z.number().int().nonnegative(),
  role: z.string(), name: z.string(), text: z.string().nullable(),
  states: z.array(z.string()), actions: z.array(z.string()), bounds: Bounds.nullable(),
})
/** One accessibility node. */
export type Element = z.infer<typeof Element>

/** Reply of the `apps` command. */
export const AppsReply = z.object({ apps: z.array(z.object({ pid: z.number().int().positive(), name: z.string() })) })
/** Reply of the `tree` command. */
export const TreeReply = z.object({ elements: z.array(Element), truncated: z.boolean() })
/** Reply of the `set-value` and `do-action` commands. */
export const OkReply = z.object({ ok: z.boolean() })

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
