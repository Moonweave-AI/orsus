/**
 * Automatic remote helper bootstrap for fresh Linux/macOS SSH servers:
 * uses a pre-installed helper when present, otherwise uploads a lightweight zero-dependency
 * Node ESM helper over SSH stdin, bringing the pinned Node.js to a server that has none, and serves
 * files only through a direct POSIX `ssh` command adapter when the server cannot run it.
 * @module @moonweaveai/orsus-ssh/bootstrap
 */

import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { Socket } from 'node:net'
import { z } from 'zod'
import {
  RemoteOperationError,
  SSH_PROTOCOL_VERSION,
  type HelperLaunch,
  type RemoteHelperConnection,
  type RemoteHelperPtcLaunch,
  type SshStreamEndpoint,
} from '@moonweaveai/orsus-remote-helper'
import { createAskpassSession, type SshAskpassSession } from './askpass.ts'
import { execSshCommand, probeHost, type SshCommandExecutor, type SshHostProbeResult, type SshHostProbeTarget } from './probe.ts'
import { fedBy } from './session.ts'
import {
  describeRuntimeLimit,
  installRemoteRuntime,
  runtimeSystemOf,
  shellCommand,
  type RemoteRuntimeSource,
  type SshRuntimeLimit,
  type SshSetupProgress,
} from './node-runtime.ts'
import { buildSshArgs, quotePosixShellArg, sshBinaryForPlatform } from './transport.ts'

/**
 * Self-contained zero-dependency Node ESM remote helper uploaded on demand to fresh POSIX
 * servers that lack a pre-installed SEA binary. Speaks `SSH_PROTOCOL_VERSION = 2` framed RPC.
 */
