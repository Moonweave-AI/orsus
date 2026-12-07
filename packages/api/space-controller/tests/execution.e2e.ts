/** Real model execution through the public web profile and production storage. */
import { spawn } from 'node:child_process'
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { deriveReplayScript, parseSessionLog } from '@moonweaveai/cantilune-llm-replay'
import type { ReplayEntry } from '@moonweaveai/cantilune-llm-replay'
import { ToolCallId } from '@moonweaveai/cantilune-llm'

const credentials = process.env['CANTILUNE_SPACE_TEST_CREDENTIALS']
const available = Boolean(process.env['CANTILUNE_API_KEY'] || credentials)

async function execute(replay: boolean, pause = false, record = false, teams = false, native = false): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-space-execution-'))
  if (!replay && credentials !== undefined) await copyFile(credentials, join(home, '.credentials.yaml'))
  const replayFile = fileURLToPath(new URL(record
    ? './fixtures/recorded-input-execution/session.jsonl' : './fixtures/recorded-execution/session.jsonl', import.meta.url))
  const overrideFile = join(home, 'replay.json')
  if (replay) {
    const events = parseSessionLog(await readFile(replayFile, 'utf8'))
    const calls = events.filter(event => event.type === 'tool/call')
    const input = calls.find(call => call.data.name === 'space_read')
    const write = calls.find(call => call.data.name === 'space_write')
    if (input === undefined || write === undefined) throw new Error('recording lacks page operations')
    const inputArgs: unknown = JSON.parse(input.data.arguments)
    const writeArgs: unknown = JSON.parse(write.data.arguments)
    if (typeof inputArgs !== 'object' || inputArgs === null || !('page_id' in inputArgs) || typeof inputArgs.page_id !== 'string') throw new Error('recorded read lacks a page id')
    if (typeof writeArgs !== 'object' || writeArgs === null || !('page_id' in writeArgs) || typeof writeArgs.page_id !== 'string' || !('expected_head_id' in writeArgs) || typeof writeArgs.expected_head_id !== 'string') throw new Error('recorded write lacks its page and expected head')
    const outputTarget = '{{fromRequest:Read page [0-9a-f-]+; write exactly Total: 18 to output page ([0-9a-f-]+)}}'
    const replacements = new Map([
      [inputArgs.page_id, '{{fromRequest:Read page ([0-9a-f-]+);}}'],
      [writeArgs.page_id, outputTarget],
      [writeArgs.expected_head_id, '{{fromRequest:revisionId[^a-f0-9]+([0-9a-f-]+)}}'],
    ])
    const dataEntry = (name: string, args: object, id: string): ReplayEntry => {
      const call = { type: 'tool-call' as const, id: ToolCallId(id), name, arguments: JSON.stringify(args) }
      return { kind: 'chunks', chunks: [{ type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id: call.id, name: call.name, argumentsDelta: call.arguments },
        { type: 'block-end', index: 0, block: call }, { type: 'finish', reason: { kind: 'tool-calls' } }] }
    }
    let nativeOutputReads = 0
    const entries = deriveReplayScript(events).flatMap((entry): ReplayEntry[] => {
      if (entry.kind !== 'chunks') throw new Error('recording contains an incomplete model response')
      const argumentsByIndex = new Map<number, string>()
      const namesByIndex = new Map<number, string>()
      let submit = false
      let sourceRead = false
      for (const chunk of entry.chunks) {
        if (chunk.type !== 'block-end' || chunk.block.type !== 'tool-call') continue
        let args = chunk.block.arguments
        if (native && (chunk.block.name === 'space_read' || chunk.block.name === 'space_write')) {
          const parsed: unknown = JSON.parse(args)
          if (parsed === null || typeof parsed !== 'object' || !('page_id' in parsed) || typeof parsed.page_id !== 'string') {
            throw new Error('recorded page operation lacks its stable target')
          }
          const spaceId = '{{fromRequest:Logical space ([0-9a-f-]+)}}'
          if (chunk.block.name === 'space_read') {
            if (parsed.page_id === inputArgs.page_id) sourceRead = true
            if (parsed.page_id === writeArgs.page_id && ++nativeOutputReads === 2) {
              namesByIndex.set(chunk.index, 'canti_task_query')
              args = JSON.stringify({ spaceId, taskId: '{{fromRequest:Business task ([0-9a-f-]+)}}', view: 'get' })
            } else {
              namesByIndex.set(chunk.index, 'canti_content_read')
              args = JSON.stringify({ refs: [{ spaceId, nodeId: parsed.page_id }], view: 'content' })
            }
          } else {
            if (!('text' in parsed) || typeof parsed.text !== 'string') throw new Error('recorded write lacks text')
            namesByIndex.set(chunk.index, 'canti_content_edit')
            const blockId = '{{fromRequest:blocks.{0,10}id[^a-f0-9]+([0-9a-f-]+)}}'
            args = JSON.stringify({ action: 'patch', spaceId, nodeId: parsed.page_id,
              expectedRevision: '{{fromRequest:expectedRevision[^a-f0-9]+([0-9a-f]+)}}',
              requestId: 'native-recorded-output',
              patches: [{ operation: 'replace', blockId, block: { id: blockId, type: 'paragraph', text: parsed.text } }] })
          }
        }
        if (native && chunk.block.name === 'space_run_status') {
          submit = true
          namesByIndex.set(chunk.index, 'project_command')
          const revision = '{{fromRequest:taskRevision[^0-9]+([0-9]+)}}'
          args = JSON.stringify({ command: { kind: 'transition', arguments: { taskId: '{{fromRequest:Business task ([0-9a-f-]+)}}', transition: 'request_review',
            expectedRevision: revision, reason: 'Checked 7 + 11 = 18 and saved Total: 18 to the designated output.',
            requestId: 'native-recorded-review' } } }).replace(JSON.stringify(revision), revision)
        }
        for (const [previous, current] of replacements) args = args.replaceAll(previous, current)
        argumentsByIndex.set(chunk.index, args)
      }
      const sent = new Set<number>()
      const mapped: ReplayEntry = { ...entry, chunks: entry.chunks.map((chunk) => {
        if (chunk.type === 'tool-call-delta') {
          const argumentsDelta = sent.has(chunk.index) ? '' : argumentsByIndex.get(chunk.index) ?? chunk.argumentsDelta
          sent.add(chunk.index)
          const name = namesByIndex.get(chunk.index)
          return { ...chunk, ...(chunk.name === undefined || name === undefined ? {} : { name }), argumentsDelta }
        }
        if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') return { ...chunk, block: { ...chunk.block,
          name: namesByIndex.get(chunk.index) ?? chunk.block.name, arguments: argumentsByIndex.get(chunk.index)! } }
        return chunk
      }) }
      if (!submit) {
        if (!native || !sourceRead) return [mapped]
        const target = { sourceKind: 'space', scopeId: '{{fromRequest:Logical space ([0-9a-f-]+)}}',
          objectId: '{{fromRequest:Read page ([0-9a-f-]+);}}' }
        return [mapped,
          dataEntry('project_graph_overview', { spaceId: target.scopeId,
            projectId: '{{fromRequest:Graph project ([0-9a-f-]+)}}', limit: 30, maxBytes: 16000 }, 'native-graph-overview'),
          dataEntry('project_graph_inspect', { spaceId: target.scopeId,
            projectId: '{{fromRequest:Graph project ([0-9a-f-]+)}}',
            nodeId: 'page:{{fromRequest:Business task ([0-9a-f-]+)}}', limit: 20, maxBytes: 16000 }, 'native-graph-inspect'),
          dataEntry('project_execution_next', { spaceId: target.scopeId,
            projectId: '{{fromRequest:Graph project ([0-9a-f-]+)}}', limit: 10, maxBytes: 16000 }, 'native-graph-next'),
          dataEntry('canti_space_query', { view: 'current' }, 'native-data-roots'),
          dataEntry('data_tree_query', { target: { ...target, objectId: 'root' }, limit: 10 }, 'native-data-query'),
          dataEntry('data_reference_resolve', { reference: { target, selection: { mode: 'current' } } }, 'native-data-resolve'),
          dataEntry('data_object_read', { reference: { target, selection: { mode: 'pinned',
            versionId: '{{fromRequest:versionId[^a-f0-9]+([0-9a-f-]+)}}' } }, offset: 0, maxBytes: 128 }, 'native-data-read')]
      }
      const revision = '{{fromRequest:revisionId[^a-f0-9]+([0-9a-f-]+)[^a-z]+expectedRevision}}'
      const call = { type: 'tool-call' as const, id: ToolCallId('native-recorded-candidate'), name: 'canti_artifact_submit',
        arguments: JSON.stringify({ taskId: '{{fromRequest:Business task ([0-9a-f-]+)}}',
          attemptId: '{{fromRequest:attemptId[^a-f0-9]+([0-9a-f-]+)}}', requestId: 'native-recorded-candidate',
          items: [{ kind: 'page', revision, evidence: 'Read the actual source and checked 7 + 11 = 18; wrote Total: 18 to the designated output.',
            sourceRef: { spaceId: '{{fromRequest:Logical space ([0-9a-f-]+)}}', nodeId: outputTarget, revision } }] }) }
      return [{ kind: 'chunks', chunks: [{ type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id: call.id, name: call.name, argumentsDelta: call.arguments },
        { type: 'block-end', index: 0, block: call }, { type: 'finish', reason: { kind: 'tool-calls' } }] }, mapped]
    })
    await writeFile(overrideFile, JSON.stringify(entries))
  }
  const child = spawn(process.execPath, [
    '--import', 'tsx/esm', fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url)),
    '--profile', 'web', '--patch', fileURLToPath(new URL('./fixtures/execution.patch.yml', import.meta.url)), '--no-open', '--port', '0',
  ], { cwd: fileURLToPath(new URL('../../../..', import.meta.url)), env: { ...process.env, DSH_HOME: home, CANTILUNE_SPACE_TEST_PAUSE: pause ? '1' : '0', CANTILUNE_SPACE_TEST_RECORD: record ? '1' : '0', CANTILUNE_SPACE_TEST_TEAMS: teams ? '1' : '0', CANTILUNE_SPACE_TEST_NATIVE: native ? '1' : '0', ...(replay ? { CANTILUNE_API_KEY: '', CANTILUNE_SPACE_TEST_REPLAY: replayFile, CANTILUNE_SPACE_TEST_REPLAY_OVERRIDE: overrideFile } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise<void>(resolve => child.once('close', () =>{  resolve() }))
  let output = ''
  let errors = ''
  try {
    const receipt = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() =>{  reject(new Error(`real execution did not produce a receipt: ${errors.slice(-4000)}`)) }, replay ? 30_000 : 150_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString()
        const failure = /SPACE_EXECUTION_FAILURE (.+)\n/.exec(output)
        if (failure !== null) { clearTimeout(timer); reject(new Error(failure[1])); return }
        const match = /SPACE_EXECUTION_RESULT (.+)\n/.exec(output)
        if (match !== null) { clearTimeout(timer); resolve(match[1]!) }
      })
      child.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-8000) })
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('close', (code) => { clearTimeout(timer); reject(new Error(`web profile exited ${String(code)}: ${errors.slice(-4000)}`)) })
    })
    const result: unknown = JSON.parse(receipt)
    expect(result).toMatchObject({ status: 'done', text: 'Total: 18', paused: pause, resumed: pause, record })
    if (native) {
      const observed = await readFile(join(home, 'native-tool-schemas.json'), 'utf8')
      const expected = new URL('./fixtures/recorded-execution/tool-schemas.expected.json', import.meta.url)
      if (process.env['CANTILUNE_UPDATE_NATIVE_SCHEMAS'] === '1') await writeFile(expected, observed)
      expect(observed).toBe(await readFile(expected, 'utf8'))
      const graphOutput = await readFile(join(home, 'native-graph-results.json'), 'utf8')
      await expect(graphOutput).toMatchFileSnapshot('./fixtures/recorded-execution/graph-results.expected.json')
      const dataOutput = await readFile(join(home, 'native-data-results.json'), 'utf8')
      await expect(dataOutput).toMatchFileSnapshot('./fixtures/recorded-execution/data-results.expected.json')
      expect(result).toMatchObject({ native: true })
    }
    if (teams) expect(result).toMatchObject({ independentMemberReview: true })
  } finally {
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 5_000)
    await closed
    clearTimeout(force)
    const recording = process.env['CANTILUNE_SPACE_TEST_RECORDING']
    if (recording !== undefined) await cp(join(home, 'sessions'), recording, { recursive: true })
    await rm(home, { recursive: true, force: true })
  }
}

it.skipIf(!available)('writes real model output through confined page tools and requires human acceptance', () => execute(false), 165_000)
it('replays the recorded model against real page storage and acceptance checks without credentials', () => execute(true), 165_000)

it('replays recorded page operations through scoped native tools, shared Project Graph navigation and exact Data Tree reads',
  { timeout: 165_000, retry: 0 }, () => execute(true, false, false, false, true))


it('pauses the production task before its second request and resumes the recorded session to acceptance', () => execute(true, true), 165_000)
it.skipIf(!available)('pauses and resumes a live model task without creating another attempt', () => execute(false, true), 165_000)


it('executes the confirmed database record with its real body, properties, and independent acceptance', () => execute(true, false, true), 165_000)
it.skipIf(!available)('executes a freely edited database record with a live model after explicit confirmation', () => execute(false, false, true), 165_000)

it('replays a committed Teams Send through production execution and separate member acceptance without duplicate runs',
  () => execute(true, false, false, true), 150_000)
