#!/usr/bin/env node
// Stand-in ACP agent. Task words: PERMISSION asks before editing, SLOW <n> waits n seconds, FAIL ends with an error.
import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

if (process.argv.includes('--version')) { console.log('1.4.2'); process.exit(0) }
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const pending = new Map()
let next = 1000
let cwd = process.cwd()
const ask = (method, params) => new Promise((resolve) => {
  const id = next++
  pending.set(id, resolve)
  send({ id, method, params })
})
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

createInterface({ input: process.stdin }).on('line', async (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.method === undefined) {
    pending.get(m.id)?.(m.result ?? m.error)
    pending.delete(m.id)
    return
  }
  if (m.method === 'initialize') {
    return send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, agentCapabilities: {}, authMethods: [] } })
  }
  if (m.method === 'session/new') {
    cwd = m.params.cwd ?? cwd
    return send({ id: m.id, result: { sessionId: 'stand-in-1' } })
  }
  if (m.method !== 'session/prompt') return m.id === undefined ? undefined : send({ id: m.id, result: {} })
  const sessionId = m.params.sessionId
  const text = m.params.prompt.map(p => p.text ?? '').join('\n')
  const update = u => send({ method: 'session/update', params: { sessionId, update: u } })
  const slow = Number(text.match(/SLOW (\d+)/)?.[1] ?? 1)
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先看一下目录结构，再决定改哪些文件。' } })
  update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read README.md', kind: 'read', status: 'pending', rawInput: { path: 'README.md' } })
  await wait(400)
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '# 项目说明\n税率规则放在 rules/ 目录。' } }] })
  if (text.includes('PERMISSION')) {
    update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Write tax-rules.md', kind: 'edit', status: 'pending', rawInput: { path: 'tax-rules.md' } })
    const reply = await ask('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 't2', title: 'Write tax-rules.md', kind: 'edit', rawInput: { path: 'tax-rules.md' } },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    })
    const allowed = reply?.outcome?.optionId === 'allow'
    if (allowed) writeFileSync(join(cwd, 'tax-rules.md'), '税率规则草稿\n')
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: allowed ? 'completed' : 'failed' })
  }
  await wait(slow * 1000)
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `已完成：${text.split('\n').at(-1).replace(/PERMISSION|SLOW \d+/g, '').trim().slice(0, 80)}。整理出三条税率规则。` } })
  send({ id: m.id, result: { stopReason: 'end_turn' } })
})