export const REMOTE_NODE_HELPER_SOURCE = [
  "import { createHash, randomBytes, randomUUID } from 'node:crypto'",
  "import { spawn } from 'node:child_process'",
  "import { readFileSync } from 'node:fs'",
  "import { access, chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'",
  "import { createConnection } from 'node:net'",
  "import { createServer as createTlsServer } from 'node:tls'",
  "import { dirname, isAbsolute, join, posix, resolve } from 'node:path'",
  "import { pipeline } from 'node:stream'",
  "import { fileURLToPath } from 'node:url'",
  '',
  'const PROTOCOL = 2',
  'const MAX_FRAME = 64 * 1024 * 1024',
  'const MAX_TEXT = 8 * 1024 * 1024',
  'const MAX_DONE = 256',
  'const PREPARATION_MS = 30000',
  'const TLS_OPTS = { ciphers: "PSK-AES256-GCM-SHA384", minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }',
  '',
  'if (process.argv[2] === "stream-bridge" && process.argv[3]) {',
  '  const sock = createConnection({ path: process.argv[3], allowHalfOpen: true })',
  '  process.stdin.pipe(sock)',
  '  sock.pipe(process.stdout)',
  '  sock.on("error", () => { process.exit(1) })',
  '  process.stdout.on("error", () => { process.exit(1) })',
  '  sock.on("close", () => { process.stdout.write("", () => { process.exit(0) }) })',
  '} else {',
  '  const entryPath = fileURLToPath(import.meta.url)',
  '  // With "mux" every stream shares this connection: [u32 length][u32 stream][u8 type][payload].',
  '  const MUX = process.argv[2] === "mux"',
  '  const WINDOW = 262144',
  '  const links = new Map()',
  '  const sendFrame = (id, type, payload = Buffer.alloc(0)) => {',
  '    const hdr = Buffer.alloc(9)',
  '    hdr.writeUInt32BE(payload.length, 0)',
  '    hdr.writeUInt32BE(id, 4)',
  '    hdr.writeUInt8(type, 8)',
  '    process.stdout.write(Buffer.concat([hdr, payload]))',
  '  }',
  '  const writeControl = (bytes) => { if (MUX) sendFrame(0, 2, bytes); else process.stdout.write(bytes) }',
  '  const openLink = async (id, path) => {',
  '    const link = { sock: null, credit: WINDOW, queue: [], waiting: [], ended: false }',
  '    links.set(id, link)',
  '    try {',
  '      const info = await lstat(path)',
  '      if (!isAbsolute(path) || posix.normalize(path) !== path || !info.isSocket() || info.uid !== process.getuid()) throw new Error("not a helper socket")',
  '    } catch { links.delete(id); sendFrame(id, 4); return }',
  '    if (links.get(id) !== link) return',
  '    const sock = createConnection({ path, allowHalfOpen: true })',
  '    link.sock = sock',
  '    link.flush = () => {',
  '      while (link.queue.length && link.credit > 0) {',
  '        const chunk = link.queue[0]',
  '        const part = chunk.subarray(0, Math.min(32768, link.credit))',
  '        if (part.length === chunk.length) link.queue.shift()',
  '        else link.queue[0] = chunk.subarray(part.length)',
  '        link.credit -= part.length',
  '        sendFrame(id, 2, part)',
  '      }',
  '      if (link.queue.length) sock.pause()',
  '      else {',
  '        sock.resume()',
  '        if (link.ended) { link.ended = false; sendFrame(id, 3); if (sock.destroyed) links.delete(id) }',
  '      }',
  '    }',
  '    sock.on("data", (chunk) => { link.queue.push(chunk); link.flush() })',
  '    sock.on("end", () => { link.ended = true; link.flush() })',
  '    sock.on("error", () => {})',
  '    sock.on("close", () => {',
  '      if (!sock.readableEnded) { if (links.delete(id)) sendFrame(id, 4) }',
  '      else if (!link.queue.length && !link.ended) links.delete(id)',
  '    })',
  '    for (const act of link.waiting.splice(0)) act()',
  '  }',
  '  const muxFrame = (id, type, payload) => {',
  '    if (type === 1) { void openLink(id, payload.toString("utf8")); return }',
  '    const link = links.get(id)',
  '    if (!link) return',
  '    if (type === 4) { links.delete(id); link.sock?.destroy(); return }',
  '    if (!link.sock) { link.waiting.push(() => muxFrame(id, type, payload)); return }',
  '    if (type === 2) link.sock.write(payload, () => { const n = Buffer.alloc(4); n.writeUInt32BE(payload.length); sendFrame(id, 5, n) })',
  '    else if (type === 3) link.sock.end()',
  '    else if (type === 5) { link.credit += payload.readUInt32BE(0); link.flush() }',
  '  }',
  '  let workspace = process.cwd()',
  '  let socketRoot = ""',
  '  let initialized = false',
  '  let closed = false',
  '  let leaseMs = 30000',
  '  let leaseTimer = null',
  '  const streams = new Map()',
  '  const procs = new Map()',
  '  const doneProcs = new Map()',
  '  const PTY_BRIDGE_PY = [',
  '    "import fcntl, json, os, pty, resource, select, signal, struct, subprocess, sys, termios, time",',
  '    "spec = json.loads(os.environ.pop(\\"ORSUS_PTY_SPEC\\"))",',
  '    "argv, cwd, cols, rows = spec[\\"argv\\"], spec[\\"cwd\\"], int(spec[\\"cols\\"]), int(spec[\\"rows\\"])",',
  '    "grace = max(spec[\\"graceMs\\"] / 1000.0, 0.001)",',
  '    "master, slave = pty.openpty()",',
  '    "fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack(\\"HHHH\\", rows, cols, 0, 0))",',
  '    "signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGTERM])",',
  '    "pid = os.fork()",',
  '    "if pid == 0:",',
  '    "  os.setsid()",',
  '    "  fcntl.ioctl(slave, termios.TIOCSCTTY, 0)",',
  '    "  os.close(master)",',
  '    "  os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)",',
  '    "  if slave > 2: os.close(slave)",',
  '    "  os.chdir(cwd)",',
  '    "  # Python ignores these two, and a started program would inherit that.",',
  '    "  for s in (signal.SIGPIPE, signal.SIGXFSZ): signal.signal(s, signal.SIG_DFL)",',
  '    "  signal.pthread_sigmask(signal.SIG_UNBLOCK, [signal.SIGTERM])",',
  '    "  os.execvpe(argv[0], argv, os.environ)",',
  '    "os.close(slave)",',
  '    "stdin_fd, stdout_fd = sys.stdin.fileno(), sys.stdout.fileno()",',
  '    "for fd in (master, stdin_fd, stdout_fd): os.set_blocking(fd, False)",',
  '    "SIGS = {n: getattr(signal, n) for n in (\\"SIGINT\\", \\"SIGTERM\\", \\"SIGKILL\\", \\"SIGTSTP\\", \\"SIGHUP\\")}",',
  '    "cmd_buf, typed, shown, status, quiet = b\\"\\", b\\"\\", b\\"\\", None, False",',
  '    "# asked: a stop was requested; deadline: when to use force next; forced: how often force was used.",',
  '    "asked, deadline, forced = False, None, 0",',
  '    "def ask(*_):",',
  '    "  global asked",',
  '    "  asked = True",',
  '    "def all_pids():",',
  '    "  try: return os.listdir(\\"/proc\\")",',
  '    "  except OSError: pass",',
  '    "  try: return subprocess.run([\\"ps\\", \\"-A\\", \\"-o\\", \\"pid=\\"], stdout=subprocess.PIPE).stdout.decode().split()",',
  '    "  except OSError: return []",',
  '    "# Every program of the terminal belongs to the session that the first one leads.",',
  '    "def members():",',
  '    "  found = [pid] if status is None else []",',
  '    "  for p in all_pids():",',
  '    "    try:",',
  '    "      if p.isdigit() and int(p) != pid and os.getsid(int(p)) == pid: found.append(int(p))",',
  '    "    except OSError: pass",',
  '    "  return found",',
  '    "def send(*signals):",',
  '    "  for p in members():",',
  '    "    for s in signals:",',
  '    "      try: os.kill(p, s)",',
  '    "      except OSError: pass",',
  '    "def stop():",',
  '    "  global deadline, forced",',
  '    "  now = time.monotonic()",',
  '    "  if deadline is None:",',
  '    "    deadline = now + grace",',
  '    "    send(signal.SIGTERM, signal.SIGHUP, signal.SIGCONT)",',
  '    "  elif now >= deadline:",',
  '    "    # Listing the programs can take long on a busy system, so the first one does not wait for it.",',
  '    "    try:",',
  '    "      if status is None: os.killpg(pid, signal.SIGKILL)",',
  '    "    except OSError: pass",',
  '    "    send(signal.SIGKILL)",',
  '    "    deadline, forced = time.monotonic() + 0.2, forced + 1",',
  '    "def show():",',
  '    "  global shown, stdout_fd",',
  '    "  try: shown = shown[os.write(stdout_fd, shown):]",',
  '    "  except BlockingIOError: pass",',
  '    "  except OSError: shown, stdout_fd = b\\"\\", -1",',
  '    "# None: nothing to read now; empty: no program has the terminal open.",',
  '    "def read_master():",',
  '    "  try: return os.read(master, 16384)",',
  '    "  except BlockingIOError: return None",',
  '    "  except OSError: return b\\"\\"",',
  '    "def command(msg):",',
  '    "  global typed",',
  '    "  op = msg.get(\\"op\\")",',
  '    "  if op == \\"write\\": typed += msg.get(\\"value\\", \\"\\").encode(\\"utf-8\\")",',
  '    "  elif op == \\"resize\\": fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack(\\"HHHH\\", int(msg[\\"rows\\"]), int(msg[\\"cols\\"]), 0, 0))",',
  '    "  elif op == \\"signal\\":",',
  '    "    s = SIGS.get(msg.get(\\"value\\"), signal.SIGTERM)",',
  '    "    try: os.killpg(os.tcgetpgrp(master) or pid, s)",',
  '    "    except OSError:",',
  '    "      if status is None: os.kill(pid, s)",',
  '    "signal.signal(signal.SIGTERM, ask)",',
  '    "signal.pthread_sigmask(signal.SIG_UNBLOCK, [signal.SIGTERM])",',
  '    "while True:",',
  '    "  if asked: stop()",',
  '    "  # Output that the reader has not taken yet holds back more output, but never the commands.",',
  '    "  rlist = ([master] if not quiet and not shown else []) + ([stdin_fd] if stdin_fd >= 0 else [])",',
  '    "  wlist = ([master] if typed and not quiet else []) + ([stdout_fd] if shown else [])",',
  '    "  ready, writable, _ = select.select(rlist, wlist, [], 0.05)",',
  '    "  quiet = False",',
  '    "  if stdout_fd in writable: show()",',
  '    "  if master in writable:",',
  '    "    try: typed = typed[os.write(master, typed):]",',
  '    "    except BlockingIOError: pass",',
  '    "    except OSError: typed = b\\"\\"",',
  '    "  if master in ready:",',
  '    "    data = read_master()",',
  '    "    # One of the programs can open the terminal again.",',
  '    "    if data == b\\"\\": quiet = True",',
  '    "    elif data and stdout_fd >= 0: shown = data",',
  '    "  if stdin_fd in ready:",',
  '    "    try: chunk = os.read(stdin_fd, 16384)",',
  '    "    except BlockingIOError: chunk = None",',
  '    "    except OSError: chunk = b\\"\\"",',
  '    "    if chunk: cmd_buf += chunk",',
  '    "    # The helper has gone.",',
  '    "    elif chunk == b\\"\\": stdin_fd, asked = -1, True",',
  '    "    while b\\"\\\\n\\" in cmd_buf:",',
  '    "      line, cmd_buf = cmd_buf.split(b\\"\\\\n\\", 1)",',
  '    "      try: command(json.loads(line.decode(\\"utf-8\\")))",',
  '    "      except (OSError, ValueError, KeyError, TypeError, AttributeError, struct.error): pass",',
  '    "  if status is None:",',
  '    "    ended, code = os.waitpid(pid, os.WNOHANG)",',
  '    "    if ended == pid: status = code",',
  '    "  if status is not None and (not asked or forced > 2 or (deadline is not None and not members())): break",',
  '    "# The last output; a background program that keeps writing does not prolong it, and a stop bounds the wait for the reader.",',
  '    "rest = 64",',
  '    "while stdout_fd >= 0:",',
  '    "  if asked:",',
  '    "    deadline = deadline or time.monotonic() + grace",',
  '    "    if time.monotonic() >= deadline: break",',
  '    "  if shown:",',
  '    "    select.select([], [stdout_fd], [], 0.05)",',
  '    "    show()",',
  '    "    continue",',
  '    "  rest, shown = rest - 1, read_master() or b\\"\\"",',
  '    "  if not shown or not rest: break",',
  '    "if os.WIFSIGNALED(status):",',
  '    "  # Ends in the same way, so that the helper reports the signal.",',
  '    "  s = os.WTERMSIG(status)",',
  '    "  resource.setrlimit(resource.RLIMIT_CORE, (0, 0))",',
  '    "  if s != signal.SIGKILL: signal.signal(s, signal.SIG_DFL)",',
  '    "  os.kill(os.getpid(), s)",',
  '    "sys.exit(os.WEXITSTATUS(status))",',
  '  ].join("\\n")',
  '  const writeSocketFrame = (sock, frame) => {',
  '    const body = Buffer.from(JSON.stringify(frame))',
  '    const hdr = Buffer.alloc(4)',
  '    hdr.writeUInt32BE(body.length)',
  '    sock.write(Buffer.concat([hdr, body]))',
  '  }',
  '  const createCollectForwarder = (sock, maxBytes) => {',
  '    let tail = Buffer.alloc(0)',
  '    let totalBytes = 0',
  '    let dirty = false',
  '    let stopped = false',
  '    let inflight = null',
  '    let nextReqId = 1',
  '    const waiters = new Map()',
  '    let rxBuf = Buffer.alloc(0)',
  '    const stop = () => { stopped = true; for (const r of waiters.values()) r(); waiters.clear() }',
  '    for (const event of ["error", "end", "close"]) sock.on(event, stop)',
  '    sock.on("data", (chunk) => {',
  '      rxBuf = Buffer.concat([rxBuf, chunk])',
  '      while (rxBuf.length >= 4) {',
  '        const len = rxBuf.readUInt32BE(0)',
  '        if (rxBuf.length < 4 + len) break',
  '        const text = rxBuf.subarray(4, 4 + len).toString("utf8")',
  '        rxBuf = rxBuf.subarray(4 + len)',
  '        try {',
  '          const msg = JSON.parse(text)',
  '          const done = waiters.get(msg.id)',
  '          if (done) { waiters.delete(msg.id); done() }',
  '        } catch {}',
  '      }',
  '    })',
  '    sock.resume()',
  '    const flush = async () => {',
  '      while (dirty && !stopped) {',
  '        dirty = false',
  '        const id = String(nextReqId++)',
  '        const ack = new Promise((resolve) => { waiters.set(id, resolve) })',
  '        try {',
  '          writeSocketFrame(sock, { type: "request", id, method: "snapshot", params: { tail: tail.toString("base64"), totalBytes } })',
  '          await ack',
  '        } catch { stopped = true; break }',
  '      }',
  '      inflight = null',
  '    }',
  '    return {',
  '      push: (chunk) => {',
  '        totalBytes += chunk.length',
  '        if (maxBytes <= 0) { tail = Buffer.alloc(0) }',
  '        else if (chunk.length >= maxBytes) { tail = Buffer.from(chunk.subarray(chunk.length - maxBytes)) }',
  '        else {',
  '          const combined = Buffer.concat([tail, chunk])',
  '          tail = combined.length > maxBytes ? combined.subarray(combined.length - maxBytes) : combined',
  '        }',
  '        if (!stopped) { dirty = true; if (!inflight) inflight = flush() }',
  '      },',
  '      finish: async () => {',
  '        if (!stopped) { dirty = true; if (!inflight) inflight = flush() }',
  '        while (inflight) await inflight',
  '        stopped = true',
  '        try { sock.end() } catch {}',
  '        return { tail: tail.toString("base64"), totalBytes }',
  '      },',
  '    }',
  '  }',
  '  const findOnPath = async (bin) => {',
  '    const dirs = (process.env.PATH || "/usr/local/bin:/usr/bin:/bin").split(":")',
  '    for (const dir of dirs) {',
  '      if (!dir) continue',
  '      const candidate = join(dir, bin)',
  '      try { await access(candidate); return candidate } catch {}',
  '    }',
  '    return null',
  '  }',
  '  const writeFrame = (frame) => {',
  '    const body = Buffer.from(JSON.stringify(frame))',
  '    const hdr = Buffer.alloc(4)',
  '    hdr.writeUInt32BE(body.length)',
  '    writeControl(Buffer.concat([hdr, body]))',
  '  }',
  '  const fail = (message, code) => {',
  '    const err = new Error(message)',
  '    if (code) err.code = code',
  '    return err',
  '  }',
  '  const versionOf = (st) => `${st.dev}:${st.ino}:${st.size}:${Math.trunc(st.mtimeMs)}`',
  '  const kindOf = (st) => st.isFile() ? "file" : st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symlink" : "other"',
  '  const safeKindOf = (st) => st.isFile() ? "file" : st.isDirectory() ? "directory" : "other"',
  '  const resolvePath = async (rawPath, cwd) => {',
  '    const base = cwd || workspace',
  '    const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(base, rawPath)',
  '    let cur = abs',
  '    const missing = []',
  '    while (true) {',
  '      try {',
  '        const canon = await realpath(cur)',
  '        return { targetKey: join(canon, ...missing.reverse()), displayPath: rawPath }',
  '      } catch (e) {',
  '        if (e && e.code !== "ENOENT") throw fail(String(e.message || e), "FS_IO_ERROR")',
  '        const parent = dirname(cur)',
  '        if (parent === cur) return { targetKey: abs, displayPath: rawPath }',
  '        missing.push(posix.basename(cur))',
  '        cur = parent',
  '      }',
  '    }',
  '  }',
  '  const contains = (root, child) => {',
  '    const rel = posix.relative(root, child)',
  '    return rel === "" || (!rel.startsWith("../") && rel !== ".." && !posix.isAbsolute(rel))',
  '  }',
  '  const enforcePolicy = async (targetKey, policy) => {',
  '    if (policy.mode === "read-only") throw fail("Access denied under read-only policy", "FS_SANDBOX_DENIED")',
  '    if (policy.mode === "danger-full-access") return',
  '    const root = (await resolvePath(policy.workspaceRoot)).targetKey',
  '    if (!contains(root, targetKey)) throw fail("Access denied outside workspace root", "FS_SANDBOX_DENIED")',
  '  }',
  '  const touchLease = (ms) => {',
  '    if (ms) leaseMs = ms',
  '    if (leaseTimer) clearTimeout(leaseTimer)',
  '    leaseTimer = setTimeout(() => { void shutdown() }, leaseMs)',
  '  }',
  '  const signalGroup = (pid, signal) => {',
  '    try { process.kill(-pid, signal); return true } catch { return false }',
  '  }',
  '  // A member that has ended but that nobody collects does not count, although kill(2) still finds it.',
  '  const groupRuns = async (pid) => {',
  '    if (!signalGroup(pid, 0)) return false',
  '    if (process.platform !== "linux") return true',
  '    const names = await readdir("/proc").catch(() => null)',
  '    if (!names) return true',
  '    for (const name of names) {',
  '      if (!/^[0-9]+$/.test(name)) continue',
  '      const text = await readFile(join("/proc", name, "stat"), "utf8").catch(() => "")',
  '      const [state, , group] = text.slice(text.lastIndexOf(")") + 2).split(" ")',
  '      if (Number(group) === pid && state !== "Z" && state !== "X") return true',
  '    }',
  '    return false',
  '  }',
  '  const groupEnded = async (pid) => {',
  '    for (let ms = 20; await groupRuns(pid); ms = Math.min(ms * 2, 500)) await new Promise((r) => { setTimeout(r, ms).unref() })',
  '  }',
  '  const settledWithin = (promise, ms) => new Promise((resolveWait) => {',
  '    const timer = setTimeout(resolveWait, ms)',
  '    void promise.then(() => { clearTimeout(timer); resolveWait() })',
  '  })',
  '  // Resolves once the process group is gone; a member that outlives graceMs is killed.',
  '  // The terminal bridge does the same for its session and ends by itself. Without /proc it lists the programs with',
  '  // ps, which takes seconds on a busy system, and one that is killed before that leaves programs running. The 15 s',
  '  // are for a bridge that hangs.',
  '  const stopProcess = (rec) => rec.stopping ??= (async () => {',
  '    const { child } = rec',
  '    if (child.pid === undefined) return',
  '    signalGroup(child.pid, "SIGTERM")',
  '    let killed = false',
  '    const limitMs = rec.params.graceMs + (rec.ptyMode ? 15000 : 0)',
  '    const kill = setTimeout(() => { killed = true; signalGroup(child.pid, "SIGKILL") }, limitMs)',
  '    while (!killed && await groupRuns(child.pid)) await new Promise((r) => { setTimeout(r, 20) })',
  '    clearTimeout(kill)',
  '    await rec.exited',
  '    // A process that left the group can still hold the pipes.',
  '    await settledWithin(rec.closed, rec.params.graceMs)',
  '    for (const stream of child.stdio) if (stream) stream.destroy()',
  '  })()',
  '  const releaseProcess = async (id, rec) => {',
  '    rec.released = true',
  '    clearTimeout(rec.expiry)',
  '    procs.delete(id)',
  '    for (const endpoint of Object.values(rec.endpoints)) endpoint.release()',
  '    if (rec.child) await stopProcess(rec)',
  '    await rm(rec.dir, { recursive: true, force: true }).catch(() => {})',
  '  }',
  '  const spawnProcess = async (rec, command, args, options) => {',
  '    if (rec.released) throw fail("Process was stopped before it started")',
  '    const child = spawn(command, args, { ...options, detached: true })',
  '    rec.child = child',
  '    rec.exited = new Promise((r) => { child.once("exit", (exitCode, signal) => { r({ exitCode, signal }) }) })',
  '    rec.closed = new Promise((r) => { child.once("close", r) })',
  '    child.stdin && child.stdin.on("error", () => {})',
  '    await new Promise((started, failed) => { child.once("spawn", started); child.once("error", failed) })',
  '    return child',
  '  }',
  '  // The result does not wait longer than graceMs for a program that was left running with an open pipe.',
  '  // The record stays until the process group has ended, so that such a program can still be stopped.',
  '  const finishProcess = (id, rec, collect) => {',
  '    rec.done = (async () => {',
  '      const outcome = await rec.exited',
  '      await settledWithin(rec.closed, rec.params.graceMs)',
  '      const result = { outcome, spills: {}, collected: await collect() }',
  '      doneProcs.set(id, result)',
  '      if (doneProcs.size > MAX_DONE) doneProcs.delete(doneProcs.keys().next().value)',
  '      return result',
  '    })()',
  '    rec.finished = Promise.all([rec.done, rec.closed, rec.exited.then(() => groupEnded(rec.child.pid))]).then(() => {',
  '      procs.delete(id)',
  '      void rm(rec.dir, { recursive: true, force: true }).catch(() => {})',
  '    })',
  '  }',
  '  const shutdown = async () => {',
  '    if (closed) return',
  '    closed = true',
  '    if (leaseTimer) clearTimeout(leaseTimer)',
  '    await Promise.all([...procs].map(([id, rec]) => releaseProcess(id, rec)))',
  '    streams.clear()',
  '    if (socketRoot) await rm(socketRoot, { recursive: true, force: true }).catch(() => {})',
  '    process.stdin.destroy()',
  '  }',
  '  const openEndpoint = async (path) => {',
  '    const capability = randomBytes(32)',
  '    let socket',
  '    let connect',
  '    let refuse',
  '    const connected = new Promise((r, j) => { connect = r; refuse = j })',
  '    void connected.catch(() => {})',
  '    const srv = createTlsServer({ ...TLS_OPTS, allowHalfOpen: true, pskCallback: (_s, idn) => idn === "dsh-stream" ? capability : null })',
  '    srv.on("secureConnection", (s) => {',
  '      s.on("error", () => {})',
  '      s.disableRenegotiation()',
  '      s.pause()',
  '      srv.close()',
  '      socket = s',
  '      connect(s)',
  '    })',
  '    await new Promise((r, j) => { srv.once("error", j); srv.listen(path, r) })',
  '    srv.unref()',
  '    await chmod(path, 0o600)',
  '    const release = () => {',
  '      srv.close()',
  '      if (socket) socket.destroy()',
  '      refuse(fail("SSH stream reservation closed"))',
  '    }',
  '    return { path, capability: capability.toString("hex"), connected, release }',
  '  }',
  '  const startProcess = async (id, rec) => {',
  '    const sockets = Object.fromEntries(await Promise.all(Object.entries(rec.endpoints).map(async ([k, v]) => [k, await v.connected])))',
  '    clearTimeout(rec.expiry)',
  '    const childEnv = { ...process.env }',
  '    if (rec.params.env && typeof rec.params.env === "object") {',
  '      for (const [k, v] of Object.entries(rec.params.env)) {',
  '        if (v === null || v === undefined) delete childEnv[k]',
  '        else childEnv[k] = String(v)',
  '      }',
  '    }',
  '    const cwd = (await resolvePath(rec.params.cwd || workspace)).targetKey',
  '    if (rec.isTerminal) {',
  '      const term = rec.params.terminal || {}',
  '      if (term.terminalType) childEnv.TERM = String(term.terminalType)',
  '      else if (!childEnv.TERM) childEnv.TERM = "xterm-256color"',
  '      const py = await findOnPath("python3")',
  '      let child',
  '      if (py) {',
  '        rec.ptyMode = true',
  '        const { argv, graceMs } = rec.params',
  '        childEnv.ORSUS_PTY_SPEC = JSON.stringify({ argv, cwd, graceMs: graceMs || 0, cols: term.cols || 80, rows: term.rows || 24 })',
  '        child = await spawnProcess(rec, py, ["-u", "-c", PTY_BRIDGE_PY], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] })',
  '      } else {',
  '        rec.ptyMode = false',
  '        child = await spawnProcess(rec, rec.params.argv[0], rec.params.argv.slice(1), { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] })',
  '      }',
  '      if (sockets.terminal) {',
  '        const outputs = rec.ptyMode ? [child.stdout] : [child.stdout, child.stderr]',
  '        for (const output of outputs) {',
  '          // Without a reader the output is dropped, so that the program does not wait for one.',
  '          if (sockets.terminal.destroyed) { output.resume(); continue }',
  '          output.pipe(sockets.terminal, { end: false })',
  '          sockets.terminal.once("close", () => { output.resume() })',
  '        }',
  '        child.once("close", () => { sockets.terminal.end() })',
  '        // Without the bridge a program that was left running holds the output open. The terminal then ends',
  '        // once its reader has the output so far; what a program keeps writing prolongs that by 1 MiB at most, or by',
  '        // 20 rounds in which nothing waited for the reader.',
  '        if (!rec.ptyMode) void rec.exited.then(async () => {',
  '          await settledWithin(rec.closed, rec.params.graceMs)',
  '          const received = () => outputs.reduce((sum, output) => sum + output.bytesRead, 0)',
  '          const limit = received() + 1048576',
  '          let rounds = 0',
  '          for (let before = -1; !sockets.terminal.writableEnded; await settledWithin(rec.closed, 50)) {',
  '            if (sockets.terminal.writableNeedDrain) continue',
  '            const now = received()',
  '            if (now === before || now > limit || ++rounds > 20) {',
  '              for (const output of outputs) output.unpipe(sockets.terminal).resume()',
  '              sockets.terminal.end()',
  '            }',
  '            before = now',
  '          }',
  '        })',
  '      }',
  '      finishProcess(id, rec, async () => ({}))',
  '      return { pid: child.pid || 1 }',
  '    }',
  '    if (sockets.control) childEnv.ORSUS_SUBPROCESS_CONTROL = "pipe"',
  '    const stdio = ["pipe", "pipe", "pipe", ...(sockets.control ? ["ignore", "ignore", "ignore", "ignore", "pipe"] : [])]',
  '    const child = await spawnProcess(rec, rec.params.argv[0], rec.params.argv.slice(1), { cwd, env: childEnv, stdio })',
  '    if (sockets.control) {',
  '      const control = child.stdio[7]',
  '      sockets.control.on("error", () => { control.destroy() })',
  '      control.on("error", () => { sockets.control.destroy() })',
  '      sockets.control.pipe(control).pipe(sockets.control)',
  '    }',
  '    const forwarders = {}',
  '    for (const name of ["stdout", "stderr"]) {',
  '      const mode = rec.params.stdio && rec.params.stdio[name]',
  '      const sock = sockets[name]',
  '      if (!sock) continue',
  '      if (typeof mode === "object" && mode !== null) {',
  '        const fwd = createCollectForwarder(sock, Number(mode.maxBytes) || 0)',
  '        forwarders[name] = fwd',
  '        child[name].on("data", fwd.push)',
  '      } else {',
  '        pipeline(child[name], sock, () => {})',
  '      }',
  '    }',
  '    if (sockets.stdin) pipeline(sockets.stdin, child.stdin, () => {})',
  '    else child.stdin.end()',
  '    finishProcess(id, rec, async () => {',
  '      const collected = {}',
  '      for (const [name, fwd] of Object.entries(forwarders)) {',
  '        // What a program that was left running writes later is not part of the result.',
  '        child[name].off("data", fwd.push).destroy()',
  '        collected[name] = await fwd.finish()',
  '      }',
  '      return collected',
  '    })',
  '    return {}',
  '  }',
  '  const handle = async (method, params) => {',
  '    if (method === "hello") {',
  '      if (initialized) throw fail("SSH helper handshake already completed")',
  '      if (params.protocol !== PROTOCOL) throw fail("Unsupported protocol version")',
  '      const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex")',
  '      const hash = digest(entryPath)',
  '      const bootstrapHash = params.bootstrapPath === undefined ? undefined : digest(params.bootstrapPath)',
  '      workspace = (await resolvePath(params.workspace)).targetKey',
  '      socketRoot = await mkdtemp("/tmp/orsus-ssh-")',
  '      initialized = true',
  '      touchLease(params.leaseMs)',
  '      return {',
  '        protocol: PROTOCOL, hash, kind: "node-script", platform: process.platform,',
  '        nodeVersion: process.version, executable: process.execPath, root: socketRoot, workspace,',
  '        ...(bootstrapHash === undefined ? {} : { bootstrapHash }),',
  '      }',
  '    }',
  '    if (!initialized || closed) throw fail("SSH helper is not accepting operations")',
  '    if (method === "heartbeat") { touchLease(); return null }',
  '    if (method === "close") { await shutdown(); return null }',
  '    if (method === "terminal.environment") return { platform: "posix", defaultShell: process.env.SHELL || "/bin/sh" }',
  '    if (method === "executable") {',
  '      const cmd = params.command',
  '      if (cmd.includes("/")) {',
  '        if (!isAbsolute(cmd)) throw fail("Relative executable path is unsupported")',
  '        await access(cmd).catch(() => { throw fail(`Executable not found: ${cmd}`, "SUBPROCESS_EXECUTABLE_NOT_FOUND") })',
  '        return cmd',
  '      }',
  '      const dirs = (process.env.PATH || "/usr/local/bin:/usr/bin:/bin").split(":")',
  '      for (const dir of dirs) {',
  '        if (!dir) continue',
  '        const candidate = join(dir, cmd)',
  '        try { await access(candidate); return candidate } catch {}',
  '      }',
  '      throw fail(`Executable not found: ${cmd}`, "SUBPROCESS_EXECUTABLE_NOT_FOUND")',
  '    }',
  '    if (method === "fs.resolve") return resolvePath(params.path, params.cwd)',
  '    if (method === "fs.lstat") {',
  '      const base = params.cwd || workspace',
  '      const abs = isAbsolute(params.path) ? resolve(params.path) : resolve(base, params.path)',
  '      try { const st = await lstat(abs); return { version: versionOf(st), type: kindOf(st), size: st.size } }',
  '      catch (e) { if (e && e.code === "ENOENT") return null; throw fail(String(e.message || e), "FS_IO_ERROR") }',
  '    }',
  '    if (method === "fs.stat") {',
  '      try { const st = await stat(params.target.targetKey); return { version: versionOf(st), type: safeKindOf(st), size: st.size } }',
  '      catch (e) { if (e && e.code === "ENOENT") return null; throw fail(String(e.message || e), "FS_IO_ERROR") }',
  '    }',
  '    if (method === "fs.list") {',
  '      const dir = params.target.targetKey',
  '      const names = (await readdir(dir)).sort()',
  '      const out = []',
  '      for (const name of names) {',
  '        const full = join(dir, name)',
  '        const resolved = await resolvePath(full)',
  '        const st = await stat(full).catch(() => null)',
  '        out.push({ name, type: st ? safeKindOf(st) : "other", target: resolved, ...(st ? { version: versionOf(st), size: st.size } : {}) })',
  '      }',
  '      return out',
  '    }',
  '    if (method === "fs.readText") {',
  '      const buf = await readFile(params.target.targetKey)',
  '      if (buf.length > MAX_TEXT) throw fail("File exceeds max text budget", "FS_TOO_LARGE")',
  '      if (buf.includes(0)) throw fail("Binary file is not UTF-8 text", "FS_NOT_TEXT")',
  '      return buf.toString("utf8")',
  '    }',
  '    if (method === "fs.stream") {',
  '      const text = await handle("fs.readText", params)',
  '      const id = randomUUID()',
  '      streams.set(id, { text, sent: false })',
  '      return id',
  '    }',
  '    if (method === "fs.next") {',
  '      const rec = streams.get(params.id)',
  '      if (!rec) throw fail("Unknown SSH text stream")',
  '      if (rec.sent) { streams.delete(params.id); return { done: true, value: "" } }',
  '      rec.sent = true',
  '      return { done: false, value: rec.text }',
  '    }',
  '    if (method === "fs.streamClose") { streams.delete(params.id); return null }',
  '    if (method === "fs.readBytes") {',
  '      const st = await stat(params.target.targetKey)',
  '      if (st.size > Math.min(params.maxBytes, MAX_TEXT)) throw fail("File exceeds byte cap", "FS_TOO_LARGE")',
  '      return (await readFile(params.target.targetKey)).toString("base64")',
  '    }',
  '    if (method === "fs.readRange") {',
  '      const fh = await open(params.target.targetKey, "r")',
  '      try {',
  '        const buf = Buffer.alloc(Math.min(params.length, MAX_TEXT))',
  '        const { bytesRead } = await fh.read(buf, 0, buf.length, params.offset)',
  '        return buf.subarray(0, bytesRead).toString("base64")',
  '      } finally { await fh.close() }',
  '    }',
  '    if (method === "fs.write") {',
  '      const key = params.target.targetKey',
  '      await enforcePolicy(key, params.policy)',
  '      const prev = await stat(key).catch(() => null)',
  '      if (params.expected && params.expected.kind === "createIfAbsent" && prev) throw fail("File already exists", "FS_NOT_OBSERVED")',
  '      if (params.expected && params.expected.kind === "replaceIfVersion" && (!prev || versionOf(prev) !== params.expected.version)) {',
  '        throw fail("File version changed", "FS_STALE_VERSION")',
  '      }',
  '      const before = prev ? await readFile(key, "utf8").catch(() => null) : null',
  '      await mkdir(dirname(key), { recursive: true })',
  '      await writeFile(key, params.content, "utf8")',
  '      const after = await stat(key)',
  '      return { operation: prev ? "update" : "create", version: versionOf(after), before, after: params.content }',
  '    }',
  '    if (method === "fs.edit") {',
  '      const key = params.target.targetKey',
  '      await enforcePolicy(key, params.policy)',
  '      const prev = await stat(key).catch(() => null)',
  '      if (!prev) throw fail("File missing", "FS_STALE_VERSION")',
  '      if (params.expected && versionOf(prev) !== params.expected.version) throw fail("File version changed", "FS_STALE_VERSION")',
  '      const before = await readFile(key, "utf8")',
  '      if (!before.includes(params.edit.oldString)) throw fail("Edit target not found", "FS_EDIT_NOT_FOUND")',
  '      const afterText = params.edit.replaceAll',
  '        ? before.replaceAll(params.edit.oldString, params.edit.newString)',
  '        : before.replace(params.edit.oldString, params.edit.newString)',
  '      await writeFile(key, afterText, "utf8")',
  '      const after = await stat(key)',
  '      return { version: versionOf(after), before, after: afterText }',
  '    }',
  '    if (method === "fs.writeBytes") {',
  '      const key = params.target.targetKey',
  '      await enforcePolicy(key, params.policy)',
  '      const prev = await stat(key).catch(() => null)',
  '      const bytes = Buffer.from(params.data, "base64")',
  '      await mkdir(dirname(key), { recursive: true })',
  '      await writeFile(key, bytes)',
  '      const after = await stat(key)',
  '      return { operation: prev ? "update" : "create", version: versionOf(after), bytes: bytes.length }',
  '    }',
  '    if (method === "fs.mkdir") {',
  '      const key = params.target.targetKey',
  '      await enforcePolicy(key, params.policy)',
  '      await mkdir(key, { recursive: params.recursive !== false })',
  '      return { target: await resolvePath(key) }',
  '    }',
  '    if (method === "fs.rename") {',
  '      await enforcePolicy(params.from.targetKey, params.policy)',
  '      await enforcePolicy(params.to.targetKey, params.policy)',
  '      await mkdir(dirname(params.to.targetKey), { recursive: true })',
  '      await rename(params.from.targetKey, params.to.targetKey)',
  '      return { target: await resolvePath(params.to.targetKey) }',
  '    }',
  '    if (method === "fs.delete") {',
  '      const key = params.target.targetKey',
  '      await enforcePolicy(key, params.policy)',
  '      const root = (await resolvePath(params.policy.workspaceRoot)).targetKey',
  '      if (key === root) throw fail("Cannot delete workspace root", "FS_SANDBOX_DENIED")',
  '      await rm(key, { recursive: params.recursive === true, force: false })',
  '      return { deleted: true }',
  '    }',
  '    if (method === "sandbox") {',
  '      if (!params || !Array.isArray(params.argv) || params.argv.length === 0) throw fail("Sandbox requires non-empty argv")',
  '      if (!params.policy || params.policy.mode === "danger-full-access") throw fail("Unconfined argv does not need a sandbox wrapper")',
  '      const root = (await resolvePath(params.policy.workspaceRoot)).targetKey',
  '      const bwrap = process.platform === "linux" ? await findOnPath("bwrap") : null',
  '      if (bwrap) {',
  '        const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]',
  '        if (params.policy.mode === "workspace-write") args.push("--bind", root, root)',
  '        args.push("--", ...params.argv)',
  '        return { argv: [bwrap, ...args], enforcement: "full", denialSignatures: ["Read-only file system", "Permission denied"], runnerFailureRules: [] }',
  '      }',
  '      return { argv: [...params.argv], enforcement: "partial", denialSignatures: [], runnerFailureRules: [] }',
  '    }',
  '    if (method === "process.prepare") {',
  '      const id = randomUUID()',
  '      const dir = join(socketRoot, randomBytes(6).toString("hex"))',
  '      const isTerminal = params.terminal !== undefined && params.terminal !== null',
  '      const names = isTerminal',
  '        ? ["terminal"]',
  '        : ["stdout", "stderr", ...(params.stdio && params.stdio.stdin === "pipe" ? ["stdin"] : []), ...(params.stdio && params.stdio.control === "pipe" ? ["control"] : [])]',
  '      const endpoints = {}',
  '      const rec = { params, dir, endpoints, child: null, done: null, released: false, isTerminal, ptyMode: false, activityRevision: 0 }',
  '      rec.expiry = setTimeout(() => { void releaseProcess(id, rec) }, PREPARATION_MS)',
  '      procs.set(id, rec)',
  '      try {',
  '        await mkdir(dir, { mode: 0o700 })',
  '        for (const name of names) endpoints[name] = await openEndpoint(join(dir, name))',
  '        if (closed || rec.released) throw fail("SSH helper is closing")',
  '      } catch (e) { await releaseProcess(id, rec); throw e }',
  '      return { id, streams: Object.fromEntries(Object.entries(endpoints).map(([k, v]) => [k, { path: v.path, capability: v.capability }])) }',
  '    }',
  '    if (method === "process.start") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec) throw fail("Unknown process id")',
  '      if (rec.starting) throw fail("SSH process launch was already requested")',
  '      rec.starting = true',
  '      try { return await startProcess(params.id, rec) } catch (e) { await releaseProcess(params.id, rec); throw e }',
  '    }',
  '    if (method === "terminal.resize") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.isTerminal || !rec.child) throw fail("Unknown terminal process id")',
  '      if (rec.ptyMode && rec.child.stdin && !rec.child.stdin.destroyed) {',
  '        rec.child.stdin.write(JSON.stringify({ op: "resize", cols: params.cols, rows: params.rows }) + "\\n")',
  '      }',
  '      return null',
  '    }',
  '    if (method === "terminal.write") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.isTerminal || !rec.child) throw fail("Unknown terminal process id")',
  '      rec.activityRevision += 1',
  '      if (rec.child.stdin && !rec.child.stdin.destroyed) {',
  '        if (rec.ptyMode) rec.child.stdin.write(JSON.stringify({ op: "write", value: String(params.value ?? "") }) + "\\n")',
  '        else rec.child.stdin.write(String(params.value ?? ""))',
  '      }',
  '      return null',
  '    }',
  '    if (method === "terminal.inspect") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.isTerminal || !rec.child || !rec.child.pid) return null',
  '      return { processGroupId: rec.child.pid, inputWaiting: true }',
  '    }',
  '    if (method === "terminal.activity") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.isTerminal) throw fail("Unknown terminal process id")',
  '      return { state: "unknown", revision: rec.activityRevision }',
  '    }',
  '    if (method === "terminal.signal") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.isTerminal || !rec.child || !rec.child.pid) throw fail("Unknown terminal process id")',
  '      const sig = String(params.value || "SIGINT")',
  '      if (rec.ptyMode && rec.child.stdin && !rec.child.stdin.destroyed) {',
  '        rec.child.stdin.write(JSON.stringify({ op: "signal", value: sig }) + "\\n")',
  '      } else {',
  '        try { rec.child.kill(sig) } catch {}',
  '      }',
  '      return rec.child.pid',
  '    }',
  '    if (method === "process.done") {',
  '      if (doneProcs.has(params.id)) return doneProcs.get(params.id)',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.done) throw fail("Process not started")',
  '      return rec.done',
  '    }',
  '    if (method === "process.wait") {',
  '      const rec = procs.get(params.id)',
  '      if (rec && rec.finished) await rec.finished',
  '      return true',
  '    }',
  '    if (method === "process.terminate") {',
  '      const rec = procs.get(params.id)',
  '      if (rec && rec.child) await stopProcess(rec)',
  '      else if (rec) await releaseProcess(params.id, rec)',
  '      return null',
  '    }',
  '    throw fail(`Unknown SSH helper operation: ${method}`)',
  '  }',
  '  let buf = Buffer.alloc(0)',
  '  const onControl = (chunk) => {',
  '    buf = Buffer.concat([buf, chunk])',
  '    while (buf.length >= 4) {',
  '      const size = buf.readUInt32BE(0)',
  '      if (size === 0 || size > MAX_FRAME) { void shutdown(); return }',
  '      if (buf.length < 4 + size) break',
  '      const body = buf.subarray(4, 4 + size).toString("utf8")',
  '      buf = buf.subarray(4 + size)',
  '      const frame = JSON.parse(body)',
  '      if (frame.type !== "request") continue',
  '      void handle(frame.method, frame.params).then(',
  '        (value) => { writeFrame({ type: "result", id: frame.id, value: value === undefined ? null : value }) },',
  '        (err) => { writeFrame({ type: "error", id: frame.id, error: { name: err.name || "Error", message: err.message || String(err), ...(err.code ? { code: String(err.code) } : {}) } }) },',
  '      )',
  '    }',
  '  }',
  '  let muxed = Buffer.alloc(0)',
  '  process.stdin.on("data", (chunk) => {',
  '    if (!MUX) { onControl(chunk); return }',
  '    muxed = Buffer.concat([muxed, chunk])',
  '    while (muxed.length >= 9 && muxed.length >= 9 + muxed.readUInt32BE(0)) {',
  '      const size = muxed.readUInt32BE(0)',
  '      const id = muxed.readUInt32BE(4)',
  '      const type = muxed.readUInt8(8)',
  '      const payload = muxed.subarray(9, 9 + size)',
  '      muxed = muxed.subarray(9 + size)',
  '      if (id !== 0) muxFrame(id, type, payload)',
  '      else if (type === 2) onControl(payload)',
  '      else if (type === 3) void shutdown()',
  '    }',
  '  })',
  '  process.stdin.on("end", () => { void shutdown() })',
  '  process.stdout.on("error", () => { void shutdown() })',
  '}',
  '',
].join('\n')

