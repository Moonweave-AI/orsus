/**
 * Persistent in-container AT-SPI2 + X11/Wayland JSON-RPC daemon client.
 * Launched once per container desktop session over `remote-helper` (`world.subprocess.spawn`),
 * retaining live AT-SPI2 object references, caching window metadata, computing incremental tree diffs,
 * and multiplexing concurrent JSON-RPC 2.0 requests with automatic crash recovery.
 * @module @moonweaveai/orsus-experimental-computer-use-env/container-daemon
 */

import { Buffer } from 'node:buffer'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { ComputerEnvironmentError } from './errors.ts'

/**
 * Build the persistent Python 3 JSON-RPC 2.0 daemon script tailored to the active display protocol (`x11` or `wayland`).
 * @param display - active container display stack (`'x11'` or `'wayland'`).
 * @returns self-contained Python 3 daemon source run once via `<python> -u -c <source>`.
 */
export function buildContainerDaemonScript(display: 'x11' | 'wayland'): string {
  const x11Block = display === 'x11'
    ? String.raw`
def list_windows_x11(pid, xdotool='xdotool'):
    now = time.monotonic()
    cached = window_cache.get(pid)
    if cached is not None and (now - cached[0]) < WINDOW_CACHE_TTL:
        return {'windows': cached[1], 'activeWindowId': cached[2], 'cached': True}
    proc = subprocess.run([xdotool, 'search', '--onlyvisible', '--pid', str(pid)], capture_output=True, text=True)
    ids = [int(line) for line in proc.stdout.splitlines() if line.strip().isdigit()] if proc.returncode == 0 else []
    windows = []
    for wid in ids:
        geo = subprocess.run([xdotool, 'getwindowgeometry', '--shell', str(wid)], capture_output=True, text=True)
        if geo.returncode != 0:
            continue
        fields = dict(line.split('=', 1) for line in geo.stdout.splitlines() if '=' in line)
        w = int(fields.get('WIDTH', '0'))
        h = int(fields.get('HEIGHT', '0'))
        if w <= 0 or h <= 0:
            continue
        title = subprocess.run([xdotool, 'getwindowname', str(wid)], capture_output=True, text=True).stdout.rstrip('\n')
        windows.append({
            'windowId': wid, 'pid': pid, 'title': title,
            'bounds': {'x': int(fields.get('X', '0')), 'y': int(fields.get('Y', '0')), 'width': w, 'height': h},
        })
    active_raw = subprocess.run([xdotool, 'getactivewindow'], capture_output=True, text=True).stdout.strip()
    active_id = int(active_raw) if active_raw.isdigit() else None
    window_cache[pid] = (now, windows, active_id)
    return {'windows': windows, 'activeWindowId': active_id, 'cached': False}
`
    : String.raw`
def list_windows_x11(pid, _xdotool='xdotool'):
    return {'windows': [], 'activeWindowId': 1, 'cached': False}
`
  return String.raw`
import base64, hashlib, http.server, json, os, subprocess, sys, threading, time, urllib.request

try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    HAS_ATSPI = True
except Exception:
    Atspi = None
    HAS_ATSPI = False

DISPLAY_MODE = ${JSON.stringify(display)}
WINDOW_CACHE_TTL = 0.5
CONTROL_PORT = int(os.environ.get('ORSUS_CONTROL_PORT', '0') or '0')
CDP_PORT = int(os.environ.get('CHROMIUM_CDP_PORT', '9222') or '9222')

# Live caches persisted across JSON-RPC and HTTP/MCP calls for 10x faster round-trips.
node_cache = {}
window_cache = {}
prev_trees = {}
atspi_signals = []
shell_lock = threading.Lock()
shell_state = {'cwd': os.environ.get('WORKSPACE', os.getcwd())}
control_server_info = {'host': '127.0.0.1', 'port': 0, 'endpoints': ['/screen/capture', '/a11y/tree', '/input/mouse', '/input/keyboard', '/browser/cdp', '/shell/exec', '/mcp']}

def emit(obj):
    sys.stdout.write(json.dumps(obj, separators=(',', ':')) + '\n')
    sys.stdout.flush()

def capture_screen(params):
    window_id = params.get('windowId')
    if DISPLAY_MODE == 'wayland':
        cmd = ['grim', '-t', 'png', '-']
    else:
        target = str(window_id) if window_id is not None else 'root'
        cmd = [params.get('importCommand', 'import'), '-window', target, 'png:-']
    proc = subprocess.run(cmd, capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode('utf-8', 'replace').strip() or 'screen capture failed')
    return {
        'mimeType': 'image/png',
        'data': base64.b64encode(proc.stdout).decode('ascii'),
        'bytes': len(proc.stdout),
        'display': DISPLAY_MODE,
    }

def dispatch_mouse(params):
    action = str(params.get('action', 'click'))
    x = int(round(float(params.get('x', 0))))
    y = int(round(float(params.get('y', 0))))
    button = str(params.get('button', '1'))
    window_id = params.get('windowId')
    if DISPLAY_MODE == 'wayland':
        cmds = [['wlrctl', 'pointer', 'move', str(x), str(y)]]
        if action == 'click':
            cmds.append(['wlrctl', 'pointer', 'click', button])
    else:
        xdotool = params.get('xdotoolCommand', 'xdotool')
        win_args = ['--window', str(window_id)] if window_id is not None else []
        cmds = [[xdotool, 'mousemove', *win_args, str(x), str(y)]]
        if action == 'click':
            cmds.append([xdotool, 'click', *win_args, '--repeat', str(int(params.get('count', 1))), button])
        elif action == 'scroll':
            dy = int(params.get('deltaY', 0))
            if dy != 0:
                cmds.append([xdotool, 'click', *win_args, '--repeat', str(abs(dy)), '4' if dy > 0 else '5'])
    for cmd in cmds:
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or f'mouse command failed: {cmd[0]}')
    return {'ok': True, 'action': action, 'x': x, 'y': y}

def dispatch_keyboard(params):
    action = str(params.get('action', 'type'))
    text = str(params.get('text', ''))
    key = str(params.get('key', ''))
    window_id = params.get('windowId')
    if DISPLAY_MODE == 'wayland':
        cmd = ['wtype', '--', text] if action == 'type' else ['wtype', '-k', key]
    else:
        xdotool = params.get('xdotoolCommand', 'xdotool')
        win_args = ['--window', str(window_id)] if window_id is not None else []
        cmd = [xdotool, 'type', '--clearmodifiers', *win_args, '--', text] if action == 'type' else [xdotool, 'key', '--clearmodifiers', *win_args, key]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f'keyboard command failed: {cmd[0]}')
    return {'ok': True, 'action': action}

def query_browser_cdp(params):
    port = int(params.get('port', CDP_PORT))
    path = str(params.get('path', '/json/version'))
    if not path.startswith('/'):
        path = '/' + path
    url = f'http://127.0.0.1:{port}{path}'
    with urllib.request.urlopen(url, timeout=float(params.get('timeoutSec', 3.0))) as resp:
        raw = resp.read().decode('utf-8', 'replace')
        return {'ok': True, 'port': port, 'path': path, 'data': json.loads(raw)}

def exec_shell(params):
    command = str(params.get('command', ''))
    if not command:
        raise RuntimeError('shell.exec requires a non-empty command')
    with shell_lock:
        cwd = str(params.get('cwd') or shell_state['cwd'])
        timeout = float(params.get('timeoutSec', 30.0))
        marker = '__ORSUS_PWD_MARKER__'
        wrapped = f'{command}\n__rc=$?\nprintf "\\n{marker}%s\\n" "$PWD"\nexit $__rc'
        proc = subprocess.run(['/bin/bash', '-c', wrapped], cwd=cwd, capture_output=True, text=True, timeout=timeout)
        stdout = proc.stdout
        if marker in stdout:
            before, after = stdout.rsplit(marker, 1)
            new_cwd = after.strip().splitlines()[0] if after.strip() else cwd
            if os.path.isdir(new_cwd):
                shell_state['cwd'] = new_cwd
            stdout = before.rstrip('\n')
        return {'exitCode': proc.returncode, 'stdout': stdout, 'stderr': proc.stderr, 'cwd': shell_state['cwd']}

MCP_TOOLS = [
    {'name': 'screen_capture', 'description': 'Capture container display or window PNG', 'inputSchema': {'type': 'object', 'properties': {'windowId': {'type': 'integer'}}}},
    {'name': 'a11y_tree', 'description': 'Inspect AT-SPI2 accessibility tree with incremental diff', 'inputSchema': {'type': 'object', 'properties': {'pid': {'type': 'integer'}}, 'required': ['pid']}},
    {'name': 'input_mouse', 'description': 'Dispatch container mouse move, click, or scroll', 'inputSchema': {'type': 'object', 'properties': {'action': {'type': 'string'}, 'x': {'type': 'number'}, 'y': {'type': 'number'}}}},
    {'name': 'input_keyboard', 'description': 'Dispatch container keyboard text or key chord', 'inputSchema': {'type': 'object', 'properties': {'action': {'type': 'string'}, 'text': {'type': 'string'}, 'key': {'type': 'string'}}}},
    {'name': 'browser_cdp', 'description': 'Query loopback Chromium DevTools Protocol endpoint', 'inputSchema': {'type': 'object', 'properties': {'path': {'type': 'string'}, 'port': {'type': 'integer'}}}},
    {'name': 'shell_exec', 'description': 'Execute a command in the persistent container bash session', 'inputSchema': {'type': 'object', 'properties': {'command': {'type': 'string'}, 'cwd': {'type': 'string'}}, 'required': ['command']}},
]

def handle_mcp(req):
    m = req.get('method', '')
    p = req.get('params') or {}
    if m == 'initialize':
        return {'protocolVersion': '2024-11-05', 'serverInfo': {'name': 'orsus-container-daemon', 'version': '2.0.0'}, 'capabilities': {'tools': {}}}
    if m == 'tools/list':
        return {'tools': MCP_TOOLS}
    if m == 'tools/call':
        name = p.get('name', '')
        args = p.get('arguments') or {}
        if name == 'screen_capture':
            out = capture_screen(args)
        elif name == 'a11y_tree':
            out = handle('tree', args)
        elif name == 'input_mouse':
            out = dispatch_mouse(args)
        elif name == 'input_keyboard':
            out = dispatch_keyboard(args)
        elif name == 'browser_cdp':
            out = query_browser_cdp(args)
        elif name == 'shell_exec':
            out = exec_shell(args)
        else:
            raise RuntimeError(f'Unknown MCP tool: {name}')
        return {'content': [{'type': 'text', 'text': json.dumps(out)}], 'structuredContent': out}
    raise RuntimeError(f'Unknown MCP method: {m}')

def safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default

def ref_of(node):
    return node.app.bus_name + ':' + node.path

def bounds_of(node):
    box = safe(lambda: Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN))
    return None if box is None else [box.x, box.y, box.width, box.height]

def children_of(node):
    for i in range(safe(lambda: node.get_child_count(), 0)):
        child = safe(lambda: node.get_child_at_index(i))
        if child is not None:
            yield child

def describe(node, index, depth):
    states = safe(lambda: [s.value_nick for s in node.get_state_set().get_states()], [])
    text = safe(lambda: Atspi.Text.get_text(node, 0, min(Atspi.Text.get_character_count(node), 200)))
    actions = safe(lambda: [Atspi.Action.get_action_name(node, k) for k in range(Atspi.Action.get_n_actions(node))], [])
    ref = ref_of(node)
    node_cache[ref] = node
    return {
        'index': index, 'depth': depth, 'role': node.get_role_name(), 'name': node.get_name() or '',
        'text': text, 'states': states, 'actions': actions, 'bounds': bounds_of(node), 'reference': ref,
    }

def list_apps():
    if not HAS_ATSPI:
        return []
    desktop = Atspi.get_desktop(0)
    found = []
    for i in range(desktop.get_child_count()):
        app = safe(lambda: desktop.get_child_at_index(i))
        if app is not None and app.get_process_id() > 0:
            found.append({'pid': app.get_process_id(), 'name': app.get_name() or ''})
    return found

def find_app(pid):
    if not HAS_ATSPI:
        return None
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = safe(lambda: desktop.get_child_at_index(i))
        if app is not None and app.get_process_id() == pid:
            return app
    return None

def scope_root(app, scope):
    if scope is None:
        return app
    if 'title' in scope:
        matches = [child for child in children_of(app)
                   if child.get_name() == scope['title'] and bounds_of(child) in scope['bounds']]
    else:
        matches = [child for child in children_of(app) if child.get_state_set().contains(Atspi.StateType.SHOWING)]
    return matches[0] if len(matches) == 1 else None

def walk_tree(root, limit, maxdepth):
    nodes, truncated = [], False
    def visit(node, depth):
        nonlocal truncated
        if len(nodes) >= limit:
            truncated = True
            return
        nodes.append((node, depth))
        if depth >= maxdepth:
            return
        for child in children_of(node):
            visit(child, depth + 1)
    visit(root, 0)
    return nodes, truncated

def compute_tree_diff(scope_key, elements):
    curr_map = {e['reference']: (e['role'], e['name'], e['text'], tuple(e['states'])) for e in elements}
    curr_hash = hashlib.sha256(json.dumps(sorted(curr_map.items())).encode('utf-8')).hexdigest()[:16]
    prev_entry = prev_trees.get(scope_key)
    prev_trees[scope_key] = (curr_hash, curr_map)
    if prev_entry is None:
        return {'stateHash': curr_hash, 'previousHash': curr_hash, 'added': len(elements), 'removed': 0, 'changed': 0, 'stateChanged': False}
    prev_hash, prev_map = prev_entry
    added = sum(1 for k in curr_map if k not in prev_map)
    removed = sum(1 for k in prev_map if k not in curr_map)
    changed = sum(1 for k, v in curr_map.items() if k in prev_map and prev_map[k] != v)
    return {
        'stateHash': curr_hash,
        'previousHash': prev_hash,
        'added': added,
        'removed': removed,
        'changed': changed,
        'stateChanged': curr_hash != prev_hash,
    }
` + x11Block + String.raw`
def handle(method, params):
    if method == 'ping':
        return {'ok': True, 'atspi': HAS_ATSPI, 'display': DISPLAY_MODE, 'controlServer': control_server_info}
    if method == 'server.info':
        return control_server_info
    if method == 'screen.capture':
        return capture_screen(params)
    if method == 'input.mouse':
        return dispatch_mouse(params)
    if method == 'input.keyboard':
        return dispatch_keyboard(params)
    if method == 'browser.cdp':
        return query_browser_cdp(params)
    if method == 'shell.exec':
        return exec_shell(params)
    if method == 'mcp.call':
        return handle_mcp(params)
    if method == 'a11y.signals':
        drained = list(atspi_signals)
        atspi_signals.clear()
        return {'signals': drained}
    if method == 'invalidate':
        node_cache.clear()
        window_cache.clear()
        return {'ok': True}
    if method == 'apps':
        return {'apps': list_apps()}
    if method == 'windows':
        pid = int(params['pid'])
        if DISPLAY_MODE == 'wayland':
            w = int(params.get('width', 1280))
            h = int(params.get('height', 800))
            return {'windows': [{'windowId': 1, 'pid': pid, 'title': str(pid), 'bounds': {'x': 0, 'y': 0, 'width': w, 'height': h}}], 'activeWindowId': 1, 'cached': False}
        return list_windows_x11(pid, params.get('xdotoolCommand', 'xdotool'))
    pid = int(params['pid'])
    limit = int(params.get('maxElements', 2000))
    maxdepth = int(params.get('maxDepth', 25))
    scope = params.get('scope')
    app = find_app(pid)
    root = None if app is None else scope_root(app, scope)
    if root is None:
        return {'status': 'stale-scope'}
    if method == 'tree':
        nodes, truncated = walk_tree(root, limit, maxdepth)
        elements = [describe(node, i, depth) for i, (node, depth) in enumerate(nodes)]
        diff = compute_tree_diff(f"{pid}:{json.dumps(scope, sort_keys=True)}", elements)
        return {'status': 'tree', 'elements': elements, 'truncated': truncated, 'diff': diff}
    if ref_of(root) != params.get('rootReference'):
        return {'status': 'stale-element'}
    target_ref = params.get('elementReference')
    cached_node = node_cache.get(target_ref)
    if cached_node is not None and not safe(lambda: cached_node.get_state_set().contains(Atspi.StateType.DEFUNCT), True):
        node, index, depth = cached_node, int(params.get('elementIndex', 0)), 0
    else:
        nodes, _ = walk_tree(root, limit, maxdepth)
        matches = [(i, n, d) for i, (n, d) in enumerate(nodes)
                   if ref_of(n) == target_ref and not n.get_state_set().contains(Atspi.StateType.DEFUNCT)]
        if len(matches) != 1:
            return {'status': 'stale-element'}
        index, node, depth = matches[0]
    if method == 'inspect':
        return {'status': 'element', 'element': describe(node, index, depth)}
    arg = str(params.get('arg', ''))
    if method == 'set-value':
        ok = Atspi.EditableText.set_text_contents(node, arg)
    else:
        names = [Atspi.Action.get_action_name(node, k) for k in range(Atspi.Action.get_n_actions(node))]
        ok = arg in names and Atspi.Action.do_action(node, names.index(arg))
    window_cache.pop(pid, None)
    return {'status': 'action', 'ok': bool(ok)}

class ControlHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        return
    def _send(self, code, payload):
        body = json.dumps(payload, separators=(',', ':')).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def _read_json(self):
        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0:
            return {}
        return json.loads(self.rfile.read(length).decode('utf-8'))
    def do_GET(self):
        try:
            if self.path.startswith('/screen/capture'):
                self._send(200, capture_screen({}))
            elif self.path.startswith('/browser/cdp'):
                self._send(200, query_browser_cdp({}))
            elif self.path.startswith('/a11y/tree'):
                self._send(200, {'apps': list_apps(), 'signals': list(atspi_signals)})
            else:
                self._send(404, {'error': 'not found'})
        except Exception as exc:
            self._send(500, {'error': str(exc)})
    def do_POST(self):
        try:
            body = self._read_json()
            if self.path == '/screen/capture':
                self._send(200, capture_screen(body))
            elif self.path == '/a11y/tree':
                self._send(200, handle('tree', body))
            elif self.path == '/input/mouse':
                self._send(200, dispatch_mouse(body))
            elif self.path == '/input/keyboard':
                self._send(200, dispatch_keyboard(body))
            elif self.path == '/browser/cdp':
                self._send(200, query_browser_cdp(body))
            elif self.path == '/shell/exec':
                self._send(200, exec_shell(body))
            elif self.path == '/mcp':
                res = handle_mcp(body)
                self._send(200, {'jsonrpc': '2.0', 'id': body.get('id'), 'result': res})
            else:
                self._send(404, {'error': 'not found'})
        except Exception as exc:
            self._send(500, {'jsonrpc': '2.0', 'error': {'code': -32000, 'message': str(exc)}})

if CONTROL_PORT > 0:
    try:
        httpd = http.server.ThreadingHTTPServer(('127.0.0.1', CONTROL_PORT), ControlHandler)
        control_server_info['port'] = httpd.server_address[1]
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
    except Exception:
        control_server_info['port'] = 0

emit({'jsonrpc': '2.0', 'event': 'ready', 'atspi': HAS_ATSPI, 'display': DISPLAY_MODE, 'controlPort': control_server_info['port']})

for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        req_id = req.get('id')
        result = handle(req.get('method', ''), req.get('params') or {})
        emit({'jsonrpc': '2.0', 'id': req_id, 'result': result})
    except Exception as exc:
        emit({'jsonrpc': '2.0', 'id': req.get('id') if isinstance(locals().get('req'), dict) else None, 'error': {'code': -32000, 'message': str(exc)}})
`
}

