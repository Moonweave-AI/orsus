#!/usr/bin/env node
// Stand-in for a CLI that prints streamed JSON.
if (process.argv.includes('--version')) { console.log('0.9.0'); process.exit(0) }
const out = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const task = process.argv.at(-1) ?? ''
out({ type: 'system', session_id: 'amp-stand-in', model: 'stand-in' })
out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Grep', input: { pattern: 'rate' } }] } })
out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: '4 处匹配' }] } })
await new Promise(resolve => setTimeout(resolve, 1500))
out({ type: 'result', subtype: 'success', result: `检索完成：${task.split('\n').at(-1).slice(0, 60)}` })
