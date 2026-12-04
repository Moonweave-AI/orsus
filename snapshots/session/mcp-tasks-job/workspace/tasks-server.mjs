/** Deterministic MCP 2026-07-28 stdio Tasks server for headless Session snapshots. */

import { createInterface } from 'node:readline'

const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks'
const TIMESTAMP = '2026-07-28T00:00:00Z'

const polls = new Map()

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed === '') return
  const msg = JSON.parse(trimmed)
  if (!('method' in msg) || !('id' in msg)) return
  switch (msg.method) {
    case 'server/discover':
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          resultType: 'complete',
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } },
          ttlMs: 0,
          cacheScope: 'private',
          _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'snapshot-tasks', version: '1.0.0' } },
        },
      })
      return
    case 'tools/list':
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          resultType: 'complete',
          tools: [{
            name: 'long_work',
            description: 'Run a long task and return a task handle.',
            inputSchema: { type: 'object', properties: { label: { type: 'string' } } },
          }],
          ttlMs: 0,
          cacheScope: 'private',
        },
      })
      return
    case 'tools/call':
      polls.set('snap-task-1', 0)
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          resultType: 'task',
          taskId: 'snap-task-1',
          status: 'working',
          createdAt: TIMESTAMP,
          lastUpdatedAt: TIMESTAMP,
          ttlMs: null,
          pollIntervalMs: 10,
        },
      })
      return
    case 'tasks/get': {
      const taskId = msg.params?.taskId ?? 'snap-task-1'
      const count = (polls.get(taskId) ?? 0) + 1
      polls.set(taskId, count)
      if (count < 2) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            resultType: 'complete',
            taskId,
            status: 'working',
            createdAt: TIMESTAMP,
            lastUpdatedAt: TIMESTAMP,
            ttlMs: null,
            pollIntervalMs: 10,
          },
        })
        return
      }
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          resultType: 'complete',
          taskId,
          status: 'completed',
          createdAt: TIMESTAMP,
          lastUpdatedAt: TIMESTAMP,
          ttlMs: null,
          result: { content: [{ type: 'text', text: 'MCP_TASK_JOB_RESULT' }] },
        },
      })
      return
    }
    case 'tasks/cancel':
      send({ jsonrpc: '2.0', id: msg.id, result: { resultType: 'complete' } })
      return
    default:
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } })
  }
})