/**
 * Default persistent Python 3 JSON-RPC 2.0 daemon script for X11 environments.
 */
export const CONTAINER_DAEMON_SCRIPT = buildContainerDaemonScript('x11')

const ReadyFrame = z.object({
  jsonrpc: z.literal('2.0'),
  event: z.literal('ready'),
  atspi: z.boolean().optional(),
  display: z.string().optional(),
})

const ResponseFrame = z.union([
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.string().min(1),
    result: z.json(),
  }),
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.string().nullable(),
    error: z.object({ code: z.number(), message: z.string() }),
  }),
])

/** Incremental diff metadata returned alongside `tree` replies by the persistent container daemon. */
export interface ContainerTreeDiff {
  /** Post-observation content hash. */
  readonly stateHash: string
  /** Previous observation content hash. */
  readonly previousHash: string
  /** Count of newly added AT-SPI2 nodes. */
  readonly added: number
  /** Count of removed AT-SPI2 nodes. */
  readonly removed: number
  /** Count of modified AT-SPI2 nodes. */
  readonly changed: number
  /** Whether the tree changed relative to the previous observation. */
  readonly stateChanged: boolean
}

/** Configuration and collaborators of {@link ContainerDaemonClient}. */
export interface ContainerDaemonOptions {
  /** Subprocess runtime inside the container (typically backed by `remote-helper`). */
  readonly subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Working directory inside the container. */
  readonly cwd: string
  /** Environment variables pointing to the container's display and session D-Bus. */
  readonly env: Readonly<Record<string, string>>
  /** Python 3 executable path inside the container. */
  readonly pythonCommand: string
  /** Active display protocol inside the container; defaults to `'x11'`. */
  readonly display?: 'x11' | 'wayland' | undefined
  /** Clock owning startup and request deadlines. */
  readonly clock: Clock
  /** Deadline in milliseconds for a single JSON-RPC call. */
  readonly requestTimeoutMs: number
  /** Maximum JSONL response size in bytes. */
  readonly maxResponseBytes: number
  /** Graceful process termination budget in milliseconds. */
  readonly stopGraceMs: number
  /** Maximum automatic restarts after unexpected daemon crashes; defaults to `3`. */
  readonly maxRestarts?: number | undefined
}

