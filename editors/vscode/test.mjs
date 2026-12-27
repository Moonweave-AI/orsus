/** Editor command integration using an in-process VS Code adapter and a local fixture CLI. */
import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { register, resolveCommand, run } from './extension.mjs'

function harness() {
  const handlers = new Map()
  const calls = []
  const documents = []
  const lines = []
  const code = {
    commands: {
      registerCommand: (id, callback) => handlers.set(id, callback),
      executeCommand: (...args) => calls.push(args),
    },
    ProgressLocation: { Notification: 15 },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({ get: () => 'orsus' }),
      openTextDocument: data => ({ uri: documents.push(data) }),
    },
    window: {
      activeTextEditor: {
        selection: { isEmpty: false, start: { line: 12 } }, selections: [{}],
        document: { fileName: '/private/dir/app.ts', languageId: 'typescript', getText: selection => selection ? 'x()' : 'full file' },
      },
      createOutputChannel: () => ({ appendLine: line => lines.push(line), show() {} }),
      showInputBox: () => 'Change x to y',
      showWarningMessage: () => 'Send',
      withProgress: (_, work) => work(null, { onCancellationRequested: () => ({ dispose() {} }) }),
    },
  }
  register(code, { subscriptions: [] }, async (exe, task) => { calls.push([exe, task]); return 'y()' })
  return { code, calls, documents, lines, invoke: mode => handlers.get('orsus.' + mode)() }
}

test('trust and explicit confirmation are both necessary', async () => {
  const h = harness()
  h.code.workspace.isTrusted = false
  await h.invoke('askSelection')
  h.code.workspace.isTrusted = true
  h.code.window.showWarningMessage = () => undefined
  await h.invoke('askSelection')
  assert.deepEqual(h.calls, [])
})

test('question only omits selection, file and directory', async () => {
  const h = harness()
  await h.invoke('ask')
  assert.doesNotMatch(h.calls[0][1], /private|app.ts|x\(\)|full file/)
  assert.match(h.lines[0], /y\(\)/)
})

test('preview shares the selected range and opens the diff as separate buffers', async () => {
  const h = harness()
  await h.invoke('compareSelection')
  assert.match(h.calls[0][1], /"file":"app.ts".*"line":13.*"text":"x\(\)"/)
  assert.doesNotMatch(h.calls[0][1], /private|full file/)
  assert.deepEqual(h.documents.map(doc => doc.content), ['x()', 'y()'])
  assert.deepEqual(h.calls[1], ['vscode.diff', 1, 2, 'Orsus · app.ts'])
})

test('the CLI gets a fixed profile and task via stdin in a temporary directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-test-'))
  try {
    const script = join(dir, 'cli.cjs')
    await writeFile(script, `const input = require('node:fs').readFileSync(0, 'utf8')
console.log(JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }))
`)
    let exe
    if (process.platform === 'win32') {
      exe = join(dir, 'cli with spaces.cmd')
      await writeFile(exe, `@"%~dp0\\node.exe" "%~dp0\\cli.cjs" %*\r\n`)
    } else {
      exe = join(dir, 'cli with spaces')
      await writeFile(exe, `#!${process.execPath}\nrequire(${JSON.stringify(script)})\n`, { mode: 0o700 })
    }
    const task = '中文\n$HOME %PATH% "quotes"'
    const reply = JSON.parse(await run(exe, task, new AbortController().signal))
    assert.deepEqual(reply.args, ['--profile', 'headless', '-'])
    assert.equal(reply.input, task)
    await assert.rejects(access(reply.cwd), { code: 'ENOENT' })
    await assert.rejects(run('./local-command', task, new AbortController().signal), /absolute/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolves Windows Path/PATHEXT and npm .cmd shims without a shell', () => {
  const shim = 'C:\\Users\\li\\AppData\\Roaming\\npm\\orsus.cmd'
  const files = new Set([
    'C:\\Users\\li\\AppData\\Roaming\\npm\\orsus',
    shim,
    'C:\\Program Files\\nodejs\\node.exe',
  ])
  const host = {
    platform: 'win32',
    env: { Path: '"C:\\Users\\li\\AppData\\Roaming\\npm";C:\\Program Files\\nodejs', PathExt: '.EXE;.CMD' },
    execPath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    versions: { electron: '35.0.0' },
    isFile: candidate => files.has(candidate),
    readText: candidate => candidate === shim
      ? '@IF EXIST "%~dp0\\node.exe" ("%~dp0\\node.exe" "%~dp0\\node_modules\\@moonweaveai\\orsus\\lib\\bin.js" %*) ELSE (node "%~dp0\\node_modules\\@moonweaveai\\orsus\\lib\\bin.js" %*)\r\n'
      : undefined,
  }
  assert.deepEqual(resolveCommand('orsus', ['--profile', 'headless', '-'], host), {
    file: 'C:\\Program Files\\nodejs\\node.exe',
    args: ['C:\\Users\\li\\AppData\\Roaming\\npm\\node_modules\\@moonweaveai\\orsus\\lib\\bin.js', '--profile', 'headless', '-'],
  })
  assert.throws(() => resolveCommand('C:\\bad&dir\\custom.cmd', ['--profile', 'headless', '-'], {
    ...host,
    isFile: () => false,
    readText: () => '@echo off\r\n',
  }), /shim/)
})
