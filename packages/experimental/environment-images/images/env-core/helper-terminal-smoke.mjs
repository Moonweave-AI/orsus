#!/usr/bin/env node
// Smoke check for the helper executable: it must open a pseudo-terminal, which needs the node-pty addon packed into it.
// Usage: helper-terminal-smoke.mjs [helper-path]. Exits 0 when a terminal command printed its marker, 1 otherwise.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { connect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

const helperPath = process.argv[2] ?? '/opt/cantilune/helper'
const PROTOCOL = 2
const MARKER = 'helper-terminal-ok'
const TIMEOUT_MS = 60_000

const child = spawn(helperPath, [], { cwd: '/tmp', stdio: ['pipe', 'pipe', 'pipe'] })
let diagnostic = ''
child.stderr.on('data', (chunk) => { diagnostic = (diagnostic + chunk).slice(-2000) })
const pending = new Map()
let buffer = Buffer.alloc(0)
child.stdout.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
    const size = buffer.readUInt32BE(0)
    const frame = JSON.parse(buffer.subarray(4, 4 + size).toString('utf8'))
    buffer = buffer.subarray(4 + size)
    const waiter = pending.get(frame.id)
    if (waiter === undefined) continue
    pending.delete(frame.id)
    if (frame.type === 'result') waiter.resolve(frame.value)
    else waiter.reject(new Error(frame.error.message))
  }
})
const request = (method, params) => new Promise((resolve, reject) => {
  const id = randomUUID()
  pending.set(id, { resolve, reject })
  const body = Buffer.from(JSON.stringify({ type: 'request', id, method, params }))
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  child.stdin.write(Buffer.concat([header, body]))
})

function fail(message) {
  process.stderr.write(`helper-terminal-smoke: ${message}${diagnostic === '' ? '' : `\n${diagnostic}`}\n`)
  child.kill('SIGKILL')
  process.exit(1)
}
setTimeout(() => { fail(`no result within ${TIMEOUT_MS} ms`) }, TIMEOUT_MS).unref()
child.once('error', (error) => { fail(`cannot start ${helperPath}: ${error.message}`) })

try {
  await request('hello', { protocol: PROTOCOL, workspace: '/tmp', leaseMs: 30_000 })
  const prepared = await request('process.prepare', {
    argv: ['sh', '-c', `printf ${MARKER}`], cwd: '/tmp', graceMs: 1000, terminal: { terminalType: 'xterm', rows: 24, cols: 80 },
  })
  const endpoint = prepared.streams.terminal
  const raw = connect(endpoint.path)
  const secure = tlsConnect({
    socket: raw, ciphers: 'PSK-AES256-GCM-SHA384', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', rejectUnauthorized: true,
    pskCallback: () => ({ psk: Buffer.from(endpoint.capability, 'hex'), identity: 'dsh-stream' }),
    checkServerIdentity: () => undefined,
  })
  let output = ''
  secure.on('data', (chunk) => { output += chunk })
  secure.on('error', () => {})
  await new Promise((resolve, reject) => { secure.once('secureConnect', resolve); secure.once('error', reject) })
  await request('process.start', { id: prepared.id })
  await new Promise((resolve) => { secure.once('close', resolve); setTimeout(resolve, 10_000).unref() })
  if (!output.includes(MARKER)) fail(`the terminal did not print its marker (output: ${JSON.stringify(output.slice(0, 200))})`)
  await request('close', {}).catch(() => undefined)
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
child.stdin.end()
process.exit(0)