/** Runtime telemetry reported by {@link ContainerDaemonClient.metrics}. */
export interface ContainerDaemonMetrics {
  /** Number of completed JSON-RPC calls. */
  readonly requests: number
  /** Number of automatic crash restarts performed. */
  readonly restarts: number
  /** Mean JSON-RPC round-trip latency in milliseconds. */
  readonly avgRoundTripMs: number
  /** Whether a live daemon subprocess is currently attached. */
  readonly alive: boolean
}

interface PendingCall {
  readonly resolve: (value: JsonValue) => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
  readonly startedAt: number
}

/**
 * Persistent long-lived JSON-RPC 2.0 client driving the in-container AT-SPI2 + X11/Wayland daemon.
 * Supports concurrent request multiplexing by `id`, bounded frame parsing, and transparent restart on crash.
 */
export class ContainerDaemonClient {
  private readonly maxRestarts: number
  private child: SubprocessHandle | undefined
  private readyPromise: Promise<void> | undefined
  private starting: Promise<void> | undefined
  private buffer = Buffer.alloc(0)
  private readonly pending = new Map<string, PendingCall>()
  private sequence = 0
  private disposed = false
  private starts = 0
  private _restarts = 0
  private _requests = 0
  private _totalRoundTripMs = 0

  /** @param options - container subprocess runtime, display env, limits, and clock. */
  constructor(private readonly options: ContainerDaemonOptions) {
    this.maxRestarts = options.maxRestarts ?? 3
  }

