/**
 * Automatic remote helper bootstrap for fresh Linux/macOS SSH servers:
 * uses a pre-installed helper when present, uploads a lightweight zero-dependency
 * Node ESM helper over SSH stdin when Node is available, or falls back to a direct
 * POSIX `ssh` command adapter when Node is absent.
 * @module @moonweaveai/orsus-ssh/bootstrap
 */

import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { Socket } from 'node:net'
import { z } from 'zod'
import {
  RemoteOperationError,
  SSH_PROTOCOL_VERSION,
  type HelperHello,
  type HelperLaunch,
  type RemoteHelperConnection,
  type RemoteHelperPtcLaunch,
  type SshStreamEndpoint,
} from '@moonweaveai/orsus-remote-helper'
import { createAskpassSession, type SshAskpassSession } from './askpass.ts'
import { execSshCommand, probeHost, type SshCommandExecutor, type SshHostProbeResult, type SshHostProbeTarget } from './probe.ts'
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
  "import { fileURLToPath } from 'node:url'",
  '',
  'const PROTOCOL = 2',
  'const MAX_FRAME = 64 * 1024 * 1024',
  'const MAX_TEXT = 8 * 1024 * 1024',
  'const TLS_OPTS = { ciphers: "PSK-AES256-GCM-SHA384", minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }',
  '',
  'if (process.argv[2] === "stream-bridge" && process.argv[3]) {',
  '  const sock = createConnection({ path: process.argv[3], allowHalfOpen: true })',
  '  process.stdin.pipe(sock)',
  '  sock.pipe(process.stdout)',
  '  sock.on("error", () => { process.exit(1) })',
  '  sock.on("close", () => { process.exit(0) })',
  '} else {',
  '  const entryPath = fileURLToPath(import.meta.url)',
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
  '    "import fcntl, json, os, pty, select, signal, struct, sys, termios",',
  '    "spec = json.loads(os.environ.pop(\\"ORSUS_PTY_SPEC\\"))",',
  '    "argv, cwd, cols, rows = spec[\\"argv\\"], spec[\\"cwd\\"], int(spec[\\"cols\\"]), int(spec[\\"rows\\"])",',
  '    "master, slave = pty.openpty()",',
  '    "fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack(\\"HHHH\\", rows, cols, 0, 0))",',
  '    "pid = os.fork()",',
  '    "if pid == 0:",',
  '    "  os.setsid()",',
  '    "  fcntl.ioctl(slave, termios.TIOCSCTTY, 0)",',
  '    "  os.close(master)",',
  '    "  os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)",',
  '    "  if slave > 2: os.close(slave)",',
  '    "  os.chdir(cwd)",',
  '    "  os.execvpe(argv[0], argv, os.environ)",',
  '    "os.close(slave)",',
  '    "stdin_fd = sys.stdin.fileno()",',
  '    "stdout_fd = sys.stdout.fileno()",',
  '    "os.set_blocking(master, False)",',
  '    "os.set_blocking(stdin_fd, False)",',
  '    "cmd_buf = b\\"\\"",',
  '    "SIGS = {\\"SIGINT\\": signal.SIGINT, \\"SIGTERM\\": signal.SIGTERM, \\"SIGKILL\\": signal.SIGKILL, \\"SIGTSTP\\": signal.SIGTSTP, \\"SIGHUP\\": signal.SIGHUP}",',
  '    "alive = True",',
  '    "while alive:",',
  '    "  rlist = [master] + ([stdin_fd] if stdin_fd >= 0 else [])",',
  '    "  try: ready, _, _ = select.select(rlist, [], [], 0.05)",',
  '    "  except InterruptedError: ready = []",',
  '    "  if master in ready:",',
  '    "    try:",',
  '    "      data = os.read(master, 16384)",',
  '    "      if not data: alive = False",',
  '    "      else: os.write(stdout_fd, data)",',
  '    "    except OSError: alive = False",',
  '    "  if stdin_fd >= 0 and stdin_fd in ready:",',
  '    "    try: chunk = os.read(stdin_fd, 16384)",',
  '    "    except OSError: chunk = b\\"\\"",',
  '    "    if not chunk: stdin_fd = -1",',
  '    "    else:",',
  '    "      cmd_buf += chunk",',
  '    "      while b\\"\\\\n\\" in cmd_buf:",',
  '    "        line, cmd_buf = cmd_buf.split(b\\"\\\\n\\", 1)",',
  '    "        if not line: continue",',
  '    "        try: msg = json.loads(line.decode(\\"utf-8\\"))",',
  '    "        except Exception: continue",',
  '    "        op = msg.get(\\"op\\")",',
  '    "        if op == \\"write\\":",',
  '    "          try: os.write(master, msg.get(\\"value\\", \\"\\").encode(\\"utf-8\\"))",',
  '    "          except OSError: pass",',
  '    "        elif op == \\"resize\\":",',
  '    "          try: fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack(\\"HHHH\\", int(msg[\\"rows\\"]), int(msg[\\"cols\\"]), 0, 0))",',
  '    "          except OSError: pass",',
  '    "        elif op == \\"signal\\":",',
  '    "          s = SIGS.get(msg.get(\\"value\\"), signal.SIGTERM)",',
  '    "          try:",',
  '    "            pg = os.tcgetpgrp(master)",',
  '    "            os.killpg(pg if pg > 0 else pid, s)",',
  '    "          except OSError:",',
  '    "            try: os.kill(pid, s)",',
  '    "            except OSError: pass",',
  '    "  wpid, status = os.waitpid(pid, os.WNOHANG)",',
  '    "  if wpid == pid:",',
  '    "    while True:",',
  '    "      try:",',
  '    "        rem = os.read(master, 16384)",',
  '    "        if not rem: break",',
  '    "        os.write(stdout_fd, rem)",',
  '    "      except OSError: break",',
  '    "    os.close(master)",',
  '    "    sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, \\"waitstatus_to_exitcode\\") else ((status >> 8) & 255))",',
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
  '    sock.on("error", () => { stopped = true; for (const r of waiters.values()) r(); waiters.clear() })',
  '    sock.on("close", () => { stopped = true; for (const r of waiters.values()) r(); waiters.clear() })',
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
  '        const id = nextReqId++',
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
  '    process.stdout.write(Buffer.concat([hdr, body]))',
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
  '  const shutdown = async () => {',
  '    if (closed) return',
  '    closed = true',
  '    if (leaseTimer) clearTimeout(leaseTimer)',
  '    for (const p of procs.values()) { try { p.child && p.child.kill("SIGTERM") } catch {} }',
  '    procs.clear()',
  '    streams.clear()',
  '    if (socketRoot) await rm(socketRoot, { recursive: true, force: true }).catch(() => {})',
  '    process.stdin.destroy()',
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
  '      await mkdir(dir, { mode: 0o700 })',
  '      const isTerminal = params.terminal !== undefined && params.terminal !== null',
  '      const names = isTerminal',
  '        ? ["terminal"]',
  '        : ["stdout", "stderr", ...(params.stdio && params.stdio.stdin === "pipe" ? ["stdin"] : []), ...(params.stdio && params.stdio.control === "pipe" ? ["control"] : [])]',
  '      const endpoints = {}',
  '      for (const name of names) {',
  '        const capability = randomBytes(32)',
  '        const sockPath = join(dir, name)',
  '        let resolveConn',
  '        const connected = new Promise((r) => { resolveConn = r })',
  '        const srv = createTlsServer({ ...TLS_OPTS, allowHalfOpen: true, pskCallback: (_s, idn) => idn === "dsh-stream" ? capability : null })',
  '        srv.on("secureConnection", (s) => { s.disableRenegotiation(); s.pause(); srv.close(); resolveConn(s) })',
  '        await new Promise((r, j) => { srv.once("error", j); srv.listen(sockPath, r) })',
  '        await chmod(sockPath, 0o600)',
  '        endpoints[name] = { path: sockPath, capability: capability.toString("hex"), srv, connected }',
  '      }',
  '      procs.set(id, { params, dir, endpoints, child: null, done: null, isTerminal, ptyMode: false, activityRevision: 0 })',
  '      return { id, streams: Object.fromEntries(Object.entries(endpoints).map(([k, v]) => [k, { path: v.path, capability: v.capability }])) }',
  '    }',
  '    if (method === "process.start") {',
  '      const rec = procs.get(params.id)',
  '      if (!rec) throw fail("Unknown process id")',
  '      const sockets = Object.fromEntries(await Promise.all(Object.entries(rec.endpoints).map(async ([k, v]) => [k, await v.connected])))',
  '      const childEnv = { ...process.env }',
  '      if (rec.params.env && typeof rec.params.env === "object") {',
  '        for (const [k, v] of Object.entries(rec.params.env)) {',
  '          if (v === null || v === undefined) delete childEnv[k]',
  '          else childEnv[k] = String(v)',
  '        }',
  '      }',
  '      const cwd = (await resolvePath(rec.params.cwd || workspace)).targetKey',
  '      if (rec.isTerminal) {',
  '        const term = rec.params.terminal || {}',
  '        if (term.terminalType) childEnv.TERM = String(term.terminalType)',
  '        else if (!childEnv.TERM) childEnv.TERM = "xterm-256color"',
  '        const py = await findOnPath("python3")',
  '        let child',
  '        if (py) {',
  '          rec.ptyMode = true',
  '          childEnv.ORSUS_PTY_SPEC = JSON.stringify({ argv: rec.params.argv, cwd, cols: term.cols || 80, rows: term.rows || 24 })',
  '          child = spawn(py, ["-u", "-c", PTY_BRIDGE_PY], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] })',
  '        } else {',
  '          rec.ptyMode = false',
  '          child = spawn(rec.params.argv[0], rec.params.argv.slice(1), { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] })',
  '        }',
  '        rec.child = child',
  '        if (sockets.terminal) {',
  '          child.stdout.pipe(sockets.terminal, { end: false })',
  '          if (!rec.ptyMode) child.stderr.pipe(sockets.terminal, { end: false })',
  '        }',
  '        rec.done = new Promise((resolveDone) => {',
  '          child.once("close", (exitCode, signal) => {',
  '            try { sockets.terminal && sockets.terminal.end() } catch {}',
  '            const result = { outcome: { exitCode, signal }, spills: {}, collected: {} }',
  '            doneProcs.set(params.id, result)',
  '            procs.delete(params.id)',
  '            void rm(rec.dir, { recursive: true, force: true }).catch(() => {})',
  '            resolveDone(result)',
  '          })',
  '        })',
  '        return { pid: child.pid || 1 }',
  '      }',
  '      if (sockets.control) childEnv.ORSUS_SUBPROCESS_CONTROL = "pipe"',
  '      const stdio = ["pipe", "pipe", "pipe", ...(sockets.control ? ["ignore", "ignore", "ignore", "ignore", "pipe"] : [])]',
  '      const child = spawn(rec.params.argv[0], rec.params.argv.slice(1), { cwd, env: childEnv, stdio })',
  '      await new Promise((started, failed) => { child.once("spawn", started); child.once("error", failed) })',
  '      rec.child = child',
  '      if (sockets.control) {',
  '        const control = child.stdio[7]',
  '        sockets.control.on("error", () => { control.destroy() })',
  '        control.on("error", () => { sockets.control.destroy() })',
  '        sockets.control.pipe(control).pipe(sockets.control)',
  '      }',
  '      const forwarders = {}',
  '      for (const name of ["stdout", "stderr"]) {',
  '        const mode = rec.params.stdio && rec.params.stdio[name]',
  '        const sock = sockets[name]',
  '        if (!sock) continue',
  '        if (typeof mode === "object" && mode !== null) {',
  '          const fwd = createCollectForwarder(sock, Number(mode.maxBytes) || 0)',
  '          forwarders[name] = fwd',
  '          child[name].on("data", (chunk) => { fwd.push(chunk) })',
  '        } else {',
  '          child[name].pipe(sock)',
  '        }',
  '      }',
  '      if (sockets.stdin) { sockets.stdin.resume(); sockets.stdin.pipe(child.stdin) }',
  '      else child.stdin.end()',
  '      rec.done = new Promise((resolveDone) => {',
  '        child.once("close", async (exitCode, signal) => {',
  '          const collected = {}',
  '          for (const [name, fwd] of Object.entries(forwarders)) {',
  '            collected[name] = await fwd.finish()',
  '          }',
  '          const result = { outcome: { exitCode, signal }, spills: {}, collected }',
  '          doneProcs.set(params.id, result)',
  '          procs.delete(params.id)',
  '          void rm(rec.dir, { recursive: true, force: true }).catch(() => {})',
  '          resolveDone(result)',
  '        })',
  '      })',
  '      return {}',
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
  '      if (doneProcs.has(params.id)) return true',
  '      const rec = procs.get(params.id)',
  '      if (!rec || !rec.done) return true',
  '      await rec.done',
  '      return true',
  '    }',
  '    if (method === "process.terminate") {',
  '      const rec = procs.get(params.id)',
  '      if (rec && rec.child) rec.child.kill("SIGTERM")',
  '      return null',
  '    }',
  '    throw fail(`Unknown SSH helper operation: ${method}`)',
  '  }',
  '  let buf = Buffer.alloc(0)',
  '  process.stdin.on("data", (chunk) => {',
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
  '  })',
  '  process.stdin.on("end", () => { void shutdown() })',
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
}