/** Lowercase SHA-256 hex digest of {@link REMOTE_NODE_HELPER_SOURCE}. */
export const REMOTE_NODE_HELPER_HASH: string = createHash('sha256')
  .update(REMOTE_NODE_HELPER_SOURCE, 'utf8')
  .digest('hex')

/** Input configuration for {@link bootstrapRemoteHelper}. */
export interface SshBootstrapTarget extends SshHostProbeTarget {
  /** Desired remote workspace directory; defaults to the remote login directory (`$HOME` / `pwd`). */
  readonly remoteWorkdir?: string | undefined
  /** Expected SHA-256 of a pre-installed `helperPath` when using an installed binary/script. */
  readonly helperHash?: string | undefined
  /**
   * Self-contained ESM source of the PTC worker bootstrap. A Node helper receives it beside the uploaded helper and
   * verifies its digest during the handshake. Without it a Node helper offers no `ptcLaunch`.
   */
  readonly ptcBootstrap?: string | undefined
  /** Pre-computed probe result to avoid a redundant round-trip when the caller already probed. */
  readonly probe?: SshHostProbeResult | undefined
  /** Brings the pinned Node.js to a server that has none; without it such a server serves files only. */
  readonly runtime?: RemoteRuntimeSource | undefined
  /** Observes the steps of preparing the server. */
  readonly onProgress?: ((progress: SshSetupProgress) => void) | undefined
}

