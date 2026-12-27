/** Test client for smoke.py using the repository's already installed MCP SDK. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const fromWorkspace = createRequire(new URL('../packages/subagent/subagent-claude-code/package.json', import.meta.url))
const { Client } = fromWorkspace('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = fromWorkspace('@modelcontextprotocol/sdk/client/stdio.js')

const [python, root, cli, marker] = process.argv.slice(2)
const client = new Client({ name: 'editor-fixture', version: '1.0.0' })
const transport = new StdioClientTransport({
  command: python,
  env: process.env,
  args: ['-I', '-B', '-c', [
    'import sys',
    'sys.path.insert(0,sys.argv[1])',
    'from mcp_stdio import serve',
    'def review(label,text,exe,question,**kwargs):',
    '    return dict(editor=label,selection=text,question=question) if question == "fixture" else None',
    'serve(sys.argv[2],"Continue",sys.stdin.buffer,sys.stdout,review)',
  ].join('\n'), root, cli],
})
try {
  await client.connect(transport)
  const listed = await client.listTools()
  assert.deepEqual(listed.tools.map(tool => tool.name), ['ask_orsus'])
  const ask = question => client.callTool({ name: 'ask_orsus', arguments: { question, context: marker } })
  assert.equal((await ask('cancel')).isError, true)
  const reply = await ask('fixture')
  assert.equal(reply.isError, false)
  process.stdout.write(reply.content[0].text)
} finally {
  await client.close()
}
