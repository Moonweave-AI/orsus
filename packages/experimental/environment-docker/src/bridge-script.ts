/**
 * Plain-Node stream bridge for Engines that deliver no Unix sockets: a small script that `node -e` starts in far less
 * time than the helper executable, whose full startup competes with the environment's own processes for its CPU quota.
 * @module @moonweaveai/dsh-experimental-environment-docker/bridge-script
 */

/**
 * Source of the bridge program. It takes the stream socket path as its only argument, connects stdin and stdout to
 * that socket, and exits 127 with a one-line reason on stderr when the path is not a socket of the current user or
 * cannot be reached. It mirrors the helper's `stream-bridge` mode; the socket's own TLS-PSK authentication still
 * guards the bytes.
 */
export const STREAM_BRIDGE_SCRIPT = `
const { lstatSync } = require('node:fs')
const { createConnection } = require('node:net')
const path = process.argv[1]
const fail = (reason) => { process.stderr.write('stream bridge ' + reason + '\\n', () => { process.exit(127) }) }
let info
try { info = lstatSync(path) } catch (_missing) { info = undefined }
if (info === undefined || !info.isSocket() || info.uid !== process.getuid()) {
  fail('path "' + path + '" is not a socket owned by the current user')
} else {
  const socket = createConnection({ path, allowHalfOpen: true })
  socket.once('error', (error) => { fail('could not use "' + path + '": ' + error.message) })
  socket.once('close', () => { process.stdout.write('', () => { process.exit(0) }) })
  process.stdin.once('close', () => { socket.end() })
  process.stdin.pipe(socket)
  socket.pipe(process.stdout, { end: false })
}
`

/**
 * Command line that runs {@link STREAM_BRIDGE_SCRIPT} for one stream socket.
 * @param runtime - Node executable inside the image.
 * @param path - guest path of the stream socket.
 * @returns program and arguments, run without a shell.
 */
export function bridgeCommandOf(runtime: string, path: string): readonly string[] {
  return [runtime, '-e', STREAM_BRIDGE_SCRIPT, path]
}