/** Result of bootstrapping or locating a helper on an SSH host. */
export type SshBootstrapResult =
  | {
    readonly mode: 'installed'
    readonly launch: HelperLaunch
    readonly helper: string
    readonly helperHash: string
    readonly workspace: string
  }
  | {
    readonly mode: 'bootstrapped-node'
    readonly launch: Extract<HelperLaunch, { kind: 'node-script' }>
    readonly helper: string
    readonly helperHash: string
    readonly workspace: string
  }
  | {
    readonly mode: 'posix-fallback'
    readonly connection: RemoteHelperConnection
    readonly workspace: string
  }

/**
 * Direct POSIX `ssh` command adapter implementing {@link RemoteHelperConnection} when a remote
 * server lacks both a pre-installed SEA helper and a Node.js runtime.
 */
export class PosixSshFallbackConnection implements RemoteHelperConnection {
  /** Synthetic handshake coordinates matching {@link SSH_PROTOCOL_VERSION}. */
  readonly ready: Promise<HelperHello>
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
    })
  }

  /** PTC execution requires a Node runtime or embedded helper on the remote host. */
  get ptcLaunch(): RemoteHelperPtcLaunch {
    throw new Error('POSIX SSH fallback connection has no remote Node runtime for PTC execution')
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
    return Promise.reject(new Error('Stream forwarding requires a Node or executable helper on the remote SSH host'))
  }

  /** Mark the fallback adapter closed; idempotent. */
  dispose(): Promise<void> {
    this.disposed = true
    return Promise.resolve()
  }

  private async runRemote(command: string, signal?: AbortSignal, stdin?: string): Promise<string> {
    const platform = this.target.platform ?? process.platform
    const binary = sshBinaryForPlatform(platform, this.target.sshBinary)
    let askpass: SshAskpassSession | undefined
    try {
      if (this.target.resolveSecret !== undefined) {
        askpass = await createAskpassSession(this.target.resolveSecret, { platform })
      }
      const args = buildSshArgs({
        ...this.target,
        platform,
        useAskpass: askpass !== undefined,
        remoteCommand: command,
      })
      const env = askpass === undefined ? undefined : { ...process.env, ...askpass.env }
      const output = await this.executor(binary, args, {
        stdin,
        timeoutMs: this.target.timeoutMs ?? 30_000,
        signal,
        env,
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
      const line = (await this.runRemote(script, signal)).trim()
      const [type = 'absent', sizeRaw = '0'] = line.split(':')
      if (type === 'absent') return null
      return { version: `posix:${sizeRaw}`, type, size: Number(sizeRaw) || 0 }
    }
    if (method === 'fs.list') {
      const { target } = z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw)
      const q = quotePosixShellArg(target.targetKey)
      const script = `ls -1A ${q} | while IFS= read -r n; do p=${q}/"$n"; if test -d "$p"; then t=directory; elif test -f "$p"; then t=file; else t=other; fi; printf '%s\\t%s\\n' "$t" "$n"; done`
      const out = await this.runRemote(script, signal)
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
      return this.runRemote(`cat -- ${quotePosixShellArg(target.targetKey)}`, signal)
    }
    if (method === 'fs.stream') {
      const { target } = z.object({ target: z.object({ targetKey: z.string() }) }).parse(raw)
      const text = await this.runRemote(`cat -- ${quotePosixShellArg(target.targetKey)}`, signal)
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
      const before = await this.runRemote(`cat -- ${q}`, signal)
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
      const encoded = await this.runRemote(`base64 < ${quotePosixShellArg(target.targetKey)} | tr -d '\\n'`, signal)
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
      const resolved = (await this.runRemote(`command -v -- ${quotePosixShellArg(command)}`, signal)).trim()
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
  const probe = target.probe ?? await probeHost(target, signal, executor)
  if (!probe.ok) {
    throw new Error(`SSH host "${target.host}" is unreachable: ${probe.error ?? 'probe failed'}`)
  }

  const platform = target.platform ?? process.platform
  const binary = sshBinaryForPlatform(platform, target.sshBinary)
  const runCommand = async (remoteCommand: string, stdin?: string): Promise<string> => {
    let askpass: SshAskpassSession | undefined
    try {
      if (target.resolveSecret !== undefined) {
        askpass = await createAskpassSession(target.resolveSecret, { platform })
      }
      const args = buildSshArgs({
        ...target,
        platform,
        useAskpass: askpass !== undefined,
        remoteCommand,
      })
      const env = askpass === undefined ? undefined : { ...process.env, ...askpass.env }
      const output = await executor(binary, args, {
        stdin,
        timeoutMs: target.timeoutMs ?? 20_000,
        signal,
        env,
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
    : (await runCommand('pwd')).trim() || '/tmp'

  const upload = async (name: string, source: string, hash: string): Promise<string> => {
    const installScript = [
      'dir="${HOME:-/tmp}/.cache/orsus"',
      'mkdir -p "$dir" && chmod 700 "$dir"',
      `target="$dir/${name}-${hash.slice(0, 16)}.mjs"`,
      'tmp="$target.$$.tmp"',
      'cat > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$target"',
      'printf "%s\\n" "$target"',
    ].join(' && ')
    // A login script may print before the last line, which is the path.
    const uploadedPath = (await runCommand(installScript, source)).trim().replace(/^[\s\S]*\n/u, '')
    if (!uploadedPath.startsWith('/')) {
      throw new Error('SSH helper bootstrap did not return an absolute remote script path')
    }
    return uploadedPath
  }
  const nodeLaunch = async (node: string): Promise<Extract<HelperLaunch, { kind: 'node-script' }>> => {
    if (target.ptcBootstrap === undefined) return { kind: 'node-script', node }
    const bootstrapHash = createHash('sha256').update(target.ptcBootstrap, 'utf8').digest('hex')
    return { kind: 'node-script', node, bootstrapPath: await upload('ptc-worker', target.ptcBootstrap, bootstrapHash), bootstrapHash }
  }

  if (target.helperPath !== undefined && target.helperHash !== undefined && probe.hasHelper) {
    const launch: HelperLaunch = target.helperPath.endsWith('.js') || target.helperPath.endsWith('.mjs')
      ? await nodeLaunch(probe.nodePath ?? '/usr/bin/node')
      : { kind: 'executable' }
    return {
      mode: 'installed',
      launch,
      helper: target.helperPath,
      helperHash: target.helperHash,
      workspace: resolvedWorkspace,
    }
  }

  if (probe.hasNode && probe.nodePath !== undefined) {
    const [helper, launch] = await Promise.all([
      upload('ssh-helper', REMOTE_NODE_HELPER_SOURCE, REMOTE_NODE_HELPER_HASH),
      nodeLaunch(probe.nodePath),
    ])
    return {
      mode: 'bootstrapped-node',
      launch,
      helper,
      helperHash: REMOTE_NODE_HELPER_HASH,
      workspace: resolvedWorkspace,
    }
  }

  const remotePlatform = probe.remoteOs?.toLowerCase().includes('darwin') ? 'darwin' : 'linux'
  return {
    mode: 'posix-fallback',
    connection: new PosixSshFallbackConnection(target, resolvedWorkspace, remotePlatform, executor),
    workspace: resolvedWorkspace,
  }
}