/** Result of bootstrapping or locating a helper on an SSH host. */
export type SshBootstrapResult =
  | {
    readonly mode: 'installed'
    readonly launch: HelperLaunch
    readonly helper: string
    readonly helperHash: string
    readonly workspace: string
    /** Shell lines the session must run before the helper starts; absent when the server has every file. */
    readonly install?: string | undefined
  }
  | {
    readonly mode: 'bootstrapped-node'
    readonly launch: Extract<HelperLaunch, { kind: 'node-script' }>
    readonly helper: string
    readonly helperHash: string
    readonly workspace: string
    /** Shell lines the session must run before the helper starts; absent when the server has every file. */
    readonly install?: string | undefined
  }
  | {
    readonly mode: 'posix-fallback'
    readonly connection: RemoteHelperConnection
    readonly workspace: string
    /** Why the server cannot run the helper. */
    readonly limit: SshRuntimeLimit
  }

/** The line that separates the account's own shell output from the output of a command. */
const OUTPUT_START = 'orsus-output-begins'

/**
 * Direct POSIX `ssh` command adapter implementing {@link RemoteHelperConnection} when a remote
 * server lacks both a pre-installed SEA helper and a Node.js runtime.
 */
export class PosixSshFallbackConnection implements RemoteHelperConnection {
  /** Synthetic handshake coordinates matching {@link SSH_PROTOCOL_VERSION}. */
  readonly ready: RemoteHelperConnection['ready']
  private disposed = false
  private readonly textStreams = new Map<string, { readonly text: string; sent: boolean }>()
  private streamSeq = 0