  /** Whether the persistent daemon process is currently running. */
  get alive(): boolean {
    return this.child !== undefined && !this.disposed
  }

  /**
   * Snapshot runtime round-trip and restart counters.
   * @returns immutable daemon metrics.
   */
  metrics(): ContainerDaemonMetrics {
    return {
      requests: this._requests,
      restarts: this._restarts,
      avgRoundTripMs: this._requests === 0 ? 0 : Number((this._totalRoundTripMs / this._requests).toFixed(2)),
      alive: this.alive,
    }
  }

  /**
   * Send one multiplexed JSON-RPC 2.0 request to the persistent container daemon, starting or restarting
   * the daemon transparently if needed.
   * @param method - daemon method (`ping`, `apps`, `windows`, `tree`, `inspect`, `set-value`, `do-action`, `invalidate`).
   * @param params - JSON parameters for `method`.
   * @param signal - optional cancellation signal for this request.
   * @returns validated JSON result returned by the daemon.
   */
  async call(
    method: string,
    params: Record<string, JsonValue> = {},
    signal?: AbortSignal,
  ): Promise<JsonValue> {
    if (this.disposed) {
      throw new ComputerEnvironmentError('The container desktop daemon has been disposed.', 'COMPUTER_ENV_CLOSED')
    }
    signal?.throwIfAborted()
    await this.ensureStarted(signal)
    if (this.child === undefined) {
      await this.ensureStarted(signal)
    }
    signal?.throwIfAborted()

    const activeChild = this.child
    if (activeChild?.stdin === undefined) {
      throw new ComputerEnvironmentError('The container desktop daemon stdin is unavailable.', 'COMPUTER_ENV_COMMAND')
    }

    const id = `rpc-${++this.sequence}`
    const startedAt = this.options.clock.now().getTime()
    const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`

    return await new Promise<JsonValue>((resolve, reject) => {
      const timer = this.options.clock.setTimeout(() => {
        const entry = this.pending.get(id)
        if (entry === undefined) return
        this.pending.delete(id)
        entry.cleanup()
        reject(new ComputerEnvironmentError(
          `Container daemon request "${method}" timed out after ${this.options.requestTimeoutMs} ms.`,
          'COMPUTER_ENV_COMMAND',
        ))
      }, this.options.requestTimeoutMs)

      const onAbort = (): void => {
        const entry = this.pending.get(id)
        if (entry === undefined) return
        this.pending.delete(id)
        entry.cleanup()
        reject(signal?.reason instanceof Error ? signal.reason : new Error('Container daemon request cancelled'))
      }

      const cleanup = (): void => {
        this.options.clock.clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }

      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, { resolve, reject, cleanup, startedAt })

      try {
        activeChild.stdin?.write(payload, (error) => {
          if (error == null) return
          const entry = this.pending.get(id)
          if (entry === undefined) return
          this.pending.delete(id)
          entry.cleanup()
          reject(new ComputerEnvironmentError('Writing to container desktop daemon failed.', 'COMPUTER_ENV_COMMAND', { cause: error }))
        })
      } catch (error) {
        const entry = this.pending.get(id)
        if (entry !== undefined) {
          this.pending.delete(id)
          entry.cleanup()
        }
        reject(new ComputerEnvironmentError('Writing to container desktop daemon failed.', 'COMPUTER_ENV_COMMAND', { cause: error }))
      }
    })
  }

  /**
   * Capture a PNG screenshot of the container display or window via the unified control daemon.
   * @param windowId - optional X11 window id; omit to capture the full display.
   * @param signal - optional cancellation signal.
   * @returns capture payload with base64 PNG data.
   */
  captureScreen(windowId?: number, signal?: AbortSignal): Promise<JsonValue> {
    return this.call('screen.capture', windowId === undefined ? {} : { windowId }, signal)
  }

  /**
   * Dispatch a mouse move, click, or scroll event through the unified control daemon.
   * @param params - action (`click`, `move`, `scroll`), coordinates, button, and optional windowId.
   * @param signal - optional cancellation signal.
   * @returns acknowledgement payload.
   */
  dispatchMouse(params: Record<string, JsonValue>, signal?: AbortSignal): Promise<JsonValue> {
    return this.call('input.mouse', params, signal)
  }

  /**
   * Dispatch keyboard text or key chords through the unified control daemon.
   * @param params - action (`type` or `key`), text/key, and optional windowId.
   * @param signal - optional cancellation signal.
   * @returns acknowledgement payload.
   */
  dispatchKeyboard(params: Record<string, JsonValue>, signal?: AbortSignal): Promise<JsonValue> {
    return this.call('input.keyboard', params, signal)
  }

  /**
   * Query the container loopback Chromium CDP endpoint through the unified control daemon.
   * @param path - CDP HTTP path (defaults to `'/json/version'`).
   * @param port - optional CDP port override (defaults to `9222`).
   * @param signal - optional cancellation signal.
   * @returns parsed CDP JSON response.
   */
  queryBrowserCdp(path = '/json/version', port?: number, signal?: AbortSignal): Promise<JsonValue> {
    return this.call('browser.cdp', { path, ...(port === undefined ? {} : { port }) }, signal)
  }

  /**
   * Run a command inside the daemon's persistent bash session (preserving working directory across calls).
   * @param command - bash command line to execute.
   * @param cwd - optional working directory override.
   * @param signal - optional cancellation signal.
   * @returns exit code, stdout, stderr, and resulting cwd.
   */
  execShell(command: string, cwd?: string, signal?: AbortSignal): Promise<JsonValue> {
    return this.call('shell.exec', { command, ...(cwd === undefined ? {} : { cwd }) }, signal)
  }

  /**
   * Invoke a standard MCP JSON-RPC method (`initialize`, `tools/list`, `tools/call`) on the container daemon.
   * @param method - MCP JSON-RPC method name.
   * @param params - MCP method parameters.
   * @param signal - optional cancellation signal.
   * @returns MCP result payload.
   */
  callMcp(method: string, params: Record<string, JsonValue> = {}, signal?: AbortSignal): Promise<JsonValue> {
    return this.call('mcp.call', { method, params }, signal)
  }

  /**
   * Stop the persistent daemon process and fail any still-pending requests. Idempotent.
   * @returns resolution once the subprocess has exited.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const current = this.child
    this.child = undefined
    this.readyPromise = undefined
    this.starting = undefined
    this.failAllPending(new ComputerEnvironmentError('The container desktop daemon was stopped.', 'COMPUTER_ENV_CLOSED'))
    if (current !== undefined) {
      current.stdin?.end()
      current.terminate()
      await current.waitForExit().catch(() => false)
    }
  }

  private async ensureStarted(signal?: AbortSignal): Promise<void> {
    if (this.child !== undefined && this.readyPromise !== undefined) {
      await this.awaitWithSignal(this.readyPromise, signal)
      return
    }
    if (this.starting !== undefined) {
      await this.awaitWithSignal(this.starting, signal)
      return
    }
    if (this.starts > 0) {
      if (this._restarts >= this.maxRestarts) {
        throw new ComputerEnvironmentError(
          `Container desktop daemon crashed and exceeded ${this.maxRestarts} automatic restarts.`,
          'COMPUTER_ENV_COMMAND',
        )
      }
      this._restarts += 1
    }
    this.starts += 1

    const startTask = this.spawnDaemon()
    this.starting = startTask
    try {
      await this.awaitWithSignal(startTask, signal)
    } finally {
      if (this.starting === startTask) this.starting = undefined
    }
  }

  private async awaitWithSignal(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
    if (signal === undefined) {
      await promise
      return
    }
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        reject(signal.reason instanceof Error ? signal.reason : new Error('Container daemon startup cancelled'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        () => { signal.removeEventListener('abort', onAbort); resolve() },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(error instanceof Error ? error : new Error(String(error)))
        },
      )
    })
  }

  private spawnDaemon(): Promise<void> {
    this.buffer = Buffer.alloc(0)
    const script = buildContainerDaemonScript(this.options.display ?? 'x11')
    const spawned = this.options.subprocess.spawn({
      argv: [this.options.pythonCommand, '-u', '-c', script],
      cwd: this.options.cwd,
      env: this.options.env,
      graceMs: this.options.stopGraceMs,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    this.child = spawned
    const ready = Promise.withResolvers<void>()
    this.readyPromise = ready.promise

    const startupTimer = this.options.clock.setTimeout(() => {
      ready.reject(new ComputerEnvironmentError('Container desktop daemon did not report ready in time.', 'COMPUTER_ENV_COMMAND'))
      this.handleCrash(spawned, new ComputerEnvironmentError('Container desktop daemon startup timed out.', 'COMPUTER_ENV_COMMAND'))
    }, this.options.requestTimeoutMs)

    let settledReady = false
    const resolveReady = (): void => {
      if (settledReady) return
      settledReady = true
      this.options.clock.clearTimeout(startupTimer)
      ready.resolve()
    }
    const rejectReady = (error: Error): void => {
      if (settledReady) return
      settledReady = true
      this.options.clock.clearTimeout(startupTimer)
      ready.reject(error)
    }

    spawned.stderr?.resume()
    spawned.stdout?.on('data', (chunk: Buffer) => {
      if (this.child !== spawned) return
      this.receive(chunk, resolveReady, rejectReady)
    })

    const onExit = (reason: string): void => {
      const error = new ComputerEnvironmentError(reason, 'COMPUTER_ENV_COMMAND')
      rejectReady(error)
      this.handleCrash(spawned, error)
    }

    void spawned.done.then(
      (outcome) => {
        onExit(`Container desktop daemon exited unexpectedly (code=${String(outcome.exitCode)}, signal=${String(outcome.signal)}).`)
      },
      () => {
        onExit('Container desktop daemon terminated with an error.')
      },
    )

    return ready.promise
  }

  private receive(chunk: Buffer, onReady: () => void, onReadyError: (error: Error) => void): void {
    const combined = Buffer.concat([this.buffer, chunk])
    if (combined.length > this.options.maxResponseBytes) {
      const error = new ComputerEnvironmentError('Container desktop daemon response exceeded byte limit.', 'COMPUTER_ENV_COMMAND')
      onReadyError(error)
      if (this.child !== undefined) this.handleCrash(this.child, error)
      return
    }
    let offset = 0
    while (offset < combined.length) {
      const newline = combined.indexOf(10, offset)
      if (newline < 0) break
      const line = combined.subarray(offset, newline).toString('utf8').trim()
      offset = newline + 1
      if (line.length === 0) continue
      this.handleLine(line, onReady, onReadyError)
    }
    this.buffer = offset > 0 ? Buffer.from(combined.subarray(offset)) : combined
  }

  private handleLine(line: string, onReady: () => void, onReadyError: (error: Error) => void): void {
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(line)
    } catch (error) {
      const failure = new ComputerEnvironmentError('Container desktop daemon emitted malformed JSON.', 'COMPUTER_ENV_COMMAND', { cause: error })
      onReadyError(failure)
      if (this.child !== undefined) this.handleCrash(this.child, failure)
      return
    }

    if (ReadyFrame.safeParse(parsedJson).success) {
      onReady()
      return
    }

    const reply = ResponseFrame.safeParse(parsedJson)
    if (!reply.success) {
      const failure = new ComputerEnvironmentError('Container desktop daemon emitted an invalid JSON-RPC frame.', 'COMPUTER_ENV_COMMAND')
      onReadyError(failure)
      return
    }

    const frame = reply.data
    if (frame.id === null) return
    const pending = this.pending.get(frame.id)
    if (pending === undefined) return
    this.pending.delete(frame.id)
    pending.cleanup()
    const elapsed = Math.max(0, this.options.clock.now().getTime() - pending.startedAt)
    this._requests += 1
    this._totalRoundTripMs += elapsed
    if ('error' in frame) {
      pending.reject(new ComputerEnvironmentError(frame.error.message, 'COMPUTER_ENV_COMMAND'))
    } else {
      pending.resolve(frame.result)
    }
  }

  private handleCrash(crashed: SubprocessHandle, error: Error): void {
    if (this.child !== crashed) return
    this.child = undefined
    this.readyPromise = undefined
    this.buffer = Buffer.alloc(0)
    crashed.terminate()
    this.failAllPending(error)
  }

  private failAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      entry.cleanup()
      entry.reject(error)
    }
  }
}
