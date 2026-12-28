/**
 * Plain-Node stream bridge for Engines that deliver no Unix sockets: a small script that `node -e` starts in far less
 * time than the helper executable, whose full startup competes with the environment's own processes for its CPU quota.
 * @module @moonweaveai/orsus-experimental-environment-docker/bridge-script
 */

import { STREAMS_ENDED_BY_HELPER } from '@moonweaveai/orsus-remote-helper'

/**
 * Source of the bridge program. It takes the stream socket path and the linger in milliseconds as its arguments,
 * connects stdin and stdout to that socket, and exits 127 with a one-line reason on stderr when the path is not a
 * socket of the current user or cannot be reached. It mirrors the helper's `stream-bridge` mode; the socket's own
 * TLS-PSK authentication still guards the bytes.
 *
 * Half-close runs both ways. When the helper ends the socket of a stream only the helper produces (`stdout`, `stderr`,
 * `terminal`), the bridge flushes the bytes already received to stdout and exits 0: the Engine reports stdout ended
 * only when the process exits, so the Host learns of the end of the stream only then. The helper ends its side of
 * every other stream at once (`stdin`) or while the Host may still write (`control`), so those wait for the Host. When
 * the Host half-closes, the bridge half-closes the socket. The linger applies to `stdin` and `control`. The output
 * streams remain open until the helper ends them.
 */
export const STREAM_BRIDGE_SCRIPT = `
const { lstatSync } = require('node:fs')
const { createConnection } = require('node:net')
const path = process.argv[1]
const lingerMs = Number(process.argv[2])
const endsWithHelper = ${JSON.stringify(STREAMS_ENDED_BY_HELPER)}.includes(path.slice(path.lastIndexOf('/') + 1))
const fail = (reason) => { process.stderr.write('stream bridge ' + reason + '\\n', () => { process.exit(127) }) }
let finished = false
const finish = () => {
  if (finished) return
  finished = true
  process.stdout.write('', () => { process.exit(0) })
}
let info
try { info = lstatSync(path) } catch (_missing) { info = undefined }
if (info === undefined || !info.isSocket() || info.uid !== process.getuid()) {
  fail('path "' + path + '" is not a socket owned by the current user')
} else {
  const socket = createConnection({ path, allowHalfOpen: true })
  socket.once('error', (error) => { fail('could not use "' + path + '": ' + error.message) })
  if (endsWithHelper) socket.once('end', finish)
  socket.once('close', finish)
  let inputDone = false
  const hostEnded = () => {
    if (inputDone) return
    inputDone = true
    socket.end()
    if (!endsWithHelper) setTimeout(finish, lingerMs)
  }
  process.stdin.once('end', hostEnded)
  process.stdin.once('close', hostEnded)
  process.stdin.pipe(socket)
  socket.pipe(process.stdout, { end: false })
}
`

/**
 * Source of the program that ends one stream bridge process of the container. It takes the bridge's exact command
 * line as one JSON array argument and sends SIGKILL to every other process whose command line equals it. It reads
 * `/proc` of the container, so it needs no `kill` or `pkill` binary in the image.
 */
export const STREAM_BRIDGE_REAP_SCRIPT = `
const { readdirSync, readFileSync } = require('node:fs')
const wanted = JSON.parse(process.argv[1])
for (const entry of readdirSync('/proc')) {
  const pid = Number(entry)
  if (!Number.isInteger(pid) || pid === process.pid) continue
  let argv
  try { argv = readFileSync('/proc/' + entry + '/cmdline', 'utf8').split('\\0').slice(0, -1) } catch (_gone) { continue }
  if (argv.length !== wanted.length || argv.some((arg, index) => arg !== wanted[index])) continue
  try { process.kill(pid, 'SIGKILL') } catch (_gone) { continue }
}
`

/**
 * Source of the relay between an exec's stdio and one TCP port of the container's loopback. It takes the port as its
 * argument and exits 1 with the socket error code on stderr when nothing listens.
 */
export const PORT_RELAY_SCRIPT = `
const socket = require('node:net').connect({ host: '127.0.0.1', port: Number(process.argv[1]) })
socket.once('connect', () => { process.stdin.pipe(socket); socket.pipe(process.stdout, { end: false }) })
socket.once('error', (error) => { process.stderr.write('relay: ' + (error.code || error.message), () => { process.exit(1) }) })
socket.once('close', () => { process.stdout.write('', () => { process.exit(process.exitCode || 0) }) })
`

/**
 * Command line that runs {@link PORT_RELAY_SCRIPT}.
 * @param runtime - Node executable inside the image.
 * @param port - TCP port on the container's loopback.
 * @returns program and arguments, run without a shell.
 */
export function portRelayCommandOf(runtime: string, port: number): readonly string[] {
  return [runtime, '-e', PORT_RELAY_SCRIPT, String(port)]
}

/**
 * Command line that runs {@link STREAM_BRIDGE_SCRIPT} for one stream socket.
 * @param runtime - Node executable inside the image.
 * @param path - guest path of the stream socket.
 * @param lingerMs - milliseconds the bridge waits for the helper to close a Host-written stream after the Host ends it.
 * @returns program and arguments, run without a shell.
 */
export function bridgeCommandOf(runtime: string, path: string, lingerMs: number): readonly string[] {
  return [runtime, '-e', STREAM_BRIDGE_SCRIPT, path, String(lingerMs)]
}

/**
 * Command line that ends the bridge process started with `command` by running {@link STREAM_BRIDGE_REAP_SCRIPT}.
 * @param runtime - Node executable inside the image.
 * @param command - exact command line of the bridge to end.
 * @returns program and arguments, run without a shell.
 */
export function bridgeReapCommandOf(runtime: string, command: readonly string[]): readonly string[] {
  return [runtime, '-e', STREAM_BRIDGE_REAP_SCRIPT, JSON.stringify(command)]
}