  /**
   * @param target - validated SSH connection target options.
   * @param workspace - canonical absolute remote workspace directory.
   * @param platform - remote POSIX platform (`'linux'` or `'darwin'`).
   * @param executor - SSH command runner (injectable for testing).
   */
  constructor(
    private readonly target: SshHostProbeTarget,
    private readonly workspace: string,
    platform: 'linux' | 'darwin' = 'linux',
    private readonly executor: SshCommandExecutor = execSshCommand,
    /** Why the server cannot run the helper, named when a command or terminal is refused. */
    readonly limit: SshRuntimeLimit = { reason: 'no-node' },
  ) {
    this.ready = Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION,
      hash: REMOTE_NODE_HELPER_HASH,
      kind: 'node-script',
      platform,
      nodeVersion: 'posix-fallback',
      executable: '/bin/sh',
      root: '/tmp/orsus-posix-fallback',
      workspace,
      // Without the detail, which is the server's own words.
      notice: describeRuntimeLimit(target.host, { reason: limit.reason }),
    })
  }

  /** PTC execution requires a Node runtime or embedded helper on the remote host. */
  get ptcLaunch(): RemoteHelperPtcLaunch {
    throw new Error(describeRuntimeLimit(this.target.host, this.limit))
  }

  /**
   * Execute a remote-helper filesystem or executable operation directly via POSIX `ssh` commands.
   * @param method - remote helper RPC method name.
   * @param params - JSON request parameters.
   * @param result - response validation schema.
   * @param signal - optional cancellation signal.
   * @returns validated remote operation result.
   */
  async request<T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    if (this.disposed) throw new Error('SSH fallback connection is closed')
    signal?.throwIfAborted()
    const value = await this.dispatch(method, params, signal)
    return result.parse(value)
  }

  /** Raw stream forwarding is unsupported in the node-less POSIX fallback adapter. */
  connectStream(_endpoint: SshStreamEndpoint, _signal?: AbortSignal): Promise<Socket> {
    return Promise.reject(new Error(describeRuntimeLimit(this.target.host, this.limit)))
  }

  /** Mark the fallback adapter closed; idempotent. */
  dispose(): Promise<void> {
    this.disposed = true
    return Promise.resolve()
  }

  /** Run a command whose standard output is data, without what the account's shell scripts print before it. */
  private async readRemote(command: string, signal?: AbortSignal): Promise<string> {
    const output = await this.runRemote(`echo ${OUTPUT_START}; ${command}`, signal)
    const start = output.indexOf(`${OUTPUT_START}\n`)
    if (start < 0) throw new RemoteOperationError('The SSH host did not return the output of the command', 'FS_IO_ERROR')
    return output.slice(start + OUTPUT_START.length + 1)
  }

  private async runRemote(command: string, signal?: AbortSignal, stdin?: string): Promise<string> {
    const platform = this.target.platform ?? process.platform
    const binary = sshBinaryForPlatform(platform, this.target.sshBinary)
    let askpass: SshAskpassSession | undefined
    try {
      if (this.target.resolveSecret !== undefined) {
        askpass = await createAskpassSession(this.target.resolveSecret, { platform, connection: this.target })
      }
      const args = buildSshArgs({
        ...this.target,
        platform,
        useAskpass: askpass !== undefined,
        remoteCommand: command,
      })
      const output = await this.executor(binary, [...askpass?.args ?? [], ...args], {
        stdin,
        timeoutMs: this.target.timeoutMs ?? 30_000,
        signal,
        ...askpass?.processOptions(),
      })
      if (output.exitCode !== 0) {
        throw new RemoteOperationError(output.stderr.trim() || `Remote POSIX command failed (${String(output.exitCode)})`, 'FS_IO_ERROR')
      }
      return output.stdout
    } finally {
      await askpass?.close().catch(() => {})
    }
  }

  /** Apply the write policy to a target, then quote it and its parent directory for the remote shell. */
  private writablePath(
    targetKey: string,
    policy: { mode: string; workspaceRoot: string },
  ): { readonly q: string; readonly dir: string } {
    this.enforcePolicy(targetKey, policy)
    return { q: quotePosixShellArg(targetKey), dir: quotePosixShellArg(posix.dirname(targetKey)) }
  }

  private enforcePolicy(targetKey: string, policy: { mode: string; workspaceRoot: string }): void {
    if (policy.mode === 'read-only') {
      throw new RemoteOperationError('Access denied under read-only mode', 'FS_SANDBOX_DENIED')
    }
    if (policy.mode === 'danger-full-access') return
    const rel = posix.relative(policy.workspaceRoot, targetKey)
    if (rel !== '' && (rel.startsWith('../') || rel === '..' || posix.isAbsolute(rel))) {
      throw new RemoteOperationError('Path is outside workspace root', 'FS_SANDBOX_DENIED')
    }
  }

  private async dispatch(method: string, raw: unknown, signal?: AbortSignal): Promise<unknown> {
    if (method === 'heartbeat' || method === 'close') return null
    if (method === 'terminal.environment') return { platform: 'posix', defaultShell: '/bin/sh' }
    if (method.startsWith('process.') || method.startsWith('terminal.')) {
      throw new RemoteOperationError(describeRuntimeLimit(this.target.host, this.limit), 'SUBPROCESS_UNAVAILABLE')
    }
    if (method === 'fs.resolve') {
      const input = z.object({ path: z.string(), cwd: z.string().optional() }).parse(raw)
      const base = input.cwd ?? this.workspace
      const normalized = input.path.startsWith('/') ? posix.normalize(input.path) : posix.resolve(base, input.path)
      return { targetKey: normalized, displayPath: input.path }
    }
    if (method === 'fs.stat' || method === 'fs.lstat') {
      const path = method === 'fs.stat'
        ? z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw).target.targetKey
        : (() => {
          const input = z.object({ path: z.string(), cwd: z.string().optional() }).parse(raw)
          return input.path.startsWith('/') ? posix.normalize(input.path) : posix.resolve(input.cwd ?? this.workspace, input.path)
        })()
      const q = quotePosixShellArg(path)
      const flag = method === 'fs.lstat' ? 'test -L' : 'false'
      const script = [
        `if ${flag} ${q}; then echo "symlink:0";`,
        `elif test -f ${q}; then echo "file:$(wc -c < ${q} | tr -d ' ')";`,
        `elif test -d ${q}; then echo "directory:0";`,
        `elif test -e ${q}; then echo "other:0";`,
        'else echo "absent:0"; fi',
      ].join(' ')
      const line = (await this.readRemote(shellCommand(script), signal)).trim()
      const [type = 'absent', sizeRaw = '0'] = line.split(':')
      if (type === 'absent') return null
      return { version: `posix:${sizeRaw}`, type, size: Number(sizeRaw) || 0 }
    }
    if (method === 'fs.list') {
      const { target } = z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw)
      const q = quotePosixShellArg(target.targetKey)
      const script = `ls -1A ${q} | while IFS= read -r n; do p=${q}/"$n"; if test -d "$p"; then t=directory; elif test -f "$p"; then t=file; else t=other; fi; printf '%s\\t%s\\n' "$t" "$n"; done`
      const out = await this.readRemote(shellCommand(script), signal)
      return out
        .split(/\r?\n/u)
        .filter(line => line.length > 0)
        .map((line) => {
          const [type = 'other', name = ''] = line.split('\t')
          const key = posix.join(target.targetKey, name)
          return { name, type, target: { targetKey: key, displayPath: key } }
        })
        .sort((a, b) => a.name.localeCompare(b.name))
    }
    if (method === 'sandbox') {
      const input = z.object({
        argv: z.array(z.string()).min(1),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      if (input.policy.mode === 'danger-full-access') {
        throw new RemoteOperationError('Unconfined argv does not need a sandbox wrapper', 'FS_IO_ERROR')
      }
      return { argv: [...input.argv], enforcement: 'partial', denialSignatures: [], runnerFailureRules: [] }
    }
    if (method === 'fs.readText') {
      const { target } = z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw)
      return this.readRemote(`cat -- ${quotePosixShellArg(target.targetKey)}`, signal)
    }
    if (method === 'fs.stream') {
      const { target } = z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw)
      const text = await this.readRemote(`cat -- ${quotePosixShellArg(target.targetKey)}`, signal)
      const id = `posix-stream-${++this.streamSeq}`
      this.textStreams.set(id, { text, sent: false })
      return id
    }
    if (method === 'fs.next') {
      const { id } = z.object({ id: z.string() }).parse(raw)
      const rec = this.textStreams.get(id)
      if (rec === undefined) throw new RemoteOperationError('Unknown SSH text stream', 'FS_IO_ERROR')
      if (rec.sent) {
        this.textStreams.delete(id)
        return { done: true, value: '' }
      }
      rec.sent = true
      return { done: false, value: rec.text }
    }
    if (method === 'fs.streamClose') {
      const { id } = z.object({ id: z.string() }).parse(raw)
      this.textStreams.delete(id)
      return null
    }
    if (method === 'fs.edit') {
      const input = z.object({
        target: z.object({ targetKey: z.string() }),
        edit: z.object({ oldString: z.string(), newString: z.string(), replaceAll: z.boolean().optional() }),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      this.enforcePolicy(input.target.targetKey, input.policy)
      const q = quotePosixShellArg(input.target.targetKey)
      const before = await this.readRemote(`cat -- ${q}`, signal)
      if (!before.includes(input.edit.oldString)) {
        throw new RemoteOperationError('Edit target not found', 'FS_EDIT_NOT_FOUND')
      }
      const after = input.edit.replaceAll === true
        ? before.replaceAll(input.edit.oldString, input.edit.newString)
        : before.replace(input.edit.oldString, input.edit.newString)
      await this.runRemote(`cat > ${q}`, signal, after)
      return { version: `posix:${Buffer.byteLength(after)}`, before, after }
    }
    if (method === 'fs.readBytes') {
      const { target } = z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw)
      const encoded = await this.readRemote(`base64 < ${quotePosixShellArg(target.targetKey)} | tr -d '\\n'`, signal)
      return encoded.trim()
    }
    if (method === 'fs.write') {
      const input = z.object({
        target: z.object({ targetKey: z.string() }),
        content: z.string(),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      const { q, dir } = this.writablePath(input.target.targetKey, input.policy)
      await this.runRemote(`mkdir -p -- ${dir} && cat > ${q}`, signal, input.content)
      return { operation: 'update', version: `posix:${Buffer.byteLength(input.content)}`, before: null, after: input.content }
    }
    if (method === 'fs.writeBytes') {
      const input = z.object({
        target: z.object({ targetKey: z.string() }),
        data: z.base64(),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      const { q, dir } = this.writablePath(input.target.targetKey, input.policy)
      await this.runRemote(`mkdir -p -- ${dir} && base64 -d > ${q}`, signal, input.data)
      const bytes = Buffer.from(input.data, 'base64').length
      return { operation: 'update', version: `posix:${bytes}`, bytes }
    }
    if (method === 'fs.mkdir') {
      const input = z.object({
        target: z.object({ targetKey: z.string() }),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      this.enforcePolicy(input.target.targetKey, input.policy)
      await this.runRemote(`mkdir -p -- ${quotePosixShellArg(input.target.targetKey)}`, signal)
      return { target: { targetKey: input.target.targetKey, displayPath: input.target.targetKey } }
    }
    if (method === 'fs.rename') {
      const input = z.object({
        from: z.object({ targetKey: z.string() }),
        to: z.object({ targetKey: z.string() }),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      this.enforcePolicy(input.from.targetKey, input.policy)
      this.enforcePolicy(input.to.targetKey, input.policy)
      await this.runRemote(`mv -- ${quotePosixShellArg(input.from.targetKey)} ${quotePosixShellArg(input.to.targetKey)}`, signal)
      return { target: { targetKey: input.to.targetKey, displayPath: input.to.targetKey } }
    }
    if (method === 'fs.delete') {
      const input = z.object({
        target: z.object({ targetKey: z.string() }),
        recursive: z.boolean().optional(),
        policy: z.object({ mode: z.string(), workspaceRoot: z.string() }),
      }).parse(raw)
      this.enforcePolicy(input.target.targetKey, input.policy)
      if (input.target.targetKey === input.policy.workspaceRoot) {
        throw new RemoteOperationError('Cannot delete workspace root', 'FS_SANDBOX_DENIED')
      }
      const flags = input.recursive === true ? '-rf' : '-f'
      await this.runRemote(`rm ${flags} -- ${quotePosixShellArg(input.target.targetKey)}`, signal)
      return { deleted: true }
    }
    if (method === 'executable') {
      const { command } = z.object({ command: z.string() }).parse(raw)
      const resolved = (await this.readRemote(`command -v -- ${quotePosixShellArg(command)}`, signal)).trim()
      if (!resolved.startsWith('/')) {
        throw new RemoteOperationError(`Executable not found: ${command}`, 'SUBPROCESS_EXECUTABLE_NOT_FOUND')
      }
      return resolved
    }
    throw new RemoteOperationError(`Unsupported POSIX fallback operation: ${method}`, 'FS_IO_ERROR')
  }
}

/**
 * Bootstrap or locate the remote helper on an SSH host.
 * Prefers a verified pre-installed helper, otherwise installs a lightweight zero-dependency
 * Node ESM helper over SSH stdin when Node exists, or falls back to {@link PosixSshFallbackConnection}.
 * @param target - SSH host target, optional pre-installed helper path/hash, and remote workspace.
 * @param signal - optional caller cancellation.
 * @param executor - optional SSH command runner for deterministic testing.
 * @returns bootstrap mode, launch coordinates (or fallback connection), and resolved remote workspace.
 */
export async function bootstrapRemoteHelper(
  target: SshBootstrapTarget,
  signal?: AbortSignal,
  executor: SshCommandExecutor = execSshCommand,
): Promise<SshBootstrapResult> {
  signal?.throwIfAborted()
  target.onProgress?.({ stage: target.session !== undefined && !target.session.pool.has(target.session.key) ? 'connect' : 'examine' })
  const ptcHash = target.ptcBootstrap === undefined ? undefined
    : createHash('sha256').update(target.ptcBootstrap, 'utf8').digest('hex')
  const cacheName = (name: string, hash: string): string => `${name}-${hash.slice(0, 16)}.mjs`
  const probe = target.probe ?? await probeHost(target.session === undefined ? target : {
    ...target,
    cachedFiles: [
      { name: cacheName('ssh-helper', REMOTE_NODE_HELPER_HASH), sha256: REMOTE_NODE_HELPER_HASH },
      ...(ptcHash === undefined ? [] : [{ name: cacheName('ptc-worker', ptcHash), sha256: ptcHash }]),
    ],
  }, signal, executor)
  if (!probe.ok) {
    throw new Error(`SSH host "${target.host}" is unreachable: ${probe.error ?? 'probe failed'}`)
  }
  if (target.session !== undefined) target.onProgress?.({ stage: 'examine' })

  const platform = target.platform ?? process.platform
  const binary = sshBinaryForPlatform(platform, target.sshBinary)
  const run = target.session === undefined ? executor : target.session.pool.executor(target.session.key, executor)
  const runCommand = async (
    remoteCommand: string,
    stdin?: string | Uint8Array,
    onStdinProgress?: (sent: number, total: number) => void,
    stop: AbortSignal | undefined = signal,
  ): Promise<string> => {
    let askpass: SshAskpassSession | undefined
    try {
      if (target.resolveSecret !== undefined) {
        askpass = await createAskpassSession(target.resolveSecret, { platform, connection: target })
      }
      const args = buildSshArgs({
        ...target,
        platform,
        useAskpass: askpass !== undefined,
        remoteCommand,
      })
      const output = await run(binary, [...askpass?.args ?? [], ...args], {
        stdin,
        // A large transfer on a slow line has no total deadline; keepalives end a dead connection.
        ...(stdin instanceof Uint8Array ? {} : { timeoutMs: target.timeoutMs ?? 20_000 }),
        signal: stop,
        ...askpass?.processOptions(),
        ...(onStdinProgress === undefined ? {} : { onStdinProgress }),
      })
      if (output.exitCode !== 0) {
        throw new Error(output.stderr.trim() || `SSH bootstrap command failed with code ${String(output.exitCode)}`)
      }
      return output.stdout
    } finally {
      await askpass?.close().catch(() => {})
    }
  }

  const resolvedWorkspace = target.remoteWorkdir !== undefined && target.remoteWorkdir.startsWith('/')
    ? target.remoteWorkdir
    : probe.workdir ?? ((await runCommand('echo; pwd')).trim().replace(/^[\s\S]*\n/u, '') || '/tmp')

  const install: string[] = []
  const upload = async (name: string, source: string, hash: string): Promise<string> => {
    // With a signed-in session the file travels with the start of the helper, and only when the server lacks it.
    if (target.session !== undefined && probe.home?.startsWith('/') === true) {
      const file = cacheName(name, hash)
      const path = `${probe.home}/.cache/orsus/${file}`
      if (probe.cached?.includes(file) !== true) {
        const quoted = quotePosixShellArg(path)
        const folder = quotePosixShellArg(`${probe.home}/.cache/orsus`)
        install.push(fedBy(`mkdir -p ${folder} && chmod 700 ${folder} && base64 -d`,
          ` > ${quoted}.$$.tmp && chmod 600 ${quoted}.$$.tmp && mv -f ${quoted}.$$.tmp ${quoted}`, source))
      }
      return path
    }
    const installScript = [
      'dir="${HOME:-/tmp}/.cache/orsus"',
      'mkdir -p "$dir" && chmod 700 "$dir"',
      `target="$dir/${cacheName(name, hash)}"`,
      'tmp="$target.$$.tmp"',
      'cat > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$target"',
      'printf "\\n%s\\n" "$target"',
    ].join(' && ')
    // A login script may print before the last line, which is the path.
    const uploadedPath = (await runCommand(shellCommand(installScript), source)).trim().replace(/^[\s\S]*\n/u, '')
    if (!uploadedPath.startsWith('/')) {
      throw new Error('SSH helper bootstrap did not return an absolute remote script path')
    }
    return uploadedPath
  }
  const nodeLaunch = async (node: string): Promise<Extract<HelperLaunch, { kind: 'node-script' }>> => {
    if (target.ptcBootstrap === undefined || ptcHash === undefined) return { kind: 'node-script', node }
    return { kind: 'node-script', node, bootstrapPath: await upload('ptc-worker', target.ptcBootstrap, ptcHash), bootstrapHash: ptcHash }
  }

  const installed = target.helperPath !== undefined && target.helperHash !== undefined && probe.hasHelper
    ? { path: target.helperPath, hash: target.helperHash }
    : undefined
  const script = installed === undefined || installed.path.endsWith('.js') || installed.path.endsWith('.mjs')
  let node = probe.nodePath
  let limit: SshRuntimeLimit = { reason: 'no-node' }
  if (script && node === undefined) {
    if (target.runtime === undefined) {
      const system = runtimeSystemOf(probe)
      if (typeof system !== 'string') limit = system
    } else {
      const brought = await installRemoteRuntime({
        server: JSON.stringify([target.username, target.host, target.port, target.proxyJump]),
        facts: probe,
        source: target.runtime,
        run: runCommand,
        signal,
        onProgress: target.onProgress,
      })
      if ('node' in brought) node = brought.node
      else limit = brought.limit
    }
  }

  if (installed !== undefined) {
    const launch: HelperLaunch = script ? await nodeLaunch(node ?? '/usr/bin/node') : { kind: 'executable' }
    return {
      mode: 'installed', launch, helper: installed.path, helperHash: installed.hash, workspace: resolvedWorkspace,
      ...(install.length === 0 ? {} : { install: install.join('\n') }),
    }
  }

  if (node !== undefined) {
    const [helper, launch] = await Promise.all([
      upload('ssh-helper', REMOTE_NODE_HELPER_SOURCE, REMOTE_NODE_HELPER_HASH),
      nodeLaunch(node),
    ])
    return {
      mode: 'bootstrapped-node',
      launch,
      helper,
      helperHash: REMOTE_NODE_HELPER_HASH,
      workspace: resolvedWorkspace,
      ...(install.length === 0 ? {} : { install: install.join('\n') }),
    }
  }

  const remotePlatform = probe.remoteOs?.toLowerCase().includes('darwin') ? 'darwin' : 'linux'
  return {
    mode: 'posix-fallback',
    connection: new PosixSshFallbackConnection(target, resolvedWorkspace, remotePlatform, executor, limit),
    workspace: resolvedWorkspace,
    limit,
  }
}
