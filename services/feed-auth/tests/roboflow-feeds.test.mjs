import assert from 'node:assert/strict'
import test from 'node:test'
import { readRoboflowProjectVersions, roboflowProjectSelector } from '../src/roboflow-feeds.mjs'

const PROJECT = 'workspace/helmet-detection'
const TOOL = {
  name: 'projects_get',
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['project_id'],
    properties: { project_id: { type: 'string' } },
  },
}

function mcp(result, tool = TOOL) {
  const calls = []
  async function fetcher(request, init) {
    assert.equal(request.url, 'https://mcp.roboflow.com/mcp')
    assert.equal(init.redirect, 'manual')
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-token')
    assert.equal(request.method, 'POST')
    const { method, id, params } = await request.json()
    calls.push([method, params])
    const reply = value => Response.json({ jsonrpc: '2.0', id, result: value })
    switch (method) {
      case 'initialize': return reply({
        protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Roboflow fixture', version: '1' },
      })
      case 'notifications/initialized': return new Response(null, { status: 202 })
      case 'tools/list': return reply({ tools: tool ? [tool] : [] })
      case 'tools/call': return reply({ content: [{ type: 'text', text: JSON.stringify(result) }] })
      default: throw new Error('Unexpected fixture operation')
    }
  }
  return { fetcher, calls }
}

test('accepts a bare or exact public Universe project selection', () => {
  assert.equal(roboflowProjectSelector(PROJECT), PROJECT)
  assert.equal(roboflowProjectSelector(`https://universe.roboflow.com/${PROJECT}/`), PROJECT)
  assert.equal(roboflowProjectSelector(`https://universe.roboflow.com/${PROJECT}/dataset/2`), undefined)
  assert.equal(roboflowProjectSelector(`https://universe.roboflow.com/a/../${PROJECT}`), undefined)
  assert.equal(roboflowProjectSelector(`https://universe.roboflow.com/${PROJECT}?secret=value`), undefined)
})

test('reads only the selected project’s versions and uses public or authorized project URLs', async () => {
  const data = {
    project: { id: PROJECT, name: 'Helmet detection', public: true },
    versions: [{ id: PROJECT + '/1' }, { id: PROJECT + '/2', created: 1793846400 }],
  }
  const publicProject = mcp(data)
  const items = await readRoboflowProjectVersions(PROJECT, 'fixture-token', publicProject.fetcher)
  assert.deepEqual(items, [
    { id: PROJECT + '/2', title: 'Helmet detection · Version 2', summary: 'Roboflow · selected project dataset version',
      url: `https://universe.roboflow.com/${PROJECT}/dataset/2`, publishedAt: '2026-11-05T02:40:00.000Z' },
    { id: PROJECT + '/1', title: 'Helmet detection · Version 1', summary: 'Roboflow · selected project dataset version',
      url: `https://universe.roboflow.com/${PROJECT}/dataset/1` },
  ])
  assert.deepEqual(publicProject.calls.at(-1), ['tools/call', { name: 'projects_get', arguments: { project_id: PROJECT } }])

  const privateProject = mcp({ ...data, project: { ...data.project, public: false } })
  const privateItems = await readRoboflowProjectVersions(PROJECT, 'fixture-token', privateProject.fetcher)
  assert.equal(privateItems[0].url, `https://app.roboflow.com/${PROJECT}/2`)
})

test('refuses a tool without read-only access and rejects other project version IDs', async () => {
  const missing = mcp(undefined, null)
  await assert.rejects(readRoboflowProjectVersions(PROJECT, 'fixture-token', missing.fetcher), error => error.status === 403)
  assert.ok(missing.calls.every(([method]) => method !== 'tools/call'))
  const mismatched = mcp({ project: { id: PROJECT, name: 'Project' }, versions: [{ id: 'outside/dataset/1' }] })
  await assert.rejects(readRoboflowProjectVersions(PROJECT, 'fixture-token', mismatched.fetcher), error => error.status === 502)
})
